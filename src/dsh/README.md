# src/dsh/ — 宿主侧协议与控制

扩展宿主环境，可用 vscode / Node API；上层边界见[源码导航](<../README.md>)。本页只定位职责，规则见[设计与契约](<../../docs/README.md>)。

## 会话主链路

- [controller.ts](<controller.ts>) — 会话域生命周期、IPC 接线、跨视图面板定位、状态合流、单流失败重开与回调身份守卫；`captureWorldFileRequest` 统一捕获执行世界文件请求的连接、会话域、主机世代及可选视图绑定，各入口决定过期后的回帧与附加条件。只读资源仍只按原 URI 的连接身份查找访问器。连接控制面另提供 `controlPanelState` / `refreshControlPanel()`（实际连接、实际地址与三轴事实的只读汇总，强制复核不连接/切换）、`serviceSettingsChanged()`（热配置只改后续启动/连接，不重载、不打断；同时作废在途显式控制意图）、`explicitSwitch()`（切换前只读预检、外部归属强复核、运行中任务模态确认、失败保留原连接；同 kind 的外部地址或目标相关待生效配置变化也按切换处理，异步等待返回后按控制意图世代/配置/目标/连接核对，迟到结果丢弃）、`stopReconnect()`（含已连接态断开本窗，并清掉待认证标记）以及 `stopServer()` / `restart()`（确认返回后仍须是原内部控制连接与世代才执行）的共享影响确认与原生回执；`setToken()` 只在当前目标为外部且同一实际地址（或原待认证端点续连）时重连，发送令牌前再次强制复核归属，停止后的残留目标或配置改到新地址只保存凭据。心跳的被动外部重连只在配置地址仍是原端点时发起；目标 CA/系统信任或桌面端可执行文件待生效时不用新参数体检/切换旧连接。激活期 `chooseAtActivation()` 的选路只按配置与控制意图世代失效，不被并发只读探测的序号作废。
- [workspaceAccess.ts](<workspaceAccess.ts>) — 单页目录选择、定位、环境写入的路径校验、安装目录覆盖风险的原生确认，以及保存后追加 VS Code 根目录的授权与撤回。
- [workspaceManager.ts](<workspaceManager.ts>) — 工作区和默认环境镜像、草稿基线校验、目录检查、分步保存与安装目录确认后的单次重试边界。
- [sessionWorkspaceMembership.ts](<sessionWorkspaceMembership.ts>) — 会话的权威成员优先，新建回执的临时归属、在途成员撤销与回执结算、快照和换流失效。
- [workspaceDecorations.ts](<workspaceDecorations.ts>) — 资源管理器根目录的「根工作区 / 子工作区」角标装饰（按 DSH 工作区目录归属判断，不改根结构）。
- [adapter.ts](<adapter.ts>) — durable 事件折为聊天 MessageView；工具打开目标、本轮产物与终端目录按 `shared/toolPath` 的独立判据结算，并保留参数别名与事件坐标；交付申报按事件累积，同一路径的显示去重在界面侧完成。执行主机切换时立即清除并重分芯片标记，有效空表可发布，过期整批丢弃。
- [ptcDispatch.ts](<ptcDispatch.ts>) — 校验程序子调用事件，复用官方挂接判据，按根调用隔离在途记录并生成执行清单。
- [client.ts](<client.ts>) — RPC / WebSocket 流；业务、认证与端点不存在的错误分类，WSS 证书错误终结连接并上报安全分类。
- [transport.ts](<transport.ts>) — DSH 后端专用传输：HTTPS / WSS 信任列表（运行时默认根、可关闭的系统证书库、分目标额外 CA）、证书错误分类、HTTP 探活与局部 dispatcher 释放。
- [protocol.ts](<protocol.ts>) — 客户端消费的线格式类型。
- [mediaFeatures.ts](<mediaFeatures.ts>) — 跟随可选语音能力和翻译偏好；校验朗读的视图、会话及分段。同客户端重连后重新核验旧计划，朗读调度由 Webview 的官方 Reader 负责。
- [mediaCapabilityFollow.ts](<mediaCapabilityFollow.ts>) — 逻辑流结束时限次重开，服务端拒绝等待后续配置刷新，物理断线交回控制器重连。
- [nativeMicrophone.ts](<nativeMicrophone.ts>) — 后台管理本机采集进程，限长收集 PCM 并封装 WAV；停止收尾，取消丢弃，不写录音文件。
- [windowsMicrophone.ts](<windowsMicrophone.ts>) — 使用 Windows WinMM 采集默认麦克风的后台录音组件，由系统 PowerShell 加载。
- [microphonePcm.ts](<microphonePcm.ts>) — 原生录音、波形采样与 WAV 限额共用的 PCM 参数。
- [assistantStream.ts](<assistantStream.ts>) — activeAttempt 紧凑记录展开、首 token 时刻复原与重开 follow 恢复。
- [scope.ts](<scope.ts>) — 会话投影、适配器与视图装配容器。
- [sessionView.ts](<sessionView.ts>) — 会话视图字段唯一生产者，快照 / patch / 切会话共用。
- [sessionList.ts](<sessionList.ts>) — 工作区 / 窗口 cwd 可见性、子代理与分支血缘、多根选中项，以及历史范围的形状校验 / 目录候选 / 按范围过滤（纯函数）。
- [sessionStatus.ts](<sessionStatus.ts>) — api-session/status 的解码与采纳。
- [sessionActivity.ts](<sessionActivity.ts>) — api-session/activity 的解码（子代理目录排序里「用户消息」的实时来路）。
- [historyPaging.ts](<historyPaging.ts>) — 单页 loadOlder 与到目标 loadThrough。
- [historySearch.ts](<historySearch.ts>) — 历史全文搜索的宿主管理器：`session/searchStream` 严格解码、`seen` 累积续页、按窗口权威范围 / 归档过滤、无进展上限、降级与代际取消。
- [inboxClaim.ts](<inboxClaim.ts>) — next-step 领取账本，提问 / steering 的共同判据。
- [submissionReceipts.ts](<submissionReceipts.ts>) — 提交在服务端收件箱里的回执：判定「受理了却没落盘」。
- [pendingInteractions.ts](<pendingInteractions.ts>) — 非 durable 审批 / 提问的托管、去重、重投与收场。

