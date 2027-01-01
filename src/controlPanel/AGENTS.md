# 控制面板宿主约束

- **这里不做连接决策**：不启动、不探测、不切换、不接管。打开/带前/刷新只调
  `controller.refreshControlPanel()`（只读强复核）；可见时的短定时只读
  `server.snapshot()` 与 `controller.controlPanelState`，只在内容变化时推帧；
  动作全部转交控制器已有公共方法，确认与通知在控制器内统一处理。
- **写回的是同一份原生设置**（`dshChat.*`）：不另存偏好、不维护第二份值、不弹
  重载窗口提示。配置改动先 `server.updateServiceSettings(...)` 再
  `controller.serviceSettingsChanged()`（`autoConnect` 走 `controller.applyAutoConnect`），
  在 `src/extension.ts` 的配置监听里完成。
- **诊断脱敏与管理器同源**：复用 `supervisorManager.ts` 的 `redactSecrets`；结构里
  不放启动命令原文、令牌或配置里的用户信息，`logTail` 用管理器的同口径读取。
- **单例与恢复**：同一扩展宿主只有一个控制面板标签页；`registerSerializer` 必须在
  激活期同步注册（与 `ChatViewProvider.registerPanelSerializer` 同理）。
