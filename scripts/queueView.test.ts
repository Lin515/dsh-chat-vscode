/**
 * 离线验证队列项的视图映射（`inbox` 投影 → `QueuedMessageView`）。
 *
 * 覆盖两件事：
 * 1. **折算规则**：当前服务端的 `inbox` 投影（`{'next-turn','next-step'}`）折成待发
 *    列表；顺序是排队在前、插话在后（宿主「ESC 中止并把队首发出去」按这个顺序重发）。
 *    2026-09-09 之前的 `SessionQueuedItem[]` 旧通道已按兼容期限删除，见
 *    `docs/dsh-compat.md`。
 * 2. 必须优先用客户端存的原始输入：提交给服务端的正文已经把文件/目录上下文
 *    内联进去了，直接回填会把那一大坨倒回输入框。这是「重新编辑」的正确性基础。
 *
 * 运行：npm run test
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { queueItemsFromInbox, type QueuedItemEntry } from "../src/dsh/queueView";
import { queueIdsFromControlFrame } from "./queueProbeFrame";

const originText = "把这两个文件的启动逻辑合并到一个入口";
const wireText = "文件 src/server/index.ts 的内容：\n```\n...\n```\n\n" + originText;

const inboxFixture = {
  "next-turn": [
    { id: "q1", content: [{ type: "text", text: wireText }], source: { kind: "user", rpcId: "rpc-1" } },
    { id: "q2", content: [{ type: "text", text: "第二条" }], source: { kind: "user" } },
  ],
  "next-step": [
    { id: "s1", content: [{ type: "text", text: "插一句" }], source: { kind: "user", rpcId: "rpc-s" } },
  ],
};
/** 有本地提交记录时的 origin 解析器（只有 q1 认识）。 */
const originOf = (rpcId: string | undefined) =>
  rpcId === "rpc-1"
    ? { text: originText, draft: originText, attachments: [{ id: "a" }, { id: "b" }] }
    : undefined;

const brief = (entries: QueuedItemEntry[]) =>
  entries.map((entry) => ({
    id: entry.view.id,
    placement: entry.view.placement,
    text: entry.view.text,
    rpcId: entry.view.rpcId,
    attachments: entry.view.attachments,
    hasMedia: entry.view.hasMedia,
    content: entry.content,
  }));

// 两个耗 token 探针只共享纯解码器，离线测试不加载探针入口。
{
  const read = (frame: unknown) => queueIdsFromControlFrame(frame, "s");
  const legacy = { type: "projection", sessionId: "s", key: "inbox", value: inboxFixture };
  const ids = ["q1", "q2", "s1"];
  assert.deepStrictEqual(read({ type: "baseline", value: { projections: { s: { values: { inbox: inboxFixture } } } } }), ids);
  assert.deepStrictEqual(read(legacy), ids);
  const changes = [null, { key: "title", val: "标题" }, { key: "inbox", val: inboxFixture }];
  assert.deepStrictEqual(read({ type: "projection", sessionId: "s", changes }), ids);
  assert.strictEqual(read({ ...legacy, sessionId: "other", changes }), undefined);
  for (const invalid of [[], null, [{ key: "title", val: "" }], [{ key: "inbox" }]]) {
    assert.strictEqual(read({ ...legacy, changes: invalid }), undefined, "新字段存在就不回读旧值");
  }
  assert.deepStrictEqual(read({ ...legacy, changes: [{ key: "inbox", val: { "next-turn": [] } }] }), []);
}

// ---------- 1. 折算结果与顺序 ----------
{
  const fromInbox = brief(queueItemsFromInbox(inboxFixture, originOf));
  assert.strictEqual(fromInbox.length, 3, "三条都要在");
  assert.deepStrictEqual(
    fromInbox.map((entry) => entry.id),
    ["q1", "q2", "s1"],
    "顺序 = 排队在前、插话在后（宿主 ESC 重发按这个顺序，不许改）",
  );
  assert.strictEqual(fromInbox[0].text, originText, "必须用原始输入，而不是含内联上下文的线上文本");
  assert.strictEqual(fromInbox[0].attachments, 2);
  assert.strictEqual(fromInbox[0].rpcId, "rpc-1");
  assert.strictEqual(fromInbox[0].placement, "queued");
  assert.strictEqual(fromInbox[2].placement, "steering");
  assert.strictEqual(fromInbox[2].text, "插一句");
}
console.log("queueView: 排队在前、插话在后，原始输入优先 ✓");

// ---------- 2. 没有原始记录（扩展重载过）：退回线上文本 ----------
{
  const entries = brief(queueItemsFromInbox(inboxFixture, () => undefined));
  assert.strictEqual(entries[0].text, wireText, "取不到原始输入时至少有线上文本可编辑");
  assert.strictEqual(entries[0].attachments, undefined, "没有原始记录就没有附件数量");
}
console.log("queueView: 无原始记录 → 退回线上文本 ✓");

