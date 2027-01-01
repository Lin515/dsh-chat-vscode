# DSH 控制面板：服务、配置与诊断

控制面板把内部 DSH、外部 DSH 与 DSH 桌面端的**实际连接**、**原生配置**和**本窗口控制权限**集中在一处，并提供诊断、日志与共享设置编辑。它不另起服务管理通道：启停、切换、确认与归属复核仍由[后台与连接](<design-supervisor.md>)的控制器执行，面板只显示快照并发送请求。

## 入口与宿主

- 聊天页顶栏「更多操作」移除原先独立的「查看日志」「诊断信息」两项；最后组顺序为「在编辑器中打开」→「DSH 控制面板 / DSH Control Panel」→「在浏览器中打开 DSH Web / 打开 DSH 桌面端」，控制面板紧挨浏览器 / 桌面端入口上方。编辑区标签页不显示「在编辑器中打开」，由控制面板直接接在浏览器 / 桌面端入口上方。原有两个命令 `dshChat.showLogs` 与 `dshChat.showDiagnostics` 保留：前者仍打开日志，后者打开控制面板并把焦点移到诊断区（宿主→面板的 `focus` 帧，`section` 为 `diagnostics`）。
- 命令面板新增 `dshChat.showControlPanel`，命令标题为「DSH: 控制面板 / DSH: Control Panel」；菜单与命令共用同一宿主入口。聊天连接条的快捷动作和全部既有命令不变。
- 面板是每个 VS Code 窗口唯一的独立编辑器标签页，viewType 为 `CONTROL_PANEL_VIEW_TYPE`（`dshChat.controlPanel`，定义在 `src/shared/controlPanel.ts`）。再次打开只聚焦已有标签；切换到聊天、其他编辑器或关闭聊天视图不关闭面板，面板保持打开直到用户关闭或窗口关闭。
- 面板页面是独立浏览器 bundle（`dist/controlPanel.js` 与 `dist/controlPanel.css`），与聊天 webview 不共享页面实例。宿主通过 `src/controlPanel/` 创建标签、加载本地资源并设置 CSP：`default-src 'none'`，`script-src` 只允许带 nonce 的脚本（页面只加载带该 nonce 的本地 `dist/controlPanel.js`），`style-src` 允许本地资源与内联，`font-src` 只允许 `webview.cspSource`，`img-src` 另允许 `data:` 与 `https:`；页面自身不发起网络请求，脚本与样式只来自本地 bundle。标签开启 `retainContextWhenHidden`，激活事件与 serializer 保证切换视图和窗口恢复后仍保持打开。共享契约 `src/shared/controlPanel.ts` 不依赖 vscode、DOM 或 React。
- 宿主与面板只交换整份状态与明确请求：面板→宿主为 `ready`、`refresh`、`setSetting`、`action`、`copyDiagnostics`、`openNativeSettings`；宿主→面板为 `state`、`focus`、`settingsResult`、`copyResult`。`refresh` / `action` 各带页面内唯一的 `requestId`，结算后宿主必回一帧带原标识的 `state`（即使内容未变）。普通快照、复核开始帧和无关请求的结果只更新状态，不能提前结束等待；重开页面使用新的请求标识。`setSetting` 与复制各回对应结果，面板据此结束等待态；面板不本地推断控制权限或实际连接。
- 宿主只在面板可见时按短定时读取便宜的管理器/控制器快照，变化才推送；打开已有面板并将其带到前台、页面 `ready` 与用户点「刷新」才调用 `ChatController.refreshControlPanel()` 做只读强制复核，动作结算只推整份状态。打开面板、页面重载、定时快照与心跳都不启动、切换或接管服务。

## 状态模型：连接、配置、控制权

控制器的 `controlPanelState` 原样进入面板的 `live`；它和 `settings`、`capabilities`、`pending`、`diagnostics` 是不同轴，不能互相冒充：

