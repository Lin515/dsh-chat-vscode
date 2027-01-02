/**
 * 只读执行世界虚拟资源：地址拒绝旧编辑 scheme 与旧执行主机，只读 provider 只按原连接
 * 读取/观察且拒绝一切写入；另保留不依赖远端编辑的点击分派断言。
 */
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { ChatController } from "../src/dsh/controller";
import {
  decodeRemoteFileAddress,
  encodeRemoteFileAddress,
} from "../src/dsh/remoteFileAddress";
import {
  parseRemoteFileUri,
  remoteFileUri,
  REMOTE_FILE_SCHEME,
  RemoteFileSystemProvider,
} from "../src/dsh/remoteFileSystem";
import type { HostFileAccess, HostFileStat, HostFileTarget } from "../src/dsh/remoteFiles";
import type { FileOpenPreference } from "../src/shared/fileOpen";
import { fileOpenPorts, type FileOpenModifiers } from "../src/webview/fileOpenPort";
import { dictionaryFor } from "../src/webview/texts";

const connectionId = "conn-readonly";
const sessionId = "session";
const absolutePath = join(tmpdir(), "项目", "a.txt");
const address = { connectionId, sessionId, path: absolutePath };

/** 手工构造旧格式 token：`h` 字段只用于验证解码端拒绝，不能由现行编码器生成。 */
function legacyToken(fields: { h?: unknown } = {}): string {
  return Buffer.from(JSON.stringify({ c: connectionId, s: sessionId, p: absolutePath, ...fields }), "utf8")
    .toString("base64url");
}

// ---------- 1. 旧执行主机与旧编辑 scheme 都不再形成可用地址 ----------
{
  const token = encodeRemoteFileAddress(address);
  assert.deepEqual(decodeRemoteFileAddress(token), address, "无主机地址往返保持连接、会话与路径");
  const uri = remoteFileUri(address);
  assert.equal(uri.scheme, REMOTE_FILE_SCHEME);
  assert.deepEqual(parseRemoteFileUri(uri), address, "只读 URI 只绑定连接、会话与路径");
  assert.throws(() => encodeRemoteFileAddress({ ...address, hostId: "build" }), /execution host/u);
  assert.throws(() => remoteFileUri({ ...address, hostId: "build" }), /execution host/u);

  for (const h of ["build", "other", "", "bad\0host", 7, null]) {
    const token = legacyToken({ h });
    assert.equal(decodeRemoteFileAddress(token), undefined, `带旧 h 字段的 token 必须失效（${String(h)}）`);
    const legacy = vscode.Uri.from({
      scheme: REMOTE_FILE_SCHEME, path: "/a.txt", query: `id=${token}`,
    });
    assert.equal(parseRemoteFileUri(legacy), undefined, "带 hostId 的旧只读 URI 不得剥掉主机后解析");
  }
  const oldEdit = vscode.Uri.from({
    scheme: "dsh-chat-edit", path: "/a.txt", query: `id=${encodeRemoteFileAddress(address)}`,
  });
  assert.equal(parseRemoteFileUri(oldEdit), undefined, "旧编辑 scheme 即使带着现行只读身份也不接受");
  console.log("remote-file-readonly: 只接受无主机只读地址，拒绝旧编辑与旧主机 URI ✓");
}

