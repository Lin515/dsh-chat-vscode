/**
 * 点到一条 `@` 引用之后**做什么**（唯一一份打开动作）。
 *
 * `mentionLinks.ts` 只回答「哪一段文字指向哪个目标」，这里回答「点下去发哪条帧」——
 * 已发出消息里的链接（`components/Message.tsx` 的 `renderMentionText`）与草稿区的
 * Ctrl/Cmd+单击（`components/Composer.tsx`）共用这一份分派，三档目标各一条帧：
 *
 * - 文件 → 按 `FileOpenIntent` 的两条轴发 `openFile`：`real` 请求 VS Code 打开
 *   可编辑的真实文件，`openWith` 请求正文清单内文件的打开方式选择或系统默认程序
 *   （见 `fileOpenPort.ts`）。草稿引用只发只读或真实文件，不带 `openWith`，不进入
 *   打开方式选择器，也不触发外部程序；
 * - 目录 → `revealPath`（宿主在资源管理器里展开它）；
 * - 会话 → `openInEditor` + `sessionId`（宿主**新开一个标签页**打开那条会话；不是
 *   `openSession`——那条会把**当前窗口**切走，点一条引用就换掉正在看的对话太唐突）。
 *
 * 路径与行号一律**原样**交给宿主：相对链接由 `controller.openFile` 经 `sessionFilePath`
 * 按动作时的执行目录解析，缺失时回退创建目录；已有绝对记录路径不重算。
 */
import { post } from "./bridge";
import { fileOpenFrame, READ_FILE_INTENT, type FileOpenIntent } from "./fileOpenPort";
import { mentionAt, type MentionLinkTarget } from "./mentionLinks";

/**
 * 按目标种类打开一条引用。
 *
 * @param intent 只对文件目标有意义（`real` / `openWith` 两条独立轴，见
 *   `FileOpenIntent`）。缺省是只读虚拟资源。目录 / 会话 / 命令目标忽略它。
 */
export function openMentionTarget(
  target: MentionLinkTarget,
  openCommand?: (name: string) => void,
  intent: FileOpenIntent = READ_FILE_INTENT,
): void {
  switch (target.kind) {
    case "command":
      openCommand?.(target.name);
      return;
    case "file":
      post(fileOpenFrame(target.path, target.line, intent));
      return;
    case "directory":
      post({ type: "revealPath", path: target.path });
      return;
    case "session":
      post({ type: "openInEditor", sessionId: target.sessionId });
  }
}

/**
 * 草稿区的 Ctrl/Cmd+单击：光标（`selectionStart`）落在哪条引用上就打开哪条。
 *
 * `index` 按 `mentionAt` 的闭区间口径判定——点在 token 最后一个字符的右边缘时
 * 光标落在 `end` 上，那一下显然还是冲着这条引用来的。不可点的段（会话 id 解不开）
 * 不算命中，于是这里**既不发帧也不给提示**。
 *
 * @returns 是否真的打开了。
 */
export function openMentionAt(text: string, index: number): boolean {
  const span = mentionAt(text, index);
  if (span?.target === undefined) return false;
  openMentionTarget(span.target, undefined, READ_FILE_INTENT);
  return true;
}
