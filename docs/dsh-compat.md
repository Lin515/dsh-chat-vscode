# DSH 兼容性追踪与对齐

**本文是什么**：本扩展与官方 `@deepseek-ai/dsh` 的版本对齐规则、当前对齐基准，以及**兼容代码的
登记与退役**表。**什么时候读**：官方发新版后、要改协议相关代码前、要删「兼容旧版」的分支前；
以及发布扩展版本时定发布去向（商店还是只发 GitHub）。

工具在 `scripts/dshCompat.ts`（命令 `npm run dsh:watch` / `dsh:check`）；分级与抽取规则在
`scripts/dshContract.ts`。契约面本身见 `docs/dsh-server-api.md`。

**本文不记历史核对台账**：逐版本的核对结论写入提交说明，涉及发布的用户可见变化写入该版
`CHANGELOG.md`。本文只保留规则、当前基准、仍待决定或暂缓的事项与兼容层登记。

---

## 一、官方渠道（事实，不是推测）

官方只发四档，映射写在它的发布脚本里（`deepseek-harness/scripts/release/families.ts` 的
`DshFamily.distTagForVersion`，断言在同目录 `families.spec.ts`）：

| 官方版本串 | npm dist-tag | 俗称 |
|---|---|---|
| `x.y.z` | 不设 tag → `latest` | 正式版 |
| `x.y.z-rc.N` | `next` | 候选版 |
| `x.y.z-alpha.N` | `alpha` | 内部版 |
| `x.y.z-canary.N` | `canary` | 金丝雀 |

- **没有 beta 档**。真出现 `beta`，按上面的映射会落进 `next`；本工具把它单列，只是为了不误判成 rc。
- **发布 npm 是手动动作**：`.github/workflows/release-publish.yml` 是 `workflow_dispatch`，
  `release:verify` 要求当前 ref 为 `dsh-v*` tag，因此 tag 先于 npm 发布存在。工具把有 tag、
  暂未查到 npm 的版本标为仅 GitHub；这只表示检查时的状态，也可能是尚未发布或查询失败，
  不能据此断言官方永远不发布 npm。

---

## 二、判定 → 动作 → 发布去向

契约差异分三级（规则与实现见 `scripts/dshContract.ts`）：

- **P0 破坏**：本扩展**在用**的东西消失 / 改名 / 内容变了。
- **P1 新增**：官方新增端点 / 事件 / 类型，或我们消费的类型**只多了成员**——读的一方不受影响，
  不崩；是否跟进是产品决策。（`dsh:check` 会把「只新增」单列成 `type-members-added`，与破坏分开。）
- **P2 无关**：不在消费面上的变化。

| 契约差异 | 扩展动作 | 发布去向 |
|---|---|---|
| 只有 P2 | **不动代码、不发版**，核对完直接把基准行推进到该版本 | 无 |
| 有 P1、无 P0 | 可跟进；不跟进也推进基准行（P1 是产品决策，不影响「已对齐到这一版」） | 无 |
| 有 P0，且该版本是 npm `latest` | 改代码 + `npm run typecheck` / `test` / `build` + 版本号 + CHANGELOG，**处理完才推进基准行** | **扩展商店 + GitHub Release** |
| 有 P0，且该版本不是 `latest`（alpha / rc / canary / 仅 GitHub） | 同上 | **仅 GitHub Release** |

逐版分级与处理结论写进提交说明。若发布含对齐改动的扩展版本，在该版 CHANGELOG 里写明**对齐的 DSH 版本**和用户可见的变化。

### 对齐流程：先列差异，再定范围

1. 先跑 `npm run dsh:watch`，按发布顺序逐版跑 `npm run dsh:check -- <版本>`。有多个待核对版本时，
   用 `npm run dsh:diff -- <上一版> <目标版>` 对比相邻快照，不为了生成报告提前推进基准。
   对照官方 tag 和 npm 产物人工复核，补上报告未覆盖的端点、可选插件、事件和行为变化，并核实疑似误报。
2. **在修改扩展代码或推进基准之前，先向用户列出逐版 P0 / P1 / P2 清单**。分开写自动计数和人工复核结论；
   没有项目的等级也写「无」。每项说明上游改了什么、扩展当前是否消费、是否需要新增消费。
   自动报告 `0 / 0 / 0` 不能代替人工结论，工具的推进基准提示也不能代替范围决定。
