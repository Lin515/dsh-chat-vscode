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
import { DshApiError, type DshClient } from "../src/dsh/client";
import { SessionWorkspaceMembership } from "../src/dsh/sessionWorkspaceMembership";
import type { WorkspaceManager } from "../src/dsh/workspaceManager";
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

const minuteAt = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

function delayCreateReceipt(h: Harness): () => void {
  const original = h.client.createSession;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  h.client.createSession = async (target, reuse) => {
    const result = await original(target, reuse);
    await gate;
    return result;
  };
  return release;
}

function registryRow(workspaceId: string, updatedAt: string, sessionIds: string[]): Record<string, unknown> {
  return {
    workspaceId,
    path: ROOT_A,
    title: workspaceId,
    defaultEnvironmentId: `env-${workspaceId}`,
    sessionIds,
    updatedAt,
  };
}

function registryBaseline(items: Record<string, unknown>[]): Record<string, unknown> {
  return {
    type: "baseline",
    value: {
      items,
      environments: items.map((item) => ({
        environmentId: item.defaultEnvironmentId,
        resources: [{ kind: "dir", path: item.path }],
        updatedAt: item.updatedAt,
      })),
      archivedSessionIds: [],
    },
  };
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

// create 在飞期间移除 / 完整快照 / 换流：迟到回执不能重新写回临时归属。
for (const interrupt of ["remove", "replace", "换流"] as const) {
  const h = makeHarness({ folders: [ROOT_A], managed: [], views: ["one"] });
  const release = delayCreateReceipt(h);
  const pending = h.c.newSession("one");
  await waitFor(() => h.client.createCalls.length === 1, "create 没有发出");
  if (interrupt === "remove") {
    h.c.onWorkspaceFrame({ type: "remove", workspaceId: "ws-auto-1" });
  } else if (interrupt === "replace") {
    h.c.onWorkspaceFrame({ type: "replace", value: { items: [], environments: [], archivedSessionIds: [] } });
  } else {
    h.c.openWorkspaceStream();
    h.client.workspaceStreams.at(-1)!.onItem(registryBaseline([]));
  }
  release();
  await pending;
  const sessionId = h.client.rows.at(-1)!.sessionId;
  assert.equal(h.c.sessionWorkspaceId(sessionId), undefined, `${interrupt} 后迟到回执不复活临时归属`);
  assert.equal(h.c.viewSessions.get("one"), undefined, `${interrupt} 后不绑定已失效身份的空壳`);
  console.log(`  create 期间 ${interrupt}：迟到回执不写回临时归属 ✓`);
}

// 只撤回对应工作区的临时归属；完整快照和换流则一并清除。
for (const interrupt of ["remove", "replace", "换流"] as const) {
  const h = makeHarness({
    folders: [ROOT_A, ROOT_B],
    managed: [managed("ws-a", ROOT_A), managed("ws-b", ROOT_B)],
    memberships: [
      { workspaceId: "ws-a", path: ROOT_A, sessionIds: [] },
      { workspaceId: "ws-b", path: ROOT_B, sessionIds: [] },
    ],
    views: ["one", "two"],
  });
  await h.c.newSession("one");
  await h.c.switchRoot("two", ROOT_B);
  const one = h.c.viewSessions.get("one");
  const two = h.c.viewSessions.get("two");
  assert.ok(one && two && one !== two, "两个工作区都已落下各自空壳");
  assert.equal(h.c.sessionWorkspaceId(one), "ws-a");
  assert.equal(h.c.sessionWorkspaceId(two), "ws-b");
  if (interrupt === "remove") {
    h.c.onWorkspaceFrame({ type: "remove", workspaceId: "ws-a" });
  } else if (interrupt === "replace") {
    h.c.onWorkspaceFrame({ ...registryBaseline([]), type: "replace" });
  } else {
    h.c.openWorkspaceStream();
  }
  assert.equal(h.c.sessionWorkspaceId(one), undefined, `${interrupt} 后 A 不再拥有该空壳`);
  assert.equal(h.c.sessionWorkspaceId(two), interrupt === "remove" ? "ws-b" : undefined,
    `${interrupt} 仅在移除单个目标时保留 B 的归属`);
  if (interrupt === "换流") h.client.workspaceStreams.at(-1)!.onItem(registryBaseline([]));
  console.log(`  已记下的临时归属按 ${interrupt} 作废 ✓`);
}

// 成员帧先到，迟到的创建回执不能留下会在成员撤销后复活的临时归属。
{
  const h = makeHarness({
    folders: [ROOT_A], managed: [managed("ws-a", ROOT_A)], views: ["one"],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: [] }],
  });
  const release = delayCreateReceipt(h);
  const pending = h.c.newSession("one");
  await waitFor(() => h.client.createCalls.length === 1, "create 没有发出");
  const sessionId = h.client.rows.at(-1)!.sessionId;
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("other", minuteAt(10), [sessionId]) });
  release();
  await pending;
  assert.equal(h.c.sessionWorkspaceId(sessionId), "other", "成员流在先时以真实归属为准");
  assert.equal(h.c.viewSessions.get("one"), undefined, "实际属于另一组的空壳不能绑定");
  h.c.onWorkspaceFrame({ type: "remove", workspaceId: "other" });
  assert.equal(h.c.sessionWorkspaceId(sessionId), undefined, "已确认过真实归属的回执没有留下临时归属");
  console.log("  成员帧先于 create 回执：不补记临时归属 ✓");
}

