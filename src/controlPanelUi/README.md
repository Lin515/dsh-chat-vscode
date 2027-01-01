# src/controlPanelUi/ — DSH 控制面板界面（独立编辑器标签页）

浏览器环境，不使用 Node API，也不加载聊天 webview。共享契约见 [controlPanel.ts](../shared/controlPanel.ts)；宿主面板在 `src/controlPanel/`（由宿主代理维护）。

- [main.tsx](<main.tsx>) — 独立浏览器入口，挂载 `App` 并引入共享 tokens 与面板样式；构建产物为 `dist/controlPanel.js` / `dist/controlPanel.css`。
- [App.tsx](<App.tsx>) — 当前连接、内部/外部/桌面端三张服务卡片、共享设置表单、结构化诊断与日志尾部；页首刷新旁可直接查看日志。只发请求帧，不直接调用控制器。草稿按字段保留，未改动字段跟随宿主推送的原生设置；保存成功后在下一份宿主状态（可能已脱敏）到达时结算并撤销草稿；待生效项只展示宿主给出的 `pending` 与快捷动作。已连接的外部或桌面端卡片主按钮是“断开此窗口”（只发 `stopReconnect`），重连只由待生效区提供。
- [model.ts](<model.ts>) — 纯界面模型：设置草稿比较与校验、卡片展示态、待生效快捷动作选择（`pendingShortcut`），不碰 DOM。待生效 `command` 只提供“断开本窗口内部连接”，不拿重启旧组或停止共享服务冒充应用新命令；系统证书不向桌面端提供重连快捷动作。
- [bridge.ts](<bridge.ts>) — 面板专用 IPC 客户端（`ControlPanelWebviewToHost` / `ControlPanelHostToWebview`）；无 `acquireVsCodeApi` 的离线预览把请求投递成 `controlPanelPost` 事件。
- [controlPanel.css](<controlPanel.css>) — 编辑器底色、主题变量、深浅色与高对比度适配；服务卡片按容器宽度 <560px 单列、≥560px 两列、≥860px 三列；320px 窄面板不横向溢出。

界面全部文案登记在 [messages.ts](../webview/messages.ts) 的 `controlPanel*` 键（`Texts` 接口在 [texts.ts](../webview/texts.ts)）。面板不轮询、不主动探测：打开只发 `ready`，刷新只发 `refresh`（宿主调 `controller.refreshControlPanel()` 只读复核），任何自动路径都不启动、切换或接管连接。
