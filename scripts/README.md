# scripts/ — 断言、探针与工具脚本

顶层文件分四类；分组断言与基础设施见[tests 导航](<tests/README.md>)。运行方式、访问范围与取证边界以各文件头为准。

- **离线断言**（`*.test.ts`）：`npm test` 运行，不访问真实 DSH / 模型；部分启动本地 stub。新增项须登记到[脚本构建入口](<../esbuild.scripts.mjs>)的 `entries`。
- **探针**（多为 `*Probe.ts`）：真实服务 / 日志上的勘察、防线或取证，不能随构建自动执行。
- **显式工具 / 量测**（`*.ts`）：夹具生成、离线校验与载荷量测，`node build/<名>.mjs` 调用，不进默认测试。
- **流水线工具**（`*.mjs`）：测试、类型检查、打包、安装与发布。

**耗模型 token 或读取本机会话日志须当次批准，一次批准一次运行**；零 token 也不扩大当前任务的服务 / 日志访问范围。常规验证与批准规则见[AGENTS](<../AGENTS.md>)。

断言与探针复用源码纯模块；[vscodeTestStub.ts](<vscodeTestStub.ts>) 经 esbuild alias 替代 vscode，[supervisorProbeEnv.ts](<supervisorProbeEnv.ts>) 提供一次性隔离环境。

**走文件系统解析的夹具路径按宿主平台算绝对**（`join(tmpdir(), …)` 拼），不能写死 Windows 形态：`node:path` 的 `isAbsolute` 是平台相关的，`C:\…` 在 Linux 上会被当成相对路径，缺 cwd 时直接解析不了——断言只看到「什么也没打开」，而不是一条像样的失败。CI 跑在 `ubuntu-latest`，本地 Windows 绿不代表它绿；只做字符串断言的夹具（分隔符清洗之类）不受此限。

**对源码做断言时按结构判断，不要用「若干字符内出现某词」的滑窗**（`[\s\S]{0,200}` 这类）：滑窗按字符计数，而同一份源码在 Windows 检出里是 CRLF、Linux 检出里是 LF，每行差一个字符会让窗口覆盖的行数不同，于是同一个断言在本地与 CI 得出相反结论（0.12.1 的发布 CI 就栽在「缩略图的菜单不该出现复原」这条上）。用 `indexOf` 定位分支、比较先后关系，或直接断言唯一性与归属。

---

## 离线断言（`*.test.ts`）

### 会话主链路与协议适配

- [mediaFeatures.test.ts](<mediaFeatures.test.ts>) — 官方语音与翻译端点、视图隔离、本机录音收尾、分段朗读和增量翻译；覆盖媒体 IPC 的同步终态、取消与缓冲队列，使用合成 PCM，不调用模型。
- [mediaCapabilityFollow.test.ts](<mediaCapabilityFollow.test.ts>) — 逻辑流结束、暂时失败、缺端点与整条连接断开的恢复分流，以及重试上限、取消和迟到帧隔离。
- [wire.test.ts](<wire.test.ts>) — 过线语义：宿主 → webview 的帧被 JSON 序列化会丢 `undefined` 键，清空字段必须发 `null`。
- [subagentContract.test.ts](<subagentContract.test.ts>) — 子代理续发与停止的新旧契约协商、升级回滚及拒绝重试边界；仅本地 HTTP stub。
- [sessionFollow.test.ts](<sessionFollow.test.ts>) — 跟随请求显式激活会话，与官方界面保持一致，同时兼容旧服务端忽略未知字段的行为。
- [sessionView.test.ts](<sessionView.test.ts>) — 「一个会话在界面上的状态」只有唯一生产者，字段集合不得在生产者之间漂移。
- [sessionStatus.test.ts](<sessionStatus.test.ts>) — `api-session/status` 状态位中继的解码与采纳策略（服务端权威的「这轮在不在跑」）。
- [sessionActivity.test.ts](<sessionActivity.test.ts>) — `api-session/activity` 活动时间中继的解码（子代理目录排序里用户消息的实时来路，形状不可信时返回 `undefined`）。
- [sessionList.test.ts](<sessionList.test.ts>) — 会话列表行可见性与分支呈现（用 `origin` 而非 `parentSessionId` 区分子代理与侧栏会话），以及发帧前的**按窗口收窄**判据（无文件夹时跟随该窗口当前会话的 cwd）。
- [sessionDelete.test.ts](<sessionDelete.test.ts>) — 会话永久删除与列表增删事件的宿主回归（真 `ChatController` + offline stub）：`workspace/follow` 能力分流（`server` / `none` / 旧版本机 `local` / 未知代际）、成功回包首项与关联清理、not-found / busy / failed / 坏回包、换连接迟到回执、`api-session/added` / `api-session/removed` 的新代际与旧版 / 未知忽略、同会话连点只请求一次；旧版本机删除只在自建临时目录上验证。
- [parseToolResult.test.ts](<parseToolResult.test.ts>) — `dsh/adapter.ts` 的 `parseToolResult`（read 信封等工具结果解析）。
- [commandNode.test.ts](<commandNode.test.ts>) — 斜杠命令节点与「本轮文件改动」适配（`command/run`↔`done`、deliverables 呈现、write/edit 推导）。
- [historyReplay.test.ts](<historyReplay.test.ts>) — 「加载更早的历史」：重放期间不发帧，避免旧轮次被实时渲染一遍。
- [thinkingStream.test.ts](<thinkingStream.test.ts>) — 流式与持久化消息的合并和结算；朗读不回落到只有流式正文之前的持久化消息。
- [renderOrder.test.ts](<renderOrder.test.ts>) — 段顺序：活路径（真流式）与离线重放必须给出同一个顺序。
- [steeringPlacement.test.ts](<steeringPlacement.test.ts>) — 用户消息落位：本轮提问（插到轮首）与生成中插话（追加 + 切段）的分界只看 next-step 的**本次领取**，子代理开轮的会话里插话不得被抬到本轮顶部。
- [toolView.test.ts](<toolView.test.ts>) — 工具行打开目标的运行/结算/失败/嵌套矩阵：相对参数只在成功结算的根调用上可用，绝对记录值优先；技能名只从参数取，不构造本机路径。
- [workspacePath.test.ts](<workspacePath.test.ts>) — 跨平台路径纯字符串判据：绝对形态（POSIX / 盘符 / UNC）、只拼接不规范的相对解析、记录值只认绝对字符串、身份键不转小写/不消点、终端标签的点段与 UNC 根折叠。
- [toolPath.test.ts](<toolPath.test.ts>) — 工具行 / 产物 / 终端目录三套独立判据：流式完整 `file_path` 与 `path` 的边界、`mutationResultPath` 三档、`meta.cwd` 原样与运行/嵌套/terminal_send 分档。
- [pathAdapter.test.ts](<pathAdapter.test.ts>) — 适配器接线：`parentCallId` / `meta` / `seq` / `turn` 透传，产物保留全部参数别名与坐标，失败与 PTC 子调用不进根产物，实时与历史重放同路。
- [ptcCalls.test.ts](<ptcCalls.test.ts>) — PTC 子调用接入聊天视图：根工具 `subCalls` 平铺挂载与状态隔离、增量过线与完整投影一致性、载荷增长、图片回填、无 start 结果、重放去重、首次挂接顺序与嵌套身份、环与改挂拒绝、失败 / 取消 / 停止、产物 / 相对路径 / diff / 终端目录保护。
- [changesPath.test.ts](<changesPath.test.ts>) — 改动清单坐标关联：根内相对 / 根外绝对、规范化根拼不上就不挂、大小写与点段不作身份、Windows 分隔符与 POSIX 字面反斜杠的边界、多行同目标时只接受唯一命中。
- [skill.test.ts](<skill.test.ts>) — `skill` 节点的文本事实：合法技能名、半截参数不猜、只从结果信封取 `<skill_instructions>` 正文。
- [unknownEvent.test.ts](<unknownEvent.test.ts>) — 「不认识的事件」告警的边界：已知但不渲染的簿记事件不得告警。
- [injected.test.ts](<injected.test.ts>) — 自动载入提示词节点（`system/message`、插件注入）的正确呈现。
- [injectedSource.test.ts](<injectedSource.test.ts>) — 上下文注入条目 `source` 的按 form 分派解析（全有或全无）。
- [interactionSync.test.ts](<interactionSync.test.ts>) — 多窗口问卷 / 审批的收场判据、子问卷跨轮复用题号与重放、`@` 对话引用接线。
- [composerDraft.test.ts](<composerDraft.test.ts>) — 草稿在「提交」链路上的顺序契约（界面乐观清空与宿主草稿表时序）。
- [composerSessionDraft.test.ts](<composerSessionDraft.test.ts>) — 会话标题投影、同名区间绑定、编辑失效与完整标题重匹配、真实补全事件写回和 Ctrl 目标；斜杠扫描不侵入会话标题，镜像与打开目标区间一致；纯离线覆盖中英界面。
- [pendingEcho.test.ts](<pendingEcho.test.ts>) — 乐观回显行为级回归、原队列自动与手动续发、同会话去重、重连隔离和旧版重发回滚。
- [unreadMarker.test.ts](<unreadMarker.test.ts>) — 「生成完毕未读」行为级回归：只有离开时正在生成才点亮蓝标题。
- [notificationQueue.test.ts](<notificationQueue.test.ts>) — 消息通知行为级回归：合并判据（归属 / 级别 / 类型 / 关键内容）、确认后复发新建、迟到确认不吞新发生、每会话 `seq` 水位拒重发（1000 条之后仍拒）、已确认 500 上限与未确认不淘汰、无持久化；驱动真 `ChatController` 覆盖多视图镜像只算一次、按会话过滤、确认跨视图同步、执行目录按水位更新且始终静默、删除会话清理水位。
- [viewHostConnection.test.ts](<viewHostConnection.test.ts>) — 扩展宿主消息通道：有回执不报警、无回执提示、过期回执、可见性、恢复和监听清理。
- [notificationsView.test.ts](<notificationsView.test.ts>) — 通知界面的接线回归：镜像 reducer、ack 上报帧形状、命令打开抽屉的路由、ESC 关闭不确认不中止。
- [notificationsController.test.ts](<notificationsController.test.ts>) — 通知的宿主接线回归（真 `ChatController`）：多视图镜像只算一次、ack 跨视图同步、视图关闭重绑保留、无窗口命令经主侧栏 ready 消费、复制失败归属与请求号水位、删除会话清理 `seq` 水位、分支位置不可用的会话级提示。
- [errorSessionStatus.test.ts](<errorSessionStatus.test.ts>) — 报错会话的状态口径：产品语义（离开时界面显示生成中 → 收尾亮未读）与两条错误分支（`session/follow` 单流失败不重开、提交失败无条件回滚覆盖 durable 证据）的行为级回归；驱动真 `ChatController`。

### 投影

