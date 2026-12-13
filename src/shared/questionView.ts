/**
 * `user-questions/request` 的题目数组 → 界面视图（宿主侧的唯一入口）。
 *
 * 与 `shared/toolQuestion.ts` 解析 `ask_user_question` 的调用参数不同：这里处理的是
 * **waterfall 请求**（计划审阅、授权、普通问卷都走它）。服务端给的值一律按不可信
 * 处理：题目 id / 正文必须是字符串；`header` / `detail` / 选项只接受正确形状，
 * 形状不对就丢掉那一段，绝不把 `undefined` 或任意对象带进 IPC。
 *
 * **带 `wait` 的请求不保留 `approval` 意图**：定时等待的问卷可以被会话分享的只读
 * 观察者答复，而授权必须是一次阻塞的、只有会话所有者能回答的决定（官方在
 * `user-questions` 的 `ask()` 里也拒绝 `approval` + `wait` 的组合）。这里再挡一道，
 * 让异常/旧代载荷最多退回通用问卷，不会出现「定时卡画成授权卡」。
 *
 * 纯函数、不引宿主：断言见 `scripts/approvalQuestion.test.ts`。
 */
import type { QuestionItemView, QuestionOption } from "./chat";
import { isRecord } from "./jsonValue";
import { questionIntentFromWire } from "./questionIntent";

/** 选项：label 必须是非空字符串；description 只在是字符串时带上。 */
function optionsFromWire(value: unknown): QuestionOption[] {
  if (!Array.isArray(value)) return [];
  const options: QuestionOption[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    if (typeof entry.label !== "string" || entry.label.trim() === "") continue;
    options.push({
      label: entry.label,
      ...(typeof entry.description === "string" ? { description: entry.description } : {}),
    });
  }
  return options;
}

/**
 * 折出界面题目；认不出 id / 正文的条目直接跳过（没有 id 的题无法把答案配回去）。
 *
 * @param value 线格式的 `request.questions`。
 * @param timed 请求是否带 `wait`（定时等待）。定时请求里的 `approval` 意图不保留。
 */
export function questionItemsFromWire(
  value: unknown,
  timed = false,
): QuestionItemView[] {
  if (!Array.isArray(value)) return [];
  const items: QuestionItemView[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) continue;
    const { id, question, header, detail, multiSelect } = entry;
    if (typeof id !== "string" || id === "") continue;
    if (typeof question !== "string") continue;
    const item: QuestionItemView = { id, question, options: optionsFromWire(entry.options) };
    if (typeof header === "string") item.header = header;
    if (typeof detail === "string") item.detail = detail;
    if (multiSelect === true) item.multiSelect = true;
    const intent = questionIntentFromWire(entry.intent);
    // 不得把多题或多选项的异常载荷「清洗」成恰好满足固定动作的授权卡。
    if (intent?.kind === "approval") {
      if (!timed && value.length === 1 && (multiSelect === undefined || multiSelect === false)
        && Array.isArray(entry.options) && entry.options.length === item.options.length) item.intent = intent;
    } else if (intent) item.intent = intent;
    items.push(item);
  }
  return items;
}