// 权威成员先确认、再撤销，且两帧都早于 create 回执。撤销后不能重新变成临时成员。
for (const [workspaceId, withdraw] of [["ws-a", "upsert"], ["other", "upsert"], ["other", "remove"]] as const) {
  const h = makeHarness({
    folders: [ROOT_A], managed: [managed("ws-a", ROOT_A)], views: ["one"],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: [] }],
  });
  const release = delayCreateReceipt(h);
  const pending = h.c.newSession("one");
  await waitFor(() => h.client.createCalls.length === 1, "create 没有发出");
  const sessionId = h.client.rows.at(-1)!.sessionId;
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow(workspaceId, minuteAt(10), [sessionId]) });
  assert.equal(h.c.sessionWorkspaceId(sessionId), workspaceId, "回执前已采纳权威成员");
  if (withdraw === "remove") h.c.onWorkspaceFrame({ type: "remove", workspaceId });
  else h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow(workspaceId, minuteAt(20), []) });
  assert.equal(h.c.sessionWorkspaceId(sessionId), undefined, "回执前已采纳权威撤销");
  release();
  await pending;
  assert.equal(h.c.sessionWorkspaceId(sessionId), undefined, "迟到回执不得复活在途已确认后撤销的成员");
  assert.equal(h.c.viewSessions.get("one"), undefined, "不绑定已撤销归属的空壳");
}
console.log("  create 在途成员确认再撤销：迟到回执不复活归属 ✓");

// 两个工作区可并发；A 的撤销证据活到 A 结算，不影响 B。被拒的旧成员帧不产生撤销证据。
{
  const h = makeHarness({
    folders: [ROOT_A, ROOT_B], managed: [managed("ws-a", ROOT_A), managed("ws-b", ROOT_B)], views: ["one", "two"],
    memberships: [
      { workspaceId: "ws-a", path: ROOT_A, sessionIds: [] },
      { workspaceId: "ws-b", path: ROOT_B, sessionIds: [] },
    ],
  });
  h.c.viewRootChoices.set("two", { kind: "root", path: ROOT_B, workspaceId: "ws-b" });
  const original = h.client.createSession;
  const a = Promise.withResolvers<void>();
  const b = Promise.withResolvers<void>();
  h.client.createSession = async (target, reuse) => {
    const result = await original(target, reuse);
    await (target.workspaceId === "ws-a" ? a.promise : b.promise);
    return result;
  };
  const first = h.c.newSession("one");
  await waitFor(() => h.client.createCalls.length === 1, "A 的 create 没有发出");
  const sessionA = h.client.rows.at(-1)!.sessionId;
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(10), [sessionA]) });
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(20), []) });
  const second = h.c.newSession("two");
  await waitFor(() => h.client.createCalls.length === 2, "B 的 create 应在 A 回执前发出");
  const sessionB = h.client.rows.at(-1)!.sessionId;
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("unrelated", minuteAt(20), []) });
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("unrelated", minuteAt(10), [sessionB]) });
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("unrelated", minuteAt(30), []) });
  b.resolve();
  await second;
  assert.equal(h.c.sessionWorkspaceId(sessionB), "ws-b", "未被权威确认的 B 仍按回执补记");
  assert.equal(h.c.viewSessions.get("two"), sessionB);
  a.resolve();
  await first;
  assert.equal(h.c.sessionWorkspaceId(sessionA), undefined, "B 先结算不清除 A 在途的撤销证据");
  assert.equal(h.c.viewSessions.get("one"), undefined);
  console.log("  并发 create 倒序回执、撤销证据独立及过滤旧成员帧 ✓");
}

