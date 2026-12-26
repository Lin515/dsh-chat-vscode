/**
 * 乐观回显（用户消息预渲染）的**行为级**回归：驱动真 `ChatController`（offline stub），
 * 只看发给窗口的帧与假客户端收到的调用。
 *
 * 口径（用户 2026-09-25）：
 * - 按下发送那一刻**同步**产生回显，早于任何 await（连拉起后台都还没开始）；
 * - **只收「已经发出去」的那一类**：按下那一刻 agent 空闲 ⇒ 这一次会立刻
 *   `session/prompt`，回显进**对话流**（插在本轮助手行之前——真实行将来落在哪它就插在哪，
 *   交接不跳位）；
 * - **运行中发送（排队 / 插话）根本不进账本**：那条还没发出去，唯一的去处是输入框上方的
 *   排队区，那里由服务端名册驱动、与改动前逐字相同。它成功走队列/插话那条老路，失败也走
 *   老口径（正文回输入框 + 原生提示）——本次改动不碰它；
 * - 交接**无闪烁**：落位帧早于收回帧、durable 行带同一个 `rpcId`、图片借本地那份字节。
 *   这条在**直播**与**重放**（follow 开窗快照 / 加载更早的历史）两条路上都成立；
 * - **失败不撤回**：那一行留在对话流里标成 `failed`（红框 + 重发 / 撤回 + 原因），
 *   正文不回输入框；跨会话切换**不丢**（能切回来接着操作），只有宿主重启才消失；
 * - 失败行是纯界面对象：不进会话内容，只有「重发」能把同一段内容再发一次。
 *
 * vscode 依赖由 esbuild.scripts.mjs 的 alias 指到 `vscodeTestStub.ts`（离线、无网络、
 * 无 token、亚秒级）。
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";

process.on("unhandledRejection", (error) => {
  console.error("[pendingEcho] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

const { ChatController } = await import("../src/dsh/controller");
const { DshClient, DshApiError } = await import("../src/dsh/client");
import type { PendingMessageView } from "../src/shared/chat";
// 原生通知（`reportError`）的落点：桩里只记录，供「没有回显时才弹原生提示」这条口径断言
const { nativeErrors } = await import("./vscodeTestStub");

const CWD = "C:\\work\\demo";

interface Captured {
  target: string;
  frame: Record<string, unknown>;
}

/** 假服务端：会话作用域的 RPC 只认它自己创建过的 agent id（与真服务端同一条约束）。 */
function fakeClient(options: { running?: boolean; failPrompt?: boolean } = {}) {
  const rows: {
    sessionId: string;
    cwd: string;
    blank: boolean;
    updatedAt: number;
    running: boolean;
  }[] = [];
  const calls: string[] = [];
  /** 时间线：调用与帧按发生顺序混在一条线上（比偏移要稳，见 fetch 的 `marks`）。 */
  const timeline: string[] = [];
  const prompts: { sessionId: string; requestId: string; content: unknown[]; mode: string }[] = [];
  /** `followSession` / `followControl` 的 `onItem`：测试据此注入服务端帧。 */
  const followers: { session?: (value: unknown) => void; control?: (value: unknown) => void } = {};
  /** `prompt` 是否抛错（测试中途可以改：先失败一次、重发时放行）。 */
  let failPrompt = options.failPrompt === true;
  /** 摘哪一条队列项时失败（`stopRunning` 的回滚档要它）。 */
  let failRemoveOf: string | undefined;
  /**
   * `session/cancel` 之后服务端会回 `turn/end`（`running` 翻假）。
   *
   * 测试里直接这么摆：`waitUntilIdle` 是 8 秒轮询，不模拟这个收尾每个用例都要等满。
   */
  let onCancel: (() => void) | undefined;
  /**
   * 卡住 `prompt` 的闸：跟随流（durable 事件）与控制流（RPC 的 accepted）是两条 socket，
   * 「这一轮没落盘」的收网完全可能**先于** `session/prompt` resolve 到达（见
   * `settleLostSubmission` 的收场）。闸住它就能摆出那个次序。
   */
  let promptGate: Promise<void> | undefined;
  let releaseGate: (() => void) | undefined;
  return {
    calls,
    timeline,
    prompts,
    followers,
    rows,
    setFailPrompt(next: boolean) {
      failPrompt = next;
    },
    setFailRemove(itemId: string | undefined) {
      failRemoveOf = itemId;
    },
    setOnCancel(hook: () => void) {
      onCancel = hook;
    },
    /** 闸住下一条 `prompt`（`releasePrompt` 放行）：摆「回执先到、accepted 后到」的次序。 */
    holdPrompt() {
      promptGate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
    },
    releasePrompt() {
      const release = releaseGate;
      releaseGate = undefined;
      promptGate = undefined;
      release?.();
    },
    async cancel() {
      calls.push("session/cancel");
      onCancel?.();
      return { accepted: true };
    },
    async sessionWait(sessionId: string, timeoutMs: number) {
      calls.push(`wait:${sessionId}:${timeoutMs}`);
      return { reason: "idle" };
    },
    async resumeQueue(sessionId: string) {
      calls.push(`resume:${sessionId}`);
      return { accepted: true };
    },
    async createSession(target: { workspaceId?: string; cwd?: string }, reuse?: string) {
      calls.push("session/create");
      timeline.push("call:session/create");
      // 指名复用一条已有会话（`session/create` 的第二个位置参数，见 controller 的
      // `adoptBlankShell`）：服务端认得它就**还是那条**，不另铸
      if (reuse !== undefined && rows.some((row) => row.sessionId === reuse)) return { sessionId: reuse };
      const sessionId = `session-${rows.length + 1}`;
      rows.push({
        sessionId,
        cwd: target.cwd ?? "",
        blank: true,
        updatedAt: Date.now() + rows.length,
        running: options.running === true,
      });
      return { sessionId };
    },
    async listSessions() {
      calls.push("session/list");
      return { items: rows.map((row) => ({ ...row })) };
    },
    async updateQueueRemove(_sessionId: string, itemId: string) {
      calls.push(`session/updateQueueRemove:${itemId}`);
      if (itemId === failRemoveOf) throw new Error("queue-item-not-found");
      return { accepted: true };
    },
    async updateQueueSteer(_sessionId: string, itemId: string) {
      calls.push(`session/updateQueueSteer:${itemId}`);
      return { accepted: true };
    },
    /** 一次发送的提交：默认受理；`failPrompt` 时抛错（模拟没发出去）。 */
    async prompt(sessionId: string, content: unknown[], mode: string, requestId: string) {
      calls.push("session/prompt");
      timeline.push("call:session/prompt");
      prompts.push({ sessionId, content, mode, requestId });
      if (promptGate) await promptGate;
      if (failPrompt) throw new Error("prompt rejected");
      return { accepted: true };
    },
    async request(method: string, params?: Record<string, unknown>) {
      calls.push(method);
      if (method === "workspace/create") return { workspace: { workspaceId: "ws-1" } };
      if (method === "agentPresets/list") return { presets: [] };
      if (method === "session/projections") return { values: {} };
      const agentId = String(params?.agentId ?? "");
      if (!rows.some((row) => row.sessionId === agentId)) throw new Error("session not found");
      if (method === "commands/list") {
        return [
          { name: "plan", description: "切换计划模式" },
          { name: "compact", description: "压缩上下文" },
        ];
      }
      if (method === "fileReferences/list") return [];
      if (method === "sessionReferenceResolver/candidates") return [];
      if (method === "skills/list") return { skills: [] };
      if (method === "commands/execute") return { result: { kind: "success", text: "ok" } };
      return undefined;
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
    followSession(_sessionId: string, callbacks: { onItem: (value: unknown) => void }) {
      followers.session = callbacks.onItem;
      return { cancel() {} };
    },
    followJobs() {
      return { cancel() {} };
    },
    followControl(callbacks: { onItem: (value: unknown) => void }) {
      followers.control = callbacks.onItem;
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

function makeController(options: { running?: boolean; failPrompt?: boolean } = {}) {
  const controller = new ChatController(
    fakeServer() as never,
    () => undefined,
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const frames: Captured[] = [];
  const client = fakeClient(options);
  (
    controller as never as {
      subscribe(listener: (target: string, frame: Record<string, unknown>) => void): unknown;
    }
  ).subscribe((target, frame) => {
    frames.push({ target, frame });
    // 时间线上只记「回显非空」这一件事：它是本测试关心的那一帧
    const patch = (frame as { patch?: { pendingMessages?: unknown[] } }).patch;
    if (patch?.pendingMessages?.length) client.timeline.push("frame:echo");
  });
  const c = controller as unknown as {
    client: unknown;
    connection: string;
    sessions: { id: string }[];
    viewSessions: Map<string, string>;
    scopes: Map<string, import("../src/dsh/scope").SessionScope>;
    onWorkspaceFrame(frame: unknown): void;
    snapshotFor(viewId: string): import("../src/shared/chat").ChatState;
    teardownStreams(): void;
    interactions: import("../src/dsh/pendingInteractions").PendingInteractions;
    newSessionCwd?: string;
    bindView(viewId: string): void;
    handle(message: Record<string, unknown>, viewId: string): Promise<void>;
    /** 这个窗口（按窗口键折算）名下的回显。 */
    pendingEchoesOfView(viewId: string): PendingMessageView[];
    /** 这个窗口名下的草稿。 */
    draftOf(viewId: string): string | undefined;
    /** 这个窗口名下的附件芯片 id。 */
    attachmentIds(viewId: string): string[];
    /** 给这个窗口挂一个附件芯片（模拟用户在输入框上加附件）。 */
    putAttachment(
      viewId: string,
      attachment: {
        id: string;
        kind: "file" | "image";
        name: string;
        upload?: { status: "ready"; receiptId: string };
      },
    ): void;
  };
  // 测试侧的读表口子：键的折算规则与控制器同一套（`keyForView`），
  // 不然「按 viewId 查会话键」会读到一个不存在的键、断言就成了空的
  const inner = controller as unknown as {
    pendingMessages: Map<string, PendingMessageView[]>;
    drafts: Map<string, string>;
    /** 附件草稿的账本（`dsh/attachmentLifecycle.ts`）。 */
    attachments: {
      list(key: string | undefined): readonly { id: string }[];
      add(key: string, attachments: readonly { id: string }[]): void;
    };
    keyForView(viewId: string): string;
  };
  c.pendingEchoesOfView = (viewId) => [...(inner.pendingMessages.get(inner.keyForView(viewId)) ?? [])];
  c.draftOf = (viewId) => inner.drafts.get(inner.keyForView(viewId));
  c.attachmentIds = (viewId) => inner.attachments.list(inner.keyForView(viewId)).map((a) => a.id);
  c.putAttachment = (viewId, attachment) => {
    inner.attachments.add(inner.keyForView(viewId), [attachment]);
  };
  c.newSessionCwd = CWD;
  c.client = client as never;
  c.connection = "connected";
  return { c, frames, client };
}

/** 最近一帧发给 viewId 的某类型帧。 */
function lastFrame(frames: Captured[], viewId: string, type: string): Record<string, unknown> | undefined {
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const { target, frame } = frames[i];
    if (target === viewId && frame.type === type) return frame;
  }
  return undefined;
}

/** 最近一帧回显列表（`undefined` = 这一路从没发过）。 */
function pendingOf(frames: Captured[], viewId: string): PendingMessageView[] | undefined {
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    const { target, frame } = frames[i];
    if (target !== viewId || frame.type !== "patch") continue;
    const patch = frame.patch as { pendingMessages?: PendingMessageView[] } | undefined;
    if (patch && "pendingMessages" in patch) return patch.pendingMessages ?? [];
  }
  return undefined;
}

/** 这一路帧里有没有任何一帧把回显画成失败（用于「全程不许出现红行」）。 */
function failedEchoFrames(frames: Captured[], viewId: string): Captured[] {
  return frames.filter(({ target, frame }) => {
    if (target !== viewId || frame.type !== "patch") return false;
    const pending = (frame.patch as { pendingMessages?: PendingMessageView[] } | undefined)?.pendingMessages;
    return pending?.some((entry) => entry.status === "failed") === true;
  });
}

/** 从一帧 `state` 里取快照（首帧 / 建会话后那一份）。 */
function stateOf(frames: Captured[], viewId: string): Record<string, any> | undefined {
  const frame = lastFrame(frames, viewId, "state");
  return frame?.state as Record<string, any> | undefined;
}

/** 一条 durable `user/message`（`rpcId` 缺省 = 旧服务端不回它）。 */
function userMessageEvent(seq: number, text: string, rpcId?: string) {
  return {
    type: "event",
    event: {
      type: "user/message",
      seq,
      time: Date.now(),
      surfaceOp: "append",
      data: {
        content: [{ type: "text", text }],
        source: { kind: "user", ...(rpcId ? { rpcId } : {}) },
      },
    },
  };
}

/**
 * 服务端把这一轮收掉。
 *
 * 真链路上适配器在 `turn/end` 时发 `running:false` 的 patch，控制器的 `deliver` 据此把
 * 域上的 `running` 翻假（`send` 里乐观置位的那一下就是这么收场的）。测试里不摆这一步的话，
 * 会话会一直停在「运行中」，后面那些空闲发送会全被当成排队（那是另一档语义）。
 */
function endTurn(client: ReturnType<typeof fakeClient>, turn = 1): void {
  client.followers.session?.({
    type: "event",
    event: {
      type: "turn/end",
      seq: 100 + turn,
      time: Date.now(),
      data: { turn, reason: { kind: "completed" } },
    },
  });
}

/**
 * 一组「服务端收下了、却在落盘之前失败」的帧序（收件箱回执的判定来路，见
 * `dsh/submissionReceipts.ts`）：入队 → 本轮开始 → 领取（位次置 `null`）→ `turn/end(error)` 收网。
 *
 * `push` 必须显式传**提交那一刻那条会话**的跟随流回调：`client.followers.session` 是
 * 「最近一次 followSession 的落点」，测试里切过会话之后它指向的是新会话。
 */
function pushLostSubmission(push: (value: unknown) => void, rpcId: string, base: number, text = "x"): void {
  const event = (seq: number, type: string, data: Record<string, unknown>) =>
    push({ type: "event", event: { type, seq, time: Date.now(), data } });
  event(base + 1, "agent/inbox/spliced", {
    target: "next-turn",
    start: 0,
    inserted: [{ id: `m:${rpcId}`, source: { kind: "user", rpcId }, content: [{ type: "text", text }] }],
  });
  event(base + 2, "turn/start", { turn: 1 });
  event(base + 3, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1 });
  event(base + 4, "turn/end", {
    turn: 1,
    reason: { kind: "error", error: { message: "prepareRequest failed" } },
  });
}

/** 轮询等一个测试侧条件成立（提交链在若干 await 之后才走到 `prompt`）。 */
async function waitFor(check: () => boolean, tries = 50): Promise<void> {
  for (let index = 0; index < tries; index += 1) {
    if (check()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(check(), "等待条件超时");
}

/** 测试侧的域 / 控制器私有面（只读或复用既有入口，不改实现）。 */
interface ScopeInternals {
  sessionId: string;
  running: boolean;
  adapter?: {
    noteInboxProjection(value: unknown, seq: number | undefined): void;
    flushAdmittedSubmissions(): void;
    submissionReceipts?(): Map<string, unknown>;
  };
}
interface SubmissionRecordInternals {
  at: number;
  settled?: boolean;
  receiptClient?: unknown;
  receipt?: unknown;
}
interface ControllerInternals {
  viewSessions: Map<string, string>;
  scopes: Map<string, ScopeInternals>;
  submissions: Map<string, SubmissionRecordInternals>;
  client: unknown;
  openScopeFollow(scope: ScopeInternals): void;
  settleSubmissionRecord(rpcId: string): void;
}

function internals(c: unknown): ControllerInternals {
  return c as ControllerInternals;
}

function scopeOfView(c: unknown, viewId: string): ScopeInternals | undefined {
  const inner = internals(c);
  const sessionId = inner.viewSessions.get(viewId);
  return sessionId === undefined ? undefined : inner.scopes.get(sessionId);
}

/** 一帧控制流 inbox 投影（与真实 `session/control` 的 projection 帧同形）。 */
function pushInboxProjection(
  c: unknown,
  client: ReturnType<typeof fakeClient>,
  seq: number | undefined,
  value: Record<string, unknown[]> = { "next-turn": [], "next-step": [] },
): void {
  const scope = scopeOfView(c, "v1");
  if (!scope) return;
  client.followers.control?.({
    type: "projection",
    sessionId: scope.sessionId,
    key: "inbox",
    value,
    ...(seq === undefined ? {} : { seq }),
  });
}

/** 一条 durable 用户消息被 Host 承认（带 rpcId）。 */
function userMessageOf(rpcId: string, text: string, seq: number): unknown {
  return {
    type: "event",
    event: {
      type: "user/message",
      seq,
      time: Date.now(),
      surfaceOp: "append",
      data: {
        id: `m-${rpcId}`,
        role: "user",
        content: [{ type: "text", text }],
        source: { kind: "user", rpcId },
      },
    },
  };
}

/** 一条 durable 队列帧（插入或领取）。 */
function inboxSpliceOf(seq: number, data: Record<string, unknown>): unknown {
  return { type: "event", event: { type: "agent/inbox/spliced", seq, time: Date.now(), data } };
}

/** 收件箱里的一条用户消息（`inbox` 投影 / splice 共用的形状）。 */
function inboxMessage(rpcId: string, text: string): Record<string, unknown> {
  return {
    id: `q-${rpcId}`,
    source: { kind: "user", rpcId },
    content: [{ type: "text", text }],
  };
}

/** 一条 durable 轮次收尾。 */
function turnEndOf(seq: number, reason: Record<string, unknown> = { kind: "error" }): unknown {
  return { type: "event", event: { type: "turn/end", seq, time: Date.now(), data: { turn: 1, reason } } };
}

/**
 * 准备一次「运行中排队发送」的本地提交（无回显）并让它在收件箱里留下回执。
 *
 * 第一条消息用来把窗口绑上真会话；随后置 running，第二条按 queue 提交（`beginSend`
 * 不建回显），再推入队 splice 生成回执。返回的 `requestId` 就是这条排队提交。
 */
async function queueSendWithReceipt(
  text: string,
  withSplice = true,
): Promise<{
  c: ReturnType<typeof makeController>["c"];
  client: ReturnType<typeof fakeClient>;
  frames: Captured[];
  scope: ScopeInternals;
  requestId: string;
}> {
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageOf(String(client.prompts[0]?.requestId), "第一条", 1));
  const scope = scopeOfView(c, "v1");
  assert.ok(scope, "前置：窗口已绑上会话");
  scope.running = true;
  await c.handle({ type: "send", text, attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[1]?.requestId);
  assert.ok(requestId, "前置：排队提交已发出");
  assert.strictEqual(c.draftOf("v1"), "", "前置：提交那一刻正文已清空");
  if (withSplice) {
    client.followers.session?.(
      inboxSpliceOf(9, {
        target: "next-turn",
        start: 0,
        inserted: [inboxMessage(requestId, text)],
      }),
    );
  }
  return { c, client, frames, scope, requestId };
}

console.log("pendingEcho: 用户消息乐观回显（驱动真控制器，offline stub）");

// ---------- 一、空态第一条消息：回显早于建会话，且活过那一份整份快照 ----------
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle(
    {
      type: "send",
      text: "你好",
      // 带一个文件附件：顺带钉住「按下发送那一刻附件芯片就清了」——
      // 界面自己不清附件，晚清一步回显里那份与芯片那份会同时显示
      attachments: [{ id: "a1", kind: "file", name: "notes.txt" }],
      gesture: "enter",
    },
    "v1",
  );

  const echoAt = client.timeline.indexOf("frame:echo");
  const createAt = client.timeline.indexOf("call:session/create");
  console.log(`  时间线：回显 ${echoAt}、建会话 ${createAt}（共 ${client.timeline.length} 步）`);
  assert.ok(echoAt >= 0, "第一条消息必须产生一帧乐观回显（否则就是老行为：等整条链走完才画）");
  assert.ok(
    createAt >= 0 && echoAt < createAt,
    `回显必须早于 session/create（预渲染的意义就在这里）：回显 ${echoAt}、建会话 ${createAt}`,
  );

  const requestId = client.prompts[0]?.requestId;
  assert.ok(requestId, "prompt 必须被调用，且带一个 requestId");
  const echo = pendingOf(frames, "v1");
  assert.strictEqual(echo?.length, 1, "界面收到的回显应当正好一条");
  assert.strictEqual(
    echo?.[0]?.requestId,
    requestId,
    "回显的 requestId 必须就是交给 prompt 的那一个（durable 承认凭它配对）",
  );
  assert.deepStrictEqual(
    Object.keys(echo?.[0] ?? {}).sort(),
    ["attachments", "requestId", "status", "text", "ts"],
    "账本条目只有「这条已发出的消息」要用的字段（落点字段连同排队/插话那一档一起删了）",
  );
  assert.strictEqual(echo?.[0]?.status, "sending", "刚发出去时是 sending");

  const snapshot = stateOf(frames, "v1");
  assert.deepStrictEqual(
    (snapshot?.pendingMessages ?? []).map((entry: { requestId?: string }) => entry.requestId),
    [requestId],
    "createSession 那份整份快照里回显还在（窗口键 → 会话键的迁移生效）",
  );
  assert.strictEqual(snapshot?.draft, "", "快照里的草稿必须是空的（提交即清空）");
  assert.deepStrictEqual(snapshot?.attachments, [], "快照里的附件芯片也必须是空的");
  console.log(`  回显 requestId=${requestId}，迁移后仍在快照里 ✓`);
}

// ---------- 二、无闪烁交接：落位帧早于收回帧、身份一致、图片借本地那份字节 ----------
//
// 用户 2026-09-25 报的「消息立即显示，然后闪一下又回来」：收回帧（`pendingMessages: []`）
// 以前发在落位帧**之前**，中间有一帧两边都不在。现在次序反过来，且 durable 行带着
// 同一个 `rpcId`（界面据此去重 + 复用同一个 React key）。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "openSession", sessionId: "session-image" }, "v1");
  // 附件必须**先进账本**再发送：`send` 帧不再回传附件副本，宿主按窗口键取账本那一份
  // （见 `shared/ipc.ts` 的 `send`）。这里走真实的粘贴字节通道，账本里那份因此带着本地字节。
  await c.handle(
    {
      type: "attachBytes",
      source: "paste",
      files: [{ name: "shot.png", mimeType: "image/png", base64: "iVBORw0KGgo=" }],
      unreadable: [],
      tooLarge: [],
    },
    "v1",
  );
  await c.handle({ type: "send", text: "带图", gesture: "enter" }, "v1");
  const requestId = client.prompts[0].requestId;

  frames.length = 0;
  client.followers.session?.({
    type: "event",
    event: {
      type: "user/message",
      seq: 1,
      time: Date.now(),
      surfaceOp: "append",
      data: {
        content: [
          { type: "image", attachment: { attachmentId: "sha256:abc", mediaType: "image/png", name: "shot.png" } },
          { type: "text", text: "带图" },
        ],
        source: { kind: "user", rpcId: requestId },
      },
    },
  });

  const placedAt = frames.findIndex(
    ({ target, frame }) =>
      target === "v1" && (frame.type === "message/upsert" || frame.type === "messages/reset"),
  );
  const retiredAt = frames.findIndex(
    ({ target, frame }) =>
      target === "v1" &&
      frame.type === "patch" &&
      Array.isArray((frame.patch as { pendingMessages?: unknown[] }).pendingMessages) &&
      ((frame.patch as { pendingMessages: unknown[] }).pendingMessages.length === 0),
  );
  console.log(`  交接帧序：落位 ${placedAt}、收回 ${retiredAt}（共 ${frames.length} 帧）`);
  assert.ok(placedAt >= 0, "durable 行必须落位（先有行，再收回显）");
  assert.ok(retiredAt >= 0, "回显必须被收回");
  assert.ok(
    placedAt < retiredAt,
    `落位帧必须早于收回帧（反了就是"消失一帧又回来"）：落位 ${placedAt}、收回 ${retiredAt}`,
  );

  const durable = (lastFrame(frames, "v1", "message/upsert")?.message ??
    lastFrame(frames, "v1", "messages/reset")?.messages?.at(-1)) as
    | { role?: string; rpcId?: string; attachments?: { kind?: string; dataUrl?: string; attachmentId?: string }[] }
    | undefined;
  assert.strictEqual(durable?.role, "user");
  assert.strictEqual(
    durable?.rpcId,
    requestId,
    "durable 行带上同一个身份（界面按 rpcId 去重 + 两边共用同一个 React key）",
  );
  const first = durable?.attachments?.[0];
  assert.strictEqual(first?.kind, "image");
  assert.strictEqual(
    first?.dataUrl,
    "data:image/png;base64,iVBORw0KGgo=",
    "durable 行借用了同一次提交的本地字节：交接时图不会退回文件名芯片再变回来",
  );
  assert.strictEqual(first?.attachmentId, "sha256:abc", "句柄仍用 durable 那一个（异步补字节照旧会跑）");
}

// ---------- 二之二、**重放路径**同样不闪：开窗快照里就带着这条 durable 行 ----------
//
// 上面那条是**直播**：`user/message` 作为一条 live 事件到达，落位帧当场就发出去。
// 重放（重连 / 重开窗口 / 「加载更早的历史」）走的是另一条路：`refold()` 期间 `emit` 静默，
// 落位帧被压住，界面要等调用方事后那一份整份 `messages/reset` 才拿得到 durable 行。
// 而收回回显的帧是**控制器直接发**的、不受这个静默影响——所以「承认」必须攒到那一份
// reset 发出去之后再通知，否则界面先收到「回显没了」、后收到行，就是「先显示 → 消失 → 再回显」。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "重放里承认", attachments: [], gesture: "enter" }, "v1");
  const requestId = client.prompts[0].requestId;

  frames.length = 0;
  client.followers.session?.({
    type: "snapshot",
    cursor: 1,
    hasMore: false,
    records: [userMessageEvent(1, "重放里承认", requestId)],
  });

  const placedAt = frames.findIndex(
    ({ target, frame }) =>
      target === "v1" &&
      frame.type === "messages/reset" &&
      ((frame.messages as { rpcId?: string }[] | undefined) ?? []).some((row) => row.rpcId === requestId),
  );
  const retiredAt = frames.findIndex(
    ({ target, frame }) =>
      target === "v1" &&
      frame.type === "patch" &&
      Array.isArray((frame.patch as { pendingMessages?: unknown[] }).pendingMessages) &&
      (frame.patch as { pendingMessages: unknown[] }).pendingMessages.length === 0,
  );
  console.log(`  重放帧序：落位 ${placedAt}、收回 ${retiredAt}（共 ${frames.length} 帧）`);
  assert.ok(placedAt >= 0, "重放里也要把 durable 行落位（那一份整份 messages/reset）");
  assert.ok(retiredAt >= 0, "重放结束后回显照样要收回（账本不许留幽灵）");
  assert.ok(
    placedAt < retiredAt,
    `重放路径上落位帧也必须早于收回帧（反了就是"消失一帧又回来"）：落位 ${placedAt}、收回 ${retiredAt}`,
  );
}

// ---------- 三、没发出去（prompt 抛错）→ 那一行留在原地、标成失败 ----------
//
// 用户 2026-09-25 口径：失败**不撤回显示**——行留在那里、红框、给重发/撤回按钮，
// 行尾写原因；正文**不回**输入框（回填会变成"输入框一份 + 消息流一份"）。
{
  const { c, frames } = makeController({ failPrompt: true });
  c.bindView("v1");
  await c.handle({ type: "send", text: "这条发不出去", attachments: [], gesture: "enter" }, "v1");

  const echo = pendingOf(frames, "v1");
  assert.strictEqual(echo?.length, 1, "失败的那一条**留在**回显里（不许收回）");
  assert.strictEqual(echo?.[0]?.status, "failed", "状态标成 failed（界面据此画红框 + 两个按钮）");
  assert.match(
    String(echo?.[0]?.error ?? ""),
    /^@sendFailed:/,
    "失败原因带上服务端 / 传输层的原文（@sendFailed:<detail>）",
  );
  const drafts = frames
    .filter(({ target, frame }) => target === "v1" && frame.type === "patch")
    .map(({ frame }) => (frame.patch as { draft?: string }).draft)
    .filter((draft): draft is string => typeof draft === "string");
  console.log(`  失败后 draft 帧：${JSON.stringify(drafts)}，原因=${String(echo?.[0]?.error)}`);
  assert.deepStrictEqual(
    [...new Set(drafts)],
    [""],
    "失败不回填草稿（正文留在那一行里，回填会变成两份）",
  );
}

// ---------- 三之二、服务端**已受理**但这一轮没能落盘 → 那一行也必须收场 ----------
//
// 官方 `dsh-client` 的 Session 为这件事定过口径（`submissionSettlements` 的
// `receipt` + 「`request/context` / `turn/end` 上仍未承认、且已经离开收件箱」⇒ 这条提交
// 失败）。真实触发例子：所选模型没有对应的思考档位——`llm.prepareCall` 在
// `user/message` 落盘**之前**抛 `UNSUPPORTED_REASONING_EFFORT`，这一轮于是只有
// `turn/start` / `step/start` / `turn/end(error)`，那句人话永远不落盘；
// 而 `session/prompt` 早就回了 accepted，宿主因此不走 `failEcho`。
// 少了这条收场，回显会一直停在 `sending`：界面把它画成一条**正常**消息，随后被
// `pendingInsertIndex` 一路甩到会话最底部（用户报的现场）。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "档位不支持的那条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0].requestId);
  const push = (seq: number, type: string, data: Record<string, unknown>) =>
    client.followers.session?.({ type: "event", event: { type, seq, time: Date.now(), data } });

  push(9, "agent/inbox/spliced", {
    target: "next-turn",
    start: 0,
    inserted: [
      {
        id: "m1",
        source: { kind: "user", rpcId: requestId },
        content: [{ type: "text", text: "档位不支持的那条" }],
      },
    ],
  });
  push(10, "turn/start", { turn: 1 });
  push(11, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1 });
  push(12, "step/start", { turn: 1, step: 1 });
  push(13, "turn/end", {
    turn: 1,
    reason: { kind: "error", error: { message: 'model does not support reasoning effort "high"' } },
  });

  const echo = pendingOf(frames, "v1");
  console.log(`  未落盘那一条的状态：${String(echo?.[0]?.status)}，原因=${String(echo?.[0]?.error)}`);
  assert.strictEqual(echo?.length, 1, "那一行留在原地（不许收回：正文要能重发）");
  assert.strictEqual(
    echo?.[0]?.status,
    "failed",
    "这一轮没能落盘 ⇒ 必须标成 failed（否则它会永远以 sending 留在会话最底部）",
  );
  assert.match(String(echo?.[0]?.error ?? ""), /^@/, "失败原因走 @key（界面按语言解析）");
  // 有回显的那条照旧**不回填**输入框（正文就在那一行里；回填会变成两份）。没有回显的
  // 那一类走另一条契约（见「三之七」）——两边的分野按 `failEcho` 的返回值划。
  assert.strictEqual(c.draftOf("v1"), "", "有回显的 lost 不回填输入框（正文留在那一行里）");

  // 反面：消息**还在**收件箱里（例如运行中排队）时不许误判——它只是还没发出去
  const queued = makeController();
  queued.c.bindView("v1");
  await queued.c.handle({ type: "send", text: "排队那条", gesture: "enter" }, "v1");
  const queuedId = String(queued.client.prompts[0].requestId);
  queued.client.followers.session?.({
    type: "event",
    event: {
      type: "agent/inbox/spliced",
      seq: 9,
      time: Date.now(),
      data: {
        target: "next-turn",
        start: 0,
        inserted: [
          { id: "q1", source: { kind: "user", rpcId: queuedId }, content: [{ type: "text", text: "排队那条" }] },
        ],
      },
    },
  });
  queued.client.followers.session?.({
    type: "event",
    event: { type: "turn/end", seq: 10, time: Date.now(), data: { turn: 1, reason: { kind: "completed" } } },
  });
  assert.strictEqual(
    queued.c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "还在收件箱里等着的那条不许标失败（它只是还没轮到）",
  );
}

