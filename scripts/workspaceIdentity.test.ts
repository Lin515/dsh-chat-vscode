/**
 * 0.4.0-alpha.1 工作区身份（按 workspaceId + 主目录）的离线行为回归。
 *
 * 新版服务端有值（测试里替换 `managedWorkspaces()` 返回快照）时：
 * - 选根 / 选择工作区优先按身份，重复路径未选不猜、不静默退回 cwd；
 * - 新建、同步 / 异步空壳复用、认领都核对工作区成员与主目录，同路径未分组 / 他组空壳不复用；
 * - 工作区快照变化只重对齐失效空白，不动已有会话与草稿；
 * - 恢复失效空白时改去工作区主目录的空壳。
 * `managedWorkspaces()` 返回 undefined 时保持旧版按路径行为。
 */
import assert from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DshApiError } from "../src/dsh/client";
import type { ManagedWorkspace } from "../src/shared/workspaceManagement";
import { quickPickCalls, resetQuickPick, setQuickPickResponder } from "./vscodeTestStub";

process.on("unhandledRejection", (error) => {
  console.error("[workspaceIdentity] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

const { ChatController } = await import("../src/dsh/controller");
const vscode = await import("vscode");

const ROOT_A = "C:\\work\\alpha";
const ROOT_B = "C:\\work\\beta";

interface Row {
  sessionId: string;
  cwd: string;
  blank: boolean;
  updatedAt: number;
  running: boolean;
  projections?: { values?: Record<string, unknown> };
}

interface CreateCall {
  target: { workspaceId?: string; cwd?: string; agentPreset?: string };
  reuse?: string;
}

function samePath(left: string | undefined, right: string | undefined): boolean {
  if (left === undefined || right === undefined) return false;
  return keyFor(left) === keyFor(right);
}

function keyFor(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function fakeClient(initialRows: Row[], workspacePaths: Map<string, string>, memberships: Map<string, string[]>) {
  const rows = initialRows;
  const calls: string[] = [];
  const createCalls: CreateCall[] = [];
  const createdWorkspaces: string[] = [];
  const workspaceStreams: {
    onItem(value: unknown): void;
    onEnd(): void;
    onError(error: { code: string; message: string }): void;
  }[] = [];
  let autoWorkspace = 0;
  return {
    rows,
    calls,
    createCalls,
    createdWorkspaces,
    workspaceStreams,
    async createWorkspace(path: string) {
      calls.push("workspace/create");
      createdWorkspaces.push(path);
      autoWorkspace += 1;
      const workspaceId = `ws-auto-${autoWorkspace}`;
      workspacePaths.set(workspaceId, path);
      memberships.set(workspaceId, []);
      return { workspace: { workspaceId } };
    },
    async createSession(
      target: { workspaceId?: string; cwd?: string; agentPreset?: string },
      reuse?: string,
    ) {
      calls.push("session/create");
      createCalls.push({ target: { ...target }, reuse });
      if (reuse !== undefined) {
        const row = rows.find((item) => item.sessionId === reuse);
        if (row?.blank === true) {
          if (target.workspaceId !== undefined) {
            const main = workspacePaths.get(target.workspaceId);
            const members = memberships.get(target.workspaceId) ?? [];
            if (members.includes(reuse) && samePath(row.cwd, main)) return { sessionId: reuse };
          } else if (
            target.cwd !== undefined &&
            samePath(row.cwd, target.cwd) &&
            ![...memberships.values()].some((members) => members.includes(reuse))
          ) {
            return { sessionId: reuse };
          }
        }
      }
      const sessionId = `new-${rows.length + 1}`;
      const cwd = target.workspaceId !== undefined
        ? (workspacePaths.get(target.workspaceId) ?? "")
        : (target.cwd ?? "");
      rows.push({
        sessionId,
        cwd,
        blank: true,
        updatedAt: Date.now() + rows.length,
        running: false,
      });
      return { sessionId };
    },
    async listSessions() {
      calls.push("session/list");
      return { items: rows.map((row) => ({ ...row })) };
    },
    async selectModel(sessionId: string) {
      calls.push("session/selectModel");
      return { selected: { provider: "p", model: "m" } };
    },
    async prompt(sessionId: string) {
      calls.push("session/prompt");
      const row = rows.find((item) => item.sessionId === sessionId);
      if (row) row.blank = false;
      return { accepted: true };
    },
    async request(method: string, params?: Record<string, unknown>) {
      calls.push(method);
      if (method === "agentPresets/list") return { presets: [] };
      if (method === "session/projections") return { values: {} };
      if (method === "commands/execute") {
        return { commandId: "cmd-1", result: { kind: "success", text: String(params?.line ?? "") } };
      }
      const agentId = String(params?.agentId ?? "");
      if (rows.some((row) => row.sessionId === agentId)) {
        if (method === "commands/list") return [{ name: "plan", description: "plan" }];
        if (method === "fileReferences/list") return [];
        if (method === "sessionReferenceResolver/candidates") return [];
        if (method === "skills/list") return { skills: [] };
      }
      return undefined;
    },
    async sessionProjections() {
      return { values: {} };
    },
    async getJson() {
      return undefined;
    },
    async settingsDescribe() {
      return {
        namespaces: [
          { ns: "agent-default-model", value: { provider: "prov", model: "model-default" } },
          { ns: "permission", value: { defaultPreset: "workspace-write" } },
        ],
      };
    },
    followSession(sessionId: string, handler: { onItem(value: unknown): void }) {
      const row = rows.find((item) => item.sessionId === sessionId);
      handler.onItem({
        type: "snapshot",
        header: { version: 3, id: sessionId, createdAt: 1, cwd: row?.cwd ?? "", isSeeded: false },
        cursor: 0,
        records: [],
        hasMore: false,
        projections: { asOfSeq: 0, values: {} },
      });
      return { cancel() {} };
    },
    followJobs() {
      return { cancel() {} };
    },
    followControl() {
      return { cancel() {} };
    },
    openStream(method: string, _request: unknown, callbacks: typeof workspaceStreams[number]) {
      calls.push(method);
      if (method === "workspace/follow") workspaceStreams.push(callbacks);
      return { cancel() {} };
    },
  };
}

const fakeServer = () => ({
  externalUrl: undefined,
  commandConfigured: true,
  onHeartbeat() {},
  snapshot() {
    return { status: { info: undefined }, supervisorAlive: false };
  },
});

const fakeMemento = () => {
  const map = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => (map.has(key) ? map.get(key) : fallback),
    update: async (key: string, value: unknown) => {
      map.set(key, value);
    },
    keys: () => [...map.keys()],
  };
};

interface Captured {
  target: string;
  frame: Record<string, unknown>;
}

interface Harness {
  c: any;
  client: ReturnType<typeof fakeClient>;
  frames: Captured[];
  managed: { value: ManagedWorkspace[] | undefined };
  workspacePaths: Map<string, string>;
  memberships: Map<string, string[]>;
}

function managed(workspaceId: string, path: string, extra: Partial<ManagedWorkspace> = {}): ManagedWorkspace {
  return { workspaceId, path, title: workspaceId, sessionCount: 0, ...extra };
}

function makeHarness(options: {
  folders: string[];
  managed?: ManagedWorkspace[];
  rows?: Row[];
  memberships?: { workspaceId: string; path: string; sessionIds: string[] }[];
  workspacePaths?: Map<string, string>;
  views?: string[];
}): Harness {
  vscode.workspace.workspaceFolders = options.folders.map((path) => ({ uri: { fsPath: path } }));
  const memberships = new Map<string, string[]>();
  const workspacePaths = options.workspacePaths ?? new Map<string, string>();
  for (const row of options.memberships ?? []) {
    memberships.set(row.workspaceId, [...row.sessionIds]);
    workspacePaths.set(row.workspaceId, row.path);
  }
  const client = fakeClient(options.rows ?? [], workspacePaths, memberships);
  const controller = new ChatController(
    fakeServer() as never,
    () => undefined,
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: Captured[] = [];
  (controller as any).subscribe((target: string, frame: Record<string, unknown>) => frames.push({ target, frame }));
  const c = controller as any;
  c.client = client as never;
  c.connection = "connected";
  c.workspaces = (options.memberships ?? []).map((row) => ({
    workspaceId: row.workspaceId,
    path: row.path,
    sessionIds: [...row.sessionIds],
  }));
  const managedRef = { value: options.managed };
  c.managedWorkspaces = () => managedRef.value;
  for (const viewId of options.views ?? []) c.bindView(viewId);
  return { c, client, frames, managed: managedRef, workspacePaths, memberships };
}

function blank(sessionId: string, cwd: string, preset?: string): Row {
  return {
    sessionId,
    cwd,
    blank: true,
    updatedAt: 1,
    running: false,
    ...(preset === undefined ? {} : { projections: { values: { agentPreset: preset } } }),
  };
}

function content(sessionId: string, cwd: string): Row {
  return { sessionId, cwd, blank: false, updatedAt: 2, running: false };
}

async function waitFor(predicate: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

function notificationTexts(frames: Captured[]): string[] {
  const texts: string[] = [];
  for (const { frame } of frames) {
    if (frame.type !== "patch") continue;
    const list = (frame.patch as { notifications?: { text?: unknown }[] } | undefined)?.notifications;
    if (Array.isArray(list)) {
      for (const item of list) if (typeof item?.text === "string") texts.push(item.text);
    }
  }
  return texts;
}

console.log("workspaceIdentity: 按工作区身份选根、复用、认领与重对齐（离线）");

// ---------- 1. 旧版：managedWorkspaces 无值，行为不变 ----------
{
  const h = makeHarness({ folders: [ROOT_A], rows: [], memberships: [] });
  assert.strictEqual(h.c.managedWorkspaces(), undefined);
  h.c.bindView("v1");
  await h.c.handle({ type: "newSession" }, "v1");
  assert.strictEqual(h.client.rows.length, 1);
  assert.deepStrictEqual(h.client.createdWorkspaces, [ROOT_A], "旧版仍按路径登记工作区");
  assert.strictEqual(h.client.createCalls.at(-1)?.target.workspaceId, "ws-auto-1", "旧版按登记到的工作区建会话");
  assert.strictEqual(h.client.createCalls.at(-1)?.target.cwd, undefined);
  console.log("  旧版按路径行为不变 ✓");
}

// ---------- 2. selectedWorkspaceId：已有会话优先，未绑定按显式 ID / 根唯一匹配 ----------
{
  const h = makeHarness({
    folders: [ROOT_A, ROOT_B],
    managed: [managed("ws-a", ROOT_A), managed("ws-a2", ROOT_A), managed("ws-b", ROOT_B)],
    memberships: [
      { workspaceId: "ws-a", path: ROOT_A, sessionIds: ["s-a"] },
      { workspaceId: "ws-a2", path: ROOT_A, sessionIds: ["s-a2"] },
      { workspaceId: "ws-b", path: ROOT_B, sessionIds: ["s-b"] },
    ],
    views: ["v1", "v2", "v3", "v4", "v5", "v6"],
  });
  h.c.viewSessions.set("v1", "s-a");
  h.c.viewRootChoices.set("v1", { kind: "root", path: ROOT_B, workspaceId: "ws-b" });
  assert.strictEqual(h.c.selectedWorkspaceId("v1"), "ws-a", "已有会话按 this.workspaces[].sessionIds 优先");

  h.c.viewRootChoices.set("v2", { kind: "root", path: ROOT_A, workspaceId: "ws-a2" });
  assert.strictEqual(h.c.selectedWorkspaceId("v2"), "ws-a2", "未绑定按窗口显式工作区 ID");

  h.c.viewRootChoices.set("v3", { kind: "root", path: ROOT_B });
  assert.strictEqual(h.c.selectedWorkspaceId("v3"), "ws-b", "未绑定且无显式 ID 时按根唯一匹配");

  h.c.viewRootChoices.set("v4", { kind: "root", path: ROOT_A });
  assert.strictEqual(h.c.selectedWorkspaceId("v4"), undefined, "重复路径未选不盲猜");

  h.c.viewSessions.set("v5", "ungrouped-session");
  assert.strictEqual(h.c.selectedWorkspaceId("v5"), undefined, "已有未分组会话不退回按根猜");

  h.c.viewRootChoices.set("v6", { kind: "outside", path: ROOT_B });
  assert.strictEqual(h.c.selectedWorkspaceId("v6"), undefined, "工作区外目录不属于任何工作区");
  console.log("  selectedWorkspaceId：会话成员 > 显式 ID > 根唯一匹配，重复路径不猜 ✓");
}

// ---------- 3. 新建：只复用同工作区、主目录下的空壳 ----------
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A), managed("ws-a2", ROOT_A)],
    rows: [blank("blank-u", ROOT_A), blank("blank-a", ROOT_A), blank("blank-a2", ROOT_A)],
    memberships: [
      { workspaceId: "ws-a", path: ROOT_A, sessionIds: ["blank-a"] },
      { workspaceId: "ws-a2", path: ROOT_A, sessionIds: ["blank-a2"] },
    ],
    views: ["v1", "v2"],
  });
  h.c.viewRootChoices.set("v1", { kind: "root", path: ROOT_A, workspaceId: "ws-a" });
  await h.c.newSession("v1");
  assert.strictEqual(h.c.viewSessions.get("v1"), "blank-a", "只复用 ws-a 成员、同路径的空壳");
  assert.strictEqual(h.client.createCalls.at(-1)?.target.workspaceId, "ws-a");
  assert.strictEqual(h.client.createCalls.at(-1)?.reuse, "blank-a");
  assert.strictEqual(h.client.createCalls.at(-1)?.target.cwd, undefined, "认领工作区空壳不带 cwd");

  h.c.viewRootChoices.set("v2", { kind: "root", path: ROOT_A, workspaceId: "ws-a2" });
  await h.c.newSession("v2");
  assert.strictEqual(h.c.viewSessions.get("v2"), "blank-a2", "同路径的 ws-a 空壳不被 ws-a2 复用");
  console.log("  同路径不同工作区 / 未分组空壳不复用，只认领本组成员 ✓");
}

