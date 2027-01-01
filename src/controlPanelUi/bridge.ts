import type {
  ControlPanelHostToWebview,
  ControlPanelWebviewToHost,
} from "../shared/controlPanel";

/**
 * 控制面板的 IPC 客户端。
 *
 * 面板是独立的编辑器标签页（独立浏览器 bundle），不能复用聊天 webview 的
 * `bridge.ts`：那条桥的订阅面与消息联合类型都只服务聊天 webview。这里只认
 * `ControlPanelHostToWebview` / `ControlPanelWebviewToHost` 这一对。
 *
 * 离线预览没有 `acquireVsCodeApi`：此时把面板发出的请求投递成页面上的
 * `controlPanelPost` 事件，由 `test/controlPanel.html` 的模拟宿主接住。
 */

interface VsCodeApi {
  postMessage(message: ControlPanelWebviewToHost): void;
  setState?(state: unknown): void;
  getState?(): unknown;
}

declare function acquireVsCodeApi(): VsCodeApi;

let api: VsCodeApi | undefined;

function getApi(): VsCodeApi {
  if (api) return api;
  if (typeof acquireVsCodeApi === "function") {
    api = acquireVsCodeApi();
  } else {
    api = {
      postMessage(message) {
        if (typeof window === "undefined") return;
        window.dispatchEvent(new CustomEvent("controlPanelPost", { detail: message }));
      },
    };
  }
  return api;
}

/** 向面板宿主发送一条消息。 */
export function postPanel(message: ControlPanelWebviewToHost): void {
  getApi().postMessage(message);
}

/** 订阅宿主推送；返回取消订阅函数。 */
export function subscribePanel(listener: (message: ControlPanelHostToWebview) => void): () => void {
  const onMessage = (event: MessageEvent) => {
    const message = event.data as ControlPanelHostToWebview | undefined;
    if (!message || typeof message !== "object" || typeof message.type !== "string") return;
    listener(message);
  };
  window.addEventListener("message", onMessage);
  return () => window.removeEventListener("message", onMessage);
}