// ---------- 三之三、收件箱里那条被显式取消 → 撤回收显（不画失败行） ----------
//
// `outcome: "canceled"` 是服务端「这些待发消息被有意丢掉了」的durable 标记（官方
// `Session.clear()` 与队列取消都走它）。用户自己取消掉的东西不该变成一条红框失败行；
// 但它必须**离开**回显账本——否则同样会永远挂在会话底部。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "会被取消的那条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0].requestId);
  const push = (seq: number, type: string, data: Record<string, unknown>) =>
    client.followers.session?.({ type: "event", event: { type, seq, time: Date.now(), data } });

  push(9, "agent/inbox/spliced", {
    target: "next-turn",
    start: 0,
    inserted: [
      {
        id: "m2",
        source: { kind: "user", rpcId: requestId },
        content: [{ type: "text", text: "会被取消的那条" }],
      },
    ],
  });
  push(10, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, outcome: "canceled" });

  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "被取消的待发消息必须离开回显账本");
  assert.deepStrictEqual(pendingOf(frames, "v1"), [], "界面收到的最后一帧也必须是空表");
}

// ---------- 三之四、正常落盘优先于边界帧：承认过的那条不许被误判 ----------
//
// 收件箱回执（`dsh/submissionReceipts.ts`）只在「领走了却始终没落盘」时下结论。正常提交
// 的 `user/message` 排在 `request/context` / `turn/end` **之前**，回执在那时就清了——
// 这条用例钉住「先落盘、后边界」的次序，防止把已经正常发出的消息标成失败。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "正常那条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0].requestId);
  const push = (seq: number, type: string, data: Record<string, unknown>) =>
    client.followers.session?.({ type: "event", event: { type, seq, time: Date.now(), data } });

  push(9, "agent/inbox/spliced", {
    target: "next-turn",
    start: 0,
    inserted: [
      { id: "m1", source: { kind: "user", rpcId: requestId }, content: [{ type: "text", text: "正常那条" }] },
    ],
  });
  push(10, "turn/start", { turn: 1 });
  push(11, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1 });
  // 投影水位追上领取帧（官方 retireAdmittedSubmission 的放行条件）
  pushInboxProjection(c, client, 11);
  push(12, "user/message", {
    content: [{ type: "text", text: "正常那条" }],
    source: { kind: "user", rpcId: requestId },
  });
  push(13, "request/context", { provider: "deepseek", model: "deepseek-v4.1-flash" });
  push(14, "turn/end", { turn: 1, reason: { kind: "completed" } });

  assert.deepStrictEqual(
    c.pendingEchoesOfView("v1"),
    [],
    "落盘之后回显已经收回（不许再被后面的边界帧翻成失败行）",
  );
  const failedFrames = frames.filter(
    ({ target, frame }) =>
      target === "v1" &&
      frame.type === "patch" &&
      ((frame.patch as { pendingMessages?: { status?: string }[] }).pendingMessages ?? []).some(
        (entry) => entry.status === "failed",
      ),
  );
  assert.deepStrictEqual(failedFrames, [], "全程没有任何一帧把这条画成失败");
}