// RPC 拒绝也要结算临时账本，确保没有成功回执时不留请求或撤销记录。
{
  const h = makeHarness({
    folders: [ROOT_A], managed: [managed("ws-a", ROOT_A)], views: ["one"],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: [] }],
  });
  const fail = Promise.withResolvers<{ sessionId: string }>();
  h.client.createSession = () => fail.promise;
  const pending = h.c.newSession("one");
  await waitFor(() => h.c.sessionMembership.pendingCreates.size === 1, "未登记在途 create");
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(10), ["lost-response"]) });
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(20), []) });
  assert.equal(h.c.sessionMembership.withdrawnDuringCreate.size, 1, "失败前已有撤销证据");
  fail.reject(new Error("create response failed"));
  await pending;
  assert.equal(h.c.sessionMembership.pendingCreates.size, 0, "失败清理在途登记");
  assert.equal(h.c.sessionMembership.withdrawnDuringCreate.size, 0, "失败清理撤销证据");
  assert.equal(h.c.viewSessions.get("one"), undefined);
  console.log("  create 失败清理在途请求和临时撤销账本 ✓");
}

{
  const membership = new SessionWorkspaceMembership(() => [], () => false);
  const before = membership.beginCreate("ws-a", undefined);
  membership.acceptMembers([], ["withdrawn"]);
  const after = membership.beginCreate("ws-b", undefined);
  before("withdrawn");
  assert.equal(membership.workspaceOf("withdrawn"), undefined, "撤销发生时已经在途的回执不得补记");
  after("withdrawn");
  assert.equal(membership.workspaceOf("withdrawn"), "ws-b", "此前的撤销不污染之后发起的新请求");

  const overflow = membership.beginCreate("ws-a", undefined);
  membership.acceptMembers([], Array.from({ length: 1025 }, (_, index) => `removed-${index}`));
  overflow("not-confirmed");
  assert.equal(membership.workspaceOf("not-confirmed"), undefined, "撤销账本超限时不猜在途归属");
  assert.equal(membership.workspaceOf("withdrawn"), "ws-b", "超限保留已记下的其他归属");
  membership.beginCreate("ws-a", undefined)("next");
  assert.equal(membership.workspaceOf("next"), "ws-a", "超限不妨碍后续新请求");
  console.log("  在途撤销水位和有界账本超限回退 ✓");
}

// 指名认领拿回原 ID 不能补记已撤销的归属；服务端另铸则等同真新建。
for (const declined of [false, true]) {
  const h = makeHarness({
    folders: [ROOT_A], managed: [managed("ws-a", ROOT_A)], views: ["one"],
    rows: [blank("named", ROOT_A)],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: ["named"] }],
  });
  h.c.onWorkspaceFrame(registryBaseline([registryRow("ws-a", minuteAt(10), ["named"])]));
  if (declined) h.memberships.set("ws-a", []);
  const release = delayCreateReceipt(h);
  const target = h.c.captureSessionTarget("one");
  const pending = h.c.reuseOrCreateBlank("one", target, false, undefined, false);
  await waitFor(() => h.client.createCalls.length === 1, "认领没发出");
  assert.equal(h.client.createCalls[0]?.reuse, "named");
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(20), []) });
  release();
  const scope = await pending;
  assert.equal(h.c.sessionWorkspaceId("named"), undefined, "回执不恢复原会话的归属");
  if (declined) {
    assert.ok(scope && scope.sessionId !== "named", "服务端另铸的会话可按新建绑定");
    assert.equal(h.c.sessionWorkspaceId(scope.sessionId), "ws-a", "另铸会话在成员帧前补记归属");
  } else {
    assert.equal(scope, undefined, "认领接回原 ID 不能再次绑定身份已撤销的空壳");
  }
  console.log(`  指名认领${declined ? "另铸" : "回原 ID"}：按回执身份决定是否补记 ✓`);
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

// 无关工作区的移除不作废在途身份；只有目标移除 / 完整快照 / 换流才作废。
{
  const h = makeHarness({ folders: [ROOT_A], managed: [], views: ["one"] });
  const release = delayCreateReceipt(h);
  const pending = h.c.newSession("one");
  await waitFor(() => h.client.createCalls.length === 1, "create 没有发出");
  h.c.onWorkspaceFrame({ type: "remove", workspaceId: "ws-unrelated" });
  release();
  await pending;
  const sessionId = h.c.viewSessions.get("one");
  assert.ok(sessionId, "删除无关工作区后 A 的建壳回执仍可绑定");
  assert.equal(h.c.selectedWorkspaceId("one"), "ws-auto-1");
  console.log("  无关工作区移除不影响在途 session/create 的临时归属 ✓");
}

