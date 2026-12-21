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
  DEFAULT_TRANSCRIPT_VIEW_MODE,
  TRANSCRIPT_VIEW_MODES,
  defaultTranscriptView,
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
  assert.strictEqual(DEFAULT_TRANSCRIPT_VIEW_MODE, "detailed", "缺省常量与官方非 Desktop Web 默认一致");
}
console.log("transcriptView: 合法值 / 旧值 / 无效值的归一化 ✓");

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
}
console.log("transcriptView: 默认档（Desktop standard / Web detailed）与旧值优先级 ✓");

// ---------- 3. 四档策略表与官方 presentation-policy.ts 逐项一致 ----------
{
  assert.deepStrictEqual(
    { ...presentationPolicyFor("compact") },
    {
      mode: "compact",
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
      foldCompletedTurns: false,
      stepGrouping: "none",
      liveProcessDetail: false,
      settledReasoningPreview: true,
      programCallsOpen: true,
    },
  );
  // 同一档返回同一对象（供 React 订阅 / 相等比较）。
  assert.strictEqual(presentationPolicyFor("standard"), presentationPolicyFor("standard"));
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
  assert.match(controller, /const value = \(section\?\.value \?\? \{\}\) as \{ transcriptView\?: unknown \};/, "读取 transcriptView 字段");
  assert.match(controller, /this\.applyTranscriptView\(described\.namespaces \?\? \[\]\)/, "settings/describe 的结果喂给 applyTranscriptView");
  assert.match(controller, /this\.emitAll\(\{ type: "patch", patch: \{ transcriptView: next \} \}\)/, "档位变化推 patch 给界面");
  assert.match(controller, /transcriptView: \(\) => this\.transcriptView \?\? this\.transcriptViewDefault\(\)/, "首帧外观带 transcriptView");
  assert.match(controller, /ownership === "desktop"/, "未保存偏好时按 Desktop / Web 选默认档");
  assert.match(controller, /private async reloadSettings\(\): Promise<void> \{[\s\S]*?refreshImageCaps\(\)/, "settings/document-updated 触发重读");

  const sharedChat = readFileSync(join(process.cwd(), "src", "shared", "chat.ts"), "utf8");
  assert.match(sharedChat, /transcriptView\?: TranscriptViewMode;/, "ChatState 带 transcriptView");

  const sessionView = readFileSync(join(process.cwd(), "src", "dsh", "sessionView.ts"), "utf8");
  assert.match(sessionView, /"transcriptView",/, "外观态键集登记 transcriptView");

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
