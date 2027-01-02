/**
 * 验证两个界面缺陷的宿主侧成因：
 *
 * A. **思考完毕后鲸鱼仍发光（蓝）**：`.icon-glow` 只在 `segment.streaming === true`
 *    时渲染，所以「思考结束还发蓝光」意味着某个 thinking 段落的 `streaming`
 *    没有被清掉——大概率是流式叠加层没被 durable 消息正确替换。
 *
 * B. **用户消息没有置顶在本轮顶部**：`user/message` 到达时若本轮助手消息**已经有
 *    段落**（流式正文可能先落盘），旧逻辑就退化成「追加到末尾」，于是用户消息
 *    跑到了助手输出下面。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SessionAdapter } from "../src/dsh/adapter";
import { expandAssistantStream } from "../src/dsh/assistantStream";
import type { MessageView, Segment } from "../src/shared/chat";
import type { HostToWebview } from "../src/shared/ipc";
import { readingTarget } from "../src/shared/readingTarget";

/**
 * 收集帧并维护一份消息快照，模拟 webview 的状态归约。
 *
 * 关键：帧要**深拷贝**再应用。真实链路上宿主与 webview 之间隔着
 * `postMessage` 的结构化克隆；若这里共享引用，适配器对 `message.segments`
 * 的原地修改会与快照重复叠加，测出假阳性。
 */
function harness() {
  const messages: MessageView[] = [];
  /** 收下 patch 帧（`running` / `hasMoreHistory` 这类状态面）：按顺序记，供断言查。 */
  const patches: Record<string, unknown>[] = [];
  /** 传输快照：与真实 IPC 一样深拷贝，避免后续原地更新污染已发出的帧。 */
  const frames: HostToWebview[] = [];
  const adapter = new SessionAdapter((original) => {
    const frame = structuredClone(original);
    frames.push(frame);
    switch (frame.type) {
      case "messages/reset":
        messages.length = 0;
        messages.push(...frame.messages);
        break;
      case "patch":
        patches.push(frame.patch as Record<string, unknown>);
        break;
      case "message/upsert": {
        const index = messages.findIndex((m) => m.id === frame.message.id);
        if (index < 0) messages.push(frame.message);
        else messages[index] = frame.message;
        break;
      }
      case "message/append": {
        const target = messages.find((m) => m.id === frame.messageId);
        if (target) target.segments = [...target.segments, frame.segment];
        break;
      }
      case "message/segment": {
        const target = messages.find((m) => m.id === frame.messageId);
        if (target) {
          target.segments = target.segments.map((s) => (s.id === frame.segment.id ? frame.segment : s));
        }
        break;
      }
      case "message/delta": {
        const target = messages.find((m) => m.id === frame.messageId);
        const seg = target?.segments.find((s) => s.id === frame.segmentId);
        if (seg && (seg.kind === "text" || seg.kind === "thinking")) {
          seg.text += frame.delta;
        }
        break;
      }
      default:
        break;
    }
  });
  return { adapter, messages, patches, frames };
}

const thinkingSegments = (messages: MessageView[]): Extract<Segment, { kind: "thinking" }>[] =>
  messages.flatMap((m) => m.segments.filter((s): s is Extract<Segment, { kind: "thinking" }> => s.kind === "thinking"));

const toolSegments = (messages: MessageView[]): Extract<Segment, { kind: "tool" }>[] =>
  messages.flatMap((m) => m.segments.filter((s): s is Extract<Segment, { kind: "tool" }> => s.kind === "tool"));

function streamToolDelta(
  adapter: SessionAdapter,
  attemptId: string,
  frameIndex: number,
  id: string,
  name: string | undefined,
  argumentsDelta: string,
  time: number,
): void {
  adapter.applyAssistantStream({
    type: "chunk",
    attemptId,
    revision: 1,
    index: frameIndex,
    time,
    chunk: {
      type: "tool-call-delta",
      index: 0,
      id,
      ...(name === undefined ? {} : { name }),
      argumentsDelta,
    },
  });
}

// ---------- A0. 助手消息里的图片块不能被静默丢弃 ----------
//
// 契约里 `assistant/message` 的 `content` 是完整的内容块联合
// （`text | reasoning | image | file | tool-call | tool-result`）。适配器此前只折叠
// text/reasoning，**image 块整块消失**——模型给你看一张图，界面上什么都没有。
// 句柄是不透明 id，要经 `loadImages`（控制器注入，做 `session/attachment` 的 RPC）
// 换成 data URL，所以这里桩掉回调、验证「先挂段、字节到了覆盖」这条链。
{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.loadImages = (refs, done) => {
    assert.strictEqual(refs.length, 1, "一个 image 块应当换成一个句柄");
    assert.strictEqual(refs[0].attachmentId, "att-1", "句柄 id 要原样带过去");
    done(["data:image/png;base64,AAAA"]);
  };
  adapter.applyEvent({
    type: "assistant/message",
    seq: 1,
    time: t,
    data: {
      turn: 1,
      step: 0,
      message: {
        id: "m1",
        role: "assistant",
        content: [
          { type: "text", text: "这是截图：" },
          { type: "image", attachment: { attachmentId: "att-1", mediaType: "image/png" } },
        ],
      },
    },
  });
  const images = messages.flatMap((m) =>
    m.segments.filter((s): s is Extract<Segment, { kind: "images" }> => s.kind === "images"),
  );
  assert.strictEqual(images.length, 1, "image 块必须折成一个 images 段（此前被整块丢掉）");
  assert.deepStrictEqual(
    images[0].images,
    ["data:image/png;base64,AAAA"],
    "字节到达后要覆盖到同一个段上（界面据此显示图）",
  );
  assert.ok(
    messages.some((m) => m.segments.some((s) => s.kind === "text" && s.text === "这是截图：")),
    "同一帧里的文本块照常保留，不能被图片挤掉",
  );

  // 拿不到 loadImages（子代理转录那类没有网络客户端的适配器）时不挂空段：
  // 一个永远空着的图库位比不显示更让人困惑
  const bare = harness();
  bare.adapter.applyEvent({
    type: "assistant/message",
    seq: 1,
    time: t,
    data: {
      turn: 1,
      step: 0,
      message: { id: "m1", role: "assistant", content: [{ type: "image", attachment: { attachmentId: "att-2" } }] },
    },
  });
  assert.strictEqual(
    bare.messages.flatMap((m) => m.segments).filter((s) => s.kind === "images").length,
    0,
    "没有 loadImages 时不挂空段",
  );
}
console.log("thinkingStream: 助手图片块折成 images 段（不再静默丢弃） ✓");

// ---------- A0c. 认不出的内容块留一条 JSON 记录（官方 default 分支） ----------
//
// 官方渲染链对认不出的块走 default：`JsonBlock` + 「未知内容块」。此前适配器只认
// text/reasoning/image，其余块**整块消失**——`file` 块就是其中之一（官方也没给它
// 专属分支，所以它同样落在这条默认路径上）。
{
  const { adapter, messages } = harness();
  adapter.applyEvent({
    type: "assistant/message",
    seq: 1,
    time: Date.now(),
    data: {
      turn: 1,
      step: 0,
      message: {
        id: "m1",
        role: "assistant",
        content: [
          { type: "text", text: "看这个文件：" },
          { type: "file", attachment: { attachmentId: "att-9", name: "report.pdf", bytes: 1024 } },
        ],
      },
    },
  } as never);
  const unknown = messages
    .flatMap((m) => m.segments)
    .filter((s): s is Extract<Segment, { kind: "unknown" }> => s.kind === "unknown");
  assert.strictEqual(unknown.length, 1, "认不出的块必须留一条记录，不能整块消失");
  assert.strictEqual(unknown[0].type, "file", "记录里要写清块类型");
  assert.ok(
    unknown[0].json.includes("report.pdf"),
    "记录里要带上内容（这里是附件的名字），否则这条记录没有信息量",
  );

  // 工具块是**故意**不在这里渲染的（它们各有自己的事件、已经折成工具行）
  const bare = harness();
  bare.adapter.applyEvent({
    type: "assistant/message",
    seq: 1,
    time: Date.now(),
    data: {
      turn: 1,
      step: 0,
      message: {
        id: "m1",
        role: "assistant",
        content: [{ type: "tool-call", id: "c1", name: "read", arguments: "{}" }],
      },
    },
  } as never);
  assert.strictEqual(
    bare.messages.flatMap((m) => m.segments).filter((s) => s.kind === "unknown").length,
    0,
    "tool-call 块不在这里渲染（否则与工具行重复）",
  );
}
console.log("thinkingStream: 认不出的内容块留记录（file 块不再消失） ✓");

// ---------- A0d. 空白正文 / 空白思考块**一条行都不留**（官方 blockIsVisible 口径） ----------
//
// 真实日志里有 `{"type":"reasoning","text":""}`：服务端只回了推理签名、没有思考正文
// （块照样结算，签名要回传给服务端，界面上没有可显示的内容）。本机 456 份日志里
// 407 个空思考块、21 个空正文块。官方对这两类块的可见性判据是 `text.trim() !== ''`
// ——空白即不可见，**连未知块也不是**（未知块只属于认不出的**类型**）。
// 适配器此前把「空白」与「认不出」写成了同一个分支，于是这类块在界面上变成成百条
// 「未知内容块 · reasoning」，而官方一条都不显示。
{
  const { adapter, messages } = harness();
  adapter.applyEvent({
    type: "assistant/message",
    seq: 1,
    time: Date.now(),
    data: {
      turn: 1,
      step: 0,
      message: {
        id: "m1",
        role: "assistant",
        // 顺序刻意打乱：空思考、空正文、真思考、真正文——顺带钉住「空白块不影响顺序」
        content: [
          { type: "reasoning", text: "" },
          { type: "text", text: "   \n  " },
          { type: "reasoning", text: "真思考" },
          { type: "text", text: "真正文" },
        ],
      },
    },
  } as never);
  const segments = messages.flatMap((m) => m.segments);
  assert.strictEqual(
    segments.filter((s) => s.kind === "unknown").length,
    0,
    "空白块不是「认不出的块」，一条未知内容块都不该有",
  );
  assert.deepStrictEqual(
    segments.map((s) => s.kind),
    ["thinking", "text"],
    "空思考 / 空正文各自不留行，非空块照源顺序落位",
  );
  assert.strictEqual(
    (segments[0] as Extract<Segment, { kind: "thinking" }>).text,
    "真思考",
    "思考段取原文，不是判空用的 trim 结果",
  );

  // 同一批块里真有认不出的类型时，它照旧留记录——「空白」与「认不出」不能混为一谈
  const mixed = harness();
  mixed.adapter.applyEvent({
    type: "assistant/message",
    seq: 1,
    time: Date.now(),
    data: {
      turn: 1,
      step: 0,
      message: {
        id: "m1",
        role: "assistant",
        content: [
          { type: "reasoning", text: "" },
          { type: "file", attachment: { attachmentId: "att-9", name: "report.pdf" } },
        ],
      },
    },
  } as never);
  const unknowns = mixed.messages
    .flatMap((m) => m.segments)
    .filter((s): s is Extract<Segment, { kind: "unknown" }> => s.kind === "unknown");
  assert.strictEqual(unknowns.length, 1, "附近的空白块不该把认不出的块一起吞掉");
  assert.strictEqual(unknowns[0].type, "file", "被记下来的仍然是那个认不出的类型");
}
console.log("thinkingStream: 空白的正文 / 思考块不留行，且不吞掉认不出的块 ✓");

