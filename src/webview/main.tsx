import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles/tokens.css";
import "katex/dist/katex.min.css";
import "./styles/app.css";
import "./styles/toolCards.css";
import "./styles/toolDiff.css";
import "./styles/toolDetails.css";
import "./styles/extraTools.css";
import "./styles/todoChanges.css";
import "./styles/tool-files.css";
import "./styles/moreActions.css";
import "./styles/workspacePanel.css";
import "./styles/claudeCode.css";

const container = document.getElementById("root");
if (!container) throw new Error("dsh-chat: #root missing");

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
