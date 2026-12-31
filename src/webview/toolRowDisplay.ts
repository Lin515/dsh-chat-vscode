/**
 * 工具行的图标、节点色与动作标签（行头与 PTC 子调用列表共用）。
 *
 * 分类走官方精确名表（`shared/toolMeta`）；变体决定图标与默认动词，
 * 工具自有标题优先（官方 `TOOL_TITLE_KEYS` 的回退顺序）。
 */
import { classifyTool, toolTitleKey } from "../shared/toolMeta";
import type { Texts } from "./texts";
import { toolRowIcon } from "./icons";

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

/** 一个工具名的行首图标、节点色与本地化动作标签。 */
export function describeToolName(name: string, texts: Texts): ToolRowDisplay {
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
  return { icon: toolRowIcon(name), iconClass: toolIconClass(name, variant), verb };
}