| 轴 | 来源 | 含义 |
|---|---|---|
| 实际连接 `live` | `ChatController.controlPanelState` | `connection`（connected / connecting / stopped / error）、实际 `target`、实际 `baseUrl`、`detail`；`internalRunning`（守护进程存活）、`desktopRunning`（认出桌面端宿主）、`externalIsInternal`（当前外部地址由内部 DSH 占用）、`externalReachable`、`needsToken`、`unresponsive`、`busy`（控制器正在执行一次用户动作） |
| 原生配置 `settings` | 宿主读同一份 `dshChat.*` 设置 | 八项设置的当前值；下发给面板的文本先经脱敏，疑似令牌 / 凭据片段显示为隐去标记，真实值只在宿主侧用于校验与写回 |
| 控制结论 `capabilities` | 宿主按连接与权限派生 | 三轴是否配置、`internalControlled`（本窗口持有活的内部控制连接）、`hasControlForRestart`、`externalState`、能否打开浏览器 / 桌面端、当前是否桌面端、是否 Remote 窗口 |
| 待生效 `pending` | 管理器的 `pendingSettings` 映射 | `command` / `url` / `desktopExecutable` / `internalCaFile` / `externalCaFile` / `trustSystemCertificates`；`autoConnect` 与 `supervisorIdleSec` 立即生效，不进此表 |
| 诊断 `diagnostics` | 管理器快照与日志 | 脱敏后的服务状态、归属、共享窗口数、进程、会合目录、日志路径与尾部；`detail` 与 `logTail` 原样显示不翻译 |

- **实际地址不拿配置冒充**：未连接时 `baseUrl` 缺省，面板的地址只在 `settings.url` 中展示；连接中显示实际端点。`connection` / `target` 只来自当前连接与控制器账本。
- **配置不授予控制权**：`internalConfigured` 只决定内部卡片是否可用（卡片始终显示）；`internalControlled` 仅在目标确为内部且持有指向当前守护进程的活控制连接时为真。未持有控制连接时，停止 / 重启按钮禁用并说明原因，也不能临时接入后执行；`hasControlForRestart` 只看控制器的就绪与权限，不仅看 `internalRunning`。
- **外部展示态**由宿主按上述事实派生：`unconfigured`（未配置地址）、`checking`（正在检测）、`occupied`（地址被内部 DSH 占用，绝不按外部连接）、`unreachable`（不可达但可重试）、`available`（可达未连接）、`needsAuth`（需要访问令牌）、`connected`（当前连接就是该外部服务）。未配置时显示 `unconfigured`。只读复核时，同址已连接仍显示 `connected`，其余已配置的地址显示 `checking`；复核结束后依次判断内部占用、需要认证、同址已连接、正在连接和可达性。总览按实际连接提供断开操作，外部卡片按配置地址展示；实际连 A、配置改为 B 时，不能把 A 的状态套给 B，也不依赖待生效徽标推断是否同址。可达或 401 / 403 都不等于认证成功。
- 宿主从控制器的内部动作判据派生 `internalControlled`（`internalAction === "stop"` 且已配置命令）与 `hasControlForRestart`；`canOpenBrowser` 要求实际已连接、目标不是桌面端且有实际 `baseUrl`；`canOpenDesktop` 只要求配置了 `desktopExecutable`（打开不改连接）。控制权限位与外部展示态由宿主派生，面板只据此渲染；卡片展示态（已连接 / 运行中 / 未运行 / 未配置）不反过来当权限。三张服务卡片始终渲染，未配置、未运行或不可用时仍显示卡片，只禁用或省略对应动作并说明原因。

## 服务卡片与操作

### 内部 DSH

卡片按配置、守护进程存活、实际连接与本窗口控制权分别显示，不把「配置了命令」显示成运行或已连接。

