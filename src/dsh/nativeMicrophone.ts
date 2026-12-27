import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { VOICE_LEVEL_BATCH_LIMIT } from "../shared/mediaFeatures";
import { MICROPHONE_PCM } from "./microphonePcm";
import { WINDOWS_MICROPHONE_SOURCE } from "./windowsMicrophone";

const { formatTag, channels, sampleRate, frameBytes, bitsPerSample, bytesPerSecond, wavHeaderBytes, framesPerLevel } = MICROPHONE_PCM;
const sampleRange = 2 ** (bitsPerSample - 1);

export interface NativeRecordingOptions {
  maxBytes: number;
  maxSeconds: number;
  signal: AbortSignal;
  stop: AbortSignal;
  started(): void;
  levels(levels: readonly number[]): void;
}

export class MicrophoneUnavailable extends Error {}

export function encodeMicrophoneWave(pcm: Buffer): Buffer {
  const bytes = pcm.length - pcm.length % frameBytes;
  const wav = Buffer.allocUnsafe(wavHeaderBytes + bytes);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(formatTag, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(bytesPerSecond, 28);
  wav.writeUInt16LE(frameBytes, 32);
  wav.writeUInt16LE(bitsPerSample, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(bytes, 40);
  pcm.copy(wav, wavHeaderBytes, 0, bytes);
  return wav;
}

/** 只启动当前桌面宿主的固定录音程序。远程扩展宿主由调用方直接禁用。 */
async function microphoneCommand(limit: number): Promise<{ file: string; args: string[] }> {
  if (process.platform === "win32") {
    const root = process.env.SystemRoot;
    if (!root || !isAbsolute(root)) throw new MicrophoneUnavailable();
    const file = join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const script = ["$ErrorActionPreference = 'Stop'", "Add-Type -TypeDefinition @'", WINDOWS_MICROPHONE_SOURCE,
      "'@", `[DshMicrophone]::Capture(${limit})`].join("\n");
    return { file, args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")] };
  }
  const device = process.platform === "darwin" ? ["-f", "avfoundation", "-i", "none:default"]
    : process.platform === "linux" ? ["-f", "alsa", "-i", "default"] : undefined;
  if (device) {
    // 不从当前目录或 PATH 中的相对目录解析可执行文件；命令及参数不取工作区配置。
    for (const directory of (process.env.PATH ?? "").split(delimiter)) {
      if (!isAbsolute(directory)) continue;
      const file = join(directory, "ffmpeg");
      try { await access(file, constants.X_OK); } catch { continue; }
      return { file, args: ["-hide_banner", "-nostats", "-loglevel", "error", ...device,
        "-vn", "-ac", String(channels), "-ar", String(sampleRate), "-c:a", "pcm_s16le", "-t", String(limit / bytesPerSecond), "-f", "s16le", "pipe:1"] };
    }
  }
  throw new MicrophoneUnavailable();
}

/** 每 50ms 取一笔 RMS；stdout 可能把同一个 PCM16 样本切在两个数据块里。 */
export function createVoiceLevelMeter(): (bytes: Buffer) => number[] {
  let lowByte: number | undefined;
  let count = 0;
  let squares = 0;
  return (bytes) => {
    const levels: number[] = [];
    const add = (sample: number) => {
      squares += sample * sample;
      if (++count !== framesPerLevel) return;
      levels.push(Math.sqrt(squares / count) / sampleRange);
      count = squares = 0;
    };
    let offset = 0;
    if (lowByte !== undefined && bytes.length > 0) {
      add(lowByte + (bytes.readInt8(0) << 8));
      lowByte = undefined;
      offset = 1;
    }
    for (; offset + 1 < bytes.length; offset += frameBytes) add(bytes.readInt16LE(offset));
    if (offset < bytes.length) lowByte = bytes[offset];
    return levels.slice(-VOICE_LEVEL_BATCH_LIMIT);
  };
}

/** 从子进程只读取 PCM；停止会收尾，取消只结束设备，不返回任何音频。 */
export function captureMicrophoneProcess(file: string, args: string[], limit: number, options: NativeRecordingOptions): Promise<Buffer> {
  options.signal.throwIfAborted();
  if (options.stop.aborted) return Promise.resolve(Buffer.alloc(0));
  return new Promise((resolve, reject) => {
    const proc = spawn(file, args, { windowsHide: true, cwd: homedir(), stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    const measure = createVoiceLevelMeter();
    let received = 0;
    let error: unknown;
    let stopping = false;
    let stopTimer: NodeJS.Timeout | undefined;
    const fail = (reason: unknown) => {
      error ??= reason;
      if (proc.exitCode === null && proc.signalCode === null) proc.kill("SIGKILL");
    };
    const abort = () => fail(options.signal.reason);
    const finish = () => {
      if (stopping) return;
      stopping = true;
      clearTimeout(startTimer);
      proc.stdin.end("q");
      stopTimer = setTimeout(() => fail(new Error("Microphone did not stop")), 4000);
    };
    const startTimer = setTimeout(() => fail(new Error("Microphone did not start")), 12_000);
    let captureTimer: NodeJS.Timeout | undefined;
    options.signal.addEventListener("abort", abort, { once: true });
    options.stop.addEventListener("abort", finish, { once: true });
    proc.stdin.on("error", () => { /* 已自行结束的设备可能先关闭控制管道。 */ });
    proc.stdout.on("data", (bytes: Buffer) => {
      if (error || options.signal.aborted || received >= limit) return;
      if (received === 0 && !stopping) {
        clearTimeout(startTimer);
        captureTimer = setTimeout(finish, Math.ceil(options.maxSeconds * 1000));
        options.started();
      }
      if (options.signal.aborted) return;
      const accepted = bytes.subarray(0, limit - received);
      chunks.push(accepted);
      received += accepted.length;
      if (!stopping) {
        const levels = measure(accepted);
        if (levels.length) options.levels(levels);
      }
      if (received === limit) finish();
    });
    proc.stdout.on("error", fail);
    proc.on("error", (reason: NodeJS.ErrnoException) => { error ??= reason.code === "ENOENT" ? new MicrophoneUnavailable() : reason; });
    proc.on("close", (code) => {
      clearTimeout(startTimer);
      clearTimeout(captureTimer);
      clearTimeout(stopTimer);
      options.signal.removeEventListener("abort", abort);
      options.stop.removeEventListener("abort", finish);
      if (options.signal.aborted) reject(options.signal.reason);
      else if (error || code !== 0) reject(error ?? new Error(`Microphone process: ${code}`));
      else resolve(Buffer.concat(chunks, received));
    });
  });
}

export async function recordDesktopMicrophone(options: NativeRecordingOptions): Promise<Buffer> {
  options.signal.throwIfAborted();
  const limit = frameBytes * Math.floor(Math.min(options.maxBytes - wavHeaderBytes, options.maxSeconds * bytesPerSecond) / frameBytes);
  if (!Number.isSafeInteger(limit) || limit < frameBytes || options.stop.aborted) return Buffer.alloc(0);
  const { file, args } = await microphoneCommand(limit);
  const pcm = await captureMicrophoneProcess(file, args, limit, options);
  return pcm.length < frameBytes ? Buffer.alloc(0) : encodeMicrophoneWave(pcm);
}