// ---------- 4. 同路径他组空壳不复用：没有本组空壳就按 workspaceId 新建 ----------
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A), managed("ws-a2", ROOT_A)],
    rows: [blank("blank-a", ROOT_A)],
    memberships: [
      { workspaceId: "ws-a", path: ROOT_A, sessionIds: ["blank-a"] },
      { workspaceId: "ws-a2", path: ROOT_A, sessionIds: [] },
    ],
    views: ["v1"],
  });
  h.c.viewRootChoices.set("v1", { kind: "root", path: ROOT_A, workspaceId: "ws-a2" });
  await h.c.newSession("v1");
  const created = h.client.createCalls.at(-1);
  assert.strictEqual(created?.reuse, undefined, "不认领 ws-a 的空壳");
  assert.strictEqual(created?.target.workspaceId, "ws-a2", "按目标工作区 ID 新建");
  assert.strictEqual(created?.target.cwd, undefined, "新版工作区新建不带 cwd");
  assert.notStrictEqual(h.c.viewSessions.get("v1"), "blank-a");
  console.log("  没有本组空壳时按 workspaceId 新建（不带 cwd） ✓");
}

// ---------- 5. 未分组目录不复用同路径的工作区空壳 ----------
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A)],
    rows: [blank("blank-a", ROOT_A)],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: ["blank-a"] }],
    views: ["v1"],
  });
  h.c.viewRootChoices.set("v1", { kind: "outside", path: ROOT_A });
  await h.c.newSession("v1");
  const created = h.client.createCalls.at(-1);
  assert.strictEqual(created?.reuse, undefined, "未分组目录不复用工作区成员空壳");
  assert.strictEqual(created?.target.cwd, ROOT_A, "未分组目录仍按 cwd 建会话");
  assert.strictEqual(created?.target.workspaceId, undefined);
  assert.notStrictEqual(h.c.viewSessions.get("v1"), "blank-a");
  console.log("  未分组目录不复用同路径工作区空壳 ✓");
}