## 投影与视图折叠

- [projectionStore.ts](<projectionStore.ts>) — seq 单调的权威值表，见[投影设计](<../../docs/design-projections.md>)。
- [projectionIngest.ts](<projectionIngest.ts>) — 投影键的形状读取 / 效果唯一登记。
- [projections.ts](<projections.ts>) — goal / subagent / todo 等形状解析纯函数。
- [subagentOrder.ts](<subagentOrder.ts>) — 子代理目录的显示顺序（用户消息与一轮收尾取新，过程消息不参与）。
- [subagentTree.ts](<subagentTree.ts>) — 跨域血缘索引到多层子代理树的先序组装（第 1 层与顶层会话同级，父链断开 / 环不画错）。
- [produced.ts](<produced.ts>) — 成功第一方变更调用的**参数路径**判据（结果记录值的三档由 `shared/toolPath.mutationResultPath` 承担）。
- [queueView.ts](<queueView.ts>) — `inbox` 投影的排队与插话、附件还原计划与肯定身份去重；不可还原时禁止摘队列。
- [jobView.ts](<jobView.ts>) — `job/list` 任务名册（展示说明与原标签分离）与 `job/follow` 单任务输出、状态。
- [scheduleView.ts](<scheduleView.ts>) — 自动化任务的目录 / 执行记录 / 变更结果读取，编辑基准（`expected`）的字段投影，工作区 ID 与目录目标解析、管理能力判定与外来请求体（创建 / patch）校验。
- [trajectory.ts](<trajectory.ts>) — 同份 durable 的账本 / 请求表折叠；身份、响应诊断、时序与验收边界见[轨迹设计](<../../docs/design-trajectory.md>)。
- [trajectoryBackfill.ts](<trajectoryBackfill.ts>) — 窗口没带进 `request/header` 时按需回补更早事件（判据 + 循环）。
- [trajectoryResultWatch.ts](<trajectoryResultWatch.ts>) — 结果页按 `resultSeq` 观察 live-only 结果；每视图唯一、换行取消、断线清值、同连接恢复，不缓存历史。
- [readRange.ts](<readRange.ts>) — read 工具的整文件 / 片段行号区间。
- [changes.ts](<changes.ts>) — workspace/changes 形状校验。
- [changesDiff.ts](<changesDiff.ts>) — 本轮改动的逐文件对比（hunk 校验与两侧文本拼装）。
- [agentDiffDocuments.ts](<agentDiffDocuments.ts>) — 「Agent 改动」对比窗口的只读虚拟文档。
- [fileChange.ts](<fileChange.ts>) — 执行世界文件存在性分类（只有 Host not-found 才算已删除）、本机附件 source 的路径解析，以及创建目录「权威账本优先」的纯判据；不查本机 git。
- [binaryRpc.ts](<binaryRpc.ts>) — Connection 二进制一元 RPC 的 multipart 响应解码（metadata 信封 + 字节附件回填，坏形状整份拒绝）。
- [remoteFiles.ts](<remoteFiles.ts>) — 执行世界文件访问的唯一边界：`workspaceFiles.stat` / 分页 `read` / 普通文件二进制 `readBytes`、显式 `hostId`（字符串只作本机 `{ path }` 简写；远端不协商旧平铺形状、不剥主机）、仅本机媒体的 `/api/file`、连接身份、错误三态（主机未授权/不可用不等于删除）；远端不发送 change feed。
- [remoteFileAddress.ts](<remoteFileAddress.ts>) — 资源 URI 的「连接 + 会话 + 执行主机（可选）+ 路径」编码与 basename（纯字符串）。
- [remoteFileSync.ts](<remoteFileSync.ts>) — 资源观察核心（不依赖 vscode）：版本→稳定递增 mtime、同 URI 引用计数、删除后保留观察并可恢复、单飞轮询与有界表；远端主机没有 watch，沿用有界 stat 轮询。
- [remoteFileSystem.ts](<remoteFileSystem.ts>) — VS Code 只读虚拟文件系统 provider：按原连接 id 解析、URI 带主机身份、普通文件走二进制 RPC（远端沿用 `hostId`）、本地 change feed + 有界 restat。
- [externalOpen.ts](<externalOpen.ts>) — 各平台可用的打开方式、目录桌面动作判定与外部程序命令构造。VS Code 只读副本与 `vscodeReal` 本机原件两档在所有平台与远端窗口都提供，外部方式只在非远端按平台提供。仅接受通过校验的本机原件（拒绝 UNC）；Windows 默认程序用固定 PowerShell 文本及子进程环境传递路径，「用其他程序打开」把路径作为独立参数交给 `rundll32.exe shell32.dll,OpenAs_RunDLL`（ShellExecute 的 `OpenAs` 动词只对未关联扩展名存在），macOS `open`、Linux `xdg-open` 用独立参数。
- [preferenceStore.ts](<preferenceStore.ts>) — 特殊偏好的共用持久化：权威内存值、读取信任与串行写入；写入失败保留旧值，下一次成功写入恢复信任。
- [fileOpenPreferences.ts](<fileOpenPreferences.ts>) — 文件打开偏好（类型增删、打开方式记忆与 `openRealFileOnClick` 单击开关）的存储、规范化与迁移；只读旧用户级 `dshChat.fileOpenChoices` / `dshChat.openRealFileOnClick` 显式值一次，旧存储缺开关字段时也迁移一次。
- [localImages.ts](<localImages.ts>) — 正文图片经执行世界读取成 data URL；本机走认证 `/api/file`，远端沿同一 `hostId` 走 `readBytes`；全部引用都处理（只限并发），不设创建目录/扩展名/本地字节授权门，UNC 与控制字符在客户端拒绝。

