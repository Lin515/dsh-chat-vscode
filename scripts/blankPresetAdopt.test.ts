/**
 * 「空壳会话记着的 agent 预设后来被删掉了」的**行为级**回归（用户 2026-10-16 报障）。
 *
 * 现场：新会话复用（`reuseOrCreateBlank`）接回的是一条**以前建的空壳**，它的日志里
 * 记着当时选的**自定义预设**，而那个预设后来从部署里删掉了。这时两条事实叠成死局：
 *
 * - 服务端激活这条会话要按**日志里记着的**预设组装（`agent-preset-registry` 的
 *   `session.ts`：重建读 `agentPreset` 投影，不读 header），解析不到就整条 resume 失败；
 * - 预设切换走 `agentPresets/select`，而它的 `agent` 形参是**只认活着的 Agent** 的查找
 *   （`packages/core/agent` 的 `lookups.register('agent', …)` → `agents.get`）。
 *
 * 于是会话看得见、用不了：空态页那枚预设胶囊点下去只会弹「切换失败」，第一条消息也发不出去。
 *
 * 官方同一处怎么活的：`ui-workspace` 的 `createInWorkspace` / `restoreBlank` 接回空壳时
 * **总是走一次 `session/create`**（`sessionId` 指名复用），并在服务端回
 * `agent-preset/not-found` / `agent-preset/invalid` 时**不带预设再认领一次**——服务端
 * 于是按部署默认重新组装，那条会话就活了（`restoreBlank` 的注释逐字如此）。
 *
 * 本断言钉住五件事：
 * 1. 点「+」复用空壳要指名认领；手动打开历史只跟随原会话，失效预设在恢复窗口、
 *    改选或首次发送时按需处理；
 * 2. 认领时**先照日志里记着的预设报一次**（还在的话服务端什么都不改——「复用不动它的
 *    预设」这条口径不许被顺手改掉）；不在了才退回部署默认；
 * 3. 修好之后**预设切得动**（用户报的那件事本身）；
 * 4. 已经在一条空壳上再点「+」：**完全 no-op**（用户 2026-10-17 21:00 口径）——目录保留、
 *    id 不变、绑定不动，它记着的预设 / 模型也原样留着；
 * 5. 两个窗口进空态**共用**同一条空壳（用户 2026-11-02 口径：空壳由窗口共享）。
 *
 * vscode 依赖由 esbuild.scripts.mjs 的 alias 指到 `vscodeTestStub.ts`（离线、无网络、
 * 无 token、亚秒级）。夹具不自动模拟跟随流激活，以便单独验证认领和预设回退。
 */
import assert from "node:assert";