| 事实 | 面板动作 |
|---|---|
| 未配置 `command` | 卡片仍显示为未配置，不提供内部启动 / 连接 / 停止 / 重启 |
| 守护进程未运行，或本窗口未连接 | 「启动并连接」（未运行）/「连接内部 DSH」（已运行且本窗口未连内部）/「切换至此服务」（已运行且当前连着其他目标）走同一逻辑：有则连接、无则启动，显式动作 `start: true` |
| 本窗口持有指向当前守护进程的活控制连接 | 可停止、可重启；「停止内部 DSH」经该连接请求整套退场并释放本窗口占用，「重启内部 DSH」保留 supervisor、只重启当前组；停止请求发出后关闭本窗口连接，重启后等待新地址 / 令牌并允许 `start: true` 恢复 |

停止与重启**始终先模态确认**，确认文案须说明共享影响：停止会让共用该后台的其他窗口一起断开，重启会中断当前任务并让其他窗口短暂断连后跟随新端点；内部控制连接只属于本窗口，探测到守护进程存活但未持有连接不构成执行许可。面板「当前连接」区的「断开此窗口」（连接中为停止连接）对应 `ChatController.stopReconnect()`，只断当前窗口、设置 `detachedByUser` 阻止心跳自动接回，不请求后台停止，与停止内部 DSH 是不同动作。 打开、再次唤起、页面就绪与手动刷新期间仍可断开或停止连接；已停止时不显示该操作。

### 外部 DSH

- 地址留空即未配置；配置后按 `externalState` 显示检测中、内部占用、不可达可重试、可用、需要认证或已连接。内部曾占用该地址时（`externalIsInternal`）显示内部占用，不把它当外部服务加入连接。未连接且可达或不可达时主按钮为「连接外部 DSH」（当前连着其他目标时为「切换至此服务」）；本窗口已连接该外部服务时主按钮为「断开此窗口」，卡片上没有直接重连按钮，按新配置重建由待生效设置的快捷操作（如「重新连接外部 DSH」）发起。
- 「连接外部 DSH」/「重新连接外部 DSH」/「切换至此服务」是显式动作 `connect: start: false`，只连接、永不启动进程；不可达时仍可重试，不按可达自动连接。「设置令牌」在可用、需要认证和已连接时都可操作（需要认证时为主按钮，其余为次按钮；内部占用、只读复核中、检测中、未配置时不提供）；输入令牌沿用独立的明文风险确认（配置了额外 CA 且实际为 HTTP 时），成功后按「归属复核与 F1」的规则应用。
- 客户端重连仍只重连原外部端点，不切换内部或桌面端；配置地址修改只在下一次连接生效。

### DSH 桌面端

- 未配置 `desktopExecutable` 时卡片仍显示为未配置，动作禁用；配置后按是否认出桌面端宿主显示「启动并连接」（未运行）、「连接桌面端」（已运行且本窗口未连桌面端）或「切换至此服务」（已运行且当前连着其他目标），都是显式动作：未运行时允许 `start: true` 拉起，已运行时只接入。本窗口已连接桌面端时主按钮为「断开此窗口」（桌面端继续运行），卡片同时保留「打开桌面端」；「打开桌面端」只启动或聚焦应用，不改变连接，也不把当前目标切到桌面端。
- 扩展不管理桌面端进程的退出、停止或重启；桌面端内置服务的发现、签票与失败回落见[桌面端接入](<design-desktop.md>)。桌面端连接失败不提供输入令牌。断开只释放当前窗口的连接，桌面端继续运行并按原目标重连意图处理。桌面端内置服务走自己的本地凭据通道，不读取两个 CA 文件设置，也不受「信任系统证书库」改动影响。

### 切换、断开与确认

- 切换目标只由用户的显式动作触发（连接条、命令、面板卡片）。切换前尽可能预检目标；当前窗口仍有进行中的任务时先确认；预检失败或取消时保留原连接与原目标。成功切换后才交还内部连接与内部状态记忆；完成切换后新连接自身失败按该目标的普通连接失败处理，不承诺无缝回滚。
- 正常打开面板、刷新、快照推送与普通读取不打断当前任务，也不弹确认。停止 / 重启内部 DSH 始终确认并说明共享影响；断开当前窗口不弹共享影响确认，也不碰后台。
- 内部启动 / 停止 / 重启换代、地址或目标更改、取消动作都会使先前的异步探测与动作轮次失效；迟到结果不能启动应用、写入状态、发布就绪或覆盖新连接（见[后台与连接](<design-supervisor.md>)）。