// ---------- A0b. 轮尾用时/速度：整轮累加（官方 deriveStats 的口径） ----------
//
// `ranForMs` = turn/end − 本轮开始；`tokensPerSecond` = **各 step 解码窗口与输出
// token 相加**后再除（逐 step 覆盖的 `usage.tokensPerSecond` 只是最后一步的速度，
// 拿来当整轮用会系统性偏差）；`ttftMs` 取**第一步**的首 token 用时。
{
  const { adapter, messages } = harness();
  const t = 1_789_147_200_000;
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  // 首个 token 落在 t+2000（改判据：TTFT = 首个 token − step 开始）
  adapter.applyAssistantStream({
    type: "chunk",
    attemptId: "att1",
    revision: 1,
    index: 0,
    time: t + 2000,
    chunk: { type: "text-delta", index: 0, text: "hi" },
  });
  // durable 消息落在 t+12000：解码窗口 = 10s，输出 100 token → 10 tok/s
  adapter.applyEvent({
    type: "assistant/message",
    seq: 2,
    time: t + 12_000,
    data: {
      turn: 1,
      step: 0,
      usage: { inputTokens: 10, outputTokens: 100, totalTokens: 110 },
      message: { id: "m1", role: "assistant", content: [{ type: "text", text: "hi" }] },
    },
  } as never);
  // 第二个 step：再解码 5s、再输出 50 token → 合计 15s / 150 token → 10 tok/s
  adapter.applyEvent({ type: "step/start", seq: 3, time: t + 20_000, data: { step: 1 } });
  adapter.applyAssistantStream({
    type: "chunk",
    attemptId: "att2",
    revision: 1,
    index: 0,
    time: t + 22_000,
    chunk: { type: "text-delta", index: 0, text: " again" },
  });
  adapter.applyEvent({
    type: "assistant/message",
    seq: 4,
    time: t + 27_000,
    data: {
      turn: 1,
      step: 1,
      usage: { inputTokens: 10, outputTokens: 50, totalTokens: 60 },
      message: { id: "m2", role: "assistant", content: [{ type: "text", text: " again" }] },
    },
  } as never);
  const before = messages.find((m) => m.id === "a:1");
  assert.strictEqual(before?.turnStats, undefined, "轮次没结束就不该有用时/速度（算不出总用时）");

  adapter.applyEvent({ type: "turn/end", seq: 5, time: t + 60_000, data: { turn: 1, reason: { kind: "completed" } } });
  const stats = messages.find((m) => m.id === "a:1")?.turnStats;
  assert.ok(stats, "turn/end 之后必须写入 turnStats");
  assert.strictEqual(stats.ranForMs, 60_000, "总用时 = turn/end − 本轮开始");
  assert.strictEqual(stats.ttftMs, 2000, "TTFT 取**第一步**的首 token 用时");
  assert.strictEqual(
    Math.round(stats.tokensPerSecond ?? 0),
    10,
    `速度要按整轮累加算（150 token / 15s = 10），实际 ${stats.tokensPerSecond}`,
  );
  // 轮尾时钟读的是**答完的时刻**（官方 `TurnTailNodeView` 的 `closing.time` 取自
  // `turn/end`），起点 `ts` 照旧留在消息上供 ranForMs 之类的算术用。
  const ended = messages.find((m) => m.id === "a:1");
  assert.strictEqual(ended?.ts, t, "助手消息的 ts 仍是本轮开始时刻");
  assert.strictEqual(ended?.endedAt, t + 60_000, "轮尾时钟 = turn/end 的时刻（完成时间）");
}
console.log("thinkingStream: 轮尾用时/速度按整轮累加（官方 deriveStats 口径） ✓");

// ---------- A0c. 重载窗口后速度与 TTFT 仍在：从 durable 的 `data.stream` 折出 ----------
//
// 实时累加器（`turnMetrics`）在扩展内存里，重载窗口后随进程消失；这时 `usage` 与
// `data.stream` 是 durable 事件自带的，必须能折出与实时**逐字相同**的数值。
// 判据要与实时一致：首个 `text-delta` / `reasoning-delta` 帧，**空文本也算**。
{
  const t = 1_789_147_200_000;
  const chunks = [
    { time: t + 300, chunk: { type: "reasoning-delta", index: 0, text: "" } },
    { time: t + 900, chunk: { type: "reasoning-delta", index: 0, text: "想一下" } },
    { time: t + 1500, chunk: { type: "text-delta", index: 1, text: "hi" } },
    { time: t + 2200, chunk: { type: "text-delta", index: 1, text: " there" } },
  ];
  /** 按 DSH 的打包规则压成紧凑记录（连续同 index 的 delta 合并进 `dt` / `texts`）。 */
  const pack = () => {
    const records: Record<string, any>[] = [];
    for (const item of chunks) {
      const chunk = item.chunk as { type: string; index: number; text: string };
      const type = chunk.type === "text-delta" ? "text-chunks" : "reasoning-chunks";
      const previous = records.at(-1);
      if (previous && previous.type === type && previous.index === chunk.index) {
        previous.dt.push(item.time - previous.lastTime);
        previous.texts.push(chunk.text);
        previous.lastTime = item.time;
      } else {
        records.push({
          type,
          time0: item.time,
          index: chunk.index,
          dt: [],
          texts: [chunk.text],
          lastTime: item.time,
        });
      }
    }
    return records;
  };
  const run = (withLiveChunks: boolean) => {
    const { adapter, messages } = harness();
    adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
    if (withLiveChunks) {
      adapter.applyAssistantStream({ type: "start", attemptId: "x", revision: 1, turn: 1, step: 0 });
      chunks.forEach((item, index) => {
        adapter.applyAssistantStream({
          type: "chunk",
          attemptId: "x",
          revision: 1,
          index,
          time: item.time,
          chunk: item.chunk,
        } as never);
      });
    }
    adapter.applyEvent({
      type: "assistant/message",
      seq: 2,
      time: t + 9000,
      data: {
        turn: 1,
        step: 0,
        usage: { inputTokens: 5, outputTokens: 200, totalTokens: 205 },
        stream: pack(),
        message: { id: "m", role: "assistant", content: [{ type: "text", text: "hi" }] },
      },
    } as never);
    adapter.applyEvent({
      type: "turn/end",
      seq: 3,
      time: t + 20_000,
      data: { turn: 1, reason: { kind: "completed" } },
    });
    return messages.find((m) => m.role === "assistant")?.turnStats;
  };

  const live = run(true);
  const replayed = run(false);
  assert.deepStrictEqual(replayed, live, "只重放 durable 事件也必须折出与实时逐字相同的用时/速度/TTFT");
  assert.strictEqual(replayed?.ttftMs, 300, "首 token 取**第一个 delta 帧**（空文本也算），与实时同判据");
  assert.ok(replayed?.tokensPerSecond !== undefined, "重载之后速度不能消失");
}
console.log("thinkingStream: 重载后从 durable stream 折出同样的速度与 TTFT ✓");

// ---------- A. 思考时的流式叠加层必须被 durable 消息清掉 ----------

{
  const { adapter, messages } = harness();
  const t = Date.now();

  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  // 思考增量：建立一条 streaming: true 的 live 段落
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att1", revision: 1, index: 0, time: t + 10,
    chunk: { type: "reasoning-delta", index: 0, text: "先看两个文件的初始化路径" },
  });

  const liveDuring = thinkingSegments(messages);
  assert.strictEqual(liveDuring.length, 1, "思考中应有一条 thinking 段落");
  assert.strictEqual(liveDuring[0].streaming, true, "思考中应标记 streaming（界面据此发光）");

  // 持久化的助手消息（含完整 reasoning）：应当替换掉流式叠加层
  adapter.applyEvent({
    type: "assistant/message", seq: 2, time: t + 100,
    data: {
      turn: 1, step: 0,
      message: {
        id: "m1", role: "assistant",
        content: [{ type: "reasoning", text: "先看两个文件的初始化路径，再决定怎么合并。" }],
      },
    },
  });

  const after = thinkingSegments(messages);
  assert.strictEqual(after.length, 1, `durable 替换后应只剩一条 thinking 段落，实际 ${after.length} 条`);
  assert.notStrictEqual(after[0].streaming, true, "思考结束后不能再标记 streaming（否则鲸鱼一直发蓝光）");
  assert.ok(after[0].text.includes("再决定怎么合并"), "应当是 durable 内容");
}
console.log("thinkingStream: durable 消息清掉流式标记 ✓");

// ---------- A3. 流式 → durable：同一个逻辑节点必须保持同一个段 id ----------
//
// 段 id 就是界面上那条节点的 React key。旧实现里叠加层叫 `live:<attempt>:<index>`、
// durable 段叫 `r<seq>:<n>`，durable 一到就是「删掉一条 + 新增一条」：组件被重挂，
// 用户手动展开的节点会自己收回去（用户 2026-09-21 报的正是它，而且只在思考/正文上
// 出现——工具行的段 id 恒为 `tool:<callId>`，从流式到结算都不变，所以看起来像
// 「两类节点行为不同」）。
{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att1", revision: 1, index: 0, time: t + 10,
    chunk: { type: "reasoning-delta", index: 0, text: "先看入口" },
  });
  // 本 step 的工具行由流式帧先建出来（durable 的思考要排在它**前面**）
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att1", revision: 1, index: 1, time: t + 20,
    chunk: { type: "tool-call-delta", index: 1, id: "c1", name: "read", argumentsDelta: '{"file_path":"a.ts"}' },
  });
  const liveId = thinkingSegments(messages)[0]?.id;
  assert.ok(liveId, "流式思考应当先有一条叠加层段落");

  adapter.applyEvent({
    type: "assistant/message", seq: 2, time: t + 100,
    data: {
      turn: 1, step: 0,
      message: { id: "m1", role: "assistant", content: [{ type: "reasoning", text: "先看入口，再收敛端口。" }] },
    },
  });

  const after = thinkingSegments(messages);
  assert.strictEqual(after.length, 1, `durable 替换后仍应只有一条思考段落，实际 ${after.length} 条`);
  assert.strictEqual(
    after[0].id,
    liveId,
    "durable 必须**沿用**叠加层的段 id：换 id = 界面组件重挂 = 用户手动展开的节点自己收回去",
  );
  assert.strictEqual(after[0].text, "先看入口，再收敛端口。", "正文要换成 durable 的权威版本");
  assert.notStrictEqual(after[0].streaming, true, "收掉流式标记（鲸鱼不再发光）");
  const order = messages.find((m) => m.id === "a:1")?.segments.map((s) => s.kind);
  assert.deepStrictEqual(
    order,
    ["thinking", "tool"],
    `就地接管不许打乱顺序：思考仍在本 step 的工具行之前，实际 ${JSON.stringify(order)}`,
  );
}
console.log("thinkingStream: 流式→durable 段 id 稳定（组件不重挂） ✓");

