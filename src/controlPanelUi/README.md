# src/controlPanelUi/ — DSH 控制面板界面（独立编辑器标签页）

浏览器环境，不使用 Node API，也不加载聊天 webview。共享契约见 [controlPanel.ts](../shared/controlPanel.ts)；宿主面板在 `src/controlPanel/`（由宿主代理维护）。

- [main.tsx](<main.tsx>) — 独立浏览器入口，挂载 `App` 并引入共享 tokens 与面板样式；构建产物为 `dist/controlPanel.js` / `dist/controlPanel.css`。
- [App.tsx](<App.tsx>) — 当前连接、内部/外部/桌面端三张服务卡片、共享设置表单、结构化诊断与日志尾部；只发请求帧，不直接调用控制器。草稿按字段保留，未改动字段跟随宿主推送的原生设置；待生效项只展示宿主给出的 `pending` 与快捷动作。
- [model.ts](<model.ts>) — 纯界面模型：设置草稿比较与校验、卡片展示态、待生效快捷动作选择（`pendingShortcut`），不碰 DOM。
- [bridge.ts](<bridge.ts>) — 面板专用 IPC 客户端（`ControlPanelWebviewToHost` / `ControlPanelHostToWebview`）；无 `acquireVsCodeApi` 的离线预览把请求投递成 `controlPanelPost` 事件。
- [controlPanel.css](<controlPanel.css>) — 编辑器底色、主题变量、深浅色与高对比度适配；服务卡片在容器宽度 ≥ 860px 时三列，否则单列；320px 窄面板不横向溢出。

界面全部文案登记在 [messages.ts](../webview/messages.ts) 的 `controlPanel*` 键（`Texts` 接口在 [texts.ts](../webview/texts.ts)）。面板不轮询、不主动探测：打开只发 `ready`，刷新只发 `refresh`（宿主调 `controller.refreshControlPanel()` 只读复核），任何自动路径都不启动、切换或接管连接。