### 归属复核与 F1

内部 DSH 曾占用外部 `dshChat.url` 时，该地址按内部处理；切到桌面端后内部退出、另一套外部服务接管同一地址。若沿用旧缓存，会把外部服务误判为内部并拒连。因此配置与归属分离，归属绑定当前内部世代（supervisor PID 与启动时刻）：

- 打开或刷新控制面板、`dshChat.url` 地址更改后、内部启动 / 停止 / 重启换代后、显式连接外部或提交外部令牌前，`ChatController.refreshControlPanel()` / 相应动作先强制复核内部、外部、桌面三轴与地址归属；复核只读，不启动、切换或接管。
- 普通心跳只读便宜快照与既有探测结论，不每拍查询进程树或监听端口；进程与端口事实按 TTL 缓存，失效、目标或世代变化时才重查。
- 取消、地址或目标更改、内部换代后，迟到的复核 / 探测 / 令牌验证结果按轮次或世代丢弃，不写入当前状态。
- 外部令牌验证成功只续连两种情形：本窗口当前实际连着同一外部地址（替换其会话），或连接仍停在该地址的待认证错误态、本次就是来补令牌。地址或目标已变、当前连着其他目标、或用户已断开本窗口（`stopped` 后的残留目标不算待认证）时，只保存凭据并提示当前连接未变，不建立 / 切换连接、不打断现有连接。

## 共享设置与待生效

面板编辑的八项设置就是 VS Code 原生设置（`CONTROL_PANEL_SETTING_KEYS`），不另存偏好、不维护第二份值；扩展设置命令与正常设置页仍是同一来源。宿主按每项原生作用域写回：

- `autoConnect` 是 `window` 作用域：工作区已有显式值就写回工作区，否则写用户级（`window` 设置只有工作区与用户两层）；不新增、抹平或挪走已有覆盖。
- 其余七项是 `machine` 作用域，一律写用户级（Global），不接受工作区覆盖；Remote 窗口中写入并作用于远端主机，`command` 在远端执行、`url` 从远端访问、可执行文件与两个 CA 路径按远端扩展宿主解释，系统证书库取远端。`autoConnect` 仍是本窗口设置。

面板每次只提交一项设置，宿主逐字段验形后才写回：布尔值类型；`supervisorIdleSec` 为 5–600 的整数；`url` 只接受 HTTP(S) 根地址，拒绝 userinfo、查询串与片段，接受空值；CA 文件只接受绝对路径，接受空值；文本有长度上限，去首尾空白。地址与路径拒绝控制字符，面板命令只接受单行，拒绝 CR、LF 和 NUL。单行框拦截多行粘贴；原生命令含换行时宿主只下发 `commandMultiline` 标记、隐藏命令，面板禁用该字段并提示改用原生设置。保存其他字段不提交命令草稿，宿主写回命令前再次检查原文，避免旧草稿覆盖多行命令。写回失败通过 `settingsResult` 返回稳定分类（invalid / unavailable / failed），面板按语言显示提示；不把浏览器提交的值直接当配置写盘。下发给面板的设置文本先经 `redactPanelText`（在 `redactSecrets` 基础上补充 Authorization / Cookie 请求头、URL userinfo、凭据查询参数、命令行凭据参数与环境变量赋值的隐去），面板看到的是只读预览而非可信原文；含隐去标记的值若被整段写回，宿主以 `invalid` 拒绝，需重新输入完整值；宿主日志同样先脱敏。

**修改语义**：面板或原生设置页两边的修改走同一配置事件；宿主先调用 `SupervisorManager.updateServiceSettings(settings: ServiceSettings)`，再调用 `ChatController.serviceSettingsChanged()`。修改不提示重载窗口、不打断已有连接、不自动启动、停止或切换目标，只更新待生效状态。

