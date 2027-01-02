# DSH 桌面端：接入内置服务

桌面端不是"另一个前端"，而是一个**已经有 DSH 在跑的宿主**：Electron 壳之外还有一个 DSH 子进程，扩展要连的是它，不另起一套。本文定这条接入路径的机制、判据与边界。

状态：**已落地**（2026-10-18）。机制、落点与判据见下；实机联调仍属需当次批准的探针。

## 实现落点

| 关注点 | 落点 |
|---|---|
| 认人（命令行 + 可执行文件收窄）、找口（回环筛选、权威构造） | `src/dsh/desktopSession.ts` |
| 进程表 / 监听端口查询与四个平台解析器 | `src/dsh/processTable.ts` |
| 票的名字推导、构造、签名、凭据文本扫描 | `src/dsh/browserSession.ts` |
| 发现四步的编排、有效期阶梯、共用就绪轮询（`waitForDesktopReady`）、拉起并等就绪（含干净子进程环境与早退判据）、生产依赖 | `src/dsh/desktopAttach.ts` |
| 目标那一支（`ensure` 的桌面端分支、认人结论缓存、拉起与等就绪、`openDesktopApp`） | `src/dsh/supervisorManager.ts` |
| 启动目标解析（可执行文件 / macOS `.app` 应用包 / 安装版应用名 → 包内可执行文件） | `src/dsh/desktopTarget.ts` |
| 选路三轴与优先级链 | `src/dsh/connectTarget.ts` |
| 建客户端（装票 + 一次只读调用）、失败分类、心跳重发现 | `src/dsh/controller.ts` |
| 三向认证分叉（内部 / 外部 / 桌面端）与「停止内部 DSH」不碰它 | `src/dsh/connectionAttempts.ts`、`controller.ts` |
| 配置项 `dshChat.desktopExecutable`（machine 作用域） | `package.json`、`package.nls*.json`、`src/extension.ts`、`scripts/invariants.test.ts` |
| 连接条按钮与文案（双语） | `src/webview/connectView.ts`、`messages.ts`、`texts.ts`、`App.tsx`、`src/shared/{chat,ipc}.ts` |
| 顶栏那颗「打开」按钮的第二种形态（`openDesktop` / `desktopConnected`） | `App.tsx`、`src/webview/icons.tsx`、`messages.ts`、`src/shared/{chat,ipc}.ts`、`controller.ts` 的 `openDesktop`、`supervisorManager.ts` 的 `openDesktopApp` |

## 为什么不复用桌面端安装的 dsh 命令

桌面端会把 `dsh` / `dsh.cmd` 装进 PATH（`command-installation`），指向应用内置的 CLI。这条命令不能替代接入：

- `dsh --profile desktop` 被直接拒绝：`parseDshArgs` 的 `rejectElectronProfile` 判定 desktop profile 由 Electron 应用独占；桌面端自己的 CLI 只额外放开 `dsh plugin --profile desktop`（`runDesktopCli` 传的 `manageDesktopProfile`）。
- 不带 profile 时 `dsh web` 等价 `dsh --profile web`，起的是**第二套** DSH 进程。
- 两套进程共享同一个 DSH home，但**会话语义不共享**：会话写入是一把跨进程内核锁（`SessionWriteLease.acquire` 的 `session.lock`，冲突抛 `SessionAlreadyOwnedError`）。第二套进程最多只读桌面端正开着的会话，发不出消息、接不了正在跑的轮次。
- 附带代价：第二套进程会把插件子进程（MCP 服务器等）再起一遍。

因此接入目标只有一个：桌面端**已经在内置运行**的那套服务。

## 桌面端的进程与服务拓扑