// ---------- A3b. 跨消息段：叠加层留在旧段时不许就地接管 ----------
//
// 运行中插话把轮切成 a:1 / a:1:2 时，叠加层可能留在**旧段**里。就地接管会让 durable
// 内容留在旧段——界面上就是「回答跑到插话上方」。这种必须照旧摘掉、把 durable 段
// 推进当前段。
{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyEvent({
    type: "user/message", seq: 2, time: t + 1,
    data: { id: "u1", role: "user", content: [{ type: "text", text: "第一问" }], source: { kind: "user" } },
  });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att1", revision: 1, index: 0, time: t + 10,
    chunk: { type: "reasoning-delta", index: 0, text: "思考前半" },
  });
  // 运行中插话：轮切到 a:1:2，叠加层留在 a:1
  adapter.applyEvent({
    type: "user/message", seq: 3, time: t + 20,
    data: { id: "u2", role: "user", content: [{ type: "text", text: "【QUEUED】插话" }], source: { kind: "user" } },
  });
  adapter.applyEvent({
    type: "assistant/message", seq: 4, time: t + 100,
    data: {
      turn: 1, step: 0,
      message: { id: "m1", role: "assistant", content: [{ type: "reasoning", text: "完整思考" }] },
    },
  });

  const part1 = messages.find((m) => m.id === "a:1");
  const part2 = messages.find((m) => m.id === "a:1:2");
  assert.ok(
    !part1?.segments.some((s) => s.kind === "thinking"),
    "留在旧段的叠加层必须摘掉——不能两段各留一份",
  );
  assert.ok(
    part2?.segments.some((s) => s.kind === "thinking" && s.text === "完整思考"),
    "durable 思考必须落到当前段（插话下方）",
  );
}
console.log("thinkingStream: 跨段叠加层不就地接管（内容仍落在插话下方） ✓");

// ---------- A3c. durable 里没有对应块 / 迟到的增量：都不许留下第二条段 ----------

{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att1", revision: 1, index: 0, time: t + 10,
    chunk: { type: "reasoning-delta", index: 0, text: "只有流式、durable 里是空白" },
  });
  // durable 的 reasoning 是空白（会被跳过）：叠加层必须摘掉，不能留在流里当半截节点
  adapter.applyEvent({
    type: "assistant/message", seq: 2, time: t + 100,
    data: {
      turn: 1, step: 0,
      message: { id: "m1", role: "assistant", content: [{ type: "reasoning", text: "   " }] },
    },
  });
  assert.strictEqual(thinkingSegments(messages).length, 0, "durable 里没有对应块时叠加层必须摘掉");
}
{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att1", revision: 1, index: 0, time: t + 10,
    chunk: { type: "reasoning-delta", index: 0, text: "流式" },
  });
  adapter.applyEvent({
    type: "assistant/message", seq: 2, time: t + 100,
    data: {
      turn: 1, step: 0,
      message: { id: "m1", role: "assistant", content: [{ type: "reasoning", text: "完整思考" }] },
    },
  });
  // durable 接管之后迟到的增量：绝不能再造一条**同 id** 的段（key 重复 + 半截节点）
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att1", revision: 1, index: 0, time: t + 110,
    chunk: { type: "reasoning-delta", index: 0, text: "（迟到）" },
  });
  const after = thinkingSegments(messages);
  assert.strictEqual(after.length, 1, `迟到增量不许再造段落，实际 ${after.length} 条`);
  assert.strictEqual(after[0].text, "完整思考", "durable 内容才是权威版本");
}
console.log("thinkingStream: 多余/迟到的叠加层不打折（不造重复 id） ✓");

// ---------- A3d. 基线紧凑记录的展开（新增模块的纯函数一侧） ----------
//
// 展开器吃的是**服务端给的值**：打包记录的形状不认识就跳过（不能让一条坏记录带走整份
// 基线），坏掉的间隔按 0 计（少一点时间精度好过丢内容）。这里逐类钉住，别只靠 A4 那条
// 端到端。
{
  const packed = expandAssistantStream([
    // 打包的正文/思考串：第 0 个成员的时刻是 time0，其后按 dt 累加
    { type: "text-chunks", time0: 100, index: 0, dt: [5, 5], texts: ["a", "b", "c"] },
    { type: "reasoning-chunks", time0: 200, index: 1, dt: [7], texts: ["想", "完"] },
    // 打包的工具参数串（name 可选）
    { type: "tool-call-chunks", time0: 300, index: 2, id: "c1", name: "read", dt: [1], args: ["{", "}"] },
    // 原样 chunk（block-end / usage 这类不打包的）
    { type: "chunk", time: 400, chunk: { type: "usage", usage: { inputTokens: 1, outputTokens: 2 } } },
    // 认不出的记录 / 坏形状：跳过，不影响前面已经展开的
    { type: "未来记录", time0: 1, index: 0, texts: ["x"] },
    { type: "text-chunks", time0: "坏的", index: 0, dt: [], texts: ["y"] },
    null,
  ]);
  assert.deepStrictEqual(
    packed.map((item) => [item.time, item.chunk.type]),
    [[100, "text-delta"], [105, "text-delta"], [110, "text-delta"], [200, "reasoning-delta"], [207, "reasoning-delta"], [300, "tool-call-delta"], [301, "tool-call-delta"], [400, "usage"]],
    "打包记录要按原始增量边界逐条展开（时刻按 dt 累加），认不出的记录跳过",
  );
  assert.deepStrictEqual(
    packed[5]!.chunk,
    { type: "tool-call-delta", index: 2, id: "c1", name: "read", argumentsDelta: "{" },
    "工具参数串要还原成 tool-call-delta（含 id / name）",
  );
  assert.deepStrictEqual(expandAssistantStream(undefined), [], "没有基线时是空表，不是异常");
}
console.log("thinkingStream: 基线紧凑记录展开（坏记录跳过） ✓");

// ---------- A3e. tool-call-delta 后续帧按累计参数刷新专用工具的运行期视图 ----------
//
// 流式工具参数是分帧到达的：首帧往往只有 `{`，后面才补全成完整 JSON。
// 后续帧只累加 `input` 会让首帧派生出来的 `extra` / 摘要停在半截，直到 durable
// `tool/call` 才恢复。这里用真实 SessionAdapter 分帧，并检查传输快照与结算。
{
  const { adapter, messages, frames } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  const read = () => {
    const list = toolSegments(messages).filter((segment) => segment.tool.id === "code-1");
    assert.strictEqual(list.length, 1, "同一 callId 只能有一条工具行");
    return list[0]!;
  };

  streamToolDelta(adapter, "att1", 0, "code-1", "cua_run_code", "{", t + 10);
  const first = read();
  const segmentId = first.id;
  const startedAt = first.tool.startedAt;
  assert.strictEqual(first.tool.name, "cua_run_code");
  assert.strictEqual(first.tool.input, "{");
  assert.ok(first.tool.extra && first.tool.extra.kind === "cua_run_code");
  assert.strictEqual(first.tool.extra.body, "{");
  assert.strictEqual(first.tool.extra.description, undefined);

  // 后续帧省略 name（协议可选）：沿用首帧名称，半截参数也继续更新源码原文。
  streamToolDelta(adapter, "att1", 1, "code-1", undefined, '"description":"print output",', t + 20);
  const middle = read();
  assert.strictEqual(middle.id, segmentId);
  assert.strictEqual(middle.tool.startedAt, startedAt);
  assert.strictEqual(middle.tool.input, '{"description":"print output",');
  assert.ok(middle.tool.extra && middle.tool.extra.kind === "cua_run_code");
  assert.strictEqual(middle.tool.extra.body, '{"description":"print output",', "半截 JSON 作为源码原文继续更新");
  assert.strictEqual(middle.tool.extra.description, undefined, "未解析成完整 JSON 前不猜 description");

  streamToolDelta(adapter, "att1", 2, "code-1", "cua_run_code", '"code":"inspect(1)"}', t + 30);
  const fullArgs = '{"description":"print output","code":"inspect(1)"}';
  const live = read();
  assert.strictEqual(live.id, segmentId);
  assert.strictEqual(live.tool.startedAt, startedAt);
  assert.strictEqual(live.tool.input, fullArgs);
  assert.deepStrictEqual(live.tool.extra, {
    kind: "cua_run_code",
    state: "running",
    description: "print output",
    body: "inspect(1)",
    result: [],
  });

  // 传输快照（harness 已 structuredClone）最后一帧就是最新累计参数派生值。
  const segmentFrames = frames.filter((frame) => frame.type === "message/segment");
  const lastFrame = segmentFrames[segmentFrames.length - 1];
  assert.ok(lastFrame && lastFrame.type === "message/segment");
  assert.strictEqual(lastFrame.segment.id, segmentId);
  assert.ok(lastFrame.segment.kind === "tool");
  assert.deepStrictEqual(lastFrame.segment.tool.extra, live.tool.extra);
  assert.strictEqual(lastFrame.segment.tool.input, fullArgs);

  // durable tool/call 重放完整参数：同一节点、同一开始时刻，派生值保持正确。
  adapter.applyEvent({
    type: "tool/call",
    seq: 2,
    time: t + 40,
    data: { turn: 1, step: 0, callId: "code-1", name: "cua_run_code", arguments: fullArgs },
  });
  const durable = read();
  assert.strictEqual(durable.id, segmentId);
  assert.strictEqual(durable.tool.startedAt, startedAt);
  assert.deepStrictEqual(durable.tool.extra, live.tool.extra);

  // 结算：仍是同一节点，状态/结果落到专用视图。
  adapter.applyEvent({
    type: "tool/result",
    seq: 3,
    time: t + 50,
    data: {
      turn: 1,
      step: 0,
      message: {
        id: "r-code-1",
        role: "tool",
        toolCallId: "code-1",
        source: { kind: "tool", callId: "code-1" },
        content: [{ type: "text", text: "printed output" }],
      },
    },
  });
  const settled = read();
  assert.strictEqual(settled.id, segmentId);
  assert.strictEqual(settled.tool.startedAt, startedAt);
  assert.strictEqual(settled.tool.status, "ok");
  assert.ok(settled.tool.extra && settled.tool.extra.kind === "cua_run_code");
  assert.strictEqual(settled.tool.extra.state, "ok");
  assert.strictEqual(settled.tool.extra.description, "print output");
  assert.strictEqual(settled.tool.extra.body, "inspect(1)");
  assert.deepStrictEqual(settled.tool.extra.result, [{ type: "text", text: "printed output" }]);
}
console.log("thinkingStream: tool-call-delta 按累计参数刷新 cua_run_code 源码并保持结算身份 ✓");

