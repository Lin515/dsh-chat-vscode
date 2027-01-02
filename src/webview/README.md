# src/webview/ — 自绘界面

React / 浏览器环境，不使用 Node API。上层边界见[源码导航](<../README.md>)；子目录见[组件](<components/README.md>)、[markdown](<markdown/README.md>)、[样式](<styles/README.md>)、[资源](<assets/README.md>)。本页定位职责，不重复设计规格。

## 应用与文案

- [main.tsx](<main.tsx>) — 挂载 App 与引入样式（含 KaTeX 官方 CSS，字体由构建收敛为本地 WOFF2）。
- [App.tsx](<App.tsx>) — 布局、路由与宿主帧分发；根节点只为可信指针 / 键盘交互及可信的键盘式点击报告视图活动，不监听聚焦作为活动信号。
- [state.ts](<state.ts>) — ChatState reducer、patch 与派生状态。
- [bridge.ts](<bridge.ts>) — acquireVsCodeApi 单例、IPC、状态持久化与可见页面的扩展宿主探测。
- [mediaContext.ts](<mediaContext.ts>) — 本视图的已确认媒体能力 / 会话，绑定同一份媒体 IPC 到现有桥接。
- [mediaIpc.ts](<mediaIpc.ts>) — 跨能力分配请求号，先订阅后发送，按号与回复类型关联；统一判定终态并传给消费者，终态或取消立即解绑，忽略迟到帧。
- [voiceInput.tsx](<voiceInput.tsx>) — 录音工具栏和转写选区；选区不能安全写回时保留转写供手动插入。官方波形绘制从宿主 PCM 振厅读数。
- [readAloud.tsx](<readAloud.tsx>) — 绑定官方 Reader 和 PCM 播放器，处理朗读按钮与会话离开。
- [readingIpc.ts](<readingIpc.ts>) — 按媒体 IPC 提供的终态标志，将宿主朗读计划、PCM 帧与错误依序适配为 Reader 的 Promise / AsyncIterable，不参与调度或重试。
- [reasoningTranslation.tsx](<reasoningTranslation.tsx>) — 把官方分段翻译控制器接到宿主 IPC、已确认配置与展开控件。
- [texts.ts](<texts.ts>) — 按宿主语言取词典与 Texts 上下文。
- [messages.ts](<messages.ts>) — @key / 中英文案唯一登记，原生通知标 vscode:true。
- [wheelZoom.ts](<wheelZoom.ts>) — Ctrl + 滚轮缩放：滚轮折成步数、缩放前后守住阅读位置。
- [uiScale.ts](<uiScale.ts>) — 设计像素 / 字号倍率与上下文，见[尺度设计](<../../docs/design-ui-scale.md>)。
- [icons.tsx](<icons.tsx>) — SVG 图标，设计像素尺寸、继承色与描边。

## 轨迹

事实、交互与受控验收边界见[轨迹设计](<../../docs/design-trajectory.md>)。

- [trajectoryTexts.ts](<trajectoryTexts.ts>) — 官方轨迹文案。
- [trajectoryDisplay.ts](<trajectoryDisplay.ts>) — 行、组标题、工具结果与轮摘要的显示文字。
- [trajectoryTimeline.ts](<trajectoryTimeline.ts>) — 官方时间线投影到归一化域。
- [trajectoryVendor.ts](<trajectoryVendor.ts>) — vendor 形状与稳定记录身份适配。
- [trajectoryResult.ts](<trajectoryResult.ts>) — 结果页 live 观察 hook；序号 / watchId / 连接隔离，可用性与合法空 JSON 值分开。
- [trajectoryPromptDiff.ts](<trajectoryPromptDiff.ts>) — 系统提示词 / 工具目录行级差分。
- [trajectoryPre.ts](<trajectoryPre.ts>) — 原文换行偏好，只在用户切换时写存储。
- [trajectoryLedgerRows.ts](<trajectoryLedgerRows.ts>) — 查询优先折叠、摘要、工具隐藏与请求起点的共享行投影。
- [trajectoryInteraction.ts](<trajectoryInteraction.ts>) — ledger / plot 的唯一交互端口、定位回执与资源清理。
- [trajectoryVirtual.ts](<trajectoryVirtual.ts>) — 原位 pin、垫行守恒与一次消费定位。

## 阅读与输入

