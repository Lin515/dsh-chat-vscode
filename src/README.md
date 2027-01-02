# 源代码目录导读

本扩展是 `dsh web` 的自绘前端：**webview 界面是自己的，能力与数据语义与官方一致**。
子目录按「运行环境」划分，跨环境的共用代码单独放 `shared/`，从上游逐字搬来的官方
模块单独放 `vendor/`。
本文件只说明 `src/` 根下的文件与各子目录的职责；**子目录内文件的说明见各子目录自己的 `README.md`**。

| 目录 | 运行环境 | 职责 |
|---|---|---|
| `src/` 根 | 扩展宿主（VS Code 扩展进程） | 扩展入口与 webview 面板宿主 |
| `src/dsh/` | 扩展宿主（Node 环境，可用 `vscode` 与 Node API） | dsh 协议适配、会话控制器、supervisor 连接链路 → [src/dsh/README.md](dsh/README.md) |
| `src/controlPanel/` | 扩展宿主（VS Code 扩展进程） | 控制面板宿主：共享设置校验/写回、视图状态、CSP 与单例标签页 → [src/controlPanel/README.md](controlPanel/README.md) |
| `src/controlPanelUi/` | webview（独立浏览器 bundle） | 控制面板界面（`dist/controlPanel.js` / `dist/controlPanel.css`）→ [src/controlPanelUi/README.md](controlPanelUi/README.md) |
| `src/shared/` | 宿主与 webview **两边共用**（纯函数、不碰 `vscode` 也不碰 DOM） | 视图模型类型、线上帧协议、宿主界面共用的折叠算法 → [src/shared/README.md](shared/README.md) |
| `src/supervisor/` | 独立守护进程（由扩展以 `dist/supervisor.js` 拉起，**不能 import `vscode`**） | supervisor 进程本体 → [src/supervisor/README.md](supervisor/README.md) |
| `src/vendor/` | webview 与离线脚本（ESM 依赖，**不进宿主产物**） | 从上游逐字搬来的官方模块（轨迹 / Markdown / 数学与语法高亮 / 路径语言表等） → [src/vendor/README.md](vendor/README.md) |
| `src/webview/` | webview（浏览器环境，React，不能碰 Node） | 全部自绘界面 → [src/webview/README.md](webview/README.md) |

依赖方向：`webview → shared ← dsh`；`supervisor` 只能依赖 `dsh/` 里的纯模块；
`vendor/` 只被 `webview/` 与 `scripts/` 消费——它依赖 ESM-only 的 micromark / Shiki 等包，
所以排除在宿主的 `tsconfig.json` 之外、只进 `tsconfig.webview.json`。
改动界面文案先读根目录 `AGENTS.md` 的中英双语章节；协议相关先读 `docs/dsh-server-api.md`
与 `docs/dsh-compat.md`。

---

## src/ 根（扩展宿主）

- `extension.ts` — 扩展入口：注册命令、只读与编辑文件系统、`ChatViewProvider` 与控制面板宿主、配置监听（共享设置就地热更新、`autoConnect` 沿用许可入口）、supervisor 管理器装配与停用清理。
- `chatView.ts` — 承载自绘界面的 Webview：注入带 nonce 的 CSP、加载打包产物、转发宿主 ↔ 界面消息；只有专用活动帧、编辑器面板实际激活或显式打开才通知控制器切换活动视图。会话逻辑在 `dsh/controller.ts`。