3. 清单列完再决定本轮范围：确认的 P0 必须处理；P1 给出接入或暂缓的建议，尚未明确取舍的先向用户确认，
   不默认接入；P2 只说明影响，不为它改代码或发版。处理并验证后再推进基准。

### 词汇漂移（工具看不见，必须人工核对）

会话事件是**开放词汇表**，而内核新增事件类型**不需要改 dsh-session 的类型文本**：
`job/registered` / `job/settled` 在 `@deepseek-ai/dsh-jobs` 的模块增强里，
`working-directory/change` 在 working-directory 包、`image/offload` 在
compaction-image-offload 包里声明，契约快照里那份 `SessionEventMap` 一个字都不变。
所以 `dsh:check` 对这类新增**一声不响**：报告里没有，不等于官方没有新增。

漏登记的代价落在运行期：`src/dsh/protocol.ts` 的三个集合（渲染 / 知情静默 / 消费）
认不出、事件又没带 `ignorable` 时，适配器按「内核冒出了本客户端从未见过的词汇」弹提示条
（宿主日志每种类型只记一条，**提示条是每条事件都弹**——`job/registered` 与 `job/settled`
意味着每次 bash / pwsh / 子代理任务各弹两条）。

因此每次对齐版本时**必须**额外做这一步：

1. 取目标版本的官方词汇表：内核仓库 `packages/core/session/src/known-event-types.ts` 的
   `KNOWN_SESSION_EVENT_TYPES`（由 `scripts/gen-persistence-catalog.ts` 生成，含各模块增强
   登记的全部类型）；npm 产物里对应 `@deepseek-ai/dsh-session` 的 `known-event-types.js`。
2. 与 `src/dsh/protocol.ts` 的 `RENDERED_EVENT_TYPES` ∪ `SILENT_EVENT_TYPES` ∪
   `CONSUMED_EVENT_TYPES` 双向求差。官方有、本扩展没有的逐个提出建议分类：有界面的进渲染、
   纯簿记的进知情静默、要读内容的进消费（三集合互斥）。反向差额要核实是否为旧版兼容而保留。
3. 先把差额与建议分类列进对齐清单，确定范围后再修改事件表，并同步 `scripts/unknownEvent.test.ts`
   的 `ADDED_KNOWN`（该测试会拦住漏登记）。核实双方差额都已处理，差额与处理结论写进提交说明；
   若发版则将用户可见影响写进 CHANGELOG，不另立台账。

---

## 三、兼容代码的规矩

1. **能同时兼容新旧就兼容**，不要为了跟进新版而把还在用旧版的用户抛下。两个模式：
   - **新名优先 + 记住可用名**（`runCommand` 的 `images` ↔ `submittedAttachments` 回退）；
   - **双通道读、新通道权威**（`onControlFrame` 同时读 `queues` 帧与 `inbox` 投影）。
2. **每条兼容代码都要登记到「兼容层登记」一节**：兼容哪个 DSH 区间、落在哪个文件/函数、起算日、
   移除期限。写清「为什么留着」与「什么时候能删」——否则到期后没人敢删。
3. **移除期限 = 起算日 + 两个月**（口径 2026-09-25 由半年缩短）：兼容旧版只保这么长的窗口，
   更老的用户已经该升级了。到期后由 `npm run dsh:watch` 报出来（打印已到期的条目），
   确认没有用户还在受影响版本上之后，删掉旧分支并把该行从登记表里移除。
4. 存量兼容代码（本表建立之前就写下的）以**本表建立日**为起算日。

---

## 四、当前对齐基准

**这里只记一个版本，不记历史台账。** 基准行的用途与推进时机：

- `npm run dsh:watch` 只列**基准之后**的官方版本；`npm run dsh:check -- <版本>` 拿基准与目标版本求差。
- **把那一版的差异处理完才推进基准**（有 P0 就改完代码并跑过三件套，无影响就直接改）。
  没处理完就保持原样——`watch` 会一直把基准之后的版本列出来，直到有人收尾。
- 基准**单调向前**：它之前的官方版本不需要核对（从最早的 tag 补起会把二十多个历史版本变成待办）。
  要看两个历史版本之间的差异，用 `npm run dsh:diff -- <旧版本> <新版本>`。

