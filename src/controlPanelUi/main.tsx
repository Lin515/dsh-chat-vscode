import { createRoot } from "react-dom/client";
import "../webview/styles/tokens.css";
import "./controlPanel.css";
import { App } from "./App";

/**
 * 控制面板的独立浏览器入口（esbuild.mjs 输出 dist/controlPanel.js 与
 * dist/controlPanel.css）。与聊天 webview（src/webview/main.tsx）不是同一个页面。
 */
const container = document.getElementById("root");
if (container) createRoot(container).render(<App />);
