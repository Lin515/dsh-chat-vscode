/**
 * `user-questions/request` 里 `intent.kind === "approval"` 的授权卡识别与作答形状。
 *
 * 官方把这一类请求当成**固定动作的授权**（Computer Use 的应用访问 / 系统输入）：
 * 两个明确按钮（允许 / 拒绝），加一组**可选记忆**方向（`remember`），不允许自由文本。
 * 官方识别器只认题 id `cua-app-access` / `cua-system-input`，这里不按 id 收窄：
 * 任何声明了 `approval` 意图的请求都按同一套固定动作渲染，id 只影响是否显示风险提示。
 *
 * ## 为什么必须收窄而不是「看起来像就画」
 *
 * 卡片能发出的答案只有两个（勾选记忆后是四个方向），所以**只要请求里有第三个可选
 * 答案**，这张卡就表达不完。官方 `ask()` 对 `approval` 的校验恰好把这些条件写死了：
 * 恰好一道题、单选、有 `detail`、选项数与四个动作 label 逐一对上、label 互不相同。
 * 任一条不成立都退回通用问卷流程——宁可画成普通问卷（所有选项都可达），也不能让
 * 用户选了一个卡片根本发不出去的答案，更不能因为形状异常就默认授权。
 *
 * ## 记忆的两代语义
 *
 * - 0.3.0-rc.1 的 `remember: {approve, reject}`：勾选后允许与拒绝**两个方向**都可持久；
 * - ≤ 0.2.3-alpha.4 的 `always`：只有**持久允许**，没有持久拒绝。
 *
 * 两代同时出现时 `remember` 权威（见 `questionIntentFromWire` 的注释）。旧字段只补
 * 「允许」方向，拒绝按钮仍回普通 `reject` label，绝不把旧 `always` 当成持久拒绝。
 *
 * 纯函数、不引 React：断言见 `scripts/approvalQuestion.test.ts`。
 */
import type { QuestionIntentView, QuestionItemView, QuestionOption } from "../shared/chat";
import { questionIntentFromWire } from "../shared/questionIntent";

/** 卡片上两个方向的记忆动作；旧代只有 `approve`。 */
export interface ApprovalRememberView {
  approve: QuestionOption;
  reject?: QuestionOption;
}

/** 收窄后的一张授权卡。 */
export interface ApprovalQuestionView {
  /** 那道题的 id（回答按它归档）。 */
  id: string;
  /** 未本地化的提问原文（取不到展示文案时当标题）。 */
  question: string;
  /** 授权范围（题目的 `detail`，官方要求必须带，用来解释「允许了什么」）。 */
  detail: string;
  /** 允许项：回答时必须逐字回它的 label。 */
  approve: QuestionOption;
  /** 拒绝项：回答时必须逐字回它的 label。 */
  reject: QuestionOption;
  /** 可选的记忆方向；缺席时卡片不画勾选框。 */
  remember?: ApprovalRememberView;
  /** 目标名（应用名等），只用于识别，不参与授权。 */
  subject?: { name: string };
  /** 调用方给的本地化展示文案。 */
  display?: QuestionIntentView["display"];
}

/** 卡片上按下去的那个方向（记忆与否是另一维）。 */
export type ApprovalChoice = "allow" | "reject";

/** 这些题的授权影响本机操作，官方卡片额外显示风险说明。 */
export const RISKY_APPROVAL_QUESTION_IDS: ReadonlySet<string> = new Set(["cua-app-access"]);

function optionOf(options: readonly QuestionOption[], label: string): QuestionOption {
  return options.find((option) => option.label === label) as QuestionOption;
}

/**
 * 把一份请求收窄成可渲染的授权卡；收窄不了返回 `undefined`（交给通用问卷流程）。
 */
export function approvalQuestionOf(
  items: readonly QuestionItemView[],
): ApprovalQuestionView | undefined {
  if (items.length !== 1) return undefined;
  const item = items[0];
  if (item === undefined) return undefined;
  const intent = questionIntentFromWire(item.intent);
  if (intent?.kind !== "approval") return undefined;
  if (item.multiSelect === true) return undefined;
  // 授权范围是这张卡的全部意义：没有 detail 就无法说明「允许了什么」。
  if (typeof item.detail !== "string" || item.detail.trim() === "") return undefined;

  const approveLabel = intent.approve;
  const rejectLabel = intent.reject;
  if (approveLabel === undefined || rejectLabel === undefined) return undefined;
  if (approveLabel === rejectLabel) return undefined;

  const expected = [approveLabel, rejectLabel];
  let remember: ApprovalRememberView | undefined;
  if (intent.remember !== undefined) {
    const rememberApprove = intent.remember.approve;
    const rememberReject = intent.remember.reject;
    if (rememberApprove === rememberReject) return undefined;
    expected.push(rememberApprove, rememberReject);
    remember = { approve: { label: rememberApprove }, reject: { label: rememberReject } };
  } else if (intent.always !== undefined) {
    // 旧代只提供持久允许：拒绝方向仍回普通 reject label。
    expected.push(intent.always);
    remember = { approve: { label: intent.always } };
  }

  if (new Set(expected).size !== expected.length) return undefined;
  const options = item.options ?? [];
  // 多一个少一个都不接管：卡片只有这几个动作，表达不完就退回通用问卷。
  if (options.length !== expected.length) return undefined;
  if (!expected.every((label) => options.some((option) => option.label === label))) return undefined;

  return {
    id: item.id,
    question: item.question,
    detail: item.detail,
    approve: optionOf(options, approveLabel),
    reject: optionOf(options, rejectLabel),
    ...(remember === undefined ? {} : { remember }),
    ...(intent.subject === undefined ? {} : { subject: intent.subject }),
    ...(intent.display === undefined ? {} : { display: intent.display }),
  };
}

/**
 * 按卡片上的方向构造答案：**只回服务端点名的 label**，且恰好一项、不带 `custom`。
 *
 * `remember` 只影响 label 的选择；旧代没有持久拒绝时，拒绝仍回普通 `reject`。
 * 卡片自己不解释这些 label 的语义——那是 asker 的事。
 */
export function approvalAnswer(
  view: ApprovalQuestionView,
  choice: ApprovalChoice,
  remember = false,
): { id: string; selected: string[] } {
  const label =
    choice === "allow"
      ? remember && view.remember !== undefined
        ? view.remember.approve.label
        : view.approve.label
      : remember && view.remember?.reject !== undefined
        ? view.remember.reject.label
        : view.reject.label;
  return { id: view.id, selected: [label] };
}