// ---------- 6. 重复路径未选：新建时显式选择身份；普通换根仍不猜 ----------
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A, { title: "Same" }), managed("ws-a2", ROOT_A, { title: "Same" })],
    rows: [content("content-u", ROOT_A), content("content-other", ROOT_A)],
    memberships: [
      { workspaceId: "ws-a", path: ROOT_A, sessionIds: [] },
      { workspaceId: "ws-a2", path: ROOT_A, sessionIds: [] },
    ],
    views: ["v1", "v2", "v3", "v4", "v5", "v6"],
  });
  await h.c.refreshSessions();
  h.c.viewSessions.set("v1", "content-u");
  h.c.viewSessions.set("v2", "content-u");
  h.c.viewSessions.set("v3", "content-u");
  h.c.viewSessions.set("v4", "content-u");
  h.c.viewSessions.set("v5", "content-u");
  const before = h.c.viewSessions.get("v1");
  const createsBefore = h.client.createCalls.length;

  resetQuickPick();
  await h.c.newSession("v1");
  assert.strictEqual(quickPickCalls.length, 1, "同路径多工作区时新建先让用户显式选择");
  const items = quickPickCalls[0].items as { label: string; description?: string; workspaceId: string }[];
  assert.deepStrictEqual(
    items.map((item) => item.workspaceId).sort(),
    ["ws-a", "ws-a2"],
    "候选是当前根的全部同路径工作区",
  );
  assert.strictEqual(new Set(items.map((item) => item.label)).size, 2, "同名工作区在选择器里可区分");
  assert.ok(items.every((item) => item.label.includes(item.workspaceId)), "同名候选主文字带工作区 ID");
  assert.strictEqual(h.c.viewSessions.get("v1"), before, "重复路径未选时不先把窗口摘成空态");
  assert.strictEqual(h.client.createCalls.length, createsBefore, "不建会话、不退回 cwd");
  assert.ok(!notificationTexts(h.frames).includes("@workspaceChooseIdentity"), "新建不再提示去不可用的菜单");

  // 选择期间用户另有动作：过期，不动原会话也不写根选择。
  const choiceBefore = JSON.stringify(h.c.viewRootChoices.get("v2"));
  setQuickPickResponder((call) => {
    h.c.beginViewAction("v2");
    return (call.items as { workspaceId?: string }[]).find((item) => item.workspaceId === "ws-a2");
  });
  await h.c.newSession("v2");
  assert.strictEqual(h.c.viewSessions.get("v2"), "content-u", "过期的选择不动原会话");
  assert.strictEqual(h.client.createCalls.length, createsBefore, "过期的选择不新建");
  assert.strictEqual(JSON.stringify(h.c.viewRootChoices.get("v2")), choiceBefore, "过期的选择不写根");

  // 选择期间工作区流换代：同样过期。
  const generationBefore = h.c.workspaceGeneration;
  setQuickPickResponder((call) => {
    h.c.workspaceGeneration += 1;
    return (call.items as { workspaceId?: string }[]).find((item) => item.workspaceId === "ws-a2");
  });
  await h.c.newSession("v3");
  assert.strictEqual(h.c.viewSessions.get("v3"), "content-u", "工作区流换代后的选择不动原会话");
  assert.strictEqual(h.client.createCalls.length, createsBefore, "工作区流换代后不新建");
  h.c.workspaceGeneration = generationBefore;

  // 选择期间绑定被别的路径换掉：不覆盖。
  setQuickPickResponder((call) => {
    h.c.viewSessions.set("v4", "content-other");
    return (call.items as { workspaceId?: string }[]).find((item) => item.workspaceId === "ws-a2");
  });
  await h.c.newSession("v4");
  assert.strictEqual(h.c.viewSessions.get("v4"), "content-other", "选择期间的新绑定保留");
  assert.strictEqual(h.client.createCalls.length, createsBefore, "绑定变化后不新建");

  // 确认：按选定身份落壳（没有现成空壳时按 workspaceId 新建）。
  setQuickPickResponder((call) =>
    (call.items as { workspaceId?: string }[]).find((item) => item.workspaceId === "ws-a2"));
  await h.c.newSession("v5");
  const created = h.client.createCalls.at(-1);
  assert.strictEqual(created?.target.workspaceId, "ws-a2", "按选定身份落壳");
  assert.strictEqual(created?.target.cwd, undefined, "新版按工作区 ID 落壳不带 cwd");
  assert.strictEqual(h.c.viewSessions.get("v5"), h.client.rows.at(-1)?.sessionId, "窗口落到新建的空壳上");
  assert.strictEqual(h.c.viewRootChoices.get("v5")?.workspaceId, "ws-a2", "本窗新会话根记住所选身份");

  // 普通换根（未绑定窗口）重复路径仍不猜、仍提示目录菜单。
  h.frames.length = 0;
  const switchBefore = JSON.stringify(h.c.viewRootChoices.get("v6"));
  await h.c.switchRoot("v6", ROOT_A);
  assert.strictEqual(JSON.stringify(h.c.viewRootChoices.get("v6")), switchBefore, "重复路径未选的 switchRoot 不改根");
  assert.strictEqual(h.client.createCalls.length, createsBefore + 1, "重复路径未选不新建");
  assert.ok(notificationTexts(h.frames).includes("@workspaceChooseIdentity"), "普通换根仍提示选择");
  resetQuickPick();
  console.log("  重复路径未选：新建可显式选择，取消 / 过期不动原会话；普通换根仍不猜 ✓");
}