**待生效**表示本次扩展宿主激活后已修改、对应目标尚未使用的值。初始配置为基线；各项按最近一次实际采用的值分别比较，改回基线即撤销。即使未连接或连接其他目标也显示；只读探测、验证令牌、取消、连接失败和断开不代表新连接已采用配置。内部命令按实际启动或接入的组判断；地址、桌面端路径和安全参数按有效客户端建立时使用的快照判断，不用完成时重新读取的值。系统信任由下一次内部或外部连接采用，桌面端不消除此标记。标记不跨扩展宿主持久化。

| 设置 | 生效时机 | 面板待生效 / 快捷操作 |
|---|---|---|
| `dshChat.autoConnect` | 只更新自动路径许可，下一次扩展宿主激活的自动连接使用 | 不显示待生效；不触发连接 |
| `dshChat.supervisorIdleSec` | 热读；下一次空闲判断生效 | 不显示待生效；经管理器的 idle 旁路文件让运行中的守护进程下个检查周期即采用新值，不重启 supervisor |
| `dshChat.command` | 下一次真正启动内部 DSH（旧组退出之后） | 显示待生效并说明新命令在下次启动时生效；修改不会停止、替换或重启当前组，重启内部 DSH 仍沿用当前组的原命令。仅当本窗口当前连着内部 DSH 时给「断开此窗口」；断开后需等旧组停止或空闲退出，再显式启动 / 连接内部 DSH 才按新命令拉起新组。其他情况不给快捷操作，也不提供「重启内部 DSH」或「停止内部 DSH」来冒充应用新命令 |
| `dshChat.url` | 下一次外部连接 | 显示待生效；按外部展示态给「连接外部 DSH」/「重新连接外部 DSH」（需要认证时给「设置令牌」；地址被内部占用、检测中或未配置时不给）；新地址留空且当前连的是外部时给「断开此窗口」 |
| `dshChat.desktopExecutable` | 下一次桌面端启动或连接 | 显示待生效；桌面端未运行给「启动并连接」，已运行给「重新连接桌面端」；新值留空且当前连的是桌面端时给「断开此窗口」 |
| `dshChat.internalCaFile` | 下一次内部连接 | 显示待生效；已配置内部命令时给「重新连接内部 DSH」（走显式连接内部 DSH 动作） |
| `dshChat.externalCaFile` | 下一次外部连接 | 显示待生效；按外部展示态给「连接外部 DSH」/「重新连接外部 DSH」、设置令牌或断开此窗口 |
| `dshChat.trustSystemCertificates` | 下一次连接内部或外部目标 | 显示待生效；当前连内部给「重新连接内部 DSH」，当前连外部按外部快捷操作（连接 / 重连外部、设置令牌或断开）；当前连桌面端、未连接或未配置时不给。桌面端内置服务不受该设置影响 |

快捷操作只是复用现成动作 id（`connectInternal`、`connectExternal`、`startDesktop`、`connectDesktop`、`setToken`、`stopReconnect` 等），本身仍是显式动作，须经过该动作的预检、确认与归属复核，不能把待生效值直接当成新连接；没有安全动作时（例如新地址正被内部占用、旧组仍在运行却改了启动命令、停止后的桌面端或系统证书改动）不给按钮。未生效配置不会显示为已连接，也不能据此停止或重启内部 DSH。面板在 `live.busy` 或本次动作等待回帧期间禁用会冲突的操作，避免重复提交。「断开此窗口」与「停止连接」可覆盖仍在等待的其他动作；等待断开回帧时所有断开入口都禁用，旧动作的回帧与超时不能解除此限制。

## 诊断、日志与复制

