/**
 * 工作步骤展示（官方 `ui-chat.transcriptView`）的取值归一化与四档展示策略。
 *
 * 与官方 `dsh-client-ui-chat` 的 `transcript-view.ts` / `presentation-policy.ts` /
 * `step-process.ts` 对拍：
 * 1. 合法值 compact / standard / detailed / verbose 原样使用；旧值 normal / expanded
 *    按 detailed 展示；未配置 / null / 无效值回退官方默认（Desktop standard，Web detailed）；
 * 2. 四档策略表逐项固定：简洁与标准只差实时详情与已结算推理预览；标准与详细只差
 *    stepGrouping（详细运行中平铺）；完全展开不折整轮、不分组、程序调用始终展开；
 * 3. 宿主从 `ui-chat` 命名空间读 `transcriptView` 并下发，旧的阈值配置已移除。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  COLLAPSE_TIMINGS,
  DEFAULT_COLLAPSE_TIMING,
  DEFAULT_FOLDED_REPLIES,
  DEFAULT_TRANSCRIPT_VIEW_MODE,
  FOLDED_REPLIES,
  TRANSCRIPT_VIEW_MODES,
  defaultTranscriptView,
  normalizeCollapseTiming,
  normalizeFoldedReplies,
  normalizeTranscriptView,
  presentationPolicyFor,
  resolveTranscriptView,
  stepRunsGrouped,
} from "../src/shared/transcriptView";

// ---------- 1. 合法值与旧值映射 ----------
{
  assert.deepStrictEqual([...TRANSCRIPT_VIEW_MODES], ["compact", "standard", "detailed", "verbose"]);
  for (const mode of TRANSCRIPT_VIEW_MODES) {
    assert.strictEqual(normalizeTranscriptView(mode), mode, `${mode} 原样通过`);
  }
  assert.strictEqual(normalizeTranscriptView("normal"), "detailed", "旧值 normal → detailed");
  assert.strictEqual(normalizeTranscriptView("expanded"), "detailed", "旧值 expanded → detailed");
  for (const invalid of [undefined, null, "", "COMPACT", "verbose ", "unknown", 3, {}, []]) {
    assert.strictEqual(normalizeTranscriptView(invalid), undefined, `无效值 ${JSON.stringify(invalid)} 不猜档位`);
  }
  // 旧值表是普通对象，原型链上的名字不能被当成旧档位。
  for (const inherited of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
    assert.strictEqual(
      normalizeTranscriptView(inherited),
      undefined,
      `原型链名字 ${inherited} 不当作旧档位`,
    );
  }
  assert.strictEqual(DEFAULT_TRANSCRIPT_VIEW_MODE, "detailed", "缺省常量与官方非 Desktop Web 默认一致");
  assert.deepStrictEqual([...COLLAPSE_TIMINGS], ["completion", "next-input"]);
  assert.deepStrictEqual([...FOLDED_REPLIES], ["all", "final"]);
  assert.strictEqual(DEFAULT_COLLAPSE_TIMING, "completion");
  assert.strictEqual(DEFAULT_FOLDED_REPLIES, "all");
  for (const timing of COLLAPSE_TIMINGS) {
    assert.strictEqual(normalizeCollapseTiming(timing), timing);
  }
  for (const replies of FOLDED_REPLIES) {
    assert.strictEqual(normalizeFoldedReplies(replies), replies);
  }
  for (const invalid of [undefined, null, "", "never", "NEXT-INPUT", 1, {}, []]) {
    assert.strictEqual(normalizeCollapseTiming(invalid), undefined, `无效收起时机 ${JSON.stringify(invalid)} 不猜`);
    assert.strictEqual(normalizeFoldedReplies(invalid), undefined, `无效回复设置 ${JSON.stringify(invalid)} 不猜`);
  }
}
console.log("transcriptView: 合法值 / 旧值 / 无效值 / 收起时机与回复设置的归一化 ✓");

// ---------- 2. 未保存偏好时的默认档：Desktop standard，非 Desktop Web detailed ----------
{
  assert.strictEqual(defaultTranscriptView(true), "standard");
  assert.strictEqual(defaultTranscriptView(false), "detailed");
  assert.strictEqual(resolveTranscriptView(undefined, true), "standard");
  assert.strictEqual(resolveTranscriptView(null, false), "detailed");
  assert.strictEqual(resolveTranscriptView("bogus", true), "standard", "无效值按 Desktop 默认");
  assert.strictEqual(resolveTranscriptView("bogus", false), "detailed", "无效值按 Web 默认");
  assert.strictEqual(resolveTranscriptView("compact", true), "compact", "已保存的模式不受默认值影响");
  assert.strictEqual(resolveTranscriptView("verbose", false), "verbose");
  assert.strictEqual(resolveTranscriptView("normal", true), "detailed", "旧值映射优先于默认值");
  assert.strictEqual(resolveTranscriptView("expanded", false), "detailed");
  for (const inherited of ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"]) {
    assert.strictEqual(resolveTranscriptView(inherited, true), "standard", `原型链名字 ${inherited} 按 Desktop 默认回退`);
    assert.strictEqual(resolveTranscriptView(inherited, false), "detailed", `原型链名字 ${inherited} 按 Web 默认回退`);
  }
}
console.log("transcriptView: 默认档（Desktop standard / Web detailed）与旧值优先级 ✓");

// ---------- 3. 四档策略表与官方 presentation-policy.ts 逐项一致 ----------
{
  assert.deepStrictEqual(
    { ...presentationPolicyFor("compact") },
    {
      mode: "compact",
      collapseTiming: "completion",
      foldedReplies: "all",
      foldCompletedTurns: true,
      stepGrouping: "collapsed",
      liveProcessDetail: false,
      settledReasoningPreview: false,
      programCallsOpen: false,
    },
  );
  assert.deepStrictEqual(
    { ...presentationPolicyFor("standard") },
    {
      mode: "standard",
      collapseTiming: "completion",
      foldedReplies: "all",
      foldCompletedTurns: true,
      stepGrouping: "collapsed",
      liveProcessDetail: true,
      settledReasoningPreview: true,
      programCallsOpen: false,
    },
  );
  assert.deepStrictEqual(
    { ...presentationPolicyFor("detailed") },
    {
      mode: "detailed",
      collapseTiming: "completion",
      foldedReplies: "all",
      foldCompletedTurns: true,
      stepGrouping: "history",
      liveProcessDetail: true,
      settledReasoningPreview: true,
      programCallsOpen: false,
    },
  );
  assert.deepStrictEqual(
    { ...presentationPolicyFor("verbose") },
    {
      mode: "verbose",
      collapseTiming: "completion",
      foldedReplies: "all",
      foldCompletedTurns: false,
      stepGrouping: "none",
      liveProcessDetail: false,
      settledReasoningPreview: true,
      programCallsOpen: true,
    },
  );
  // 同一档返回同一对象（供 React 订阅 / 相等比较）。
  assert.strictEqual(presentationPolicyFor("standard"), presentationPolicyFor("standard"));
  assert.strictEqual(
    presentationPolicyFor("standard"),
    presentationPolicyFor("standard", "completion", "all"),
    "省略两项设置时等同官方默认",
  );
  const deferredFinal = presentationPolicyFor("detailed", "next-input", "final");
  assert.strictEqual(deferredFinal.mode, "detailed");
  assert.strictEqual(deferredFinal.collapseTiming, "next-input");
  assert.strictEqual(deferredFinal.foldedReplies, "final");
  assert.strictEqual(deferredFinal.foldCompletedTurns, true, "收起时机 / 回复设置不改四档能力");
  assert.strictEqual(
    presentationPolicyFor("detailed", "next-input", "final"),
    deferredFinal,
    "同一组设置返回同一策略对象",
  );
  assert.notStrictEqual(presentationPolicyFor("detailed", "completion", "final"), deferredFinal);
  // 简洁 vs 标准：只差 liveProcessDetail 与 settledReasoningPreview。
  const compact = presentationPolicyFor("compact");
  const standard = presentationPolicyFor("standard");
  const changedKeys = (
    left: typeof compact,
    right: typeof compact,
  ) => Object.keys(left).filter(
    (key) => key !== "mode" && left[key as keyof typeof left] !== right[key as keyof typeof right],
  );
  assert.deepStrictEqual(
    changedKeys(compact, standard),
    ["liveProcessDetail", "settledReasoningPreview"],
  );
  // 标准 vs 详细：只差 stepGrouping。
  const detailed = presentationPolicyFor("detailed");
  assert.deepStrictEqual(changedKeys(standard, detailed), ["stepGrouping"]);
}
console.log("transcriptView: 四档策略表（简洁/标准/详细/完全展开） ✓");

// ---------- 4. 过程组头分组判据（官方 stepRunsGrouped） ----------
{
  assert.strictEqual(stepRunsGrouped("collapsed", true), true, "简洁 / 标准：运行中也分组");
  assert.strictEqual(stepRunsGrouped("collapsed", false), true, "简洁 / 标准：已结束也分组");
  assert.strictEqual(stepRunsGrouped("history", true), false, "详细：运行中平铺");
  assert.strictEqual(stepRunsGrouped("history", false), true, "详细：已结束分组");
  assert.strictEqual(stepRunsGrouped("history", false, true), false, "详细 + 延后折叠例外：最新完成轮次仍平铺");
  assert.strictEqual(stepRunsGrouped("none", true), false, "完全展开：运行中不分组");
  assert.strictEqual(stepRunsGrouped("none", false), false, "完全展开：已结束也不分组");
}
console.log("transcriptView: 过程组头分组判据 ✓");

// ---------- 5. 宿主接线与旧配置移除 ----------
{
  const controller = readFileSync(join(process.cwd(), "src", "dsh", "controller.ts"), "utf8");
  assert.match(controller, /settings\.find\(\(item\) => item\?\.ns === "ui-chat"\)/, "宿主从 ui-chat 命名空间读取设置");
  // 按读取类型的起止边界取字段块，不用字符窗口：换行或注释变化不影响断言。
  const readShapeStart = controller.indexOf("const value = (section?.value ?? {}) as {");
  assert.ok(readShapeStart >= 0, "applyTranscriptView 从 ui-chat 的 value 读取设置");
  const readShapeEnd = controller.indexOf("};", readShapeStart);
  assert.ok(readShapeEnd > readShapeStart, "applyTranscriptView 的读取类型有闭合边界");
  const readShape = controller.slice(readShapeStart, readShapeEnd);
  for (const field of ["transcriptView", "collapseTiming", "foldedReplies"]) {
    assert.ok(readShape.includes(`${field}?: unknown;`), `读取 ${field} 字段`);
  }
  assert.match(controller, /this\.applyTranscriptView\(described\.namespaces \?\? \[\]\)/, "settings/describe 的结果喂给 applyTranscriptView");
  assert.match(controller, /patch\.transcriptView = nextView/, "档位变化写入 patch");
  assert.match(controller, /patch\.collapseTiming = nextTiming/, "收起时机变化写入 patch");
  assert.match(controller, /patch\.foldedReplies = nextReplies/, "回复设置变化写入 patch");
  assert.match(controller, /if \(Object\.keys\(patch\)\.length > 0\) this\.emitAll\(\{ type: "patch", patch \}\)/, "任一设置变化推 patch 给界面");
  assert.match(controller, /transcriptView: \(\) => this\.transcriptView \?\? this\.transcriptViewDefault\(\)/, "首帧外观带 transcriptView");
  assert.match(controller, /collapseTiming: \(\) => this\.collapseTiming/, "首帧外观带 collapseTiming");
  assert.match(controller, /foldedReplies: \(\) => this\.foldedReplies/, "首帧外观带 foldedReplies");
  assert.match(controller, /normalizeCollapseTiming\(value\.collapseTiming\) \?\? DEFAULT_COLLAPSE_TIMING/, "无效收起时机回退完成时收起");
  assert.match(controller, /normalizeFoldedReplies\(value\.foldedReplies\) \?\? DEFAULT_FOLDED_REPLIES/, "无效回复设置回退全部回复");
  assert.match(controller, /ownership === "desktop"/, "未保存偏好时按 Desktop / Web 选默认档");
  assert.match(controller, /private async reloadSettings\(\): Promise<void> \{[\s\S]*?refreshImageCaps\(\)/, "settings/document-updated 触发重读");

  const sharedChat = readFileSync(join(process.cwd(), "src", "shared", "chat.ts"), "utf8");
  assert.match(sharedChat, /transcriptView\?: TranscriptViewMode;/, "ChatState 带 transcriptView");
  assert.match(sharedChat, /collapseTiming\?: CollapseTiming;/, "ChatState 带 collapseTiming");
  assert.match(sharedChat, /foldedReplies\?: FoldedReplies;/, "ChatState 带 foldedReplies");

  const sessionView = readFileSync(join(process.cwd(), "src", "dsh", "sessionView.ts"), "utf8");
  assert.match(sessionView, /"transcriptView",/, "外观态键集登记 transcriptView");
  assert.match(sessionView, /"collapseTiming",/, "外观态键集登记 collapseTiming");
  assert.match(sessionView, /"foldedReplies",/, "外观态键集登记 foldedReplies");

  const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
    contributes?: { configuration?: { properties?: Record<string, unknown> }[] };
  };
  const properties = pkg.contributes?.configuration?.flatMap((section) => Object.keys(section.properties ?? {})) ?? [];
  assert.strictEqual(properties.includes("dshChat.turnProcessThreshold"), false, "旧的阈值配置已移除");
  assert.strictEqual(properties.includes("dshChat.questionBatch"), true, "其它界面配置不动");

  const messages = readFileSync(join(process.cwd(), "src", "webview", "messages.ts"), "utf8");
  for (const key of ["stepProcessRunning", "stepProcessPrepare", "stepProcessDone", "turnProcessTook"]) {
    assert.ok(messages.includes(`${key}:`), `词典登记 ${key}`);
  }
}
console.log("transcriptView: 宿主接线（settings/describe → patch → 外观）与旧阈值配置移除 ✓");

console.log("\ntranscriptView: all assertions passed");