// ---------- 7. switchRoot：显式根 + ID 配对；同路径可切到另一个工作区；草稿不动 ----------
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A), managed("ws-b", ROOT_A), managed("ws-other", ROOT_B)],
    rows: [blank("blank-a", ROOT_A), blank("blank-b", ROOT_A)],
    memberships: [
      { workspaceId: "ws-a", path: ROOT_A, sessionIds: ["blank-a"] },
      { workspaceId: "ws-b", path: ROOT_A, sessionIds: ["blank-b"] },
      { workspaceId: "ws-other", path: ROOT_B, sessionIds: [] },
    ],
    views: ["v1"],
  });
  h.c.viewRootChoices.set("v1", { kind: "root", path: ROOT_A, workspaceId: "ws-a" });
  await h.c.newSession("v1");
  assert.strictEqual(h.c.viewSessions.get("v1"), "blank-a");
  h.c.drafts.set("blank-a", "旧空壳草稿");

  const beforePairing = h.client.createCalls.length;
  await h.c.switchRoot("v1", ROOT_A, "ws-other");
  assert.strictEqual(h.c.viewSessions.get("v1"), "blank-a", "根与 ID 不配对时拒绝切换");
  assert.strictEqual(h.client.createCalls.length, beforePairing, "拒绝的配对不发会话请求");

  await h.c.switchRoot("v1", ROOT_A, "ws-b");
  assert.strictEqual(h.c.viewSessions.get("v1"), "blank-b", "同路径按显式 ID 切到 ws-b 的空壳");
  const adopt = h.client.createCalls.at(-1);
  assert.strictEqual(adopt?.reuse, "blank-b");
  assert.strictEqual(adopt?.target.workspaceId, "ws-b");
  assert.strictEqual(adopt?.target.cwd, undefined);
  assert.strictEqual(h.c.drafts.get("blank-a"), "旧空壳草稿", "换根不搬旧空壳草稿");
  assert.strictEqual(h.c.drafts.get("blank-b"), undefined, "新空壳不继承旧草稿");
  assert.strictEqual(h.c.selectedWorkspaceId("v1"), "ws-b");
  console.log("  switchRoot 校验根与 ID 配对、同路径切换、草稿不搬 ✓");
}