| 角色 | 事实 |
|---|---|
| Electron 主进程 | 持有窗口、`dsh-app://` 品牌协议，以及到内置服务的转发 |
| DSH 子进程 | Electron 以 Node 模式启动 `@deepseek-ai/dsh-desktop-host`，传入运行时和项目目录。宿主内部绑定回环地址，端口默认由系统分配，也可由配置覆盖；发现逻辑不依赖命令行中的监听参数 |
| 服务启动时机 | `main()` 的 `reconcileBackend()` 在应用 ready 后即启动，**不依赖登录或进入 workspace**；停在欢迎页时服务同样在跑 |
| 服务重启时机 | 安装更新会替换宿主；桌面私有凭据重新生成，端口可能改变 |
| 单实例 | `claimDesktopSingleInstance`：重复启动只聚焦已有窗口，不开第二套服务 |
| profile 归属 | desktop profile 由应用独占（见上节），扩展只读它的端点，不写它的配置 |

## 桌面私有认证与扩展接入

DSH 0.4.0-rc.1 的 Electron 主进程通过私有 IPC 为每次启动的宿主交付独立凭据。桌面窗口不再通过浏览器启动令牌换票，`ready` 的普通 URL 也不授予访问权。扩展不接触桌面私有凭据，仍依赖宿主另行提供的浏览器认证。两条链路共享服务进程，不代表共享登录身份。

## 接入凭据：用本机签名密钥自铸浏览器会话 cookie

信任根不是启动令牌，而是 DSH home 里的签名密钥：

- 位置：`<DSH_HOME>/.credentials.yaml` 的 `records` 下 `client-connection/browser-session`；`payload.secret` 是 32 字节 base64url（`STORED_SECRET_VERSION` 为 1），由服务端首次启动时生成，跨重启不变，桌面端与 `dsh web` 共用。
- cookie 形状（`browser-auth`）：名字 `dsh-auth-` + base64url(sha256(authority))；值 `v1.` + base64url(JSON{version, authority, issuedAt, expiresAt}) + `.` + base64url(HMAC-SHA256(secret, 该 JSON 串))。`COOKIE_PAYLOAD_VERSION` 为 1。
- 上述四字段是扩展使用的旧版 v1 形状。0.4.0-rc.1 的 Token 仍兼容缺少 `nonce` 和设备信息的旧票；准入除签名、`authority` 与有效期外还受登录撤销记录约束。已撤销的票不能访问受保护路由，无法确认撤销状态时服务可能临时不可用。
- 有效期上限：请求的 `expiresAt - issuedAt` 不得超过 `connection` 行的 `cookieMaxAgeDays`（默认 30）。
- **每张新票都会留下一条设备绑定**（桌面端 0.3.0-rc.4 实测）：服务端把通过认证的票按指纹记进凭据记录 `host-authentication-token/device-credentials-*`，满有效期才清，每加一条都重写整份 `.credentials.yaml`。所以扩展**复用已签的票**（`attachDesktopHost`「复用已签的票」）：同一扩展宿主里端点与密钥没变、剩余有效期超过 `COOKIE_REUSE_MARGIN_MS`，就不签新票。若每次心跳探测都现签，绑定会随探测次数持续累积、凭据文件也会被反复整份重写；曾经的心跳现签实现因此把宿主拖到探测超时。票只在内存里缓存，缓存记录端点权威、密钥摘要、票头与过期时刻，不存密钥原文，也不落盘。
- authority 必须与请求 `Host` 完全一致：统一用 `127.0.0.1:<port>`，不与 `localhost` 混用，否则票只对另一个地址有效。
- 通道覆盖：扩展对一元 HTTP 和 `/api/remote.mux` 升级握手使用同一浏览器凭据。服务端分别裁决请求准入，不能从端口可达推导认证成功。
- 已核对：安装产物的 0.2.1-rc.2 与 checkout 的常量一致（cookie 前缀、v1 载荷、记录键、密钥长度）；对等版本的本机 loopback 服务实测：无票 `GET /` 401，自铸票 `GET /` 200、`POST /api/settings/describe` 返回 `ok:true`、`WS /api/remote.mux` 握手 101。

## 端点发现

四步，判据都不含机器相关固定值：