- [autoScroll.ts](<autoScroll.ts>) — 聊天贴底 / 回底唯一端口。
- [readingPlacement.ts](<readingPlacement.ts>) — 查找 / 横条共用的落位、取历史与过期作废；贴底事实仍由 autoScroll 提供。
- [find.ts](<find.ts>) — 文本节点子串查找、激活下标环绕与导航前的脱树判据（`matchNavigable`）。
- [selectionRange.ts](<selectionRange.ts>) — 活动选区是否与元素相交（`Range.intersectsNode`，多 Range 逐一判断，无该 API 时共同祖先双向包含；宁多冻结不破选区）与 Range 两端 `isConnected` 判据；异步高亮据此延迟应用结果。
- [mathDom.ts](<mathDom.ts>) — MathView 根的 `data-math-view` 来源标识与可信辅助层判据（只认结构与来源属性，不认模型 class，也不按 `aria-hidden` 过滤）；查找采文本时跳过辅助层，复制仍读原生选区。
- [escapeOwner.ts](<escapeOwner.ts>) — ESC 唯一仲裁：输入法组字中的按键先放行，再按元素 → 浮层（右键菜单 > 原图 > 抽屉 > 并列浮层）→ 会话页停止生成（仅 `isConversationForeground` 为真时存在）；并列浮层后注册者优先。
- [composerCompletion.tsx](<composerCompletion.tsx>) — @ / / 触发、完整块查询、已可引用抑制、完整命令 / 技能块不主动弹（半截前缀与显式请求例外）、外部清空草稿后旧触发词作废（发送后列表不按旧查询复活）、候选与键盘导航、命令链接请求 effect 的区间复核与筛选菜单打开（候选行的悬停标题是解析出来的完整绝对路径）；刷新期间上一份候选原地留屏、整个刷新只换一次内容，留屏期间键位与点击一并冻结；「上一层」行有宿主下发与界面合成两个来源，宿主已有条目保持原序且不重复合成，Enter / Tab 同为回上一层（`hasDrillableFolder` 仍不把它算作可下钻目录），见[引用设计](<../../docs/design-mentions.md>)。
- [composerSend.ts](<composerSend.ts>) — 键盘 / 按钮同源手势与文案，界面不解析模式。
- [composerSessionDraft.ts](<composerSessionDraft.ts>) — 可见会话标题与确定性 token 的区间绑定、编辑失效与重匹配；引用与斜杠命令的镜像分段和 Ctrl/Cmd 点击目标，绑定会话区间优先。
- [composerMention.ts](<composerMention.ts>) — 草稿引用与斜杠命令的镜像分段、排版几何、鼠标命中与分目标悬停提示，引用区间不被命令覆盖。
- [mentionLinks.ts](<mentionLinks.ts>) — 已发正文的文件 / 目录 / 会话目标，sessionRefs 恢复会话身份。
- [mentionOpen.ts](<mentionOpen.ts>) — 已发链接与草稿点击的目标分派（文件 / 目录 / 会话 / 命令）；文件目标按调用方给出的文件链接意图发帧（草稿与已发消息都把文件目标交给共用打开端口），目录 reveal、会话新标签页、命令打开菜单。
- [commandLinks.tsx](<commandLinks.tsx>) — 斜杠目录识别、扫描与补全共用的词法边界、官方内置命令双语描述与筛选菜单端口；技能只打开服务端提供的指令文件，无路径时仅高亮。
- [mentionNav.ts](<mentionNav.ts>) — 候选「上一层」的查询串：工作区内逐层回退、绝对形态（盘符 / UNC / POSIX 根）回退与盘根回工作区的回路，以及含 `..` 段相对查询按会话 cwd 深度的段算术（退到根就停）。
- [pathDisplay.ts](<pathDisplay.ts>) — 路径的展示口径：单行标题的拆分省略，以及把候选 / 「上一层」行的展示路径解析成完整绝对路径（悬停标题，绝对与相对两侧都按根锚定语义消掉 `..`）。
- [segment.ts](<segment.ts>) — 思考档位列数。
- [pickerFocus.ts](<pickerFocus.ts>) — 模型弹层选中项定位（打开即滚到当前模型）、方向键与滚入视野；定位范围只有可滚的模型列表，常驻的思考档位区不参与键盘导航，弹层搜索框上的方向键是唯一例外。
- [schedulePickerSurface.ts](<schedulePickerSurface.ts>) — 官方日期与时钟面板的词典、主题类名、视口内锚定、Tab 交接及独立钟表列滚动。
- [modelSearch.ts](<modelSearch.ts>) — 模型弹层搜索的过滤规则：模型名 / id 与提供商名 / id 共同构成命中面、多词同时命中、保持目录次序并丢弃分不出内容的组（纯函数）。
- [toolbarFit.ts](<toolbarFit.ts>) — 实测宽度分档、节点观察与有效布局盒，见[工具栏设计](<../../docs/design-composer.md>)。