- 诊断区提供复制诊断（`copyDiagnostics`）入口并展示已脱敏的日志尾部，只呈现宿主整理的结构化事实：`serverState`、实际 `target` 与 `baseUrl`、归属（self / peer / external / desktop）、共享窗口数、`processes` 中的 supervisor / server PID、会合目录、守护进程日志路径、扩展日志通道、`detail` 与脱敏 `logTail`。不展示访问令牌或启动命令原文；文本经 `redactPanelText` 脱敏，显示时原样呈现、不翻译（服务端与传输层原始文本不翻译）。日志尾部是守护进程日志的最近片段，仅在当前目标为内部或尚未选路时附带（连接外部或桌面端时不带），由宿主在打开、刷新、写设置、动作结算与复制时读取。刷新与查看日志按钮位于页首，打开原生设置（`openNativeSettings`）按钮位于共享设置区。
- 「复制诊断」由宿主持有最新脱敏文本（包含结构化诊断与已脱敏的日志尾部）并写入剪贴板，面板不回传可被改写的文本，避免复制内容被页面污染或包含额外凭据；结果回 `copyResult`，复制失败有提示。
- 页首的「查看日志」按钮发 `showLogs` 动作，由宿主执行既有 `dshChat.showLogs` 命令；诊断区不提供查看日志按钮，只展示已脱敏的日志尾部（`logTail`），面板不维护第二份日志缓冲。诊断区不因打开或刷新而改变任何服务状态。旧诊断命令触发的聚焦会让诊断区滚动到可见并短暂高亮。
- 「刷新」调用 `ChatController.refreshControlPanel()` 做只读强制复核；`busy` 期间相关动作避免重复提交，完成后仍由宿主推送整份状态。

## 界面、文案与响应式

- 面板语言由宿主按 `dshChat.language` 计算（`auto` 跟随 VS Code 显示语言），一次整份推送 `language`；页面内文案由面板自己的双语词典提供，宿主原生通知与确认框仍走 `vscode.l10n` 与 `l10n` bundle，新增标记由宿主登记并由 i18n 回归核对。
- 页面上方为当前连接摘要，其下为内部 / 外部 / 桌面三张服务卡片，再下是共享设置、诊断与日志；三张卡片随面板容器可用宽度切换列数：宽三列、中等两列、窄单列（CSS 容器查询，不以中文长度或固定窗口宽度写死）。面板配色使用 VS Code 主题变量与 `color-mix`（无独立暗色开关），随编辑器浅色 / 深色 / 高对比度主题变化；离线预览在缺少 VS Code 变量时使用深色回退。面板文案登记在 `src/webview/messages.ts` 的 `controlPanel*` 条目。按钮、状态胶囊与标签使用单行省略和可换行的网格 / flex，英文不溢出、不挤压操作。
- 表单保留未提交的本地编辑：宿主推送整份状态时不覆盖正在输入但未保存的字段；写回后以外来 `settings` 为准刷新。面板有独立的离线预览页：`npm run build` 后执行 `npm run preview`，打开 `http://127.0.0.1:8777/test/controlPanel.html`，用 `scenario`、`locale=en`、`width` 参数切换场景、语言与宽度；夹具 `test/preview/control-panel-frames.json` 由真实宿主 `buildControlPanelViewState` 生成且只含占位数据。

## 官方复用核对

核对目标为官方 `dsh-v0.4.1-alpha.1` 标签（提交 `c66d095128`）。结论：没有可直接调用或可独立复制的官方控制面板 / 服务管理接口，本功能属于扩展特有的管理接缝，没有新增官方协议或 vendor 代码。