本扩展当前对齐：DSH `0.2.3-alpha.4`（alpha 渠道；2026-12-07 自 `0.2.2-rc.5` 逐版核对到 alpha.4。**P0**：模型目录与原生桌面打开搬到新命名空间（`models/catalog`、`desktopFiles/*`），`origin` 放宽出 `'side'`（按官方侧栏同判据隐藏），`fileReferences/list` 与 `ModelCatalog*` 类型随包搬家；前两组走新名优先双读，后两组无需改代码。**词汇差**：`workspace-root/change` 与 `action-cards/decision`，已登记为知情静默。会话创建 / 提示 / 队列 / 投影契约、认证 cookie、desktop-host 连接、文件路径与媒体读取边界未变。）<!-- dsh-compat:baseline -->

`0.2.2-rc.2` 新增的失败续跑入口、工作区搜索接口及子代理名称显示仍暂缓（P1）；现有非空发送、文件访问和按会话 id 管理子代理的链路不依赖这些能力。`conversationContinuation` 与 `kind:'retry'` 的含义见[服务端契约](<dsh-server-api.md>)「后续版本的契约变更」。

### 暂缓待办：0.2.3-alpha.4 的新增能力（P1）

以下都是官方新增、本扩展**当前不消费**的能力；不跟进不会破坏现有链路，是否接入由产品决定。

- **模型标签 `ModelCatalogModel.badge`**：提供方自由文本（可带译文）加 tone，官方模型选择框把它显示在名字旁。属于展示数据，接入需要 webview 侧按当前语言取值。
- **`permissionPresets/set`**：设置权限预设的新端点（本扩展仍走命令与 `permission` 设置命名空间）。
- **`workspace/archiveAllSessions`**：一次归档整个工作区的会话；本扩展现有的按会话归档不受影响。
- **`subagents/selectModelByUser`**：用户在子代理面板里改子代理模型。
- **侧栏会话**：`session/fork` 的 `origin: 'side'` 允许创建侧栏对话；本扩展只隐藏别人创建的这种会话，不提供创建入口。
- **`session/initializeDefaultModel` → `models/initializeDefaultModel`** 与 **`desktopFiles/applications`**：本扩展从未调用，前者只影响官方登录后的默认模型初始化。

### 暂缓待办：DeepSeek 官网会话导入入口（P1）

`0.2.2-rc.3` 新增实验性会话导入插件，默认关闭，仅 owner 可调用 `deepseekChatImport/limits` 和上传端点 `/api/deepseek-chat-import/archive`。这是自动契约报告未覆盖的新增能力，由人工复核列为 P1。

**暂不在扩展添加导入入口，也不调用这两个端点。** 服务端导入后写入标准 DSH 会话及持久化事件，扩展沿用现有会话读取路径。若以后明确需要从扩展发起导入，再评估插件可用性与 owner 权限；本项不阻碍推进基准。

### 暂缓待办：连接层 WebSocket 载体适配（P1）

**登记日 2026-10-26；不涉及旧版分支代码，因此不进「兼容层登记」，也没有移除期限。**

- **现状（不是缺口）**：本扩展的一元 RPC 走 HTTP POST，事件与回复流走官方 `/api/remote.mux` WebSocket（`src/dsh/client.ts` 自建 `ws` 连接，按 `streamId` 多路复用；`src/dsh/scope.ts` 的 `session/follow` 就是其中一条）。官方把两条载体都写成长期口径——`packages/client/connection/README.zh.md` 记「Gateway 将该 origin 用于 WebSocket，HTTP 传输仍独立选择」——没有任何弃用 HTTP 的表述。
- **官方新增（0.2.1-rc.3 相对 alpha.2）**：`@deepseek-ai/dsh-client-connection` 新类型 `ConnectionWebSocket`、`ConnectionWebSocketEventMap`、`ConnectionWebSocketFactory`、`ConnectionAdmission`、`ConnectionInteractions`、`PeerOptions`（P1）；`HostConnectionHandle` 增加 `browserPeer` / `createPeer` / `admitConnection`，`ClientTransportHooks` 增加 `createWebSocket`，`ConnectionHandle` 增加 `interactions` / `openWebSocket`，`ConnectionFetchHandler` 与 `ConnectionInstallOptions` 相应增加 `peer` / `interactions`（P2）。它们把 peer、准入与交互作用域统一到两条载体之上，并允许非页面载体注入自己的 WebSocket 工厂。
- **为什么搁置**：这是官方浏览器壳／桌面壳的连接层实现面，本扩展的连接实现独立（`src/dsh/client.ts`）；按「有 P1、无 P0 → 可跟进，不跟进也推进基准」的判定，不跟进不会崩，当前也没有需要这些抽象才能做的界面能力。
- **重新评估的时机**：官方把一元调用或事件分发迁到这些抽象，或本扩展需要 `interactions` / `admitConnection` 语义时。届时按「判定 → 动作 → 发布去向」重新核对，结论仍以 `dsh:check` 报告与官方源码为准。