// ---------- 三之五、按下发送后立刻停止：那一轮在落盘前被中断 → 同样收场 ----------
//
// 服务端 `session/cancel` 的口径是「保住收件箱里**还没领取**的，中断当前这一轮」：
// 已经被领取的那条不会被放回队列，也不会落盘（它只是被丢了）。所以这里不是「排队中」，
// 而是**真的没发出去**——那一行必须收场，正文要能重发。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "发完就停", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0].requestId);
  const push = (seq: number, type: string, data: Record<string, unknown>) =>
    client.followers.session?.({ type: "event", event: { type, seq, time: Date.now(), data } });

  push(9, "agent/inbox/spliced", {
    target: "next-turn",
    start: 0,
    inserted: [
      { id: "m1", source: { kind: "user", rpcId: requestId }, content: [{ type: "text", text: "发完就停" }] },
    ],
  });
  push(10, "turn/start", { turn: 1 });
  push(11, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1 });
  push(12, "turn/end", { turn: 1, reason: { kind: "aborted", reason: { kind: "user" } } });

  assert.strictEqual(
    pendingOf(frames, "v1")?.[0]?.status,
    "failed",
    "被中断在落盘之前的提交同样没发出去（不许以 sending 永远挂着）",
  );
}

// ---------- 三之六、落位锚点：提交那一刻最后一条 durable 行 ----------
//
// 失败行靠它留在原地（见 `pendingPlacement`）：那条真实行永远不会来，「将来的落位」
// 对它不成立。这里钉两件事：提交时按当时的末行打锚、失败之后锚点还在。
{
  const { c, frames, client } = makeController();
  client.rows.push({
    sessionId: "session-used",
    cwd: CWD,
    blank: false,
    updatedAt: Date.now(),
    running: false,
  });
  c.bindView("v1");
  await c.handle({ type: "openSession", sessionId: "session-used" }, "v1");
  const push = (seq: number, type: string, data: Record<string, unknown>) =>
    client.followers.session?.({ type: "event", event: { type, seq, time: Date.now(), data } });
  // 会话里已有的那一轮：turn/start 造出助手行，提问落位在它上方
  push(1, "turn/start", { turn: 1 });
  push(2, "user/message", {
    content: [{ type: "text", text: "上一句" }],
    source: { kind: "user" },
  });
  push(3, "turn/end", { turn: 1, reason: { kind: "completed" } });
  const lastRow = String(
    (c as unknown as { scopeOfView(id: string): { adapter?: { snapshotMessages(): { id: string }[] } } })
      .scopeOfView("v1")
      ?.adapter?.snapshotMessages()
      .at(-1)?.id,
  );
  assert.ok(lastRow, "前置：会话里已经有 durable 行");

  frames.length = 0;
  await c.handle({ type: "send", text: "下一条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0].requestId);
  assert.strictEqual(
    pendingOf(frames, "v1")?.[0]?.anchor,
    lastRow,
    "回显带上的锚点就是提交那一刻的最后一条 durable 行",
  );

  // 这一轮又没落盘：失败之后锚点必须还在（它就是「留在原地」的唯一依据）
  push(9, "agent/inbox/spliced", {
    target: "next-turn",
    start: 0,
    inserted: [
      { id: "m1", source: { kind: "user", rpcId: requestId }, content: [{ type: "text", text: "下一条" }] },
    ],
  });
  push(10, "turn/start", { turn: 2 });
  push(11, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1 });
  push(12, "turn/end", { turn: 2, reason: { kind: "error", error: { message: "boom" } } });
  const failed = pendingOf(frames, "v1")?.[0];
  assert.strictEqual(failed?.status, "failed", "前置：这一条确实失败了");
  assert.strictEqual(failed?.anchor, lastRow, "失败行仍然带着锚点（界面据此插回原位）");
}

// ---------- 三之七、**没有回显**的那一类 lost：正文与附件回到原会话的输入框 ----------
//
// 运行中发送（排队口径）与子代理会话本来就**不建回显**（`beginSend` 的 `goesOutNow` /
// `subagentAddress` 两道门），提交那一刻正文与附件芯片已经被清掉。服务端受理了、那一轮
// 却没在落盘之前把它写成 durable `user/message` 时（收件箱回执判定的 `lost`），`failEcho`
// 找不到能承载失败的那一行、返回 `false`——旧收场**忽略了这个 false**，等于静默吞掉用户
// 那句话。这里钉住 `failEcho` 契约要的收场：正文回**原会话**输入框（追加，不覆盖用户
// 新写的）、附件芯片一并回来、原生提示照发；「运行中发送不进账本」这条设计不变。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const sessionId = String(c.viewSessions.get("v1"));
  const scope = c.scopes.get(sessionId);
  assert.ok(scope, "前置：会话域在");
  const push = client.followers.session;
  assert.ok(push, "前置：这一轮的跟随流回调在");
  scope.running = true; // agent 在跑 ⇒ 下一条按 queue 提交，**不进账本**
  c.putAttachment("v1", {
    id: "lost-a1",
    kind: "file",
    name: "notes.txt",
    upload: { status: "ready", receiptId: "r-lost" },
  });

  frames.length = 0;
  await c.handle({ type: "send", text: "排队那条没落盘", gesture: "enter" }, "v1");
  const requestId = String(client.prompts[1]?.requestId);
  assert.strictEqual(client.prompts[1]?.mode, "queue", "前置：运行中发送按 queue 提交");
  assert.strictEqual(pendingOf(frames, "v1"), undefined, "前置：这一档不建账本（没有能承载失败的那一行）");
  assert.strictEqual(c.draftOf("v1"), "", "前置：提交那一刻正文已从输入框清掉");
  assert.deepStrictEqual(c.attachmentIds("v1"), [], "前置：提交那一刻附件芯片也移走了");
  const nativeBefore = nativeErrors.length;
  frames.length = 0;

  pushLostSubmission(push, requestId, 20, "排队那条没落盘");

  assert.strictEqual(
    c.draftOf("v1"),
    "排队那条没落盘",
    "没落盘的正文必须还回输入框（`failEcho` 返回 false 时那条契约：别把失败咽下去）",
  );
  assert.deepStrictEqual(c.attachmentIds("v1"), ["lost-a1"], "这次提交的附件芯片一并回来（不静默丢件）");
  assert.ok(
    frames.some(
      ({ target, frame }) =>
        target === "v1" &&
        frame.type === "patch" &&
        (frame.patch as { draft?: string }).draft === "排队那条没落盘",
    ),
    "回填要推帧（用户当场看得见正文回来了）",
  );
  assert.strictEqual(nativeErrors.length, nativeBefore + 1, "没有回显时按老口径弹原生提示，不许静默");
  const notice = String(nativeErrors.at(-1));
  assert.match(notice, /^Failed to send: /, "原生提示 = 既有本地化前缀 + 原因");
  assert.ok(!notice.includes("@"), `原生提示里不许留裸 @key：${notice}`);
  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "账本里一条都没有：无回显那条设计不变");
}

// ---------- 三之八、回填只写**原会话**、只追加；别的会话与用户新草稿都不许动 ----------
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const sessionId = String(c.viewSessions.get("v1"));
  const scope = c.scopes.get(sessionId);
  assert.ok(scope, "前置：会话域在");
  const push = client.followers.session;
  assert.ok(push, "前置：这一轮的跟随流回调在");
  scope.running = true;
  await c.handle({ type: "send", text: "没落盘那条", gesture: "enter" }, "v1");
  const requestId = String(client.prompts[1]?.requestId);
  // 用户接着在**原会话**输入框里打了下一句：回填必须追加，不能覆盖
  await c.handle({ type: "setDraft", text: "我正在打的新草稿" }, "v1");
  // 第二个窗口在看别的会话：这条回填不许漏到它那里
  client.rows.push({
    sessionId: "session-elsewhere",
    cwd: CWD,
    blank: false,
    updatedAt: Date.now(),
    running: false,
  });
  c.bindView("v2");
  await c.handle({ type: "openSession", sessionId: "session-elsewhere" }, "v2");
  // 第三个窗口在看**同一条**原会话：镜像照旧（草稿与芯片按会话键存）
  c.bindView("v3");
  await c.handle({ type: "openSession", sessionId }, "v3");

  frames.length = 0;
  pushLostSubmission(push, requestId, 30, "没落盘那条");

  assert.strictEqual(
    c.draftOf("v1"),
    "我正在打的新草稿\n没落盘那条",
    "追加在用户新草稿之后（不许覆盖用户正在写的内容）",
  );
  const draftsTo = (viewId: string): string[] =>
    frames
      .filter(({ target, frame }) => target === viewId && frame.type === "patch")
      .map(({ frame }) => (frame.patch as { draft?: string }).draft)
      .filter((draft): draft is string => typeof draft === "string");
  assert.ok(draftsTo("v1").includes("我正在打的新草稿\n没落盘那条"), "原会话那个窗口收到回填");
  assert.deepStrictEqual(draftsTo("v2"), [], "看别的会话的窗口收不到（归属是原会话，不是「当前窗口」）");
  assert.ok(draftsTo("v3").includes("我正在打的新草稿\n没落盘那条"), "同会话的另一个窗口照旧看到镜像");
}