## 附件、引用与图片

- [references.ts](<references.ts>) — 附件与引用模型，不内联文件正文。
- [fileRefListing.ts](<fileRefListing.ts>) — 本机连接的 `@` 目录补全：保留服务端顺序，补齐目录条目，支持绝对路径、根目录「上一层」与相对 `..`；逐段拒绝符号链接。
- [localAccess.ts](<localAccess.ts>) — 本机路径形态与目录可用性检查、`@` 查询的文件系统等待预算及全局未完成操作上限。
- [attachments.ts](<attachments.ts>) — 接入分类、限额、去重与内容块；进不了内容块的图片在这里判为「按文件上传」（`notInlined` 记原因），见[附件设计](<../../docs/design-attachments.md>)。接入会话门（没有会话整批拒收）与宿主 `send` 兜底在 `controller.ts`。
- [attachmentLifecycle.ts](<attachmentLifecycle.ts>) — 附件唯一归属表、上传轮次与提交租约。
- [attachmentOpen.ts](<attachmentOpen.ts>) — 打开附件的临时副本命名 / 落盘与内容身份索引。
- [attachmentOpenStore.ts](<attachmentOpenStore.ts>) — 同一条「内容身份 → 本地路径」的持久化口径（`globalState`，跨宿主重启；原文件与临时副本分开记）。
- [imageBytes.ts](<imageBytes.ts>) — data / http(s) 图片到字节。
- [imageSize.ts](<imageSize.ts>) — 图片头部（png / jpeg / webp / gif）的宽高读数，供服务端的像素与单边准入预检。
- [imageFiles.ts](<imageFiles.ts>) — 保存图片对话框与写盘。
- [clipboardPaths.ts](<clipboardPaths.ts>) — Windows 系统剪贴板文件 / 目录真路径。

