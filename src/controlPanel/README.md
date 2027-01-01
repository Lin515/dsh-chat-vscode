# 控制面板宿主

本目录是 DSH 控制面板的**扩展宿主侧**（运行在 VS Code 扩展进程，不能进浏览器）。
面板界面本身是独立编辑器标签页的浏览器 bundle（`src/controlPanelUi/`），两者只通过
`src/shared/controlPanel.ts` 的纯类型与消息契约相连。

| 文件 | 职责 |
|---|---|
| `settings.ts` | 共享设置的读取判据、逐字段校验与写回作用域：复用 `shared/controlPanel.ts` 的键与形状；坏类型配置回落默认值；machine 级设置只写用户级，`autoConnect` 保留已有工作区覆盖层。 |
| `view.ts` | 纯函数：把控制器 `controlPanelState`、原生配置、管理器 `snapshot()` 组装成 `ControlPanelViewState`；派生外部展示态、能力位、待生效标记与脱敏诊断；生成复制用的诊断文本。 |
| `host.ts` | 单例编辑器标签页宿主：CSP 与本地资源、恢复序列化器、可见时按变化推送便宜快照、`ready`/`refresh`/`action` 回帧、设置写回与错误码、动作转交控制器、复制诊断、旧诊断命令聚焦与释放清理。 |

## 动手前必须知道的约束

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