// ---------- 三之九、重复 / 迟到的回执不许追加两份，也不许删掉已回填的芯片 ----------
//
// 重连重放会把入队 / 领取 / 收网三帧再走一遍（回执表被重建），同一 rpcId 因此可能第二次
// 走到 `onSubmissionLost`；而控制流（accepted）与跟随流（durable 事件）分居两条 socket，
// 收网**先于** `session/prompt` resolve 到达也完全可能。三种次序下回填都只能发生一次。
{
  // A) 同一条 lost 回执来两遍（重连重放）
  const { c, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const scope = c.scopes.get(String(c.viewSessions.get("v1")));
  assert.ok(scope, "前置：会话域在");
  const push = client.followers.session;
  assert.ok(push, "前置：这一轮的跟随流回调在");
  scope.running = true;
  await c.handle({ type: "send", text: "重复回执那条", gesture: "enter" }, "v1");
  const requestId = String(client.prompts[1]?.requestId);
  pushLostSubmission(push, requestId, 20, "重复回执那条");
  assert.strictEqual(c.draftOf("v1"), "重复回执那条", "前置：第一次回填");
  const afterFirst = nativeErrors.length;
  pushLostSubmission(push, requestId, 40, "重复回执那条");
  assert.strictEqual(c.draftOf("v1"), "重复回执那条", "重复 / 迟到的 lost 不许追加第二份");
  assert.strictEqual(nativeErrors.length, afterFirst, "重复回执也不再弹第二条原生提示");
}
{
  // B) 本地 `prompt` 先抛错（既有口径已经把正文还回输入框）之后才判 lost
  const { c, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const scope = c.scopes.get(String(c.viewSessions.get("v1")));
  assert.ok(scope, "前置：会话域在");
  const push = client.followers.session;
  assert.ok(push, "前置：这一轮的跟随流回调在");
  scope.running = true;
  client.setFailPrompt(true);
  await c.handle({ type: "send", text: "本地就失败的那条", gesture: "enter" }, "v1");
  assert.strictEqual(c.draftOf("v1"), "本地就失败的那条", "前置：prompt 抛错已把正文还回输入框（既有口径）");
  const afterCatch = nativeErrors.length;
  pushLostSubmission(push, String(client.prompts[1]?.requestId), 20, "本地就失败的那条");
  assert.strictEqual(c.draftOf("v1"), "本地就失败的那条", "同一条提交随后被判 lost 时不许再追加一份");
  assert.strictEqual(nativeErrors.length, afterCatch, "也不重复弹原生提示");
}
{
  // C) 回执先到、`session/prompt` 后 resolve：那时租约还在，照旧只回填一次，
  //    而且随后受理那一步的收尾不许把已经回填的芯片删掉
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const scope = c.scopes.get(String(c.viewSessions.get("v1")));
  assert.ok(scope, "前置：会话域在");
  const push = client.followers.session;
  assert.ok(push, "前置：这一轮的跟随流回调在");
  scope.running = true;
  c.putAttachment("v1", {
    id: "late-a1",
    kind: "file",
    name: "late.txt",
    upload: { status: "ready", receiptId: "r-late" },
  });

  client.holdPrompt();
  const sending = c.handle({ type: "send", text: "回执先到那条", gesture: "enter" }, "v1");
  await waitFor(() => client.prompts.length === 2);
  const requestId = String(client.prompts[1]?.requestId);
  pushLostSubmission(push, requestId, 20, "回执先到那条");
  assert.strictEqual(c.draftOf("v1"), "回执先到那条", "回执先到：正文照旧回输入框");
  assert.deepStrictEqual(c.attachmentIds("v1"), ["late-a1"], "租约还在时整份归还（不取消在飞上传）");

  frames.length = 0;
  client.releasePrompt();
  await sending;
  assert.deepStrictEqual(c.attachmentIds("v1"), ["late-a1"], "随后受理那一步的收尾不许把已回填的芯片删掉");
  assert.strictEqual(c.draftOf("v1"), "回执先到那条", "也不许再追加一份");
}
{
  // D) 用户把失败行**撤回**（明确丢掉）之后，同一 rpcId 的 lost 回执不许把正文变回来
  const { c, frames, client } = makeController({ failPrompt: true });
  c.bindView("v1");
  await c.handle({ type: "send", text: "撤回了的那条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0]?.requestId);
  assert.strictEqual(pendingOf(frames, "v1")?.[0]?.status, "failed", "前置：这条失败了");
  await c.handle({ type: "retractPending", requestId }, "v1");
  assert.deepStrictEqual(pendingOf(frames, "v1"), [], "前置：撤回 = 删掉那一行");
  const push = client.followers.session;
  assert.ok(push, "前置：这一轮的跟随流回调在");
  const before = nativeErrors.length;
  pushLostSubmission(push, requestId, 20, "撤回了的那条");
  assert.strictEqual(c.draftOf("v1"), "", "撤回之后不许再把正文还回输入框（用户明确丢掉了它）");
  assert.strictEqual(nativeErrors.length, before, "也不弹原生提示");
}
{
  // E) 用户点了**重发**（同一段内容换了新 requestId 带走）之后，旧 rpcId 的 lost 回执
  //    不许再把这段正文还回输入框——那会让同一句话在输入框里凭空多一份
  const { c, frames, client } = makeController({ failPrompt: true });
  c.bindView("v1");
  await c.handle({ type: "send", text: "要重发的那条", attachments: [], gesture: "enter" }, "v1");
  const oldId = String(client.prompts[0]?.requestId);
  client.setFailPrompt(false);
  await c.handle({ type: "resendPending", requestId: oldId }, "v1");
  const newId = String(client.prompts[1]?.requestId);
  assert.notStrictEqual(newId, oldId, "前置：重发用了新的 requestId");
  assert.strictEqual(pendingOf(frames, "v1")?.[0]?.requestId, newId, "前置：新那一行在等承认");
  const push = client.followers.session;
  assert.ok(push, "前置：这一轮的跟随流回调在");
  const before = nativeErrors.length;
  pushLostSubmission(push, oldId, 20, "要重发的那条");
  assert.strictEqual(c.draftOf("v1"), "", "重发之后旧 rpcId 的 lost 不许把正文再放回输入框");
  assert.strictEqual(nativeErrors.length, before, "也不弹原生提示");
  assert.strictEqual(
    pendingOf(frames, "v1")?.[0]?.requestId,
    newId,
    "新那一次提交不受影响（旧 id 的回执只动旧记录）",
  );
}
{
  // F) 旧服务端：durable 承认**不带 rpcId**、按正文兜底收回（回执因此还留着）之后，
  //    同一 rpcId 再被判 lost 时不许把已经落盘的正文塞回输入框
  const { c, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "只有正文", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0]?.requestId);
  const push = client.followers.session;
  assert.ok(push, "前置：跟随流回调在");
  const event = (seq: number, type: string, data: Record<string, unknown>) =>
    push({ type: "event", event: { type, seq, time: Date.now(), data } });
  event(20, "agent/inbox/spliced", {
    target: "next-turn",
    start: 0,
    inserted: [
      { id: "m1", source: { kind: "user", rpcId: requestId }, content: [{ type: "text", text: "只有正文" }] },
    ],
  });
  event(21, "turn/start", { turn: 1 });
  event(22, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1 });
  // 落盘的这条**不带 rpcId**（旧服务端 / 插件差异）：适配器清不掉回执，只能按正文收回回显
  event(23, "user/message", { content: [{ type: "text", text: "只有正文" }], source: { kind: "user" } });
  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "前置：按正文兜底收回回显");
  const before = nativeErrors.length;
  event(24, "turn/end", { turn: 1, reason: { kind: "completed" } });
  assert.strictEqual(c.draftOf("v1"), "", "这条已经落盘：正文不许被塞回输入框");
  assert.strictEqual(nativeErrors.length, before, "它已经成了历史：也不该有失败提示");
}
{
  // G) 有回显的那条被**有意取消**（`outcome: canceled`）之后，重放再判一次 lost 不许回填
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "会被取消的那条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0]?.requestId);
  const push = client.followers.session;
  assert.ok(push, "前置：跟随流回调在");
  const event = (seq: number, type: string, data: Record<string, unknown>) =>
    push({ type: "event", event: { type, seq, time: Date.now(), data } });
  event(20, "agent/inbox/spliced", {
    target: "next-turn",
    start: 0,
    inserted: [
      {
        id: "m2",
        source: { kind: "user", rpcId: requestId },
        content: [{ type: "text", text: "会被取消的那条" }],
      },
    ],
  });
  event(21, "agent/inbox/spliced", { target: "next-turn", start: 0, removedCount: 1, outcome: "canceled" });
  assert.deepStrictEqual(pendingOf(frames, "v1"), [], "前置：有意取消 → 撤回收显");
  const before = nativeErrors.length;
  pushLostSubmission(push, requestId, 30, "会被取消的那条");
  assert.strictEqual(c.draftOf("v1"), "", "有意取消过的那条正文不许被后来的 lost 塞回输入框");
  assert.strictEqual(nativeErrors.length, before, "也不弹原生提示");
}
{
  // H) 回执**先**到（判 lost 并已回填），本地 `prompt` 随后才 reject：不许再追加一份
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const scope = c.scopes.get(String(c.viewSessions.get("v1")));
  assert.ok(scope, "前置：会话域在");
  const push = client.followers.session;
  assert.ok(push, "前置：跟随流回调在");
  scope.running = true;
  client.holdPrompt();
  client.setFailPrompt(true); // 放行后这次 `prompt` 会 reject
  const sending = c.handle({ type: "send", text: "先判没落盘那条", gesture: "enter" }, "v1");
  await waitFor(() => client.prompts.length === 2);
  const requestId = String(client.prompts[1]?.requestId);
  pushLostSubmission(push, requestId, 20, "先判没落盘那条");
  assert.strictEqual(c.draftOf("v1"), "先判没落盘那条", "前置：回执先到 → 已经回填一次");
  const afterLost = nativeErrors.length;
  frames.length = 0;
  client.releasePrompt();
  await sending;
  assert.strictEqual(c.draftOf("v1"), "先判没落盘那条", "随后 prompt reject 不许再追加第二份");
  assert.strictEqual(nativeErrors.length, afterLost, "也不重复弹原生提示");
}
{
  // I) 未知 rpcId 的占位记录也必须走同一条有界裁剪（TTL / 50 条上限）
  const { c } = makeController();
  const inner = c as unknown as {
    settleLostSubmission(rpcId: string, reason: "lost" | "canceled"): void;
    submissions: Map<string, unknown>;
  };
  for (let index = 0; index < 60; index += 1) inner.settleLostSubmission(`unknown-${index}`, "lost");
  assert.ok(
    inner.submissions.size <= 50,
    `未知 rpcId 的占位记录同样受 50 条上限约束（实际 ${inner.submissions.size} 条）`,
  );
}
console.log("pendingEcho: 无回显的 lost 把正文与附件还原到原会话输入框（重复/迟到/先到回执只还原一次）✓");

// ---------- 三之十、inbox 投影 / 重连 / 身份边界（官方 replaceWindow + observeSubmissionInbox） ----------
{
  // A) 开窗截点覆盖到的 receipt = Host 已持有：即使窗口里没有 durable 行、且它已被领取，
  //    也只收显，不判失败，不回填草稿。
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "cut 历史外那条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0]?.requestId);
  const push = client.followers.session;
  assert.ok(push, "前置：跟随流回调在");
  push(
    inboxSpliceOf(9, {
      target: "next-turn",
      start: 0,
      inserted: [inboxMessage(requestId, "cut 历史外那条")],
    }),
  );
  push(inboxSpliceOf(10, { target: "next-turn", start: 0, removedCount: 1 }));
  const scope = scopeOfView(c, "v1");
  assert.ok(scope, "前置：会话域在");
  internals(c).openScopeFollow(scope);
  assert.strictEqual(
    scope.adapter?.submissionReceipts?.().has(requestId),
    true,
    "前置：重连后的适配器接上了截点前回执",
  );
  const afterReconnect = client.followers.session;
  assert.ok(afterReconnect, "前置：重连后的跟随流回调在");
  frames.length = 0;
  const nativeBefore = nativeErrors.length;
  afterReconnect({
    type: "snapshot",
    header: { version: 4, id: scope.sessionId, createdAt: 0 },
    cursor: 10,
    hasMore: false,
    records: [],
    projections: {
      asOfSeq: 10,
      // 仍排在队列里也要按 Host 已持有收显（官方 pending=true 的分支）
      values: { inbox: { "next-turn": [inboxMessage(requestId, "cut 历史外那条")], "next-step": [] } },
    },
  });
  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "截点之前的 receipt 按 Host 已持有收显");
  assert.strictEqual(
    scope.adapter?.submissionReceipts?.().has(requestId),
    false,
    "已按截点收显的 rpcId 不被快照 inbox 重新补成回执",
  );
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "不许把 Host 已持有的那条改判成失败");
  assert.strictEqual(c.draftOf("v1"), "", "收显不回填草稿");
  assert.strictEqual(nativeErrors.length, nativeBefore, "也不弹原生失败提示");

  // 后来的领取 / 轮次边界也不许把已收显的这条翻出来
  afterReconnect(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  afterReconnect(turnEndOf(12));
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "后续边界仍不许翻案");
  assert.strictEqual(nativeErrors.length, nativeBefore, "也不补弹提示");
  console.log("  cut 接受历史外 receipt、不判失败 ✓");
}

{
  // B) 漏收入队 splice：实时 inbox 投影补位，claim + turn/end 仍能把无回显的队列正文还回输入框。
  const { c, client, requestId } = await queueSendWithReceipt("实时补位那条");
  const nativeBefore = nativeErrors.length;
  pushInboxProjection(c, client, 10, {
    "next-turn": [inboxMessage(requestId, "实时补位那条")],
    "next-step": [],
  });
  client.followers.session?.(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  client.followers.session?.(turnEndOf(12));
  assert.strictEqual(c.draftOf("v1"), "实时补位那条", "投影补出的回执照样能判 lost 并把正文还回输入框");
  assert.strictEqual(nativeErrors.length, nativeBefore + 1, "没有回显时按老口径弹一次原生提示");
  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "排队发送本来就没有回显");
  console.log("  实时 inbox 投影补位 → 无回显 lost 回填 ✓");
}

