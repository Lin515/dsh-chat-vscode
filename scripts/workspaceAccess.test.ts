/** 真控制器、离线服务端和 VS Code 桩：管理工作区只改变 DSH 环境，目录授权不能跨页复用。 */
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { DshClient } from "../src/dsh/client";
import { ChatController } from "../src/dsh/controller";
import type { HostToWebview } from "../src/shared/ipc";
import type { WorkspaceOperation, WorkspaceResult } from "../src/shared/workspaceManagement";
import { upperDriveLetter } from "../src/shared/workspacePath";
import { executedCommands } from "./vscodeTestStub";

const root = upperDriveLetter(process.cwd());
const extra = join(root, "src");
const candidate = join(root, "scripts");
const other = upperDriveLetter(tmpdir());
const roots = [root, candidate].map((path, index) => ({ uri: vscode.Uri.file(path), index, name: `root-${index}` }));
Object.assign(vscode.workspace, { workspaceFolders: roots, isTrusted: true });
const server = {
  commandConfigured: true, onHeartbeat() {},
  snapshot: () => ({ status: {}, supervisorAlive: false }),
};
const memento = { get: (_key: string, fallback?: unknown) => fallback, update: async () => {}, keys: () => [] };
const controller = new ChatController(server as never, () => undefined, memento as never, memento as never, {} as never);
const frames: { target: string; frame: HostToWebview }[] = [];
controller.subscribe((target, frame) => frames.push({ target, frame }));
const streams: { onItem(value: unknown): void; onEnd(): void }[] = [];
const calls: string[] = [];
const client = {
  workspaceCheckResources: DshClient.prototype.workspaceCheckResources,
  openStream(method: string, _request: object, callbacks: typeof streams[number]) {
    assert.equal(method, "workspace/follow");
    streams.push(callbacks);
    return { cancel() {} };
  },
  async listSessions() { return { items: [] }; },
  async request(method: string, args: unknown) {
    calls.push(method);
    assert.equal(method, "workspace/checkResources");
    assert.deepEqual(args, { request: { resources: [root, extra, candidate].map(path => ({ kind: "dir", path })) } });
    return { unavailable: [] };
  },
};
const state = controller as unknown as {
  client: typeof client; target: { kind: string }; connection: string;
  openWorkspaceStream(): void; viewSessions: Map<string, string>;
};
Object.assign(state, { client, connection: "connected", target: { kind: "internal" } });
controller.bindView("a");
controller.bindView("b");
state.openWorkspaceStream();
const time = { createdAt: "2026-12-23T12:00:00.000Z", updatedAt: "2026-12-23T12:00:00.000Z" };
const row = { workspaceId: "ws", title: "DSH Chat", path: root, defaultEnvironmentId: "env", sessionIds: ["session"], ...time };
const environment = { environmentId: "env", resources: [root, extra].map(path => ({ kind: "dir", path })), ...time };
const baseline = { type: "baseline", value: { items: [row], environments: [environment], archivedSessionIds: [], pinnedSessionIds: [] } };
const workspace = () => controller.snapshotFor("a").workspace!;
const management = () => workspace().management;
streams[0].onItem({ type: "baseline", value: { items: [] } });
assert.equal(management(), undefined, "旧代没有管理能力");
streams[0].onItem(baseline);
const { generation, items, currentId, local } = management()!;
assert.equal(local, true);
assert.equal(currentId, row.workspaceId);
assert.deepEqual(items[0].folders, [root, extra]);
assert.equal(items[0].sessionCount, 1);
assert.deepEqual(calls, [], "收到目录清单不注册、不查盘、不写入");

let seq = 0;
async function action(operation: WorkspaceOperation, viewId = "a", epoch = generation) {
  const requestId = String(++seq);
  await controller.handle({ type: "workspace/manage", requestId, generation: epoch, operation }, viewId);
  const results = frames.filter(({ frame }) => frame.type === "workspace/result" && frame.requestId === requestId);
  assert.equal(results.length, 1);
  assert.equal(results[0].target, viewId);
  return results[0].frame as WorkspaceResult;
}
const checked = await action({ kind: "check", folders: [root, extra, candidate] });
assert.deepEqual(checked.unavailable, []);
if (process.argv.includes("--preview")) {
  // 预览只输出真实控制器的投影与回执，不维护手写的第二套 UI 夹具。
  console.log(JSON.stringify({ workspace: workspace(), checked }));
}
assert.deepEqual(calls, ["workspace/checkResources"]);
assert.ok((await action({ kind: "save", folders: [other], title: "Unauthorized" })).error);
assert.ok((await action({ kind: "reveal", path: other })).error);
assert.deepEqual(executedCommands, []);
Object.assign(vscode.window, { showOpenDialog: async () => [vscode.Uri.file(other)] });
assert.equal((await action({ kind: "pick" })).path, other);
assert.equal((await action({ kind: "check", folders: [other] }, "b")).error, "denied");
assert.equal((await action({ kind: "reveal", path: other })).error, undefined);
assert.deepEqual(executedCommands, ["revealFileInOS"]);
assert.deepEqual(calls, ["workspace/checkResources"], "选择文件夹不触发创建和保存");
assert.equal(state.viewSessions.size, 0, "管理操作不绑定会话");

streams[0].onItem({ type: "environment", environment: {
  ...environment, resources: [{ kind: "dir", path: extra }], updatedAt: "2026-12-24T00:00:00.000Z",
} });
assert.equal(management()!.items[0].path, extra, "先收到环境增量就应刷新主目录");
assert.equal((await action({ kind: "save", base: items[0], folders: [root, extra], title: "old" })).error, "stale");
state.openWorkspaceStream();
assert.equal(management(), undefined);
streams[0].onItem(baseline);
assert.equal(management(), undefined, "旧流不能恢复管理能力");
state.target = { kind: "external" };
streams[1].onItem(baseline);
assert.equal(management()!.local, false);
assert.equal((await action({ kind: "pick" })).error, "stale");
assert.equal((await action({ kind: "pick" }, "a", management()!.generation)).error, "denied");
assert.equal((await action({ kind: "check", folders: [other] }, "a", management()!.generation)).error, "denied");
streams[1].onEnd();
assert.equal(management(), undefined, "丢失工作区流后不能继续编辑旧清单");
assert.deepEqual(calls, ["workspace/checkResources"]);
