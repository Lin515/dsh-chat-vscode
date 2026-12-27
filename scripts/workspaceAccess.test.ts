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
const beforeEnvironmentNotify = membershipNotifications;
streams[0].onItem({ type: "environment", environment: {
  ...environment, resources: [{ kind: "dir", path: extra }], updatedAt: "2026-12-24T00:00:00.000Z",
} });
assert.equal(management()!.items[0].path, extra, "先收到环境增量就应刷新主目录");
assert.equal(membershipNotifications, beforeEnvironmentNotify + 1, "环境增量改变目录列表时只通知一次装饰刷新");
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
assert.equal(management()!.local, false);
assert.equal((await action({ kind: "pick" })).error, "stale");
assert.equal((await action({ kind: "pick" }, "a", management()!.generation)).error, "denied");
assert.equal((await action({ kind: "check", folders: [other] }, "a", management()!.generation)).error, "denied");

// 目录管理和会话目录选择使用同一条当前连接判据。
const epoch = management()!.generation;
const pick = () => action({ kind: "pick" }, "a", epoch);
for (const url of [
  "invalid", "ftp://127.0.0.1", "http://localhost.example.org", "http://127.0.0.1.example.org",
  "http://127.0.0.1@example.org", "https://example.org/127.0.0.1",
]) {
  client.baseUrl = url;
  assert.equal(management()!.local, false, url);
  assert.equal(workspace().canPickOther, false, url);
  assert.equal((await pick()).error, "denied", url);
}
for (const url of ["https://127.0.0.1:3080/dsh", "http://localhost", "http://127.0.0.2", "http://[::1]"]) {
  client.baseUrl = url;
  assert.equal(management()!.local, true, url);
  assert.equal(workspace().canPickOther, true, url);
}
client.baseUrl = "invalid";
assert.equal(
  (await action({ kind: "addVscodeRoot", workspaceId: "ws", path: extra, defer: true }, "a", epoch)).error,
  "denied",
  "非本机连接不能快捷加入 VS Code",
);
client.baseUrl = "http://127.0.0.1:3080";
Object.assign(vscode.workspace, { isTrusted: false });
assert.equal((await pick()).error, "denied", "未受信任窗口");
Object.assign(vscode.workspace, { isTrusted: true });
Object.assign(vscode.env, { remoteName: "ssh-remote" });
assert.equal((await pick()).error, "denied", "远程窗口");
Object.assign(vscode.env, { remoteName: undefined });
state.viewSessions.set("a", "session");
state.scopes.set("session", { workingDirectoryHost: { id: "remote", cwd: root } });
assert.equal((await pick()).error, "denied", "远端执行主机");
state.scopes.delete("session");
state.viewSessions.delete("a");

