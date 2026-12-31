/** 独立工具行和程序子调用共用的文件入口。只消费已判定的打开目标，不从摘要推断路径。 */
import { Fragment, type MouseEvent } from "react";
import type { ToolCallView } from "../../shared/chat";
import { classifyTool } from "../../shared/toolMeta";
import { PATCH_TARGET_MOVE } from "../../shared/toolPath";
import { post } from "../bridge";
import { fileOpenFrame, type MarkdownFileOpenPort } from "../fileOpenPort";
import { altLabel } from "../modifierLabel";
import type { Texts } from "../texts";

/**
 * 按住 Ctrl/Cmd 单击这一行要打开什么：可打开的文件路径，读取节点再带上起始行。
 *
 * - 技能节点只用服务端 `skills/list` 给的 `SKILL.md` 路径（`skillPath`），
 *   没有就是 undefined——绝不按技能名拼本机路径；
 * - 其它节点用 `tool.filePath`（路径为 `undefined` 时同样没有打开目标）；
 * - 只有读取节点在本次读取带了行号区间（`tool.readLines`，1 基）时才带上
 *   `line: start`。编辑节点的调用与结果里都没有行号，**不猜**行号：只打开文件。
 */
export function modifierTargetOf(
  tool: ToolCallView,
  skillPath?: string,
): { path: string; line?: number } | undefined {
  if (tool.name === "skill") {
    return skillPath ? { path: skillPath } : undefined;
  }
  if (tool.extra?.kind === "office") {
    return tool.extra.filePath ? { path: tool.extra.filePath } : undefined;
  }
  if (!tool.filePath) return undefined;
  const line =
    classifyTool(tool.name) === "read" && tool.readLines ? tool.readLines.start : undefined;
  return line === undefined ? { path: tool.filePath } : { path: tool.filePath, line };
}

export type ToolRowFiles = ReturnType<typeof toolRowFiles>;

/** 普通单击留给开合或详情导航；详情标题直接打开时使用单击偏好，而非行头提示。 */
export function toolRowFiles(
  tool: ToolCallView,
  skillPaths: ReadonlyMap<string, string> | undefined,
  fileOpen: MarkdownFileOpenPort,
  texts: Texts,
) {
  const target = modifierTargetOf(tool, tool.skillName ? skillPaths?.get(tool.skillName) : undefined);
  // 多文件补丁的整行没有单一目标；即使所有行都不可打开，也要保留对象来消费修饰键点击，
  // 避免回退到单目标动作或子调用详情。链接只渲染有可打开目标的那一份列表。
  const patchTargets = tool.name === "apply_patch" ? tool.fileTargets : undefined;
  if (!target && !patchTargets) return undefined;
  const targets = tool.status === "ok" && patchTargets?.some(t => t.filePath !== undefined) ? patchTargets : undefined;

  const open = (event: MouseEvent<HTMLElement>, path: string, line?: number) => {
    post(fileOpenFrame(path, line, fileOpen.action(event, path), { diff: false }));
  };
  const alt = altLabel();
  const single = target && {
    path: target.path,
    hint: fileOpen.modifierHints(target.path, tool.name === "skill" ? texts.toolOpenSkillHint(alt) : texts.toolOpenFileHint(alt)),
    title: () => fileOpen.title(undefined, target.path),
    activate: (event: MouseEvent<HTMLElement>) => open(event, target.path, target.line),
  };
  return {
    single,
    targets,
    // 行头本身是按钮，逐文件用 span 委托点击；移动只标记新路径，删除保持纯文本。
    labels: targets && (
      <span className="row-file-targets">
        {targets.map((target, index) => (
          <Fragment key={target.id}>
            {index > 0 ? ", " : null}
            {target.from !== undefined ? (
              <span className="row-file-target-from">{`${target.from}${PATCH_TARGET_MOVE}`}</span>
            ) : null}
            {target.filePath === undefined ? (
              <span className="row-file-target-static">{target.label}</span>
            ) : (
              <span
                className="row-file-target"
                data-row-file-target={target.filePath}
                title={`${target.filePath}\n${fileOpen.modifierHints(target.filePath, texts.toolOpenFileHint(alt))}`}
              >
                {target.label}
              </span>
            )}
          </Fragment>
        ))}
      </span>
    ),
    tryOpen(event: MouseEvent<HTMLElement>): boolean {
      if (!event.altKey && !event.ctrlKey && !event.metaKey) return false;
      event.preventDefault();
      if (patchTargets) {
        const path = targets && event.target instanceof HTMLElement ? event.target.dataset.rowFileTarget : undefined;
        if (path !== undefined) open(event, path);
      } else {
        single?.activate(event);
      }
      return true;
    },
  };
}