// ---------- 8. 缓存 / 并发闸 / 明确按 ID 不静默退 cwd ----------
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-b", ROOT_B)],
    rows: [],
    memberships: [{ workspaceId: "ws-b", path: ROOT_B, sessionIds: [] }],
    views: ["v1"],
  });
  const target = { path: ROOT_A, key: keyFor(ROOT_A), registered: true };
  const first = await h.c.ensureWorkspace(target);
  const second = await h.c.ensureWorkspace(target);
  assert.strictEqual(first, second, "workspace/create 的结果按连接世代 + 路径缓存");
  assert.strictEqual(h.client.createdWorkspaces.length, 1, "同一目录只登记一次");

  const ambiguous = await h.c.ensureWorkspace({ path: ROOT_B, key: keyFor(ROOT_B), registered: true });
  assert.strictEqual(ambiguous, "ws-b", "唯一匹配直接返回工作区 ID，不调用 workspace/create");
  assert.strictEqual(h.client.createdWorkspaces.length, 1);

  h.managed.value = [managed("ws-a", ROOT_A), managed("ws-a2", ROOT_A)];
  const ambiguousResult = await h.c.ensureWorkspace({ path: ROOT_A, key: keyFor(ROOT_A), registered: true });
  assert.strictEqual(ambiguousResult, undefined, "重复路径未选时 ensureWorkspace 不猜");
  assert.strictEqual(h.client.createdWorkspaces.length, 1, "重复路径不调用 workspace/create");

  h.c.workspaceRegistrations.clear();
  const explicitMissing = await h.c.ensureWorkspace({
    path: ROOT_A,
    key: keyFor(ROOT_A),
    registered: true,
    workspaceId: "ws-missing",
  });
  assert.strictEqual(explicitMissing, undefined, "显式 ID 失效不退回 cwd / 路径登记");
  console.log("  ensureWorkspace 缓存、重复路径不猜、显式 ID 不退回 cwd ✓");
}