// ---------- 2. 只读 provider 只回问原连接，写操作与旧地址不触碰 Host ----------
{
  const data = Buffer.from("one\ntwo\n");
  const calls: { kind: string; sessionId: string; target: HostFileTarget }[] = [];
  let closed = false;
  let resolverCalls = 0;
  let watchDisposed = 0;
  const access = {
    connectionId,
    get isClosed() {
      return closed;
    },
    async stat(id: string, target: HostFileTarget): Promise<HostFileStat> {
      calls.push({ kind: "stat", sessionId: id, target });
      return { absolutePath, version: "v1", bytes: data.length };
    },
    async readBytes(id: string, target: HostFileTarget) {
      calls.push({ kind: "readBytes", sessionId: id, target });
      return { stat: { absolutePath, version: "v1", bytes: data.length }, data, offset: 0, eof: true };
    },
    watch(id: string, target: HostFileTarget, path: string) {
      calls.push({ kind: "watch", sessionId: id, target });
      assert.equal(path, absolutePath);
      return { dispose: () => { watchDisposed += 1; } };
    },
  };
  const provider = new RemoteFileSystemProvider((id) => {
    resolverCalls += 1;
    return id === connectionId && !closed ? access as unknown as HostFileAccess : undefined;
  }, { now: () => 1_000, setInterval: () => ({ cancel() {} }) });
  try {
    const uri = remoteFileUri(address);
    const stat = await provider.stat(uri);
    assert.equal(stat.type, vscode.FileType.File);
    assert.equal(stat.size, data.length);
    assert.deepEqual(Buffer.from(await provider.readFile(uri)), data);
    assert.ok(calls.every((call) => call.sessionId === sessionId), "读取沿用产生地址的会话");
    assert.ok(calls.every((call) => typeof call.target === "string" ? call.target === absolutePath : call.target.hostId === undefined),
      "stat / readBytes 只发送无主机路径");

    const watcher = provider.watch(uri, { recursive: false, excludes: [] });
    for (let index = 0; index < 4; index++) await new Promise<void>((resolve) => setImmediate(resolve));
    const watchCall = calls.find((call) => call.kind === "watch");
    assert.ok(watchCall, "观察必须回问原连接的 Host");
    assert.equal(typeof watchCall.target === "string" ? watchCall.target : watchCall.target.path, absolutePath);
    assert.ok(typeof watchCall.target === "string" || watchCall.target.hostId === undefined, "watch 不得携带旧 hostId");
    watcher.dispose();
    assert.equal(watchDisposed, 1, "释放观察时取消 Host 订阅");

    const beforeWrites = calls.length;
    for (const options of [{ create: false, overwrite: true }, { create: true, overwrite: true }, { create: true, overwrite: false }]) {
      await assert.rejects(
        () => provider.writeFile(uri, data, options),
        (error: unknown) => error instanceof vscode.FileSystemError && error.code === "NoPermissions",
      );
    }
    assert.throws(() => provider.createDirectory(uri), (error: unknown) =>
      error instanceof vscode.FileSystemError && error.code === "NoPermissions");
    assert.throws(() => provider.delete(uri), (error: unknown) =>
      error instanceof vscode.FileSystemError && error.code === "NoPermissions");
    assert.throws(() => provider.rename(uri), (error: unknown) =>
      error instanceof vscode.FileSystemError && error.code === "NoPermissions");
    assert.throws(() => provider.readDirectory(uri), (error: unknown) =>
      error instanceof vscode.FileSystemError && error.code === "FileNotADirectory");
    assert.equal(calls.length, beforeWrites, "保存、创建与路径操作不得触碰 Host");

    resolverCalls = 0;
    const oldEdit = vscode.Uri.from({ scheme: "dsh-chat-edit", path: "/a.txt", query: `id=${encodeRemoteFileAddress(address)}` });
    const hosted = vscode.Uri.from({
      scheme: REMOTE_FILE_SCHEME, path: "/a.txt", query: `id=${legacyToken({ h: "build" })}`,
    });
    for (const bad of [oldEdit, hosted]) {
      await assert.rejects(() => provider.stat(bad), (error: unknown) =>
        error instanceof vscode.FileSystemError && error.code === "FileNotFound");
      await assert.rejects(() => provider.readFile(bad), (error: unknown) =>
        error instanceof vscode.FileSystemError && error.code === "FileNotFound");
    }
    assert.equal(resolverCalls, 0, "旧编辑与带 hostId 的 URI 在解析阶段拒绝，不解析连接也不读本机");
    assert.equal(calls.length, beforeWrites, "被拒绝的地址不得触碰任何 Host 读取");

    const unknown = remoteFileUri({ ...address, connectionId: "another-connection" });
    await assert.rejects(() => provider.stat(unknown), (error: unknown) =>
      error instanceof vscode.FileSystemError && error.code === "Unavailable");
    closed = true;
    await assert.rejects(() => provider.stat(uri), (error: unknown) =>
      error instanceof vscode.FileSystemError && error.code === "Unavailable");
  } finally {
    provider.dispose();
  }
  console.log("remote-file-readonly: 只读读取/观察无主机、原连接隔离、所有写入与旧地址被拒 ✓");
}