// 单根下，新增目录既不在现有环境内也不是根，必须由该页重新选择。
Object.assign(vscode.workspace, { workspaceFolders: roots.slice(0, 1) });
const loopback = workspace();
assert.equal(loopback.management!.local, true);
const initialCheck = await action({ kind: "check", folders: [root, extra] }, "a", epoch);
assert.deepEqual(initialCheck.unavailable, []);
const folders = [root, extra, candidate];
assert.equal((await action({ kind: "check", folders: [other] }, "a", epoch)).error, "denied", "旧连接授权失效");
assert.equal((await action({ kind: "check", folders }, "a", epoch)).error, "denied");
Object.assign(vscode.window, { showOpenDialog: async () => [vscode.Uri.file(candidate)] });
setInformationResponder((call) => call.items[0]);
const picked = await pick();
setInformationResponder(() => undefined);
assert.equal(picked.path, candidate);
assert.equal(picked.vscodeRoot, true, "原生询问确认后只记下待追加，不立即改根目录");
assert.equal(workspaceUpdateCalls.length, 0, "pick 本身不修改 VS Code 工作区根");
const deferredPick = await action({ kind: "addVscodeRoot", path: candidate, defer: true }, "a", epoch);
assert.equal(deferredPick.error, undefined, "本页选择器选出的目录可在目录行快捷标记保存后加入");
assert.equal(deferredPick.vscodeRoot, true);
assert.equal(workspaceUpdateCalls.length, 0, "延迟确认不立即修改 VS Code 根目录");
assert.equal((await action({ kind: "check", folders }, "b", epoch)).error, "denied", "选择只对本页有效");
const rechecked = await action({ kind: "check", folders }, "a", epoch);
assert.deepEqual(rechecked.unavailable, []);
assert.equal((await action({ kind: "reveal", path: candidate }, "a", epoch)).error, undefined);
const updated = await action(
  { kind: "save", base: items[0], title: row.title, folders, vscodeRoots: [candidate] },
  "a",
  epoch,
);
assert.deepEqual(updated.saved?.folders, folders);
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
const alreadyQuickRoot = await action({ kind: "addVscodeRoot", workspaceId: "ws", path: candidate }, "a", epoch);
assert.equal(alreadyQuickRoot.error, undefined);
assert.equal(alreadyQuickRoot.vscodeRoot, undefined, "已是 VS Code 根目录时不重复追加");
assert.equal(alreadyQuickRoot.path, undefined);

// 快捷加入 VS Code：立即追加只认当前 DSH 工作区目录列表，延迟确认只认本页明确点击过的目录。
const quickAddBefore = workspaceUpdateCalls.length;
assert.equal(
  (await action({ kind: "addVscodeRoot", workspaceId: "ws", path: other }, "a", epoch)).error,
  "stale",
  "目录已不在该 DSH 工作区时立即追加按失效拒绝",
);
assert.equal(
  (await action({ kind: "addVscodeRoot", workspaceId: "missing", path: extra, defer: true }, "a", epoch)).error,
  "stale",
  "工作区已不存在时不能记下待加入",
);
assert.equal(
  (await action({ kind: "addVscodeRoot", path: extra }, "a", epoch)).error,
  "denied",
  "立即追加必须指明所属工作区",
);
assert.equal(
  (await action({ kind: "addVscodeRoot", workspaceId: "ws", path: unlisted, defer: true }, "a", epoch)).error,
  "denied",
  "非本页选出的新目录不能只凭界面回传获得同意",
);
assert.equal(
  (await action({ kind: "addVscodeRoot", path: unlisted, defer: true }, "a", epoch)).error,
  "denied",
  "未选出的路径不能延迟加入",
);
assert.equal(workspaceUpdateCalls.length, quickAddBefore, "被拒绝的快捷添加不修改 VS Code 根目录");

const addImmediate = await action({ kind: "addVscodeRoot", workspaceId: "ws", path: extra }, "a", epoch);
assert.equal(addImmediate.error, undefined);
assert.equal(addImmediate.vscodeRoot, true, "目录行快捷添加接受立即追加");
assert.equal(addImmediate.path, extra);
assert.equal(workspaceUpdateCalls.length, quickAddBefore + 1, "立即追加在回执之后修改 VS Code 根目录");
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
const deferred = await action({ kind: "addVscodeRoot", workspaceId: "ws", path: extra2, defer: true }, "a", epoch);
assert.equal(deferred.error, undefined);
assert.equal(deferred.vscodeRoot, true);
assert.equal(deferred.path, undefined, "延迟追加回执不触发立即写根目录");
assert.equal(workspaceUpdateCalls.length, updateBeforeDefer, "延迟确认不立即修改 VS Code 根目录");
const savedDeferred = await action({
  kind: "save",
  base: rowForDefer,
  title: rowForDefer.title,
  folders: rowForDefer.folders,
  vscodeRoots: [extra2],
}, "a", epoch);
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
    loopback, initialCheck, picked, rechecked, updated,
  }));
}
stopMembership.dispose();