// ---------- 3. `next-step` 里插件注入的环境上下文不下发 ----------
{
  const views = brief(
    queueItemsFromInbox({
      "next-turn": [],
      "next-step": [
        { id: "c1", content: [{ type: "text", text: "MCP 服务器状态" }], source: { kind: "plugin" } },
        { id: "c2", content: [{ type: "text", text: "没有 source" }] },
        { id: "s2", content: [{ type: "text", text: "真的插话" }], source: { kind: "user" } },
      ],
    }),
  );
  assert.deepStrictEqual(views.map((entry) => entry.id), ["s2"], "只有 user source 的插话算用户消息");
  assert.strictEqual(views[0].placement, "steering");
}
console.log("queueView: 环境上下文被过滤 ✓");

// ---------- 4. 纯附件 / 多文本块 ----------
{
  const mediaOnly = queueItemsFromInbox({
    "next-turn": [{ id: "q5", content: [{ type: "image", attachment: { attachmentId: "x" } }], source: { kind: "user" } }],
  });
  assert.strictEqual(mediaOnly[0].view.text, "", "没有文本时 text 为空");
  assert.strictEqual(mediaOnly[0].view.hasMedia, true, "有图片块 → hasMedia（界面用「附件」占位）");

  const multi = queueItemsFromInbox({
    "next-turn": [
      { id: "q6", content: [{ type: "text", text: "第一段" }, { type: "text", text: "第二段" }], source: { kind: "user" } },
    ],
  });
  assert.strictEqual(multi[0].view.text, "第一段\n第二段", "多个文本块按顺序拼接");
}
console.log("queueView: 纯附件与多文本块 ✓");

// ---------- 5. 非法输入不崩（服务端形状改动的第一道防线） ----------
{
  assert.deepStrictEqual(queueItemsFromInbox(undefined), []);
  assert.deepStrictEqual(queueItemsFromInbox(null), []);
  assert.deepStrictEqual(queueItemsFromInbox({}), []);
  assert.deepStrictEqual(queueItemsFromInbox({ "next-turn": "not-an-array" }), [], "不是数组当空");
  assert.deepStrictEqual(queueItemsFromInbox({ "next-turn": [null, {}, { content: [] }] }), [], "没有 id 的项跳过");
  assert.deepStrictEqual(queueItemsFromInbox({ "next-turn": [{ id: "", content: [] }] }), [], "空 id 跳过");
  assert.deepStrictEqual(queueItemsFromInbox({ "next-turn": [{ id: 42, content: [] }] }), [], "非字符串 id 跳过");

  // content 不是数组：条目仍在（id 有效），文本为空、不带媒体——宁可少显示，不崩
  const loose = queueItemsFromInbox({ "next-turn": [{ id: "ok", content: "not-an-array" }] });
  assert.strictEqual(loose.length, 1);
  assert.strictEqual(loose[0].view.text, "");
  assert.strictEqual(loose[0].view.hasMedia, false, "内容块非法 → 不算带媒体");
  assert.deepStrictEqual(loose[0].content, [], "content 非法时按空内容块走，ESC 重发不会炸");
}
console.log("queueView: 非法输入与缺 source ✓");

// ---------- 6. 原始内容块：ESC 重发要靠它（含图片） ----------
{
  const wireContent = [
    { type: "text", text: "看这张图" },
    { type: "image", attachment: { attachmentId: "sha256:x" } },
  ];
  const entries = queueItemsFromInbox({
    "next-turn": [{ id: "q7", content: wireContent, source: { kind: "user" } }],
  });
  assert.deepStrictEqual(entries[0].content, wireContent, "没有本地记录时应回退到线上内容块");
  assert.strictEqual(entries[0].view.hasMedia, true);

  const localContent = [{ type: "text", text: "本地原文" }];
  const withLocal = queueItemsFromInbox(
    { "next-turn": [{ id: "q8", content: wireContent, source: { kind: "user", rpcId: "rpc-1" } }] },
    () => ({ text: "本地原文", draft: "本地原文", attachments: [], content: localContent }),
  );
  assert.deepStrictEqual(withLocal[0].content, localContent, "有本地记录时应用本地内容块");
  assert.strictEqual(withLocal[0].view.text, "本地原文");
}
console.log("queueView: 原始内容块选择 ✓");

// ---------- 7. 接线：`inbox` 是唯一通道，旧帧分支必须已经删除 ----------
{
  const controller = readFileSync(join(process.cwd(), "src", "dsh", "controller.ts"), "utf8");
  assert.ok(
    /case "inbox"/.test(controller) && /queueItemsFromInbox\(value/.test(controller),
    "`inbox` 投影必须有分支（没有它 = 待发列表恒空）",
  );
  assert.ok(
    !/frame\.type === "queue"/.test(controller) && !/queueItemsFromWire/.test(controller),
    "2026-09-09 之前的 queue 帧兼容分支已按期限删除，不许复活",
  );
  assert.ok(
    !/value\.queues \?\? \{\}/.test(controller),
    "baseline 的 queues 兼容分支已按期限删除",
  );
  assert.ok(
    /sessionPatch\(this\.sessionSource\(scope\), \["queueItems"\]\)/.test(controller),
    "折算结果汇到同一个 patch——字段名与折返口径走 `dsh/sessionView.ts` 的字段表",
  );
}
console.log("queueView: 宿主侧只消费 inbox 投影 ✓");

console.log("\nqueueView: all assertions passed");