{
  // cua / Office：空参数首帧已有 extra（半截视图），后续帧要跟着累计参数重算动作/摘要/路径。
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  const find = (id: string) => {
    const list = toolSegments(messages).filter((segment) => segment.tool.id === id);
    assert.strictEqual(list.length, 1);
    return list[0]!.tool;
  };

  streamToolDelta(adapter, "att1", 0, "cua-1", "cua", "", t + 10);
  const cuaEmpty = find("cua-1");
  assert.ok(cuaEmpty.extra && cuaEmpty.extra.kind === "cua");
  assert.strictEqual(cuaEmpty.extra.argsRaw, "");
  assert.strictEqual(cuaEmpty.extra.action, undefined);
  assert.deepStrictEqual(cuaEmpty.extra.detail, { type: "none" });

  streamToolDelta(adapter, "att1", 1, "cua-1", undefined, '{"method":"pressKey","params":{"key":', t + 20);
  const cuaPartial = find("cua-1");
  assert.ok(cuaPartial.extra && cuaPartial.extra.kind === "cua");
  assert.strictEqual(cuaPartial.extra.argsRaw, '{"method":"pressKey","params":{"key":');
  assert.strictEqual(cuaPartial.extra.action, undefined, "半截 JSON 不猜动作");

  streamToolDelta(adapter, "att1", 2, "cua-1", undefined, '"a"}}', t + 30);
  const cuaFull = find("cua-1");
  assert.ok(cuaFull.extra && cuaFull.extra.kind === "cua");
  assert.strictEqual(cuaFull.extra.action, "pressKey");
  assert.deepStrictEqual(cuaFull.extra.detail, { type: "keys", modifiers: [], key: "a" });
  assert.strictEqual(cuaFull.extra.argsRaw, '{"method":"pressKey","params":{"key":"a"}}');
  assert.deepStrictEqual(cuaFull.extra.result, []);

  streamToolDelta(adapter, "att1", 3, "office-1", "document_convert", "{", t + 40);
  const officePartial = find("office-1");
  assert.ok(officePartial.extra && officePartial.extra.kind === "office");
  assert.strictEqual(officePartial.extra.summary, "");
  assert.strictEqual(officePartial.extra.filePath, undefined);

  streamToolDelta(adapter, "att1", 4, "office-1", undefined, '"input":"/repo/report.docx","format":"pdf"}', t + 50);
  const officeFull = find("office-1");
  assert.ok(officeFull.extra && officeFull.extra.kind === "office");
  assert.strictEqual(officeFull.extra.action, "convert");
  assert.strictEqual(officeFull.extra.summary, "/repo/report.docx → pdf");
  assert.strictEqual(officeFull.extra.filePath, "/repo/report.docx");
}
console.log("thinkingStream: tool-call-delta 刷新 cua 动作与 Office 摘要/路径 ✓");

{
  // present / read_image 的精确名路径，以及首帧没有 name、后续帧才补名称的情况。
  const { adapter, messages, frames } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  const find = (id: string) => {
    const list = toolSegments(messages).filter((segment) => segment.tool.id === id);
    assert.strictEqual(list.length, 1);
    return list[0]!.tool;
  };

  streamToolDelta(adapter, "att1", 0, "present-1", "present", "{", t + 10);
  assert.strictEqual(find("present-1").detail, "{");
  streamToolDelta(adapter, "att1", 1, "present-1", undefined, '"files":[{"path":"out/a.md"},', t + 20);
  assert.strictEqual(find("present-1").detail, '{"files":[{"path":"out/a.md"},', "半截 JSON 原样显示");
  streamToolDelta(adapter, "att1", 2, "present-1", undefined, '{"path":"out/b.pdf"}]}', t + 30);
  const present = find("present-1");
  assert.strictEqual(present.detail, "out/a.md, out/b.pdf");
  assert.strictEqual(present.command, "out/a.md, out/b.pdf");
  assert.strictEqual(present.input, '{"files":[{"path":"out/a.md"},{"path":"out/b.pdf"}]}');

  // 首帧无 name：先落占位名；后续帧带 name 时更新名称并立即按专用工具重算。
  streamToolDelta(adapter, "att1", 3, "late-1", undefined, '{"file_path":', t + 40);
  assert.strictEqual(find("late-1").name, "tool");
  streamToolDelta(adapter, "att1", 4, "late-1", "read_image", '"/repo/shot.png"}', t + 50);
  const late = find("late-1");
  assert.strictEqual(late.name, "read_image");
  assert.strictEqual(late.input, '{"file_path":"/repo/shot.png"}');
  assert.strictEqual(late.detail, "/repo/shot.png");
  assert.strictEqual(late.command, "/repo/shot.png");
  assert.strictEqual(late.filePath, "/repo/shot.png");

  const lastSegmentFrame = frames
    .filter((frame) => frame.type === "message/segment")
    .find((frame) => frame.type === "message/segment" && frame.segment.id === "tool:late-1");
  assert.ok(lastSegmentFrame && lastSegmentFrame.type === "message/segment");
  assert.ok(lastSegmentFrame.segment.kind === "tool");
  assert.strictEqual(lastSegmentFrame.segment.tool.name, "read_image");
  assert.strictEqual(lastSegmentFrame.segment.tool.detail, "/repo/shot.png");
}
console.log("thinkingStream: tool-call-delta 刷新 present/read_image 摘要与迟到名称 ✓");

// web_search 的图片来源和查询都是嵌套参数，必须在 durable 调用前完成行头更新。
{
  const digest = "ab".repeat(32);
  const image = { source: `sha256:${digest}` };
  for (const [args, summary, byImage, lateName] of [
    [{ image }, "", true],
    [{ image: { source: `/attachments/${digest}.webp` } }, "", true, true],
    [{ image, queries: ["at night"] }, "at night", undefined],
    [{ image: { source: "https://images.example.com/a.jpg" } }, "images.example.com", undefined],
    [{ queries: ["red", "blue"], type: "image" }, "red, blue", undefined],
  ] as const) {
    const { adapter, messages } = harness();
    adapter.applyEvent({ type: "turn/start", seq: 1, time: 1, data: { turn: 1 } });
    adapter.applyAssistantStream({ type: "start", attemptId: "search", revision: 1, turn: 1, step: 0 });
    const tool = () => toolSegments(messages)[0]!.tool;
    const raw = JSON.stringify(args);
    streamToolDelta(adapter, "search", 0, "s", lateName ? undefined : "web_search", raw.slice(0, -2), 2);
    assert.ok(!tool().detail && !tool().command, "首帧不能把半截搜图参数当作摘要");
    streamToolDelta(adapter, "search", 1, "s", lateName ? "web_search" : undefined, raw.slice(-2, -1), 3);
    assert.ok(!tool().detail && !tool().command, "嵌套字段闭合仍须等待完整参数");
    streamToolDelta(adapter, "search", 2, "s", undefined, raw.slice(-1), 4);
    assert.strictEqual(tool().input, raw);
    assert.strictEqual(tool().detail, summary);
    assert.strictEqual(tool().command, summary);
    assert.strictEqual(tool().searchByImage, byImage);
    adapter.applyEvent({ type: "tool/call", seq: 2, time: 5, data: {
      name: "web_search", callId: "s", arguments: JSON.stringify({ queries: ["replacement"] }),
    } });
    assert.strictEqual(tool().detail, "replacement");
    assert.strictEqual(tool().searchByImage, undefined, "整体替换参数时清除旧纯图标记");
  }
}
console.log("thinkingStream: 分片搜图不显示原始参数，参数闭合即更新摘要 ✓");

{
  // 长输入（write）的标题摘要按已闭合字段提前更新，但不逐帧重算 diff 等重派生字段，
  // 也不换节点身份。
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  const find = () => {
    const list = toolSegments(messages).filter((segment) => segment.tool.id === "write-1");
    assert.strictEqual(list.length, 1);
    return list[0]!;
  };
  streamToolDelta(adapter, "att1", 0, "write-1", "write", '{"file_path":"src/a.ts","content":"', t + 10);
  const first = find();
  const startedAt = first.tool.startedAt;
  const firstDiff = first.tool.diff;
  streamToolDelta(adapter, "att1", 1, "write-1", undefined, "const a = 1;\\nconst b = 2;", t + 20);
  streamToolDelta(adapter, "att1", 2, "write-1", undefined, '"}', t + 30);
  const last = find();
  assert.strictEqual(last.id, first.id);
  assert.strictEqual(last.tool.id, "write-1");
  assert.strictEqual(last.tool.startedAt, startedAt);
  assert.strictEqual(last.tool.input, '{"file_path":"src/a.ts","content":"const a = 1;\\nconst b = 2;"}');
  assert.strictEqual(last.tool.diff, firstDiff, "write 不逐帧全量重算 diff 预览");
  assert.strictEqual(last.tool.status, "running");
}
console.log("thinkingStream: tool-call-delta 不给 write 逐帧全量重算且保持身份 ✓");

