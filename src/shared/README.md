# src/shared/ — 宿主与界面共用（纯函数、无环境依赖）

运行环境：宿主与 webview **两边共用**——纯函数，不碰 `vscode` 也不碰 DOM。
上一层的说明见 [../README.md](../README.md)。

- `chat.ts` — 视图模型：宿主与 webview 共用的聊天状态形状（刻意与线协议解耦，协议变更只影响 `dsh/` 适配层）；含按窗口的 `HistoryDirectoryView` / `HistoryScope` / `DirectoryOption`。
- `ipc.ts` — 宿主 ↔ webview 的消息协议类型（`HostToWebview` / `WebviewToHost`）。
- [mediaFeatures.ts](<mediaFeatures.ts>) — 可选语音与推理翻译的能力快照、请求及回帧。
- [controlPanel.ts](<controlPanel.ts>) — DSH 控制面板的共享契约：`ControlPanelViewState`（live/settings/capabilities/pending/diagnostics/language）、面板双向消息、动作与设置键清单、`CONTROL_PANEL_VIEW_TYPE`；面板界面在 `src/controlPanelUi/`。
- [serviceSettings.ts](<serviceSettings.ts>) — 守护进程和控制面板共用的空闲阈值范围、单行设置判据。
- [readingTarget.ts](<readingTarget.ts>) — 朗读和收藏共用的正文与持久消息标识，供轮尾按钮、宿主校验与收藏定位使用。
- [sessionSearch.ts](<sessionSearch.ts>) — `session/searchStream` 的线形状、查询规范化（trim / 拒 NUL / 500 UTF-16）、严格帧解码与高亮边界、端点缺失判据，以及宿主 → 界面的搜索回帧类型。
- [workspaceManagement.ts](<workspaceManagement.ts>) — 工作区编辑快照、目录选择、标记 / 撤回加入 VS Code 与保存请求、定向回执和失败分类。
- [fontZoom.ts](<fontZoom.ts>) — 滚轮缩放的字号步进与范围。
- [toolbarPreference.ts](<toolbarPreference.ts>) — 底栏可选档位、默认优先级、保存值归一化与单步操作。
- `wire.ts` — 宿主 → webview 的过线语义：JSON 过线会丢 `undefined` 键，清空字段必须发 `null`（`jsonSafeFrame` / `mergeWirePatch`）。
- `jsonValue.ts` — 未知 JSON 值的形状收窄：`isRecord` 只认普通对象（排除 `null` 与数组），读字段前先过这一道。
- `attachmentGate.ts` — 发送门的唯一判据：文件附件是否就绪、阻止发送的原因是上传中还是上传失败；宿主兜底、界面按钮与 `buildPromptContent` 同源。
- `autoSelection.ts` — `dshChat.autoSelection` 的三档口径（`off` / `selection` / `file`）与旧布尔值的迁移；宿主只按它决定要不要生成 / 投递编辑器选区引用。
- `diff.ts` — 编辑类节点的 diff：两条来源归一成 `DiffHunkView`，只做行序列与增删计数，排版交给界面；`diffClipboardText` 给复制按钮拼纯文本载荷（路径行 + `- ` / `+ ` / 两个空格前缀，覆盖被折叠的行）。
- `changesSummary.ts` — 改动清单的缓存键（必须带会话 id，事件 seq 是按会话各自编号的）、卡片可见行，以及只在唯一命中时成立的路径关联。
- `trajectory.ts` — 轨迹视图的线格式与视图模型（记录种类逐字对齐官方契约；**含请求表 `TrajectoryRequest`**——请求级检查器吃的选项 / 用量含会话累计 / 请求计时都在这张表里；时间线投影已 vendor 到 `src/vendor/`，这里只剩类型与域坐标换算）。
- `toolMeta.ts` — 工具行的契约事实：工具分类、退出码解析（`[exit code: N]`）、running/ok/error/stopped 状态语义，纯数据与纯函数。
- [ptcActivity.ts](<ptcActivity.ts>) — 转导出官方子调用活动分类；统一程序行和过程组的在途状态与最新运行调用判定。
- `workspacePath.ts` — 跨平台路径的纯字符串判据：POSIX / 盘符 / UNC 的绝对形态、只拼接不规范的相对解析、记录值读取、终端标签的点段折叠，以及**不转小写、不消点**的身份比较键（身份只能由执行世界规范化）；`directoryPathKey` 是宿主历史范围与界面目录胶囊共用的目录身份键（Windows 形态忽略大小写，POSIX 保留大小写与根）；`normalizeLinkTargetPath` 按执行目录容忍链接目标里盘符前多出的一个 `/`（`/D:/dev/x`），POSIX 与未知执行目录不碰。
- `toolPath.ts` — 工具参数与路径模型：`ToolArgsReader` 增量读取已闭合的顶层字符串，`file_path` 闭合即可作为路径，`path` 兜底须整份参数合法。工具行打开目标以记录值优先且不凭空造动作，运行/失败/嵌套只对绝对参数放行；另有产物三档（`mutationResultPath`）、终端目录标签（记录 cwd 原样、旧根调用按创建目录回退、运行/嵌套不猜）。
- `toolCard.ts` — 工具卡契约事实：从「工具名 + 参数 + 结果元数据」折出卡片数据（对齐官方 `deriveSummary`，终端目录按 `toolPath` 的判据取值）；网页卡参数校验、来源与图片来源投影复用 `src/vendor/ui-tool/web-card.ts`，图片搜索来源分类复用 `search-image.ts`。
- [webImagePreviews.ts](<webImagePreviews.ts>) — 网页搜索图片预览 / 卡片缩略图的共享出口：复用官方 `WebBlock` 副本的 `webImagePreviews`、安全链接与标题判据；图片只接受 https，来源链接允许 http(s)。
- `toolDetails.ts` — 子代理、团队、后台任务、目标、定时任务、Cordis、会话与终端的结构化结果识别及语言无关投影。
- `extraTools.ts` — Office、桌面操作与时间线任务的结果校验、专用视图和可展开判据。
- `cuaKeys.ts` — 桌面操作的按键名和修饰键展示规则。
- `todoChanges.ts` — 待办历史基线、进度、变化分类与未变化条目。
- `toolPatch.ts` — 补丁解析、文件摘要与移动目标。
- `toolSource.ts` — 工具节点里「语言可确定」的源码事实：workflow 的 `script`（旧 `code` 兜底）与精确 inspect 工具（含本地 `cordis_package_inspect` / `cordis_runtime_inspect`）的整段 JSON OUT 判据；不解析字段树。
- `skill.ts` — `skill` 工具节点的文本事实：从参数认合法技能名、从结果信封里只取 `<skill_instructions>` 正文；不构造路径（SKILL.md 路径只认服务端 `skills/list`）。
- `toolQuestion.ts` — `ask_user_question` 问卷事实：题目在调用参数、答案在工具结果，两份 durable 材料折出问卷记录（重载后卡片不丢）。
- [questionIntent.ts](<questionIntent.ts>) — `user-questions/request` 的 `intent` 线格式验形：只留卡片需要的字段（远端图标不过线）、本地化文案逐份验形，并落实「新 `remember` 权威、旧 `always` 只补持久允许」。
- [questionView.ts](<questionView.ts>) — waterfall 题目数组折成界面视图：逐字段收窄、跳过认不出的题目，`wait` 请求不保留 `approval` 意图（定时问卷不能被只读观察者当成授权）。
- [transcriptView.ts](<transcriptView.ts>) — 工作步骤展示（官方 `ui-chat.transcriptView`）、收起时机（`collapseTiming`）与收起后显示的回复（`foldedReplies`）的取值归一化、默认值，以及四档展示策略（整轮折叠 / 过程分组 / 实时详情 / 已结算推理预览 / 程序调用行）；宿主与界面共用这一份。
- `imageRef.ts` — 正文图片引用分类（远程 / 内联 / 本地路径）：判断哪些该交给宿主读成 data URL。
- `injectedSource.ts` — 「自动载入的上下文」条目的结构化字段解析（按官方各 `form` 的正文逐条解析，全有或全无）；另给消息正文用的「跨会话引用标题 ↔ 会话 id」读法（逐条跳过认不出的条目）。
- `localizedText.ts` — 服务端给的本地化文案（`{en, [locale]}`）的形状校验与取值（审批 `displayReason` 等官方口径）；`pickNonBlankLocalizedText` 把空串 / 纯空格当缺失，供展示层回退原文或本地词典。
- `mentions.ts` — `@` 引用的文本形态：宿主插目录引用与界面补全插入必须产出一模一样的拼写；另给「这一块指向什么」的判据（浏览入口 / 目录查询（含盘符裸写）/ 去行号区间的语义路径 / 对话引用 token 的会话 id），宿主与界面共用同一份（判「这块是不是已经能引用到内容」、要不要列对话候选、要不要等判定）。路径安全判据也收在这里：自动引用只用**能安全折算**的目录键（`selectionDirectoryKey`，保留大小写、拒绝点段 / 设备命名空间），相对路径拒绝 POSIX 字面反斜杠、盘符样式与行号后缀歧义；它不同于只读副本的仅比较键 `remoteSelectionCwdKey` 和历史目录身份键 `directoryPathKey`。
- `presetMatch.ts` — 配置项里的预设（可以写 id，也可以写界面上的名字）折成服务端认的 id：id 优先，名字取目录里第一个命中的。
- [scheduleRule.ts](<scheduleRule.ts>) — 官方 RRULE / Temporal 引擎的薄适配：规则规范化、真实日期、时区和 DST；不另写发生时刻算术。
- [scheduleProjects.ts](<scheduleProjects.ts>) — 自动化任务的工作区候选与默认选择：按工作区 ID 区分同目录项目，旧服务端按路径去重并补充会话目录。
- [cron.ts](<cron.ts>) — 官方 Cron 字段解析器的薄适配，只转拒绝形状；用于任务规范化与草稿比较，不另写 STAR 归约，也不承担时区 / 发生时刻算术。
- `schedule.ts` — 自动化任务的显示与管理口径：频率 / 相对时间的措辞、运行时间草稿与 `change` 装配、cron 方言校验、时区清单与墙上时钟换算（服务端要求一次提交带上完整的新规则，拼错就是一次静默被拒的保存），以及新代的管理面纯函数（下一次运行时刻、归属过滤、编辑草稿 / 只提交改过的字段 / 冲突重放）。
- [fileOpen.ts](<fileOpen.ts>) — 文件类型、扩展名规范化、外部应用限制、打开方式与偏好协议。`fileOpenExtension` 按清单匹配文件名；`effectiveFileOpenChoice` 为宿主打开与界面悬停判定当前可用的方式。
- [fileLinkInfo.ts](<fileLinkInfo.ts>) — 文件链接悬停目标信息（文件 / 目录 / 缺失 / 不可用、目录工作区归属与目录包标记）的共享类型与回帧形状校验。