{
  // C) 漏收入队 splice：重连快照的 inbox 同样补位。
  const { c, client, scope, requestId } = await queueSendWithReceipt("快照补位那条", false);
  internals(c).openScopeFollow(scope);
  const push = client.followers.session;
  assert.ok(push, "前置：重连后的跟随流回调在");
  const nativeBefore = nativeErrors.length;
  push({
    type: "snapshot",
    header: { version: 4, id: scope.sessionId, createdAt: 0 },
    cursor: 10,
    hasMore: false,
    records: [],
    projections: {
      asOfSeq: 10,
      values: { inbox: { "next-turn": [inboxMessage(requestId, "快照补位那条")], "next-step": [] } },
    },
  });
  push(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  push(turnEndOf(12));
  assert.strictEqual(c.draftOf("v1"), "快照补位那条", "快照 inbox 补出的回执也能判 lost 并回填");
  assert.strictEqual(nativeErrors.length, nativeBefore + 1, "没有回显时提示一次");
  console.log("  快照 inbox 补位 → 无回显 lost 回填 ✓");
}

{
  // D) inbox 投影里出现某条，不收 chat 回显；它仍在等 durable 承认（或失败）。
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "inbox 不收 chat", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0]?.requestId);
  pushInboxProjection(c, client, 10, {
    "next-turn": [inboxMessage(requestId, "inbox 不收 chat")],
    "next-step": [],
  });
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "inbox 里出现不是 chat 回显的收显凭据（官方只收 queued echo）",
  );
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "更不许当场画失败");
  client.followers.session?.(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  client.followers.session?.(turnEndOf(12));
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "failed",
    "真 lost 时才按失败口径收场",
  );
  console.log("  inbox 存在不收 chat、真 lost 才收 ✓");
}

{
  // E) durable 承认先到、投影水位还没追上领取：先不收显；投影到达时先 queue patch 再收显。
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "等水位那条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0]?.requestId);
  const push = client.followers.session;
  assert.ok(push, "前置：跟随流回调在");
  push(inboxSpliceOf(9, { target: "next-turn", start: 0, inserted: [inboxMessage(requestId, "等水位那条")] }));
  push(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  pushInboxProjection(c, client, 10);
  push(userMessageOf(requestId, "等水位那条", 12));
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "承认先到但投影水位 10 < 领取水位 11：继续等（官方 retireAdmittedSubmission）",
  );

  frames.length = 0;
  pushInboxProjection(c, client, 11);
  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "投影追上领取后收显");
  const queueAt = frames.findIndex(
    ({ target, frame }) =>
      target === "v1" && frame.type === "patch" && "queueItems" in ((frame.patch as object | undefined) ?? {}),
  );
  const retireAt = frames.findIndex(
    ({ target, frame }) =>
      target === "v1" &&
      frame.type === "patch" &&
      Array.isArray((frame.patch as { pendingMessages?: unknown[] } | undefined)?.pendingMessages) &&
      ((frame.patch as { pendingMessages: unknown[] }).pendingMessages.length === 0),
  );
  assert.ok(queueAt >= 0, "投影到达时先发队列 patch");
  assert.ok(retireAt >= 0, "随后才发收显 patch");
  assert.ok(queueAt < retireAt, `先 queue patch 再收显（queue=${queueAt} retire=${retireAt}）`);
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "等水位不是失败");
  console.log("  durable 承认等水位、先 queue patch 再收 ✓");
}

{
  // F) 投影没有水位：不补位、不造回执；后续 claim/turn/end 因此不产生假的失败。
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "无水位那条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0]?.requestId);
  pushInboxProjection(c, client, undefined, {
    "next-turn": [inboxMessage(requestId, "无水位那条")],
    "next-step": [],
  });
  assert.strictEqual(c.pendingEchoesOfView("v1")[0]?.status, "sending", "无水位不补回执，也不收 chat");
  client.followers.session?.(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  client.followers.session?.(turnEndOf(12));
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "没有回执就没有失败判据（宁可漏判，不误判）",
  );
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "不许凭未知水位造一条失败");
  assert.strictEqual(c.draftOf("v1"), "", "也不回填");
  console.log("  未知水位不补位、不误判 ✓");
}

{
  // G) 外来 rpcId：不建本地回执、不回填、不弹本机原生错误；本机 chat 回显也不被牵连。
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageOf(String(client.prompts[0]?.requestId), "第一条", 1));
  const scope = scopeOfView(c, "v1");
  assert.ok(scope, "前置：会话域在");
  scope.running = false;
  await c.handle({ type: "send", text: "本机那条", attachments: [], gesture: "enter" }, "v1");
  const nativeBefore = nativeErrors.length;
  pushInboxProjection(c, client, 10, {
    "next-turn": [inboxMessage("foreign-rpc", "别人的那条")],
    "next-step": [],
  });
  client.followers.session?.(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  client.followers.session?.(turnEndOf(12));
  assert.strictEqual(c.draftOf("v1"), "", "别人的 rpcId 不许把正文回填到本机");
  assert.strictEqual(nativeErrors.length, nativeBefore, "也不许弹本机原生错误");
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "本机 chat 回显本来就没有回执，foreign 事件不能改写它",
  );
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "没有任何失败帧");
  console.log("  foreign rpcId 不回填/不报错 ✓");
}

{
  // H) 同 client 重连：admitted 回执随账本搬运，继续等水位，追上后才收。
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "重连等水位", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0]?.requestId);
  const push = client.followers.session;
  assert.ok(push, "前置：跟随流回调在");
  push(inboxSpliceOf(9, { target: "next-turn", start: 0, inserted: [inboxMessage(requestId, "重连等水位")] }));
  push(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  pushInboxProjection(c, client, 10);
  push(userMessageOf(requestId, "重连等水位", 12));
  assert.strictEqual(c.pendingEchoesOfView("v1")[0]?.status, "sending", "前置：承认已到、等待水位");

  const scope = scopeOfView(c, "v1");
  assert.ok(scope, "前置：会话域在");
  internals(c).openScopeFollow(scope);
  assert.strictEqual(
    scope.adapter?.submissionReceipts?.().has(requestId),
    true,
    "新适配器确实接上了 admitted 回执",
  );
  const afterReconnect = client.followers.session;
  assert.ok(afterReconnect, "前置：重连后的跟随流回调在");
  afterReconnect({
    type: "snapshot",
    header: { version: 4, id: scope.sessionId, createdAt: 0 },
    cursor: 10,
    hasMore: false,
    records: [],
    projections: { asOfSeq: 10, values: { inbox: { "next-turn": [], "next-step": [] } } },
  });
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "新适配器接上 admitted 回执后仍等水位",
  );
  frames.length = 0;
  pushInboxProjection(c, client, 11);
  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "水位追上后收显");
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "重连等水位不产生失败");
  console.log("  同 client 重连搬运 admitted 回执 ✓");
}

{
  // I) destroy + 重开：未承认的回执随本地提交记录保留，重开域后继续收场。
  const { c, frames, client, scope, requestId } = await queueSendWithReceipt("切走再回来那条");
  client.followers.session?.(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  const sessionId = scope.sessionId;
  const row = client.rows.find((entry) => entry.sessionId === sessionId);
  if (row) row.blank = false;
  const nativeBefore = nativeErrors.length;

  client.rows.push({
    sessionId: "session-elsewhere",
    cwd: CWD,
    blank: false,
    updatedAt: Date.now() + 10,
    running: false,
  });
  await c.handle({ type: "openSession", sessionId: "session-elsewhere" }, "v1");
  assert.strictEqual(internals(c).scopes.has(sessionId), false, "前置：切走即回收域");
  await c.handle({ type: "openSession", sessionId }, "v1");
  const reopened = scopeOfView(c, "v1");
  assert.ok(reopened, "前置：重开域");
  assert.strictEqual(
    reopened.adapter?.submissionReceipts?.().has(requestId),
    true,
    "重开域后未承认回执确实从本地提交记录搬回来了",
  );
  const push = client.followers.session;
  assert.ok(push, "前置：重开后的跟随流回调在");
  frames.length = 0;
  push(turnEndOf(12));
  assert.strictEqual(c.draftOf("v1"), "切走再回来那条", "重开域后仍能按保留的回执把无回显正文还回输入框");
  assert.strictEqual(nativeErrors.length, nativeBefore + 1, "没有回显时提示一次");
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "无回显条目没有失败行");
  console.log("  destroy + 重开保留未承认回执 ✓");
}

{
  // J) 换 client：旧 client 的 receipt 不重建（跨执行世界不搬运）。
  const { c, scope, requestId } = await queueSendWithReceipt("换 client 那条");
  const other = fakeClient();
  internals(c).client = other;
  internals(c).openScopeFollow(scope);
  assert.strictEqual(
    scope.adapter?.submissionReceipts?.().has(requestId),
    false,
    "换 client 后旧 receipt 不搬运",
  );
  const push = other.followers.session;
  assert.ok(push, "前置：新 client 的跟随流回调在");
  const nativeBefore = nativeErrors.length;
  push(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  push(turnEndOf(12));
  assert.strictEqual(c.draftOf("v1"), "", "换 client 后旧 receipt 不重建，不许回填");
  assert.strictEqual(nativeErrors.length, nativeBefore, "也不弹错误");
  console.log("  换 client 不重建旧 receipt ✓");
}

{
  // K) TTL：过期的本地提交记录不再被当成可搬运回执。
  const { c, client, scope, requestId } = await queueSendWithReceipt("TTL 那条");
  const record = internals(c).submissions.get(requestId);
  assert.ok(record, "前置：本地提交记录在");
  record.at = Date.now() - 31 * 60 * 1000;
  internals(c).openScopeFollow(scope);
  assert.strictEqual(
    scope.adapter?.submissionReceipts?.().has(requestId),
    false,
    "TTL 过期的记录不重建旧回执",
  );
  const push = client.followers.session;
  assert.ok(push, "前置：跟随流回调在");
  const nativeBefore = nativeErrors.length;
  push(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  push(turnEndOf(12));
  assert.strictEqual(c.draftOf("v1"), "", "TTL 过期不重建回执");
  assert.strictEqual(nativeErrors.length, nativeBefore, "也不弹错误");
  console.log("  TTL 过期不重建旧 receipt ✓");
}

{
  // L) 已收场（settled）：记录已由承认 / 撤回 / 重发收场，旧回执不再重建。
  const { c, client, scope, requestId } = await queueSendWithReceipt("settled 那条");
  internals(c).settleSubmissionRecord(requestId);
  internals(c).openScopeFollow(scope);
  assert.strictEqual(
    scope.adapter?.submissionReceipts?.().has(requestId),
    false,
    "已收场的记录不重建旧回执",
  );
  const push = client.followers.session;
  assert.ok(push, "前置：跟随流回调在");
  const nativeBefore = nativeErrors.length;
  push(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  push(turnEndOf(12));
  assert.strictEqual(c.draftOf("v1"), "", "settled 记录不重建旧回执");
  assert.strictEqual(nativeErrors.length, nativeBefore, "也不弹错误");
  console.log("  settled 不重建旧 receipt ✓");
}

{
  // M) 控制流替换型 baseline **清掉 inbox 键**：水位回到未知，admitted 继续等；新投影到达才放行。
  // 这条专门钉 controller 的 present=false 接线（helper 单独绿不代表这条接线在）。
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "baseline 清键那条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0]?.requestId);
  const push = client.followers.session;
  assert.ok(push, "前置：跟随流回调在");
  push(inboxSpliceOf(9, { target: "next-turn", start: 0, inserted: [inboxMessage(requestId, "baseline 清键那条")] }));
  push(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  // 先把水位抬到 20；如果 baseline 清键没有传到 adapter，admission 会被这个旧高水位提前放行。
  pushInboxProjection(c, client, 20);
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "前置：receipt 已领取，但还没有 durable 承认",
  );

  const scope = scopeOfView(c, "v1");
  assert.ok(scope, "前置：会话域在");
  const sessionId = scope.sessionId;
  const nativeBefore = nativeErrors.length;
  frames.length = 0;
  client.followers.control?.({
    type: "baseline",
    value: { projections: { [sessionId]: { asOfSeq: 5, values: {} } } },
  });
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "baseline 清掉 inbox 后水位回到未知（不能保留 20）",
  );
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "清键不算失败");

  // 承认在这之后才到：若旧高水位还在，会立刻收显；正确行为是继续等。
  push(userMessageOf(requestId, "baseline 清键那条", 12));
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "清键后到达的 admitted 必须继续等新水位（controller 的 present=false 接线）",
  );
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "等水位不算失败");

  frames.length = 0;
  pushInboxProjection(c, client, 11);
  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "新投影水位追上后收显");
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "放行时也不产生失败");
  assert.strictEqual(nativeErrors.length, nativeBefore, "不弹原生错误");
  console.log("  controller baseline 清 inbox → admitted 等水位 → 新投影放行 ✓");
}

{
  // N) 控制流替换型 baseline 的 inbox **仍在但 seq 降到更低**：同样要按低水位继续等。
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "baseline 降水位那条", attachments: [], gesture: "enter" }, "v1");
  const requestId = String(client.prompts[0]?.requestId);
  const push = client.followers.session;
  assert.ok(push, "前置：跟随流回调在");
  push(
    inboxSpliceOf(9, {
      target: "next-turn",
      start: 0,
      inserted: [inboxMessage(requestId, "baseline 降水位那条")],
    }),
  );
  push(inboxSpliceOf(11, { target: "next-turn", start: 0, removedCount: 1 }));
  pushInboxProjection(c, client, 20);
  assert.strictEqual(c.pendingEchoesOfView("v1")[0]?.status, "sending", "前置：receipt 已领取");

  const scope = scopeOfView(c, "v1");
  assert.ok(scope, "前置：会话域在");
  const sessionId = scope.sessionId;
  frames.length = 0;
  client.followers.control?.({
    type: "baseline",
    value: {
      projections: {
        [sessionId]: { asOfSeq: 5, values: { inbox: { "next-turn": [], "next-step": [] } } },
      },
    },
  });
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "baseline 把水位降到 5（不能保留旧 20）",
  );
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "降水位不算失败");

  // 承认在这之后才到：若旧 20 还在，会立刻收显；正确行为是按 5 继续等。
  push(userMessageOf(requestId, "baseline 降水位那条", 12));
  assert.strictEqual(
    c.pendingEchoesOfView("v1")[0]?.status,
    "sending",
    "降水位后到达的 admitted 必须继续等新水位",
  );
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "等水位不算失败");

  frames.length = 0;
  pushInboxProjection(c, client, 11);
  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "新投影水位追上后收显");
  assert.deepStrictEqual(failedEchoFrames(frames, "v1"), [], "放行时也不产生失败");
  console.log("  controller baseline 降水位 → admitted 等水位 → 新投影放行 ✓");
}