{
  // 标题摘要与打开目标随流式参数补齐：file_path 一闭合就显示路径，不等 durable
  // tool/call；普通工具的摘要字段同理。逐帧只读已闭合的顶层字段，不重新解析整份 JSON。
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  const find = (id: string) => {
    const list = toolSegments(messages).filter((segment) => segment.tool.id === id);
    assert.strictEqual(list.length, 1);
    return list[0]!.tool;
  };

  streamToolDelta(
    adapter, "att1", 0, "edit-1", "edit",
    '{"file_path":"/repo/sr', t + 10,
  );
  assert.notStrictEqual(find("edit-1").detail, "/repo/src/a.ts", "路径字段尚未闭合时不能提前猜");
  streamToolDelta(
    adapter, "att1", 1, "edit-1", undefined,
    'c/a.ts","old_string":"old', t + 20,
  );
  const edit = find("edit-1");
  assert.strictEqual(edit.detail, "/repo/src/a.ts", "edit 的 file_path 闭合后标题先显示路径");
  assert.strictEqual(edit.command, "/repo/src/a.ts", "运行中展开区的完整路径同步更新");
  assert.strictEqual(edit.filePath, "/repo/src/a.ts", "绝对参数在运行中即可作为打开目标");

  streamToolDelta(
    adapter, "att1", 2, "read-1", "read",
    '{"file_path":"src/b.ts","offset":', t + 30,
  );
  const read = find("read-1");
  assert.strictEqual(read.detail, "src/b.ts", "read 的标题同样先显示路径");
  assert.strictEqual(read.filePath, undefined, "运行中的相对路径仍不成为打开目标");

  streamToolDelta(
    adapter, "att1", 3, "write-1", "write",
    '{"file_path":"src/c.ts","content":"const c = 1;', t + 40,
  );
  assert.strictEqual(find("write-1").detail, "src/c.ts", "write 的标题同样先显示路径");

  streamToolDelta(
    adapter, "att1", 4, "img-1", "read_image",
    '{"file_path":"/repo/shot.png","detail":', t + 50,
  );
  const image = find("img-1");
  assert.strictEqual(image.detail, "/repo/shot.png", "read_image 分片流式也先显示路径");
  assert.strictEqual(image.filePath, "/repo/shot.png");

  streamToolDelta(
    adapter, "att1", 5, "bash-1", "bash",
    '{"description":"Run tests","command":"npm', t + 60,
  );
  assert.strictEqual(find("bash-1").detail, "Run tests", "bash 的 description 闭合后标题先显示摘要");

  streamToolDelta(
    adapter, "att1", 6, "grep-1", "grep",
    '{"pattern":"needle","path":"src', t + 70,
  );
  assert.strictEqual(find("grep-1").detail, "needle", "grep 的 pattern 闭合后标题先显示查询");

  streamToolDelta(
    adapter, "att1", 7, "code-1", "run_code",
    '{"description":"Inspect output","code":"console.', t + 80,
  );
  assert.strictEqual(find("code-1").detail, "Inspect output", "run_code 的 description 闭合后标题先显示摘要");

  // 参数补齐后仍不逐帧重算 diff；即使没收到 durable tool/call 就直接结算，
  // settleTool 也会按完整参数补算摘要与 diff。
  streamToolDelta(adapter, "att1", 8, "edit-1", undefined, '","new_string":"new"}', t + 90);
  assert.strictEqual(find("edit-1").diff, undefined, "流式补齐参数不逐帧重算 diff");
  adapter.applyEvent({
    type: "tool/result",
    seq: 2,
    time: t + 100,
    data: {
      message: {
        id: "r-edit-1",
        role: "tool",
        toolCallId: "edit-1",
        source: { kind: "tool", callId: "edit-1" },
        content: [{ type: "text", text: "ok" }],
      },
    },
  });
  const settledEdit = find("edit-1");
  assert.strictEqual(settledEdit.detail, "/repo/src/a.ts");
  assert.ok(settledEdit.diff && settledEdit.diff.length > 0, "直接结算也按完整参数补算 diff");
}
console.log("thinkingStream: tool-call-delta 标题摘要与路径随完整字段提前更新 ✓");

// ---------- A3f. F1 / F6：稳定名流式增量不逐帧解析累计参数，图片读取不抖动 ----------
{
  const originalParse = JSON.parse;
  let tracked = new Set<string>();
  let parses = 0;
  let injectedCalls = 0;
  const injected = function (text: string, reviver?: (this: unknown, key: string, value: unknown) => unknown) {
    injectedCalls += 1;
    if (typeof text === "string" && tracked.has(text)) parses += 1;
    return originalParse.call(JSON, text, reviver);
  } as typeof JSON.parse;
  try {
    JSON.parse = injected;
    // 注入式验证先读回确认生效，再开始计数。
    assert.strictEqual(JSON.parse, injected, "JSON.parse 注入读回生效");
    JSON.parse('"__injection_probe__"');
    assert.strictEqual(injectedCalls, 1, "注入后的 JSON.parse 确实被调用");

    // 1) write：content 在前，32 帧 1 KiB 增量不解析累计参数；file_path 闭合即显示/可打开。
    {
      const { adapter, messages } = harness();
      const t = Date.now();
      adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
      adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
      const find = () => {
        const list = toolSegments(messages).filter((segment) => segment.tool.id === "write-content");
        assert.strictEqual(list.length, 1, "同一 callId 只能有一条工具行");
        return list[0]!;
      };
      let argsRaw = '{"content":"';
      streamToolDelta(adapter, "att1", 0, "write-content", "write", argsRaw, t + 10);
      const firstDetail = find().tool.detail;
      const startedAt = find().tool.startedAt;
      tracked = new Set<string>();
      parses = 0;
      let frame = 1;
      for (let index = 0; index < 32; index += 1) {
        const delta = "x".repeat(1024);
        argsRaw += delta;
        tracked.add(argsRaw);
        streamToolDelta(adapter, "att1", frame++, "write-content", undefined, delta, t + 10 + frame);
      }
      assert.strictEqual(parses, 0, "write 内容在前：首帧之后 32 帧不 JSON.parse 累计参数");
      assert.strictEqual(find().tool.detail, firstDetail, "没有闭合摘要字段时标题不被半截参数覆盖");
      assert.strictEqual(find().tool.input, argsRaw);
      assert.strictEqual(find().tool.startedAt, startedAt, "增量更新不换节点身份");
      const tail = '","file_path":"/repo/big.txt"}';
      argsRaw += tail;
      tracked.add(argsRaw);
      streamToolDelta(adapter, "att1", frame++, "write-content", undefined, tail, t + 100);
      assert.strictEqual(find().tool.detail, "/repo/big.txt", "file_path 闭合后标题显示路径");
      assert.strictEqual(find().tool.command, "/repo/big.txt");
      assert.strictEqual(find().tool.filePath, "/repo/big.txt", "绝对 file_path 闭合即可作为打开目标");
      assert.strictEqual(parses, 0, "file_path 闭合后的末帧也不解析累计参数");
      adapter.applyEvent({
        type: "tool/result",
        seq: 2,
        time: t + 110,
        data: {
          message: {
            id: "r-write-content",
            role: "tool",
            toolCallId: "write-content",
            source: { kind: "tool", callId: "write-content" },
            content: [{ type: "text", text: "ok" }],
          },
        },
      });
      const settled = find().tool;
      assert.strictEqual(settled.status, "ok");
      assert.strictEqual(settled.startedAt, startedAt);
      assert.ok(settled.diff && settled.diff.length > 0, "结算按完整参数补算 diff");
      assert.strictEqual(settled.detail, "/repo/big.txt");
    }

    // 2) write：file_path 在前，file_path 一闭合就显示并给出打开目标，后续增量零解析。
    {
      const { adapter, messages } = harness();
      const t = Date.now();
      adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
      adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
      const find = () => toolSegments(messages).find((segment) => segment.tool.id === "write-path-first")!.tool;
      let argsRaw = '{"file_path":"/repo/a.ts","content":"';
      streamToolDelta(adapter, "att1", 0, "write-path-first", "write", argsRaw, t + 10);
      assert.strictEqual(find().detail, "/repo/a.ts");
      assert.strictEqual(find().filePath, "/repo/a.ts");
      tracked = new Set<string>();
      parses = 0;
      let frame = 1;
      for (let index = 0; index < 32; index += 1) {
        const delta = "y".repeat(1024);
        argsRaw += delta;
        tracked.add(argsRaw);
        streamToolDelta(adapter, "att1", frame++, "write-path-first", undefined, delta, t + 10 + frame);
      }
      assert.strictEqual(parses, 0, "file_path 在前时后续 32 帧零解析");
      assert.strictEqual(find().detail, "/repo/a.ts");
      assert.strictEqual(find().filePath, "/repo/a.ts");
      argsRaw += '"}';
      tracked.add(argsRaw);
      streamToolDelta(adapter, "att1", frame++, "write-path-first", undefined, '"}', t + 100);
      assert.strictEqual(parses, 0, "收尾帧仍直接用已闭合 file_path");
      assert.strictEqual(find().detail, "/repo/a.ts");
    }

    // 3) web_fetch：url 已闭合但整串未完整时只显示 url，不解析累计参数。
    {
      const { adapter, messages } = harness();
      const t = Date.now();
      adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
      adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
      const find = () => toolSegments(messages).find((segment) => segment.tool.id === "web-fetch")!.tool;
      let argsRaw = '{"url":"https://example.com/stream"}';
      streamToolDelta(adapter, "att1", 0, "web-fetch", "web_fetch", argsRaw, t + 10);
      assert.strictEqual(find().detail, "https://example.com/stream");
      assert.strictEqual(find().filePath, undefined, "url 不是工程文件打开目标");
      tracked = new Set<string>();
      parses = 0;
      let frame = 1;
      for (const delta of [',"maxChars":2000', ',"timeoutMs":5000', "}"]) {
        argsRaw += delta;
        tracked.add(argsRaw);
        streamToolDelta(adapter, "att1", frame++, "web-fetch", undefined, delta, t + 10 + frame);
      }
      assert.strictEqual(parses, 0, "web_fetch 后续帧不 JSON.parse 累计参数");
      assert.strictEqual(find().detail, "https://example.com/stream");
      assert.strictEqual(find().filePath, undefined);
    }

    // 4) F6：同一拆帧下普通 read 与 read_image 都保持首帧摘要，file_path 闭合才变路径。
    for (const name of ["read", "read_image"] as const) {
      const { adapter, messages } = harness();
      const t = Date.now();
      adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
      adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
      const id = `image-${name}`;
      const find = () => toolSegments(messages).find((segment) => segment.tool.id === id)!.tool;
      const deltas = ["{", '"file_path":"/tmp/shot', '.png"', "}"];
      let argsRaw = "";
      const seen: (string | undefined)[] = [];
      for (let index = 0; index < deltas.length; index += 1) {
        const delta = deltas[index]!;
        argsRaw += delta;
        if (index === 0) {
          streamToolDelta(adapter, "att1", index, id, name, delta, t + 10 + index);
          tracked = new Set<string>();
          parses = 0;
        } else {
          tracked.add(argsRaw);
          streamToolDelta(adapter, "att1", index, id, undefined, delta, t + 10 + index);
        }
        seen.push(find().detail);
      }
      assert.deepStrictEqual(
        seen,
        ["{", "{", "/tmp/shot.png", "/tmp/shot.png"],
        `${name}：没有闭合字段时不被半截原始 JSON 覆盖，file_path 闭合即显示路径`,
      );
      assert.strictEqual(find().filePath, "/tmp/shot.png");
      assert.strictEqual(parses, 0, `${name} 拆帧流式不 JSON.parse 累计参数`);
    }

    // 5) present：完整前按原文展示（既有口径），只在完整帧解析一次文件名。
    {
      const { adapter, messages } = harness();
      const t = Date.now();
      adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
      adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
      const find = () => toolSegments(messages).find((segment) => segment.tool.id === "present-live")!.tool;
      let argsRaw = "{";
      streamToolDelta(adapter, "att1", 0, "present-live", "present", argsRaw, t + 10);
      tracked = new Set<string>();
      parses = 0;
      const partial = '"files":[{"path":"out/a.md"},';
      argsRaw += partial;
      tracked.add(argsRaw);
      streamToolDelta(adapter, "att1", 1, "present-live", undefined, partial, t + 20);
      assert.strictEqual(find().detail, argsRaw, "present 未完整时按原文展示");
      assert.strictEqual(parses, 0, "present 半截参数不解析");
      const complete = '{"path":"out/b.pdf"}]}';
      argsRaw += complete;
      tracked.add(argsRaw);
      streamToolDelta(adapter, "att1", 2, "present-live", undefined, complete, t + 30);
      assert.strictEqual(find().detail, "out/a.md, out/b.pdf");
      assert.strictEqual(parses, 1, "present 只在完整帧解析一次文件名");
    }

    // 6) path：流式期可显示摘要，但打开目标必须等完整合法 JSON；完整帧只解析一次。
    {
      const { adapter, messages } = harness();
      const t = Date.now();
      adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
      adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
      const find = () => toolSegments(messages).find((segment) => segment.tool.id === "write-via-path")!.tool;
      let argsRaw = '{"path":"/repo/via-path.ts","content":"';
      streamToolDelta(adapter, "att1", 0, "write-via-path", "write", argsRaw, t + 10);
      assert.strictEqual(find().detail, "/repo/via-path.ts", "已闭合 path 可作摘要");
      assert.strictEqual(find().filePath, undefined, "path 未完整时不能提前打开");
      tracked = new Set<string>();
      parses = 0;
      let frame = 1;
      for (let index = 0; index < 32; index += 1) {
        const delta = "z".repeat(1024);
        argsRaw += delta;
        tracked.add(argsRaw);
        streamToolDelta(adapter, "att1", frame++, "write-via-path", undefined, delta, t + 10 + frame);
      }
      assert.strictEqual(parses, 0, "path 已闭合但参数未完整时不解析累计参数");
      assert.strictEqual(find().filePath, undefined, "未完整期间 path 仍不是打开目标");
      argsRaw += '"}';
      tracked.add(argsRaw);
      streamToolDelta(adapter, "att1", frame++, "write-via-path", undefined, '"}', t + 100);
      assert.strictEqual(find().filePath, "/repo/via-path.ts", "完整合法 JSON 的 path 才成为打开目标");
      assert.strictEqual(parses, 1, "path 完整帧只做一次完整解析");
    }
  } finally {
    JSON.parse = originalParse;
  }
}
console.log("thinkingStream: 稳定名流式增量不逐帧解析累计参数、read_image 不抖动、path 只在完整 JSON 打开 ✓");