{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-b", ROOT_B)],
    memberships: [{ workspaceId: "ws-b", path: ROOT_B, sessionIds: [] }],
    views: [],
  });
  const original = h.client.createWorkspace;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.client.createWorkspace = async (path) => {
    const value = await original(path);
    await gate;
    return value;
  };
  const target = { path: ROOT_A, key: keyFor(ROOT_A), registered: true };
  const pending = h.c.ensureWorkspace(target);
  await waitFor(() => h.client.createdWorkspaces.length === 1, "workspace/create 没有发出");
  h.c.onWorkspaceFrame({ type: "remove", workspaceId: "ws-b" });
  release();
  assert.equal(await pending, "ws-auto-1", "删除无关工作区不影响在途 workspace/create 的身份");
  const key = h.c.workspaceRegistrationKey(target);
  assert.equal(h.c.workspaceRegistrations.get(key), "ws-auto-1", "注册结果仍写入缓存");
  const again = await h.c.ensureWorkspace(target);
  assert.equal(again, "ws-auto-1");
  assert.equal(h.client.createdWorkspaces.length, 1, "同一目录不重复注册");
  console.log("  无关工作区移除不影响在途 workspace/create 的登记结果 ✓");
}

// workspace/create 回执期间：目标被移除 / 完整快照替换仍然作废，不写缓存也不采信。
for (const interrupt of ["remove", "replace"] as const) {
  const h = makeHarness({ folders: [ROOT_A], managed: [], views: [] });
  const original = h.client.createWorkspace;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  h.client.createWorkspace = async (path) => {
    const value = await original(path);
    await gate;
    return value;
  };
  const target = { path: ROOT_A, key: keyFor(ROOT_A), registered: true };
  const pending = h.c.ensureWorkspace(target);
  await waitFor(() => h.client.createdWorkspaces.length === 1, "workspace/create 没有发出");
  if (interrupt === "remove") {
    h.c.onWorkspaceFrame({ type: "remove", workspaceId: "ws-auto-1" });
  } else {
    h.c.onWorkspaceFrame({ type: "replace", value: { items: [], environments: [], archivedSessionIds: [] } });
  }
  release();
  assert.equal(await pending, undefined, `${interrupt} 期间 workspace/create 的迟到回执不采信`);
  assert.equal(h.c.workspaceRegistrations.size, 0, `${interrupt} 后不留注册缓存`);
  console.log(`  workspace/create 期间 ${interrupt}：迟到回执不采信 ✓`);
}

// 同流较旧 upsert：不覆盖更新帧确认的成员，也不清掉更新空行之后仍保留的临时归属。
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A)],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: [] }],
    views: ["one"],
  });
  h.c.onWorkspaceFrame(registryBaseline([registryRow("ws-a", minuteAt(10), [])]));
  await h.c.newSession("one");
  const sessionId = h.c.viewSessions.get("one");
  assert.ok(sessionId, "按 ID 新建空壳在成员帧前可绑定");
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(20), []) });
  assert.equal(h.c.sessionWorkspaceId(sessionId), "ws-a", "较新空行不清临时归属");
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(15), [sessionId, "s-stale"]) });
  assert.equal(h.c.sessionWorkspaceId("s-stale"), undefined, "旧成员行不塞回过时成员");
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(20), []) });
  assert.equal(h.c.sessionWorkspaceId(sessionId), "ws-a", "旧成员行晚到不清临时归属");
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(30), [sessionId]) });
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(25), []) });
  assert.equal(h.c.sessionWorkspaceId(sessionId), "ws-a", "已确认成员后晚到的旧空行不丢归属");
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(30), ["s-equal"]) });
  assert.equal(h.c.sessionWorkspaceId("s-equal"), "ws-a", "相等 updatedAt 后到者生效");
  assert.equal(h.c.sessionWorkspaceId(sessionId), undefined, "成员行确认后已让位，撤销成员不复活临时归属");
  console.log("  同流旧 upsert 不覆盖更新成员、不清临时归属 ✓");
}