console.log("pendingEcho: inbox 投影、重连搬运、水位与身份边界 ✓");

// ---------- 四、撤回 / 重发（失败行上的两个按钮） ----------
{
  const { c, frames, client } = makeController({ failPrompt: true });
  c.bindView("v1");
  await c.handle({ type: "send", text: "要重发的", attachments: [], gesture: "enter" }, "v1");
  const first = client.prompts[0].requestId;
  assert.strictEqual(pendingOf(frames, "v1")?.[0]?.status, "failed", "前置：失败了");

  // 重发：先撤回再按普通发送重走一遍（新的 requestId），失败的话新那一行也是失败态
  client.setFailPrompt(false);
  frames.length = 0;
  await c.handle({ type: "resendPending", requestId: first }, "v1");
  assert.strictEqual(client.prompts.length, 2, "重发必须真的再提交一次");
  const resent = pendingOf(frames, "v1");
  assert.strictEqual(resent?.length, 1, "旧那一行被撤回、新那一行顶上（不是两条）");
  assert.notStrictEqual(resent?.[0]?.requestId, first, "重发用新的 requestId（旧 id 已被服务端记为受理）");
  assert.strictEqual(resent?.[0]?.status, "sending", "重发后是 sending");
  // 「撤回」那一步**不单独推帧**：否则中间会有一帧两行都不在（撤回帧里新行还没建），
  // 界面上就是重发时那一行闪一下
  assert.strictEqual(
    frames.filter(
      ({ target, frame }) =>
        target === "v1" &&
        frame.type === "patch" &&
        "pendingMessages" in ((frame.patch as object) ?? {}),
    ).length,
    1,
    "重发只推一帧回显（撤回静默、由新那一帧带上最终状态）",
  );

  // 连点两次是安全的：第二下找不到那条回显，什么都不做
  await c.handle({ type: "resendPending", requestId: first }, "v1");
  assert.strictEqual(client.prompts.length, 2, "对已经不在的回显重发是 no-op（连点不会发两条）");

  // 撤回：删掉那一行，不把正文塞回输入框
  const current = String(pendingOf(frames, "v1")?.[0]?.requestId);
  frames.length = 0;
  await c.handle({ type: "retractPending", requestId: current }, "v1");
  assert.deepStrictEqual(pendingOf(frames, "v1"), [], "撤回 = 删掉那一行");
  const drafts = frames
    .filter(({ target, frame }) => target === "v1" && frame.type === "patch")
    .map(({ frame }) => (frame.patch as { draft?: string }).draft)
    .filter((draft): draft is string => typeof draft === "string");
  assert.deepStrictEqual(drafts, [], "撤回不把正文还给输入框（用户口径：不需要返回编辑框）");
}

// ---------- 四之三、重发 / 撤回**只动这个窗口自己那份账本** ----------
//
// 两个动作都从界面来。按 id 全局找账本的话，一个（撞上别的会话 id 的）请求就能把别人那条
// 删掉；按窗口的键找就没有这个问题。
{
  const { c, frames, client } = makeController({ failPrompt: true });
  c.bindView("v1");
  await c.handle({ type: "send", text: "v1 的失败行", attachments: [], gesture: "enter" }, "v1");
  const mine = String(client.prompts[0]?.requestId);
  const mineSession = String(c.viewSessions.get("v1"));

  // 另一个窗口，**另一条会话**：2026-10-01 起空态是有壳的（一个工作区一条），所以两个
  // 空态窗口会共用同一条——「只认自己窗口那份账本」这条口径必须拿两条真的不同的会话来验，
  // 于是这里直接给假服务端塞一条已经说过话的会话，并把 v2 开在它上面
  client.rows.push({
    sessionId: "session-used",
    cwd: CWD,
    blank: false,
    updatedAt: Date.now(),
    running: false,
  });
  c.bindView("v2");
  await c.handle({ type: "openSession", sessionId: "session-used" }, "v2");
  await c.handle({ type: "send", text: "v2 的失败行", attachments: [], gesture: "enter" }, "v2");
  const other = String(client.prompts[1]?.requestId);
  assert.notStrictEqual(mine, other, "前置：两条回显身份不同");
  assert.notStrictEqual(c.viewSessions.get("v2"), mineSession, "前置：两个窗口各占一条会话");
  assert.strictEqual(pendingOf(frames, "v2")?.[0]?.status, "failed", "前置：v2 那条也失败了");

  // v1 拿着 v2 的 id 来撤回 / 重发：都不许动 v2 那条
  await c.handle({ type: "retractPending", requestId: other }, "v1");
  await c.handle({ type: "resendPending", requestId: other }, "v1");
  assert.strictEqual(client.prompts.length, 2, "拿别人的 id 重发不会提交任何东西");
  assert.strictEqual(
    c.pendingEchoesOfView("v2").length,
    1,
    "别的会话那条回显仍在（撤回 / 重发只认调用窗口自己那份账本）",
  );
  assert.strictEqual(c.pendingEchoesOfView("v2")[0]?.status, "failed", "它的状态也没被人从旁边改掉");

  // 自己的 id 照常能撤
  await c.handle({ type: "retractPending", requestId: mine }, "v1");
  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "自己的那条照常撤得掉");
}

// ---------- 四之四、重发**不许碰输入框**：用户可能正打着另一句话 ----------
//
// 重发的内容来自失败那一行，不是输入框里那份。这条路要是顺手清了草稿与附件芯片，
// 用户刚打的字就被擦了——「发一条消息」不该有这种副作用。
{
  const { c, frames, client } = makeController({ failPrompt: true });
  c.bindView("v1");
  await c.handle({ type: "send", text: "这条失败了", attachments: [], gesture: "enter" }, "v1");
  const failed = String(client.prompts[0]?.requestId);
  // 失败之后用户在输入框里打了下一句话，还挂了一个附件芯片
  await c.handle({ type: "setDraft", text: "我正在打的新草稿" }, "v1");
  c.putAttachment("v1", { id: "keep-1", kind: "file", name: "keep.txt" });
  client.setFailPrompt(false);

  frames.length = 0;
  await c.handle({ type: "resendPending", requestId: failed }, "v1");
  assert.strictEqual(client.prompts.length, 2, "重发真的提交了");
  const cleared = frames.filter(({ target, frame }) => {
    if (target !== "v1" || frame.type !== "patch") return false;
    const patch = frame.patch as { draft?: string; attachments?: unknown[] };
    return patch.draft === "" || Array.isArray(patch.attachments);
  });
  assert.deepStrictEqual(
    cleared.map(({ frame }) => frame.patch),
    [],
    "重发不推任何清空输入框的帧（草稿与附件芯片都不动）",
  );
  assert.strictEqual(c.draftOf("v1"), "我正在打的新草稿", "宿主的草稿表里那句话还在");
  assert.deepStrictEqual(
    c.attachmentIds("v1"),
    ["keep-1"],
    "附件芯片也还在（重发那段内容与输入框无关）",
  );
}

// ---------- 四之二、失败的那一行**跨会话切换留得住**（只有宿主重启才消失） ----------
//
// 用户 2026-09-25 口径：失败的消息留在那里、后续仍可操作；它不在会话内容里，删了就再也回不来。
// 单窗口下切走会话 = 最后一个观察者离开 ⇒ 域被回收（`destroyScope`）——那一刻**不许**动账本：
// 既不许丢（切回来还得能重发/撤回），也不许凭「域没了」把它改写成失败（还在飞的那条很可能
// 已经发出去了，改写成红框会诱导用户重发一遍）。
{
  const { c, frames, client } = makeController({ failPrompt: true });
  c.bindView("v1");
  await c.handle({ type: "send", text: "切走也要在", attachments: [], gesture: "enter" }, "v1");
  const sessionId = c.viewSessions.get("v1");
  assert.ok(sessionId, "前置：窗口已绑上会话");
  const requestId = String(client.prompts[0]?.requestId);
  assert.strictEqual(pendingOf(frames, "v1")?.[0]?.status, "failed", "前置：这条失败了");

  // 切到**另一条**会话（用户点历史里的一条）：域被回收。
  // 这里刻意不再用点「+」来「切走」——2026-10-01 起规则变了：这条会话还没说过话（prompt
  // 被拒），点「+」会**落回同一条空壳**上，窗口上照样挂着它的回显，谈不上切走。
  client.rows.push({
    sessionId: "session-elsewhere",
    cwd: CWD,
    blank: false,
    updatedAt: Date.now(),
    running: false,
  });
  frames.length = 0;
  await c.handle({ type: "openSession", sessionId: "session-elsewhere" }, "v1");
  assert.strictEqual(c.scopes.has(sessionId), false, "前置：切走即回收域（单窗口下它是最后一个观察者）");
  assert.deepStrictEqual(
    stateOf(frames, "v1")?.pendingMessages ?? [],
    [],
    "切走那一帧不带原来那条会话的回显（它按会话键留着，不属于新会话）",
  );

  // 切回来：账本里那一条还在，并且随整份快照重新画出来
  frames.length = 0;
  await c.handle({ type: "openSession", sessionId }, "v1");
  const back = pendingOf(frames, "v1");
  assert.ok(
    frames.some(({ target, frame }) => target === "v1" && frame.type === "state"),
    "切回来会推一份整份快照",
  );
  const snapshot = stateOf(frames, "v1");
  assert.deepStrictEqual(
    (snapshot?.pendingMessages ?? []).map((entry: { requestId?: string }) => entry.requestId),
    [requestId],
    "切回来那份快照里失败那一条还在（域回收不许丢它）",
  );
  const kept = (snapshot?.pendingMessages ?? [])[0] as { status?: string; error?: string } | undefined;
  assert.strictEqual(kept?.status, "failed", "还是失败态（不许被改写成别的，也不许被悄悄变成 sending）");
  assert.match(String(kept?.error ?? ""), /^@sendFailed:/, "原因照旧留着（用户要看得见为什么失败）");
  console.log(`  切走再切回：失败行仍在（requestId=${requestId}），可继续重发/撤回 ✓`);
}

// ---------- 五、运行中发送：**不进账本**，排队区与改动前一个字都不变 ----------
//
// 用户 2026-09-25 口径：排队中的消息**还没发出去**，它就该待在（服务端名册驱动的）
// 排队区里——「发出去就立刻显示」只针对真的发出去的那一类。所以这一档**不建账本条目**：
// 成功走队列/插话那条老路，失败也走老口径（正文回输入框 + 原生提示）。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  // 第一条消息照常建会话（此刻还没有域），随后被 durable 承认收回
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  assert.deepStrictEqual(pendingOf(frames, "v1"), [], "前置：第一条回显已被承认收回");
  const sessionId = c.viewSessions.get("v1");
  assert.ok(sessionId, "前置：窗口已绑上会话");
  // 模拟 agent 正在跑：下一条按 queue 提交（进排队区，不进对话流）
  const scope = c.scopes.get(sessionId);
  assert.ok(scope, "前置：会话域在");
  scope.running = true;
  frames.length = 0;

  await c.handle({ type: "send", text: "排上", attachments: [], gesture: "enter" }, "v1");
  assert.strictEqual(pendingOf(frames, "v1"), undefined, "运行中发送**不建账本**（它还没发出去）");
  const requestId = client.prompts[1]?.requestId;
  assert.strictEqual(client.prompts[1]?.mode, "queue", "照旧按 queue 提交（mode 由 resolveSubmitMode 定）");

  // 队列帧到达：那条老路径照旧（真实队列项带着 rpcId 到界面），本地这条不参与
  client.followers.control?.({
    type: "projection",
    sessionId,
    key: "inbox",
    seq: 5,
    value: {
      "next-turn": [
        { id: "m1", source: { kind: "user", rpcId: requestId }, content: [{ type: "text", text: "排上" }] },
      ],
      "next-step": [],
    },
  });
  const queuePatch = frames
    .filter(({ target, frame }) => target === "v1" && frame.type === "patch")
    .map(({ frame }) => (frame.patch as { queueItems?: { id?: string; rpcId?: string }[] }).queueItems)
    .filter((items): items is { id?: string; rpcId?: string }[] => Array.isArray(items));
  assert.ok(
    queuePatch.some((items) => items.some((item) => item.id === "m1" && item.rpcId === requestId)),
    "排队区拿到的仍然是服务端那条真实队列项（本地不接管、不顶替）",
  );
  assert.strictEqual(pendingOf(frames, "v1"), undefined, "队列帧与账本无关（这一档压根没有账本条目）");

  // 被派发：durable 承认 → 只是多了一条真实行，与账本无关
  client.followers.session?.(userMessageEvent(2, "排上", requestId));
  assert.strictEqual(pendingOf(frames, "v1"), undefined, "派发也不产生 / 收回任何账本条目");
}

// 运行中发送**失败**（这一次 `session/prompt` 没成功）：账本里没有它 ⇒ 走改动前那条老口径
// （正文回输入框 + 原生错误提示）。这是既有的那一档，本次改动**刻意不碰**。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const sessionId = c.viewSessions.get("v1");
  assert.ok(sessionId, "前置：窗口已绑上会话");
  const scope = c.scopes.get(sessionId);
  assert.ok(scope, "前置：会话域在");
  scope.running = true;

  client.setFailPrompt(true);
  frames.length = 0;
  await c.handle({ type: "send", text: "入队这句没成功", attachments: [], gesture: "enter" }, "v1");
  assert.strictEqual(pendingOf(frames, "v1"), undefined, "入队失败不产生红框（那一档不归本次改动管）");
  const drafts = frames
    .filter(({ target, frame }) => target === "v1" && frame.type === "patch")
    .map(({ frame }) => (frame.patch as { draft?: string }).draft)
    .filter((draft): draft is string => typeof draft === "string");
  assert.ok(
    drafts.includes("入队这句没成功"),
    `入队失败照旧把正文还回输入框（改动前的老口径）：${JSON.stringify(drafts)}`,
  );
}

// ---------- 新版只唤醒原队列：不取回、不重发、没有第二份回显 ----------
{
  const calls: unknown[] = [];
  const receiver = { request: async (...args: unknown[]) => { calls.push(args); } } as unknown as InstanceType<typeof DshClient>;
  await DshClient.prototype.sessionWait.call(receiver, "s", 8000);
  await DshClient.prototype.resumeQueue.call(receiver, "s");
  assert.deepStrictEqual(calls, [
    ["session/wait", { request: { sessionId: "s", timeoutMs: 8000, maxMessages: 1 } }],
    ["session/resumeQueue", { request: { sessionId: "s" } }],
  ]);
}