// ---------- A4. 中途挂上（切走再回来 / 重载窗口）：没有 start 帧，要跟基线认领 attempt ----------
//
// 现场（用户 2026-09-21 报）：生成中离开这个会话，回来时那一轮会「分裂成两条思考
// 节点」——前一条只剩开头的字、还一直显示在跑（实际早已停），后一条才是完整思考；
// 等这一轮跑完再打开会话却一切正常。
//
// 服务端重开 follow 时**不会重发 `start` 帧**：attempt 是进程内累积的，重连基线走
// `snapshot.assistantStream.activeAttempt`（`{attemptId, turn, step, nextIndex, stream}`，
// 官方 Web 客户端就靠它把进行中的块重建成原样，见 `ClientAssistantStream.replace`）。
// 适配器不认这份基线时：叠加层被记成 (turn 0, step 0)，durable 到达时
// `reclaimLiveSegments` 匹配不上 → 叠加层留在原地（`streaming` 永不清、文字只剩挂上
// 之后收到的增量，界面折叠摘要取「最后一行」所以看着只有一个字），而 durable 另推一条。
{
  const { adapter, messages } = harness();
  const t = Date.now();
  // 挂上之前：本轮的 step 0 已结算，step 1 的思考正在流（基线里有 3 个增量）
  adapter.applyFrame({
    type: "snapshot",
    header: { version: 3, id: "s1", createdAt: t },
    cursor: 3,
    hasMore: false,
    projections: { asOfSeq: 3, values: {} },
    records: [
      { type: "event", event: { type: "turn/start", seq: 1, time: t, data: { turn: 1 } } },
      {
        type: "event",
        event: {
          type: "assistant/message", seq: 2, time: t + 10,
          data: { turn: 1, step: 0, message: { id: "m1", role: "assistant", content: [{ type: "text", text: "第一步" }] } },
        },
      },
      { type: "event", event: { type: "step/start", seq: 3, time: t + 20, data: { turn: 1, step: 1 } } },
    ],
    assistantStream: {
      revision: 4,
      activeAttempt: {
        attemptId: "att2", turn: 1, step: 1, nextIndex: 3,
        stream: [{ type: "reasoning-chunks", time0: t + 30, index: 0, dt: [5, 5], texts: ["先看", "入口", "再决定"] }],
      },
    },
  } as never);

  // 之后只有增量帧，**没有 start**——重连后进行中的内容全靠基线
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att2", revision: 4, index: 3, time: t + 50,
    chunk: { type: "reasoning-delta", index: 0, text: "怎么合并。" },
  });

  const during = thinkingSegments(messages);
  assert.strictEqual(during.length, 1, `重连后进行中的思考应只有一条，实际 ${during.length} 条`);
  assert.strictEqual(
    during[0].text,
    "先看入口再决定怎么合并。",
    "基线里的增量要重建成正文（否则节点只剩挂上之后的尾巴，界面上看着只有一个字）",
  );
  assert.strictEqual(during[0].streaming, true, "还在流：标记载荷要保住（界面据此发光/贴底）");

  // durable 结算这一 step：必须**就地接管**那条叠加层
  adapter.applyEvent({
    type: "assistant/message", seq: 4, time: t + 60,
    data: {
      turn: 1, step: 1,
      message: { id: "m2", role: "assistant", content: [{ type: "reasoning", text: "先看入口，再决定怎么合并。" }] },
    },
  });
  const after = thinkingSegments(messages);
  assert.strictEqual(after.length, 1, `durable 结算后不许分裂成两条思考节点，实际 ${after.length} 条`);
  assert.strictEqual(after[0].text, "先看入口，再决定怎么合并。", "正文换成 durable 的权威版本");
  assert.notStrictEqual(after[0].streaming, true, "结算后不能再标记 streaming（否则那条节点看起来一直在跑）");
}
console.log("thinkingStream: 重连基线接管活跃 attempt（不分裂成两条思考） ✓");

// ---------- A4b. 基线里没有活跃 attempt：认不出 turn/step 时也不能分裂 ----------
//
// 服务端的 attempt 累积器在 revision 对不上时会丢掉 activeAttempt，但**增量帧照发**
// （follow 按 ordinal 转发）。这时客户端拿不到任何 turn/step 线索，叠加层只能按
// 「当前消息 + 类型」认领——否则就是同一种分裂。
{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyFrame({
    type: "snapshot",
    header: { version: 3, id: "s1", createdAt: t },
    cursor: 2,
    hasMore: false,
    projections: { asOfSeq: 2, values: {} },
    records: [
      { type: "event", event: { type: "turn/start", seq: 1, time: t, data: { turn: 1 } } },
      { type: "event", event: { type: "step/start", seq: 2, time: t + 5, data: { turn: 1, step: 0 } } },
    ],
    assistantStream: { revision: 0 },
  } as never);
  // 没有基线也没有 start：只能用「当前消息里那条叠加层」认领
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att9", revision: 1, index: 7, time: t + 10,
    chunk: { type: "reasoning-delta", index: 0, text: "半个字的思考" },
  });
  adapter.applyEvent({
    type: "assistant/message", seq: 3, time: t + 20,
    data: {
      turn: 1, step: 0,
      message: { id: "m1", role: "assistant", content: [{ type: "reasoning", text: "完整的思考。" }] },
    },
  });
  const after = thinkingSegments(messages);
  assert.strictEqual(after.length, 1, `没有基线时也不许分裂，实际 ${after.length} 条`);
  assert.notStrictEqual(after[0].streaming, true, "结算后不能还留着 streaming");
  assert.strictEqual(after[0].text, "完整的思考。", "durable 内容才是权威版本");
}
console.log("thinkingStream: 没有基线也能认领叠加层（不分裂） ✓");

// ---------- A4c. 窗口截断了本轮的 turn/start：基线还要把「这一轮在跑」补回来 ----------
//
// 跟随窗口只带最近 N 条时，重放里可能**没有本轮的 `turn/start`**。这时 `currentTurn`
// 是 undefined（内容会挂到幻影轮 `a:0`）、`turnRunning` 与消息的 `streaming` 都是假——
// 界面据前者给不给「停止」、据后者折不折过程段，于是生成中的会话会被画成已结束。
// 唯一能给出这三个事实的就是开帧基线里的活跃 attempt。
{
  const { adapter, messages, patches } = harness();
  const t = Date.now();
  adapter.applyFrame({
    type: "snapshot",
    header: { version: 3, id: "s1", createdAt: t },
    cursor: 40,
    hasMore: true,
    projections: { asOfSeq: 40, values: {} },
    records: [],
    assistantStream: {
      revision: 9,
      activeAttempt: {
        attemptId: "att3", turn: 7, step: 0, nextIndex: 1,
        stream: [{ type: "reasoning-chunks", time0: t + 10, index: 0, dt: [], texts: ["正在长"] }],
      },
    },
  } as never);

  const live = messages.find((m) => m.role === "assistant");
  assert.strictEqual(live?.id, "a:7", `轮号要从基线归位（否则挂到幻影轮 a:0），实际 ${live?.id}`);
  assert.strictEqual(live?.streaming, true, "基线说 attempt 在跑：消息必须仍是 streaming（否则过程段提前折叠）");
  assert.ok(
    live?.segments.some((s) => s.kind === "thinking" && s.text === "正在长"),
    "进行中的思考同样要由基线重建",
  );
  // 「在跑」这件事还要过线（输入区的停止按钮读 `running`）：这一帧由开帧路径显式补发，
  // 值必须取自基线认领**之后**的状态，所以这一条同时钉住了顺序
  assert.ok(patches.some((patch) => patch.running === true), "开帧后补发的 running 必须是 true");
}
console.log("thinkingStream: 基线补回「这一轮在跑」（截断窗口不误判成已结束） ✓");