## 状态与展示

- [cacheHit.ts](<cacheHit.ts>) — 会话累计的缓存命中与 Token 用量总数口径；缺数据不返回读数。
- [pathDisplay.ts](<pathDisplay.ts>) — 单行路径拆分与保文件名省略。
- [sessionDir.ts](<sessionDir.ts>) — 会话标题悬停的目录信息：远端执行主机、完整执行目录、与执行目录不同的创建目录，以及可点 / 不可点标题的中英文组合。
- [workspaceEntry.ts](<workspaceEntry.ts>) — 根目录菜单按工作区身份展开，解析当前工作区与附加目录。
- [workspaceEditor.ts](<workspaceEditor.ts>) — 管理抽屉的候选筛选、目录草稿、编辑基线比较和目录是否已是 VS Code 根的判据。
- [sessionMark.tsx](<sessionMark.tsx>) — 标题栏最左侧的会话类型标识：主会话保留单气泡星芒，子代理换为前后相叠的双气泡，两者同为中性色；类型只认窗口绑定的 `subagent` 上下文。
- [sessionSelection.ts](<sessionSelection.ts>) — 历史列表多选：可选判据、选择集跟随列表、全选翻转。
- [composerDir.ts](<composerDir.ts>) — 空态页工作目录行的形态判据：工作区根预设 / 系统目录选择器 / 老宿主只读，以及 `dirKey`（复用宿主 `directoryPathKey`）。
- [directoryLabel.ts](<directoryLabel.ts>) — 同名目录的去重短名：逐级补父目录，仍撞名退回完整路径（根目录菜单与历史混合目录共用）。
- [historyDirectoryView.ts](<historyDirectoryView.ts>) — 历史抽屉范围选择器的选项、投影 / 旧顶层列表的来源选择、混合目录行的创建目录短名。
- [historyViewPreference.ts](<historyViewPreference.ts>) — 历史抽屉普通 / 归档视图的浏览器级偏好，只在用户切换时落盘。
- [historySearch.ts](<historySearch.ts>) — 历史全文搜索的界面控制器（150ms 去抖、searchId 代际、加载更多 / 重试）、本地标题与正文命中的合并去重，以及正文摘录的安全文本 / 高亮片段。
- [connectView.ts](<connectView.ts>) — 连接条状态、文案与按钮矩阵。
- [notifications.ts](<notifications.ts>) — 消息通知的展示口径（顶部取哪条、抽屉列表与时间格式化、级别到 `.notice` 修饰类），宿主权威队列见 `dsh/notificationQueue.ts`。
- [copyFeedback.ts](<copyFeedback.ts>) — 复制反馈的唯一实现：唯一 `copy` 帧入口 `copyText`、图标按钮的 1s 成功态状态机，以及右键菜单 / 会话选区快捷键在触发点闪一枚对勾的提示（`flashCopied`），见[右键设计](<../../docs/design-context-menu.md#复制反馈>)。
- [imageCopyFailure.ts](<imageCopyFailure.ts>) — 界面本地复制图片失败的归属上报端口（捕获发起会话、过期丢弃、失败报告序号），宿主入队见[消息通知设计](<../../docs/design-notifications.md>)。
- [activity.ts](<activity.ts>) — 子代理 / 任务入口活性（后台任务在跑，或还有待执行的自动化任务）。
- [subagentRow.ts](<subagentRow.ts>) — 运行、已读与生命周期模式合成显示。
- [subagentTiming.ts](<subagentTiming.ts>) — 子代理累计耗时与最近一轮边界（运行用当前时刻、停止只到 `through`、旧版缺字段只说累计）；悬停提示的详情时钟可与行尾分开（`detailNow`），见目录行 `SubagentCatalogRow`。
- [subagentTree.ts](<subagentTree.ts>) — 标题清单的界面读法：当前会话的多层后代计数与当前节点定位。
- [contextMenu.ts](<contextMenu.ts>) — 原生 / 自绘右键判据与会话选区 Ctrl+C / Cmd+C 的宿主复制桥；编辑区快捷键让路，复制成功在触发点闪一条提示，见[右键设计](<../../docs/design-context-menu.md>)。
- [nodeOpen.ts](<nodeOpen.ts>) — 消息持有的节点展开态。
- [toolRowDisplay.ts](<toolRowDisplay.ts>) — 工具行与 PTC 子调用共用的图标、节点色、动作标签、专用标题回退与待办摘要；只以会话图片为输入的纯图搜索用当前语言显示「按图片搜索 / Search by image」，不显示图片 id 或只读路径。
- [toolRowPreview.ts](<toolRowPreview.ts>) — 收起工具行尾部的图片预览素材：`read_image` 结果图、`web_search` 来源图（网络地址经 `shared/webImagePreviews`）与程序全部子调用的汇总去重。
- [writePreview.ts](<writePreview.ts>) — 仅 write 参数的增量 JSON 语法与原文解码投影；身份／参数替换重置，无效参数安全回退，保留原始输入。
- [modifierHeld.ts](<modifierHeld.ts>) — 全局 Alt / Ctrl / Cmd 按住状态 → 根元素 `is-modifier-held` 类（可打开文件节点的路径下划线提示）；指针事件补键盘焦点缺席，失焦 / 页面隐藏清理。
- [turnProcess.ts](<turnProcess.ts>) — 工作步骤展示：过程分组（回复 / 提示之外的相邻段）、活动摘要与实时详情、组标题、轮次收场性质、最终回答 / 折叠集合判定与「下次输入时收起」的最新交互段；纯函数。
- [todoPanel.ts](<todoPanel.ts>) — 会话单槽位开合与收起时保留项。
- [turnFiles.ts](<turnFiles.ts>) — 交付 / 本轮改动文件去重：展示路径按首次出现去重，身份键不转小写/不消点（POSIX 同名不同大小写各留一行），交付重复只按能证明的拼写去掉；多次 `present` 的显示取同路径最后一次申报。
- [pendingInteraction.ts](<pendingInteraction.ts>) — plan-review > 授权（`intent.kind = approval`）> 普通提问 > 审批的输入接管；授权卡只在形状完整时接管，否则退回通用问卷。
- [pendingMessage.ts](<pendingMessage.ts>) — 乐观回显身份、去重与插入位置。
- [questionFlow.ts](<questionFlow.ts>) — questionBatch 分页问答；问卷记录复制载荷 `questionReplyText`（每题「题头 + 回答」，与官方 `replyClipboardText` 同口径）。
- [approvalQuestion.ts](<approvalQuestion.ts>) — 授权意图卡的收窄、展示文案与作答：目标 / 范围 / 两个动作 label、`remember` 两方向与旧 `always` 的兼容，允许按钮的空白回退（`approvalAllowLabel`），任何「两个按钮表达不完」的请求退回通用问卷。
- [questionInput.ts](<questionInput.ts>) — 自定义回答输入框的自增高：最多 5 行，超出才出现垂直滚动条；手动拖拽可覆盖自动高度。
- [questionDraft.ts](<questionDraft.ts>) — 问卷半填草稿的内存表：按会话 + 问卷 id 归档、上限淘汰、收场即清；只用于切会话恢复，不落盘。
- [planReview.ts](<planReview.ts>) — 计划审阅识别与收窄。
- [presetDisplay.ts](<presetDisplay.ts>) — 新代官方内置词典 / 旧服上一版词典、`unavailable` 历史回显、自写原文与配置名称匹配（含 `cordis` 别名）。

## 内容、附件、任务与队列

- [fileLinks.ts](<fileLinks.ts>) — Markdown 路径锚点与本轮文件 token；行内代码按「精确 / 唯一 basename / 产物参数别名」并入同一集合，只有唯一目标才可点。
- [fileOpenPort.ts](<fileOpenPort.ts>) — 所有按路径打开文件入口的纯构造与发帧：`fileOpenPorts` 产出 `body` / `changes` / `patchTarget` 端口，所有入口共用同一份特殊类型与修饰键分派，点击动作、悬停标题、策略、词典与平台标签统一在此；`openDirectoryInOS` 随 Ctrl/Cmd 或 Alt 标记目录的直接系统打开，`fileOpenFrame` 构造所有打开帧（含直接入口的 `diff: false` 与改动坐标）。完整矩阵见[文件路径设计](<../../docs/design-paths.md#文件打开入口的点击与悬停>)。
- [fileOpenPolicyContext.ts](<fileOpenPolicyContext.ts>) — 文件打开端口的 React 组合：`useFileOpenPorts()` 根据当前类型清单、单击开关、词典与平台标签生成三个端口供组件共用；开关缺省关闭、普通单击只读副本，所有入口清单内特殊类型不受开关影响。
- [pathInfo.ts](<pathInfo.ts>) — 文件链接悬停目标的异步信息：按执行世界范围批量请求宿主只读 stat，缓存文件 / 目录 / 缺失 / 不可用与目录工作区归属，并在范围或结果变化时通知 `useFileOpenPorts()` 重算标题。
- [patchDiffJump.ts](<patchDiffJump.ts>) — 多文件 `apply_patch` 目标到下方 diff 的节点内导航：有可信本轮改动清单时按 `changesTurnRoot` 的记录根补全历史目标（旧 Host 缺 `cwd` 回退创建目录），只沿 `ToolRow` 链传根、不读最新 `workingDirectory`；无可靠根时只用整行目标的集体精确与唯一后缀证据，含 `..` 不猜。`patchTargetHunkIndexes` 一次建精确索引，仅在仍有未定案可点击目标需要后缀证据时建后缀索引，非补丁行或空目标不建；精确身份先为全部目标定案并占用两侧命中路径，删除目标以 `label` 参与占用但不产出结果，剩余目标只在后缀唯一且未被占用时认领，竞争同一 hunk 只让更具体后缀认领、同长度不猜，根同名文件不能抢走已定案移动目标源侧或删除 hunk。移动目标先目标后源路径，同路径多 hunk 取首条；Windows / UNC 大小写与分隔符等价，POSIX 保留大小写与反斜杠（根下 `\a.ts` 不等于 `a.ts`）。`revealDiffHunk` 滚动 `.diff-body`，`usePatchDiffPort` 把 hunks / targets / 历史根与分区 ref、跳转动作合成一个端口；目标单击与悬停规则仍走 `patchTarget` 端口。
- [linkHovers.ts](<linkHovers.ts>) — 链接悬停的共用基础：按执行目录归一目标路径、外链完整地址，以及作者 title 与提示的合并。
- [modifierLabel.ts](<modifierLabel.ts>) — 悬停文案的平台修饰键标签（Mac→Cmd，Win/Linux→Ctrl）；点击判据仍只看 ctrlKey / metaKey。
- [localImages.ts](<localImages.ts>) — 正文图片交宿主读取，缓存按连接、会话、执行主机与有效目录隔离，并以单调范围世代区分 A→B→A 回切后的旧请求；图片叶节点自持 pending / ready / failed。
- [imagePreview.ts](<imagePreview.ts>) — 原图浮层的开合订阅、滚轮缩放 / 拖动几何与「复原」端口；1 为适配视口，缩放锚定光标、平移受边界约束。
- [imageClipboard.ts](<imageClipboard.ts>) — canvas 转 PNG 写剪贴板。
- [attachIntake.ts](<attachIntake.ts>) — drop / paste 字节通道，真路径归宿主。
- [attachmentOpen.ts](<attachmentOpen.ts>) — 单击打开附件的 IPC 分派与可点判据。
- [pastedImageNames.ts](<pastedImageNames.ts>) — 粘贴图片的会话内编号名（图N / imageN）。
- [scheduleProjects.ts](<scheduleProjects.ts>) — 在独立的 bridge store 中同步工作区候选与当前连接的调度目标能力，区分未知注册表与已知空表。
- [scheduleDestination.ts](<scheduleDestination.ts>) — 用当前标题栏补全已有会话候选，检查草稿选中的落点是否仍然可用。
- [jobObserve.ts](<jobObserve.ts>) — 观察身份与重连锚点的输出累积。
- [jobsKill.ts](<jobsKill.ts>) — armed → pending 停止状态机。
- [scheduleOps.ts](<scheduleOps.ts>) — 自动化任务操作的结算账本：webview 生命周期内唯一、单调递增的操作标识与「这一帧是否结算当前这次等待」（迟到帧、别的行、别的操作一律不结算）。
- [scheduleEditorState.ts](<scheduleEditorState.ts>) — 详情区草稿与编辑基线的状态机：判修改 / 装配 patch 都相对基线，无本地修改时跟随权威目录，保存成功后一起换成权威值。
- [scheduleControls.ts](<scheduleControls.ts>) — 一行上保存 / 删除 / 暂停 / 立即运行与表单只读的统一判据（busy、目录权威、归档、执行中、投递间隔）。
- [jobsOrder.ts](<jobsOrder.ts>) — live / 开始时间顺序，排除 subagent 行。
- [queueOrder.ts](<queueOrder.ts>) — 插话在前，仅改显示顺序。
- [queueHover.ts](<queueHover.ts>) — 实测截断与全文浮层几何。
- [turnRail.ts](<turnRail.ts>) — turnOutline 与已加载窗口的刻点 / 预览。
- [turnRailNav.ts](<turnRailNav.ts>) — 横条与收藏列表的跳转策略；时序 / 几何交 readingPlacement。