const legacyWorkspace = { type: "baseline", value: { items: [], archivedSessionIds: [] } };
const modernWorkspace = { type: "baseline", value: { ...legacyWorkspace.value, environments: [] } };
async function queuedSession(modern = true) {
  const { c, client, frames } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const sessionId = c.viewSessions.get("v1")!;
  const scope = c.scopes.get(sessionId)!;
  client.rows[0].running = true;
  if (modern) c.onWorkspaceFrame(modernWorkspace);
  scope.running = true;
  client.setOnCancel(() => { scope.running = client.rows[0].running = false; });
  const item = (id: string) => ({ id, source: { kind: "user" }, content: [{ type: "text", text: id }] });
  client.followers.control?.({ type: "projection", sessionId, key: "inbox", seq: 5,
    value: { "next-turn": [item("queued")], "next-step": [item("steering")] } });
  await c.handle({ type: "setDraft", text: "保留草稿" }, "v1");
  c.putAttachment("v1", { id: "keep", kind: "file", name: "keep.txt" });
  const snapshot = () => c.snapshotFor("v1");
  assert.equal(snapshot().queueItems.length, 2);
  assert.equal(snapshot().resumeQueueAvailable, modern);
  client.calls.length = frames.length = 0;
  return { c, client, frames, sessionId, scope, snapshot,
    stop: () => c.handle({ type: "stop" }, "v1"),
    resume: () => c.handle({ type: "queueResume", sessionId }, "v1"),
  };
}

for (const modern of [true, false]) {
  const { c, client, frames, sessionId, stop, resume, snapshot } = await queuedSession(modern);
  await Promise.all([stop(), stop(), resume()]);
  assert.deepStrictEqual(client.calls, ["session/cancel", `wait:${sessionId}:8000`, `resume:${sessionId}`]);
  assert.equal(snapshot().queueItems.length, 2, "accepted 不等于已消费，等 inbox 更新");
  assert.equal(pendingOf(frames, "v1"), undefined);
  assert.equal(c.draftOf("v1"), "保留草稿");
  assert.deepStrictEqual(c.attachmentIds("v1"), ["keep"]);
}
{
  const { c, scope, sessionId, client, resume, snapshot } = await queuedSession();
  assert.equal(scope.running, true);
  await resume(); // 仍运行
  assert.deepStrictEqual(client.calls, []);
  scope.running = client.rows[0].running = false;
  await c.handle({ type: "queueResume", sessionId: "another" }, "v1");
  c.interactions.hold({ sessionId, eventId: "ask", kind: "question", request: {} });
  await resume();
  c.interactions.settle("ask");
  scope.subagentAddress = { parentSessionId: "parent", mode: "one-shot" };
  await resume();
  scope.subagentAddress = undefined;
  c.onWorkspaceFrame(legacyWorkspace);
  await resume();
  c.onWorkspaceFrame(modernWorkspace);
  assert.deepStrictEqual(client.calls.filter(call => call !== "session/list"), [], "错会话、待交互、只读、旧版不允许手动续发");
  client.calls.length = 0;
  await Promise.all([resume(), resume()]);
  assert.deepStrictEqual(client.calls, [`resume:${sessionId}`]);
  assert.ok(!snapshot().queueResuming);
  assert.equal(c.draftOf("v1"), "保留草稿");
  assert.deepStrictEqual(c.attachmentIds("v1"), ["keep"]);
  client.followers.control?.({ type: "projection", sessionId, key: "inbox", seq: 6,
    value: { "next-turn": [], "next-step": [] } });
  await resume();
  assert.equal(client.calls.length, 1, "队列已空时忽略迟到操作");
}
{
  const { client, stop } = await queuedSession();
  client.setOnCancel(() => { throw new Error("rejected"); });
  await stop();
  assert.deepStrictEqual(client.calls, ["session/cancel"], "中止被拒绝时不等待或续发");
}
{
  const { client, stop } = await queuedSession();
  client.cancel = async () => ({ accepted: false });
  await stop();
  assert.deepStrictEqual(client.calls, [], "中止缺少肯定回执时不等待或续发");
}
for (const reason of ["input-required", "timeout", "unknown", "error", "reconnect"]) {
  const { c, client, snapshot, stop } = await queuedSession();
  client.sessionWait = async () => {
    assert.ok(snapshot().queueResuming);
    if (reason === "error") throw new Error("offline");
    if (reason === "reconnect") {
      c.teardownStreams();
      c.onWorkspaceFrame(modernWorkspace);
      return { reason: "idle" };
    }
    return { reason };
  };
  await stop();
  assert.deepStrictEqual(client.calls.filter(call => call !== "session/list"), ["session/cancel"], `${reason} 不唤醒也不重发`);
  assert.ok(!snapshot().queueResuming);
}
for (const error of [new Error("offline"), new DshApiError("session/not-found", "missing"),
  new DshApiError("gateway/method-unavailable", "missing")]) {
  const { client, snapshot, stop } = await queuedSession();
  client.resumeQueue = async () => { throw error; };
  await stop();
  assert.equal(snapshot().resumeQueueAvailable, !(error instanceof DshApiError && error.code === "gateway/method-unavailable"));
  assert.equal(snapshot().queueItems.length, 2);
  assert.ok(!snapshot().queueResuming);
  assert.ok(snapshot().notifications?.some(n => n.text === (snapshot().resumeQueueAvailable
    ? "@queueResumeFailed" : "@queueResumeUnsupported")), "区分缺路由与未确认");
  assert.equal(client.prompts.length, 1, "结果不确定或缺路由均不得重投");
  assert.ok(!client.calls.some(call => call.startsWith("session/updateQueueRemove")));
}
console.log("pendingEcho: 自动与手动续发原队列，真空闲、同会话去重、重连与错误隔离 ✓");

// ---------- 五之二、旧版 ESC 后把排队消息**接着发出去**：走统一路径 ----------
//
// 用户 2026-09-25 口径：「队列消息发出到会话」与「用户空闲主动发出到会话」是同一条路线。
// ESC 中止时客户端把队列摘空、按原顺序重新提交，首条就是「接着发出去」的那一条——
// 那一刻 agent 已经空闲 ⇒ 它是**真的发出去了** ⇒ 立刻产生回显、画进对话流，
// 失败也按统一口径留在原地（红框 + 重发 / 撤回），而不是另走一套。
// 判据是「这一刻 agent 在不在跑」，与手按发送完全同一条（`beginSend` 的 `goesOutNow`）。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const sessionId = String(c.viewSessions.get("v1"));
  const scope = c.scopes.get(sessionId);
  assert.ok(scope, "前置：会话域在");
  // 本轮在跑：模拟 `session/cancel` 之后服务端回 `turn/end`（`waitUntilIdle` 才不是等 8 秒）
  client.setOnCancel(() => {
    scope.running = false;
  });
  scope.running = true;

  // 运行中发送 → 进队列（不进账本）
  await c.handle({ type: "send", text: "排队那条", attachments: [], gesture: "enter" }, "v1");
  const queuedId = String(client.prompts[1]?.requestId);
  assert.strictEqual(client.prompts[1]?.mode, "queue", "前置：运行中发送按 queue 提交");
  client.followers.control?.({
    type: "projection",
    sessionId,
    key: "inbox",
    seq: 5,
    value: {
      "next-turn": [
        { id: "m1", source: { kind: "user", rpcId: queuedId }, content: [{ type: "text", text: "排队那条" }] },
      ],
      "next-step": [],
    },
  });
  assert.deepStrictEqual(c.attachmentIds("v1"), [], "前置：入队那条没有留下附件芯片");
  // 用户在输入框里打了下一句话、还挂了个附件：ESC 派发排队消息时**都不许**被擦掉
  await c.handle({ type: "setDraft", text: "我正在打的新草稿" }, "v1");
  c.putAttachment("v1", { id: "keep-1", kind: "file", name: "keep.txt" });

  c.onWorkspaceFrame(legacyWorkspace);
  frames.length = 0;
  await c.handle({ type: "stop" }, "v1");

  assert.strictEqual(client.prompts.length, 3, "重新提交真的发出去了（统一路径里的那次 prompt）");
  assert.strictEqual(client.prompts[2]?.mode, "queue", "提交模式与改动前逐字相同：queue");
  const echo = pendingOf(frames, "v1");
  assert.strictEqual(echo?.length, 1, "这一刻 agent 空闲 = 这条真的发出去了 ⇒ 立刻产生回显");
  assert.strictEqual(echo?.[0]?.requestId, client.prompts[2]?.requestId, "回显身份就是这次提交的 requestId");
  assert.strictEqual(echo?.[0]?.text, "排队那条", "回显内容就是摘出来那条");
  assert.strictEqual(echo?.[0]?.status, "sending", "刚发出去，等 durable 承认");
  const cleared = frames.filter(({ target, frame }) => {
    if (target !== "v1" || frame.type !== "patch") return false;
    const patch = frame.patch as { draft?: string; attachments?: unknown[] };
    return patch.draft === "" || Array.isArray(patch.attachments);
  });
  assert.deepStrictEqual(
    cleared.map(({ frame }) => frame.patch),
    [],
    "排队来源的提交不许清空输入框（用户正打着的那句话要留住）",
  );
  assert.strictEqual(c.draftOf("v1"), "我正在打的新草稿", "草稿表里那句话原样在");
  assert.deepStrictEqual(c.attachmentIds("v1"), ["keep-1"], "附件芯片也原样在");

  // durable 承认照旧收回（与手按发送同一条交接）
  client.followers.session?.(userMessageEvent(2, "排队那条", client.prompts[2].requestId));
  assert.deepStrictEqual(pendingOf(frames, "v1"), [], "durable 承认后回显被收回（交接路径不分来源）");
}

// ---------- 五之三、回滚那一档（agent 还在跑）仍是排队语义 ----------
//
// `requeue` 用在「队列摘不动」与「等本轮结束超时」两条回滚路上——那一刻 agent 可能还在跑，
// 这条消息**还没发出去**：它不许进账本（唯一去处仍是排队区），提交模式必须仍是 `queue`
// （插话进正在跑的那一轮不是回滚），失败也照旧是「正文回输入框」那套。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const sessionId = String(c.viewSessions.get("v1"));
  const scope = c.scopes.get(sessionId);
  assert.ok(scope, "前置：会话域在");
  scope.running = true;
  // 三条排队消息：第三条摘不动（模拟它恰好在执行）→ 前两条已摘出，走 requeue 回滚。
  // 前两条里第一条的重发会失败，第二条于是由 `resubmit` 统一还回输入框（第三条仍在
  // 服务端队列里，**不许**还回去——那会让同一条既在队列又在输入框）。
  await c.handle({ type: "send", text: "回滚一", attachments: [], gesture: "enter" }, "v1");
  await c.handle({ type: "send", text: "回滚二", attachments: [], gesture: "enter" }, "v1");
  await c.handle({ type: "send", text: "回滚三", attachments: [], gesture: "enter" }, "v1");
  const firstQueued = String(client.prompts[1]?.requestId);
  const secondQueued = String(client.prompts[2]?.requestId);
  const thirdQueued = String(client.prompts[3]?.requestId);
  client.followers.control?.({
    type: "projection",
    sessionId,
    key: "inbox",
    seq: 5,
    value: {
      "next-turn": [
        { id: "m1", source: { kind: "user", rpcId: firstQueued }, content: [{ type: "text", text: "回滚一" }] },
        { id: "m2", source: { kind: "user", rpcId: secondQueued }, content: [{ type: "text", text: "回滚二" }] },
        { id: "m3", source: { kind: "user", rpcId: thirdQueued }, content: [{ type: "text", text: "回滚三" }] },
      ],
      "next-step": [],
    },
  });
  client.setFailRemove("m3");
  // 工作区 baseline 会刷新会话列表。列表与本轮运行态必须一致，不能提前假造 idle。
  client.rows[0].running = true;
  c.onWorkspaceFrame(legacyWorkspace);
  // 回滚的重发会失败（这一档要断言的就是它失败后怎么收场）
  client.setFailPrompt(true);
  client.setOnCancel(() => {
    scope.running = client.rows[0].running = false;
  });

  frames.length = 0;
  await c.handle({ type: "stop" }, "v1");

  // 回滚时 agent 还在跑（`cancel` 还没发生）⇒ 不产生回显
  const echoFrames = frames.filter(
    ({ target, frame }) =>
      target === "v1" &&
      frame.type === "patch" &&
      Array.isArray((frame.patch as { pendingMessages?: unknown[] }).pendingMessages),
  );
  assert.deepStrictEqual(
    echoFrames.map(({ frame }) => (frame.patch as { pendingMessages: unknown[] }).pendingMessages),
    [],
    "回滚那一档不进账本（这条还没发出去，它属于排队区）",
  );
  // 回滚的重发走统一路径：mode 仍是 queue、用新的 requestId，失败时正文回输入框（老口径）+ 提示
  const resent = client.prompts.at(-1);
  assert.strictEqual(resent?.mode, "queue", "回滚重发也按 queue 提交");
  assert.notStrictEqual(resent?.requestId, firstQueued, "回滚重发用新的 requestId（旧 id 已被服务端记为受理）");
  const drafts = frames
    .filter(({ target, frame }) => target === "v1" && frame.type === "patch")
    .map(({ frame }) => (frame.patch as { draft?: string }).draft)
    .filter((draft): draft is string => typeof draft === "string");
  assert.ok(
    drafts.some((draft) => draft.includes("回滚一")),
    `回滚失败照旧把正文还回输入框（统一路径里「没有回显」那一档）：${JSON.stringify(drafts)}`,
  );
  assert.ok(
    drafts.some((draft) => draft.includes("回滚二")),
    "后面**已摘出但还没提交**的那些由 `resubmit` 统一还回输入框",
  );
  assert.ok(
    !drafts.some((draft) => draft.includes("回滚三")),
    "没摘下来的那条仍在服务端队列里，不许还回输入框（否则同一条既在队列又在输入框）",
  );
  assert.ok(
    frames.some(({ target, frame }) => {
      if (target !== "v1") return false;
      const patch = (frame as { patch?: { notifications?: { text: string }[] } }).patch;
      return (patch?.notifications ?? []).some((notice) => notice.text === "@queueDispatchFailed");
    }),
    "回滚失败照旧提示一次（提示进通知队列，文案不再说「内容已放回输入框」，两种收场各自在界面上看得见）",
  );
}

