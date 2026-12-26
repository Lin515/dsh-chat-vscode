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
import { DshApiError } from "../src/dsh/client";
import type { ManagedWorkspace } from "../src/shared/workspaceManagement";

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
  let autoWorkspace = 0;
  return {
    rows,
    calls,
    createCalls,
    createdWorkspaces,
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

// ---------- 6. 重复路径未选：不猜、不建、不切、不退 cwd ----------
{
  const h = makeHarness({
    folders: [ROOT_A],
    managed: [managed("ws-a", ROOT_A), managed("ws-a2", ROOT_A)],
    rows: [content("content-u", ROOT_A)],
    memberships: [
      { workspaceId: "ws-a", path: ROOT_A, sessionIds: [] },
      { workspaceId: "ws-a2", path: ROOT_A, sessionIds: [] },
    ],
    views: ["v1", "v2"],
  });
  await h.c.refreshSessions();
  h.c.viewSessions.set("v1", "content-u");
  const before = h.c.viewSessions.get("v1");
  const createsBefore = h.client.createCalls.length;
  await h.c.newSession("v1");
  assert.strictEqual(h.c.viewSessions.get("v1"), before, "重复路径未选时不先把窗口摘成空态");
  assert.strictEqual(h.client.createCalls.length, createsBefore, "不建会话、不退回 cwd");
  assert.ok(notificationTexts(h.frames).includes("@workspaceChooseIdentity"), "提示用户选择具体工作区");

  const choiceBefore = h.c.viewRootChoices.get("v2");
  await h.c.switchRoot("v2", ROOT_A);
  assert.deepStrictEqual(h.c.viewRootChoices.get("v2"), choiceBefore, "重复路径未选的 switchRoot 不改根");
  assert.strictEqual(h.client.createCalls.length, createsBefore, "重复路径未选不新建");
  console.log("  重复路径未选：提示选择，不盲猜 / 不建 / 不切 ✓");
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

console.log("workspaceIdentity: 全部通过");