- [projections.test.ts](<projections.test.ts>) — 投影形状回归防线（`goal` / `subagentCatalog` 的形状读错防线）。
- [projectionStore.test.ts](<projectionStore.test.ts>) — 投影值存储契约：higher seq wins、baseline 语义、低 seq 丢弃。
- [projectionIngest.test.ts](<projectionIngest.test.ts>) — 投影摄入登记表：键集合与契约双向对齐、一个键一条；执行目录开帧 / 增量 / 清空与旧水位拒绝。

### 连接与后台（supervisor / 连接条 / 队列 / 后台任务）

- [connectTarget.test.ts](<connectTarget.test.ts>) — 三目标激活选路的组合测试：可达外部优先，外部 TLS 错误不回退，可接入桌面端排在已就绪内部与仅存活的内部守护进程之间；另测启动许可、目标归属与 CA 映射。
- [browserSession.test.ts](<browserSession.test.ts>) — 自铸浏览器会话凭据：票名（按 authority 算的固定向量）、v1 载荷与 HMAC 口径（独立重算）、有效期上限阶梯，以及从 `.credentials.yaml` 里扫签名密钥（块作用域、记录缺失、格式非法、别的记录里的 `secret` 不误取）。
- [desktopAttach.test.ts](<desktopAttach.test.ts>) — DSH 桌面端内置服务的发现与接入：进程与端口识别、鉴权与有效期阶梯、已发现但未就绪与不可达的区分、就绪等待、超时、取消、进程早退和干净的子进程环境。
- [desktopOpen.test.ts](<desktopOpen.test.ts>) — 顶栏「打开 DSH 桌面端」的宿主接线（真 `ChatController`）：`desktopConnected` 的判据（归属 desktop 且这一轮已连上，其余一律保持浏览器）、切会话那一帧仍带它、点击只拉起桌面端且不动连接、起不来时给一条共享通知、没配可执行文件时不 spawn。
- [connectSnapshot.test.ts](<connectSnapshot.test.ts>) — `SupervisorManager.snapshot()` 只读快照；其中一组钉住「收掉内部连接只作废内部那一份，外部与桌面端的就绪信息留着」（`status.info.ownership` 是界面那颗「打开」按钮的判据）。
- [controlPanelHost.test.ts](<controlPanelHost.test.ts>) — 控制面板宿主：共享设置的监听、逐字段校验与作用域写回（machine 写用户级、`autoConnect` 保留已有覆盖层）、单例标签创建 / 恢复 / 释放、面板消息验形、诊断脱敏与宿主侧复制、动作映射到控制器、仅在可见时按便宜快照推送变化且不触发强制探测、关闭后清理订阅。
- [controlPanelModel.test.ts](<controlPanelModel.test.ts>) — 控制面板纯模型：草稿与宿主值的差异比较、字段校验、待生效配置的快捷动作映射与内部 / 外部 / 桌面卡片状态派生（待生效新命令只能断开本窗口连接，证书按实际目标，桌面端不提供系统证书重连）。
- [controlPanelUi.test.ts](<controlPanelUi.test.ts>) — 控制面板界面的隔离 jsdom 回归：宿主状态帧驱动的渲染与保存、含令牌命令脱敏后的保存结算与拒绝回帧提示、未保存草稿在整份状态推送后保留、聚焦诊断、复制反馈、页首日志、外部令牌按钮与切换/启动按钮标签、中英文及响应式样式（容器查询三列/两列/单列），并逐字核对预览夹具与真实宿主 `buildControlPanelViewState` 产物一致；不连接真实 DSH、不证明真实浏览器布局。
- [connectionStop.test.ts](<connectionStop.test.ts>) — 连接收场的**接线**：档位只在控制器账本拼（控制器不直接调管理器的停止入口）、回调身份判据走轮次、两道闸归账本；另一半是管理器侧的心跳兜底顺序与 `release` 同时断与挡，以及无活内部控制连接时不停止、不重启。
- [connectionAttempts.test.ts](<connectionAttempts.test.ts>) — 连接收场的**行为**（真 `ChatController` + 假客户端 / 假服务端）：等待中停止、换目标留着同后台占用、旧客户端迟到回调不许写状态、收场不重复 dispose、迟到完成不覆盖新连接、叫停后心跳不接回、显式动作重连、停止与重启只走本窗口已有的活内部控制连接，以及模块面的终止顺序与「放弃一轮不动不属于它的连接」；另覆盖内部认证成功后首次模型目录 / 会话列表的证书终态不被吞、普通业务错误仍容错、旧轮迟到不污染新轮，以及内部 self / peer 的 HTTP 认证或 WSS 证书终态交还 supervisor 占用而外部不额外交还。
- [clientDispose.test.ts](<clientDispose.test.ts>) — `DshClient.dispose()` 真能停掉自己的无限重连。
- [modelCatalogRoute.test.ts](<modelCatalogRoute.test.ts>) — 端点换代的双读：模型目录（`models/catalog` ↔ `session/modelCatalog`）与原生桌面打开（`desktopFiles/*` ↔ `session/canOpenWorkspacePath` / `openWorkspacePath`）新名优先、仅「端点不在」才回退并记住可用代，传输失败不回退。
- [sessionHistoryRoute.test.ts](<sessionHistoryRoute.test.ts>) — 历史分页端点换代（`session/events` 优先，缺路由才回退 `session/page` 并记住可用名）：真 HTTP 服务上验证新服务端直连、旧服务端 404 或网关信封回退、传输失败不回退、两端都缺不改记忆、服务端升级后切回新名。
- [autoConnectConfig.test.ts](<autoConnectConfig.test.ts>) — `dshChat.autoConnect` 改动即时生效、只更新自动路径的许可，不提示重载窗口，也不再触发连接。
- [autoConnectOnce.test.ts](<autoConnectOnce.test.ts>) — **自动连接只在扩展启动时做一次**（真 `ChatController` + 假客户端 / 假服务端）：重复调用只一条链、关掉不自动连、迟到的激活期选路给用户动作让位、心跳只接上（`start: false`）不拉起、改开关不触发连接、`ready` / 恢复早于激活期连接时先留着 hint 并在连上后接回历史会话；首次手动新建保存桌面端粘性目标，换端口后只接上新端点、不启动；另覆盖控制面板的 F1 地址归属 / 配置分离、刷新只读与断开当前窗口的回归。
- [supervisorPolicy.test.ts](<supervisorPolicy.test.ts>) — 启动 / 重连决策：没许可不许拉起、复用优先；等待途中排除退场状态，启动决策遇到仍存活的退场后台不另起；无活内部控制连接时不临时接入停止或重启，停止世代绑定该活连接，并发合并不改记账、同代不回连而新代可接入；切桌面端立即交还内部 socket；身份查询、启动复查、决策等待与 socket 收尾均不能越过取消、释放或目标切换，取消后释放启动锁；桌面端初始发现期间停止 / 释放后的迟到结果不得启动应用或发布就绪，释放后不能复活。
- [supervisorNoRespawn.test.ts](<supervisorNoRespawn.test.ts>) — 管理器级**不被自动拉起**（真 socket 假守护进程、假启动器、隔离会合目录）：多窗口同生共死（A 窗口经活控制连接请求停止后 B 收到 `goodbye(stop)` 且三轮心跳 0 次 spawn）、socket 瞬断只复接现有那套、后台终结后回按钮态不复活、许可与显式 `start: true` 语义不变。
- [supervisorProtocol.test.ts](<supervisorProtocol.test.ts>) — supervisor 会合协议（状态文件 / 启动锁 / socket 寻址）与运行时解析。
- [supervisorClose.test.ts](<supervisorClose.test.ts>) — 控制连接主动关闭先冲刷写队列：真 socket 验证 hello 后的 stop 完整送达，且不触发意外断线回调。
- [supervisorErrors.test.ts](<supervisorErrors.test.ts>) — 守护进程错误上报器的三条纪律（两处都发、互不影响）。
- [queueOrder.test.ts](<queueOrder.test.ts>) — 待发送队列显示形态：插话排在排队上方、带附件的行首芯片。
- [queueHover.test.ts](<queueHover.test.ts>) — 队列行实测溢出时用原生 title 展示全文，不加展开按钮或自绘浮层。
- [queueView.test.ts](<queueView.test.ts>) — 队列项视图映射：`inbox` 投影与旧线格式折算结果必须一致。
- [queueRestore.test.ts](<queueRestore.test.ts>) — 「取回重新编辑」的完整语义（真 `ChatController` + vscode stub）：摘除回显先于 RPC resolve 仍要还原、切换会话写回原会话、remove 失败不回填、**附件还原不了就整条不摘**（durable 文件缺回执 / 图片字节取不到 / 两者混合：队列与草稿原样 + 按会话提示）、纯 durable 图片完全可还原的对照、草稿追加按肯定身份去重（同名同字节不同图、同路径不同回执都不合并）。
- [jobObserve.test.ts](<jobObserve.test.ts>) — 后台任务实时输出的累积口径与面板接线。
- [jobsKill.test.ts](<jobsKill.test.ts>) — 后台任务停止按钮两段式状态机与接线 / 样式。
- [jobsOrder.test.ts](<jobsOrder.test.ts>) — 后台任务名册排序口径（官方 `ordered()`）。
- [jobView.test.ts](<jobView.test.ts>) — 任务名册、单任务输出流、端点缺失判据，以及任务标题、操作提示与原命令复制的 DOM 回归。
- [schedule.test.ts](<schedule.test.ts>) — 自动化任务（`schedule`）：目录与编辑基准收窄 / 执行记录与变更结算 / 频率与相对时间 / 运行时间草稿与提交 / cron 方言 / 时区清单 / 接线与样式。
- [scheduleProjects.test.ts](<scheduleProjects.test.ts>) — 真控制器注册表及界面 bridge 生命周期：工作区身份、同路径候选、无会话目录、标题清空、顺序与连接世代隔离。
- [trajectoryResultWatch.test.ts](<trajectoryResultWatch.test.ts>) — live 结果观察的真实请求体、取消 / 重连 / 迟到回调隔离、合法空 JSON 值与界面订阅。
- [scheduleManage.test.ts](<scheduleManage.test.ts>) — 自动化任务的管理面：目录新字段（目标 / 执行中 / 投递间隔）、归属过滤、编辑草稿与冲突重放、创建请求体、宿主边界校验、客户端载荷、结算账本（迟到帧）、状态机与界面 / 文案接线。
- [scheduleEditor.test.ts](<scheduleEditor.test.ts>) — 自动化任务详情区：编辑状态机（相对基线的 dirty / patch、保存成功推进、冲突重放）、变更入口策略（unknown 代际 / 目录读取中 / 执行中 / 归档 / 投递间隔）、操作标识与执行记录迟到帧、目标会话占位与归档提示、工作区候选及缺失状态的双语渲染。
- [schedulePicker.test.ts](<schedulePicker.test.ts>)／[schedulePickerBrowser.tsx](<schedulePickerBrowser.tsx>) — 真实编辑器与日期、时钟浮层的离线 DOM 回归，覆盖视口定位、秒精度、时区、键盘、焦点与关闭。
- [scheduleConcurrency.test.ts](<scheduleConcurrency.test.ts>) — 变更路由的上下文隔离（驱真控制器 + 假客户端）：成功先读回目录再结算、刷新失败仍结算、换绑 / 换连接后不写旧域且结算标 stale、当前上下文 404 才降级、冲突后重读、能力未确认时禁止发送工作区 ID。

