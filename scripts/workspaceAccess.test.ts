/** 真控制器、离线服务端和 VS Code 桩：面板路由、目录授权、保存后按需追加根目录。 */
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { DshClient } from "../src/dsh/client";
import { ChatController } from "../src/dsh/controller";
import type { HostToWebview } from "../src/shared/ipc";
import type { WorkspaceOperation, WorkspaceResult } from "../src/shared/workspaceManagement";
import { upperDriveLetter } from "../src/shared/workspacePath";
import {
  executedCommands,
  informationCalls,
  setInformationResponder,
  workspaceUpdateCalls,
} from "./vscodeTestStub";

const root = upperDriveLetter(process.cwd());
const extra = join(root, "src");
const candidate = join(root, "scripts");
const extra2 = join(root, "test");
const unlisted = join(root, "docs");
const other = upperDriveLetter(tmpdir());
const roots = [root, candidate].map((path, index) => ({ uri: vscode.Uri.file(path), index, name: `root-${index}` }));
Object.assign(vscode.workspace, { workspaceFolders: roots, isTrusted: true });
const server = {
  commandConfigured: true, onHeartbeat() {},
  snapshot: () => ({ status: {}, supervisorAlive: false }),
};
const memento = { get: (_key: string, fallback?: unknown) => fallback, update: async () => {}, keys: () => [] };
const secrets = { delete: async () => {}, get: async () => undefined, store: async () => {} };
const controller = new ChatController(server as never, () => undefined, memento as never, memento as never, secrets as never);
const frames: { target: string; frame: HostToWebview }[] = [];
controller.subscribe((target, frame) => frames.push({ target, frame }));
let membershipNotifications = 0;
const stopMembership = controller.onDidChangeWorkspaceMembership(() => {
  membershipNotifications += 1;
});
const streams: { onItem(value: unknown): void; onEnd(): void; onError(error: { code: string; message: string }): void }[] = [];
const calls: string[] = [];
const expectedChecks = [[root, extra, candidate], [root, extra], [root, extra, candidate]];
let failUpdate = true;
const client = {
  baseUrl: "",
  workspaceCheckResources: DshClient.prototype.workspaceCheckResources,
  workspaceRename: DshClient.prototype.workspaceRename,
  workspaceUpdateEnvironment: DshClient.prototype.workspaceUpdateEnvironment,
  openStream(method: string, _request: object, callbacks: typeof streams[number]) {
    assert.equal(method, "workspace/follow");
    streams.push(callbacks);
    return { cancel() {} };
  },
  async listSessions() { return { items: [] }; },
  async request(method: string, args: unknown) {
    calls.push(method);
    if (method === "workspace/rename") {
      assert.deepEqual(args, { request: { workspaceId: "ws", title: "Chat tools" } });
      return { workspace: { ...row, title: "Chat tools" } };
    }
    if (method === "workspace/updateEnvironment") {
      const resources = [...environment.resources, { kind: "dir", path: candidate }];
      assert.deepEqual(args, { request: { environmentId: "env", resources } });
      if (failUpdate) throw new Error("offline");
      return { environment: { ...environment, resources } };
    }
    assert.equal(method, "workspace/checkResources");
    assert.deepEqual(args, { request: { resources: expectedChecks.shift()!.map(path => ({ kind: "dir", path })) } });
    return { unavailable: [] };
  },
};
const state = controller as unknown as {
  client: typeof client; target: { kind: string }; connection: string;
  openWorkspaceStream(): void; viewSessions: Map<string, string>;
  scopes: Map<string, { workingDirectoryHost: { id: string; cwd: string } }>;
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
// 绑定了仅含执行主机字段的测试域时，整份快照还需要其它域字段；权限断言直接取窗口的目录视图。
const workspaceView = (controller as unknown as {
  workspaceView(viewId?: string): NonNullable<ReturnType<typeof workspace>>;
}).workspaceView.bind(controller);
streams[0].onItem({ type: "baseline", value: { items: [] } });
assert.equal(management(), undefined, "旧代没有管理能力");
streams[0].onItem(baseline);
const { generation, items, currentId, local } = management()!;
assert.equal(local, true);
assert.equal(currentId, row.workspaceId);
assert.deepEqual(items[0].folders, [root, extra]);
assert.equal(items[0].sessionCount, 1);
assert.deepEqual(calls, [], "收到目录清单不注册、不查盘、不写入");
assert.deepEqual(
  controller.workspaceMembershipSnapshot(),
  [{ path: root, folders: [root, extra] }],
  "根目录装饰读取 DSH 工作区的有序目录列表",
);
assert.ok(membershipNotifications > 0, "工作区基线到达时通知根目录装饰刷新");

const reveals: string[] = [];
controller.bindViewKind("a", "secondary");
controller.bindViewKind("b", "panel");
for (const id of ["a", "b"]) controller.registerRevealer(id, () => reveals.push(id));
const openWorkspace = (id: string, workspaceId?: string) =>
  controller.handle({ type: "panel/open", panel: "workspaces", workspaceId }, id);
const closeWorkspace = (id: string) => controller.handle({ type: "panel/closed", panel: "workspaces" }, id);
const opens = () => frames.filter(({ frame }) => frame.type === "ui/openWorkspaceManage");
await Promise.all([openWorkspace("a", "ws"), openWorkspace("b", "another")]);
await closeWorkspace("b");
await openWorkspace("b");
assert.deepEqual(opens(), [{ target: "a", frame: { type: "ui/openWorkspaceManage", workspaceId: "ws" } }]);
assert.deepEqual(reveals, ["a", "a"], "编辑区只聚焦辅助栏，不得关闭或重置其工作区草稿");
await controller.handle({ type: "panel/open", panel: "toolbar-preferences" }, "b");
await controller.handle({ type: "panel/open", panel: "toolbar-preferences" }, "a");
await openWorkspace("b");
assert.deepEqual(reveals.slice(-2), ["b", "a"], "两类面板分别定位，辅助栏也能跳转至编辑区");
await closeWorkspace("a");
await openWorkspace("b");
assert.equal(opens().at(-1)?.target, "b", "关闭后可在编辑区打开");
await closeWorkspace("b");
await openWorkspace("a");

let seq = 0;
async function action(operation: WorkspaceOperation, viewId = "a", epoch = generation) {
  const requestId = String(++seq);
  await controller.handle({ type: "workspace/manage", requestId, generation: epoch, operation }, viewId);
  const results = frames.filter(({ frame }) => frame.type === "workspace/result" && frame.requestId === requestId);
  assert.equal(results.length, 1);
  assert.equal(results[0].target, viewId);
  return results[0].frame as WorkspaceResult;
}
const before = workspace();
const beforeReadOnlyActions = membershipNotifications;
const checked = await action({ kind: "check", folders: [root, extra, candidate] });
assert.deepEqual(checked.unavailable, []);
assert.deepEqual(calls, ["workspace/checkResources"]);
assert.ok((await action({ kind: "save", folders: [other], title: "Unauthorized" })).error);
assert.ok((await action({ kind: "reveal", path: other })).error);
assert.deepEqual(executedCommands, []);
Object.assign(vscode.window, { showOpenDialog: async () => [vscode.Uri.file(other)] });
const declinedPick = await action({ kind: "pick" });
assert.equal(declinedPick.path, other);
assert.equal(declinedPick.vscodeRoot, undefined, "关闭原生询问不等于同意加入 VS Code");
assert.equal(informationCalls.length, 1, "选择目录后询问一次是否同时加入 VS Code");
assert.equal(informationCalls[0]!.options?.modal, true);
assert.equal(workspaceUpdateCalls.length, 0, "未确认时不能修改 VS Code 工作区根");
assert.equal((await action({ kind: "check", folders: [other] }, "b")).error, "denied");
assert.equal((await action({ kind: "reveal", path: other })).error, undefined);
assert.deepEqual(executedCommands, ["revealFileInOS"]);
assert.deepEqual(calls, ["workspace/checkResources"], "选择文件夹不触发创建和保存");
assert.equal(
  membershipNotifications,
  beforeReadOnlyActions,
  "检查、授权失败、定位与选择都不改目录归属，不通知根目录装饰刷新",
);
const edit = { kind: "save", title: "Chat tools", folders: [root, extra, candidate] } as const;
const beforePartial = membershipNotifications;
const partial = await action({ ...edit, folders: [...edit.folders], base: items[0] });
assert.equal(partial.error, "partial");
assert.equal(partial.saved?.title, edit.title);
assert.equal(membershipNotifications, beforePartial, "只改名且未写入目录的保存不通知装饰刷新");
const renamed = workspace();
assert.deepEqual(controller.snapshotFor("b").workspace?.management?.items[0], partial.saved);
failUpdate = false;
const beforeSaved = membershipNotifications;
const saved = await action({ ...edit, folders: [...edit.folders], base: partial.saved });
assert.equal(saved.error, undefined);
assert.deepEqual(saved.saved?.folders, edit.folders);
assert.equal(membershipNotifications, beforeSaved + 1, "保存改变目录列表时只通知一次装饰刷新");
assert.deepEqual(controller.snapshotFor("b").workspace?.management?.items[0], saved.saved);
assert.deepEqual(calls.splice(1), ["workspace/rename", "workspace/updateEnvironment", "workspace/updateEnvironment"]);
const after = workspace();
assert.equal(state.viewSessions.size, 0, "管理操作不绑定会话");

const beforeSameFoldersEnvironment = membershipNotifications;
streams[0].onItem({ type: "environment", environment: {
  ...environment,
  resources: edit.folders.map(path => ({ kind: "dir", path })),
  updatedAt: "2026-12-23T12:00:01.000Z",
} });
assert.equal(
  membershipNotifications,
  beforeSameFoldersEnvironment,
  "目录列表未变的 environment 帧不通知装饰刷新",
);
// 选择器仍打开时，另一端先改变了目录归属。取消选择不应再次报告同一变化。
let cancelPicker!: () => void;
Object.assign(vscode.window, { showOpenDialog: () => new Promise<void>(resolve => { cancelPicker = resolve; }) });
const picking = action({ kind: "pick" });
const beforeEnvironmentNotify = membershipNotifications;
streams[0].onItem({ type: "environment", environment: {
  ...environment, resources: [{ kind: "dir", path: extra }], updatedAt: "2026-12-24T00:00:00.000Z",
} });
assert.equal(management()!.items[0].path, extra, "先收到环境增量就应刷新主目录");
assert.equal(membershipNotifications, beforeEnvironmentNotify + 1, "环境增量改变目录列表时只通知一次装饰刷新");
cancelPicker();
const cancelled = await picking;
assert.equal(cancelled.error, undefined);
assert.equal(cancelled.path, undefined);
assert.equal(membershipNotifications, beforeEnvironmentNotify + 1, "只读选择返回不重复通知装饰");
assert.deepEqual(controller.workspaceMembershipSnapshot(), [{ path: extra, folders: [extra] }]);
assert.equal((await action({ kind: "save", base: items[0], folders: [root, extra], title: "old" })).error, "stale");
const beforeStreamReset = membershipNotifications;
state.openWorkspaceStream();
assert.equal(management(), undefined);
assert.equal(membershipNotifications, beforeStreamReset + 1, "断开工作区流清空目录归属时只通知一次装饰刷新");
streams[0].onItem(baseline);
assert.equal(management(), undefined, "旧流不能恢复管理能力");
state.target = { kind: "external" };
streams[1].onItem(baseline);
assert.equal(management()!.local, true, "外部连接与扩展宿主同环境，管理本机目录不按 URL 区分");
await openWorkspace("b");
assert.equal(opens().at(-1)?.target, "b", "旧流失效后释放工作区面板");
await closeWorkspace("b");
await openWorkspace("a");
assert.equal((await action({ kind: "pick" })).error, "stale");
const epoch = management()!.generation;
const pick = () => action({ kind: "pick" }, "a", epoch);
const mark = (path: string, pending = true, workspaceId?: string) =>
  action({ kind: "setVscodeRootPending", path, pending, workspaceId }, "a", epoch);
// 管理本机目录不区分 URL：合法、非法、回环与非回环外部地址都同样打开本机选择器。
Object.assign(vscode.window, { showOpenDialog: async () => undefined });
for (const url of [
  "invalid", "ftp://127.0.0.1", "http://localhost.example.org", "http://127.0.0.1.example.org",
  "http://127.0.0.1@example.org", "https://example.org/127.0.0.1",
  "https://127.0.0.1:3080/dsh", "http://localhost", "http://127.0.0.2", "http://[::1]",
]) {
  client.baseUrl = url;
  assert.equal(management()!.local, true, `${url}：管理本机目录不按 URL 区分`);
  assert.equal(workspace().canPickOther, true, `${url}：可选新会话目录`);
  const cancelledPick = await pick();
  assert.equal(cancelledPick.error, undefined, `${url}：打开本机目录选择器`);
  assert.equal(cancelledPick.path, undefined, `${url}：取消不返回路径`);
}
assert.equal(
  (await action({ kind: "check", folders: [other] }, "a", epoch)).error,
  "denied",
  "未由本页选择器选出的目录仍不能写入",
);
client.baseUrl = "https://example.org/127.0.0.1";
const markedExternal = await mark(extra, true, "ws");
assert.equal(markedExternal.error, undefined, "外部 URL 连接允许快捷加入 VS Code");
assert.equal(markedExternal.vscodeRoot, true);
assert.equal((await mark(extra, false, "ws")).error, undefined);
Object.assign(vscode.workspace, { isTrusted: false });
assert.equal(management()!.local, false, "未受信任窗口");
assert.equal(workspace().canPickOther, true, "未受信任窗口的入口由管理权限拒绝");
assert.equal((await pick()).error, "denied", "未受信任窗口");
Object.assign(vscode.workspace, { isTrusted: true });
assert.equal(management()!.local, true, "受信任窗口恢复本机目录管理权限");
Object.assign(vscode.env, { remoteName: "ssh-remote" });
assert.equal(management()!.local, false, "VS Code 远程窗口不能管理本机目录");
assert.equal(workspace().canPickOther, false, "VS Code 远程窗口不开放本机目录入口");
assert.equal((await pick()).error, "denied", "远程窗口");
Object.assign(vscode.env, { remoteName: undefined });
assert.equal(management()!.local, true, "本机窗口恢复本机目录管理权限");
state.viewSessions.set("a", "session");
state.scopes.set("session", { workingDirectoryHost: { id: "remote", cwd: root } });
const hostView = workspaceView("a");
assert.equal(hostView.management?.local, false, "会话另选执行主机时不能管理本机目录");
assert.equal(hostView.canPickOther, false, "会话另选执行主机不开放本机目录入口");
assert.equal((await pick()).error, "denied", "远端执行主机");
state.scopes.delete("session");
state.viewSessions.delete("a");
assert.equal(management()!.local, true, "回到本机执行后恢复本机目录管理权限");

// 单根下，新增目录既不在现有环境内也不是根，必须由该页重新选择。
Object.assign(vscode.workspace, { workspaceFolders: roots.slice(0, 1) });
const externalRoot = workspace();
assert.equal(externalRoot.management!.local, true, "单根外部 URL 连接仍可管理本机目录");
const initialCheck = await action({ kind: "check", folders: [root, extra] }, "a", epoch);
assert.deepEqual(initialCheck.unavailable, []);
const folders = [root, extra, candidate];
assert.equal((await action({ kind: "check", folders: [other] }, "a", epoch)).error, "denied", "重新打开面板后未选出的目录仍需重新选择");
assert.equal((await action({ kind: "check", folders }, "a", epoch)).error, "denied");
Object.assign(vscode.window, { showOpenDialog: async () => [vscode.Uri.file(candidate)] });
setInformationResponder((call) => call.items[0]);
const picked = await pick();
setInformationResponder(() => undefined);
assert.equal(picked.path, candidate);
assert.equal(picked.vscodeRoot, true, "原生询问确认后只记下待追加，不立即改根目录");
assert.equal(workspaceUpdateCalls.length, 0, "pick 本身不修改 VS Code 工作区根");
assert.equal((await mark(candidate, false)).error, undefined, "原生询问的同意也可撤回");
assert.equal((await action({ kind: "reveal", path: candidate }, "a", epoch)).error, undefined, "撤回不清除选择资格");
const deferredPick = await mark(candidate);
assert.equal(deferredPick.error, undefined, "本页选择器选出的目录可在目录行快捷标记保存后加入");
assert.equal(deferredPick.vscodeRoot, true);
assert.equal(workspaceUpdateCalls.length, 0, "延迟确认不立即修改 VS Code 根目录");
assert.equal((await action({ kind: "check", folders }, "b", epoch)).error, "denied", "选择只对本页有效");
const rechecked = await action({ kind: "check", folders }, "a", epoch);
assert.deepEqual(rechecked.unavailable, []);
assert.equal((await action({ kind: "reveal", path: candidate }, "a", epoch)).error, undefined);
const beforeConcurrentSave = membershipNotifications;
const saving = action(
  { kind: "save", base: items[0], title: row.title, folders, vscodeRoots: [candidate] },
  "a",
  epoch,
);
// 同一份目录变更先由工作区流推送，再收到保存回执。
streams[1].onItem({ type: "environment", environment: {
  ...environment, resources: folders.map(path => ({ kind: "dir", path })),
} });
assert.equal(membershipNotifications, beforeConcurrentSave + 1, "先到的推送应立即通知装饰");
const updated = await saving;
assert.equal(updated.error, undefined);
assert.deepEqual(updated.saved?.folders, folders);
assert.equal(membershipNotifications, beforeConcurrentSave + 1, "同一次变更的保存回执不重复通知装饰");
assert.deepEqual(
  controller.workspaceMembershipSnapshot(),
  [{ path: root, folders }],
  "保存成功后的完整目录列表立即成为根目录装饰依据",
);
assert.equal(workspaceUpdateCalls.length, 1, "DSH 保存成功后才追加 VS Code 根目录");
assert.equal(workspaceUpdateCalls[0]!.start, 1);
assert.equal(workspaceUpdateCalls[0]!.deleteCount, 0);
assert.deepEqual(workspaceUpdateCalls[0]!.additions.map((entry) => entry.uri.fsPath), [candidate]);
Object.assign(vscode.workspace, { workspaceFolders: roots });
const promptsBefore = informationCalls.length;
const alreadyRoot = await pick();
assert.equal(alreadyRoot.path, candidate);
assert.equal(alreadyRoot.vscodeRoot, undefined);
assert.equal(informationCalls.length, promptsBefore, "已是 VS Code 根目录的文件夹不再询问");
const alreadyQuickRoot = await mark(candidate, true, "ws");
assert.equal(alreadyQuickRoot.error, undefined);
assert.equal(alreadyQuickRoot.vscodeRoot, undefined, "已是 VS Code 根目录时不重复追加");
assert.equal(alreadyQuickRoot.path, undefined);

// 快捷加入只认声明的已保存工作区目录或本页选择器选出的目录。
const quickAddBefore = workspaceUpdateCalls.length;
assert.equal(
  (await mark(other, true, "ws")).error,
  "denied",
  "目录不在该 DSH 工作区时不能标记",
);
assert.equal(
  (await mark(extra, true, "missing")).error,
  "stale",
  "工作区已不存在时不能记下待加入",
);
assert.equal(
  (await mark(extra)).error,
  "denied",
  "未由本页选出的目录必须指明所属工作区",
);
assert.equal(
  (await mark(unlisted, true, "ws")).error,
  "denied",
  "非本页选出的新目录不能只凭界面回传获得同意",
);
assert.equal(
  (await mark(unlisted)).error,
  "denied",
  "未选出的路径不能延迟加入",
);
assert.equal(workspaceUpdateCalls.length, quickAddBefore, "被拒绝的快捷添加不修改 VS Code 根目录");

const marked = await mark(extra, true, "ws");
assert.equal(marked.vscodeRoot, true);
const undone = await mark(extra, false, "ws");
assert.equal(undone.error, undefined);
assert.equal(undone.vscodeRoot, undefined);
const saveExtra = () => action({
  kind: "save", base: updated.saved, title: row.title, folders, vscodeRoots: [extra],
}, "a", epoch);
assert.equal((await saveExtra()).error, "denied", "保存回传已撤回的目录不能恢复授权");
assert.equal((await mark(extra, true, "ws")).vscodeRoot, true);
await closeWorkspace("a");
await openWorkspace("a");
assert.equal((await saveExtra()).error, "denied", "关闭再打开不能继承旧同意");
assert.equal((await mark(extra, true, "ws")).vscodeRoot, true);
assert.equal(workspaceUpdateCalls.length, quickAddBefore, "未修改 DSH 草稿也必须等待保存");
const callsBeforeSave = calls.length;
assert.equal((await saveExtra()).error, undefined);
assert.equal(calls.length, callsBeforeSave, "只追加根目录不写 DSH");
assert.equal(workspaceUpdateCalls.length, quickAddBefore + 1);
assert.equal(workspaceUpdateCalls[quickAddBefore]!.start, 2);
assert.equal(workspaceUpdateCalls[quickAddBefore]!.deleteCount, 0);
assert.deepEqual(
  workspaceUpdateCalls[quickAddBefore]!.additions.map((entry) => entry.uri.fsPath),
  [extra],
);

// 当前镜像再加入一个未成为 VS Code 根的目录，验证延迟确认只在 DSH 保存成功后追加。
streams[1].onItem({
  type: "environment",
  environment: {
    ...environment,
    resources: [root, extra, candidate, extra2].map((path) => ({ kind: "dir", path })),
    updatedAt: "2026-12-24T00:00:02.000Z",
  },
});
const rowForDefer = management()!.items[0]!;
assert.deepEqual(rowForDefer.folders, [root, extra, candidate, extra2]);
const updateBeforeDefer = workspaceUpdateCalls.length;
const deferred = await mark(extra2, true, "ws");
assert.equal(deferred.error, undefined);
assert.equal(deferred.vscodeRoot, true);
assert.equal(deferred.path, undefined, "延迟追加回执不触发立即写根目录");
assert.equal(workspaceUpdateCalls.length, updateBeforeDefer, "延迟确认不立即修改 VS Code 根目录");
const saveDeferred = () => action({
  kind: "save",
  base: rowForDefer,
  title: rowForDefer.title,
  folders: rowForDefer.folders!,
  vscodeRoots: [extra2],
}, "a", epoch);
state.viewSessions.set("a", "session");
state.scopes.set("session", { workingDirectoryHost: { id: "remote", cwd: root } });
assert.equal((await saveDeferred()).error, "denied", "同一连接切到远端后不得消费本机同意");
assert.equal(workspaceUpdateCalls.length, updateBeforeDefer);
state.scopes.delete("session");
state.viewSessions.delete("a");
assert.equal((await saveDeferred()).error, "denied", "本机权限恢复不能复用之前的同意");
assert.equal((await mark(extra2, true, "ws")).vscodeRoot, true);
const savedDeferred = await saveDeferred();
assert.equal(savedDeferred.error, undefined);
assert.equal(workspaceUpdateCalls.length, updateBeforeDefer + 1, "保存成功后才追加延迟确认的根目录");
assert.equal(workspaceUpdateCalls[updateBeforeDefer]!.start, 3);
assert.equal(workspaceUpdateCalls[updateBeforeDefer]!.deleteCount, 0);
assert.deepEqual(
  workspaceUpdateCalls[updateBeforeDefer]!.additions.map((entry) => entry.uri.fsPath),
  [extra2],
);
Object.assign(vscode.workspace, { workspaceFolders: roots });
client.baseUrl = "";
streams[1].onEnd();
assert.equal(management(), undefined, "丢失工作区流后不能继续编辑旧清单");
assert.equal(controller.workspaceMembershipSnapshot(), undefined, "失去工作区流后清空 DSH 归属装饰");
assert.deepEqual(calls, ["workspace/checkResources", "workspace/checkResources", "workspace/checkResources", "workspace/updateEnvironment"]);

// 会话列表早于工作区基线返回，不能先按旧代选择同路径的第一条空壳或抢先注册。
state.target = { kind: "internal" };
state.openWorkspaceStream();
let registered = false;
Object.assign(client, { createWorkspace: async () => {
  registered = true;
  return { workspace: { workspaceId: "legacy" } };
} });
const pending = controller.newSession("a");
await Promise.resolve();
assert.equal(registered, false);
streams[2].onItem({ ...baseline, value: {
  ...baseline.value,
  items: [row, { ...row, workspaceId: "second", defaultEnvironmentId: "env2", sessionIds: [] }],
  environments: [environment, { ...environment, environmentId: "env2" }],
} });
await pending;
assert.equal(management()?.items.length, 2);
assert.equal(registered, false, "迟到的同路径多工作区基线要求选择，不自动登记");
assert.equal(state.viewSessions.size, 0);

// 正常结束已建立的新版流、网络故障和残缺首帧都不是旧版证据。下次显式操作重试。
streams[2].onEnd();
const interrupted = controller.newSession("a");
assert.equal(streams.length, 4);
streams[3].onItem({ type: "baseline", value: {} });
await Promise.resolve();
streams[3].onError({ code: "stream/socket-closed", message: "closed" });
await interrupted;
assert.equal(registered, false, "流中断不能按旧版登记");
const recovered = controller.newSession("a");
assert.equal(streams.length, 5);
let createdIn: string | undefined;
Object.assign(client, { createSession: async (target: { workspaceId?: string }) => {
  createdIn = target.workspaceId;
  streams[4].onEnd(); // 在途回执不再属于当前流。
  return { sessionId: "late" };
} });
streams[4].onItem({ type: "baseline", value: { items: [] } });
await recovered;
assert.equal(registered, true, "确认旧版后可以继续按路径登记");
assert.equal(createdIn, "legacy");
assert.equal(state.viewSessions.size, 0, "流结束后不绑定迟到的创建回执");

if (process.argv.includes("--preview")) {
  // 同一外部连接，改变 VS Code 打开的文件夹，输出真实控制器的管理与历史投影。
  state.target = { kind: "external" };
  state.openWorkspaceStream();
  const projects = [
    { ...row, sessionIds: ["session", "archived"] },
    { ...row, workspaceId: "tools", title: "Tools", path: candidate, defaultEnvironmentId: "tools", sessionIds: ["scripts"] },
    { ...row, workspaceId: "outside", title: "Outside", path: other, defaultEnvironmentId: "outside", sessionIds: [] },
  ];
  streams.at(-1)!.onItem({ type: "baseline", value: {
    ...baseline.value, items: projects, archivedSessionIds: ["archived"],
    environments: [environment, ...projects.slice(1).map(project => ({
      ...time, environmentId: project.defaultEnvironmentId, resources: [{ kind: "dir", path: project.path }],
    }))],
  } });
  const sessions = [
    { sessionId: "session", title: "Grouped", cwd: root }, { sessionId: "archived", title: "Archived", cwd: root },
    { sessionId: "scripts", title: "Build scripts", cwd: candidate }, { sessionId: "loose", title: "Loose", cwd: extra },
  ].map(({ title, ...item }, i) => ({
    ...item, projections: { values: { title } }, updatedAt: Date.now() - i * 1000, running: false, blank: false,
  }));
  Object.assign(client, { listSessions: async () => ({ items: sessions }) });
  await controller.handle({ type: "listSessions" }, "a");
  const snapshot = (workspaceFolders: typeof roots) => {
    Object.assign(vscode.workspace, { workspaceFolders });
    const { workspace, history } = controller.snapshotFor("a");
    return { workspace, history };
  };
  const single = snapshot(roots.slice(0, 1));
  const empty = snapshot([]);
  state.viewSessions.set("a", "scripts");
  const multi = snapshot(roots);
  await controller.handle({ type: "historyScope", scope: { kind: "roots" } }, "a");
  const allRoots = snapshot(roots);
  state.viewSessions.delete("a");
  console.log(JSON.stringify({
    workspace: before, checked, renamed, partial, saved, after, single, multi, empty, allRoots,
    externalRoot, initialCheck, picked, rechecked, updated, marked, undone,
  }));
}
stopMembership.dispose();