// ---------- 五之四、本地提交记录不在时，排队重发**照旧带上那份内容块** ----------
//
// 扩展重载过 / 提交记录被上限淘汰之后，`inbox` 投影里的内容块是这条消息唯一的原样副本
// （可能含内联图片字节）。统一路径必须把它原样送出去——按文本重建会丢图片。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "第一条", attachments: [], gesture: "enter" }, "v1");
  client.followers.session?.(userMessageEvent(1, "第一条", client.prompts[0].requestId));
  const sessionId = String(c.viewSessions.get("v1"));
  const scope = c.scopes.get(sessionId);
  assert.ok(scope, "前置：会话域在");
  client.setOnCancel(() => {
    scope.running = false;
  });
  scope.running = true;
  const parts = [
    { type: "text", text: "带图的排队消息" },
    { type: "image", mediaType: "image/png", data: "QUJD", name: "shot.png" },
  ];
  // 这条队列项的 `rpcId` 在本地认不出来（= 没有提交记录）：内容块只有投影带回来的这一份
  client.followers.control?.({
    type: "projection",
    sessionId,
    key: "inbox",
    seq: 5,
    value: {
      "next-turn": [{ id: "m9", source: { kind: "user", rpcId: "rpc-not-local" }, content: parts }],
      "next-step": [],
    },
  });
  c.onWorkspaceFrame(legacyWorkspace);
  frames.length = 0;
  await c.handle({ type: "stop" }, "v1");

  const resent = client.prompts.at(-1);
  assert.deepStrictEqual(
    resent?.content,
    parts,
    "内容块原样重发（投影那一份，含内联图片字节；按文本重建会丢图片）",
  );
  assert.strictEqual(resent?.mode, "queue", "提交模式照旧 queue");
  assert.strictEqual(pendingOf(frames, "v1")?.[0]?.text, "带图的排队消息", "这一刻空闲 ⇒ 同样立刻画出回显");
}

// ---------- 六、无 rpcId 的兜底收回；斜杠命令与技能调用的回显判据 ----------
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "只有正文", attachments: [], gesture: "enter" }, "v1");
  assert.strictEqual(pendingOf(frames, "v1")?.length, 1, "前置：回显已画出来");
  client.followers.session?.(userMessageEvent(1, "只有正文"));
  assert.deepStrictEqual(
    pendingOf(frames, "v1"),
    [],
    "没有 rpcId 时按正文兜底收回（旧服务端上不许永久重复一条）",
  );
}
// 六之二、**有会话**时判据是命令目录，不是正文长相（用户 2026-09-25 报的现场）：
// `/skill-name …` 是普通消息（技能不进命令目录，见 controller.skillCommands），
// 按「以 / 开头」一刀切会让整类技能调用都等 durable 事件才出现；真命令则照旧不回显。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  // 先发一条普通消息把会话落下来（命令目录随域打开预取，见 reuseOrCreateBlank 旁的 listCommandsFor）
  await c.handle({ type: "send", text: "建会话", attachments: [], gesture: "enter" }, "v1");
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(client.calls.includes("commands/list"), "前置：命令目录已预取");
  // 这一轮收尾（服务端 `turn/end`）：不摆的话会话一直停在「运行中」，下面的发送全算排队
  endTurn(client);
  // 那条 durable 承认（不带 rpcId 的旧口径）把第一条回显收掉，剩下要看的就只有后面这两条
  client.followers.session?.(userMessageEvent(1, "建会话"));
  assert.deepStrictEqual(c.pendingEchoesOfView("v1"), [], "前置：第一条回显已被承认收回");

  frames.length = 0;
  await c.handle({ type: "send", text: "/plan", attachments: [], gesture: "enter" }, "v1");
  assert.strictEqual(
    pendingOf(frames, "v1"),
    undefined,
    "目录里真有的命令不回显：它不是用户消息，执行记录由命令节点承载",
  );
  assert.ok(client.calls.includes("commands/execute"), "它确实走了命令通道");

  frames.length = 0;
  await c.handle({ type: "send", text: "/build 帮我构建", attachments: [], gesture: "enter" }, "v1");
  const echo = pendingOf(frames, "v1");
  assert.strictEqual(echo?.length, 1, "技能调用（长成 /xxx、但不在命令目录里）按下那一刻就回显");
  assert.strictEqual(echo?.[0]?.text, "/build 帮我构建", "回显里就是用户打的那一行（与 durable 行同文）");
  assert.strictEqual(client.prompts.at(-1)?.content.at(-1)?.text, "/build 帮我构建", "它作为普通消息发给模型");
  assert.strictEqual(
    client.prompts.at(-1)?.requestId,
    echo?.[0]?.requestId,
    "回显身份就是交给 prompt 的 requestId（durable 承认凭它配对）",
  );
}
// 六之三、**还没有壳**时第一条消息是 `/xxx`：按下那一刻没有命令目录，判不了——那时不猜
// （不画一份可能要收回的回显），改在落好壳、确认「它不是命令」之后立刻补上。
//
// 2026-10-01 起「空态」本身不再是这种情形（窗口一进来就绑在本工作区那条壳上），但这条
// 判据仍然要在：窗口的第一条 send 完全可能跑在 `ready` 的落壳之前（界面不等 `ready`
// 也能发），那一刻 `beginSend` 看到的仍然是一个没有域的窗口。
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "/build 帮我构建", attachments: [], gesture: "enter" }, "v1");

  const echoAt = client.timeline.indexOf("frame:echo");
  const createAt = client.timeline.indexOf("call:session/create");
  const promptAt = client.timeline.indexOf("call:session/prompt");
  console.log(`  空态斜杠：建会话 ${createAt}、补回显 ${echoAt}、发出去 ${promptAt}`);
  assert.ok(echoAt >= 0, "空态的技能调用也要回显（补判那一次）");
  assert.ok(createAt >= 0 && createAt < echoAt, "补回显必须在建会话之后（那时才有命令目录可查）");
  assert.ok(echoAt < promptAt, "补回显必须早于这一条真正发出去（否则还是「等发完才画」）");
  assert.strictEqual(pendingOf(frames, "v1")?.length, 1, "补出来的恰好一条");
  assert.strictEqual(client.prompts.at(-1)?.content.at(-1)?.text, "/build 帮我构建");
}
// 六之四、空态第一条消息是**真命令**：目录查得到就不补回显（一条都不许闪）
{
  const { c, frames, client } = makeController();
  c.bindView("v1");
  await c.handle({ type: "send", text: "/plan", attachments: [], gesture: "enter" }, "v1");
  assert.strictEqual(client.timeline.includes("frame:echo"), false, "真命令连补回显那一次都不发生");
  assert.strictEqual(pendingOf(frames, "v1"), undefined, "空态的真命令同样不进账本");
  assert.ok(client.calls.includes("commands/execute"), "它走了命令通道（不是发给模型）");
}

console.log("pendingEcho: 预渲染时机、迁移、无闪烁交接（直播+重放）、失败留存与跨会话保留、撤回重发、排队行为不变 ✓");

// ---------- 七、界面侧的折算（纯函数） ----------
{
  const {
    pendingRowKey,
    messageRowKey,
    pendingAsMessage,
    pendingVisible,
    pendingInsertIndex,
    pendingPlacement,
  } = await import("../src/webview/pendingMessage");
  type Echo = import("../src/shared/chat").PendingMessageView;
  const echo = (requestId: string, status: Echo["status"] = "sending"): Echo => ({
    requestId,
    ts: 1,
    text: `文本-${requestId}`,
    attachments: [{ id: "a1", kind: "file", name: "a.txt" }],
    status,
    ...(status === "failed" ? { error: "@sendFailed:boom" } : {}),
  });
  const user = (id: string, rpcId?: string): import("../src/shared/chat").MessageView => ({
    id,
    role: "user",
    ts: 0,
    text: "x",
    segments: [],
    ...(rpcId ? { rpcId } : {}),
  });

  // 1) 去重：durable 行已经在场时不再画回显；行 key 两边一致
  const echoes = [echo("e1"), echo("e2")];
  assert.deepStrictEqual(
    pendingVisible([user("u:1", "e1")], echoes).map((entry) => entry.requestId),
    ["e2"],
    "已被承认的那条让位给真实行（按 rpcId 去重）",
  );
  assert.strictEqual(
    messageRowKey(user("u:1", "e1")),
    pendingRowKey("e1"),
    "真实行与回显行必须是**同一个 key**（React 复用 DOM 节点，交接不重建）",
  );
  assert.strictEqual(messageRowKey(user("u:2")), "u:2", "没有 rpcId 的真实行照旧用消息 id");

  // 2) 插入位置：本轮助手行之前 / 末尾。判据与 `adapter` 的落位分支逐条对应：
  //    「助手行已经建出来、而它上方还没有用户消息」= 这一轮的提问还没落盘 → 插它前面
  const assistant = (id: string, streaming = false): import("../src/shared/chat").MessageView => ({
    id,
    role: "assistant",
    ts: 0,
    segments: [],
    streaming,
  });
  const openTurn = [assistant("a:1")];
  assert.strictEqual(
    pendingInsertIndex(openTurn),
    openTurn.length - 1,
    "末尾是本轮助手行、且它上方没有用户消息 → 插在它前面（真实行也落这里）",
  );
  const finishedTurn = [user("u:1", "a"), assistant("a:1")];
  assert.strictEqual(
    pendingInsertIndex(finishedTurn),
    finishedTurn.length,
    "上一轮的提问在助手行上方 → 这一轮还没开始，追加末尾（turn/start 后助手行会排在它下面）",
  );
  assert.strictEqual(pendingInsertIndex([user("u:1", "a")]), 1, "还没有助手行 → 追加末尾");
  const placement = pendingPlacement(openTurn, echoes);
  assert.deepStrictEqual(
    placement.map((entry) => [entry.index, entry.echoes.map((e) => e.requestId)]),
    [[openTurn.length - 1, ["e1", "e2"]]],
    "还在等承认的那几条都插在本轮助手行之前（保持发送先后）",
  );

  // 2b) 失败行按**落位锚点**回原位：锚点行之后。锚点行不在窗口里、或那条还在等承认时，
  //     退回上面那条判据（`sending` 那条不该被锚点影响）。
  const transcript = [assistant("a:0"), user("u:1", "r1"), assistant("a:1")];
  // 末尾是「用户行 + 助手行」⇒ 未锚定的落位是 3（末尾）；锚在 a:0 上的失败行要回到 1
  assert.strictEqual(pendingInsertIndex(transcript), transcript.length, "前置：未锚定的落位在末尾");
  const anchored = pendingPlacement(transcript, [
    { ...echo("f1", "failed"), anchor: "a:0" },
    { ...echo("f2", "failed"), anchor: "缺失的锚点行" },
    { ...echo("s1"), anchor: "a:0" },
  ]);
  assert.deepStrictEqual(
    anchored.map((entry) => [entry.index, entry.echoes.map((e) => e.requestId)]),
    [
      [1, ["f1"]],
      [transcript.length, ["f2", "s1"]],
    ],
    "失败行插回锚点行之后；锚点缺失与 sending 那条退回「将来的落位」",
  );
  assert.ok(
    anchored.every((entry) => entry.index <= transcript.length),
    "落位下标不许越界（界面按它插行）",
  );

  // 3) 折算成一行：身份 / 状态 / 动作字段都带过去
  const failed = pendingAsMessage(echo("f1", "failed"));
  assert.strictEqual(failed.role, "user", "回显在对话流里就是一条用户消息（复用 Message）");
  assert.strictEqual(failed.id, pendingRowKey("f1"), "行 id 带 p: 前缀（与 u:/a: 不撞）");
  assert.strictEqual(failed.rpcId, "f1", "行身份 = requestId");
  assert.strictEqual(failed.sendState, "failed");
  assert.strictEqual(failed.sendError, "@sendFailed:boom");
  assert.deepStrictEqual(failed.segments, [], "用户消息的正文不在 segments 里");
  assert.strictEqual(
    pendingAsMessage(echo("s1")).sendState,
    "sending",
    "还没落地的那条是 sending（界面不额外标记）",
  );
  assert.deepStrictEqual(
    Object.keys(pendingAsMessage(echo("s2"))).sort(),
    ["attachments", "id", "role", "rpcId", "segments", "sendState", "text", "ts"],
    "折算出来的用户行没有落点字段（落点连同排队/插话那一档一起删了）",
  );
}
console.log("pendingEcho: 界面侧去重、插入位置与折算 ✓");

// ---------- 八、界面接线：空态让位、行拼装、失败行的两个动作 ----------
{
  const app = readFileSync(join(process.cwd(), "src", "webview", "App.tsx"), "utf8");
  assert.ok(
    /state\.messages\.length === 0 && visibleEchoes\.length === 0 \?/.test(app),
    "空态页要让位给回显：第一条消息发出去那一刻消息流就该出现",
  );
  assert.ok(
    /const messageRows = useMemo\(/.test(app) && /pushMessage\(pendingAsMessage\(echo\), false\)/.test(app),
    "真实消息与回显要在同一处拼装成行序列（两段各写一遍 props 迟早漂）",
  );
  assert.ok(
    /pendingPlacement\(state\.messages, visibleEchoes\)/.test(app),
    "账本里那几条都参与行拼装（它们全是「已经发出去」的；排队区那几条压根不在账本里）",
  );
  const message = readFileSync(
    join(process.cwd(), "src", "webview", "components", "Message.tsx"),
    "utf8",
  );
  assert.ok(
    /message\.sendState === "failed" \? message\.rpcId : undefined/.test(message) &&
      /post\(\{ type: "resendPending", requestId: echoRequestId \}\)/.test(message) &&
      /post\(\{ type: "retractPending", requestId: echoRequestId \}\)/.test(message),
    "失败那一行要给出「重发 / 撤回」两个动作，并且真的发得出去（凭 rpcId 指认，不许发空身份）",
  );
  assert.ok(
    /resolveText\(message\.sendError, texts\)/.test(message) &&
      /className="msg-failed-reason"/.test(message),
    "失败原因要按当前语言解析后写在操作行里",
  );
  assert.ok(
    !/sendState === "queued"/.test(message),
    "排队那几条不在对话流里（它们在排队区，三枚队列动作由那里给），别在消息行上再抄一份",
  );
  assert.ok(
    !/transcriptEchoes/.test(app) && !/transcriptEchoes/.test(message),
    "界面侧不再有「哪些回显进对话流」这一档判据（账本里只有已发出的那一类）",
  );
  const composer = readFileSync(
    join(process.cwd(), "src", "webview", "components", "Composer.tsx"),
    "utf8",
  );
  assert.ok(
    !/pendingMessages|pendingDockItems|pendingRows/.test(composer),
    "排队区与改动前完全一样：只画服务端给的队列项，不吃乐观回显",
  );
}
console.log("pendingEcho: App / Message / Composer 的接线 ✓");