// ---------- A4d. 截断窗口 + 没有活跃 attempt：认不出就不发 running 假话 ----------
//
// 用户 2026-09-22 报的现场：生成中离开会话（切走会把域整个回收，回来时适配器重建 +
// 新开窗），回来时显示发送按钮、深度求索栏没了，发出去的消息却进了队列。成因是这一窗
// 的两条线索**同时**缺席——服务端此刻在跑工具 / 等审批 / 等子代理，没有活跃 attempt；
// 而跟随开窗只带最近 N 条消息，本轮的 `turn/start` 被截到窗口外。此前这里硬发
// `running: false`，把「认不出」说成了「没在跑」。正确行为是**不发帧**，让宿主保留
// 已有的值（域创建时由会话列表打底、之后由 `api-session/status` 中继纠偏）。
{
  const { adapter, patches } = harness();
  const t = Date.now();
  adapter.applyFrame({
    type: "snapshot",
    header: { version: 3, id: "s1", createdAt: t },
    cursor: 40,
    hasMore: true,
    projections: { asOfSeq: 40, values: {} },
    records: [],
  } as never);
  assert.strictEqual(
    patches.some((patch) => "running" in patch),
    false,
    "截断窗口 + 无活跃 attempt 时不该断言 running（认不出 ≠ 没在跑）",
  );
  assert.strictEqual(adapter.hasOpenTurn(), false, "认不出的窗口不能冒充「这一轮开着」的肯定证据");
  // 窗口里出现本轮的 turn/start 之后，肯定证据才成立（控制器据此拒绝外来的 false）
  adapter.applyEvent({ type: "turn/start", seq: 50, time: t + 1, data: { turn: 9 } });
  assert.strictEqual(adapter.hasOpenTurn(), true, "看到 turn/start 之后就是肯定证据");
}
console.log("thinkingStream: 截断窗口 + 无活跃 attempt 时不发 running ✓");

// ---------- A4e. 截断窗口，但窗口里有本轮的 turn/end：这是结论，必须发 false ----------
//
// 与 A4d 成对：不能因为「窗口被截断」就永远沉默——否则收尾的那一轮会一直显示生成中。
{
  const { adapter, patches } = harness();
  const t = Date.now();
  adapter.applyFrame({
    type: "snapshot",
    header: { version: 3, id: "s1", createdAt: t },
    cursor: 40,
    hasMore: true,
    projections: { asOfSeq: 40, values: {} },
    records: [
      { type: "event", event: { type: "turn/start", seq: 1, time: t, data: { turn: 1 } } },
      {
        type: "event",
        event: { type: "turn/end", seq: 2, time: t + 5, data: { turn: 1, reason: { kind: "completed" } } },
      },
    ],
  } as never);
  assert.strictEqual(
    patches.some((patch) => patch.running === false),
    true,
    "窗口里有 turn/end ⇒ 收尾是**结论**，必须发 false",
  );
}
console.log("thinkingStream: 截断窗口里有 turn/end 时仍发 false ✓");

// ---------- A4f. 完整窗口（没被截断）里没有任何轮次边界：也是结论 ----------
//
// 空会话 / 还没跑过任何一轮：窗口就是全量日志，没有轮次边界说明确实没在跑。
{
  const { adapter, patches } = harness();
  const t = Date.now();
  adapter.applyFrame({
    type: "snapshot",
    header: { version: 3, id: "s1", createdAt: t },
    cursor: 0,
    hasMore: false,
    projections: { asOfSeq: 0, values: {} },
    records: [],
  } as never);
  assert.strictEqual(
    patches.some((patch) => patch.running === false),
    true,
    "窗口没被截断时，没有轮次边界就是「确实没在跑」，必须发 false",
  );
}
console.log("thinkingStream: 完整窗口里没有轮次边界时发 false ✓");

// ---------- A2. turn/end 之后也绝不能残留 streaming ----------

{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att1", revision: 1, turn: 1, step: 0 });
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att1", revision: 1, index: 0, time: t + 10,
    chunk: { type: "reasoning-delta", index: 0, text: "只思考，不产出正文" },
  });
  // 服务端没有回 durable 正文（例如只有思考、随后中止）：仍要收掉发光
  adapter.applyEvent({
    type: "turn/end", seq: 2, time: t + 200,
    data: { turn: 1, reason: { kind: "completed" } },
  });

  const leftover = thinkingSegments(messages).filter((s) => s.streaming === true);
  assert.strictEqual(
    leftover.length,
    0,
    `turn/end 后仍有 ${leftover.length} 条 thinking 段落标记为 streaming（鲸鱼会一直发光）`,
  );
}
console.log("thinkingStream: turn/end 收掉所有 streaming ✓");

// ---------- B. 用户消息必须置顶在本轮顶部 ----------

{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyEvent({
    type: "user/message", seq: 2, time: t + 1,
    data: { id: "u1", role: "user", content: [{ type: "text", text: "第一轮问题" }], source: { kind: "user" } },
  });
  adapter.applyEvent({
    type: "assistant/message", seq: 3, time: t + 50,
    data: { turn: 1, step: 0, message: { id: "m1", role: "assistant", content: [{ type: "text", text: "第一轮回答" }] } },
  });

  // 第二轮：流式正文先于 durable user/message 到达（真实场景里很常见）
  adapter.applyEvent({ type: "turn/start", seq: 4, time: t + 100, data: { turn: 2 } });
  adapter.applyAssistantStream({ type: "start", attemptId: "att2", revision: 1, turn: 2, step: 0 });
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att2", revision: 1, index: 0, time: t + 110,
    chunk: { type: "text-delta", index: 0, text: "第二轮的回答正在流式输出" },
  });
  // 用户消息此刻才到：本轮助手消息已经**有段落**了
  adapter.applyEvent({
    type: "user/message", seq: 5, time: t + 120,
    data: { id: "u2", role: "user", content: [{ type: "text", text: "第二轮问题" }], source: { kind: "user" } },
  });

  const order = messages.map((m) => (m.role === "user" ? `U:${m.text}` : `A:${m.id}`));
  const userIndex = messages.findIndex((m) => m.role === "user" && m.text === "第二轮问题");
  const assistant2Index = messages.findIndex((m) => m.id === "a:2");
  assert.ok(userIndex >= 0, `第二轮用户消息应当存在，实际顺序 ${JSON.stringify(order)}`);
  assert.ok(
    userIndex < assistant2Index,
    `第二轮用户消息必须排在本轮助手消息之前，实际顺序 ${JSON.stringify(order)}`,
  );
}
console.log("thinkingStream: 用户消息置顶本轮 ✓");

// ---------- B2. 多轮：每轮的用户消息都在自己那轮顶部 ----------

{
  const { adapter, messages } = harness();
  const t = Date.now();
  let seq = 1;
  for (let turn = 1; turn <= 3; turn++) {
    adapter.applyEvent({ type: "turn/start", seq: seq++, time: t + turn * 100, data: { turn } });
    adapter.applyAssistantStream({ type: "start", attemptId: `att${turn}`, revision: 1, turn, step: 0 });
    adapter.applyAssistantStream({
      type: "chunk", attemptId: `att${turn}`, revision: 1, index: 0, time: t + turn * 100 + 5,
      chunk: { type: "text-delta", index: 0, text: `回答 ${turn}` },
    });
    adapter.applyEvent({
      type: "user/message", seq: seq++, time: t + turn * 100 + 10,
      data: { id: `u${turn}`, role: "user", content: [{ type: "text", text: `问题 ${turn}` }], source: { kind: "user" } },
    });
  }

  const order = messages.map((m) => (m.role === "user" ? `U${m.text?.slice(-1)}` : `A${m.id.slice(2)}`));
  assert.deepStrictEqual(
    order,
    ["U1", "A1", "U2", "A2", "U3", "A3"],
    `每轮应是「用户消息 → 助手输出」，实际 ${JSON.stringify(order)}`,
  );
}
console.log("thinkingStream: 多轮顺序 ✓");

// ---------- B3. 同轮插话（第二条用户消息）按时间顺序追加，不被抬到顶部 ----------

{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyEvent({
    type: "user/message", seq: 2, time: t + 1,
    data: { id: "u1", role: "user", content: [{ type: "text", text: "本轮提问" }], source: { kind: "user" } },
  });
  adapter.applyEvent({
    type: "assistant/message", seq: 3, time: t + 50,
    data: { turn: 1, step: 0, message: { id: "m1", role: "assistant", content: [{ type: "text", text: "第一步输出" }] } },
  });
  // 运行中插话：同样是 user 来源，但属于本轮的第二条
  adapter.applyEvent({
    type: "user/message", seq: 4, time: t + 60,
    data: { id: "u2", role: "user", content: [{ type: "text", text: "插一句" }], source: { kind: "user" } },
  });

  const order = messages.map((m) => (m.role === "user" ? `U:${m.text}` : `A:${m.id}`));
  assert.deepStrictEqual(
    order,
    ["U:本轮提问", "A:a:1", "U:插一句"],
    `插话应按时间顺序追加，不该被抬到本轮顶部，实际 ${JSON.stringify(order)}`,
  );
}
console.log("thinkingStream: 同轮插话按时间顺延 ✓");

// ---------- B5. 队列消息被 splice 进**运行中的同一轮**：切开轮次，后续生成在插话下方 ----------
//
// 用户 2026-09-14 报告（会话日志实锤，见 scripts/queueLogInspect.ts）：服务端经
// agent/inbox 把运行中提交的消息直接注入同一轮（user/message 落在 turn/end 之前
// 几十分钟），该轮的后续回答全部进同一条助手消息——旧折叠把插话追加到末尾后，
// 生成继续压在插话上方（「生成内容在其上方继续生成」）。修复 = 在插话处把轮切
// 成多段（a:1 → a:1:2），后续生成进下一段。

