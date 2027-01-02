/** 本机原件与只读回退：真实控制器，替换两端 IO；连接目标和 URL 不参与判定。 */
import assert from "node:assert";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { ChatController } from "../src/dsh/controller";
import { decodeRemoteFileAddress } from "../src/dsh/remoteFileAddress";
import type { DshTarget } from "../src/dsh/connectTarget";
interface Scenario {
  target?: DshTarget;
  baseUrl?: string;
  real?: boolean;
  size?: number;
  missingSize?: boolean;
  localSize?: number;
  directory?: boolean;
  localMissing?: boolean;
  absolutePath?: string;
}
interface OpenPort {
  openFile(path: string, diff: boolean, viewId: string, sessionId: string,
    line: undefined, fromLink: boolean, changes: undefined, real: boolean): Promise<void>;
}
const FILE = join(tmpdir(), "dsh-chat-native-open", "sample.txt");
// 只替换 IO：控制器的 statOpenTarget、本机原件校验与只读回退均运行生产实现。
async function openScenario(options: Scenario) {
  const opened: { scheme: string; fsPath?: string; query?: string }[] = [];
  const notifications: { text?: string }[] = [];
  let localStats = 0;
  let localReads = 0;
  let hostReads = 0;
  const size = options.size ?? 3;
  const stat = { absolutePath: options.absolutePath ?? FILE, version: "v1", ...(options.missingSize ? {} : { bytes: size }) };
  const access = {
    connectionId: "native-open-connection",
    async stat(sessionId: string, path: string) {
      assert.strictEqual(sessionId, "native-session");
      assert.strictEqual(path, FILE);
      return stat;
    },
    async readBytes() { hostReads++; },
  };
  const controller = Object.assign(Object.create(ChatController.prototype), {
    target: { kind: options.target ?? "external" },
    client: { baseUrl: options.baseUrl ?? "http://127.0.0.1:3456" }, hostFiles: access,
    viewSessions: new Map([["native-view", "native-session"]]),
    scopes: new Map([["native-session", { sessionId: "native-session" }]]),
    sessions: [],
    sessionCwds: new Map(),
    log: () => undefined,
    notify: (notification: { text?: string }) => notifications.push(notification),
  }) as OpenPort;
  const oldFs = vscode.workspace.fs;
  const oldCommand = vscode.commands.executeCommand;
  Object.assign(vscode.workspace, { fs: {
    async stat() {
      localStats++;
      if (options.localMissing) throw new Error("fixture: local missing");
      return { type: options.directory ? vscode.FileType.Directory : vscode.FileType.File, size: options.localSize ?? size };
    },
    async readFile() { localReads++; },
  } });
  vscode.commands.executeCommand = async (_command: string, uri: unknown) => {
    opened.push(uri as typeof opened[number]);
    return undefined as never;
  };
  try {
    await controller.openFile(FILE, false, "native-view", "native-session", undefined, true, undefined, options.real ?? true);
  } finally {
    Object.assign(vscode.workspace, { fs: oldFs });
    vscode.commands.executeCommand = oldCommand;
  }
  assert.strictEqual(localReads + hostReads, 0, "判断原件可用性不读取双方文件内容");
  return { opened, notifications, localStats };
}
function assertReal(result: Awaited<ReturnType<typeof openScenario>>): void {
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0].scheme, "file");
  assert.strictEqual(result.opened[0].fsPath, FILE, "打开的是 Host 确认的本机原件绝对路径");
  assert.strictEqual(result.notifications.length, 0);
  assert.strictEqual(result.localStats, 1);
}
function assertReadonly(result: Awaited<ReturnType<typeof openScenario>>, notify = true): void {
  assert.strictEqual(result.opened.length, 1);
  assert.strictEqual(result.opened[0].scheme, "dsh-chat-world");
  const identity = decodeRemoteFileAddress((result.opened[0].query ?? "").slice(3));
  assert.strictEqual(identity?.sessionId, "native-session", "回退仍绑定原会话");
  assert.strictEqual(identity?.connectionId, "native-open-connection", "回退仍绑定原连接");
  assert.deepStrictEqual(result.notifications.map((item) => item.text), notify ? ["@realFileUnavailable"] : []);
}

// 内部、桌面与外部连接同一套本机原件规则：不按连接目标或 URL 分叉。
for (const target of ["internal", "desktop", "external"] as const) {
  assertReal(await openScenario({ target, baseUrl: "https://remote.example" }));
}
// URL 形态不参与：回环、非回环、无法解析或非 HTTP(S) 都按同一份本机文件判断。
for (const baseUrl of [
  "http://127.0.0.1:3456", "http://127.255.255.254", "https://LOCALHOST.:3080/dsh", "http://localhost",
  "http://[::1]:3456", "http://[0:0:0:0:0:0:0:1]", "https://[::ffff:127.10.20.30]",
  "invalid", "ftp://127.0.0.1", "http://0.0.0.0", "http://[::]", "https://[::ffff:192.168.0.1]",
  "http://127.0.0.1.example.org", "http://localhost.example", "http://localhost@example.org",
  "https://remote.example/127.0.0.1", "http://192.168.1.10", "https://remote.example",
]) assertReal(await openScenario({ baseUrl }));
assertReal(await openScenario({ size: 64 * 1024 * 1024 }));
assertReal(await openScenario({ missingSize: true }));
assertReal(await openScenario({ localSize: 123 }));
const localMissing = await openScenario({ localMissing: true });
assertReadonly(localMissing);
assert.strictEqual(localMissing.localStats, 1, "本机明确缺失才回退只读，仍先做本机 stat");
const directory = await openScenario({ directory: true });
assertReadonly(directory);
assert.strictEqual(directory.localStats, 1, "本机同名目录不是原件，检查目录后回退只读");
const incompatible = await openScenario({ absolutePath: process.platform === "win32" ? "/remote/x" : "C:/remote/x" });
assertReadonly(incompatible);
assert.strictEqual(incompatible.localStats, 0, "非宿主原生绝对形态不做本机 stat，直接回退只读");
const readonly = await openScenario({ real: false });
assertReadonly(readonly, false);
assert.strictEqual(readonly.localStats, 0);
console.log("localPath: 本机原件不预读，连接不看 URL 且未确认写入能力时只读 ✓");