1. **认人**：命令行含 `dsh-desktop-host` 的进程即 DSH 子进程（spawn 形态见 `host-process`）。Windows 复用扩展已有的命令行快照（`processTable.fetchCommandLines`，CIM 批量查询）；macOS / Linux 用 `ps -A -o pid=,args=`。
2. **找口**：取该 pid 的 loopback LISTEN 端口（Windows `netstat -ano`，不可用时退到慢得多的 `Get-NetTCPConnection`；macOS / Linux `lsof -F n`，Linux 无 lsof 时退到 `ss -ltnp` 并按 `pid=` 过滤）。同一个 pid 可能同时有别的端口，不能只取一个——候选按端口升序逐个确认。
3. **确认**：仅向已识别宿主进程的回环监听端口发无票 `GET /`。要求返回 401；正文非空时，只认 Web Host 的 `unauthorized`（0.2.3-alpha.1 起）或旧版带 DSH 标记的认证提示。这一步只筛选候选，不能用来判定可连接。
4. **鉴权**：按该端口的 authority 签票，调用只读的 `settings/describe`，HTTP 成功且 `result.ok === true` 才算可连接。新票先按官方默认的 30 天签，遇到 401/403 就重读密钥、改用 1 天（`cookieMaxAgeDays` 的下限）再签一次。其他失败响应（包括 HTTP 200 的 RPC 错误和 503）是 `not-ready`，只有网络错误或无应答才是 `unreachable`。见「失败与回落」。

`dshChat.desktopExecutable` 有三个用途：**收窄认人**（只认从该路径启动的进程，避免误认另一份安装；比较时路径分隔符归一、大小写不敏感）、**启动**（连接条上那两颗按钮）与**打开**（连上之后顶栏那颗「打开 DSH 桌面端」，见「浏览器访问」）。它为空时整条桌面端支路关闭（一次系统查询都不做）。

**认人 + 鉴权结论缓存 10 秒**（`SupervisorManager.desktopProbe`）：认人要查一次进程表（Windows 上是秒级的 CIM 查询），而心跳 5 秒一拍、按钮文案与激活期选路都读它。普通探测（`probeDesktop(false)`）在 TTL 内只复用完成结论；用户显式动作、激活期选路与启动轮询强制重探，不返回旧完成结论。同一管理器里的并发冷探测（强制与普通、启动轮询与心跳）合并为一趟在途探测，只发现、验票一次并共用长期票缓存，不重复签票；启动轮询走同一入口，连上后把结论更新为 `attached`。

桌面端目标**已建立连接时心跳仍然探测**（`ChatController.handleHeartbeat` 调 `probeDesktop(false)`）：桌面端每次启动都可能换端口，安装更新还可能连凭据一起换，只有把刚探到的端点与当前客户端比对，才知道要不要重建连接。同端点心跳会复用并验票，跨过 10 秒 TTL 的连续心跳仍复用同一张长期票；临期、换端点、换密钥或票被拒才会签新票（同端点被拒也重签）。若同端点心跳验过的是新签的票，控制器把它更新到当前桌面客户端（`DshClient.useSessionCookie`），供后续 HTTP 请求与下一次 WS 握手使用，**不强制重建当前连接**。

**缓存失效与凭据读取**：`dropDesktopProbe` 清掉 10 秒结论、在途探测引用与旧票，并换用全新的缓存对象；真实 `listSessions` 认证被拒（`openDesktopClient`）与发现阶段被拒 / 缺凭据（`ensureDesktop`）都走这里。`attachDesktopHost` 在第一个 await 前就捕获缓存对象，因此被摘掉的旧探测结束后既不能回填 `desktopProbe`，也不能覆盖或清掉新对象的票缓存。每次探测首次只读一次凭据（`readSigningSecret`），端口变化、临期等未命中不再额外同步读取；只有票真正被服务端拒后才重读（含有效期阶梯两次签票之间）。验票时地址不可达按"没找到服务"处理，并保留旧票供下一次心跳再试。

## 选路与优先级