### 附件 / 图片 / 引用

- [pathInsert.test.ts](<pathInsert.test.ts>) — 附件归类（`classifyPath`，含**进不了内容块的图**＝ 变成文件附件 + `notInlined` 原因）+ 路径插入光标处 + `@` 目录块的整段替换（含引号空格目录的闭引号边界，真实临时文件）。
- [attachments.test.ts](<attachments.test.ts>) — 扩展名 → mediaType 纯映射、`showOpenDialog` 跨平台约束、拖放 / 粘贴两条字节通道、**图片去向**（进不了内容块改按文件上传、五项判据与整批额度、提示标记形状）、三个入口共用的 `planIntake` 与发送装配、**发送门与装配同源**（允许发送 ⇔ 文件都会进 prompt）。
- [attachmentLifecycle.test.ts](<attachmentLifecycle.test.ts>) — 附件草稿的归属、上传生命周期与**提交租约**：账本 module 的移走 / 归还 / 交接 / 释放（含越过告警阈值只记日志不销毁）与真控制器的受控 Promise 上传链（切会话结算、就绪才提交、未就绪 send 被拦、失败回填、失败行重发带真回执、窗口下线与撤回的回收口径），以及图片读取协议的缓存、升级 / 回滚重协商与非格式错误不重试。
- [attachIntakeGate.test.ts](<attachIntakeGate.test.ts>) — 附件接入的**会话门**：点附件时没有目录 / 后台未连接 / 会话未就绪三档直接拒收（连文件框都不弹）与对应提示、断线拒收通知按会话隔离（未绑定时共享）、混批一并拒收、正常空态只弹文件选择框并照旧上传、宿主 `send` 兜底重推草稿。
- [clipboardPaths.test.ts](<clipboardPaths.test.ts>) — 系统剪贴板路径读取的判据（解析、大小上限、目录粘贴、shell 顺序：7 优先以免每次粘贴付 5.1 的一秒启动）。
- [pastedImageNames.test.ts](<pastedImageNames.test.ts>) — 粘贴图片的会话内编号名（`图N.png` / `imageN.png`）：编号识别、起始编号的基线、只改图片、被拒条目不编号。
- [imageSize.test.ts](<imageSize.test.ts>) — 四种图片格式的头部宽高解析（含截断 / 0 边长 / 未知格式一律返回 undefined 的放行口径）。
- [references.test.ts](<references.test.ts>) — `@path` 引用文本的拼写规则，含分隔符、目录引号、Windows 绝对路径盘符归一与 POSIX 相对文件名保真。
- [selection.test.ts](<selection.test.ts>) — 编辑器选区 → 行号区间（「下一行行首结束要少算一行」边界），以及芯片悬停预览的归一 / 截断 / 保留缩进。
- [selectionContext.test.ts](<selectionContext.test.ts>) — 编辑器选区芯片：按会话执行目录折算、发送拼接、三档开关（含旧布尔迁移）、过期收起帧与中英文渲染（悬停查看完整发送引用和原文预览）。
- [selectionDelivery.test.ts](<selectionDelivery.test.ts>) — 直接驱动宿主选区模块：首次补壳、占位的发送资格、已取出引用不随绑定或焦点改写，以及只读副本的目录与原连接复核。
- [selectionSend.test.ts](<selectionSend.test.ts>) — 真控制器：芯片投递、恢复窗口迁移、防抖和收起、命令与引用隔离、发送前目标复核及失效回填、执行主机世代与远端只读 hostId 打开、本机原件/外部程序/改动快照/reveal/引用限制、空壳认领期间的草稿与附件保护及断线重发。
- [imageAttachments.test.ts](<imageAttachments.test.ts>) — 图片链路适配器侧：`attachmentId` → data URL 异步补字节。
- [imageFiles.test.ts](<imageFiles.test.ts>) — 图片地址 → 字节与保存对话框默认文件名（扩展名按真实媒体类型）。
- [imageRender.test.ts](<imageRender.test.ts>) — 会话图片渲染断言（服务端渲染出 HTML，覆盖三处来源）。
- [imagePreview.test.ts](<imagePreview.test.ts>) — 原图浮层的缩放方向 / 上下限 / 光标锚定 / 拖动边界 / 复原端口，以及滚轮、指针、右键菜单与样式的接线。
- [localImages.test.ts](<localImages.test.ts>) — 正文图片经执行世界 `stat` + 认证 `/api/file` 取字节：同形同名不读本机、根外/缺 cwd 交 Host、UNC/控制字符拒绝、权限未知不伪装删除、全部引用只限并发不截断、单图大小交 Host、远端主机同 `hostId` 走 `readBytes` 不调用 `/api/file`。

### 视图与界面行为

- [permissionIcons.test.ts](<permissionIcons.test.ts>) — 四档官方权限 SVG 的渲染断言：路径与属性指纹、Regular 描边、设计像素尺寸和权限档位接线。

