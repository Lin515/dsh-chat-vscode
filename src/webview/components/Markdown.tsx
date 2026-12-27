import { memo, useMemo } from "react";
import type { FileLinkPort } from "../fileLinks";
import { useFileOpenPorts } from "../fileOpenPolicyContext";
import { parseMarkdown } from "../markdown/parse";
import { renderMarkdownDocument } from "../markdown/render";
import type { MarkdownPhase } from "../markdown/types";
import { useTexts } from "../texts";

/**
 * 助手正文及辅助面板共用的 Markdown 入口（薄包装）。
 *
 * 解析与渲染都在 `webview/markdown/`：这里只把文本、完成态与文件词表交给
 * 同一棵 React 文档树，不再切分 HTML 块、不再用 innerHTML，也不在渲染后
 * hydrate / replaceChildren。图片、文件按钮、链接与私有 MathView 都由
 * React 叶节点拥有。
 *
 * `phase` 缺省 `settled`：历史消息、工具详情、计划与轨迹预览都是完成态；
 * 只有助手正文在生成期间显式传 `streaming`（见 `Message.tsx` 的 `StreamText`）。
 * streaming 只解析 GFM，不产生数学节点、不初始化 KaTeX；settled 才进入
 * `parseSettledRoot` 的数学臂。
 *
 * 正文与辅助面板的文件链接共用同一份文件打开端口：特殊类型的选择 / 记忆、
 * 普通单击偏好与 Alt / Ctrl/Cmd 档位完全一致。
 */
export const Markdown = memo(function Markdown({
  text,
  phase = "settled",
  fileLinks,
  cwd,
}: {
  text: string;
  /** 生成中 / 完成态；决定 GFM 或本地数学解析臂。 */
  phase?: MarkdownPhase;
  /** 文件链接词表（助手正文由 `Message` 按本轮文件给出，见 `fileLinks.ts`）。 */
  fileLinks?: FileLinkPort;
  /** 会话工作目录：相对路径的悬停标题按它补全；缺省保留链接上的原样拼写。 */
  cwd?: string;
}) {
  const texts = useTexts();
  const fileOpen = useFileOpenPorts().body;
  const document = useMemo(() => parseMarkdown(text, phase), [text, phase]);
  return (
    <div className="md">
      {renderMarkdownDocument(document, {
        phase,
        fileLinks,
        cwd,
        fileOpen,
        texts,
      })}
    </div>
  );
});