---

## 五、兼容层登记

<!-- dsh-compat:layers:start -->
| 兼容项 | 兼容的 DSH 区间 | 落点 | 起算日 | 移除期限 | 为什么留着 |
| --- | --- | --- | --- | --- | --- |
| `session/control` 的旧队列通道（`queues` / `queue` 帧） | ≤ 0.1.6-alpha.1 | `src/dsh/queueView.ts`、`src/dsh/controller.ts` 的 `onControlFrame` | 2026-09-23 | 2026-11-23 | 官方提交 `72f2e71070` 删掉旧通道改由 `inbox` 投影承载；旧帧在 0.1.6-alpha.2 被彻底删除。两条同源同值，双读是为兼容没升级的旧服务端 |
| `session/control` 的 jobs 通道（baseline 的 `jobs` / `type:'jobs'` 帧） | ≤ 0.1.6-alpha.2 | `src/dsh/controller.ts` 的 `onControlFrame` 与 `applyJobs` | 2026-09-23 | 2026-11-23 | 0.1.7-alpha.1 把任务观察搬去 `job/list` 流（`SessionJob` 类型同去）；两条通道写同一个 `jobs` 字段，双读是为兼容没升级的旧服务端 |
| 工具结果的旧信封（`message.content = [tool-result{content, isError}]`） | ≤ 0.1.6-alpha.2 | `src/dsh/adapter.ts` 的 `toolResultParts`、`src/dsh/trajectory.ts` 的 `resultText` / `resultIsError` | 2026-09-23 | 2026-11-23 | 0.1.7-alpha.1 起工具结果是一等 `role:'tool'` 消息（内容块直接挂 `message.content`、失败在 `message.isError`），旧块被删；V3→V4 迁移会抬升历史日志，所以旧信封只可能来自没升级的服务端 |
| 消息来源的旧形态（`kind:'plugin'` + `source.plugin`）与 `user-rpc` 拼写 | ≤ 0.1.6-alpha.2 | `src/dsh/adapter.ts` 的 `pushInjected`、`src/dsh/trajectory.ts` 的 `sourcePluginName`、`src/webview/components/Rows.tsx`、`src/webview/trajectoryTexts.ts` | 2026-09-23 | 2026-11-23 | 0.1.7-alpha.1 起来源是生产者自有 kind（第三方插件落成 `plugin:<包名>`），通用 `plugin` 成员被删。读取端两形态都认：旧服务端照旧显示，新服务端从 `plugin:<包名>` 里取插件名 |
| `subagents/list` 端点（目录 + `parentAvailable` + `activity`） | ≤ 0.1.6-alpha.2 | `src/dsh/controller.ts` 的 `refreshSubagentCatalog`、`src/dsh/client.ts` 的 `endpointAbsent` | 2026-09-23 | 2026-11-23 | 0.1.7-alpha.1 删掉该端点（`SubagentCatalog` / `SubagentListEntry` 同去）；新服务端的目录由 `subagentCatalog` 投影与 `subagent/catalog` 事件承载、状态由 `api-session/status` 中继补齐。端点回 404 时记住一次就不再请求 |
| `commands/execute` 第三参数改名（`images` → `submittedAttachments`） | 0.1.5 前后两代 | `src/dsh/controller.ts` 的 `runCommand`（`attachmentsParam`） | 2026-09-23 | 2026-11-23 | 网关对参数名严格校验（多一个少一个都拒），改名即整条调用失败；协议无版本协商，只能试错回退 |
| 预设 roster 的 `trust` 字段（内置预设的判据） | ≤ 0.1.6-alpha.2 | `src/dsh/projections.ts` 的 `agentPresetsFromList`、`src/webview/presetDisplay.ts` 的 `isBuiltInPresetOption` | 2026-09-23 | 2026-11-23 | 0.1.7-alpha.1 删掉了该字段，判定改用官方 `isBuiltInPreset`（不发布 `name` 的已知 id 即内置）。有 `trust` 时仍以它为准，否则用户自写的同名预设会被静默改名 |
| 预设选择的可见性判据（roster 的 `modeSelectionEnabled`） | ≤ 0.1.7-rc.1 | `src/dsh/projections.ts` 的 `agentPresetsFromList`、`src/dsh/controller.ts` 的 `loadAgentPresets` / `publishAgentPresets` / `applyDeveloperTools` | 2026-09-24 | 2026-11-24 | 0.1.7-rc.2 起服务端不再有这个策略（官方 `a44534e274` 把选择可见性并进客户端的「代码工作工具」开关，宿主持久化在 `ui-settings`）；旧服务端仍以 roster 字段为准，两代都读 |
| 审批原因的旧形态（只有 `reason`） | ≤ 0.1.7-rc.1 | `src/dsh/controller.ts` 的 `deliverEventToScope`、`src/webview/components/Rows.tsx` 的 `ApprovalCard` | 2026-09-24 | 2026-11-24 | 0.1.7-rc.2 起 asker 可附只用于展示的本地化 `displayReason`（官方界面优先用它）；没有它时仍显示审计用的 `reason` |
| `session/attachment` 的旧请求体（`{sessionId, attachmentId}`） | ≤ 0.2.1-rc.3 | `src/dsh/controller.ts` 的 `fetchAttachmentBytes`（`attachmentReferencePayload`） | 2026-10-28 | 2026-12-28 | 0.2.2-alpha.2 把请求体改成完整 `ImageAttachmentRef`：服务端按引用自带的 `mediaType/bytes/width/height` 校验存储对象，不再扫会话历史授权。旧服务端仍只认 id，且收到新字段会因缺 `attachmentId` 报 `gateway/input-invalid`；首次优先新代，后续优先成功过的格式；只在这个错误上尝试另一代并更新记忆，同一客户端重连后的升级与回滚均可重新协商 |
| 浏览器会话 cookie 的内部形状（名字前缀 `dsh-auth-`、v1 载荷、HMAC 口径、凭据记录键 `client-connection/browser-session`） | 依赖内部实现，非公开契约（0.2.1-rc.2 起，含桌面端内置宿主） | `src/dsh/browserSession.ts`、`src/dsh/desktopAttach.ts` | 2026-10-18 | 2026-12-18 | 桌面端不从命令行启动、启动令牌拿不到，扩展只能自铸等价凭据（见[桌面端接入](<design-desktop.md>)）。它是 `dsh-client-connection` 的内部实现，不在 `CONTRACT_PACKAGES` 里，所以每次推进基准要人工对拍这四个常量 |
| `dsh-desktop-host` 的入口与 spawn 形态（命令行含该签名、loopback 端口随机、无票 `GET /` 回 401） | 依赖桌面端实现，非公开契约（0.2.1-rc.2 起） | `src/dsh/desktopSession.ts`、`src/dsh/processTable.ts`、`src/dsh/desktopAttach.ts` | 2026-10-18 | 2026-12-18 | 认人只能按命令行签名匹配、认领只能按"无票 401"判断（见[桌面端接入](<design-desktop.md>)「端点发现」）。官方改了入口路径、spawn 形态或那道 401 握手时这条支路会静默失效（表现为"找不到桌面端服务"），所以每次推进基准要人工对拍 |
| 控制流投影的旧单键帧（`key` / `value`） | ≤ 0.2.2-alpha.2 | `src/dsh/projectionIngest.ts` 的 `ingestProjectionFrame` | 2026-11-05 | 2027-01-05 | 新代改为同水位 `changes` 批量；仅缺新字段时读取旧单键，防止空批被旧值覆盖 |
| 自动化任务旧目录与管理端点（`sessionId`、`schedule/update` / `schedule/delete`） | ≤ 0.2.2-alpha.2 | `src/dsh/scheduleView.ts`、`src/dsh/client.ts`、`src/dsh/controller.ts` | 2026-11-05 | 2027-01-05 | 新目录以相关会话集合过滤，使用全局 history 与带时间戳比较基准的 edit；按目录形状选择代际，不对变更请求试错 |
| 子代理续发旧请求与父地址停止端点 | ≤ 0.2.2-rc.1 | `src/dsh/client.ts` 的 `promptSubagent` / `interruptSubagent` | 2026-11-12 | 2027-01-12 | rc.2 的续发请求删除父地址与 mode，停止改为仅收目标 id 的用户端点。首次优先新代，仅执行前的 request 边界校验拒绝才切换续发载荷，仅明确缺路由才切换停止端点；成功后记住格式，同一客户端可适应升级与回滚，业务拒绝、认证与传输失败均不触发重发 |
| 模型目录端点名（`session/modelCatalog` → `models/catalog`） | ≤ 0.2.3-alpha.3 | `src/dsh/client.ts` 的 `modelCatalog` | 2026-12-07 | 2027-02-07 | 0.2.3-alpha.4 起目录与部署默认模型由设置控制器的 `models` Remote 提供（部署级、不依赖会话）；参数为空对象、回包同形，只换端点名。首次优先新名，仅 `endpointRemoved` 的肯定证据才回退，成功后记住可用侧 |
| 原生桌面打开端点名（`session/canOpenWorkspacePath` / `session/openWorkspacePath` → `desktopFiles/canOpen` / `desktopFiles/open`） | ≤ 0.2.3-alpha.3 | `src/dsh/client.ts` 的 `canOpenHostPath` / `openHostPath`（共用 `hostDesktop`） | 2026-12-07 | 2027-02-07 | 0.2.3-alpha.4 起原生文件操作归 `@deepseek-ai/dsh-api-workspace-files`，参数与结果不变。两个端点一起换代，共用一个代际记忆；回退判据同上（`endpointRemoved`） |
<!-- dsh-compat:layers:end -->