两条轴之外新增桌面端轴，**事实**由本机制提供：`desktopConfigured`（配置了可执行文件）与 `desktopAttachable`（发现与鉴权都通过）。完整优先级链的权威在[后台与连接](<design-supervisor.md#选路与粘性目标>)，这里只声明本轴给判据的两条约束：

- **"已启动"不等于"可连接"**：进程在只说明下一步有得谈；按钮文案用"认人成功"（第 2 步），选路用"鉴权成功"（第 4 步）。
- **已启动完毕的桌面端可以复用其内部服务**：服务随应用启动即跑、与登录状态无关，对外只要求鉴权（loopback 过信任栅栏），不要求由谁发起；扩展连的是同一个服务进程，所以会话写入在进程内完成，能继续桌面端正开着的会话，不存在第二套进程的写锁冲突。前提是**同源**：扩展与桌面端解析到同一个 DSH home，否则签名密钥不同，签出的票会被拒——发现流程必须把"票被拒"与"没找到服务"分开报。
- **只想用桌面端**：清空 `dshChat.command` 和 `dshChat.url`，再配置 `dshChat.desktopExecutable`。内部轴关闭且外部目标不存在，可达的外部地址才不会按第一优先级先被选中；只清空 `command` 不足以强制使用桌面端。完整顺序见[选路](<design-supervisor.md#选路与粘性目标>)。

## 配置

`dshChat.desktopExecutable`：桌面端启动目标。machine 作用域，禁止工作区覆盖，与 `dshChat.command` / `dshChat.url` 同列并同步 `invariants` 断言；默认空值关闭桌面端支路。修改不提示重载、不打断当前连接，在下一次启动或连接桌面端时生效（同[配置生效](<design-supervisor.md#配置生效>)）；控制面板与设置页编辑同一份配置并显示待生效状态。两个 CA 文件与 `dshChat.trustSystemCertificates` 不作用于桌面端内置服务，修改它们不会重连桌面端。界面文案按双语登记规则进 `package.nls` 与 `MESSAGES`。

### 启动目标写法

配置值在真正启动时由 `desktopTarget.ts` 解析成要 `spawn` 的可执行文件，按平台区分：

- **可执行文件路径**（三平台通用）：Windows 的 `.exe`、Linux 的二进制、macOS 包内 `.../Contents/MacOS/<可执行文件>`，原样使用。
- **macOS `.app` 应用包路径**（带路径分隔符且以 `.app` 结尾）：读 `Contents/Info.plist` 的 `CFBundleExecutable`，得到 `Contents/MacOS/<name>`；plist 缺失、项缺失、值不是单个文件名或对应文件不存在时退回 `Contents/MacOS/<包名去掉 .app>`。启动、退出码跟踪、环境清洗与 `desktop.log` 捕获仍针对这个真实可执行文件，`spawn` 形态不变。
- **macOS 应用名**（不带路径分隔符，可带或不带 `.app` 后缀）：依次在 `/Applications`、`~/Applications` 查找 `<名称>.app`（后缀统一按小写 `.app`）；找到即按上一条解析，两处都没有时原样交给 `spawn`（保留裸可执行文件名按 PATH 解析的旧行为，并在不存在时报 `ENOENT`）。
- **非 macOS** 不做任何改写。DMG 安装包本身不被挂载或安装，只支持已安装的应用：从 DMG 拖入 `/Applications` 或 `~/Applications` 后填应用名即可；放在其他目录需填 `.app` 路径或包内可执行文件路径。

认人收窄（`desktopSession.ts`）继续用配置原文做包含比较（分隔符归一、小写、去掉末尾分隔符）：`.app` 路径与应用名都出现在宿主子进程的命令行里（命令行的第一个词就是包内可执行文件路径，参数里带 `dsh-desktop-host` 入口），所以不需要另算一份匹配路径。只写应用名时无法区分另一份同名应用；需要区分时写完整的 `.app` 路径。

## 连接条与按钮

未连接态在 `desktopExecutable` 非空时增加一个按钮，文案按认人结果二分：未在跑为「启动 DSH 桌面端」，已在跑为「连接 DSH 桌面端」。启动后进入发现等待，超时归为**启动类**失败（不自动重试，避免 spawn 风暴，与现有启动类口径一致）。

「停止连接」对桌面端只有断 socket 一层语义：**扩展不关停桌面端进程**，也不进"停止内部 DSH"那套收场流程。取消等待从初始发现起覆盖到接入完成：启动前与异步结果返回后均检查取消；用户叫停、换目标或管理器释放后，旧尝试不得再启动应用或发布就绪。切到桌面端时立即交还内部 socket 与内部状态记忆，不等桌面端发现完成或下一次心跳。

### 控制面板中的桌面端操作

控制面板的桌面端卡片始终显示，未配置时仍显示为未配置并关闭动作。未运行时的「启动并连接」、已运行时的「连接桌面端」（当前连着其他目标时为「切换至此服务」）都走显式动作的 `ensure`（允许启动时 `start: true`，已运行时只接入）；本窗口已连接桌面端时主按钮为「断开此窗口」。「打开桌面端」与菜单入口同义，只启动或聚焦应用，**不改变连接**。这些动作都不管理桌面端进程的退出，也不停止或重启它；连接桌面端后，「断开此窗口」只释放当前窗口的连接，桌面端继续运行。桌面端进程退出后按既有规则保留原目标的自动重连意图，不切换到其他目标。桌面端内置服务走自己的本地凭据通道，不读取两个 CA 文件设置，也不受「信任系统证书库」改动影响；修改这些设置或 `dshChat.desktopExecutable` 都不会重连当前桌面端连接，待生效状态也不会为此提供桌面端快捷操作（可执行文件改动在下次启动或显式连接时生效）。

桌面端地址与内部地址可能交接：内部服务曾占用外部 `dshChat.url` 时按内部处理，切到桌面端后内部可能退出、外部服务接管该地址；打开或刷新面板、地址更改、内部换代以及显式连接外部或提交令牌前重新复核归属，迟到结果按[配置、归属与控制权分离](<design-supervisor.md#配置归属与控制权分离>)丢弃。

## 启动桌面端：干净环境与早退

扩展宿主自己是被 VS Code 以 `ELECTRON_RUN_AS_NODE=1` 拉起来的，而 `spawn` 默认继承 `process.env`：那个变量会让桌面端可执行文件**以纯 Node 方式启动**——没有窗口、起一个 REPL、stdin 被 `ignore` 后立刻退出。而 `spawn` 事件在"进程已创建"时就触发，光看它察觉不到这一切，所以除了洗干净环境，还得能看见它的输出、也得认得出它退出了。

因此 `launchDesktop` 以下四件事一起做：

- **先解析启动目标**：`.app` 应用包与 macOS 应用名经 `desktopTarget.ts` 解析成包内可执行文件，再交给 `spawn`（见「启动目标写法」）；
- **环境洗过**（`desktopLaunchEnv`）：删掉 `ELECTRON_RUN_AS_NODE`、`runtimeEnv` 列过的那几个 `ELECTRON_*` 变体与 `NODE_OPTIONS`。**只删不加**——桌面端要的是它自己那个正常的 GUI 启动形态；
- **输出留证据**：stdout / stderr 落到会合目录里的 `desktop.log`（`stdio: ["ignore", fd, fd]`，与那份 `supervisor.log` 并列但分开），失败时把它的尾巴经 `redactSecrets` 打进开发日志。**不用 `ignore`**：那等于把"起不来的原因"直接扔掉；**也不用管道**：它拖住调用方，而且扩展退出后读端一关，桌面端再往 stdout 写就是 EPIPE——一个不随 VS Code 退出的应用不该有这种死法；
- **把退出码交出去**：`launchDesktop` 返回一个句柄，等就绪那一轮（`startDesktopAndWait`）每轮问一次"它退出了没有"。

早退的判据是**两个条件的合取**：进程已退出，**且**现在认不到任何桌面端宿主进程。少了后一半会把单实例情形误判成失败——已经有一个桌面端在跑时，重复拉起只会聚焦已有窗口，拉起的那个进程随即退出而服务本来就该在。拿不到进程表时按"还有宿主在跑"保守处理（宁可多等，也不要把已经在跑的那个报成失败）。两档失败各报各的：刚起来就退出是 `@desktopExited`（带退出码，被信号杀死时不带参数），等满上限仍没就绪才是 `@desktopNotReady`。

`startDesktopAndWait` 与 `SupervisorManager.ensureDesktop` 共用 `waitForDesktopReady`。只有初次探测为 `not-running` 且允许启动时才拉起应用。新进程可能尚未监听，因此暂时探测不到时继续等待；已运行的端点消失时则交回心跳重探。每轮在探测前后及早退检查后复核取消状态，避免停止连接后又接入。

## 浏览器访问：更多操作中的桌面端入口

桌面端的普通回环 URL 不包含认证信息。`openExternal` 不能附加认证请求头，扩展也不向外部浏览器转交桌面或浏览器凭据，见「桌面私有认证与扩展接入」。

当前连接为**桌面端内置服务**时（`ChatState.desktopConnected`：这一轮建起客户端的那份服务信息归属为 `desktop`），顶栏「更多操作」菜单中的浏览器入口替换为「打开 DSH 桌面端」。选择后启动桌面端应用或聚焦已有窗口，**不改变连接**；发现与重连仍由 `ensure()` 负责。仅选中桌面端但尚未连接时，菜单仍显示浏览器入口。菜单最后一组依次为「在编辑器中打开」（编辑区标签组会话不显示，侧栏与辅助栏会话显示）、紧挨浏览器 / 桌面端入口上方的「DSH 控制面板」（见[控制面板](<design-control-panel.md>)），以及浏览器 / 桌面端入口；原先独立的「查看日志」「诊断信息」入口已移入面板。

这条判据读的是 `status.info.ownership`（`ServerInfo` 的归属），所以**内部连接清理只作废 `self` / `peer` 的状态**。目标不是内部时，管理器的 5 秒心跳会清理陈旧内部连接（`detachConnection`），但必须原样保留 `status.info` 中外部与桌面端的就绪信息。清状态本身不发帧，误清会导致下一次整份快照（如切换会话）让菜单错误地恢复浏览器入口。

要让真浏览器访问这套服务，唯一路线是扩展自己起一个本机回环反向代理（`/api/remote.mux` 的升级要原样管道、流式响应不能缓冲、二进制直传、一次性令牌与生命周期都得自己管）。它是独立特性，见「未决与暂不做」。

## 失败与回落

| 情形 | 处置 |
|---|---|
| 票被拒（401 / 403） | 重读密钥、按阶梯重签一次；启动窗口内继续轮询到等待上限，持续被拒才判不可连接、回按钮态并说明（见下文「启动窗口里的凭据类结论」）。桌面端没有可输入的令牌，**不弹输入令牌框** |
| 读不到密钥（记录不存在，例如从未启动过任何 web / 桌面端服务） | 等待期内重新读取；到上限仍无密钥，回按钮态并说明原因 |
| 已发现端点但暂未就绪（HTTP 200 非 ok，或其它非 401/403 的 HTTP 应答） | 判 `not-ready`：**不按未运行处理、不重新拉起**；启动轮询与已运行桌面端的接入等待都在同一时限内只轮询，期间就绪即接上。启动路径等满仍暂未就绪才报 `@desktopNotReady`；已运行接入等满按没可连服务留给心跳重探 |
| 启动类（可执行文件起不来、拉起后等不到就绪、**刚起来就退出**） | 判启动类失败，回按钮态 + 原因，**不自动重试**（避免 spawn 风暴），与内部那套的启动类口径一致。早退（`@desktopExited`）与等满上限（`@desktopNotReady`）分开报，前者不必白等满上限 |
| 端口消失（桌面端退出）/ 无匹配进程 / 端口不是 DSH | **不是终结**：留在「正在连接…」，下个心跳重新发现（≤10 秒一次的探测），直到连上或用户点「停止连接」——与内部后台失踪时的口径一致 |
| 已连接但服务持续没有响应 | 保留连接，连接条提示完全退出桌面端后重新打开，并给「打开 DSH 桌面端」；不结束它的进程，恢复后提示自动撤掉（判定见[后台与连接](<design-supervisor.md>)「服务没有响应」） |
| 更新重启宿主 | 已连接中途断线时，桌面端目标的重建**重新发现**（比对的端点是刚探到的那一份，不是上次 `ensure()` 留下的） |
| 验票时地址已不可达 | 按"没找到服务"处理（不是"票被拒"）：可能是宿主刚被换掉 |

**启动窗口里的凭据类结论**：桌面端开始监听时，认证提供者或 RPC 方法可能尚未注册。`no-credential`、`rejected`、`not-ready` 共享 30 秒等待上限（`DESKTOP_READY_TIMEOUT_MS`），状态变化不重置期限。超时仍缺凭据或票被拒时保留具体原因。`not-ready` 不证明票已被接受；为避免重复创建设备绑定，下一轮复用并重验这张票，若被拒再作废重签。

## 安全与凭据处置

- 读 `.credentials.yaml` 等于读服务端签名私钥：只在发现流程内短活持有，用后即弃；不进日志（走 `redactSecrets`）、不进界面、不进错误详情，失败只报"读不到凭据"。
- 票按凭据对待（同外部会话 cookie）：**只在内存里持有**，扩展宿主退出即弃；缓存只记密钥摘要，不存密钥原文。**不落 SecretStorage**：端口可能变化，不能按固定键长期复用。
- 发现只读进程表与 socket、只发只读一元调用；不执行任何进程操作（不杀、不改、不写入桌面端 profile）。
- 桌面端的 stdout / stderr 落到会合目录里的 `desktop.log`（0o600，与那份 `supervisor.log` 同权限，目录 0o700）：里面可能有它自己打印的带令牌地址，所以**只在失败时**取尾巴进日志、经 `redactSecrets`；这份文件不进界面、不进错误详情。
- `<DSH_HOME>/.credentials.yaml` 的权限由服务端保证，扩展不改它。

## 兼容与版本风险

- 浏览器认证的内部形状与桌面宿主的启动形态都不是公开契约，也不在自动快照的覆盖范围内。两者仍是接入桌面端的必要条件，须在[版本兼容](<dsh-compat.md>)登记并随官方版本人工复核。
- 基准提升时，除契约快照外要额外核对本文点名的常量：cookie 前缀、`COOKIE_PAYLOAD_VERSION` / `STORED_SECRET_VERSION`、凭据记录键、`dsh-desktop-host` 入口、候选端口的无票响应与验票端点。

## 验证方式

- 离线（登记到 `esbuild.scripts.mjs`）：
  - `scripts/browserSession.test.ts`——票的名字（固定向量）、载荷字段与顺序、HMAC 口径（独立重算）、有效期、密钥扫描（块作用域、记录缺失、格式非法、别的记录里的 `secret` 不误取、引号与流式形态、注释不算命中）；
  - `scripts/desktopAttach.test.ts`——进程与回环端口筛选、四种进程表解析器、有效期阶梯、缓存票重验和失效、HTTP 200 的 RPC 错误与 503 区别于拒绝和不可达、启动等待的成功 / 超时 / 取消 / 早退及子进程环境；
  - `scripts/desktopOpen.test.ts`——顶栏「打开 DSH 桌面端」的宿主接线（真控制器）：`desktopConnected` 的判据（归属 desktop 且这一轮已连上）、切会话那一帧仍带它、点击只拉起桌面端且不动连接、起不来时一条共享通知、没配可执行文件时不 spawn；
  - `scripts/desktopTarget.test.ts`——桌面端启动目标解析：非 macOS 原样返回、`.app` 包路径按 `Contents/Info.plist` 的 `CFBundleExecutable` 解析与回退、应用名在 `/Applications` 与 `~/Applications` 的查找顺序及找不到时原样返回、`.app` 路径 / 包名 / 包内可执行文件路径下的认人收窄；
  - `scripts/connectSnapshot.test.ts`——管理器只读快照；其中一组钉住"收掉内部连接"只作废 `self` / `peer` 那一份，外部与桌面端的就绪信息留着（界面那颗按钮的判据）；
  - [scripts/supervisorPolicy.test.ts](<../scripts/supervisorPolicy.test.ts>)——真 socket 假守护进程验证切桌面端立即交还内部占用；受控发现验证停止 / 释放后的迟到结果不启动应用、不发布就绪，已释放管理器不能复活；桌面端并发冷探测（普通 / 强制 / 混合）合并为一趟，强制重探绕过完成结论，连续跨过 10 秒 TTL 的心跳只呈现同一张长期票，`dropDesktopProbe` 同时作废结论与长期票，旧在途结果不回填也不覆盖新缓存（含发现未完成与验票被拒），启动轮询共用缓存并把结论更新为 `attached`，已运行桌面端的早期票被拒等待下一轮探测接上，已运行且暂未就绪（含短暂 401 → 200 非 ok → 成功）时 `start:true` 只轮询、零 `launch`，持续暂未就绪到上限按没可连服务收场，暂未就绪轮询中停止连接以取消收场；
  - [scripts/autoConnectOnce.test.ts](<../scripts/autoConnectOnce.test.ts>)——关闭自动连接后首次新建保存桌面端粘性目标，桌面端换端口后心跳只接上新端点（`start: false`）；
  - `scripts/connectTarget.test.ts`——选路组合（外部可达优先、外部 TLS 错误不回退 × 内部 TCP 可达与仅守护进程存活 × 桌面端可接入 / 未配置 × 各启动分支）与诊断串的三态；
  - `scripts/connectView.test.ts`——按钮矩阵（配置了才给那颗按钮、措辞按认人结论二分、连接中不给它、凭据失败不给输入令牌）。
- 实机联调属**需当次批准**的探针：启动桌面端 → 发现端点 → 签票 → 只读调用。只读探测同样按探针口径报批。
- 已做过的**只读真机核对**（Windows，2026-10-18，不发 HTTP、不读凭据、不起进程）：命令行批量查询解析了 201 个进程、认人给出 0 个候选（当时桌面端没在跑，所以"认到 + 收窄"仍只有离线夹具覆盖）；对当时在跑的 `dsh web`（pid 3812）查监听端口得到**两个**回环端口（`127.0.0.1:5674` 与 `127.0.0.1:9230`）——这正是"同一个 pid 可能同时有别的端口、必须逐个确认"的实例，也说明不能只取第一个。
- 跨平台：非 Windows 的认人与端口查询（`ps` / `lsof` / `ss` 三个解析器已被离线夹具覆盖，真机查询未跑过）发布前按仓库惯例在 WSL 上过一遍。
- macOS 启动目标：`.app` / 安装版应用名解析由 `scripts/desktopTarget.test.ts` 用注入的文件系统覆盖（`Info.plist`、`/Applications` 与 `~/Applications` 查找、认人收窄）；尚未在 macOS 真机上核对包内 `spawn` 与 DMG 安装后的实际路径。

## 未决与暂不做

- 不在扩展中嵌入或接管桌面端 GUI；菜单入口只启动或聚焦应用。
- 不做**浏览器访问桌面端内置服务**的回环反向代理（见「浏览器访问」）：WebSocket 升级管道、流式转发、二进制直传与一次性令牌属于独立特性。
- 不做桌面端的启动后自动关闭、也不管它的进程生命周期。
- 桌面端停在欢迎页 / 未登录时服务已在跑，扩展能连上并按该 home 的既有会话工作；是否为此改变连接条文案（例如提示桌面端尚未登录）留待后续评估。
- 更新替换宿主的那段时间可能连不上，暂不专门做"更新中"状态。
- 连接条那行**两轴短语**没有加第三段（"桌面端 DSH：…"）：桌面端那一轴由那颗按钮的措辞表达（未在跑 → 「启动」，在跑 → 「连接」），加第三段会让窄侧栏更挤。真要加，就是 `statusDesktopRunning` / `statusDesktopNotRunning` 两条文案加一个拼装分支。