process.on("unhandledRejection", (error) => {
  console.error("[blankPresetAdopt] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

const { ChatController } = await import("../src/dsh/controller");
const { DshApiError, DshClient } = await import("../src/dsh/client");

const CWD = "C:\\work\\demo";
/**
 * 部署里现在还有的预设（roster）与它的默认档。
 *
 * `fast` 是第三个档位：连点三档与「投影值 / 回执值 / 排队目标」三者互不相同这两条
 * 断言需要三个不同 id 才能把「补发了一次」与「晚到回执没覆盖投影」分开验证。
 */
const ROSTER = ["standard", "ptc", "fast"];
const DEFAULT_PRESET = "standard";
/** 空壳日志里记着、但部署里已经删掉的自定义预设。 */
const GONE = "my-custom-preset";
/**
 * 假服务端那条空壳。
 *
 * id 刻意是**不可能存在的**目录名：`deleteSession` 会按会话 id 去 `~/.dsh/sessions` 下
 * 找同名目录并 `rmSync`，这条断言绝不许碰到真会话（找不到就是「日志目录已不存在」那条路）。
 */
const SHELL = "probe-blank-shell-1";

interface Row {
  sessionId: string;
  cwd: string;
  blank: boolean;
  running: boolean;
  /** 会话日志里记着的预设（服务端的 `agentPreset` 投影）。 */
  preset: string;
  updatedAt: number;
}

/**
 * 假服务端：只实现这条链路要用的那几条 RPC，但**形状与规则照真服务端写**。
 *
 * @param seed 预置的会话行（这里用来摆出「以前建的空壳」）。
 */
function fakeClient(seed: { sessionId: string; blank?: boolean; preset?: string }[], rosterOverride?: unknown) {
  const rows: Row[] = seed.map((row, index) => ({
    sessionId: row.sessionId,
    cwd: CWD,
    blank: row.blank !== false,
    running: false,
    preset: row.preset ?? DEFAULT_PRESET,
    updatedAt: Date.now() + index,
  }));
  /** 模拟服务端已激活的 Agent。需要模拟跟随流激活时，由用例显式加入。 */
  const live = new Set<string>();
  /** 跟随流已持有写锁、尚未发布 Agent 的会话，由用例控制竞争窗口。 */
  const activating = new Set<string>();
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const methods = () => calls.map((call) => call.method);
  const rowOf = (sessionId: unknown) => rows.find((row) => row.sessionId === String(sessionId));
  let follow: { onItem(value: unknown): void; onError(error: unknown): void };
  const rosterValue = () => rosterOverride ?? {
    presets: ROSTER.map((id) => ({ id, ...(id === DEFAULT_PRESET ? { isDefault: true } : {}) })),
  };

  return {
    get follow() { return follow; },
    rows,
    live,
    activating,
    calls,
    methods,
    composedAgentPreset: DshClient.prototype.composedAgentPreset,
    composed: async (): Promise<unknown> => "ptc",
    /** 这条会话此刻的预设（服务端记着的那一个）。 */
    presetOf(sessionId: string) {
      return rowOf(sessionId)?.preset;
    },
    async createSession(
      target: {
        workspaceId?: string;
        cwd?: string;
        agentPreset?: string;
      },
      /** 指名复用哪一条（与真客户端的第二个位置参数同形，见 `DshClient.createSession`）。 */
      reuse?: string,
    ) {
      calls.push({ method: "session/create", params: { ...target, ...(reuse === undefined ? {} : { sessionId: reuse }) } });
      if (reuse !== undefined) {
        // 真服务端：认不出被点名的预设就整条失败（`agent-preset-registry` 的 `resolve`）
        if (target.agentPreset !== undefined && !ROSTER.includes(target.agentPreset)) {
          throw new DshApiError("agent-preset/not-found", `Unknown agent preset: ${target.agentPreset}`, {
            agentPreset: target.agentPreset,
            available: ROSTER,
          });
        }
        // 跟随流持有写锁时，即使仍是空壳也不能复用，走下方的新建分支。
        const row = rowOf(reuse);
        if (row?.blank && !activating.has(reuse)) {
          row.preset = target.agentPreset ?? DEFAULT_PRESET;
          live.add(row.sessionId);
          return { sessionId: row.sessionId, agentPreset: row.preset };
        }
      }
      const sessionId = `session-new-${rows.length + 1}`;
      rows.push({
        sessionId,
        cwd: target.cwd ?? "",
        blank: true,
        running: false,
        preset: target.agentPreset ?? DEFAULT_PRESET,
        updatedAt: Date.now() + rows.length,
      });
      live.add(sessionId);
      return { sessionId, agentPreset: target.agentPreset ?? DEFAULT_PRESET };
    },
    /** 真服务端：`agentPresets/select` 的 `agent` 形参走**只认活 Agent** 的查找。 */
    async selectAgentPreset(agentId: string, agentPreset: string) {
      calls.push({ method: "agentPresets/select", params: { agentId, agentPreset } });
      if (!live.has(agentId)) {
        throw new DshApiError("gateway/lookup-not-found", `agent lookup did not find "${agentId}"`, {
          field: "agentId",
        });
      }
      const row = rowOf(agentId);
      if (row) row.preset = agentPreset;
      return agentPreset;
    },
    /** 真客户端的专用方法：`agentPresetFor` 的 roster 默认档靠它（不是那条 `request` 路）。 */
    async listAgentPresets() {
      return rosterValue();
    },
    async prompt(sessionId: string) {
      calls.push({ method: "session/prompt", params: { sessionId, active: live.has(sessionId) } });
      return {};
    },
    async listSessions() {
      return {
        items: rows.map((row) => ({
          sessionId: row.sessionId,
          cwd: row.cwd,
          blank: row.blank,
          running: row.running,
          updatedAt: row.updatedAt,
          projections: { asOfSeq: 1, values: { agentPreset: row.preset } },
        })),
      };
    },
    async request(method: string, params?: Record<string, unknown>) {
      calls.push({ method, params: { ...(params ?? {}) } });
      if (method === "agentPresets/composed") return this.composed();
      if (method === "workspace/create") return { workspace: { workspaceId: "ws-1" } };
      // 命令通道（`/permission` 等命令走它）：认领 / 后续命令链路的通用夹具
      if (method === "commands/execute") {
        return { commandId: "cmd-1", result: { kind: "success", text: String(params?.line ?? "") } };
      }
      if (method === "agentPresets/list") {
        return rosterValue();
      }
      if (method === "agentPresets/select") return this.selectAgentPreset(String(params?.agentId), String(params?.agentPreset));
      if (method === "session/projections") return { values: {} };
      const agentId = String(params?.agentId ?? "");
      if (rowOf(agentId)) {
        if (method === "commands/list") return [];
        if (method === "fileReferences/list") return [];
        if (method === "sessionReferenceResolver/candidates") return [];
        if (method === "skills/list") return { skills: [] };
        return undefined;
      }
      return undefined;
    },
    async scheduleCatalog() {
      // 这个部署有自动化任务能力、但当前会话一条都没有（目录为空）
      return [];
    },
    async sessionProjections() {
      return { values: {} };
    },
    async getJson() {
      return undefined;
    },
    async settingsDescribe() {
      return { namespaces: [] };
    },
    followSession(sessionId: string, handler: typeof follow) {
      follow = handler;
      // 真服务端开帧就是一份 snapshot：交点空日志的快照（`cursor: 0`），与真链路上
      // 「刚建 / 刚接回的壳还没有任何记录」一致
      handler.onItem({
        type: "snapshot",
        header: { version: 3, id: sessionId, createdAt: 1, cwd: CWD, isSeeded: false },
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

interface ControllerInternals {
  refreshSessions(): Promise<void>;
  snapshotFor(viewId: string): { agentPreset: string | null; agentPresetChoice: string | null };
  onControlFrame(frame: unknown): void;
  onEventFrame(frame: unknown): Promise<void>;
  setConnection(state: string, detail?: string): void;
  scopes: Map<string, Record<string, unknown>>;
  openScopeFollow(scope: unknown): void;
  writeScopeRunning(scope: unknown, running: boolean): void;
  viewAgentPreset: Map<string, string>;
  client: unknown;
  connection: string;
  sessions: { id: string; blank?: boolean }[];
  deletedSessionIds: Set<string>;
  viewSessions: Map<string, string>;
  newSessionCwd?: string;
  bindView(viewId: string): void;
  openSession(viewId: string, sessionId: string): Promise<void>;
  restoreViewSession(viewId: string, sessionId: string): Promise<void>;
  loadAgentPresets(): Promise<void>;
  applyDeveloperTools(settings: { ns?: string; value?: unknown }[]): void;
  handle(message: Record<string, unknown>, viewId: string): Promise<void>;
}

function makeController(seed: { sessionId: string; blank?: boolean; preset?: string }[], rosterOverride?: unknown) {
  const controller = new ChatController(
    fakeServer() as never,
    (line: string) => undefined,
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: { target: string; frame: Record<string, unknown> }[] = [];
  (
    controller as never as {
      subscribe(listener: (target: string, frame: Record<string, unknown>) => void): unknown;
    }
  ).subscribe((target, frame) => frames.push({ target, frame }));
  const c = controller as unknown as ControllerInternals;
  const client = fakeClient(seed, rosterOverride);
  c.client = client as never;
  c.connection = "connected";
  c.newSessionCwd = CWD;
  // 真链路上预设目录由 `onConnected` 取；这些用例从「已连接」起步，补这一趟。
  // 少了它 `agentPresetFor` 认不出部署默认（roster 空），认领那条路报出的预设与
  // 空态胶囊显示的档位就都不是这里要验证的东西。
  void c.loadAgentPresets();
  return { c, client, frames };
}

/** 让排上队的微任务跑完（这些链全是同步代码 + 立即 resolve 的假 RPC）。 */
async function settle(): Promise<void> {
  for (let round = 0; round < 8; round += 1) await new Promise((resolve) => setImmediate(resolve));
}

/**
 * 界面收到的失败提示（`@agentPresetFailed:` 那一类）。
 *
 * 通知取代了从前的瞬时 `toast` 帧：取每个窗口**最近一次**收到的镜像，再挑 warn 那档。
 */
function warnings(frames: { target?: string; frame: Record<string, unknown> }[]): string[] {
  const latest = new Map<string, { level: string; text: string }[]>();
  for (const { target, frame } of frames) {
    const patch = (frame as { patch?: { notifications?: { level: string; text: string }[] } }).patch;
    if (patch?.notifications) latest.set(target ?? "", patch.notifications);
  }
  return [...latest.values()]
    .flat()
    .filter((notice) => notice.level === "warn")
    .map((notice) => notice.text);
}

console.log("blankPresetAdopt: 空壳记着的预设被删掉之后还切不切得动（驱动真控制器，offline stub）");

// ---------- 一、报障现场：空壳记着一条已经不存在的预设 ----------
//
// 点「+」把窗口落到这条空壳上：宿主必须**指名认领**它（`session/create` 带 `sessionId`），
// 认领时先报日志里那个预设（服务端回 not-found），再退回部署默认重试一次。之后这条会话
// 是活的、预设切得动——用户报的「无法切换预设」就是这两步都缺。
{
  const { c, client, frames } = makeController([{ sessionId: SHELL, preset: GONE }]);
  c.bindView("v1");
  await c.handle({ type: "newSession" }, "v1");
  await settle();

  console.log(
    `  调用序列：${client.methods().join(" → ")}\n` +
      `  服务端：${SHELL} 预设=${client.presetOf(SHELL)} 活着=${client.live.has(SHELL)}`,
  );
  assert.strictEqual(
    c.viewSessions.get("v1"),
    SHELL,
    "空壳还是那条（认领不等于另建：服务端回的 sessionId 就是它）",
  );
  const adopts = client.calls.filter(
    (call) => call.method === "session/create" && call.params.sessionId === SHELL,
  );
  assert.ok(
    adopts.length >= 1,
    "点「+」复用已有空壳时应通过 `session/create` 指名认领",
  );
  assert.strictEqual(
    adopts[0].params.agentPreset,
    GONE,
    "认领时先照日志里记着的那个预设报一次（还在就什么都不改，这是「复用不动它的预设」那条口径）",
  );
  assert.strictEqual(
    adopts.length,
    2,
    "服务端回 `agent-preset/not-found` 之后要**不带预设再认领一次**（官方 `restoreBlank` 的兜底）",
  );
  assert.strictEqual(adopts[1].params.agentPreset, undefined, "第二次认领不再点名预设，由服务端按部署默认组装");
  assert.strictEqual(client.presetOf(SHELL), DEFAULT_PRESET, "那条空壳的预设换成了部署默认");
  assert.ok(client.live.has(SHELL), "认领之后它的 Agent 必须是活的（`agentPresets/select` 只认活 Agent）");

  // 用户报的那件事：在这个会话里点预设胶囊切到另一档
  await c.handle({ type: "setAgentPreset", id: "ptc", sessionId: SHELL }, "v1");
  await settle();
  console.log(`  切预设之后：预设=${client.presetOf(SHELL)}；告警=${warnings(frames).join(" / ") || "（无）"}`);
  assert.strictEqual(client.presetOf(SHELL), "ptc", "修好之后预设必须切得动（用户报障的正面）");
  assert.deepStrictEqual(warnings(frames), [], "切换不该再弹「切换失败」");
}

// ---------- 二、记着的预设还在：认领一次就好，且不许改它 ----------
//
// 「复用不动它的预设」是**有意**的口径（空态页那几枚胶囊显示的就是这条会话的真实状态）。
// 认领时把日志里那个预设照原样报一次，服务端发现目标与现状相同就什么都不记——既激活了
// Agent，又没动用户当初的选择。
{
  const { c, client } = makeController([{ sessionId: SHELL, preset: "ptc" }]);
  c.bindView("v1");
  await c.handle({ type: "newSession" }, "v1");
  await settle();

  const adopts = client.calls.filter(
    (call) => call.method === "session/create" && call.params.sessionId === SHELL,
  );
  console.log(`  调用序列：${client.methods().join(" → ")}`);
  assert.strictEqual(adopts.length, 1, "预设还在时只认领一次（不必再退回默认）");
  assert.strictEqual(adopts[0].params.agentPreset, "ptc", "报的是它自己那个预设");
  assert.strictEqual(client.presetOf(SHELL), "ptc", "认领不许顺手改掉这条会话记着的预设");
  assert.ok(client.live.has(SHELL), "认领要激活 Agent");
  assert.strictEqual(c.viewSessions.get("v1"), SHELL, "窗口落在它上面");
}

// 隐藏 / 关闭 legacy 的预设仍在可用目录（unavailable / legacyIds）里：旧版把「不在可选
// 目录里」当成已删除，会认领空壳并退回部署默认，丢掉会话记录的选择。
{
  const hiddenRoster = {
    presets: [{ id: "ptc", isDefault: true }],
    legacyEnabled: false,
    legacyIds: ["standard", "cordis"],
    unavailable: {
      standard: { id: "standard" },
      cordis: { id: "standard" },
      minimal: { id: "minimal" },
    },
  };
  const { c, client } = makeController([{ sessionId: SHELL, preset: "minimal" }], hiddenRoster);
  c.bindView("v1");
  await c.refreshSessions();
  await c.openSession("v1", SHELL);
  await settle();
  await c.handle({ type: "send", text: "第一条", gesture: "enter" }, "v1");
  await settle();
  assert.ok(!client.methods().includes("session/create"), "隐藏预设不触发认领回退");
  assert.strictEqual(client.presetOf(SHELL), "minimal", "unavailable 里的会话记录原样保留");
  assert.deepStrictEqual(
    client.calls.filter(call => call.method === "session/prompt").map(call => call.params),
    [{ sessionId: SHELL, active: false }],
    "直接向原会话提交，不创建新壳",
  );
}

// 旧版菜单隐藏（ui-settings.enabled=false）只影响展示：记录确实已丢失时仍须修复，
// 记录仍在目录里时不能因为看不到菜单就认领并退回部署默认。
{
  const oldRoster = { presets: [{ id: "standard", isDefault: true }, { id: "ptc" }, { id: "cordis" }] };
  for (const [preset, expectRepair] of [[GONE, true], ["ptc", false]] as const) {
    const { c, client } = makeController([{ sessionId: SHELL, preset }], oldRoster);
    c.bindView("v1");
    await c.loadAgentPresets();
    c.applyDeveloperTools([{ ns: "ui-settings", value: { enabled: false } }]);
    await c.restoreViewSession("v1", SHELL);
    await settle();
    assert.strictEqual(client.methods().includes("session/create"), expectRepair,
      `旧版菜单隐藏时${expectRepair ? "仍修复已丢失的预设" : "不得认领仍在目录里的预设"}`);
    assert.strictEqual(client.presetOf(SHELL), expectRepair ? DEFAULT_PRESET : "ptc",
      "旧版菜单隐藏不改变记录本身的保留 / 兜底结果");
  }
}

// 新代被隐藏的 chat、legacyIds 与 unavailable 里的声明仍是有效声明，不得当成已删除。
{
  const declarations = [
    ["unavailable", { presets: [{ id: "ptc", isDefault: true }], legacyEnabled: false, legacyIds: ["standard"], unavailable: { standard: { id: "standard" } } }, "standard"],
    ["legacyIds", { presets: [{ id: "ptc", isDefault: true }], legacyEnabled: false, legacyIds: ["standard"], unavailable: {} }, "standard"],
    ["隐藏 chat", { presets: [{ id: "ptc", isDefault: true }, { id: "chat" }], legacyEnabled: false, legacyIds: [], unavailable: {} }, "chat"],
  ] as const;
  for (const [label, roster, preset] of declarations) {
    const { c, client } = makeController([{ sessionId: SHELL, preset }], roster);
    c.bindView("v1");
    await c.restoreViewSession("v1", SHELL);
    await settle();
    assert.ok(!client.methods().includes("session/create"), `${label} 中的声明保护记录不被认领`);
    assert.strictEqual(client.presetOf(SHELL), preset, `${label} 中的记录原样保留`);
  }
}

// ---------- 三、恢复失效预设；手动浏览历史不发创建请求 ----------
//
// 自动恢复窗口时，只有可用目录明确缺少原预设，才在跟随原会话后补发认领。
{
  const { c, client } = makeController([{ sessionId: SHELL, preset: GONE }]);
  c.bindView("v1");
  // 恢复那条路会先确认会话还在（列表为空时先拉一份）——这里就走它
  await c.restoreViewSession("v1", SHELL);
  await settle();

  console.log(
    `  调用序列：${client.methods().join(" → ")} 预设=${client.presetOf(SHELL)} 活着=${client.live.has(SHELL)}`,
  );
  assert.ok(client.live.has(SHELL), "自动恢复时应激活预设已失效的空壳");
  assert.strictEqual(client.presetOf(SHELL), DEFAULT_PRESET, "记着的预设没了就退回部署默认");
  assert.strictEqual(c.viewSessions.get("v1"), SHELL, "窗口仍在这条会话上（认领不换会话）");
}

{
  const { c, client, frames } = makeController([{ sessionId: SHELL, preset: GONE }]);
  c.bindView("v1");
  await c.refreshSessions();
  await c.handle({ type: "openSession", sessionId: SHELL }, "v1");
  await settle();
  assert.ok(!client.methods().includes("session/create"), "旧预设失效也不在浏览历史时认领");
  await c.handle({ type: "setAgentPreset", id: "ptc", sessionId: SHELL }, "v1");
  await settle();
  assert.strictEqual(client.presetOf(SHELL), "ptc", "用户改选时仍能从已删除的预设恢复");
  assert.deepStrictEqual(warnings(frames), []);
}

{
  const { c, client } = makeController([{ sessionId: SHELL, preset: GONE }]);
  c.bindView("v1");
  await c.refreshSessions();
  await c.openSession("v1", SHELL);
  await settle();
  assert.ok(!client.methods().includes("session/create"));
  await c.handle({ type: "send", text: "第一条", gesture: "enter" }, "v1");
  await settle();
  assert.deepStrictEqual(client.calls.filter(call => call.method === "session/prompt").map(call => call.params),
    [{ sessionId: SHELL, active: true }], "首次发送前恢复失效预设，只向原会话提交一次");
}

// 对照上一例：默认预设兜底认领遇到写锁，服务端返回其他 ID。只验证路由，不假定原 Agent 已激活。
{
  const { c, client } = makeController([{ sessionId: SHELL, preset: GONE }]);
  c.bindView("v1");
  await c.refreshSessions();
  client.activating.add(SHELL);
  await c.openSession("v1", SHELL);
  await settle();
  assert.ok(!client.methods().includes("session/create"), "浏览历史本身不触发认领");
  await c.handle({ type: "send", text: "第一条", gesture: "enter" }, "v1");
  await settle();

  const minted = client.rows.find(row => row.sessionId !== SHELL);
  assert.ok(minted && client.live.has(minted.sessionId), "前置：写锁阻止复用，夹具确实另建了可用会话");
  assert.strictEqual(minted.preset, DEFAULT_PRESET, "另建的会话使用兜底预设");
  assert.strictEqual(client.presetOf(SHELL), GONE, "兜底预设不能写到未认领的原会话");
  assert.strictEqual(c.viewSessions.get("v1"), SHELL, "认领返回其他 ID 不得改变窗口绑定");
  assert.deepStrictEqual(client.calls.filter(call => call.method === "session/prompt").map(call => call.params.sessionId),
    [SHELL], "只向原会话提交一次，不向另建的会话发送消息");
}

{
  const { c, client } = makeController([{ sessionId: SHELL, preset: "ptc" }]);
  c.bindView("v1");
  await c.restoreViewSession("v1", SHELL);
  await settle();
  assert.strictEqual(c.viewSessions.get("v1"), SHELL);
  assert.ok(!client.methods().includes("session/create"), "恢复正常空壳只依赖跟随流激活");
}

// ---------- 四、已经在空壳上再点「+」：**完全 no-op**，不删目录、不换 id ----------
//
// 用户 2026-10-17 21:00 口径：停在一条空壳上点「+」什么都不做
// ——目录保留、id 不变、绑定不动，它记着的预设照旧留着（不写回部署默认）。只有窗口**不在**
// 空壳上（内容会话 / 无壳）时才落壳。
{
  const { c, client } = makeController([{ sessionId: SHELL, preset: DEFAULT_PRESET }]);
  c.bindView("v1");
  await c.handle({ type: "newSession" }, "v1");
  await settle();
  assert.strictEqual(c.viewSessions.get("v1"), SHELL, "前置：窗口落在原有的空壳上");
  const createsBefore = client.calls.filter((call) => call.method === "session/create").length;
  // 在壳上改一档预设：no-op 之后照旧留着它（不再写回部署默认）
  await c.handle({ type: "setAgentPreset", id: "ptc", sessionId: SHELL }, "v1");
  await settle();
  assert.strictEqual(client.presetOf(SHELL), "ptc", "前置：这条壳记着的预设被改成 ptc");
  const callsBefore = client.calls.length;

  await c.handle({ type: "newSession" }, "v1");
  await settle();

  console.log(
    `  再点一次「+」：仍是 ${c.viewSessions.get("v1")}；预设=${client.presetOf(SHELL)}；` +
      `已删集合=${[...c.deletedSessionIds].join(", ") || "（空）"}`,
  );
  assert.strictEqual(c.viewSessions.get("v1"), SHELL, "同一窗口再点「+」完全 no-op（不换 id）");
  assert.ok(!c.deletedSessionIds.has(SHELL), "旧会话目录**不删**");
  assert.ok(c.sessions.some((row) => row.id === SHELL), "它仍留在宿主列表里（这一次仍绑着它）");
  assert.strictEqual(client.presetOf(SHELL), "ptc", "no-op 不改写预设（用户刚选的那一档照旧留着）");
  assert.strictEqual(client.calls.length, callsBefore, "no-op 一条 RPC 都不发（连认领也不发）");
  assert.strictEqual(
    client.calls.filter((call) => call.method === "session/create").length,
    createsBefore,
    "no-op 不认领、也不另铸",
  );
}

// ---------- 五、两个窗口都进空态：**共用**同一条空壳 ----------
//
// 用户 2026-11-02 口径取代了 2026-10-17 的「按窗口独占」：空壳由窗口共享，第二个窗口
// 进空态接回同一条（官方字面行为），不再另建一条。
{
  const { c, client } = makeController([{ sessionId: SHELL, preset: DEFAULT_PRESET }]);
  c.bindView("v1");
  c.bindView("v2");
  await c.handle({ type: "newSession" }, "v1");
  await settle();
  assert.strictEqual(c.viewSessions.get("v1"), SHELL, "第一个窗口接回那条现成空壳");

  await c.handle({ type: "newSession" }, "v2");
  await settle();

  const second = String(c.viewSessions.get("v2"));
  console.log(`  两个窗口各自进空态：v1=${c.viewSessions.get("v1")}；v2=${second}`);
  assert.strictEqual(second, SHELL, "第二个窗口共用同一条空壳（不再按窗口独占）");
  assert.strictEqual(client.rows.length, 1, "没有另铸会话");
  assert.strictEqual(c.viewSessions.get("v1"), SHELL, "第一个窗口的绑定不被打扰");
  assert.ok(!c.deletedSessionIds.has(SHELL), "任何一条都不许因此被删");

  // 两个窗口都停在同一条壳上之后再点「+」：各自 no-op，谁也不换会话
  await c.handle({ type: "newSession" }, "v1");
  await settle();
  assert.strictEqual(c.viewSessions.get("v1"), SHELL, "v1 仍在这一条上（no-op）");
  assert.strictEqual(c.viewSessions.get("v2"), SHELL, "v2 的会话照旧");
}

console.log("blankPresetAdopt: 空壳认领、停在空壳上点「+」的 no-op 与窗口共享 ✓");

/** 有历史但日志没有预设。模拟跟随流在后台激活 Agent、控制流投递完整投影及更新。 */
async function historyHarness() {
  const { c, client, frames } = makeController([{ sessionId: SHELL, blank: false }]);
  c.bindView("v1");
  await c.refreshSessions();
  await c.openSession("v1", SHELL);
  await settle();
  client.live.add(SHELL);
  let seq = 1;
  const update = (values: Record<string, unknown>) => c.onControlFrame({
    type: "projection", sessionId: SHELL, seq: ++seq,
    changes: Object.entries(values).map(([key, val]) => ({ key, val })),
  });
  const select = (id: string, sessionId = SHELL) => c.handle({ type: "setAgentPreset", id, sessionId }, "v1");
  const state = () => c.snapshotFor("v1");
  return { c, client, frames, update, select, state };
}

const unrecorded = { sessionListMetadata: { blank: false }, agentPresetSelectable: true, agentPreset: null };

/** 空壳会话的夹具：列表整份失败时宿主账本里没有这条会话行。 */
async function blankShellHarness(options: { listFails?: boolean } = {}) {
  const { c, client, frames } = makeController([{ sessionId: SHELL, blank: true }]);
  if (options.listFails === true) {
    client.listSessions = async () => {
      throw new Error("session/list down");
    };
  }
  c.bindView("v1");
  await settle();
  try {
    await c.refreshSessions();
  } catch {
    // 列表整份失败：宿主账本里没有这条会话行
  }
  await c.openSession("v1", SHELL);
  await settle();
  client.live.add(SHELL);
  let seq = 1;
  const update = (values: Record<string, unknown>) => c.onControlFrame({
    type: "projection", sessionId: SHELL, seq: ++seq,
    changes: Object.entries(values).map(([key, val]) => ({ key, val })),
  });
  const select = (id: string) => c.handle({ type: "setAgentPreset", id, sessionId: SHELL }, "v1");
  return { c, client, frames, update, select, state: () => c.snapshotFor("v1") };
}

/** 发给服务端的预设改选次数（`agentPresets/select`）。 */
const presetSelectCalls = (client: { calls: { method: string }[] }): number =>
  client.calls.filter((call) => call.method === "agentPresets/select").length;

/**
 * 把 `agentPresets/select` 换成可手动结算的挂起 promise。
 *
 * `sent` 记实际发出的档位（按发出顺序），`settles` 按发出顺序排队：夹具要能造出
 * 「第一笔还没回来时用户又点了别的档」这一刻，并在这一刻插入跟随流投影帧。
 */
function deferredPresetSelect(client: ReturnType<typeof fakeClient>) {
  const sent: string[] = [];
  const settles: { resolve(id: string): void; reject(error: unknown): void }[] = [];
  client.selectAgentPreset = (agentId: string, agentPreset: string) => {
    client.calls.push({ method: "agentPresets/select", params: { agentId, agentPreset } });
    sent.push(agentPreset);
    return new Promise<string>((resolve, reject) => settles.push({ resolve, reject }));
  };
  return { sent, settles };
}

{
  const { c, client, update, state, select, frames } = await historyHarness();
  update({ agentPreset: "standard", sessionListMetadata: { blank: false } });
  await select("ptc");
  assert.strictEqual(state().agentPresetChoice, null);
  assert.ok(!client.methods().includes("agentPresets/select"), "缺少新投影时，旧版历史仍只读");
  update({ agentPresetSelectable: true, sessionListMetadata: { blank: true } });
  assert.strictEqual(state().agentPresetChoice, "blank", "首条消息受理不能提前开放输入区入口");
  update(unrecorded);
  await settle();
  assert.strictEqual(state().agentPreset, "ptc");
  assert.strictEqual(state().agentPresetChoice, "history");
  assert.deepStrictEqual(client.calls.filter(x => x.method === "agentPresets/composed").map(x => x.params), [{ agentId: SHELL }]);
  await select("ptc");
  await select("standard", "another-session");
  const scope = c.scopes.get(SHELL)!;
  scope.running = true;
  await select("standard");
  scope.running = false;
  assert.ok(!client.methods().includes("agentPresets/select"), "打开、同值、过期窗口与运行中都不写入");
  await select("standard");
  assert.strictEqual(state().agentPreset, "standard");
  assert.strictEqual(c.viewAgentPreset.size, 0);
  update({ agentPreset: "standard" });
  await select("ptc");
  assert.strictEqual(state().agentPreset, "ptc", "选定后尚未开轮仍能更改");
  update({ agentPresetSelectable: false, agentPreset: "ptc" });
  await select("standard");
  assert.strictEqual(state().agentPresetChoice, "locked");
  assert.strictEqual(client.methods().filter(m => m === "agentPresets/select").length, 2);
  assert.deepStrictEqual(warnings(frames), []);
  c.onControlFrame({ type: "baseline", value: { projections: { [SHELL]: { asOfSeq: 20, values: {} } } } });
  assert.strictEqual(state().agentPresetChoice, null);
  assert.strictEqual(state().agentPreset, null);
}

for (const answer of [null, { id: "ptc" }]) {
  const { client, update, state } = await historyHarness();
  client.composed = async () => answer;
  update(unrecorded);
  await settle();
  assert.strictEqual(state().agentPreset, null, "空或异常回包不猜默认预设");
}
{
  const { client, update, state, select } = await historyHarness();
  update(unrecorded);
  await settle();
  let finish!: (id: string) => void;
  client.selectAgentPreset = () => new Promise<string>(resolve => { finish = resolve; });
  const selecting = select("standard");
  await settle();
  update({ agentPreset: "ptc", agentPresetSelectable: false });
  finish("standard");
  await selecting;
  assert.strictEqual(state().agentPreset, "ptc", "迟到的选择回执不能覆盖新投影");
}
for (const mode of ["record", "lock", "reconnect"]) {
  const { c, client, update, state } = await historyHarness();
  let finish!: (id: string) => void;
  client.composed = () => new Promise<string>(resolve => { finish = resolve; });
  update(unrecorded);
  assert.strictEqual(state().agentPreset, null, "未查到组装身份时不猜默认");
  if (mode === "record") update({ agentPreset: "standard" });
  if (mode === "lock") update({ agentPresetSelectable: "true" });
  if (mode === "reconnect") {
    client.composed = async () => "standard";
    c.openScopeFollow(c.scopes.get(SHELL));
  }
  finish("ptc");
  await settle();
  assert.strictEqual(state().agentPreset, mode === "lock" ? null : "standard", `迟到的组装身份不覆盖 ${mode}`);
  if (mode === "lock") assert.strictEqual(state().agentPresetChoice, "locked");
}
console.log("blankPresetAdopt: 历史会话预设只读查询、重新选择、锁定和重连隔离 ✓");

// ---------- 组装查询的一次瞬时失败不影响后续重试 ----------
//
// 现场：`ensureComposedPreset` 在发 RPC **之前**就把 `scope.composedPreset` 占上了（它
// 既是缓存又是在途标记）。非 `gateway/lookup-not-found` 的错误直接 return，三轮
// `lookup-not-found` 走完也直接返回——占位都留着。此后再有 `applyAgentPresetProjection`
// 都在「已有占位」这一步早退，输入区的预设入口本轮再也不出现。
{
  const { client, update, state } = await historyHarness();
  let composedCalls = 0;
  client.composed = async () => {
    composedCalls += 1;
    throw new Error("temporary failure");
  };
  update(unrecorded);
  await settle();
  assert.strictEqual(composedCalls, 1, "前置：这一趟投影真的去查了组装身份");
  assert.strictEqual(state().agentPreset, null, "失败时不猜默认值");

  // 「服务恢复」：同一份未记录可选投影再投一次，宿主必须还能再查一次
  client.composed = async () => {
    composedCalls += 1;
    return "ptc";
  };
  update(unrecorded);
  await settle();
  assert.strictEqual(composedCalls, 2, "瞬时失败之后下一次投影必须重新查询（失败不能留下永久占位）");
  assert.strictEqual(state().agentPreset, "ptc", "恢复后拿到组装身份，输入区入口才会出现");
}

// ---------- 首笔在途时再选，宿主串行补发末次目标 ----------
//
// 现场：首笔在途时那次点击被早退整个吞掉（当时连「记下末次目标」都没有）；界面
// 卡片点完立即关菜单、没有提交中禁用态，于是用户看到的是「点了没反应、停在第一档」。
{
  const { client, update, state, select, frames } = await historyHarness();
  // 回帧前点回原值，也必须把这次选择作为末次目标。
  client.composed = async () => "standard";
  update(unrecorded);
  await settle();
  assert.strictEqual(state().agentPreset, "standard", "前置：未记录会话查到组装身份 standard");

  const { sent, settles } = deferredPresetSelect(client);

  const first = select("ptc");
  await settle();
  const second = select("standard");
  await settle();
  assert.deepStrictEqual(sent, ["ptc"], "首笔在途时不许并发发出第二笔（服务端记序不由点序决定）");

  settles[0].resolve("ptc");
  await settle();
  assert.deepStrictEqual(sent, ["ptc", "standard"], "首笔结束后补发末次目标，不丢弃这次点击");

  settles[1].resolve("standard");
  await first;
  await second;
  await settle();
  assert.strictEqual(state().agentPreset, "standard", "最终停在末次选择");
  assert.deepStrictEqual(warnings(frames), [], "两笔都成功，不该有失败提示");
}

// ---------- 列表失败 / 缺行时，空壳改选按肯定证据放行或明确提示 ----------
//
// 现场：`isBlankShell` 要求 `session/list` 那一行存在且 `blank === true`，列表整份失败或
// 缺行时返回 false；而界面按投影显示空壳入口（`agentPresetChoice === "blank"`）。
// 入口可见、点击后一条 RPC 都不发、也没有提示。「没有这一行」与「明确不是空壳」必须分开。

// a) 投影 `sessionListMetadata.blank === true`：这是肯定证据，放行
{
  const { client, update, select, state, frames } = await blankShellHarness({ listFails: true });
  update({ agentPresetSelectable: true, sessionListMetadata: { blank: true }, agentPreset: null });
  await settle();
  assert.strictEqual(state().agentPresetChoice, "blank", "前置：入口按投影显示（界面本来就能点到）");
  const before = presetSelectCalls(client);
  await select("standard");
  await settle();
  assert.strictEqual(presetSelectCalls(client), before + 1, "列表整份失败但投影说 blank，必须放行这一笔");
  assert.strictEqual(client.presetOf(SHELL), "standard", "服务端真的收到了这次改选");
  assert.deepStrictEqual(warnings(frames), [], "放行成功不该有提示");
}

// b) 列表缺行且没有 blank 投影：判不出来，明说这次没生效而不是静默
{
  const { update, select, client, state, frames } = await blankShellHarness({ listFails: true });
  update({ agentPresetSelectable: true, agentPreset: null });
  await settle();
  assert.strictEqual(state().agentPresetChoice, "blank", "前置：界面仍按投影显示空壳入口");
  const before = presetSelectCalls(client);
  await select("standard");
  await settle();
  assert.strictEqual(presetSelectCalls(client), before, "判不出来时不假装生效");
  assert.deepStrictEqual(warnings(frames), ["@agentPresetUnavailable"], "判不出来时明确提示，不静默丢弃");
}

// c) 列表行在、且明确不说空：维持原来的保守 no-op，不提示（这不是「判不出来」）
{
  const { client, update, select, state, frames } = await historyHarness();
  update({ agentPresetSelectable: true, agentPreset: null });
  await settle();
  assert.strictEqual(state().agentPresetChoice, "blank", "前置：缺 sessionListMetadata 投影时入口仍可见");
  const before = presetSelectCalls(client);
  await select("standard");
  await settle();
  assert.strictEqual(presetSelectCalls(client), before, "有肯定证据说它不是空壳时不写入（旧口径不变）");
  assert.deepStrictEqual(warnings(frames), [], "这条是「明确不是空壳」，不是「判不出来」：保持静默");
}

// ---------- 反向：串行化与新准入判据不许松动既有口径 ----------
{
  const { c, client, update, state, select } = await historyHarness();
  update(unrecorded);
  await settle();
  const scope = c.scopes.get(SHELL)!;
  const before = presetSelectCalls(client);
  scope.running = true;
  await select("standard");
  scope.running = false;
  assert.strictEqual(presetSelectCalls(client), before, "运行中不写入（串行化不绕过这道闸）");
  update({ agentPresetSelectable: false, agentPreset: "ptc" });
  assert.strictEqual(state().agentPresetChoice, "locked");
  await select("standard");
  assert.strictEqual(presetSelectCalls(client), before, "锁定后不写入");
}
{
  const { client, update, state, select } = await historyHarness();
  update(unrecorded);
  await settle();
  let finish!: (id: string) => void;
  client.selectAgentPreset = (agentId: string, agentPreset: string) => {
    client.calls.push({ method: "agentPresets/select", params: { agentId, agentPreset } });
    return new Promise<string>((resolve) => { finish = resolve; });
  };
  // 选择等待期间收到同会话的新投影与锁定：那是更新的权威事实
  const selecting = select("standard");
  await settle();
  update({ agentPreset: "ptc", agentPresetSelectable: false });
  finish("standard");
  await selecting;
  assert.strictEqual(state().agentPreset, "ptc", "迟到的选择回执不能覆盖新投影");
}

// ============================================================================
// 连点串行送达：排队目标要扛过投影清闸
// ============================================================================
//
// 真服务端在 `agentPresets/select` **内部**就 append `agent-preset/selected`，跟随流的
// `agentPreset` 投影帧很容易**先于** HTTP 回执到达。投影帧一到，在途身份按「迟到回执
// 不得覆盖新投影」作废——但排队目标不能跟着作废，否则用户点的第二档会被静默丢弃。

// ---------- 投影先到：仍补发末次目标，且晚到的成功回执不覆盖投影 ----------
//
// 三个值刻意互不相同：投影写 `fast`、第一笔回执说 `ptc`、排队的末次目标是 `standard`。
// `fast` 用来证明回执没覆盖投影，`standard` 用来证明补发真的发出去了。
{
  const { client, update, state, select, frames } = await historyHarness();
  client.composed = async () => "standard";
  update(unrecorded);
  await settle();
  assert.strictEqual(state().agentPreset, "standard", "前置：未记录会话查到组装身份 standard");
  const { sent, settles } = deferredPresetSelect(client);

  const first = select("ptc");
  await settle();
  const second = select("standard");
  await settle();
  assert.deepStrictEqual(sent, ["ptc"], "前置：首笔在途时第二笔只排队");

  // 服务端 append 的投影帧先于 HTTP 回执到达（复现现场的关键一步）
  update({ agentPreset: "fast" });
  await settle();
  assert.strictEqual(state().agentPreset, "fast", "前置：投影已把会话值设成 fast");

  settles[0].resolve("ptc");
  await settle();
  assert.deepStrictEqual(sent, ["ptc", "standard"], "在途身份被投影清掉之后仍要补发末次目标");
  assert.strictEqual(state().agentPreset, "fast", "晚到的成功回执（ptc）不得覆盖投影值（fast）");

  settles[1].resolve("standard");
  await first;
  await second;
  await settle();
  assert.strictEqual(state().agentPreset, "standard", "最终停在末次选择");
  assert.deepStrictEqual(warnings(frames), [], "两笔都成功，不该有失败提示");
}

// ---------- 连点三档：只发第一档与末次档，中间那档不发出 ----------
{
  const { client, update, state, select, frames } = await historyHarness();
  client.composed = async () => "standard";
  update(unrecorded);
  await settle();
  const { sent, settles } = deferredPresetSelect(client);

  const first = select("ptc");
  await settle();
  const second = select("fast");
  await settle();
  const third = select("standard");
  await settle();
  assert.deepStrictEqual(sent, ["ptc"], "前置：后两档都只排队");

  settles[0].resolve("ptc");
  await settle();
  assert.deepStrictEqual(sent, ["ptc", "standard"], "只发第一档与末次档（中间那档被末次语义覆盖）");

  settles[1].resolve("standard");
  await first;
  await second;
  await third;
  await settle();
  assert.strictEqual(state().agentPreset, "standard", "最终停在末次选择 C");
  assert.deepStrictEqual(warnings(frames), [], "三档连点都不该有失败提示");
}

// ---------- 投影清闸之后第一笔失败：仍要提示，不许吞掉 ----------
{
  const { client, update, state, select, frames } = await historyHarness();
  client.composed = async () => "standard";
  update(unrecorded);
  await settle();
  const { sent, settles } = deferredPresetSelect(client);

  const selecting = select("ptc");
  await settle();
  update({ agentPreset: "fast" });
  await settle();
  assert.strictEqual(state().agentPreset, "fast", "前置：投影已清掉在途身份");
  assert.deepStrictEqual(sent, ["ptc"], "前置：只发了一笔");

  settles[0].reject(new DshApiError("agent-preset/locked", "Agent preset is locked", {
    reason: "agent-preset/locked",
  }));
  await selecting;
  await settle();
  assert.deepStrictEqual(
    warnings(frames),
    ["@agentPresetFailed:agent-preset/locked"],
    "投影清掉在途身份不等于这一笔成功：失败仍要照既有 agentPresetFailed 提示",
  );
  assert.strictEqual(state().agentPreset, "fast", "失败不得改动投影设下的值");
}

// ---------- 补发的那一笔失败：同样要提示 ----------
{
  const { client, update, state, select, frames } = await historyHarness();
  client.composed = async () => "standard";
  update(unrecorded);
  await settle();
  const { sent, settles } = deferredPresetSelect(client);

  const first = select("ptc");
  await settle();
  const second = select("standard");
  await settle();
  update({ agentPreset: "fast" });
  await settle();
  settles[0].resolve("ptc");
  await settle();
  assert.deepStrictEqual(sent, ["ptc", "standard"], "前置：投影清闸后补发了末次目标");

  settles[1].reject(new DshApiError("agent-preset/not-found", "Unknown agent preset", {
    reason: "agent-preset/not-found",
  }));
  await first;
  await second;
  await settle();
  assert.deepStrictEqual(
    warnings(frames),
    ["@agentPresetFailed:agent-preset/not-found"],
    "补发的那一笔失败也要提示，不能因为投影清闸而吞掉",
  );
  assert.strictEqual(state().agentPreset, "fast", "失败时不猜默认值，保留投影值");
}

// ---------- 反向：换代 / 锁定 / 开始生成时排队目标作废，不再补发 ----------
{
  // a) 连接换代：同一域重开跟随流，排队目标属于上一代
  const { c, client, update, select, frames } = await historyHarness();
  client.composed = async () => "standard";
  update(unrecorded);
  await settle();
  const { sent, settles } = deferredPresetSelect(client);

  const first = select("ptc");
  await settle();
  const second = select("standard");
  await settle();
  c.openScopeFollow(c.scopes.get(SHELL));
  settles[0].resolve("ptc");
  await first;
  await second;
  await settle();
  assert.deepStrictEqual(sent, ["ptc"], "换代之后排队目标作废，不再补发");
  assert.deepStrictEqual(warnings(frames), [], "换代不是失败，不该弹切换失败");
}
{
  // b) 会话被锁定：服务端不再接受切换，排队目标一并作废
  const { client, update, state, select, frames } = await historyHarness();
  client.composed = async () => "standard";
  update(unrecorded);
  await settle();
  const { sent, settles } = deferredPresetSelect(client);

  const first = select("ptc");
  await settle();
  const second = select("fast");
  await settle();
  update({ agentPresetSelectable: false, agentPreset: "ptc" });
  await settle();
  assert.strictEqual(state().agentPresetChoice, "locked", "前置：会话已锁定");

  settles[0].resolve("ptc");
  await first;
  await second;
  await settle();
  assert.deepStrictEqual(sent, ["ptc"], "锁定之后排队目标作废，不再补发");
}
{
  // c) 开始生成：这一次改选已不可能算「空壳里点的一档」
  const { c, client, update, state, select, frames } = await historyHarness();
  client.composed = async () => "standard";
  update(unrecorded);
  await settle();
  const { sent, settles } = deferredPresetSelect(client);

  const first = select("ptc");
  await settle();
  const second = select("fast");
  await settle();
  c.writeScopeRunning(c.scopes.get(SHELL), true);
  settles[0].resolve("ptc");
  await first;
  await second;
  await settle();
  assert.deepStrictEqual(sent, ["ptc"], "开始生成之后排队目标作废，不再补发");
  assert.strictEqual(state().agentPreset, "ptc", "第一笔成功的结果照常生效");
  assert.deepStrictEqual(warnings(frames), [], "这不属于失败，不该弹提示");
}

// 自动重连尚未开新流时，旧 HTTP 回执也不能发布、报错或补发。
for (const failed of [false, true]) {
  const { c, client, update, select, state, frames } = await historyHarness();
  update({ ...unrecorded, agentPreset: "standard" });
  const { sent, settles } = deferredPresetSelect(client);
  const first = select("ptc");
  await settle();
  await select("fast");
  c.setConnection("connecting", "@connectionLost");
  client.follow.onError({ code: "stream/socket-closed", message: "closed" });
  if (failed) settles[0].reject(new Error("old connection"));
  else settles[0].resolve("ptc");
  await settle();
  assert.deepStrictEqual(sent, ["ptc"], "断线空档不补发排队目标");
  await first;
  assert.strictEqual(state().agentPreset, "standard", "旧回执不改已记录的预设");
  assert.deepStrictEqual(warnings(frames), [], "旧连接的失败不推给当前窗口");
  const offline = select("fast");
  await settle();
  assert.deepStrictEqual(sent, ["ptc"], "断线空档不受理新改选");
  await offline;
  c.setConnection("connected");
  c.openScopeFollow(c.scopes.get(SHELL));
  const fresh = select("fast");
  await settle();
  assert.deepStrictEqual(sent, ["ptc", "fast"], "同一客户端重开后允许新选择");
  settles[1].resolve("fast");
  await fresh;
  assert.strictEqual(state().agentPreset, "fast");
}
{
  const { c, client, update, state } = await historyHarness();
  let finish!: (id: string) => void;
  client.composed = () => new Promise<string>(resolve => { finish = resolve; });
  update(unrecorded);
  c.setConnection("connecting", "@connectionLost");
  finish("ptc");
  await settle();
  assert.strictEqual(state().agentPreset, null, "断线空档不采纳旧的组装查询");
  client.composed = async () => "standard";
  c.setConnection("connected");
  c.openScopeFollow(c.scopes.get(SHELL));
  await settle();
  assert.strictEqual(state().agentPreset, "standard", "新流重新查询，不沿用旧请求");
}
console.log("blankPresetAdopt: 自动重连空档隔离选择、排队和组装查询 ✓");

// 真实跟随流先开轮时，稍后到达的同值状态中继不能成为清队列的唯一机会。
for (const status of ["before", "after", "absent"]) {
  const { c, client, update, select, state } = await historyHarness();
  update({ ...unrecorded, agentPreset: "standard" });
  const { sent, settles } = deferredPresetSelect(client);
  const first = select("ptc");
  await settle();
  await select("fast");
  update({ agentPreset: "ptc" });
  const relay = (running: boolean) => c.onEventFrame({ type: "emit", event: "api-session/status", args: [SHELL, running] });
  if (status === "before") await relay(true);
  client.follow.onItem({ type: "event", event: { seq: 4, time: 100000, type: "turn/start", data: { turn: 1 } } });
  assert.strictEqual(c.scopes.get(SHELL)?.running, true);
  if (status === "after") await relay(true);
  client.follow.onItem({ type: "event", event: { seq: 5, time: 101000, type: "turn/end", data: { turn: 1, reason: { kind: "completed" } } } });
  if (status !== "absent") await relay(false);
  assert.strictEqual(c.scopes.get(SHELL)?.running, false);
  assert.strictEqual(state().agentPresetChoice, "history", "前置：锁定投影尚未送达");
  settles[0].resolve("ptc");
  await settle();
  assert.deepStrictEqual(sent, ["ptc"], `开轮即作废排队目标，收尾不恢复：status=${status}`);
  await first;
}
console.log("blankPresetAdopt: 跟随流开轮与中继交错不补发 ✓");
console.log("blankPresetAdopt: 预设失败可重试、连点串行化、空壳准入按肯定证据 ✓");
console.log("blankPresetAdopt: 连点串行送达扛过投影清闸（补发末次目标、不覆盖新投影）✓");