// ---------- 9. 显式 ID 失效时不静默退 cwd 建会话 ----------
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A)],
    rows: [blank("blank-a", ROOT_A)],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: ["blank-a"] }],
    views: ["v1"],
  });
  await h.c.refreshSessions();
  const result = await h.c.adoptBlankShell("blank-a", {
    path: ROOT_A,
    key: keyFor(ROOT_A),
    registered: true,
    workspaceId: "ws-missing",
  }).then(
    () => "resolved",
    () => "rejected",
  );
  assert.strictEqual(result, "rejected", "认领时显式工作区失效 / 不配对不退回 cwd");
  assert.strictEqual(h.client.createCalls.length, 0, "没有发按 cwd 的认领请求");
  console.log("  显式 ID 失效时认领不静默退 cwd ✓");
}

// ---------- 10. 认领预设失效回退仍带 workspaceId ----------
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A)],
    rows: [blank("blank-a", ROOT_A, "old-preset")],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: ["blank-a"] }],
    views: ["v1"],
  });
  await h.c.refreshSessions();
  const original = h.client.createSession;
  let failedOnce = false;
  h.client.createSession = async (target: { workspaceId?: string; cwd?: string; agentPreset?: string }, reuse?: string) => {
    h.client.createCalls.push({ target: { ...target }, reuse });
    if (!failedOnce && target.agentPreset === "old-preset") {
      failedOnce = true;
      throw new DshApiError("agent-preset/not-found", "gone");
    }
    return { sessionId: "blank-a" };
  };
  await h.c.adoptBlankShell("blank-a", {
    path: ROOT_A,
    key: keyFor(ROOT_A),
    registered: true,
    workspaceId: "ws-a",
  });
  assert.strictEqual(h.client.createCalls.length, 2, "预设失效时重试一次");
  assert.strictEqual(h.client.createCalls[1]?.target.workspaceId, "ws-a", "重试仍按 workspaceId");
  assert.strictEqual(h.client.createCalls[1]?.target.cwd, undefined, "重试不回退 cwd");
  assert.strictEqual(h.client.createCalls[1]?.target.agentPreset, undefined, "重试不带失效预设");
  h.client.createSession = original;
  console.log("  预设失效回退仍带 workspaceId、不回退 cwd ✓");
}

// ---------- 11. 同步 / 异步复用按请求预设筛选（官方 navigation 口径） ----------
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A)],
    rows: [blank("blank-other", ROOT_A, "preset-other"), blank("blank-same", ROOT_A, "preset-wanted")],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: ["blank-other", "blank-same"] }],
    views: ["v1"],
  });
  h.c.viewRootChoices.set("v1", { kind: "root", path: ROOT_A, workspaceId: "ws-a" });
  h.c.viewAgentPreset.set("v1", "preset-wanted");
  await h.c.refreshSessions();
  await h.c.newSession("v1");
  assert.strictEqual(h.c.viewSessions.get("v1"), "blank-same", "跳过记着别的预设的空壳");
  assert.strictEqual(h.client.createCalls.at(-1)?.reuse, "blank-same");
  console.log("  空壳复用按请求预设筛选 ✓");
}

// ---------- 12. realignWorkspaceBlanks：只重对齐失效空白，不动已有会话与草稿 ----------
{
  const h = makeHarness({
    folders: [ROOT_A, ROOT_B],
    managed: [managed("ws-a", ROOT_B)],
    rows: [blank("blank-old", ROOT_A), content("content-a", ROOT_A)],
    memberships: [{ workspaceId: "ws-a", path: ROOT_B, sessionIds: ["blank-old", "content-a"] }],
    views: ["v1", "v2"],
  });
  await h.c.refreshSessions();
  h.c.sessionPresets.set("blank-old", "preset-old");
  await h.c.openSession("v1", "blank-old");
  await h.c.openSession("v2", "content-a");
  assert.strictEqual(h.c.viewSessions.get("v1"), "blank-old");
  h.c.drafts.set("blank-old", "草稿留在旧空壳");
  const createsBefore = h.client.createCalls.length;

  h.c.realignWorkspaceBlanks();
  await waitFor(() => h.c.viewSessions.get("v1") !== "blank-old", "失效空白未重对齐到主目录空壳");
  const created = h.client.createCalls.slice(createsBefore).at(-1);
  assert.strictEqual(created?.target.workspaceId, "ws-a", "重对齐按工作区 ID 新建");
  assert.strictEqual(created?.target.cwd, undefined, "重对齐不按 cwd 新建");
  assert.strictEqual(created?.target.agentPreset, "preset-old", "重对齐沿用被替换空壳记着的预设");
  assert.strictEqual(h.c.viewSessions.get("v2"), "content-a", "已有内容的会话不动");
  assert.strictEqual(h.c.drafts.get("blank-old"), "草稿留在旧空壳", "旧空壳草稿不跟着搬");
  assert.strictEqual(h.c.drafts.get(h.c.viewSessions.get("v1")), undefined, "新空壳不继承旧草稿");
  console.log("  realign 只重对齐失效空白，已有会话与草稿不动 ✓");
}