- [markdown.test.ts](<markdown.test.ts>) — 正文 SSR 行为：任务列表、表格、原始 HTML 字面、软硬换行、查找分隔、图片 title / 三属性 / 危险 scheme、Windows 目标与 CJK 加粗；断言用户真正看到 / 点到的 HTML，不再检查净化源码形状。
- [math.test.ts](<math.test.ts>) — 完成态数学解析事实：保守金额、权威围栏闭合、容器 raw 与有效 TeX 分离、容器边界、phase 与 MathView 接线，以及与 vendor `parseGfmWithMath` 去事实键后的树等价。
- [mathRender.test.ts](<mathRender.test.ts>) / [mathDomBrowser.ts](<mathDomBrowser.ts>) — 无 DOM / 超长 / 未闭合守卫，以及隔离 jsdom 中的 KaTeX → 官方 React → React DOM 完整链：中文 / 表格、官方树对拍、错误回退、独立宏表、危险命令、普通代码字面、迟到结果和 raw / 已排版选区冻结。同一入口可在 Chromium 运行，补 jsdom 缺少 `MathMLElement.style` 的语料；不以 jsdom 证明字体、布局或辅助技术。
- [mathView.test.ts](<mathView.test.ts>) — MathView / 正文接线的 SSR 与 display 所有权：四定界符、金额、未闭合 / 超长原文回退、math 围栏与 tex / latex 分流、段落 / strong / emphasis / link / 引用 / tight-loose 列表 / 表格 / 脚注的 display 切段与逻辑换行、无 p 包 div 与危险原文；不冒充真实浏览器异步 / 选区验收。
- [markdownSource.test.ts](<markdownSource.test.ts>) — 代码块源文逐字符：围栏 / 缩进 / 引用与列表前缀 / tab 视觉列 / CRLF / 尾空行 / 未闭合 / NUL 与部分 tab 组合。
- [highlight.test.ts](<highlight.test.ts>) — 官方高亮适配：完整路径语言表对拍、21 种语言样例、官方逐字符颜色 / 字形对照、CRLF / 空行 / 尾空白 / NUL 保真、有界缓存、并发去重与超限回退。
- [highlightGrammarFailure.test.ts](<highlightGrammarFailure.test.ts>) — 通过真实分包构建验证语法导入与注册失败时的纯文本回退、并发隔离、重试和缓存，并检查上游源码失配时构建中止。
- [highlightDom.test.ts](<highlightDom.test.ts>) / [highlightDomBrowser.tsx](<highlightDomBrowser.tsx>) — 官方高亮经正文、read / write / edit / workflow / inspect 工具生产组件落地；异步语法、迟到结果、选区节点保留与受控主题。隔离 jsdom 只补空几何端口，不证明布局；同一入口用于真实 Chromium。
- [selectionRange.test.ts](<selectionRange.test.ts>) — 选区相交判据：折叠 / 跨边界 / 多 Range / 无 `intersectsNode` 回退 / detach，以及脱树 Range 不导航；不替代真实 DOM 验收。
- [footnotes.test.ts](<footnotes.test.ts>) — GFM / mdast 脚注：首次与重复引用、缺定义、重复定义 last-wins、代码与转义、嵌套、仅有定义。
- [fileLinks.test.ts](<fileLinks.test.ts>) — 正文文件链接三段链路（判定 / DOM 落地 / 样式）。
- [pathInfo.test.ts](<pathInfo.test.ts>) — 文件链接悬停目标信息的离线范围与回帧：未就绪不发请求、在途去重、缓存命中、只认本次路径、换执行目录 / 工作区 / 连接 / 会话清缓存与迟到帧拒收、坏回帧负缓存。
- [fileLinkPaths.test.ts](<fileLinkPaths.test.ts>) — 正文链接里 Windows 盘符前多出的 `/`（`/D:/…`）：按执行目录归一、POSIX 与未知执行目录原样，配合解码 / 行号定位的先后关系、悬停展示与宿主接线（结构断言，非行为断言）。
- [linkHovers.test.ts](<linkHovers.test.ts>) — 文件打开端口与发帧：点击动作、悬停标题、策略、词典、平台标签，覆盖所有入口共用的文件链接分派（特殊类型普通单击固定 choose、Alt 只发 real:true、Ctrl/Cmd 交付 default、恒显示两档提示）、改动与补丁目标的跳转 / 看改动普通单击及修饰键打开、switch 关闭 / 开启下的悬停提示。
- [patchDiffJump.test.ts](<patchDiffJump.test.ts>) — 多文件补丁目标到 diff hunk 的定位：绝对 / 相对、Windows / POSIX 路径、同一文件多 hunk、移动目标、无对应改动与唯一后缀认领。
- [localPath.test.ts](<localPath.test.ts>) — 本机原件打开：内部、桌面端与外部回环地址，非回环不探测同名文件，大文件与缺失大小不预读，原连接只读回退。
- [fileOpenChoice.test.ts](<fileOpenChoice.test.ts>) — 正文文件打开的控制器测试：选择与取消、扩展名清单与记忆（只读副本 / 本机原件两档）、旧设置迁移、绑定过期、VS Code 档本机原件 / 只读与回退、外部原件校验与跨平台启动命令。
- [fileOpenClick.test.ts](<fileOpenClick.test.ts>) / [fileOpenClickBrowser.tsx](<fileOpenClickBrowser.tsx>) — 文件打开端口和单步选择框的 jsdom 点击回归：各入口发帧、悬停、多文件补丁目标的节点内跳转与修饰键、勾选、取消及新请求重置。
- [autoScroll.test.ts](<autoScroll.test.ts>) — `.chat-scroll` 自动滚动行为断言（真调用纯状态机）；末尾一节把阅读定位端口接到真 `AutoScrollPort` 上验「先放跟随再落位」。
- [wheelZoom.test.ts](<wheelZoom.test.ts>) — Ctrl + 滚轮缩放：滚轮折步数、字号范围、缩放前后守住阅读位置，以及宿主的即时推送、停手才写设置、写回哪一层与写失败回退。
- [readingPlacement.test.ts](<readingPlacement.test.ts>) — 阅读定位端口行为断言：release 在写 `scrollTop` 之前、无效目标 no-op、取历史前后各放一次、300 帧跟踪与手势让位、查找两帧等待期的手势 / 切会话 / 换元素竞争（可注入 DOM 与帧源，真调用）。
- [nodeOpen.test.ts](<nodeOpen.test.ts>) — 折叠节点展开态 + 过程折叠新口径（主动点开跑完不收回、新盒子贴底）。
- [turnProcess.test.ts](<turnProcess.test.ts>) — 工作步骤的过程分组、活动摘要与组标题（对齐官方 `ui-chat`）：回复与提示切出过程组，摘要按工具类别计数（次数不决定折叠），运行中显示最近活动与实时详情，已结束按类别拼摘要。
- [transcriptView.test.ts](<transcriptView.test.ts>) — 工作步骤展示的取值归一化与四档策略表：合法档位原样使用，旧值 `normal` / `expanded` 按 `detailed` 展示，无效值与原型链名字回退官方默认档；四档能力逐项固定，宿主 `settings/describe` → patch → 外观接线与旧阈值配置移除。
- [transcriptModes.test.ts](<transcriptModes.test.ts>) / [transcriptModesBrowser.tsx](<transcriptModesBrowser.tsx>) — 独立 jsdom 里用生产 `Message` 与真实 DOM 点击验证四档展示：折叠、分组、已结算推理预览、程序调用行与仅最终回答；离线且不连接 DSH，同一入口可在 Chromium 运行。
- [todoCollapse.test.ts](<todoCollapse.test.ts>) — 「任务清单」面板折叠：默认展开、收起只留当前执行项（没有在执行的则留最后执行过的那条；全 pending / 空清单不挂条目）、抬头箭头展开朝下 / 收起朝上。
- [turnFiles.test.ts](<turnFiles.test.ts>) — 轮尾文件两行的去重口径（交付行说了的不再重复）。
- [turnRail.test.ts](<turnRail.test.ts>) — 轮次横条数据层：`turnOutline` 投影铺底 ∪ 已加载窗口；跳转策略（首枚刻点置顶、no-op 闸门、无 running、动作全走阅读定位端口）在末节接线断言。
- [panelTitle.test.ts](<panelTitle.test.ts>) — 编辑区标签标题与窗口身份读法（不恒写 `DSH`、重载后不交叉）。
- [pathDisplay.test.ts](<pathDisplay.test.ts>) — 单行标题里路径拆分与省略口径（文件名不参与压缩），以及候选 / 「上一层」行悬停标题的完整绝对路径解析（绝对与 cwd 两侧都按根锚定语义消掉 `..`）。
- [segment.test.ts](<segment.test.ts>) — 思考档位分段控件列数（≤4 档一行、5/6 档均分两行）。
- [pickerFocus.test.ts](<pickerFocus.test.ts>) — 模型弹层「打开即定位到选中项」：起点判定、方向键移动（只走模型列表这一段）、高亮样式可见，以及「滚动只归模型列表、思考档位区常驻在滚动容器之外、模型不支持可选档位时整块（含分隔线）不渲染」的结构与样式契约；另钉住搜索栏常驻在列表之外、打开即聚焦搜索框、关闭交还触发按钮，以及方向键对搜索框的例外。
- [modelSearch.test.ts](<modelSearch.test.ts>) — 模型弹层搜索的过滤规则：名 / id / 提供商四层命中面、不区分大小写、多词同时命中、保持目录次序、丢弃分不出内容的组与中文命中。
- [toolbarFit.test.ts](<toolbarFit.test.ts>) — 顶栏固定收起顺序与宽度边界，底栏默认与自定义档位分配，极窄保底与布局盒判据；使用可注入观察者验证节点替换、幂等挂载、StrictMode 重挂与清理，并覆盖旧生命周期的负对照。
- [toolbarPreferencesHost.test.ts](<toolbarPreferencesHost.test.ts>) — 特殊配置命令的视图路由、偏好归一化与持久化、多视图同步和保存失败恢复；文件打开偏好含单击开关的修改 / 重置与旧 `openRealFileOnClick` 用户级迁移。
- [specialPreferences.test.tsx](<specialPreferences.test.tsx>) — 特殊配置面板的页签切换与页签记忆、文件打开方式顶部开关与文件类型编辑（添加 / 筛选共用输入框、完全匹配禁用添加）、恢复默认交互。
- [specialPreferencesBrowser.tsx](<specialPreferencesBrowser.tsx>) — 在离线浏览器中挂载特殊配置面板，模拟用户交互及宿主回帧（含添加 / 筛选共用输入框、无匹配添加与回帧焦点交接）。
- [bookmarks.test.ts](<bookmarks.test.ts>) — 按对话收藏回答：存储口径、宿主写入与删除清理、抽屉与跳转。
- [bookmarksBrowser.tsx](<bookmarksBrowser.tsx>) — 在离线 DOM 里挂载收藏按钮、抽屉与跳转 hook。
- [moreActions.test.ts](<moreActions.test.ts>) — 顶栏更多操作菜单的入口、路由与键盘交互回归。
- [moreActionsBrowser.tsx](<moreActionsBrowser.tsx>) — 在离线浏览器中挂载更多操作菜单并记录动作。
- [connectView.test.ts](<connectView.test.ts>) — 连接条三类状态、已连接但服务没有响应时的提示、文案与按钮矩阵。
- [serverLiveness.test.ts](<serverLiveness.test.ts>) — 服务无响应的判定：连续拍数、重叠探测、WebSocket 消息与 Ping 恢复、旧连接迟到帧隔离。
- [contextMenu.test.ts](<contextMenu.test.ts>) — 会话右键菜单判据、「引用」落点算术、保存建议文件名；真实快捷复制处理器覆盖 Ctrl / Cmd、跨消息空白换行保真、编辑焦点、修饰键、组字、重复与已处理事件、选区包含性和空选区让路。
- [nodeCopy.test.ts](<nodeCopy.test.ts>) / [nodeCopyBrowser.tsx](<nodeCopyBrowser.tsx>) — 独立 jsdom realm 点击生产节点按钮，核验思考 / 注入 / 技能 / 命令 / 提示 / 未知块、审批 / 待答问卷 / 计划 / 计划记录的复制载荷、空内容让路、助手只在轮尾复制最后一段正文（中间正文不挂按钮、不跨工具拼接）、用户整条复制与流式选区冻结渲染。可同入口在 Chromium 运行；不连接真实 DSH、不验证系统剪贴板。
- [copyFeedback.test.ts](<copyFeedback.test.ts>) — 复制反馈收口：`copy` 帧只有一个发射点、所有复制按钮都走同一个 `CopyButton`（图标按钮、无文字标签）并逐文件清点数量（含助手轮尾、内容节点、交互卡与既有工具 / diff / 代码入口）、1s 状态机只在 `copyFeedback.ts`；非按钮入口（右键菜单 / 选区快捷键）提示的落点、替换、自动消失与样式约束（提示层只闪对勾、不抢指针、压过右键菜单、动画时长等于 `COPIED_MS`、成功态特异性能压过容器的 Muted 色）。
- [questionFlow.test.ts](<questionFlow.test.ts>) — 问卷展示口径：一次展开 vs 依次问答（`dshChat.questionBatch`）；问卷记录复制载荷 `questionReplyText`（多选、自定义答案、没答写「已跳过」、计划审阅、题头去重）。
- [questionRender.test.ts](<questionRender.test.ts>) — 问卷卡片 SSR 渲染；已答节点默认收起与题数、展示阈值无关。
- [approvalQuestionFixtures.ts](<approvalQuestionFixtures.ts>) — 权限问卷的共享夹具：支持记忆的应用访问、仅本会话有效的系统输入以及缺少展示文案的变体。
- [approvalQuestion.test.ts](<approvalQuestion.test.ts>) — 授权意图（`intent.kind = approval`）的收窄与作答：目标 / 范围 / 两个动作 label、`remember` 两方向、旧 `always` 兼容、异常 / 多题 / 有 `wait` 时退回通用问卷，以及宿主线格式验形与摘卡接线。
- [approvalQuestionRender.test.ts](<approvalQuestionRender.test.ts>) — 授权卡 SSR 渲染：目标、范围、双语展示文案、默认不记忆、应用风险说明、系统输入授权和远端图标过滤。
- [approvalQuestionBrowser.test.ts](<approvalQuestionBrowser.test.ts>) / [approvalQuestionBrowser.tsx](<approvalQuestionBrowser.tsx>) — 独立 DOM realm 点击生产授权卡：默认只回普通 approve label、勾选记忆后按方向回 `remember` label、重复点击只发一笔、系统输入无勾选框；不连接真实 DSH。
- [questionRecord.test.ts](<questionRecord.test.ts>) / [questionRecordBrowser.tsx](<questionRecordBrowser.tsx>) — 独立 DOM realm 点击生产 Message 的 tool/question 记录入口，验证中英文、阈值/坏值、逐题前后复看、只读权威答案、整组复制、配置/题数变化与填写提交后的记录交接；同入口可在 Chromium 执行，不连接真实 DSH。
- [toolRowRender.test.ts](<toolRowRender.test.ts>) — 工具节点渲染断言：技能正文、读 / 写 / 编辑与技能的行头动作和提示、write 预览与 diff 交接、终端退出状态与无状态结果回退。
- [writePreview.test.ts](<writePreview.test.ts>) — 同一生产解码接口的完整／不完整 JSON、每个二段切点及逐字符切分、转义／代理对／CRLF／末尾空白、根键与嵌套干扰、无效回退、身份／替换重置、重放及大文本追加。
- [codeBlock.test.ts](<codeBlock.test.ts>) — 代码块默认折展：超过 20 行默认收起（含 `aria-expanded` 与完整正文），20 行及以内没有折展入口、保持展开；SSR 在 settled / streaming 都不初始化高亮引擎，输出纯文本。
- [modifierHeld.test.ts](<modifierHeld.test.ts>) — Ctrl/Cmd 全局修饰键状态：按住时给可打开文件节点加下划线的根类来源、指针事件补键盘焦点缺席、失焦 / 页面隐藏清理与引用计数卸载。
- [planReview.test.ts](<planReview.test.ts>) — 计划审阅（`exit_plan_mode`）请求的识别与收窄规则。
- [pendingInteraction.test.ts](<pendingInteraction.test.ts>) — 待处理交互的选举与抑制（官方 `registerPendingInteraction` 优先级）。
- [pendingInteractions.test.ts](<pendingInteractions.test.ts>) — `dsh/pendingInteractions.ts` 的四条内部规则（真 API 断言）。
- [presetDisplay.test.ts](<presetDisplay.test.ts>) — Agent 预设展示文案折叠（新代走官方词典、旧服走上一版词典、`unavailable` 历史回显、配置匹配名与唯一选项判据）。
- [presetMatch.test.ts](<presetMatch.test.ts>) — 配置项 `dshChat.agentPreset` 认 id 也认显示名（新版与旧版中英名、撞名取第一个、认不出原样传）。
- [agentPresetSettings.test.ts](<agentPresetSettings.test.ts>) — 宿主预设目录接线：`ui-agent-preset.chatEnabled` 隐藏内置聊天、关闭开关清理暂存选择、旧服保留 `ui-settings.enabled` 与配置名称折算。
- [agentPresetChipBrowser.test.ts](<agentPresetChipBrowser.test.ts>) / [agentPresetChipBrowser.tsx](<agentPresetChipBrowser.tsx>) — 预设胶囊的连点行为：回帧前改点回旧档（或连点两档）时末次选择照样发出，在途与生效值去重由宿主负责；独立 jsdom 真实点击生产组件，不连接真实 DSH。
- [mentionCandidates.test.ts](<mentionCandidates.test.ts>) — `@` 候选两条帧：文件先到先渲染、对话各自结算；判定位 `resolved` 与 `query` 同一批收下、换查询即归零；宿主下发的「上一层」行保持首行且不重复合成；工作区外筛选的五档近似与两道上限的关系。
- [fileRefListing.test.ts](<fileRefListing.test.ts>) — `@` 目录补全与工作区外发现：服务端顺序与去重、绝对路径与相对 `..`、父目录行、UNC / 符号链接 / 盘根边界，非回环连接只保留服务端结果。
- [localAccess.test.ts](<localAccess.test.ts>) — 本机 FS 访问：每次查询共用 1500ms 预算、全局未完成操作上限、排队与作废、过期结果丢弃及路径形态判据。
- [mentionResolve.test.ts](<mentionResolve.test.ts>) — `@` 候选抑制：本机路径、行号区间与会话引用；非回环连接或远端执行主机不按本机同名路径抑制，换主机丢弃旧候选，盘符裸写与不支持的根形态不误判。
- [mentionNav.test.ts](<mentionNav.test.ts>) — `@` / `/` 补全规则集、「上一层」导航（工作区内回退、M2 宿主下发行、M3 含 `..` 的段算术与根止步、陈旧帧不掺入其候选）、`@` 块的两层判定（块认得出来 + 抑制门：浏览入口恒弹、判定说能引用就不弹；带引号空格目录解包整块）、刷新期间原地留屏（只换一次内容、留屏期间键位与点击冻结、换块与触发词消失后不复用）、焦点回到输入框算新编辑动作、目录块整段替换与候选行的悬停完整路径；斜杠链接定位草稿或插入命令后复用原生补全，无额外筛选框，官方描述双语；完整命令 / 技能块内（含名字中间与末尾、从参数区移回）不主动弹，半截前缀仍弹，显式请求例外；执行真实请求 effect 验证包装标点命令的定位、聚焦与筛选，真实 hook 与同一 nativeEvent 的 ESC 兜底链覆盖组字放行。
- [mentionLinks.test.ts](<mentionLinks.test.ts>) — 正文里 `@` 引用的判定：文件 / 目录按形状，会话按「草稿里的原始 token」或「已发出消息的 `sessionRefs` 清单」两种来路。
- [mentionLinksUi.test.ts](<mentionLinksUi.test.ts>) — 引用与目录确认的斜杠渲染成行内链接，覆盖命令筛选/技能文件打开分派、路径与会话区间排除、官方六项双语及原文回退、包装标点与路径边界、`.mention-link` 行内样式。
- [emptyComposer.test.ts](<emptyComposer.test.ts>) — 空态下 `/` 命令栏与 `@` 候选的行为级回归（空态就绑在壳上，菜单读它、不另建），以及官方命令身份与技能 Markdown 路径过线。
- [composerSend.test.ts](<composerSend.test.ts>) — 发送按钮的手势链路：按住 Ctrl / Cmd 时文字换成这一次真会走的那条路、点按钮发加速手势（真事件链 + 真 `Composer` 渲染），空闲仍发送、运行中正文与附件都没有仍是停止，只有附件也能发；**附件未就绪只置灰**（保留排队 / 插话文案、外层悬停给原因），不把生成中的发送变成停止。
- [escapeOwner.test.ts](<escapeOwner.test.ts>) — ESC 归属链：手写事件链驱动真处理器（轨迹绘图区 `timelineEscape` + window 兜底 `escapeFallbackListener`），钉住菜单 > 原图 > 抽屉 > 并列浮层的先后、元素层消费后不停止生成、**只有会话页占据前景才停止**（轨迹页与抽屉在前景时不中止会话）、兜底唯一挂点与注销清理；原生 / 合成事件组字标记均放行，不关闭浮层、不停止、不阻止输入法默认行为。
- [blankSessionReuse.test.ts](<blankSessionReuse.test.ts>) — 「空态必有壳、首条消息发给谁」：`reusableBlank` 的本地 blank 位（不许把已经说过话的会话当空壳接回来）、空壳上选的模型留得住、已经在一条空壳上再点「+」是完全 no-op、**空壳由窗口共享**（第二个窗口接回同一条，并发进入也只落一条）。
- [blankSessionNoop.test.ts](<blankSessionNoop.test.ts>) — 历史空壳跟随流持有写锁时不额外创建会话；已停在空壳上点「+」完全 no-op，不清草稿、不修改选择、不发 RPC；无壳 / 内容会话则复用或新建，支持窗口共享。
- [blankPresetAdopt.test.ts](<blankPresetAdopt.test.ts>) — 空壳认领、窗口共享与失效预设恢复；`unavailable` / `legacyIds` 里的隐藏预设不当作失效；写锁竞争导致认领返回其他 ID 时，窗口绑定与消息目标不变；历史会话的实际预设查询、切换、锁定与迟到回执隔离。
- [subagentPanel.test.ts](<subagentPanel.test.ts>) — 子代理切换入口在标题上：标题点击展开「顶层会话 + 多层子代理树」，计数提示保留，当前行不可再点。
- [sessionMark.test.ts](<sessionMark.test.ts>) — 标题栏会话类型标识：只认窗口绑定的子代理上下文，真渲染单气泡与双气泡两套轮廓，并核对标题栏接线、统一中性色、中英文名称与预览夹具。
- [subagentSwitch.test.ts](<subagentSwitch.test.ts>) — 子代理页切换的行为级回归：兄弟 / 多层树任意一层都能切，目标父会话与真实模式来自血缘索引，父目录随行且回收后回填到屏；树行显示名（list-only 标题 / 真 label 优先 / 后续标题变化）、索引节点完成未读与读后消除的最后一帧 wire patch，以及旧连接迟到的父目录 / 目录 RPC 不回填索引。
- [subagentTree.test.ts](<subagentTree.test.ts>) — 子代理树的组装与界面计数：先序 / 层级、父链断开与环截断、当前会话多层后代计数、`subagentTree` 走会话状态片段。
- [subagentRowState.test.ts](<subagentRowState.test.ts>) — 子代理目录行的显示状态（生成中 / 已完成 / 可继续 / 一次性 + 状态点色调）：驻留状态的到达顺序、进出子代理页、已读位与界面口径。
- [subagentTitle.test.ts](<subagentTitle.test.ts>) — 子代理显示名：目录条目缺 label（workflow 派发的子代理）时默认显示会话标题，且来源重放 / 重新打开菜单 / 子域回收后都不退回会话 id。
- [subagentOrder.test.ts](<subagentOrder.test.ts>) — 子代理目录按用户消息时间与一轮收尾取新，进出子代理不改变先后；列表缺席、普通化、删除、归档与收线时清理，等待期实时证据保护索引、计时与排序，覆盖并发列表按序和逆序返回。
- [subagentTiming.test.ts](<subagentTiming.test.ts>) — 子代理计时（`subagentTiming` 投影）：运行 / 中断 / 结束 / 旧版缺 `lastTurnEndedAt` 的界面读法，列表 hint 覆盖未打开 scope、live 投影更新与旧水位不覆盖，计时不参与排序。
- [subagentHover.test.ts](<subagentHover.test.ts>) / [subagentHoverBrowser.tsx](<subagentHoverBrowser.tsx>) — 独立 jsdom realm 渲染生产子代理目录行，核验悬停期间原生 `title` 零改写（提示不每秒重弹）、行 DOM 节点不被替换、行尾秒数继续独立前进，以及运行中 → 停止只改一次（换成投影 `through` 口径）、移出重入取新值、键盘聚焦不冻结、中英文案与两行换行；同入口可在 Chromium 执行，不证明浏览器原生提示的绘制，也不连接真实 DSH。
- [activity.test.ts](<activity.test.ts>) — 顶栏子代理 / 后台任务入口「有东西在跑」判据（只认活的那份数据）。
- [occupancy.test.ts](<occupancy.test.ts>) — 上下文占用环：常驻显示、每轮刷新、口径唯一。
- [cacheHit.test.ts](<cacheHit.test.ts>) — 会话累计缓存命中率、缺数据隐藏与工具栏 / 悬停读数同源。
- [composerMention.test.ts](<composerMention.test.ts>) — 草稿引用镜像逐字还原、可解析目标上色与文本域排版一致。
- [composerHeightBrowser.test.ts](<composerHeightBrowser.test.ts>) / [composerHeightBrowser.tsx](<composerHeightBrowser.tsx>) — jsdom 驱动生产输入框：宽度变化后重算高度且不重复观察循环；模拟镜像字框，核对草稿中不同引用的悬停提示、修饰键点击与发帧，不证明真实排版。
- [editorColumn.test.ts](<editorColumn.test.ts>) — 打开聊天与会话引用的标签组落点；标题栏普通 / `Alt` 打开、面板实际激活、侧栏活动帧、后台消息和恢复对活动窗口的影响。
- [sessionDir.test.ts](<sessionDir.test.ts>) — 会话标题悬停里的执行主机、完整执行目录与不同的创建目录，可点 / 不可点标题的中英文组合，以及远端主机轻量标识与宽度分档。
- [changesCard.test.ts](<changesCard.test.ts>) — 改动文件卡片三段链路（`workspace/changes` 事件 → `/api/changes.summary` → 渲染）。
- [changesDiff.test.ts](<changesDiff.test.ts>) — 本轮快照对比（`/api/changes.diff`）的 hunk 校验、两侧文本拼装与「看改动」接线。
- [produced.test.ts](<produced.test.ts>) — 「本轮产出文件」推导（`producedPath`，按成功的写类调用）。
- [fileChange.test.ts](<fileChange.test.ts>) — 执行世界存在性三态、本机附件 source 边界、创建目录账本、悬停与打开共用的目录证据、旧 Host 本机补判；真实主机投影切换立即清表并重分，隔离迟到结果。
- [remoteFiles.test.ts](<remoteFiles.test.ts>) — 执行世界文件访问：fake transport 驱动 stat / 分页 / 普通文件二进制 `readBytes`（offset/eof/完整性与 range 核对）/ 媒体 `/api/file`、连接关闭、权限不等于 absent、change feed 目标校验、显式 `hostId` 路由（远端不重试平铺、watch 不发、授权/不可用不等于删除）与含主机的资源地址身份。
- [hostFileRouting.test.ts](<hostFileRouting.test.ts>) — 显式 `hostId` 跨 stat / 分页 read / readBytes / classify / watch 的路由保真：字符串只作本机简写、坏主机不发送、远端不观察也不调用 `/api/file`，主机错误不伪装删除，资源地址区分主机。
- [mediaRedirect.test.ts](<mediaRedirect.test.ts>) — `DshClient.getBytes` 对 Host 媒体路由的版本化 302：同源跟一次拿到字节、跨源与跳出 `/api/` 的目标整份拒绝且不泄露 cookie（本机 HTTP 对端驱动）。
- [binaryRpc.test.ts](<binaryRpc.test.ts>) — Connection 二进制 RPC 的 multipart 解码：附件回填、嵌套路径，以及重复字段 / 重复 part / 原型链路径 / 非 null 占位 / 多余字段整份拒绝。
- [remoteFileSync.test.ts](<remoteFileSync.test.ts>) — 只读资源观察核心的行为级回归：同版本 mtime 稳定、双 watch 引用计数、删除后 Created 恢复、权限不 Deleted、慢 stat 单飞与事件竞态、ready 补查、版本/timer 有界清理。
- [diff.test.ts](<diff.test.ts>) — `shared/diff.ts`（`diffLines` / `hunkFromTexts` / `hunksFromMeta`，以及复制载荷 `diffClipboardText` 的前缀与截断口径）。
- [styles.test.ts](<styles.test.ts>) — 样式不变量：`app.css` 上关键声明的文本断言，包括链接的行内布局、普通 / 悬停 / 修饰键与不可点击态覆盖顺序；声明断言不替代浏览器 computed style 验收。