{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyEvent({
    type: "user/message", seq: 2, time: t + 1,
    data: { id: "u1", role: "user", content: [{ type: "text", text: "第一问" }], source: { kind: "user" } },
  });
  adapter.applyEvent({
    type: "assistant/message", seq: 3, time: t + 50,
    data: { turn: 1, step: 0, message: { id: "m1", role: "assistant", content: [{ type: "text", text: "第一答" }] } },
  });
  // 队列项被 splice 进还在跑的 turn 1（同一条 user 来源消息，本轮第二条）
  adapter.applyEvent({
    type: "user/message", seq: 4, time: t + 60,
    data: { id: "u2", role: "user", content: [{ type: "text", text: "【QUEUED】排队的问题" }], source: { kind: "user" } },
  });
  // 同一轮的后续生成改走流式（step 1）：必须落在插话**下方**的新段 a:1:2
  adapter.applyAssistantStream({ type: "start", attemptId: "att2", revision: 1, turn: 1, step: 1 });
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "att2", revision: 1, index: 0, time: t + 70,
    chunk: { type: "text-delta", index: 0, text: "对插话的回答" },
  });

  const order = messages.map((m) => (m.role === "user" ? `U:${m.text}` : `A:${m.id}`));
  assert.deepStrictEqual(
    order,
    ["U:第一问", "A:a:1", "U:【QUEUED】排队的问题", "A:a:1:2"],
    `插话后同轮的后续生成要进新段（插话下方），实际 ${JSON.stringify(order)}`,
  );
  const part2 = messages.find((m) => m.id === "a:1:2");
  const liveText = part2?.segments.find((s) => s.id === "live:att2:0");
  assert.ok(
    liveText && liveText.kind === "text" && liveText.text === "对插话的回答" && liveText.streaming,
    "切分后流式增量要进新段 a:1:2",
  );

  // durable 内容到达：替换掉叠加层，仍在新段里
  adapter.applyEvent({
    type: "assistant/message", seq: 5, time: t + 100,
    data: { turn: 1, step: 1, message: { id: "m2", role: "assistant", content: [{ type: "text", text: "对插话的回答（完整）" }] } },
  });
  const afterDurable = messages.find((m) => m.id === "a:1:2");
  assert.ok(
    afterDurable?.segments.some((s) => s.kind === "text" && s.text === "对插话的回答（完整）"),
    "durable 替换要落回同一段（跨段清叠加层）",
  );
  // 第一段原样保留
  const part1 = messages.find((m) => m.id === "a:1");
  assert.ok(part1?.segments.some((s) => s.kind === "text" && s.text === "第一答"), "切分前的内容留在第一段");
  assert.strictEqual(
    part1?.endedAt,
    t + 60,
    "被插话切断的那一段，完成时刻 = 插话落盘的时刻（轮尾时钟读它）",
  );

  // 轮次收场：**各段各自的**完成时刻——新段记轮次结束，旧段不被覆盖
  adapter.applyEvent({ type: "turn/end", seq: 6, time: t + 200, data: { turn: 1, reason: { kind: "completed" } } });
  assert.strictEqual(
    messages.find((m) => m.id === "a:1:2")?.endedAt,
    t + 200,
    "最后一段的完成时刻 = turn/end",
  );
  assert.strictEqual(
    messages.find((m) => m.id === "a:1")?.endedAt,
    t + 60,
    "已经收过尾的旧段不被轮次结束覆盖（它确实早就答完了）",
  );
}
console.log("thinkingStream: 运行中插话切开轮次（生成进插话下方） ✓");

// ---------- B4. 重复事件（重连重放）不产生重复的用户消息 ----------

{
  const { adapter, messages } = harness();
  const t = Date.now();
  const userEvent = {
    type: "user/message", seq: 2, time: t + 1,
    data: { id: "u1", role: "user", content: [{ type: "text", text: "只发一次" }], source: { kind: "user" } },
  };
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyEvent(structuredClone(userEvent));
  adapter.applyEvent(structuredClone(userEvent)); // 同一 seq 再来一次

  const users = messages.filter((m) => m.role === "user");
  assert.strictEqual(users.length, 1, `重复事件不该产生 ${users.length} 条用户消息`);
}
console.log("thinkingStream: 重复事件去重 ✓");

// ---------- C. 本轮关闭时为未结算的工具调用合成中断结果 ----------
//
// 官方语义（`projectBlock` + `interruption(context)`）：只要 step/turn **已关闭**，
// 所有还没结算的调用都会在视图投影阶段被合成一个 `error.code === 'interrupted'`
// 的结果，界面渲染成 stopped（警告色）。不这么做的话，这些行永远停在「运行中」，
// 看起来像任务卡死（docs/design-messages.md）。
//
// 关键：**不按收场原因分支**。官方只看「turn 是否关闭」，所以正常完成但调用没收尾
// 的情形同样要合成（结果被截断、连接抖动都会造成它）。
{
  const tools = (messages: MessageView[]) =>
    messages.flatMap((m) =>
      m.segments.filter((s): s is Extract<Segment, { kind: "tool" }> => s.kind === "tool"),
    );

  for (const reason of [{ kind: "aborted" }, { kind: "completed" }, { kind: "max-tokens" }, { kind: "error" }]) {
    const { adapter, messages } = harness();
    const t = Date.now();
    adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
    adapter.applyEvent({
      type: "tool/call", seq: 2, time: t + 1,
      data: { callId: `c-${reason.kind}`, name: "read", arguments: '{"file_path":"a.ts"}' },
    });
    // 故意**不发** tool/result —— 模拟这一轮结束时调用还没收尾
    adapter.applyEvent({ type: "turn/end", seq: 3, time: t + 2, data: { turn: 1, reason } });

    const list = tools(messages);
    assert.strictEqual(list.length, 1, `${reason.kind}: 应当有一条工具行`);
    assert.strictEqual(
      list[0].tool.status,
      "stopped",
      `${reason.kind}: 未结算的调用必须收成 stopped，而不是永远停在 ${list[0].tool.status}`,
    );
    assert.ok(list[0].tool.endedAt, `${reason.kind}: 合成结果要带上结束时间（否则计时器还在跳）`);
  }
}
console.log("thinkingStream: 本轮关闭后未结算的工具行收成 stopped（不按收场原因分支） ✓");

// ---------- C1b. 被中断的一轮在界面上不是「红色报错」 ----------
//
// `assistant/message` 的 `interrupted` 标记走 `message.error` 这个槽位，但语义是
// 「用户按了 ESC」而不是失败。官方把它画成冻结正文末尾一枚 tertiary 色的小胶囊
// 「已停止」；与「工具行的 stopped 用警告色」是同一口径。渲染侧必须把
// `@interrupted` 与非中断的错误区分开，否则按一次 ESC 看起来像出了事故。
{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyEvent({
    type: "user/message",
    seq: 2,
    time: t + 1,
    data: { id: "u1", role: "user", content: [{ type: "text", text: "问" }], source: { kind: "user" } },
  });
  adapter.applyEvent({
    type: "assistant/message",
    seq: 3,
    time: t + 2,
    data: {
      turn: 1,
      step: 0,
      interrupted: true,
      message: { id: "m1", role: "assistant", content: [{ type: "text", text: "答到一半" }] },
    },
  });
  const marked = messages.find((m) => m.error === "@interrupted");
  assert.ok(marked, "interrupted 标记要落到 message.error（语言中立的 key）");

  const source = readFileSync(join(process.cwd(), "src", "webview", "components", "Message.tsx"), "utf8");
  assert.ok(
    /level=\{message\.error === "@interrupted" \? "info" : "error"\}/.test(source),
    "@interrupted 必须按 info（弱化）渲染，不能与真失败一样染红",
  );
}
console.log("thinkingStream: 中断不画成红色报错（与官方 tertiary 胶囊同口径） ✓");

// ---------- C2. 已结算的调用不被合成覆盖 ----------

{
  const { adapter, messages } = harness();
  const t = Date.now();
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyEvent({
    type: "tool/call", seq: 2, time: t + 1,
    data: { callId: "c1", name: "read", arguments: '{"file_path":"a.ts"}' },
  });
  adapter.applyEvent({
    type: "tool/result", seq: 3, time: t + 2,
    data: { message: { source: { callId: "c1" }, content: [{ type: "text", text: "文件内容" }] } },
  });
  adapter.applyEvent({ type: "turn/end", seq: 4, time: t + 3, data: { turn: 1, reason: { kind: "aborted" } } });

  const tool = messages
    .flatMap((m) => m.segments)
    .find((s): s is Extract<Segment, { kind: "tool" }> => s.kind === "tool");
  assert.strictEqual(tool?.tool.status, "ok", "已经拿到结果的调用不该被改写成 stopped");
  assert.strictEqual(tool?.tool.output, "文件内容", "结果文本要保住");
}
console.log("thinkingStream: 已结算的调用不被中断合成覆盖 ✓");

// 朗读的是最后一条有可见正文的 durable 助手消息，不是轮内任一可朗读消息。
for (const persisted of [false, true]) {
  const { adapter, messages } = harness();
  const t = Date.now();
  const reply = () => {
    const message = messages.find((m) => m.role === "assistant");
    assert.ok(message);
    return message;
  };
  adapter.applyEvent({ type: "turn/start", seq: 1, time: t, data: { turn: 1 } });
  adapter.applyEvent({ type: "step/start", seq: 2, time: t, data: { turn: 1, step: 0 } });
  adapter.applyEvent({
    type: "assistant/message", seq: 3, time: t + 1, data: { turn: 1, step: 0,
      message: { id: "durable-earlier", role: "assistant", content: [{ type: "text", text: "Earlier reply" }] } },
  });
  adapter.applyEvent({ type: "step/start", seq: 4, time: t + 2, data: { turn: 1, step: 1 } });
  adapter.applyAssistantStream({
    type: "chunk", attemptId: "tail", revision: 1, index: 0, time: t + 3,
    chunk: { type: "text-delta", index: 0, text: "Final reply" },
  });
  const streamingId = reply().segments.at(-1)?.id;
  assert.equal(readingTarget(reply()), undefined, "运行中无朗读目标");
  if (persisted) adapter.applyEvent({
    type: "assistant/message", seq: 5, time: t + 4, data: { turn: 1, step: 1,
      message: { id: "durable-tail", role: "assistant", content: [
        null, { type: "text" }, { type: "text", text: 42 }, { type: "reasoning", text: false },
        { type: "text", text: "Final reply" }, { type: "text", text: " with another block" },
      ] } },
  } as never);
  adapter.applyEvent({ type: "turn/end", seq: 6, time: t + 5, data: { turn: 1, reason: { kind: "aborted" } } });
  const text = reply().segments.filter((segment) => segment.kind === "text");
  assert.equal(text[1]?.id, streamingId, "持久化替换保留流式段的视图 ID");
  assert.deepEqual(text.map((s) => s.text), persisted ? ["Earlier reply", "Final reply", " with another block"] : ["Earlier reply", "Final reply"]);
  assert.deepEqual(text.map((s) => s.readingMessageId), persisted ? ["durable-earlier", "durable-tail", "durable-tail"] : ["durable-earlier", undefined]);
  assert.equal(readingTarget(reply()), persisted ? "durable-tail" : undefined, "冻结的正文不允许回退朗读更早的正文");
}
console.log("thinkingStream: 仅朗读最后一条可见持久化正文，容忍畸形内容块 ✓");

console.log("\nthinkingStream: all assertions passed");
