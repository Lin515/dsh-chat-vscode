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
| 只有 P2 | 不为差异改代码或发版，完成到期核对与处理后推进基准 | 无 |
| 有 P1、无 P0 | 可跟进；不跟进也推进基准行（P1 是产品决策，不影响「已对齐到这一版」） | 无 |
| 有 P0，且该版本是 npm `latest` | 改代码 + `npm run typecheck` / `test` / `build` + 版本号 + CHANGELOG，**处理完才推进基准行** | **扩展商店 + GitHub Release** |
| 有 P0，且该版本不是 `latest`（alpha / rc / canary / 仅 GitHub） | 同上 | **仅 GitHub Release** |

逐版分级与处理结论写进提交说明。若发布含对齐改动的扩展版本，在该版 CHANGELOG 里写明**对齐的 DSH 版本**和用户可见的变化。

### 发布流程与扩展商店

`.github/workflows/release.yml` 按标签形态决定发布去向：

- **正式标签 `vX.Y.Z`（不含 `-`）**：创建 GitHub Release，并把同一个 VSIX 发布到 VS Code 扩展商店。版本已上架时跳过商店上传，重跑工作流不会失败。
- **预发布标签 `vX.Y.Z-…`**：只创建 GitHub Release。市场不接受带预发布段的版本号，需要按上表只发 GitHub 的发版使用这种标签。

是否发正式标签由发版人按「判定 → 动作 → 发布去向」决定，工作流不再替人判断是否应当进入商店。商店发布使用 Marketplace Trusted Publishing（GitHub OIDC，`vsce publish --oidc`），仓库不保存 PAT；`@vscode/vsce` 因此要求 4.x。发布者管理页的 Trusted Publishing 策略是仓库外的一次性配置：仓库所有者 `Lin515`、仓库 `dsh-chat-vscode`、工作流 `release.yml`、环境留空。缺少策略或 OIDC 授权时，商店发布步骤失败；GitHub Release 已创建，修复后重跑工作流即可补齐商店发布。

### 对齐流程：先列差异，再定范围

1. 先跑 `npm run dsh:watch`，按发布顺序逐版跑 `npm run dsh:check -- <版本>`。有多个待核对版本时，
   用 `npm run dsh:diff -- <上一版> <目标版>` 对比相邻快照，不为了生成报告提前推进基准。
   对照官方 tag 和 npm 产物人工复核，补上报告未覆盖的端点、可选插件、事件和行为变化，并核实疑似误报。
2. **在修改扩展代码或推进基准之前，先向用户列出逐版 P0 / P1 / P2 清单**。分开写自动计数和人工复核结论；
   没有项目的等级也写「无」。每项说明上游改了什么、扩展当前是否消费、是否需要新增消费。
   自动报告 `0 / 0 / 0` 不能代替人工结论，工具的推进基准提示也不能代替范围决定。
3. 清单列完再决定本轮范围：确认的 P0 必须处理；P1 给出接入或暂缓的建议，尚未明确取舍的先向用户确认，
   不默认接入；P2 只说明影响，不为它改代码或发版。同步按「兼容实施与退役」核对到期项，处理并验证后再推进基准。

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

## 三、兼容实施与退役

**按时间窗口支持旧版，不设统一最低版本。** 对齐基准用于比较契约，运行时按当前连接的能力判定，不比较版本号。
新增兼容执行以下规则。**存量项沿用原实现、登记和期限**，不补标识、不迁移、不重算窗口；退役时按原登记定位和清理。

### 新增：先划定可删除的范围

先问：只连接当前基准的 DSH，还需要这段逻辑吗？

- **需要 → 长期适配**。可选字段、插件未部署等仍是现行契约允许的情况，在对应主题文档说明，不设退役期限。
- **不需要 → 临时兼容**。新版走主路径，旧逻辑集中在协议读写处或独立旧分支，业务层只消费统一结果。两者并存时只登记旧版专属部分，例如停止兼容缺少全文搜索端点的旧版后，仍保留未部署索引时的标题筛选。

