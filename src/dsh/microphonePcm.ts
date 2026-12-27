/** DSH 转写接受的 16 kHz / 单声道 / 小端 PCM16 WAV，采集、限额与打包共用。 */
const channels = 1;
const sampleRate = 16_000;
const sampleBytes = 2;
const frameBytes = channels * sampleBytes;
const levelIntervalMs = 50;
const framesPerLevel = sampleRate * levelIntervalMs / 1000;

export const MICROPHONE_PCM = {
  formatTag: 1,
  channels,
  sampleRate,
  frameBytes,
  bitsPerSample: sampleBytes * 8,
  bytesPerSecond: sampleRate * frameBytes,
  wavHeaderBytes: 44,
  framesPerLevel,
  bytesPerLevel: framesPerLevel * frameBytes,
} as const;
