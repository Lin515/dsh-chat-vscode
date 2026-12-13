/**
 * `user-questions/request` 的题目 `intent` 的**线格式校验与投影**（宿主与 webview 共用）。
 *
 * 服务端（以及第三方 asker）给的值一律按不可信处理：这里逐字段验形状，只把卡片真正
 * 需要的字段放进视图模型。三条边界：
 *
 * 1. **只认已知字段**：`subject.icon` 不过线。官方允许它指向任意 URL，而本扩展的
 *    卡片不需要图标——不过线就不会因为一张远端图标发出界面无法控制的网络请求。
 * 2. **本地化文案逐份验形**：每份都必须带非空 `en`（见 `localizedTextFrom`），
 *    形状不对就整份丢掉，退回未本地化的原文；不把半截对象当文案。
 * 3. **新 `remember` 权威**：同时出现 0.3.0-rc.1 的 `remember` 与旧 `always` 时只看
 *    `remember`；`remember` 在但形状不对时整份意图作废（调用方退回通用问卷），
 *    绝不悄悄降级成旧的「只持久允许」语义。
 *
 * 纯函数、不引宿主：断言见 `scripts/approvalQuestion.test.ts`。
 */
import type { QuestionIntentView, QuestionItemView } from "./chat";
import { isRecord } from "./jsonValue";
import { localizedTextFrom } from "./localizedText";

/** 非空字符串；其余（含仅空白的 label）一律不算。 */
function labelOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** 一份本地的展示文案；形状不对返回 `undefined`（调用方退回原文）。 */
function displayOf(value: unknown): QuestionIntentView["display"] | undefined {
  if (!isRecord(value)) return undefined;
  const question = localizedTextFrom(value.question);
  if (question === undefined) return undefined;
  const display: QuestionIntentView["display"] = { question };
  const detail = localizedTextFrom(value.detail);
  if (detail !== undefined) display.detail = detail;
  const approve = localizedTextFrom(value.approve);
  if (approve !== undefined) display.approve = approve;
  return display;
}

/**
 * 把线格式的 `intent` 收窄成界面视图；认不出来返回 `undefined`（调用方画通用问卷）。
 *
 * 未知 `kind` 只保留 kind 本身：通用问卷不读它，保留完整未知对象只会把不可信字段
 * 带进 IPC。
 */
export function questionIntentFromWire(value: unknown): QuestionIntentView | undefined {
  if (!isRecord(value)) return undefined;
  const kind = labelOf(value.kind);
  if (kind === undefined) return undefined;

  if (kind === "plan-review") {
    const approve = labelOf(value.approve);
    if (approve === undefined) return undefined;
    return { kind, approve };
  }
  if (kind !== "approval") return { kind };

  const approve = labelOf(value.approve);
  const reject = labelOf(value.reject);
  if (approve === undefined || reject === undefined) return undefined;
  const intent: QuestionIntentView = { kind, approve, reject };

  // 新字段存在就以它为准；它在但形状不对时整份作废，不回落旧 always。
  if (value.remember !== undefined) {
    if (!isRecord(value.remember)) return undefined;
    const rememberApprove = labelOf(value.remember.approve);
    const rememberReject = labelOf(value.remember.reject);
    if (rememberApprove === undefined || rememberReject === undefined) return undefined;
    intent.remember = { approve: rememberApprove, reject: rememberReject };
  } else {
    const always = labelOf(value.always);
    if (value.always !== undefined && always === undefined) return undefined;
    if (always !== undefined) intent.always = always;
  }

  if (isRecord(value.subject)) {
    const name = labelOf(value.subject.name);
    if (name !== undefined) intent.subject = { name };
  }
  const display = displayOf(value.display);
  if (display !== undefined) intent.display = display;
  return intent;
}

/** 展示与结算共用同一判据。固定动作必须一一覆盖原始选项，否则按普通问卷处理。 */
export function approvalIntentOf(items: readonly QuestionItemView[]) {
  const item = items[0];
  if (items.length !== 1 || !item || item.intent?.kind !== "approval") return undefined;
  if (!item.id.trim() || !item.question.trim() || !item.detail?.trim() || item.multiSelect) return undefined;
  const intent = questionIntentFromWire(item.intent);
  if (!intent?.approve || !intent.reject) return undefined;
  const labels = [intent.approve, intent.reject];
  if (intent.remember) labels.push(intent.remember.approve, intent.remember.reject);
  else if (intent.always) labels.push(intent.always);
  if (new Set(labels).size !== labels.length || item.options.length !== labels.length) return undefined;
  if (!labels.every((label) => item.options.some((option) => option.label === label))) return undefined;
  return { ...intent, approve: intent.approve, reject: intent.reject, detail: item.detail };
}
