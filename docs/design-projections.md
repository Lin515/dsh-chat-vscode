# 投影与面板：消费规则、决策与边界

修改投影解析、模型、权限、目标、任务或子代理前读本文。线格式来源见[服务端契约](<dsh-server-api.md>)，版本与兼容分支见[兼容规则](<dsh-compat.md>)；会话列表、空壳与未读见[会话设计](<design-sessions.md>)。

## 投影值存储与水位

一个会话域持有一份 `ProjectionValueStore`，按键保存 `{value, seq}`：higher seq wins，同 seq 不覆盖。baseline 按 `asOfSeq` 播种；替换型 baseline 截断旧世代并清理切点上缺失的能力键。迟到 follow 快照不能绕过水位写回已折叠值。

实时帧的 `changes: [{key, val}]` 在同一 `seq` 下先整批写入 store，再派发各键效果；只有新字段缺失才读取旧 `key` / `value`，空数组也是权威值。这样效果读取关联投影时不会看到半批旧值。

`seqOf(key)` 与值读取同一行，供收件箱回执交接比较已观察水位；缺键返回 `undefined`，真实零水位保留为 `0`。seed、truncate 与连接清空同时更新值和水位，不另设会残留旧世代确认的旁路表。

形状解析在 `projections.ts`，读取登记在 `projectionIngest.ts` 的 `PROJECTION_READERS`，新旧判断在 `projectionStore.ts`，效果由 controller 的 `ProjectionHandlers` 映射类型表承接，缺一个键编译即失败。解析、水位与效果分开，新增键须完成整条登记，不另建旁路。

### 关键决策与取舍

