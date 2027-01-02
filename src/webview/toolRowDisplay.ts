/**
 * 工具行的图标、节点色、动作标签与标题派生（行头与 PTC 子调用列表共用）。
 *
 * 分类走官方精确名表（`shared/toolMeta`）；变体决定图标与默认动词，
 * 工具自有标题优先（官方 `TOOL_TITLE_KEYS` 的回退顺序）。
 */
import type { ReactNode } from "react";
import type { ToolCallView } from "../shared/chat";
import { completeToolArgs } from "../shared/toolCard";
import { classifyTool, toolTitleKey } from "../shared/toolMeta";
import type { Texts } from "./texts";
import { toolRowIcon } from "./icons";
import { detailsHeading } from "./components/ToolDetails";
import { extraHeading } from "./components/ExtraTools";

/** 原有 12 项（加 read_image）：沿用各自变体的节点色。 */
const EXISTING_TOOL_NAMES: ReadonlySet<string> = new Set([
  "bash",
  "pwsh",
  "read",
  "read_image",
  "write",
  "edit",
  "grep",
  "glob",
  "web_search",
  "web_fetch",
  "run_code",
  "skill",
  "ask_user_question",
]);

/**
 * 节点色：原有项沿用各自变体色；新接入工具里文件 / 编辑 / 代码族跟同族同色，
 * 其余 Details / 待办 / 交付 / 时间线用中性色。
 */
export function toolIconClass(name: string, variant: ReturnType<typeof classifyTool>): string {
  if (name === "apply_patch") return "node-edit";
  if (name === "cua_run_code") return "node-code";
  if (name.startsWith("document_") || name.startsWith("office_")) return "node-read";
  return EXISTING_TOOL_NAMES.has(name) ? `node-${variant}` : "node-detail";
}

export interface ToolRowDisplay {
  icon: ReturnType<typeof toolRowIcon>;
  iconClass: string;
  verb: string;
}

/** 一个工具名的行首图标、节点色与本地化动作标签；`iconSize` 是设计像素，默认 14。 */
export function describeToolName(name: string, texts: Texts, iconSize?: number): ToolRowDisplay {
  const variant = classifyTool(name);
  const titleKey = toolTitleKey(name);
  const title = titleKey && texts[titleKey as keyof Texts];
  const verb = typeof title === "string"
    ? title
    : variant === "search"
      ? texts.toolSearch
      : variant === "read"
        ? texts.toolRead
        : variant === "bash"
          ? texts.toolRun
          : variant === "write"
            ? texts.toolWrite
            : variant === "edit"
              ? texts.toolEdit
              : variant === "code"
                ? texts.toolCode
                : name || texts.toolGeneric;
  return { icon: toolRowIcon(name, iconSize), iconClass: toolIconClass(name, variant), verb };
}

/** 工具行标题 / 摘要的覆盖（专用工具、Details 行或程序 description 首行）。 */
export interface ToolHeading {
  title: string;
  detail?: string;
  icon?: ReactNode;
}

/** `run_code` 的描述首行（程序行与子调用共用的标题来源）；空描述视为没有。 */
export function programTitle(name: string, input?: string): string {
  if (name !== "run_code") return "";
  const description = completeToolArgs(input ?? "")?.description;
  return typeof description === "string" ? description.split(/\r?\n/, 1)[0].trim() : "";
}

/**
 * 行头覆盖的完整派生顺序：专用工具（Office / CUA / Timeline）→ Details 行 →
 * 程序 description 首行。行头与 PTC 子调用清单必须共用这一份，避免两处回退漂移；
 * `open` 只影响 timeline 与 Details 的展开态摘要。
 */
export function toolRowHeading(
  tool: ToolCallView, texts: Texts, open = false, description = programTitle(tool.name, tool.input),
): ToolHeading | undefined {
  // 官方 WebRow：只以会话图片为输入的 web_search 用当前语言描述，图片 id / 只读路径本身不给读者看。
  if (tool.searchByImage && !tool.detail) return { title: texts.toolWebSearch, detail: texts.webSearchByImage };
  return extraHeading(tool, texts, open) ?? detailsHeading(tool, texts, open) ??
    (description ? { title: description } : undefined);
}

/**
 * 行头 / 子调用动作标题的回退：标题覆盖 → 待办节点名 → 工具自带标题 → 动词。
 * 通用工具的 `toolGeneric` 替换只属于主行，由调用方按 `genericToolRow` 处理。
 */
export function toolRowTitle(
  tool: ToolCallView,
  texts: Texts,
  heading: ToolHeading | undefined,
  verb: string,
): string {
  if (heading !== undefined) return heading.title;
  if (tool.name === "todo_write") return texts.toolTodoTitle;
  return tool.title || verb;
}

/** 待办进度摘要（`{done}/{total} 已完成 · 正在做 X`）。 */
export function toolTodoDetail(todo: NonNullable<ToolCallView["todo"]>, texts: Texts): string {
  return [texts.toolTodoProgress(todo.done, todo.total), todo.active].filter(Boolean).join(" · ");
}

/** 主行是否落回通用工具标题与「工具名 · 摘要」（PTC 子调用清单不套这一层）。 */
export function genericToolRow(tool: ToolCallView, heading: ToolHeading | undefined): boolean {
  return heading === undefined &&
    !tool.title &&
    tool.name !== "todo_write" &&
    classifyTool(tool.name) === "others" &&
    !toolTitleKey(tool.name);
}