## supervisor 连接链路

生命周期与按钮规则见[supervisor 设计](<../../docs/design-supervisor.md>)。

- [supervisorManager.ts](<supervisorManager.ts>) — 指定目标的连接管理；进程生死由 supervisor 裁决，探活的额外 CA 按 `connectTarget.caFileForTarget` 取，系统证书库开关按 `trustSystemCertificates` 传给传输。
- [supervisorClient.ts](<supervisorClient.ts>) — 会合状态、启动器抽象与 socket 长连接。
- [supervisorProtocol.ts](<supervisorProtocol.ts>) — 原子状态文件、启动锁、socket 寻址与统一解码。
- [supervisorWire.ts](<supervisorWire.ts>) — 按行 JSON 的 hello / ping / control / 状态协议。
- [supervisorRunner.ts](<supervisorRunner.ts>) — VS Code Node 的 detached + unref 启动器。
- [supervisorErrors.ts](<supervisorErrors.ts>) — 互不阻断的文件 / 广播错误上报。
- [runtimeResolve.ts](<runtimeResolve.ts>) — VS Code 自带 Node 定位，不依赖 PATH。
- [connectTarget.ts](<connectTarget.ts>) — 激活选路：可达外部优先（外部 TLS 错误选外部且不回退），其后是 DSH TCP 可达的内部、可接入桌面端、仅存活内部守护进程，最后按内部到桌面端启动；目标粘性。`targetForOwnership` 映射连接归属，`caFileForTarget` / `TargetCaFiles` 选择自定义 CA（桌面端无 CA），`isLocalDsh` 按当前目标与外部回环地址判断是否为本机连接。
- [connectionAttempts.ts](<connectionAttempts.ts>) — 轮次、客户端身份、收场意图与创建 seam；`newClient(target, baseUrl, token)` 按目标从 `caFiles` 取 CA，底层仍只用 `DshClientFactory`。
- [serverLiveness.ts](<serverLiveness.ts>) — 已连接时「服务有没有回应」的记账：连续多拍心跳没有回应才判无响应，只供界面提示，不触发重连或进程操作。
- [plaintextHttpConsent.ts](<plaintextHttpConsent.ts>) — 明文 HTTP + 自定义 CA 时发送凭据前的确认判据、生命周期内许可缓存与过期应答作废；不 import vscode，不落盘。
- [browserSession.ts](<browserSession.ts>) — 自铸浏览器会话凭据（名字推导、票构造、密钥扫描）。
- [desktopSession.ts](<desktopSession.ts>) — 桌面端内置服务的认人（命令行签名）与找口（回环端口）。
- [desktopAttach.ts](<desktopAttach.ts>) — 桌面端发现、验票与有效期阶梯，新启动与已运行服务共用的就绪轮询。
- [desktopTarget.ts](<desktopTarget.ts>) — 桌面端启动目标解析：macOS `.app` 应用包读 `Contents/Info.plist` 取包内可执行文件，应用名在 `/Applications`、`~/Applications` 查找；其它平台与可执行文件路径原样返回。