登记之外还有三条仍然有效的口径（来自核对时的取舍，不随上述条目到期）：

- **预设选择的可见性刻意 fail-open**：新旧两代判据合成在 `agentPresetsFromList` 的第二个参数上，
  但**开关值到达之前本扩展按 `true`、官方按 `false`**——否则连接初期那枚预设胶囊会闪一下。
- **权限目录的 Auto review 档刻意 fail-closed**：有没有那一档只认
  `permissionPresets/catalog` 的 `options`（`permissionCatalogHasAuto` 之外没有第二个判据）。
  那一档来自 `dsh-app-boot` 的 `OPTIONAL_BUNDLES`（随安装交付、**默认关着**，由用户在
  profile 的 `dsh.profile.bundles` 里打开），所以**同一版本不同部署的目录不一样**：实测
  开着的部署 `options` 里有 `auto`，一次性新 home 的默认 web profile 里没有（后者执行
  `/permission auto` 被服务端拒成 `unknown preset "auto"`）。老服务端没有这个端点（404）
  或插件没装时**不列那一档**——宁可少一个入口，也不列出一个点了会被拒绝的档位；连续失败
  里的「这次没拿到」（超时 / 断线 / 5xx）**不改结论**，只记日志。
- **行为面变化工具看不见**：`permission-presets` 的 `AUTO_PRESET_SPEC.approval` 由 `never` 改成
  `ask`（Auto 下评审拒绝会走用户审批）。本扩展本来就渲染 `approval/request`（拒绝那次询问照旧
  弹卡），权限目录这一侧没有要跟着改的判据。