| 差异 | 实施模式 | 回退条件 |
|---|---|---|
| 接口改名 | 接口协商 | 明确缺少该路由；业务对象不存在不算缺路由 |
| 请求格式变化 | 参数协商 | 明确在执行前因格式不符被拒，且旧参数能完整表达原意 |
| 返回字段变化 | 数据双读 | 仅缺新字段时读旧字段；空值按新契约解释，非法值不以旧值掩盖 |
| 行为不同或旧端可能静默忽略参数 | 能力分流 | 根据可靠的只读证据选路径；未知不等于旧版，不以变更请求试探 |
| 缺少新增能力 | 功能降级 | 确认不可用才隐藏、禁用或保留基础功能；临时故障允许重试 |

接口和参数协商优先复用已有实现：首次用新版，每次最多切换一次，仅成功后在当前客户端按能力记忆，升级或回滚后可重新判定。
鉴权、网络、超时、业务拒绝均不触发切换；可能已执行的操作不得重发。相同规则复用，判据由各协议提供；例外在登记中说明。

### 登记与验收

- 每个可独立移除的分支在入口标注 `// COMPAT: <id>`（小写短横线命名），在「兼容层登记」新增一行。首列写 `COMPAT: <id>` 和名称，沿用其余列填写影响区间或能力、文件与函数、起算日和期限；末列写模式、判据、移除范围及须保留的行为。
- 日期只记在表中。起算日为加入兼容之日，期限为两个月后同日，目标月无同日则取月末。提交前双向核对新增标识与登记，确保 ID 唯一、日期有效、期限符合规则。
- 离线测试覆盖新版不触发旧路径、旧版按预期工作；按模式补测新旧字段并存、证据不足、失败不切换、成功记忆与升级回滚、有副作用的操作不重复执行。通用行为在公共实现处测，具体功能验证自己的判据。

### 到期决策

每轮对齐随逐版差异列出已到期和未来 7 天内到期的条目，即使没有新版也检查。`dsh:watch` 只报告已到期项，临近到期项按登记表人工预告。
**每个到期项须经用户确认并完成下列处理之一，才能推进基准**，即使只有 P2。不得按日期自动删除代码或让日常测试失败。

- **移除**：删除旧分支、专属测试、标识和登记；保留现行适配与回归测试，验证新版主路径。
- **延期**：保留原起算日，记录具体原因与确认的新期限，届时重新审查；不自动续期。
- **转为长期适配**：核实现行契约仍需该行为，将依据写入对应主题文档，移除临时标识和登记。

---

## 四、当前对齐基准

**这里只记一个版本，不记历史台账。** 基准行的用途与推进时机：

- `npm run dsh:watch` 只列**基准之后**的官方版本；`npm run dsh:check -- <版本>` 拿基准与目标版本求差。
- **处理完该版差异和到期项才推进基准**（有代码改动就跑过三件套）。
  没处理完就保持原样——`watch` 会一直把基准之后的版本列出来，直到有人收尾。
- 基准**单调向前**：它之前的官方版本不需要核对（从最早的 tag 补起会把二十多个历史版本变成待办）。
  要看两个历史版本之间的差异，用 `npm run dsh:diff -- <旧版本> <新版本>`。

本扩展当前对齐：DSH `0.4.1-alpha.1`（npm alpha，非 latest；2026-12-31 核对）。<!-- dsh-compat:baseline -->

DSH 控制面板、内部服务的启停与配置热更新是 VS Code 扩展特有的管理面；本基准的官方实现中没有可直接调用的对应接口，核对范围与结论见[控制面板](<design-control-panel.md>)「官方复用核对」。