## 进程与杂项

- [processRegistry.ts](<processRegistry.ts>) — 进程与 TCP 可达性查询。
- [processTable.ts](<processTable.ts>) — 异步查询进程命令行、父子关系与单进程或进程树的 TCP 监听地址。
- [listenerAddress.ts](<listenerAddress.ts>) — 宿主与 supervisor 共用的监听地址比较、端口策略与 Windows netstat 解析。
- [dshLocks.ts](<dshLocks.ts>) — writer lock 清理与 DSH_HOME 定位。
- [configChanges.ts](<configChanges.ts>) — 服务端配置热重载到客户端重读的映射。
- [hostLog.ts](<hostLog.ts>) — 包括停用期也不抛异常的宿主日志。
- [stateLog.ts](<stateLog.ts>) — 状态变化日志去重：同一键的同一结论只写一次，恢复或换代后清空。
- [hostText.ts](<hostText.ts>) — @key 到原生 UI 文本，跟随 VS Code 语言。
- [editorReference.ts](<editorReference.ts>) — 识别本机文件或只读副本的原始地址，排除差异视图及快照。
- [selection.ts](<selection.ts>) — 编辑器选区行号边界、芯片悬停预览（归一换行、去首尾空行、截断，保留缩进）、选区事实快照；本机选区只生成安全的目录内相对引用（`localFileReference`），只读副本按原连接与主机折原始文件路径，并区分可折算目录键与仅比较键；手动添加的文件 / 选区 / 目录按目标会话执行目录折算，目录外退可表示绝对路径（`manualFileReference` / `manualDirectoryReference`）。
- [selectionContext.ts](<selectionContext.ts>) — 自动引用的投递与发送资格：防抖中的待投递内容和已显示占位共用一个目标，窗口恢复与首次补壳只替换投递归属，不修改按下发送时的快照。控制器提供活动窗口、会话、执行主机、目录与连接事实，并负责 IPC 和取消回填；远端主机不投递本机选区，只读副本还须 `hostId` 与当前执行主机一致。
- [windowState.ts](<windowState.ts>) — workspaceState 会话窗口缓存。
- [unreadStore.ts](<unreadStore.ts>) — 每会话一个 globalState 键的未读存储。
- [bookmarkStore.ts](<bookmarkStore.ts>) — 每条收藏一个 globalState 键的回答收藏存储。
- [notificationQueue.ts](<notificationQueue.ts>) — 宿主权威的消息通知队列（合并 / 确认 / seq 水位 / 容量；不 import vscode、不落盘）。