---

## 六、工具

```
npm run dsh:watch                      # 列出基准之后尚未核对的官方版本（渠道 / 是否在 npm / 是否 latest）
npm run dsh:check -- <版本>            # 核对一个版本：抓快照 → 与基准求差 → 出发布去向 → 提示基准行怎么推进
npm run dsh:snapshot -- <版本>         # 只抓契约快照
npm run dsh:diff -- <旧版本> <新版本>   # 只求差
```

要点：

- 契约快照从官方 npm 产物离线抽取（每个 api 包都带 `lib/typert.host.js` 描述符与 `lib/**/*.d.ts`
  类型面），**不装 DSH、不起服务器、不花 token**。
- 快照落在 `docs/dsh-contract/<版本>.json`，**只留在本地**（`.gitignore` 排除了这个目录，提交
  `1ab1e29` 起不再进仓库也不进发布包）：这样核对下一个版本时不必重新下载旧版，本地也能复核
  「当时是怎么判的」。同一台机器上换会话接着核对时，先看这个目录里有没有目标版本的快照。
- 消费面从仓库已有的唯一登记点推出来（`projectionIngest` 的投影键、`protocol.ts` 的三个事件表、
  源码里的端点字面量），**不另立清单**。
- **新消费一个官方包时**：把包名补进 `scripts/dshCompat.ts` 的 `CONTRACT_PACKAGES`，**并重抓一次
  基准快照**（`ensureSnapshot` 见到同名快照就直接复用，不重抓的话新包不会进那份快照，下一次
  `dsh:check` 会报一条 `package-added`）。`0.2.1-alpha.2` 加入 `@deepseek-ai/dsh-schedule`
  （自动化任务）时就是这么做的：删掉本地那份快照再 `npm run dsh:snapshot -- 0.2.1-alpha.2`。