- 宿主拥有水位，而不是由界面按到达顺序覆盖。丢弃线上 `seq` / `asOfSeq` 会让旧重放帧把新值顶回去；统一存储使这条契约只有一个裁判。
- 适配器不直接读取 `projections.values.title`；投影标题走 controller 效果，`session/title` 事件仍有独立入口。
- `session/list` 的投影提示不进入会话域的 store，也不为未打开的会话建域。主会话标题不能简单按到达顺序覆盖：controller 单独保存标题与可比较的水位，合并列表、控制流和跟随流，见[会话列表与空壳](<design-sessions.md#会话列表与空壳>)。

## Agent 预设

目录 `agentPresets.selectable` 决定是否提供选择功能，会话投影 `agentPresetSelectable` 决定该会话是否锁定。历史主会话还须有 `sessionListMetadata.blank === false` 和明确的可选值 `true`，生成中不允许切换。不能换用摘要的 `blank`：首条消息受理时摘要先变，直到 `turn/start` 两个投影才一起改变。旧版缺可选位时只允许空白会话选择。

预设目录按代际折算（`agentPresetsFromList`）。`agent-preset-registry` 设置变动时重读目录；只接受当前连接最新一次请求的结果。

0.4.1-alpha.1 起服务端已按 `legacyEnabled` 筛掉隐藏与未开启的 legacy 声明，并另给 `legacyIds` 与 `unavailable`；客户端只再按 `ui-agent-preset.chatEnabled` 隐藏内置聊天模式（它作默认模式或偏好为 true 时保留），把隐藏行并入 `unavailable`，此代不再把 `ui-settings.enabled` 当作预设可见性判据。旧代 roster 没有这些字段、设置里也没有 `ui-agent-preset` 命名空间：仍按 `ui-settings.enabled` 决定是否列出全部健康预设，并用上一版内置文案（含内置 `cordis`）。界面展示与配置名匹配共用 `webview/presetDisplay.ts`：新代调 vendor 的官方 `presetDisplayText` / `isBuiltInPreset`，配置项同时认新旧中英名；已记录但不在可选目录的预设按 `unavailable` 显示（`cordis` 别名按它指向的实际声明显示），仍找不到时按内置词典或原 id。`cordis` 的 id 原样交给服务端，由它按「自定义同名声明优先、否则别名 `standard`」解析。关闭内置聊天或 legacy 开关会清掉未绑定窗口暂存的对应选择。legacy 以目录为准；内置聊天要等当前客户端成功读取设置后再判断。目录先到或首次读取失败时不清暂存；设置到达后即使菜单未变化也同步清理结果。只有唯一可选项就是当前值时隐藏选择入口（空态与输入区同口径）。

`presetAdmission` 放行明确可选的历史主会话，其余与空壳复用共用 `blankShellEvidence`：本地已发言即拒绝；列表行说空则放行，改选还可凭 `sessionListMetadata.blank === true` 放行；列表行在但不说空则拒绝。无肯定证据且列表缺行时，复用按非空处理，改选则明确提示本次没有生效。

`agentPreset` 表示日志记录。未记录时，按会话和跟随流查询 `agentPresets/composed`，只作显示，不猜默认值、不写回；重连重新查询，已记录值优先。查询失败（含三轮 `lookup-not-found`）之后不能留下在途标记，否则后续投影都在占位处早退、入口再也不出现；下一次投影仍须能重查。

菜单每次点击都带上所属会话 id，包括回帧前点回仍有选中标记的原值。仅未绑定窗口暂存新会话选择。宿主先更新在途的末次目标，没有在途请求时才按生效值去重。同一跟随流上的 `agentPresets/select` 串行送达：前一笔结算后，仅当末次目标不同于刚发的档位与当前生效值时补发。选择投影常先于 HTTP 回执到达，它只作废成功回执的写入资格，不清末次目标，也不吞掉同代失败提示。

断线即作废跟随代号、在途改选、排队目标和只读组装值，不等到重连完成；旧请求不再写回、报错或补发。锁定或开始生成也取消排队目标。所有运行状态补丁在 `deliver` 统一处理，因此即使 `turn/start` 早于状态中继，收尾时锁定投影仍未到达，也不会恢复旧目标。

## 执行目录

`workingDirectory` 是 `string | null`，从 `header.cwd ?? null` 初始化。0.2.3-alpha.1 起 Host 折叠 `workspace-root/change`，不再由旧 `working-directory/change` 更新；本扩展不自行折叠这两种事件。通过同一投影登记表消费 follow 开帧、控制流 baseline 与增量；按水位拒绝旧值，baseline 缺键与 null 清空后退回创建目录，不自行从工具参数推断。

`workingDirectoryHost` 是独立的会话投影，不在列表摘要中。有效的 `{id, cwd}` 表示会话另选了执行主机，只用该主机的 `cwd` 作为有效执行目录；缺键、`null` 或坏值使用 DSH Host 的 `workingDirectory` 规则。两项按各自水位更新、随会话片段清空。DSH Host 与 VS Code 扩展宿主同环境：任何现有合法外部 HTTP(S) 连接地址都按同一路径读同一份文件，不探测是否同机；另选执行主机仅用于识别、有效执行目录与隔离，不支持文件操作。切换主机即使路径相同也要撤销旧查询、选区、文件打开请求与芯片分类，并递增 scope 的 `executionHostGeneration`：文件打开、图片解析、附件与芯片分类以该单调世代（含 A→B→A）和 scope、连接、视图绑定一起拒收迟到结果。已发布的芯片分类立即清空并通知界面，不等新工具事件；另选执行主机下不得拿其路径读取 Host 或本机文件，文件相关动作明确提示不可用。回到 DSH Host 后按 Host 文件规则重新探测。图片缓存以连接、会话、有效目录、主机和范围世代为键；只读资源与正文图片的 Host 读取在「执行主机与文件操作边界」及[文件路径](<design-paths.md>)说明。

执行目录用于当前 `@` 查询、标题和正文相对引用，不改创建 / 认领目录、工作区归属、空壳复用、历史过滤、权限或既有进程。**历史记录目标不重算**：工具文件与终端目录分别采信 `meta.path` / `meta.cwd`，清单按 Host 坐标及固定根定位。各消费者的回退口径见[文件路径](<design-paths.md>)。

悬停会话标题可查看完整执行目录，创建目录不同时另列。可切换的标题保留切换提示。Host 依次取执行目录投影、会话创建目录、窗口的新会话目标；都未知时不显示路径。比较保留 POSIX 大小写。另选执行主机时只用该主机的目录，不回退到 Host 的 `workingDirectory`；另列主机 ID 和已知的会话创建目录，即使路径同名也不合并。

顶栏不设目录按钮。另选执行主机的标识沿用 `workspace` 槽位参与宽度实测，空间不足时先于子代理计数、收藏入口和轨迹入口收起；使用 DSH Host 时不占此槽。轨迹页的「返回会话」始终保留。

`workingDirectory` 与 `workingDirectoryHost` 的更新均不产生[消息通知](<design-notifications.md>)。执行上下文变化时仍使旧文件请求失效，并向绑定视图下发最新投影。

## 模型、计划与目标

- `modelSelection` 读取 `next ?? lastUsed`。模型目录默认值与 `catalog.default` 的关系、`routableProviders` / `failures` 的完整消费仍需核对，不能声称已阻断不可路由输入。模型的 `badge` 是可本地化的展示数据，本扩展未显示，不影响模型选择。
- `plan` 有效目标态为 `pending ? !active : active`。进入与退出走命令通道，不靠发给模型的正文或本地乐观值；发送仲裁见[发送设计](<design-draft.md>)。
- `goal` 是 `{goal: {...}, roundsStarted, createdAt, updatedAt}`：目标在内层，轮次在外层；`null` 清空。形状不对可能不报错而恒为空，解析必须由 `goalFromProjection` 处理。
- goal 还有一位**进程内**的 `activation`（`armed` / `disarmed`），投影里**没有**它（durable 投影只记 phase）。来路只有 `goals/get` 的 `GoalView.activation` 与 `goal/activation-changed` 广播；恢复会话 / fork 会新建 agent，服务端在那时置 `disarmed`。采用判据与官方 `GoalDock` 一致（`id` 与 `revision` 都相等），合并、ref 与目标条动作判据分别是 `projections.mergeGoalActivation` / `activeGoalRef` 与 `shared/chat.goalBarActions`；active 且**读不到授权**时既不显示暂停也不显示恢复，不能猜 `armed`。旧服务端没有 `goals/get`（404，`endpointAbsent`）时同样保持未知。

## permissions（权限）

只解析 `currentValue`；菜单固定 read-only / workspace-write / danger-full-access，不消费投影 `options`。custom 或部署自定义选项可能回退到 workspace-write，不能宣称与服务端目录等价。

Auto review 只在 `permissionPresets/catalog.options` 明确含 auto 时开放，不看 `defaultOptions`（新版允许 auto 作为默认值，旧版不允许）。404 缺端点与暂时失败分开处理，瞬态错误不能抹掉已有能力结论；实验集成卸载会改变目录与命令缓存。目录证据与弹层行为见[工具栏设计](<design-composer.md>)。

## todos（任务清单）

形状为 `TodoItem[] | null`，每条只有 `content` 与 pending / in_progress / completed 三态；null 清空列表。渲染 id 是扩展自造的身份，不是服务端身份，不增加不存在的 priority 等语义。

## 用量与上下文

- `contextPressure` 分子取 `projectedTokens ?? pressureTokens`，只含 prompt 侧，不加 output；压缩等 surface 变化可产生负增量。
- 容量与压力不是原子观测。模型切换可能出现新容量配旧压力，不能用一次静态值证明一致。
- `contextBreakdown` 的 systemTokens / toolsTokens / messageTokens 只是近似构成，不能求和冒充压力值。
- `tokenUsage` 是会话累计的 uncachedInputTokens / outputTokens / cacheReadTokens / cacheWriteTokens。缓存命中分母为三个输入桶之和；工具栏 HIT 与悬停共用 `cacheHit.ts`，不取最后一步用量。悬停里命中率上方的「Token 用量」取同一投影的总数（三桶加输出，官方 UsagePill 的口径），不展开计费桶。线格式读取 `cacheReadTokens`，不读视图字段 `cachedTokens`。
- `message.usage` 是最后一步，不代表整轮 attempt 聚合。`sessionStats` 八字段已消费，但主要显示在 tps 悬停，不等于完整的 turns / steps 常驻面板。

## 子代理：目录、身份与活性

| 来源 | 身份与状态 |
|---|---|
| subagentCatalog 投影 | id / createdAt / mode / label；没有 kind、activity |
| subagent/catalog durable 事件 | 已知 version=0/1/2/3 / childId / childCreatedAt / mode / label；新版可带 name，当前不作显示身份；没有 activity |

目录按 id 只增并入，缺失 activity / unread 不覆盖已知值；不同来源不是完整超集。运行状态来自 `api-session/status` 中继，宿主账本处理晚登记回填；unread 是本地已读账本，不是目录字段。继承前缀按 `session/end-seed` 的 inherited 位排除。

`subagents/list` 这个旧 RPC 已在 0.1.7-alpha.1 删除，读取端对它兼容的分支也已按期限移除（见[兼容](<dsh-compat.md>)）。`session/follow` 的完整投影开帧、`session/control` 的 baseline 和实时整值已足以使目录就绪；合法的空目录也算就绪，零星事件与无水位缓存则不算。打开会话或重连不逐域请求 `session/projections`。只有使用目录时仍无权威结果，或需要补齐未打开父域的兄弟目录，才取该域快照；有序值比较 `asOfSeq`，无序缓存只补已知目录中没有的行。同一客户端重连也重新确认就绪状态，旧代次请求不得回写。

打开、follow、page、prompt 与 stop 均按真实地址路由：continuable 可继续，one-shot 只读，unknown 模式不得猜成 continuable。

### 子代理计时

`subagentTiming` 投影是 `{settledMs, active?: {since, through}, lastTurnCompleted?, lastTurnEndedAt?}`。`settledMs` 是子代理有描述符后已结束轮次的累计耗时，`active` 给出尚未收到 `turn/end` 的轮次边界，`lastTurnEndedAt` 是最近一轮的实际结束时刻，不代表成功。界面不以 `lastTurnCompleted` 推断状态。计时不改变运行和已读标记、Token 或排序。

宿主用一份计时账本（`controller.subagentTimings`）服务两条来路，按各自截止水位取新、旧值不回退：

- `session/list` 每行的 `projections.values.subagentTiming`（`projections.asOfSeq`）给目录打底；行缺席、普通化、删除 / 归档时退掉账本。连接换代时清空计时和水位，并作废域投影存储里的那一行（值连同水位）：新连接常常重放**同一水位**的折叠值，只清账本的话 `ProjectionStore` 会把它判成陈旧帧、效果不派发，账本再也没人回填（作废之后同水位重放才能落地并派发）。
- 已打开的子会话从自己的投影读取，未打开但已在树中的子会话直接从全局控制流读取基线和增量，不新增订阅。运行中只有 `active.through` 前进时只更新账本，不重推目录；所有目录和树节点都在下发时取最新值。

计时随目录行下发（`SubagentView.timing`）。菜单展开且存在带 `active` 的运行行时，界面每秒按当前时刻刷新一次；已停止的行若仍有 `active`，只计到 `through`，不推断停止原因。`lastTurnEndedAt` 是可选字段，旧检查点缺失时只显示累计，不用 `updatedAt` 代替。没有计时投影时行尾不占位。

**悬停提示冻结详情时钟**：原生 `title` 没有原地更新通道，运行中的行每秒改写它会让提示反复弹出。指针进入时详情停在行尾当时显示的那一刻，行尾紧凑时长照旧每秒前进；移出即恢复，再次移入取最新值。停止时提示改用 `through`，不再随时钟变化；若停止状态先到、最终计时投影随后到达，提示可再更新到最终值。悬停期间这一行若又开始新一轮，冻结推进到那一刻一次，之后在新一轮里继续冻结。键盘聚焦不冻结。冻结只在读数层，不改宿主投影、排序与状态。见 `webview/subagentTiming.ts` 的 `subagentDetailNow` / `subagentTimingFace`（`detailNow`）与 `App.tsx` 的 `SubagentCatalogRow`。

### 子代理切换与排序

标题点击后的切换清单画的是**整棵多层树**（`subagentTree`，用户 2026-10-20 口径）。宿主维护一份跨域的 `subagentIndex`：`session/list` 原始行的 `parentSessionId` 给出父链，`projections.values.subagent` 给出这条会话自身的模式与 label，各目录并入点再补描述符 label / 创建时刻。树由 `subagentTree.ts` 先序展开：第 1 层是顶层会话直接调用的子代理，与顶层会话行同级对齐；更深层按 `depth` 缩进。普通会话没有子代理、自己也不是子代理时不发这个键，标题保持纯文本；正在看子代理时树根永远是顶层祖先。父链断掉的节点不硬塞到根下，环只出现一次。切换任意一层由同一份索引给出真实父会话与模式，不再限制只能切兄弟。

目录行的**显示顺序**按判定时间从新到旧（`subagentOrder.ts`）：用户消息（`sessionListMetadata.lastPromptAt`，实时来路是 `api-session/activity` 的 `updatedAt`，`session/list` 行的 `updatedAt` 作整份打底）与一轮收尾（宿主亲历的 `api-session/status` running→false）两者取新、不加优先级，agent 的过程消息不参与判定；并列按创建时刻（更晚建的在前），再并列才退回发现顺序。创建时刻来自投影 / durable 事件的 `createdAt`，对两条路径是同一份事实，所以父会话目录与子代理页的父目录快照永远给出同一个顺序；DSH 0.2.3-alpha.1 起初始委派任务以 `agent-message` 落盘，不再发 `api-session/activity`、也不更新 `lastPromptAt`，宿主因此在登记目录行时、排序账本尚无该条时把 `createdAt` 记作该子代理的**起始判定时间**（见 `controller.mergeSubagentEntries`；已有判定时间不覆盖），新建子代理在打开清单前就排好，不会等菜单那趟 `session/list` 回来才跳位。排序键在下发与父目录快照两处**现算**，不写回目录——否则重放会用旧顺序盖回去。用户消息的实时中继让顺序在后台当场跟上，打开标题清单不再等约一秒的整份列表才跳位。

收尾证据独立于展示用 running：仅 `api-session/status` 的 true 登记待结算证据，false 一次性消费。列表 true 只是打底，不算亲历开轮；列表 false 不抹掉已经亲历的 true，也不直接记收尾，因此列表刷新穿插与同名迟到 false 都不会漏记或重复刷新顺序。

完整列表采纳时，清理已消失、变成普通会话、删除或归档的子代理。每份在途列表单独记录等待期间的实时证据（`noteSubagentLiveEvidence`）：status、activity、计时投影、目录和父目录更新同时保护索引、计时、排序与待结算记录；清理旧父节点不连带删除有新证据的后代。请求结束或连接换代即回收保护集合。

并发列表先发后到时，按已采纳水位整份拒收旧列表；先发先到时，旧列表写入的身份和计时不算实时证据，新列表仍能裁掉缺席的节点，包括旧列表首次带回的节点。连接收线清空索引并拒收旧在途列表，迟到的父目录 / 目录 RPC 不回填。父域回收不清理，返回后重放目录仍保留顺序。删除 / 归档后的服务端残留列表行、status 与 activity 不重新填账。读树是纯读，不登记也不复活节点。见 `subagentOrder.test.ts`。

### 父域回收与显示名

父域与所有直接子域共享一份 `SubagentCatalog`：目录行、就绪状态、投影水位与在途请求均属于目录所属会话，而非发起窗口。切换种子只补缺，补齐后同步通知父窗口、所有兄弟窗口和整棵树。父域回收时只保留目录这一键，不带走其余投影；最后一个读者离开后，旧请求不能写入同 id 新建的目录。

断线和同客户端重连都保留目录行供展示，但作废目录水位（包括完整快照缺键的截止点）、就绪状态和在途请求。新连接可以接收更低或相同水位的有效结果。当前连接内，损坏的块不占水位，失败与无序缓存不阻挡下次重试。

无 label 时发帧现算显示名：真 label → 打开时描述符 / 会话标题 → 标题账本 → id。不写回目录，避免重放将本地标题覆回 uuid。标题账本来自 session/list 与已打开会话 title patch，由列表刷新、菜单打开与子代理收尾防抖维护时效。

## jobs、inbox 与轮次大纲

- jobs 名册来自 `job/list` 流的整表 rows，旧 `session/control` 兼容通道已按期限删除，不走投影。输出单独走 `job/follow`；五态为 running / stopping / completed / killed / failed。打开面板只重发宿主内存，不刷新服务端，不能把“点击后出现”直接归因为取数时机。
- 后台任务行、悬停与操作提示优先用非空 `description`，缺失时用 `label`（空标签退到 `id`）。展开区与复制始终使用原标签，不把任务说明当成可执行命令。
- inbox 投影经 `queueView.ts` 折算，context 不显示；queued / steering 的呈现与操作差异见[发送设计](<design-draft.md>)。
- turnOutline 已登记消费，大纲独立于本地分页窗口，含未加载轮次的预览与跳转。
- imageLimits 的已消费项和整批准入缺口见[附件设计](<design-attachments.md>)，不在这里维护第二份限额表。

jobs 的入口计数、可见性与状态色差异须按当前 UI 核对，不把历史视觉观察当新缺陷。旧报告的“完全不读 inbox”“完全丢弃 turnOutline”不是现状。

## 自动化任务（schedule）

完整的消费与管理口径见[自动化任务](<design-schedules.md>)；这里只保留它与其他面板共用的纪律。自动化任务并进后台任务抽屉的**自动化任务**分区（`webview/components/Schedules.tsx`），三种视图状态各自独立，**不许**合并成一句「没有任务」：

| 视图 | 状态来源 | 不许折成什么 |
|---|---|---|
| 清单 | `schedulesStatus`：`undefined`（没问过）/ `loading` / `ready`（可能是空表）/ `unsupported`（端点不存在）/ `error`（这次没拿到） | 「没有自动化任务」 |
| 执行记录 | 帧上的 `code`（任务不存在 / 游标失效）、`error`（这次没拿到）、`hostUnavailable`（宿主连问都没问出去）与「成功读到的空历史」四者分开 | 空表 |
| 变更结算 | `schedules/result` 的 `ok`、稳定错误码与 `opId`；`code` 缺失 = 请求根本没发出去 | 「已保存」 |

宿主只读零形参的**全局目录**（`schedule/catalog`）并整份保留，本会话只是界面上的派生过滤（与官方 `taskInvolvesSession` 同口径：相关会话集合**或**投递落点命中即算，旧代才退回原始会话绑定）；全局视图与全局操作因此不必再发第二次请求，也不会被当前会话过滤拦住。新代状态为 `active` / `paused` / `ended`，旧代为 `active` / `inactive`；只查活跃任务会丢掉已经结束但仍可查看和删除的记录。刷新时机有四处：**会话域建起来时预取**（静默）、面板打开（`listSchedules`）、`schedule/changed` 广播（只刷**有人等过**的域，`schedulesWanted`）、socket 重连（广播没有重放，不补读就会一直显示掉线前的任务集）。预取不是可选项：抽屉入口的指示灯要在**从没打开过面板**的会话上就亮得起来（见下），而背景刷新失败**保留上次结果**、连状态都不动——一次抖动不该把「已读到 3 条」改写成「读取失败」。

**入口指示灯**：有待执行（`status: 'active'`）的自动化任务时，顶栏的后台任务按钮**亮起**——与后台任务在跑时同一个入口、同一种活动色，但**不呼吸**（判据在 `webview/activity.ts` 的 `jobsEntrySignal`，用户 2026-10-15 口径；三档 `off` / `pending` / `busy`）。两条来源合在一个判据里，因为它们指向同一个抽屉的两个分区；已结束与词表外的状态都不点亮，与后台任务那边同一条「不认识就不认领」的纪律。档位分开的理由是这只界面把「呼吸」当作活动的专用信号（运行圆点 / 思考鲸鱼 / 待办刻点）：`pending` 时并没有任何东西在执行，而一条每日或固定间隔任务会让入口长期亮着——给它配一段永远跑的动画是谎报活动，与用户抱怨过的「会话早停了、那点还在闪」是同一类错。

变更一律是**比较并交换**：新代走 `schedule/edit`（`patch` 只带改过的字段，基准是用户开始编辑时看到的 `updatedAt`，缺失明确发 `null`），旧代改时间才用 `schedule/update` 的完整规则原文（`scope.scheduleExpected`）。创建、立即运行、暂停恢复与名称 / 指令 / 目标编辑是新代能力，旧代不暴露；代际按目录形状判，空目录才用零形参只读的 `schedule/deliveryLimits` 探一次，只有明确的 404 才算旧代。

管理端点可用不等于支持按工作区 ID 创建会话。后者单独按当前连接的 `workspace/follow` 判定，不能从任务目录是否为空、是否支持 `schedule/edit` 或路径是否相同推断，详见[自动化任务](<design-schedules.md>)。

执行记录按需读取、一次 20 条（与官方详情页同口径），`before` 是上一页最旧一条的 messageId（排他游标）。新代 `schedule/history` 只传 `{id, limit, before?}`，旧代额外带 `sessionId`。`earlierRecordsUnavailable`（旧记录没有指令快照）与 `earlierRecordsPruned`（确实被保留窗口裁掉过）是两件事，只有后者配显示保留口径。

删除是**硬删**（任务行与已保存的投递记录一起没）；新目录走 `schedule/edit` 的 `{id, action:'delete', expectedUpdatedAt}`，旧目录保留 `schedule/delete` 与原始会话绑定。两段式确认与后台任务的停止按钮共用同一台状态机（`webview/jobsKill.ts`）。

有意差异（不当作缺陷补齐）：没有官方详情里那个「在官方界面打开原会话」的入口（本扩展在面板内展示目标会话）；会话头部的提醒时钟与会话行时钟标记未做（本扩展的等价信号是抽屉入口那颗指示灯，见上文）；`cron` 与 RRULE 显示规范表达式 / 原文本身，不渲染自然语言描述。删除不会取消已经在途的那一次投递——服务端契约如此。

## 会话视图字段一致性

`sessionView.ts` 是快照与 patch 的共同字段登记表。切会话须带 `historyLoading`、`subagentEntries`、`subagentTree` 等清空值；宿主字段与视图字段不能混用。JSON 清空发 `null`，不发会被序列化丢弃的 `undefined`，与 `jsonSafeFrame` / `mergeWirePatch` 配套。

## 验证与未覆盖边界

离线回归入口：projectionIngest、projections、sessionView、wire、subagentSwitch、subagentTitle、subagentTiming、cacheHit、schedule、scheduleManage、scheduleEditor 与 scheduleConcurrency。真实 plan / goal / subagent 探针须按[验证约定](<../AGENTS.md>)获得当次批准；离线解析正确不证明完整产品能力或安装端时序。

- 会话累计用量胶囊与分桶对话框、自动化任务在**官方那几处**的活跃指示（会话头部提醒时钟、会话行时钟标记、`schedule_create` 卡片）未做（本扩展的等价信号是抽屉入口那颗指示灯，见上文）。提醒目录 / 执行记录 / 运行时间编辑 / 删除，以及新代的创建 / 立即运行 / 暂停恢复 / 名称指令目标编辑已并入后台任务抽屉；真实服务端上的时区与 DST 边界、限流时序、归档目标、`schedule/changed` 的跨客户端联动仍只有离线断言与契约证据，没有安装端验收。
- 子代理计时已有离线回归（`subagentTiming.test.ts`：投影解析、运行 / 中断 / 结束 / 旧版缺键、列表 hint 覆盖未打开 scope、live 投影与水位、悬停冻结的读数分离）与 `subagentHover.test.ts`（独立 jsdom 渲染生产目录行：悬停期间原生 `title` 零改写、节点不被替换、行尾继续前进、停止 / 移出重入 / 聚焦 / 中英文案）；`?timing=1` 预览素材用于观察。原生提示的实际弹出与闪烁属于浏览器 / 系统绘制，jsdom 观察不到；真实服务端上的计时推进节奏、跨客户端同时观察同一条子代理、以及窄侧栏下的最终排版仍待安装端验收。
- 模型目录默认值、可路由性与 failures 的完整消费，部署权限 options，未知 context form 的呈现仍有差异；未知 form 不能猜成已知六种之一。
- 官方 depth / completed 的实际渲染、部署 permission-presets 配置、两种容量来源在真实会话中的分歧频率，以及典型会话 header 去重效果与真实 transcript 下的流程体量，既有证据不足。
- 功能缺口是否跟进是产品决策。零样本、局部测试与接通地址均不证明面板完成或官方等价。