// ---------- 13. 恢复：保存的空白已不在主目录时改去工作区主目录空壳 ----------
{
  const h = makeHarness({
    folders: [ROOT_A, ROOT_B],
    managed: [managed("ws-a", ROOT_B)],
    rows: [blank("blank-old", ROOT_A)],
    memberships: [{ workspaceId: "ws-a", path: ROOT_B, sessionIds: ["blank-old"] }],
    views: ["v1"],
  });
  await h.c.refreshSessions();
  await h.c.restoreViewSession("v1", "blank-old");
  assert.notStrictEqual(h.c.viewSessions.get("v1"), "blank-old", "失效空白不再直接接回");
  const created = h.client.createCalls.at(-1);
  assert.strictEqual(created?.target.workspaceId, "ws-a", "恢复改为工作区主目录空壳");
  assert.strictEqual(created?.target.cwd, undefined);
  console.log("  恢复失效空白改去工作区主目录空壳 ✓");
}

// 注册与创建的回执可以早于 workspace/follow。期间不丢壳，权威成员帧到达后不沿用临时身份。
{
  const h = makeHarness({ folders: [ROOT_A], managed: [], views: ["one", "two"] });
  const target = h.c.captureSessionTarget("one");
  await h.c.newSession("one");
  const scope = h.c.scopeOfView("one");
  assert.ok(scope, "登记新根后不等 upsert 也能绑定");
  assert.equal(h.c.selectedWorkspaceId("one"), "ws-auto-1");
  // 同组的改名 / 环境 upsert 尚未列出新会话：不能误清按 ID 创建留下的临时归属。
  h.c.onWorkspaceFrame({ type: "upsert", workspace: { workspaceId: "ws-auto-1", path: ROOT_A, sessionIds: [] } });
  assert.equal(h.c.selectedWorkspaceId("one"), "ws-auto-1", "同组 upsert 未列出该会话时保留临时归属");
  assert.ok(h.c.scopeMatchesFrozen(scope, target), "首条发送承认本次登记和建壳的回执");
  h.c.detachStaleBlank("one");
  assert.equal(h.c.viewSessions.get("one"), scope.sessionId);
  h.memberships.get("ws-auto-1")!.push(scope.sessionId);
  await h.c.newSession("two");
  assert.equal(h.c.viewSessions.get("two"), scope.sessionId, "成员流尚未到达时第二个窗口也复用这条壳");
  assert.equal(h.client.createdWorkspaces.length, 1);
  h.managed.value = [managed("ws-auto-1", ROOT_A), managed("other", ROOT_A)];
  const explicit = { ...target, workspaceId: "ws-auto-1" };
  assert.equal(h.c.scopeMatchesFrozen(scope, target), false, "未指定 ID 的冻结目标出现歧义时不猜");
  assert.equal(h.c.scopeMatchesFrozen(scope, explicit), true);
  h.c.onWorkspaceFrame({ type: "upsert", workspace: { workspaceId: "other", path: ROOT_A, sessionIds: [scope.sessionId] } });
  assert.equal(h.c.selectedWorkspaceId("one"), "other");
  assert.equal(h.c.scopeMatchesFrozen(scope, explicit), false, "同目录的另一工作区不能接收原目标的消息");
  h.c.onWorkspaceFrame({ type: "remove", workspaceId: "other" });
  assert.equal(h.c.selectedWorkspaceId("one"), undefined, "移除后不复活临时成员关系");
  assert.equal(h.c.scopeMatchesFrozen(scope, explicit), false);
  console.log("  延迟成员帧、首条发送的冻结身份与同目录跨组拒绝 ✓");
}

{
  const h = makeHarness({
    folders: [ROOT_A], managed: [managed("ws-a", ROOT_A)], views: ["one"],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: ["s"] }],
  });
  const target = h.c.captureSessionTarget("one");
  const scope = { sessionId: "s", creationCwd: ROOT_A };
  assert.ok(h.c.scopeMatchesFrozen(scope, target));
  const pending = h.c.reuseOrCreateBlank("one", target, false, undefined, false);
  h.c.workspaceGeneration += 1;
  assert.equal(await pending, undefined);
  assert.equal(h.client.createCalls.length, 0, "换流后不能带旧身份创建");
  assert.equal(h.c.scopeMatchesFrozen(scope, target), false, "新部署即使有同名 ID 和目录也不能接收旧提交");
  console.log("  换流淘汰在途工作区身份 ✓");
}

// create 在飞期间移除 / 完整快照：迟到回执不能重新写回临时归属。
for (const interrupt of ["remove", "replace"] as const) {
  const h = makeHarness({ folders: [ROOT_A], managed: [], views: ["one"] });
  const original = h.client.createSession;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.client.createSession = async (target, reuse) => {
    const result = await original(target, reuse);
    await gate;
    return result;
  };
  const pending = h.c.newSession("one");
  await waitFor(() => h.client.createCalls.length === 1, "create 没有发出");
  if (interrupt === "remove") {
    h.c.onWorkspaceFrame({ type: "remove", workspaceId: "ws-auto-1" });
  } else {
    h.c.onWorkspaceFrame({ type: "replace", value: { items: [], environments: [], archivedSessionIds: [] } });
  }
  release();
  await pending;
  assert.equal(h.c.selectedWorkspaceId("one"), undefined, `${interrupt} 期间迟到回执不复活临时归属`);
  assert.equal(h.c.createdMemberships.size, 0, `${interrupt} 后不留临时归属`);
  assert.equal(h.c.viewSessions.get("one"), undefined, `${interrupt} 后不绑定已失效身份的空壳`);
  console.log(`  create 期间 ${interrupt}：迟到回执不写回临时归属 ✓`);
}