### 工具行 / 工具卡契约

- [toolMeta.test.ts](<toolMeta.test.ts>) — 工具行契约事实：分类、退出码解析、`stopped` 状态。
- [toolCard.test.ts](<toolCard.test.ts>) — 工具卡数据推导与通用回退，含缺少描述的一次性命令、前台超时转后台等终端判据，以及网页搜索的图片参数与纯图摘要。
- [webImagePreviews.test.ts](<webImagePreviews.test.ts>) — 网页搜索图片来源的共享视图：https 缩略图 / 原图回退、http(s) 来源链接与危险协议拒绝。
- [toolRouting.test.ts](<toolRouting.test.ts>) / [toolRoutingBrowser.tsx](<toolRoutingBrowser.tsx>) — 工具事件经宿主结算、JSON 传输后在独立 DOM 中点击生产工具行，验证中英文详情、空态、通用回退与开合。
- [toolDetails.test.ts](<toolDetails.test.ts>) — 结构化结果与本地化详情回归。
- [toolFiles.test.ts](<toolFiles.test.ts>) — 补丁语法、打开目标与产物，图片卡、文件交付状态与回执的离线回放。
- [extraTools.test.ts](<extraTools.test.ts>) — Office、桌面操作与时间线任务的识别、展示和回退。
- [todoChanges.test.ts](<todoChanges.test.ts>) — 待办快照的基线、差异与重放。
- [toolQuestion.test.ts](<toolQuestion.test.ts>) — `ask_user_question` 问卷事实解析（参数 + 工具结果两份 durable 材料）。
- [trajectory.test.ts](<trajectory.test.ts>) — 轨迹宿主侧折叠断言（配对、压缩生命周期、轮次分组、请求编号、**请求表**——选项 / 用量含会话累计 / 请求计时 / 重试与认证失败口径 / 响应标识与截断上限、时间线接线与官方语义）。
- [trajectoryDisplay.test.ts](<trajectoryDisplay.test.ts>) — 轨迹「一行显示什么」的逐条判据（官方 `recordDisplayText` / `isToolCallOnly` 的等价物）。
- [trajectoryVendor.test.ts](<trajectoryVendor.test.ts>) — `src/vendor/` 里那几份官方纯决策模块的判据（预览投影语法、`recordId` 回退链、搜索分词 AND、时间线并发区间与模式语义、PTC 代码程序）。
- [trajectoryVirtual.test.ts](<trajectoryVirtual.test.ts>) — 账本虚拟化的窗口算术（阈值 100 / overscan 12 / 行高估计、首帧与坏输入、垫行守恒、记录下标 → 行位置的换算），以及真组件的按需构造、重叠行复用和请求标记。
- [trajectoryLedgerRows.test.ts](<trajectoryLedgerRows.test.ts>) — 账本布局行投影（flatten／搜索优先过滤／两种折叠／轮次与请求起点）的离线判据。
- [trajectoryInteraction.test.ts](<trajectoryInteraction.test.ts>) — 真实交互端口的离线判据（选择互斥／reveal 消费与收尾／pending ack／手势与清理）；模拟生命周期绿不替代首次真实 DOM 几何。
- [inspectCall.test.ts](<inspectCall.test.ts>) — 跨视图跳转「在轨迹里查看这次调用」（工具行那颗按钮的渲染与入参、轨迹侧按 `callId` 的落点判据、两端接线）。
- [localizedText.test.ts](<localizedText.test.ts>) — 服务端本地化文案的形状校验与按语言取值。