// 移除账本：晚到的成员行、完整 replace 都不能让已移除的工作区复活。
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A)],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: ["s-old"] }],
    views: [],
  });
  h.c.onWorkspaceFrame(registryBaseline([registryRow("ws-a", minuteAt(10), ["s-old"])]));
  h.c.onWorkspaceFrame({ type: "remove", workspaceId: "ws-a" });
  assert.equal(h.c.workspaces.length, 0);
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(99), ["s-old"]) });
  assert.equal(h.c.workspaces.length, 0, "移除后晚到的成员行不复活");
  assert.equal(h.c.sessionWorkspaceId("s-old"), undefined);
  h.c.onWorkspaceFrame({
    type: "replace",
    value: {
      items: [registryRow("ws-a", minuteAt(100), ["s-old"])],
      environments: [{ environmentId: "env-ws-a", resources: [{ kind: "dir", path: ROOT_A }], updatedAt: minuteAt(100) }],
      archivedSessionIds: [],
    },
  });
  assert.equal(h.c.workspaces.length, 0, "已移除的 ID 不因 replace 复活");
  console.log("  移除账本拒绝迟到成员行与 replace 复活 ✓");
}

// 旧版无时间戳帧照旧应用：不因缺 updatedAt 被拒。
{
  const h = makeHarness({ folders: [ROOT_A], managed: [], memberships: [], views: [] });
  h.c.onWorkspaceFrame({
    type: "baseline",
    value: { items: [{ workspaceId: "ws-legacy", path: ROOT_A, sessionIds: [] }] },
  });
  h.c.onWorkspaceFrame({
    type: "upsert",
    workspace: { workspaceId: "ws-legacy", path: ROOT_A, sessionIds: ["s-legacy"] },
  });
  assert.equal(h.c.sessionWorkspaceId("s-legacy"), "ws-legacy", "旧版无时间戳 upsert 照旧应用");
  h.c.onWorkspaceFrame({
    type: "upsert",
    workspace: { workspaceId: "ws-legacy", path: ROOT_A, sessionIds: ["s-legacy", "s-legacy-2"] },
  });
  assert.equal(h.c.sessionWorkspaceId("s-legacy-2"), "ws-legacy", "旧版后续 upsert 照旧应用");
  console.log("  旧版无时间戳帧行为不变 ✓");
}

// 时间戳比较只用注册表自己收到的完整值 / upsert，不用保存改名回执写进管理器的过新时间。
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A)],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: ["s-old"] }],
    views: [],
  });
  h.c.onWorkspaceFrame(registryBaseline([registryRow("ws-a", minuteAt(10), ["s-old"])]));
  const manager: WorkspaceManager = h.c.workspaceManager;
  const base = manager.items?.[0];
  assert.ok(base?.folders);
  const renameClient = { async workspaceRename(workspaceId: string, title: string) {
    assert.equal(workspaceId, "ws-a");
    return { workspace: { ...registryRow(workspaceId, minuteAt(100), ["s-old"]), title } };
  } } as unknown as DshClient;
  const renamed = await manager.run(renameClient, {
    type: "workspace/manage", generation: h.c.workspaceGeneration, requestId: "rename",
    operation: { kind: "save", base, title: "Alpha", folders: base.folders },
  }, () => true);
  assert.equal(renamed.saved?.title, "Alpha", "改名成功回执已更新管理镜像");
  h.c.onWorkspaceFrame({ type: "upsert", workspace: registryRow("ws-a", minuteAt(20), ["s-old", "s-member"]) });
  assert.equal(manager.items?.[0].sessionCount, 1, "管理镜像仍以较新的改名回执为准");
  assert.equal(h.c.sessionWorkspaceId("s-member"), "ws-a", "保存回执的过新时间戳不吞掉后续成员帧");
  console.log("  时间戳比较只用注册表自己收到的帧，不用保存回执 ✓");
}

// 异常载荷：完整值的 items 不是数组时仍按空表容错，不抛异常、不保留旧注册表。
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [],
    memberships: [{ workspaceId: "ws-a", path: ROOT_A, sessionIds: ["s-old"] }],
    views: [],
  });
  h.c.onWorkspaceFrame(registryBaseline([registryRow("ws-a", minuteAt(10), ["s-old"])]));
  assert.equal(h.c.sessionWorkspaceId("s-old"), "ws-a");
  for (const type of ["baseline", "replace"] as const) {
    assert.doesNotThrow(
      () => h.c.onWorkspaceFrame({ type, value: { items: {}, archivedSessionIds: [] } }),
      `${type} 的 items:{} 不应抛异常`,
    );
    assert.deepEqual(h.c.workspaces, [], `${type} 的 items:{} 按空表容错`);
    assert.equal(h.c.workspaceTitles.size, 0, `${type} 的 items:{} 不保留旧标题`);
    assert.equal(h.c.sessionWorkspaceId("s-old"), undefined);
  }
  console.log("  完整值帧 items 非数组：按空表容错、不抛异常 ✓");
}

console.log("workspaceIdentity: 全部通过");