// 恢复未归档空壳：工作区主目录已移出 VS Code 根时保留原空壳，不迁移到别组。
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_B)],
    rows: [blank("blank-old", ROOT_A)],
    memberships: [{ workspaceId: "ws-a", path: ROOT_B, sessionIds: ["blank-old"] }],
    views: ["one"],
  });
  await h.c.refreshSessions();
  await h.c.restoreViewSession("one", "blank-old");
  assert.equal(h.c.viewSessions.get("one"), "blank-old", "根外主目录的未归档空壳仍恢复原绑定");
  assert.equal(h.c.selectedWorkspaceId("one"), "ws-a", "仍归属原工作区，不迁移到别组");
  assert.equal(h.c.snapshotFor("one").workspace.path, ROOT_A, "仍显示原空壳的创建目录");
  const creates = h.client.createCalls.length;
  await h.c.adoptBlankForUnboundViews();
  assert.equal(h.c.viewSessions.get("one"), "blank-old", "随后自动补壳不改绑");
  assert.equal(h.client.createCalls.length, creates, "不另建空壳");
  console.log("  根外主目录恢复未归档空壳：保留原绑定与原创建目录 ✓");
}

// 无根首次发送：选目录之后必须重开失败流、等有效基线，不能跳过身份判据按 cwd 复用。
{
  const picked = mkdtempSync(join(tmpdir(), "dsh-chat-identity-"));
  const h = makeHarness({ folders: [], rows: [blank("grouped-blank", picked)], views: ["one"] });
  h.c.target = { kind: "internal" };
  h.c.workspaceStreamFailed = true;
  const originalDialog = vscode.window.showOpenDialog;
  (vscode.window as unknown as { showOpenDialog: unknown }).showOpenDialog = async () => [
    { fsPath: picked, scheme: "file" },
  ];
  try {
    const pending = h.c.ensureSession("one", { start: true, askDir: true, target: null });
    await waitFor(() => h.client.workspaceStreams.length === 1, "选目录后没有重开失败的工作区流");
    h.managed.value = [managed("ws-a", picked)];
    h.client.workspaceStreams[0]!.onItem({
      type: "baseline",
      value: {
        items: [{ workspaceId: "ws-a", path: picked, title: "ws-a", defaultEnvironmentId: "env", sessionIds: ["grouped-blank"] }],
        environments: [{ environmentId: "env", resources: [{ kind: "dir", path: picked }], updatedAt: "2026-12-27T00:00:00.000Z" }],
        archivedSessionIds: [],
      },
    });
    const scope = await pending;
    assert.ok(scope, "有效基线到达后落到新建的空壳");
    assert.notEqual(scope.sessionId, "grouped-blank", "不能按 cwd 复用已分组空壳");
    const created = h.client.createCalls.at(-1);
    assert.equal(created?.reuse, undefined);
    assert.equal(created?.target.cwd, picked);
    assert.equal(created?.target.workspaceId, undefined, "未分组目录不按工作区 ID 创建");
  } finally {
    (vscode.window as unknown as { showOpenDialog: unknown }).showOpenDialog = originalDialog;
    rmSync(picked, { recursive: true, force: true });
  }
  console.log("  无根首次发送：选目录后重开失败流并等基线，不按 cwd 复用 ✓");
}

// 纯环境增量改了未绑定窗口所选工作区的主目录：同步发历史投影并恢复跟随。
{
  const h = makeHarness({
    folders: [ROOT_A, ROOT_B],
    managed: [managed("ws-a", ROOT_A)],
    rows: [{ sessionId: "used-B", cwd: ROOT_B, blank: false, updatedAt: 1, running: false }],
    views: ["one"],
  });
  await h.c.refreshSessions();
  await h.c.handle({ type: "historyScope", scope: { kind: "directory", path: ROOT_B } }, "one");
  h.c.snapshotFor("one");
  h.frames.length = 0;
  h.managed.value = [managed("ws-a", ROOT_B)];
  h.c.onWorkspaceFrame({
    type: "environment",
    environment: { environmentId: "env", resources: [{ kind: "dir", path: ROOT_B }], updatedAt: "2026-12-27T00:00:00.000Z" },
  });
  const patch = h.frames
    .map(({ frame }) => (frame.type === "patch" ? (frame.patch as { history?: Record<string, unknown> }) : undefined))
    .find((value) => value?.history);
  assert.ok(patch?.history, "环境增量后同步发历史投影");
  assert.equal(patch.history.currentCwd, ROOT_B);
  assert.deepEqual(patch.history.scope, { kind: "current" }, "失效的显式范围恢复跟随");
  console.log("  环境增量使未绑定窗口主目录 A→B：同步发历史投影并恢复跟随 ✓");
}

console.log("workspaceIdentity: 全部通过");