### 宿主杂项与工程防线

- [i18n.test.ts](<i18n.test.ts>) — 宿主发给 webview 的每条文案可翻 + VS Code 原生 UI 层（`hostText.ts` + l10n bundle）不漂移 + 界面按运行时字符串查表的那几处（工具自有标题）在两份词典里都有译文。
- [hostLog.test.ts](<hostLog.test.ts>) — 日志写入器在输出通道已关闭时必须活下来（防 `EADDRINUSE` 级联缺陷）。
- [configChanges.test.ts](<configChanges.test.ts>) — 配置文件热重载：`$events` 的 emit 帧 → 客户端要重读的动作。
- [invariants.test.ts](<invariants.test.ts>) — 源码与配置不变量，包括重复 `case`、机器级配置范围、打开偏好的用户层隔离与并发保存。
- [manifest.test.ts](<manifest.test.ts>) — `package.json` 图标口径（编辑器标题栏「新建对话窗口」必须是鲸鱼），以及发布包白名单、Node 版本单一来源（`.nvmrc`）与发布工作流的商店 OIDC 发布约束。
- [windowState.test.ts](<windowState.test.ts>) — 工作区窗口状态缓存的跨重启往返语义。
- [readRange.test.ts](<readRange.test.ts>) — `read` 工具行号区间解析（meta 优先，整篇读取不标注）。
- [sessionCookie.test.ts](<sessionCookie.test.ts>) — `DshClient` 会话 cookie 复用、凭据拒绝和登录 503 后的重试。
- [tls.test.ts](<tls.test.ts>) — 用 [tlsTestCerts.ts](<tlsTestCerts.ts>) 生成临时证书，离线验证 HTTPS / WSS 探活、证书错误分类与停止重试、令牌和 cookie、RPC、上传与字节读取。检查 HTTPS 和配置了 CA 的 HTTP 均不通过跨源重定向转发凭据或请求体。
- [tlsConnection.test.ts](<tlsConnection.test.ts>) — 用两套本地 CA 验证 `SupervisorManager` 的按目标选证、空白与无效路径、外部等待、匿名探活、桌面端隔离和 `freshToken` 的同源限制。
- [tlsConsent.test.ts](<tlsConsent.test.ts>) — 通过真实 `ChatController` 与离线桩验证明文风险提示早于凭据发送、默认取消、旧应答失效、同端点重试复用许可，以及手输令牌和浏览器打开入口的授权边界；尚无目标时令牌校验成功只保存会话凭据，不按选路自动连接任何目标。
- [supervisorAnnouncement.test.ts](<supervisorAnnouncement.test.ts>) — HTTPS / HTTP 公告解析与端口线索：IPv4 / IPv6、无 token、部署前缀、marker 隔离与 supervisor 诊断行过滤、`baseUrl` 不含 token、拒绝 userinfo，以及 选路与进程清理的端口策略及本地监听地址匹配。
- [processRegistry.test.ts](<processRegistry.test.ts>) — 外部服务器令牌流程（本地 HTTP stub）+ 进程判活。
- [previewFixture.test.ts](<previewFixture.test.ts>) — `test/preview.html` 夹具体检（键重复 / 语法错让预览静默显示旧内容的防线）；执行 write 真实夹具装载／正式工具帧接线，并跨生产解码接口检查累计前缀与来源锚点；文件打开偏好录制帧与真实宿主函数逐字对拍，并执行页面 loader 验证 `?realClick=1` 只改单击档、平台选择与缺帧不回退。

### 补充专项断言