登录换票返回 503 时按原目标重试，不视为令牌失效。预设是否可改由会话投影决定；已有历史但未记录预设时读活 Agent 的实际组装。子代理目录显示累计耗时，有结束时间时才显示最近一轮结束时刻，见[投影设计](<design-projections.md>)。权限问卷使用[专用授权卡](<design-messages.md#问卷作答与会话切换>)。Host 投影诊断元数据、设备管理和持久终端交接暂未接入。远端执行主机的目录不作为本地路径使用。

已选择的执行主机按[执行目录](<design-projections.md#执行目录>)隔离。停止后唤醒已有队列与失败续跑是不同操作，见[队列续发](<design-draft.md#esc-后队列续发>)。提供方响应标识与截断上限见[请求诊断](<design-trajectory.md#请求诊断>)。

`0.2.2-rc.2` 新增的失败续跑入口、工作区搜索接口及子代理名称显示仍暂缓（P1）；现有非空发送、文件访问和按会话 id 管理子代理的链路不依赖这些能力。`conversationContinuation` 与 `kind:'retry'` 的含义见[服务端契约](<dsh-server-api.md>)「后续版本的契约变更」。

### 暂缓待办：0.4.1-alpha.1 的新增能力（P1）

- 直接准入 `admitted`、`admitting` / `settled` 的过程展示与跨窗口对账。当前仍按收件箱投影和持久事件回显。
- 聊天与传统模式的设置入口、权限跳过确认偏好、自动审查结果展示和其它失败码的完整本地化。目录可见性、风险警告与认证失败脱敏不依赖这些入口。

### 暂缓待办：0.4.0-alpha.1 的新增能力（P1）

- Agent 暂停 / 恢复尚无对外事件或投影。审批与提问仍按待处理交互展示，不据此推断暂停时长，见[输入区行为约定](<design-composer.md#行为约定>)。
- 暂不提供执行主机选择或实验性的 `sidechat.fork` 入口。会话列表仍按响应的 `origin` 隐藏侧栏会话。
- 暂不接入按 Agent 获取预设标签和辅助模型设置。

### 暂缓待办：0.4.0-alpha.2 的新增能力（P1）

- 暂不提供 `Config.searchExpandedLimit` 设置。历史对话已接入 `session/searchStream`，续查窗口大小由服务端决定。
- `workspaceFiles` 的多根绑定 `WorkspaceRootBinding` 与主机目录搜索仍暂缓。文件读取已使用会话选定的执行主机，不提供主机选择或管理入口。
- `ImageAttachmentRef.coordinateSpace` 可选逻辑坐标字段；未消费。

### 暂缓待办：0.2.3 系列的新增能力（P1）

以下都是官方新增、本扩展**当前不消费**的能力；不跟进不会破坏现有链路，是否接入由产品决定。

- **`permissionPresets/set`、动作卡**（alpha.1）：本扩展仍走命令与 `permission` 设置命名空间，不提供动作卡界面。
- **`workspace/archiveAllSessions`**（alpha.4）：一次归档整个工作区的会话；本扩展现有的按会话归档不受影响。
- **`subagents/selectModelByUser`**（alpha.3）：用户在子代理面板里改子代理模型。
- **`session/initializeDefaultModel` → `models/initializeDefaultModel`** 与 **`desktopFiles/applications`**（alpha.4）：本扩展从未调用，前者只影响官方登录后的默认模型初始化。

### DeepSeek 官网会话导入：使用官方 Web 端

官方 Web 和桌面端已默认提供导入功能。扩展不添加导入入口，也不调用导入端点；如需导入，在同一 DSH 实例的 Web 端完成后，按普通历史会话打开。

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
| `session/attachment` 的旧请求体（`{sessionId, attachmentId}`） | ≤ 0.2.1-rc.3 | `src/dsh/controller.ts` 的 `fetchAttachmentBytes`（`attachmentReferencePayload`） | 2026-10-28 | 2026-12-28 | 0.2.2-alpha.2 把请求体改成完整 `ImageAttachmentRef`：服务端按引用自带的 `mediaType/bytes/width/height` 校验存储对象，不再扫会话历史授权。旧服务端仍只认 id，且收到新字段会因缺 `attachmentId` 报 `gateway/input-invalid`；首次优先新代，后续优先成功过的格式；只在这个错误上尝试另一代并更新记忆，同一客户端重连后的升级与回滚均可重新协商 |
| 浏览器会话 cookie 的内部形状（名字前缀 `dsh-auth-`、v1 载荷、HMAC 口径、凭据记录键 `client-connection/browser-session`） | 依赖内部实现，非公开契约（0.2.1-rc.2 起，含桌面端内置宿主） | `src/dsh/browserSession.ts`、`src/dsh/desktopAttach.ts` | 2026-10-18 | 2026-12-18 | 桌面私有认证没有对外接入入口，扩展仍依赖 Token 对旧版 v1 的支持。升级时人工核对旧票准入与撤销语义，见[桌面端接入](<design-desktop.md>) |
| `dsh-desktop-host` 的入口与启动形态（命令行含该签名、监听回环端口、无票 `GET /` 回 401） | 依赖桌面端实现，非公开契约（0.2.1-rc.2 起） | `src/dsh/desktopSession.ts`、`src/dsh/processTable.ts`、`src/dsh/desktopAttach.ts` | 2026-10-18 | 2026-12-18 | 扩展仍依赖入口签名与回环监听定位宿主，不依赖命令行传入端口。401 仅筛选候选，必须通过认证后的只读调用。见[桌面端接入](<design-desktop.md>)「端点发现」 |
| 控制流投影的旧单键帧（`key` / `value`） | ≤ 0.2.2-alpha.2 | `src/dsh/projectionIngest.ts` 的 `ingestProjectionFrame` | 2026-11-05 | 2027-01-05 | 新代改为同水位 `changes` 批量；仅缺新字段时读取旧单键，防止空批被旧值覆盖 |
| 自动化任务旧目录与管理端点（`sessionId`、`schedule/update` / `schedule/delete`） | ≤ 0.2.2-alpha.2 | `src/dsh/scheduleView.ts`、`src/dsh/client.ts`、`src/dsh/controller.ts` | 2026-11-05 | 2027-01-05 | 新目录以相关会话集合过滤，使用全局 history 与带时间戳比较基准的 edit；按目录形状选择代际，不对变更请求试错 |
| 子代理续发旧请求与父地址停止端点 | ≤ 0.2.2-rc.1 | `src/dsh/client.ts` 的 `promptSubagent` / `interruptSubagent` | 2026-11-12 | 2027-01-12 | rc.2 的续发请求删除父地址与 mode，停止改为仅收目标 id 的用户端点。首次优先新代，仅执行前的 request 边界校验拒绝才切换续发载荷，仅明确缺路由才切换停止端点；成功后记住格式，同一客户端可适应升级与回滚，业务拒绝、认证与传输失败均不触发重发 |
| 模型目录端点名（`session/modelCatalog` → `models/catalog`） | ≤ 0.2.3-alpha.3 | `src/dsh/client.ts` 的 `modelCatalog` | 2026-12-07 | 2027-02-07 | 0.2.3-alpha.4 起目录与部署默认模型由设置控制器的 `models` Remote 提供（部署级、不依赖会话）；参数为空对象、回包同形，只换端点名。首次优先新名，仅 `endpointRemoved` 的肯定证据才回退，成功后记住可用侧 |
| 原生桌面打开端点名（`session/canOpenWorkspacePath` / `session/openWorkspacePath` → `desktopFiles/canOpen` / `desktopFiles/open`） | ≤ 0.2.3-alpha.3 | `src/dsh/client.ts` 的 `canOpenHostPath` / `openHostPath`（共用 `hostDesktop`） | 2026-12-07 | 2027-02-07 | 0.2.3-alpha.4 起原生文件操作归 `@deepseek-ai/dsh-api-workspace-files`，参数与结果不变。两个端点一起换代，共用一个代际记忆；回退判据同上（`endpointRemoved`） |
| 改动摘要缺少轮次 `cwd` | ≤ 0.2.2-rc.5 | `src/dsh/changes.ts`、`src/shared/changesSummary.ts` | 2026-12-10 | 2027-02-10 | 0.2.3-alpha.1 开始提供轮次根；只有缺字段的旧摘要才回退到创建目录，不用当前执行目录。 |
| 旧版缺少会话预设可选投影 | ≤ 0.2.3-alpha.4 | `src/dsh/controller.ts` 的 `applyAgentPresetProjection` / `selectAgentPreset` | 2026-12-14 | 2027-02-14 | 缺少 `agentPresetSelectable` 时仅空白会话可切换，不查 `agentPresets/composed`；显式 false 或异常值不允许切换 |
| 权限问卷旧 `always` 标签 | ≤ 0.2.3-alpha.4 | `src/shared/questionIntent.ts`、`src/webview/approvalQuestion.ts` | 2026-12-14 | 2027-02-14 | 新 `remember` 成对指定持久允许和拒绝，只有缺失时才读旧 `always`；旧标签只用于持久允许，拒绝仍回普通 `reject` |
| 历史分页旧端点名（`session/page` → `session/events`） | ≤ 0.3.0-rc.5 | `src/dsh/client.ts` 的 `page`（与模型目录 / 桌面打开共用 `requestRenamed`） | 2026-12-21 | 2027-02-21 | 0.4.0-alpha.1 移除 `session/page`，同一请求改发 `session/events`，回包多一个不消费的 `cursor`。首次优先新名，仅明确缺路由（HTTP 404/405 或网关不可用类错误码）才回退旧名并记住成功侧，升级与回滚均可重新协商 |
| 自动化任务按目录关联工作区 | ≤ 0.3.0-rc.5 | `src/dsh/controller.ts`、`src/dsh/scheduleView.ts`、`src/shared/scheduleProjects.ts`、`src/shared/schedule.ts` | 2026-12-26 | 2027-02-26 | 旧版仅按 `cwd` 关联工作区且静默忽略 `workspaceId`；0.4.0-alpha.1 起工作区必须用 ID，`cwd` 仅表示未分组目录。按当前连接的 `workspace/follow` 判定，不以变更请求试错。停止支持旧版后可移除目录选项回退，仍须保留未分组目录 |
| 单目录工作区与空壳复用 | ≤ 0.3.0-rc.5 | `src/dsh/controller.ts`、`src/dsh/workspaceManager.ts` | 2026-12-26 | 2027-02-26 | 仅当前工作区流提供完整环境基线才展示管理入口。旧版保留根选择、按目录复用及注册回退；新版区分同路径不同 ID，已指定工作区时不可静默改为未分组。见[多根与 DSH 工作区管理](<design-sessions.md#多根与-dsh-工作区管理>) |
| 停止后按原序重投待发消息 | ≤ 0.3.0-rc.5 | `src/dsh/controller.ts` 的 `stopLegacy` | 2026-12-26 | 2027-02-26 | 旧端缺 `session/resumeQueue`，仅完整旧代工作区基线启用重投。新版及未知代际保留原队列，等服务端确认空闲再唤醒；失败不切换重投，见[队列续发](<design-draft.md#esc-后队列续发>) |
| `workspaceFiles/*` 的旧参数形状（平铺 `path`） | ≤ 0.4.0-alpha.1 | `src/dsh/remoteFiles.ts` 的 `HostFileAccess`（`requestWorkspaceFile` / `watch`） | 2026-12-27 | 2027-02-27 | 本机执行的请求与 `changes` 流优先 `location`，仅 `gateway/arguments-invalid` 可切换形状并记住成功侧，流仅在首帧前协商。显式远端执行主机只发 `location`，不去掉 `hostId` 重试。见[文件路径](<design-paths.md>) |
| 会话全文搜索缺少流端点时保留标题筛选 | ≤ 0.4.0-alpha.1 | `src/dsh/historySearch.ts`、`src/webview/components/History.tsx` | 2026-12-27 | 2027-02-27 | 旧端没有 `session/searchStream`，不回退已移除的一元搜索。停止支持旧版后仍需处理新版未部署全文索引的情况，见[会话列表](<design-sessions.md>) |
| 旧 Host 的 `workspaceFiles/stat` 非普通文件详情缺少 `details.kind` | 缺 `workspace-file/not-regular-file` 的 `details.kind` 的旧 Host（版本未核实，按能力判定） | `src/dsh/controller.ts` 的 `directoryTargetOf`（悬停 `resolveFileLinks`、`openFile` 与 `revealPath` 共用） | 2026-12-27 | 2027-02-27 | 新 Host 直接以 `kind: "directory"` 证明目录；只有缺详情时在确认的本机连接上用宿主目录检查补判，非回环外部连接只凭 Host 目录证据交 Host，不探测本机同名路径。详情为 `symlink` 时在本机执行世界解析到目录是现行有意行为，不属于这条旧版兼容，到期不应删除 |
| 旧版模式目录、可见性与内置文案 | ≤ 0.4.0-rc.2 | `src/dsh/projections.ts` 的 `agentPresetsFromList`、`src/dsh/controller.ts` 的 `applyChatPreference`、`src/webview/presetDisplay.ts` | 2026-12-30 | 2027-02-28 | 旧版缺少传统模式目录字段和 `ui-agent-preset` 设置，仍按 `ui-settings.enabled` 控制选择；保留旧版内置 `cordis` 及改名前文案。新版以 Host 提供的可选项与历史元数据为准 |
| 旧会话模式配置名 | ≤ 0.4.0-rc.2 保存的配置 | `src/webview/presetDisplay.ts` 的 `presetMatchCandidates`、`src/dsh/controller.ts` 的 `configuredAgentPreset` | 2026-12-30 | 2027-02-28 | 新旧中英显示名均可匹配，避免升级后把旧显示名误作 ID。移除前须确认用户配置迁移；历史 `cordis` 的实际声明和自定义同名优先级仍由 Host 解析 |
<!-- dsh-compat:layers:end -->

登记之外还有几条仍然有效的口径（来自核对时的取舍，不随上述条目到期）：

- **新建与新增工作区目录都不预授权**：首次请求不传 `acceptInstallationDirectory`，仅明确拒绝、路径核对且用户同意后重试一次。旧版无此拒绝；停止支持旧版后仍须保留确认。
- **审批原因 `displayReason` 缺席时退回 `reason`**：这不是版本兼容——`displayReason` 在当前
  契约里仍是**可选**字段（asker 可以只给审计用的英文 `reason`），所以读取端永远按「有就用、
  没有退回」处理，与官方 `ApprovalPanel` 同口径。它没有移除期限。
- **自动权限以目录为准**：`permissionPresets/catalog.options` 明确含 `auto` 才提供该选项；当前会话已选用时仍显示。临时请求失败不改变已知结论。`defaultOptions` 不是当前会话的能力判据。
- **审查拒绝与审查失败不同**：新版按回复审查，明确拒绝会阻止整批调用；审查失败时才可能按策略请求用户审批。确认前须说明无沙箱、自动放行和漏判风险。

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
- **新消费一个官方包时**：把包名补进 `scripts/dshCompat.ts` 的 `CONTRACT_PACKAGES`，并用
  `npm run dsh:snapshot -- <基准版本>` 刷新。旧快照未采集新增的包时会自动重抓，不必手工删除；
  已采集但该版未发布的包仍记录为 `missing`。可选媒体的兼容检查覆盖 `readAloud/*`、`speech/*` 与 `cotTranslation/*`。
- 执行目录适配消费 `@deepseek-ai/dsh-working-directory`，已加入包清单；投影值为 `string | null`，缺失回退会话创建目录。工作区归属与执行目录分离的消费规则见[投影设计的执行目录](<design-projections.md#执行目录>)。
- 文件路径的目标消费规则见[文件路径](<design-paths.md>)：正文相对链接与图片用动作时的执行目录（缺失时回退创建目录），工具目标 / 终端目录用执行时记录值，改动清单用固定根；文件内容与存在性由执行世界裁决。推进基准时人工复核 `dsh-util-workspace-path` 的文件地址与媒体 URL、`dsh-client-ui-chat` 的 `sessionFilePath`、`dsh-client-ui-primitives` 的 `parseFileLink`、`dsh-client-ui-tool` 的 `recordedAbsolutePath` / `toolRowModel` / `terminalCardModel`、`dsh-client-ui-deliverables` 的 `mutationResultPath` / `producedFileMentions` / `handleChangesOpen`、`dsh-workspace-changes` 的 `durablePathOf` 与 recorder 根，以及工作区文件 API 和 `/api/file` 的执行世界读取权限。类型快照不能替代这些行为判据。
- 报告里出现 `⚠ 有 N 个包没取到` 时必须人工确认：缺证据不等于没影响。

---

## 七、已知边界

- **只覆盖契约面，不覆盖行为变化**。官方改了语义但没改形状时（例如「cancel 之后队列是否自动接续」，
  见[发送设计的停止续发边界](<design-draft.md#esc-后队列续发>)）快照是看不出来的，仍要靠获批探针实测。P0 是「要去看」的
  信号，不是结论。
- **描述符不覆盖所有消费通道**。人工核对 `toolResults/watch`、`sessionReferenceResolver/candidates` 与原生路由
  `/api/changes.summary`、`/api/changes.diff`、`/api/file`、`/api/session/uploadFileBinary` 的请求和返回值。
  控制器描述符可能仅引用其他包定义的类型；任务名册、附件引用、审批与提问、压缩事件还须核对类型定义所在包，不能只看端点是否改名。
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
