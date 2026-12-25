import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { FileOpenChoice, FileOpenPrompt } from "../../shared/fileOpen";
import { post, subscribe } from "../bridge";
import { ESC_LAYER, useEscapeLayer } from "../escapeOwner";
import { IconClose, IconCode, IconDesktop, IconExternal, IconOpenInEditor } from "../icons";
import { useTexts } from "../texts";

/**
 * 聊天 webview 内的单步「选择打开方式」对话框。
 *
 * 独立订阅 `ui/fileOpenPrompt`（不进会话 reducer）：收到非 null 请求即弹出模态，
 * 收到 null 幂等收起。点列表项立即提交并本地收起；Esc / 关闭 / 原生 cancel 只回
 * `choice: null, remember: false`；切换复选框只改本地状态，不发送任何帧。
 * 标题下原样展示宿主确认的完整绝对路径，窄栏内自动折行，不做单行省略。
 */
export function FileOpenPromptLayer() {
  const [prompt, setPrompt] = useState<FileOpenPrompt | null>(null);
  const promptRef = useRef<FileOpenPrompt | null>(null);
  useEffect(() => subscribe((message) => {
    if (message.type !== "ui/fileOpenPrompt") return;
    promptRef.current = message.prompt;
    setPrompt(message.prompt);
  }), []);

  const decide = (choice: FileOpenChoice | null, remember: boolean): void => {
    // 新帧已到但旧按钮尚未卸载时，不得把旧点击记到新的文件上。
    if (!prompt || promptRef.current !== prompt) return;
    promptRef.current = null;
    setPrompt(null);
    post({
      type: "fileOpenDecision",
      requestId: prompt.requestId,
      choice,
      remember: choice === null ? false : remember,
    });
  };

  if (prompt === null) return null;
  return (
    <FileOpenPromptDialog
      key={prompt.requestId}
      prompt={prompt}
      onDecide={decide}
    />
  );
}

interface FileOpenPromptDialogProps {
  prompt: FileOpenPrompt;
  onDecide: (choice: FileOpenChoice | null, remember: boolean) => void;
}

function FileOpenPromptDialog({ prompt, onDecide }: FileOpenPromptDialogProps) {
  const texts = useTexts();
  const titleId = useId();
  const pathId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const firstOptionRef = useRef<HTMLButtonElement>(null);
  const [remember, setRemember] = useState(false);
  const cancel = () => onDecide(null, false);

  useEscapeLayer(ESC_LAYER.modal, true, cancel);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    // 只给首项键盘焦点，不滚动主体，避免超长路径把开头的路径前缀卷出视野。
    firstOptionRef.current?.focus({ preventScroll: true });
    return () => dialog.close();
  }, []);

  const options: Record<FileOpenChoice, { label: string; icon: ReactNode }> = {
    vscode: {
      label: texts.fileOpenVsCodeReadonly,
      icon: <IconCode size={16} />,
    },
    vscodeReal: {
      label: texts.fileOpenVsCodeReal,
      icon: <IconOpenInEditor size={16} />,
    },
    externalDefault: { label: texts.fileOpenExternalDefault, icon: <IconExternal size={15} /> },
    externalOther: { label: texts.fileOpenExternalOther, icon: <IconDesktop size={16} /> },
  };

  return (
    <dialog
      ref={dialogRef}
      className="file-open-dialog"
      aria-labelledby={titleId}
      aria-describedby={pathId}
      onCancel={(event) => { event.preventDefault(); cancel(); }}
    >
      <header className="file-open-header">
        <h2 id={titleId}>{texts.fileOpenTitle}</h2>
        <button
          type="button"
          className="icon-btn file-open-close"
          aria-label={texts.close}
          title={texts.close}
          onClick={cancel}
        >
          <IconClose />
        </button>
      </header>
      <div className="file-open-body">
        <p id={pathId} className="file-open-file-path" title={prompt.absolutePath}>{prompt.absolutePath}</p>
        <div className="file-open-options">
          {prompt.choices.map((choice, index) => (
            <button
              key={choice}
              ref={index === 0 ? firstOptionRef : undefined}
              type="button"
              className="file-open-option"
              data-choice={choice}
              title={options[choice].label}
              onClick={() => onDecide(choice, remember)}
            >
              <span className="file-open-option-icon">{options[choice].icon}</span>
              <span className="file-open-option-label">{options[choice].label}</span>
            </button>
          ))}
        </div>
        <label className="file-open-remember">
          <input
            type="checkbox"
            className="file-open-remember-input"
            checked={remember}
            onChange={(event) => setRemember(event.target.checked)}
          />
          <span>{texts.fileOpenRemember(prompt.extension)}</span>
        </label>
      </div>
    </dialog>
  );
}