- [sessionListScope.test.ts](<sessionListScope.test.ts>) — 旧列表帧（`sessions` / `archivedSessions`）跟随**当前会话 cwd**：没有打开文件夹时两个面板各开一个目录，列表按各自的 cwd 隔离（切换 / 换选目录 / 空态未绑 / 无 cwd 兜底逐条覆盖），打开着文件夹时按窗口选中的根走同一套「注册表 + 已打开域兜底」判据；还覆盖**绑在子代理会话**上的窗口（它的 cwd 只在权威 `session/list` 里、不在可见历史里）与权威 cwd 账本的生命周期（列表里消失即淘汰、换连接清空）。
- [find.test.ts](<find.test.ts>) — 会话查找的跨文本节点匹配、命中位置环绕与导航前脱树判据；不替代真实 DOM 高亮验收。
- [blankRestoreRace.test.ts](<blankRestoreRace.test.ts>) — 恢复历史会话与自动补空会话并发时，驱动真实控制器验证绑定不被覆盖。
- [workspaceDirRepick.test.ts](<workspaceDirRepick.test.ts>) — 目录胶囊：未打开文件夹时每次都弹选择框、换目录真的落到新目录那条壳上（先切后建、取消保持原状、换回复用旧壳）；打开着文件夹时列出全部根并可切根 / 选工作区外目录（外部目录不注册），已有对话只读；目录验证拒绝或结果迟到时保留原目录。
- [activeRoot.test.ts](<activeRoot.test.ts>) — 新窗口的默认根、归一化后的已记偏好与失效回退；覆盖零根、单根和多根。
- [workspaceAccess.test.ts](<workspaceAccess.test.ts>) — 真实控制器的面板跳转、按页授权与撤回、保存后追加根目录、并发归属通知去重、连接世代、旧流隔离和预览投影。
- [workspaceDecorations.test.ts](<workspaceDecorations.test.ts>) — 根目录角标的工作区归属、角色优先级与变化通知。
- [workspaceManager.test.ts](<workspaceManager.test.ts>) — 环境镜像、冲突、并发保护与部分保存。
- [workspaceInstallationDirectory.test.ts](<workspaceInstallationDirectory.test.ts>) — DSH 0.4.1-alpha.1 安装目录确认：明确错误与请求路径核对、注册 / 管理新建 / 环境更新三条链路、原生确认与接受后单次重试、取消 / 断线 / 切换客户端 / 换流不重试、多目录防误授权与旧版请求体兼容。
- [workspaceIdentity.test.ts](<workspaceIdentity.test.ts>) — 同路径工作区的选择、建会话与空壳身份隔离；在途创建的成员撤销、并发回执、失败结算和账本上限。
- [workspaceEntry.test.ts](<workspaceEntry.test.ts>) — 聊天工作区入口、根菜单与目录展示。
- [workspacePanel.test.ts](<workspacePanel.test.ts>) — 工作区列表、草稿操作、目录检查、重选已有目录时的追加确认和保存。
- [composerDir.test.ts](<composerDir.test.ts>) — 空态的目录菜单、系统选择器与禁用态、同名根的区分，以及已有会话只读。
- [historyDirectory.test.ts](<historyDirectory.test.ts>) — 宿主的每窗口根、工作区外目录、工作区注册缓存、连续切根和发送等待期间的绑定竞态（含选目录后被换绑）、历史根范围的精确匹配与跨范围删除、首帧和恢复快照，以及全文搜索流的窗口隔离、在途切范围与释放。
- [historyDirectoryView.test.ts](<historyDirectoryView.test.ts>) — 历史抽屉的范围选项、当前范围显示，以及新 `history` 帧与旧列表帧的界面兼容。
- [historyViewPreference.test.ts](<historyViewPreference.test.ts>) — 历史抽屉普通 / 归档视图的偏好默认值、存储降级、重新渲染恢复与切换接线。
- [sessionSearch.test.ts](<sessionSearch.test.ts>) — `session/searchStream` 线契约的纯回归：查询规范化（trim / 拒 NUL / 500 UTF-16）、严格解码与高亮边界、端点缺失判据；界面搜索控制器的 150ms 去抖、searchId / 查询 / 归档代际隔离、加载更多 / 重试 / 断线重发；本地标题与正文命中的合并去重及摘录安全文本 / 高亮。
- [historySearch.test.ts](<historySearch.test.ts>) — 宿主搜索管理器的行为级回归（离线假流）：请求形状、按权威范围 / 归档过滤、`seen` 累积续页、首窗全范围外自动续页与无进展上限、`available:false` / 端点缺失 / 网络错误三档降级、取消与迟到回调隔离、范围变化 refresh、索引不完整状态透传。
- [directoryPathKey.test.ts](<directoryPathKey.test.ts>) — 目录身份键：保留 POSIX `/` 与盘符根 `C:/`、Windows 形态忽略大小写、POSIX 保留大小写且不把反斜杠当分隔符。
- [imageScopeHost.test.ts](<imageScopeHost.test.ts>) — 宿主按连接、会话和执行主机核对正文图片请求；远端主机图片带同一 `hostId` 走 `readBytes`、不调用 `/api/file`，跨范围及 A→B→A 迟到结果被拒。
- [localImageResolve.test.ts](<localImageResolve.test.ts>) — 本地图片 loader 的范围隔离（含同目录换主机、A→B→A 回切的范围世代）/ 回帧 / 去重 / 迟到帧，以及回帧前浏览器失败不触发最终降级；组件 DOM 时序由受控浏览器回放。
- [trajectoryPre.test.ts](<trajectoryPre.test.ts>) — 轨迹原文呈现的默认不换行、渲染不写偏好以及复制与换行入口。
- [trajectoryPromptDiff.test.ts](<trajectoryPromptDiff.test.ts>) — 系统提示词和工具目录的行级差分、上下文窗口与相同内容省略规则。
- [sessionLog.test.ts](<sessionLog.test.ts>) — 受控合成 zstd 材料上的字节与路径入口对照、帧内部魔数以及非零字节视图边界；不读取用户日志。
- [trajectoryProbeFacts.test.ts](<trajectoryProbeFacts.test.ts>) — 新旧工具结果信封、JSON 解析与深度统计，以及对拍缺失、错配、零样本和输入缺口的纯断言。
- [trajectoryProbeCli.test.ts](<trajectoryProbeCli.test.ts>) — 受控替换下真实 CLI 的缺失退出与读路径闸门；先证注入命中，不把受控 missing 视为自然可达，不扫描默认目录。
- `tests/` 子目录下的断言按被测对象分组，逐文件说明见 [tests/README.md](<tests/README.md>)。

## 端到端探针（须按「【探针定位】」头的标注执行）

### 防线型（契约对拍 / 生命周期验收）

- [smoke.ts](<smoke.ts>) — 耗 token：端到端冒烟（连接 → 建会话 → 发消息 → 收流），dsh 演进时抓静默错配。
- [commandE2E.ts](<commandE2E.ts>) — 耗 token：斜杠命令通道 + 投影形状的契约对拍。
- [queueEscE2E.ts](<queueEscE2E.ts>) — 耗 token：ESC 中止并把队首消息发出的端到端语义。
- [queueProbeFrame.ts](<queueProbeFrame.ts>) — 两个队列探针共用的控制帧解码器，读取基线及新旧实时投影中的队列项 id。
- [supervisorReloadProbe.ts](<supervisorReloadProbe.ts>) — 零 token：R1 重载窗口不打断后台（架构核心断言）。
- [supervisorScenariosProbe.ts](<supervisorScenariosProbe.ts>) — 零 token：R2 共享 / R4 并发 / R5 自愈 / R6 可停。
- [supervisorIdleProbe.ts](<supervisorIdleProbe.ts>) — 零 token：R3 空闲退场（超时干净退场不留孤儿）。
- [supervisorChildExitProbe.ts](<supervisorChildExitProbe.ts>) — 零 token：守护进程判得出 dsh 死并自动重启。
- [supervisorErrorBridgeProbe.ts](<supervisorErrorBridgeProbe.ts>) — 零 token：守护进程 error → 窗口的协议桥（用假守护进程）。
- [supervisorManagerProbe.ts](<supervisorManagerProbe.ts>) — 零 token：扩展真正用的 `SupervisorManager` 端到端（会合 / 接入 / 心跳 / 就绪）。

### 勘察型（钉住一条线上事实，结论固化后只在重开问题时跑）

- [goalSessionProbe.ts](<goalSessionProbe.ts>) — 耗 token：goal 投影是会话级的、无目标会话开帧不给 goal 键。
- [liveOrderProbe.ts](<liveOrderProbe.ts>) — 耗 token：活路径上 tool-call-delta 先于 durable 到达的帧序。
- [modelSwitch.ts](<modelSwitch.ts>) — 耗 token：「切换模型失败」的四种操作序列复现。
- [planCommandProbe.ts](<planCommandProbe.ts>) — 耗 token：`/plan` 走命令通道、正文前缀无效。
- [pressureProbe.ts](<pressureProbe.ts>) — 耗 token：`contextPressure` 投影按轮推送且内容变化。
- [projectionSeqProbe.ts](<projectionSeqProbe.ts>) — 耗 token：投影水位（seq / asOfSeq）的线上形状。
- [queueContinueProbe.ts](<queueContinueProbe.ts>) — 耗 token：只 `cancel` 不会让队列接续。
- [queueOrderProbe.ts](<queueOrderProbe.ts>) — 耗 token：队列自动派发的落盘 / 到达帧序。
- [readRangeProbe.ts](<readRangeProbe.ts>) — 耗 token：read 工具 `result.meta` 形状与行号缀写规则。
- [sessionListProbe.ts](<sessionListProbe.ts>) — 耗 token：fork 会话在 `session/list` 里的形状。
- [systemPromptProbe.ts](<systemPromptProbe.ts>) — 耗 token：dump 真实会话的 `system/message`（几条、每轮是否重发）。
- [workspaceProbe.ts](<workspaceProbe.ts>) — 零 token：工作区分组要用 `workspaceId` 建会话（临时 DSH_HOME，成功时自清理）。
- [configReloadProbe.ts](<configReloadProbe.ts>) — 零 token：设置文档（**当前 profile 的 `cordis.patch.yml`**，不是 `$DSH_HOME/settings.yaml`）与 credentials 的外部编辑以转发帧到达客户端；改的是数组层里的 `- id:` 行，追加前必须剔掉模板的空数组 `[]`。
- [railJumpProbe.ts](<railJumpProbe.ts>) — 零 token：点轮次横条未加载刻点 → 取回用户消息 → 落位的数据侧全链路（纯离线读日志）。

### 工具型（诊断 / 取证，零 token；读取真实会话须先取得本次范围授权）

- [probe.ts](<probe.ts>) — 直连已有服务只读打印会话列表与控制流 baseline。
- [trajectoryAlignProbe.ts](<trajectoryAlignProbe.ts>) — 授权范围内的展示分类与分组对拍；分别报告应比、已比、缺失、错配、输入缺口和未比较字段。退出码 0 为已比较样本通过，1 错配、2 缺失、3 零样本、4 输入覆盖缺口、5 参数错误（不读取来源）；不得把零样本或未比较当成一致。
- [trajectoryFoldProbe.ts](<trajectoryFoldProbe.ts>) — 只量**宿主侧事件摊开／排序／派生**；历史中位 0.4ms、最大 9.5ms（452 份）不是完整载荷、传输、前端索引与渲染基准，不能据此关闭整链路性能项。
- [trajectoryGapProbe.ts](<trajectoryGapProbe.ts>) — 观察工具参数与结果的 JSON 嵌套、载荷长度及结果块分布；统计结论须明确抽取口径与分母。
- [trajectoryShapeProbe.ts](<trajectoryShapeProbe.ts>) — 观察轨迹所需 durable 字段形态与 inbox 分类输入；输出观察而非正确性断言。
- [pageLoopProbe.ts](<pageLoopProbe.ts>) — 「加载更早的历史」分页循环真实推演（只读不开写路径）。
- [panelsProbe.ts](<panelsProbe.ts>) — 在隔离 home 新建空会话，不发消息；核对面板数据源，后台任务须收到 `job/list` 的 `rows` 首帧才算通过。
- [dumpSettings.ts](<dumpSettings.ts>) — 只读转储设置 schema JSON（设置面板设计依据）。
- [effortProbe.ts](<effortProbe.ts>) — 打印模型目录思考档位清单（排版依据）。
- [authChainProbe.ts](<authChainProbe.ts>) — 起本地 dsh 验认证链（换 cookie、列会话）。
- [cookieSurvivesRestart.ts](<cookieSurvivesRestart.ts>) — 起两次 dsh 验「cookie 跨重启有效」。
- [queueLogInspect.ts](<queueLogInspect.ts>) — 读本地会话日志取证队列时序。
- [sessionLogScan.ts](<sessionLogScan.ts>) — 会话日志体检 CLI：回答「服务端到底认为这个会话是什么状态」。
- [tailRowsProbe.ts](<tailRowsProbe.ts>) — 轮尾三样（改动卡片 / 本轮文件 / 交付文件）分布体检（离线回放）。
- [pinger.ts](<pinger.ts>) — 手工排查窗口（已收敛成 `supervisorPingerHarness` 的薄壳）。