- 执行目录适配消费 `@deepseek-ai/dsh-working-directory`，已加入包清单；投影值为 `string | null`，缺失回退会话创建目录。工作区归属与执行目录分离的消费规则见[投影设计的执行目录](<design-projections.md#执行目录>)。
- 文件路径的目标消费规则见[文件路径](<design-paths.md>)：正文相对链接与图片用动作时的执行目录（缺失时回退创建目录），工具目标 / 终端目录用执行时记录值，改动清单用固定根；文件内容与存在性由执行世界裁决。推进基准时人工复核 `dsh-util-workspace-path` 的文件地址与媒体 URL、`dsh-client-ui-chat` 的 `sessionFilePath`、`dsh-client-ui-primitives` 的 `parseFileLink`、`dsh-client-ui-tool` 的 `recordedAbsolutePath` / `toolRowModel` / `terminalCardModel`、`dsh-client-ui-deliverables` 的 `mutationResultPath` / `producedFileMentions` / `handleChangesOpen`、`dsh-workspace-changes` 的 `durablePathOf` 与 recorder 根，以及工作区文件 API 和 `/api/file` 的执行世界读取权限。类型快照不能替代这些行为判据。
- 报告里出现 `⚠ 有 N 个包没取到` 时必须人工确认：缺证据不等于没影响。

---

## 七、已知边界

- **只覆盖契约面，不覆盖行为变化**。官方改了语义但没改形状时（例如「cancel 之后队列是否自动接续」，
  见[发送设计的停止续发边界](<design-draft.md#esc-后队列续发>)）快照是看不出来的，仍要靠获批探针实测。P0 是「要去看」的
  信号，不是结论。
- **模块增强声明的事件类型工具看不见**：契约快照只抽 `CONTRACT_PACKAGES` 的 `.d.ts`，而
  `job/registered` / `job/settled`（dsh-jobs）、`working-directory/change`、
  `image/offload` 都是别的包通过 `declare module` 增强 `SessionEventMap` 声明的，
  dsh-session 自己的类型文本里没有它们。每次对齐都要按「词汇漂移」那一节人工求一次差；
  报告里没有这些类型，不代表内核没有新增。
- **消费面的类型名不只来自源码**：也扫 `docs/dsh-server-api.md` 里点名的类型。那份文档是逐字摘抄的
  契约参考，代码里按字段内联读值、不写类型名的地方（权限投影就是）靠它才认得出。偏保守，
  宁可多报。**反向也成立**：在那份文档里顺手点名一个我们**并不消费**的类型名，等于把它登记进
  消费面——一条本来无关的 `type-removed` 会从 P2 变成 P0（记 `workspace/initializeDefault`
  的去参数化时就撞上过：写上那个被删的请求体类型名，报告立刻多一条假 P0）。写「未消费」的差异时
  用描述代替类型名。
- 类型面是**文本归一化后的差异**，不是语义差异：成员改名一定报，等价改写也会报（宁可多报）；
  只调成员顺序不报（接口的成员顺序不参与语义）。
- **注释不进类型文本**：官方顺手改 JSDoc 不会被报成形状变化。
- 抽取只覆盖 `scripts/dshCompat.ts` 里 `CONTRACT_PACKAGES` 列出的包；官方新增 api 包时要把包名补进
  那张表，否则那个包的变化不进报告。**包名会随官方重构搬家**（`dsh-agent-presets` →
  `dsh-agent-preset-registry` 就是实例）：新旧两个名字都留在清单里——旧名让旧版本的快照
  仍带着当时的端点与类型，新名让新版能被跟踪；只留新名会让旧快照凭空少一整个包，也会把
  端点漂移报成 `package-removed` 的假 P0。
- **继承来的成员看不见**（`SessionFollowRequest` 的 `maxMessages` 就是实例）：类型改成
  `extends Pick<SessionPageRequest, 'maxMessages' | 'turnWindow'>` 之后，成员不在本类型的文本里，
  工具会把它报成 `− readonly maxMessages?: number`。凡看到「接口成员消失」的 P0，先去官方源码里
  确认它是被删了、还是被搬进了 `extends` / `Pick` / 交叉类型；**误报要当场写明理由，别照着改代码**。
- **包改名会把包内的类型差异整段盖住**（`AgentPresetRow.trust` 就是漏网的那一条，后果是中文界面
  里预设名显示成英文，直到用户报现象才发现）：同一个域的两个包名一个消失、一个出现时，报告只给
  `package-removed` / `package-added` 两行，那个包**内部的逐字段差异一条都不会报**。所以看到这种
  成对的两行，必须把两边同名的类型**逐条对拍**。对拍命令：拿两个快照 JSON 的
  `packages[*].types[<类型名>]` 直接比字符串数组。
- **类型在包之间搬家会被报成消失**（`ModelSelectionProjection` 就是实例）：0.2.2-alpha.2 把
  `modelSelection` 投影的类型从 `dsh-api-session-controller` 移进 `@deepseek-ai/dsh-agent`，
  值形状一个字没变，但基准快照里没有目标包，于是报告只给一条 `type-removed`。处理办法是把
  目标包补进 `CONTRACT_PACKAGES` 并重抓基准快照，然后**在两边同名的类型上逐条对拍**确认形状
  未变；不要因为一条 `type-removed` 就删掉消费代码。
- **端点换命名空间或换包会被报成 endpoint-removed + endpoint-added**（`session/modelCatalog`
  → `models/catalog`、`session/openWorkspacePath` → `desktopFiles/open`、
  `fileReferences/list` 随包搬到 `@deepseek-ai/dsh-file-reference` 都是实例）：报告按包分栏，
  看不见「同一个端点换了主人 / 换了名字」。这类 P0 先到官方源码里确认新端点、参数与回包形状，
  再决定走双读还是直接改；不要把它当成能力消失。
- **同名类型可能来自另一个声明**：`dsh-api-session-controller` 的产物里同时有宿主侧
  `SessionSummary`（`session/list` 的行，带 `projections`）与官方客户端侧的视图类型（同一名字，
  带 `projectionValues`）；快照按类型名合并，后扫到的那份会覆盖前一份。所以报告里
  `<类型> 成员变了` 先确认**是哪个声明**——我们消费的是服务端那一边时，客户端侧的字段收窄
  属于误报。
- **不在清单里的包 = 那块契约没有证据**：`approval/request` 与 `user-questions/request` 两个
  waterfall 的载荷类型分别住在 `@deepseek-ai/dsh-user-approval` / `@deepseek-ai/dsh-user-questions`
  里，两者都不在 `CONTRACT_PACKAGES` 中，所以它们的字段增删工具**一声不响**（`displayReason` 就是
  这么过去的，靠人工读官方源码才发现）。每次核对除了看报告，还要人工过一眼这两个 seam 的
  `lib/types/*.d.ts`；要彻底解决就把包名补进清单（代价是补的那一次会给已有快照报一条
  `package-added`，得重抓一次对比基准）。
- **事件名集合只覆盖描述符里 `mode: "emit"` 的事件**：waterfall 等其它发出方式不纳入，
  它们的新增与消失都不会出现在报告里。
- **「提交区间里有」不等于「发布产物里有」**：revert 过的提交仍留在历史里，`git log <旧>..<新>`
  会把它们列出来（timed 问卷就是实例：先合入、发布前被 revert）。判据要看 **tag 上的树**与契约
  快照，不要看提交列表。
- 工具不判断「该不该跟进 P1」，也不改代码——只给证据与分级。
