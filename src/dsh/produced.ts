/**
 * 「本轮产生了哪些文件」的**参数路径**判据。
 *
 * 依据是**成功的第一方变更调用**（write / edit / str_replace_editor），不是收尾
 * 正文里的点名——模型记得与否都该列出来。逐字对齐官方
 * `dsh-client-ui-deliverables` 的 `mutationPath`：读类工具、不认识的工具、参数残缺
 * 的调用一律不算，路径保持调用参数里的原样拼写（不归一化）。
 *
 * 最终登记的目标还要过一步官方 `mutationResultPath`（三档，见
 * `shared/toolPath.ts`）：结果记录了绝对 `meta.path` 时以记录值为准，无效记录值
 * 也不能凭空把相对参数提升成产物。本文件只负责「参数里点名了哪个路径」。
 *
 * 为什么放宿主侧：判定要看 `tool/result` 是否成功，而那只有适配器知道；
 * 界面拿到的是已经折好的 `MessageView.produced`（保留每次操作与参数别名）。
 */

import { isRecord } from "../shared/jsonValue";
import { patchSummaryOf } from "../shared/toolPath";

/** 非空路径保留原样拼写。 */
function pathValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}

/** `edit` 执行所需的字段是否齐全（官方 `validEditArgs`）。 */
function validEditArgs(args: Record<string, unknown>): boolean {
  return (
    typeof args.old_string === "string" &&
    args.old_string.length > 0 &&
    typeof args.new_string === "string" &&
    args.old_string !== args.new_string &&
    (args.replace_all === undefined || typeof args.replace_all === "boolean")
  );
}

/** 只有完整的**变更**子命令才算产出（官方 `editorMutationPath`）。 */
function editorMutationPath(args: Record<string, unknown>): string | undefined {
  const path = pathValue(args.path);
  if (path === undefined) return undefined;
  switch (args.command) {
    case "create":
      return typeof args.file_text === "string" ? path : undefined;
    case "str_replace":
      return typeof args.old_str === "string" &&
        args.old_str.length > 0 &&
        (args.new_str === undefined || typeof args.new_str === "string")
        ? path
        : undefined;
    case "insert":
      return typeof args.insert_line === "number" &&
        Number.isInteger(args.insert_line) &&
        args.insert_line >= 0 &&
        typeof args.new_str === "string"
        ? path
        : undefined;
    default:
      return undefined;
  }
}

/**
 * 从一个工具调用的参数里取出「被改动的文件路径」。
 *
 * @param name 线格式工具名。
 * @param argsRaw 模型产出的 JSON 参数字符串（流式期可能还不是合法 JSON）。
 * @returns 变更路径；该调用不是受支持的第一方变更调用时返回 undefined。
 */
export function producedPath(name: string, argsRaw: string): string | undefined {
  let args: unknown;
  try {
    args = JSON.parse(argsRaw);
  } catch {
    return undefined;
  }
  if (!isRecord(args)) return undefined;
  switch (name) {
    case "write":
      return typeof args.content === "string" ? pathValue(args.file_path) : undefined;
    case "edit":
      return validEditArgs(args) ? pathValue(args.file_path) : undefined;
    case "str_replace_editor":
      return editorMutationPath(args);
    default:
      return undefined;
  }
}

/**
 * 一次成功的变更调用会产生哪些文件（`producedPath` 的多目标版本）。
 *
 * `apply_patch` 的补丁可能同时新增 / 更新 / 移动 / 删除多个文件：按执行器同一份
 * `parsePatch` 的结果，新增与更新登记文件本身，移动只登记**目标**（源文件已不存在），
 * 删除不登记；补丁语法残缺 / 非法时一个都不登记。其余工具仍走 `producedPath`。
 *
 * 这些路径只是参数拼写；最终落点仍由调用方的 `mutationResultPath` 按结果元数据裁决。
 */
export function producedPaths(name: string, argsRaw: string): string[] {
  if (name === "apply_patch") {
    return patchSummaryOf(argsRaw).targets.flatMap((target) =>
      target.filePath === undefined ? [] : [target.filePath],
    );
  }
  const single = producedPath(name, argsRaw);
  return single === undefined ? [] : [single];
}