### 探针支撑（非 CLI，供其它探针使用）

- [supervisorProbeEnv.ts](<supervisorProbeEnv.ts>) — 给无头探针完全隔离的一次性环境（supervisor 会合目录 + `DSH_HOME` 两层隔离）。
- [supervisorPingerHarness.ts](<supervisorPingerHarness.ts>) — supervisor 端到端探针共用的「窗口壳」。
- [sessionLog.ts](<sessionLog.ts>) — 会话日志解码库；字节入口消费同一快照。旧宽松入口保留兼容；夹具生成显式使用严格入口，验证完整 zstd 帧／原生解压与校验和、全帧拼接后的 fatal UTF-8、对象 JSONL。完整末行无需换行；内部完整不认证历史来源。
- [trajectoryProbeFacts.ts](<trajectoryProbeFacts.ts>) — 两条轨迹统计入口与离线测试共用的内容块抽取、JSON 形状与对拍累计器；无文件或网络访问，调用方负责输出和退出。
- [renderOrderProbe.ts](<renderOrderProbe.ts>) — 事件顺序 vs 渲染顺序并排打印（段排序问题现场工具）。
- [vscodeTestStub.ts](<vscodeTestStub.ts>) — `vscode` API 的离线 stub（esbuild alias，供 `subagentSwitch.test.ts` / `subagentRowState.test.ts` 驱动真 `ChatController`）。只覆盖到导入期与各场景用到的面，方法调用按 `vscodeTestStub.ts` 的导出记录供断言（含原生警告的 `warningCalls` / `setWarningResponder` / `resetWarnings` 与 `openedExternalUrls`）。
- [fakeDsh.cjs](<fakeDsh.cjs>) — 探针用的假 `dsh web`：只宣布地址然后一直开着，`--hang-after` 可切「进程在、端口不响应」的卡死形态。由[子进程生死探针](<supervisorChildExitProbe.ts>)复制到临时目录后用 `node` 拉起，**不 import**；与真 dsh 一致的公告行格式、启动链与 boot 记账契约见文件头。

### S02 夹具工具链（离线；提取 CLI 只在显式调用时运行）

- [trajectoryFixture.ts](<trajectoryFixture.ts>) — 夹具的**纯脱敏变换 / 秘密扫描 / 结构不变量 / 登记校验**；
  **零 Node 依赖**（哈希由调用方注入），读日志与落盘不在这里。
- [trajectoryFixtureBuild.ts](<trajectoryFixtureBuild.ts>) — 提取 CLI：把一份会话日志派生成
  `test/fixtures/trajectory/<name>.json`。**不是 `npm test` 的一部分**（标准测试不得读用户日志目录），
  只在被显式调用时运行；失败与成功输出都是中英两套固定文案。
- [trajectoryFixtureVerify.ts](<trajectoryFixtureVerify.ts>) — **离线校验 CLI**：只读既有夹具文件、
  不读源日志，跑与生成器读回校验同一套判据；成功输出逐条打印三条边界（自洽 ≠ 来源真实 /
  不代表版本语义兼容 / 不代表帧完整性）。
- [fixtureCliText.ts](<fixtureCliText.ts>) — 两个 CLI 的固定文案表（中英两套）与语言中立的脱敏规则 id。
- 回归与受控观察器在 `tests/` 子目录（逐文件说明见 [tests/README.md](<tests/README.md>)）；
  夹具目录契约见 [test/fixtures/trajectory/README.md](../test/fixtures/trajectory/README.md)。

### 完整载荷量测（离线，先量后优化）

- [trajectoryPayloadBench.ts](<trajectoryPayloadBench.ts>) — 资格门与 Node 量测：登记齐全、`payloadReduced === false`、完整载荷资格为真、登记键 `provenance.truncatedFields` 为空才可测；可固定派生源 SHA-256。重复 `--fixture`，默认预热 2／样本 11，输出 min／median／nearest-rank p95／max 和原值。`fold.rebuild` 是合成事件重建下界，**不是真实源读取／严格解码／派生全链**；JSON wire clone 也不是 VS Code IPC。
- [trajectoryPayloadBenchCli.ts](<trajectoryPayloadBenchCli.ts>) — 薄 IO 入口；量测与 `--emit-browser` 共用资格门、固定摘要贯穿；拒测 exit 3、不得落半成品。`--out` 写失败也是失败；`--serve-browser` 等待真实监听并打印实际端口。
- [trajectoryPayloadBenchBrowser.ts](<trajectoryPayloadBenchBrowser.ts>) — 独立工件装配与真实浏览器 runner：生产 CSS 原字节、13px 主题桥、生产源码打点见证、三类真实脱敏夹具。同步阶段与真实 3 秒异步索引窗口分开记录，允许批次节流合并。索引执行判据使用首载真实生产 timer 的 schedule→fire→landed；刷新尾部落地另报观察，不由 `afterRefreshExecuted` 单独判失败，也不把挂起／取消计为已执行。完成须同时等 `window.__M06_DONE__ === true` 和 `window.__M06__.done === true`，半途 `running` 不是结论；JSON／React 量测不冒充扩展宿主 IPC。
- [trajectoryPayloadBench.test.ts](<trajectoryPayloadBench.test.ts>) — 资格／退出／工件／异步窗口的离线红绿防线，不替代实际浏览器量测。示例命令与分母边界见[轨迹设计](<../docs/design-trajectory.md>)。

### 契约与固定来源追踪（非耗 token 探针）

- [dshContract.ts](<dshContract.ts>) — DSH 契约快照与差异分析纯逻辑（官方契约面 × 本扩展消费面 = 影响面）。
- [dshContract.test.ts](<dshContract.test.ts>) — 上述逻辑的离线断言（版本判读、差异分级规则）。
- [dshCompat.ts](<dshCompat.ts>) — `watch`／`snapshot <版本>`／`check` 服务端契约追踪；**不覆盖官方 UI 语义**，远端版本／契约获取可能访问网络，不耗模型 token 不等于断网。
- [vendorSourceLock.ts](<vendorSourceLock.ts>)、[登记表](<vendorSourceLock.json>)、[离线回归](<vendorSourceLock.test.ts>) — vendor 文件集合双向锁；按版本记录官方原文字节，通过逐项声明的导入调整或源码摘录验证副本，保留 literal／template／regex／ASI 语义。基准为固定官方提交，不用本地 HEAD；自洽摘要不能认证历史来源。原字节见证与授权边界见[夹具索引](<../test/fixtures/README.md>)。

### 预览夹具工具（离线）

- [previewFileOpenFrames.ts](<previewFileOpenFrames.ts>) — 文件打开偏好预览帧的纯生成逻辑：直接调用宿主 `fileOpenChoices` 与 `fileOpenPreferenceFromStored`，组装 win32 / darwin / linux 非远端与 Windows 远端四份 `fileOpen/preference` 帧。
- [previewFileOpenFramesCli.ts](<previewFileOpenFramesCli.ts>) — 显式生成入口：`npm run build:scripts` 后 `node build/preview-file-open-frames.mjs`，把上述帧写到 `test/preview/file-open-preference-frames.json`；预览页与离线断言只读这份产物。
- [previewMediaFrames.ts](<previewMediaFrames.ts>) / [previewMediaFramesCli.ts](<previewMediaFramesCli.ts>) — 用模拟后端驱动真实宿主适配器生成中英文媒体帧；用 `node build/preview-media-frames.mjs` 重录，不用真实麦克风或 DSH。
- [previewControlPanelFrames.ts](<previewControlPanelFrames.ts>) / [previewControlPanelFramesCli.ts](<previewControlPanelFramesCli.ts>) — 控制面板离线预览帧的纯生成逻辑与显式入口：调用真实宿主 `buildControlPanelViewState` 生成各场景的中英文 `ControlPanelViewState`，用 `node build/preview-control-panel-frames.mjs` 写到 `test/preview/control-panel-frames.json`（仅占位命令、回环地址与假 PID，不含令牌）；`test/controlPanel.html` 只回放该产物。

## 工具脚本（`*.mjs`）

- [highlightWarmup.mjs](<highlightWarmup.mjs>) — 聊天 webview 的 esbuild 插件：延后高亮预热，为按需加载的语法添加失败通知并允许重试；上游代码不再唯一匹配时中止构建。
- [runTests.mjs](<runTests.mjs>) — 并行跑全部离线断言（`build/*.test.mjs`），固定顺序缓冲输出（`npm test` 背后）。
- [typecheck.mjs](<typecheck.mjs>) — 并行检查宿主、webview、夹具工具与轨迹工具四个工程（`--noEmit`）；范围以各 tsconfig 的 `include` 为准，不覆盖全部历史脚本。测试执行登记另见[esbuild.scripts.mjs](<../esbuild.scripts.mjs>)的 `entries`。
- [package.mjs](<package.mjs>) — 打包 vsix：读 `package.json` 的 version，产出 `Releases/dsh-chat-<version>.vsix`（绕开 npm 在 Windows 上展开 `$npm_package_version` 失败的坑）。
- [installVsix.mjs](<installVsix.mjs>) — 安装 vsix 到本机 VS Code（顺带压掉 `code` CLI 的 `DEP0169` 弃用警告）。
- [releaseNotes.mjs](<releaseNotes.mjs>) — 抽出当前版本 CHANGELOG 作 GitHub Release 正文（找不到该节直接失败）。
- [previewServer.mjs](<previewServer.mjs>) — UI 预览静态服务器（让 Playwright 加载 `test/preview.html`）。
- [bench.mjs](<bench.mjs>) — 本地构建 / 测试耗时基准（定位开发循环里哪一步慢）。

### 一次性修复脚本

- [setDefaultModel.ts](<setDefaultModel.ts>) — 恢复默认模型设置（冒烟测试改写本机 `agent-default-model` 后的一次性还原）。