// ---------- 3. 点击分派：只读副本与旧编辑点击拒绝（不含任何保存权限） ----------
{
  const data = Buffer.from("one\ntwo\n");
  const requests: { method: string; sessionId: string; target: HostFileTarget }[] = [];
  const access = {
    connectionId,
    isClosed: false,
    async stat(id: string, target: HostFileTarget): Promise<HostFileStat> {
      requests.push({ method: "workspaceFiles/stat", sessionId: id, target });
      return { absolutePath, version: "stat-only", bytes: data.length };
    },
    async readBytes(id: string, target: HostFileTarget) {
      requests.push({ method: "workspaceFiles/readBytes", sessionId: id, target });
      return { stat: { absolutePath, version: "read-1", bytes: data.length }, data, offset: 0, eof: true };
    },
  };
  const scope = { sessionId, workingDirectory: "/work", executionHostGeneration: 1 };
  let policy: FileOpenPreference = {
    extensions: [], choices: {}, openRealFileOnClick: false,
    available: ["vscode", "vscodeReal", "revealFolder", "externalDefault", "externalOther"],
  };
  const controller = Object.assign(Object.create(ChatController.prototype), {
    target: { kind: "external" }, client: { baseUrl: "https://dev.example.org" }, hostFiles: access,
    hostFileConnections: new Map([[connectionId, access]]),
    viewSessions: new Map([["view", sessionId]]), scopes: new Map([[sessionId, scope]]),
    sessionCwds: new Map(), sessions: [],
    log() {}, notify() {},
    refreshFileOpenPreference() {}, currentFileOpenPreference: () => policy,
    async chooseFileOpenMode() { throw new Error("只读点击不应进入打开方式编辑档选择器"); },
  });
  const readonly = new RemoteFileSystemProvider((id) =>
    id === connectionId ? access as unknown as HostFileAccess : undefined,
  { setInterval: () => ({ cancel() {} }) });
  const documents: { uri: vscode.Uri; lineCount: number }[] = [];
  const shown: vscode.Uri[] = [];
  let row: number | undefined;
  const workspace = vscode.workspace as unknown as Record<string, unknown>;
  const window = vscode.window as unknown as Record<string, unknown>;
  const commands = vscode.commands as unknown as Record<string, unknown>;
  const original = {
    textDocuments: workspace.textDocuments, openTextDocument: workspace.openTextDocument, fs: workspace.fs,
    showTextDocument: window.showTextDocument, executeCommand: commands.executeCommand,
  };
  try {
    Object.assign(window, {
      async showTextDocument(document: { uri: vscode.Uri }, options?: { selection?: { start?: { line?: number } } }) {
        shown.push(document.uri);
        row = options?.selection?.start?.line;
      },
    });
    Object.assign(commands, {
      async executeCommand(command: string, uri: vscode.Uri) {
        if (command === "vscode.open") {
          shown.push(uri);
          row = undefined;
        }
      },
    });
    Object.assign(workspace, {
      textDocuments: documents,
      fs: {
        async stat() { return { type: vscode.FileType.File, size: data.length }; },
        async readFile() { return data; },
      },
      async openTextDocument(uri: vscode.Uri) {
        const cached = documents.find((doc) => doc.uri.toString() === uri.toString());
        if (cached) return cached;
        const bytes = uri.scheme === "file" ? data : await readonly.readFile(uri);
        const doc = { uri, lineCount: Buffer.from(bytes).toString().split("\n").length };
        documents.push(doc);
        return doc;
      },
    });
    const click = async (event?: FileOpenModifiers, line?: number) => {
      const { real, openWith } = fileOpenPorts({ policy, texts: dictionaryFor("zh") }).body.action(event, absolutePath);
      const before = shown.length;
      await (controller as { openFile: Function }).openFile(
        absolutePath, false, "view", sessionId, line, true, undefined, real, openWith,
      );
      assert.equal(shown.length, before + 1, "每次点击都必须打开一个目标");
      return shown.at(-1)!;
    };

    const copy = await click();
    assert.equal(copy.scheme, REMOTE_FILE_SCHEME, "普通单击在只读档打开虚拟副本");
    assert.deepEqual(parseRemoteFileUri(copy), address, "只读副本绑定连接、会话与路径，不带主机");
    const lined = await click(undefined, 2);
    assert.equal(lined.scheme, REMOTE_FILE_SCHEME, "带行号的只读副本仍走只读 scheme");
    assert.equal(row, 1, "行号参数只用于导航");
    policy = { ...policy, openRealFileOnClick: true };
    const ctrl = await click({ ctrlKey: true });
    assert.equal(ctrl.scheme, REMOTE_FILE_SCHEME, "Ctrl 单击明确要求只读副本");
    policy = { ...policy, openRealFileOnClick: false, extensions: [".txt"], choices: { ".txt": "vscode" } };
    assert.equal((await click()).scheme, REMOTE_FILE_SCHEME, "按类型记住的 vscode 档保持只读");

    policy = { ...policy, choices: { ".txt": "vscodeReal" }, openRealFileOnClick: true };
    const realClick = await click();
    assert.equal(realClick.scheme, "file", "编辑档应打开本环境的原件");
    assert.equal(realClick.fsPath, absolutePath);
    assert.ok(shown.every((uri) => uri.scheme !== "dsh-chat-edit"), "任何打开动作都不得落到旧编辑 scheme");
    assert.ok(requests.every((entry) => entry.method !== "workspaceFiles/writeBytes"), "点击路径不得发起写请求");
    assert.ok(requests.every((entry) => typeof entry.target === "string"
      ? entry.target === absolutePath : entry.target.hostId === undefined), "点击读取不携带 hostId");
    assert.ok(requests.every((entry) => entry.sessionId === sessionId));
  } finally {
    Object.assign(workspace, {
      textDocuments: original.textDocuments, openTextDocument: original.openTextDocument, fs: original.fs,
    });
    Object.assign(window, { showTextDocument: original.showTextDocument });
    Object.assign(commands, { executeCommand: original.executeCommand });
    readonly.dispose();
  }
  console.log("remote-file-readonly: 只读点击分派继承且不再产生旧编辑 URI ✓");
}

console.log("\nremote-file-readonly: all assertions passed");