| 查过的官方实现 | 结论 |
|---|---|
| `apps/cli` 的参数解析（`parseDshArgs` 等）：`dsh web` 在前台启动 profile，只有 profile 启动、配置转储与插件管理，没有 status / stop / restart 或守护进程控制命令 | 内部服务启停仍由扩展自己的 supervisor 与活控制连接承担（`src/supervisor/`、`src/dsh/supervisorManager.ts`）；不能借官方 CLI 实现内部停止或重启 |
| `apps/desktop/src/backend-controller.ts` 与 `main.ts` 的 `reconcileBackend`：只管理 Electron 应用自己的 DSH 子进程，属于桌面应用内部类，未作为可供扩展调用的包导出 | 桌面端的启动 / 连接 / 打开继续用扩展已有的发现、签票与 `openDesktopApp`；扩展不接管桌面端进程退出，也不复制其控制器状态机 |
| `packages/client/connection`：鉴权 RPC 载体、PeerScope 与 generation 生命周期，不含服务归属或配置生效语义 | 扩展仍然自建 `src/dsh/client.ts` 传输与控制器轮次；面板只消费现有快照 |
| `packages/api/settings-controller`：服务端 `settings` / `credentials` / `models` Remote，管理 DSH 部署内设置与凭据 | 面板编辑的是 VS Code 原生连接设置（命令、地址、可执行文件、CA、空闲时间），不适用官方设置 RPC；服务端设置仍经官方 Web / 桌面端或既有 RPC，面板不重复实现 |
| `packages/client/ui-primitives`、`ui-responsive` 等官方 Web 客户端 UI 包：依赖 Cordis 客户端注入、官方主题与渲染运行时 | 不能作为独立浏览器页面直接挂进面板 bundle；面板使用自己的小型页面与样式，不引入官方客户端运行时 |

复用的是既有扩展能力而非新的官方接口：`SupervisorManager.snapshot()` 与三轴探测、`ChatController.controlPanelState`、桌面端发现与签票、`redactSecrets`、以及原生 `workspace.getConfiguration`。官方以后若提供服务生命周期或控制面板 API，再按[版本兼容](<dsh-compat.md>)重新核对。

## 验证与未覆盖边界

- 服务与连接：`scripts/autoConnectOnce.test.ts` 覆盖 F1 地址归属 / 配置分离、刷新与打开只读、断开当前窗口、激活期并发只读刷新不取消选路、外部同目标换地址时预检失败保留原连接、被动重连只连原端点、CA / 桌面端可执行文件待生效时心跳只读不切端点；`scripts/connectionAttempts.test.ts` 覆盖停止 / 重启确认期间世代变化或用户停止不执行；`scripts/connectionStop.test.ts` 固定活内部控制连接门禁；`scripts/tlsConsent.test.ts` 覆盖令牌：尚无目标时只保存会话凭据、停止后只存不续连、待认证同地址续连、当前外部 A 时给配置 B 只存、等待输入期间同址被内部接管不再发令牌。
- 宿主：`scripts/controlPanelHost.test.ts` 覆盖配置监听与校验、写回作用域、面板单例生命周期与恢复、消息验形、诊断脱敏与复制、动作映射、可见时快照推送不强制探测及清理；`scripts/manifest.test.ts` 与 `scripts/invariants.test.ts` 固定新命令 / 激活 / 设置保留、machine 作用域、配置事件顺序与不再出现重载提示。
- 面板模型：`scripts/controlPanelModel.test.ts` 覆盖草稿比较与校验、待生效快捷动作映射与卡片状态派生，包括新命令只给「断开此窗口」而不以重启旧组或停止共享服务冒充应用、证书快捷动作按当前连接目标选择且桌面端不给系统证书重连。
- 面板界面：`scripts/controlPanelUi.test.ts` 在隔离 jsdom 中驱动真实面板，覆盖宿主帧驱动的保存与失败重试、草稿保留、聚焦诊断、复制反馈、按钮标签与中英文，核对预览夹具与真实宿主 `buildControlPanelViewState` 产物一致，并静态断言容器查询（<560 单列、≥560 两列、≥860 三列）与预览入口接线；`scripts/moreActions.test.ts` / `scripts/moreActionsBrowser.tsx` 固定菜单移除日志 / 诊断两项，并按「在编辑器中打开 → DSH 控制面板 → 浏览器 / 桌面端入口」的顺序断言。真实浏览器布局与主题观感由 `test/controlPanel.html` 预览人工核对，不由 jsdom 断言证明。
- 管理器热更新：`scripts/supervisorPolicy.test.ts` 增补 `ServiceSettings` 更新、旧组连接保留、idle 旁路热读、归属缓存与迟到结果。
- 离线断言不连接真实 DSH、不启动真实 supervisor、不发送模型请求；真实服务启停、桌面端发现与多窗口联调仍按仓库约定在获批后另做探针，不在常规验证内。
