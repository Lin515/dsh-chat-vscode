/**
 * 点到一条 `@` 引用之后**做什么**（唯一一份打开动作）。
 *
 * `mentionLinks.ts` 只回答「哪一段文字指向哪个目标」，这里回答「点下去发哪条帧」——
 * 已发出消息里的链接（`components/Message.tsx` 的 `renderMentionText`）与草稿区的
 * Alt / Ctrl/Cmd+单击（`components/Composer.tsx`）共用这一份分派，三档目标各一条帧：
 *
 * - 文件 → 按 `FileOpenIntent` 的两条轴发 `openFile`：`real` 请求 VS Code 打开
 *   可编辑的本机原件，`openWith` 请求清单内文件的打开方式选择或系统默认程序
 *   （见 `fileOpenPort.ts`）。草稿引用与正文文件链接共用同一份打开分派；
 * - 目录 → `revealPath`（宿主按 VS Code 工作区内外分派：工作区内普通单击定位到
 *   VS Code 资源管理器，工作区外或带 Ctrl/Cmd、Alt 时直接打开系统资源管理器）；
 * - 会话 → `openInEditor` + `sessionId`（宿主**新开一个标签页**打开那条会话；不是
 *   `openSession`——那条会把**当前窗口**切走，点一条引用就换掉正在看的对话太唐突）。
 *
 * 路径与行号一律**原样**交给宿主：相对链接由 `controller.openFile` 经 `sessionFilePath`
 * 按动作时的执行目录解析，缺失时回退创建目录；已有绝对记录路径不重算。
 */
import { post } from "./bridge";
import { fileOpenFrame, READ_FILE_INTENT, type FileOpenIntent } from "./fileOpenPort";
import type { MentionLinkTarget } from "./mentionLinks";

/**
 * 按目标种类打开一条引用。
 *
 * @param intent 对文件目标按 `FileOpenIntent` 分派；目录目标只消费其中的
 *   `openDirectoryInOS`（按住 Ctrl/Cmd 或 Alt 时直接打开系统资源管理器）。
 *   缺省只读虚拟资源 / 普通定位。会话与命令目标忽略它。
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
      post({
        type: "revealPath",
        path: target.path,
        ...(intent.openDirectoryInOS ? { openDirectoryInOS: true } : {}),
      });
      return;
    case "session":
      post({ type: "openInEditor", sessionId: target.sessionId });
  }
}
