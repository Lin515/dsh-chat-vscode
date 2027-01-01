# 更新日志 / Changelog

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。
This project follows [Semantic Versioning](https://semver.org/).

## 0.22.0（2027-01-01）

### 中文

- 新增：回答下方新增书签按钮，可收藏或取消收藏回答；顶栏与「更多操作」可打开本对话的收藏列表并跳回原文，历史对话列表会标出有收藏的对话，收藏仅保存在本机，删除对话时一并清除。
- 新增：聊天界面支持按住 Ctrl（macOS 为 Cmd）滚动滚轮调整字号，跟随 VS Code 的 `editor.mouseWheelZoom` 设置，范围为 8～24 px。
- 新增：程序工具行内展示执行明细与可切换的子调用详情，包含子调用计数与运行、失败、已停止状态，子调用中的文件链接可直接打开。
- 新增：已连接的 DSH 持续约 30 秒无响应时，连接条提示没有响应并提供恢复操作（内部 DSH 可重启，桌面端可打开应用），不会自动断开连接。
- 改进：对齐 DSH `0.4.1-alpha.1`，会话模式显示名、可选目录与历史回显采用官方名称（传统模式、智能体模式），认证失败时提示检查 API 密钥或重新登录，自动权限的风险说明同步新版审查规则。
- 改进：新增工作区或目录时，如果可能覆盖 DSH 安装目录，会先确认风险再重试。
- 改进：会话标题栏不再显示目录标签，执行目录与执行主机信息改在会话标题的悬停提示中显示。
- 改进：长轨迹滚动更流畅，复用重叠行的预览以减少滚动开销。
- 改进：执行目录变化时直接更新显示，不再产生「执行目录已切换」的通知。
- 改进：历史全文搜索仅在索引或请求明确失败时提示重试，并区分索引建立失败。
- 改进：带查看轨迹按钮的节点页脚及按钮高度收紧，界面更紧凑。
- 修复：扩展宿主退出或启动锁回收中断后，内部 DSH 无法启动的问题。
- 修复：重载窗口或打开第二个窗口时，内部 DSH 不再被误判为同址外部服务而结束，可继续复用并保持控制连接。
- 修复：预设设置到达前，聊天中的模式选择不再被误清空。
- 修复：后台工作区正在注册时显式新建会话，仍会确认安装目录覆盖风险。
- 修复：旧版 Host 缺少文件类型信息时，仍能识别目录链接并限制为仅定位文件夹。
- 修复：用 HTTPS 访问明文 HTTP 端口时，按协议不匹配的 TLS 错误提示，不再归为普通网络错误。

### English

- Added: Select the bookmark icon below a reply to bookmark it or remove the bookmark; the header and **More Actions** open the current conversation's bookmark list and jump back to a reply, chat history marks conversations with bookmarks, and bookmarks stay on this machine and are removed with the conversation.
- Added: Hold Ctrl (Cmd on macOS) and scroll the mouse wheel over the chat to adjust the font size, following VS Code's `editor.mouseWheelZoom` setting, between 8 and 24 px.
- Added: Program tool rows show execution details and switchable sub-call details, including the sub-call count and running, failed, or stopped status, and file links inside sub-calls open directly.
- Added: When a connected DSH server stops responding for about 30 seconds, the connection bar reports that it is not responding and offers recovery actions (restart internal DSH or open the desktop app) without disconnecting automatically.
- Improved: Aligned with DSH `0.4.1-alpha.1`: conversation mode names, the available catalog, and historical display use the official names (Legacy mode and Agent Mode); authentication failures prompt you to check the API key or sign in again; and the automatic permission risk notice follows the new review rules.
- Improved: When adding a workspace or folder that may overwrite the DSH installation directory, you now confirm the risk before the request is retried.
- Improved: The conversation header no longer shows a directory badge; the execution directory and host appear when you hover over the conversation title.
- Improved: Long trajectories scroll more smoothly by reusing overlapping row previews to reduce scrolling work.
- Improved: Execution directory changes update the display directly instead of adding a notification.
- Improved: Full-text history search offers a retry only when indexing or the request explicitly fails, and distinguishes index build failures.
- Improved: Nodes with a view-in-trajectory button have tighter footer and button heights.
- Fixed: Internal DSH could fail to start after the extension host exited or a startup-lock recovery was interrupted.
- Fixed: Reloading a window or opening a second window no longer misidentifies internal DSH as an external service at the same address and lets it exit, and keeps reusing the service with its control connection.
- Fixed: Chat mode selections are no longer cleared before incoming preset settings arrive.
- Fixed: Explicitly creating a conversation while a background workspace registration is in flight still confirms the installation directory overwrite risk.
- Fixed: Older Hosts that omit the file kind still have directory links recognized and limited to revealing the folder.
- Fixed: HTTPS requests to a plain HTTP port are reported as a TLS protocol mismatch instead of a generic network error.

## 0.21.2（2026-12-30）

### 中文

- 新增：文件打开方式新增「打开所在文件夹」，由 DSH Host 在系统文件管理器中定位目标，不会启动文件。
- 改进：默认文件类型清单加入常见二进制产物与无后缀文件，二进制产物默认打开所在文件夹；在特殊配置中留空添加的类型为「无后缀」。
- 改进：窄窗口下会话标题栏优先保留轨迹入口和子代理计数，空间不足时先收起执行目录标签。
- 修复：回复操作栏的朗读按钮与其他操作图标垂直对齐。

### English

- Added: File opening gains **Open containing folder**, which locates the target in the DSH Host's system file manager without launching it.
- Improved: The default file types now include common binary artifacts and extensionless files; binary artifacts default to **Open containing folder**, and leaving the type input blank in Special Settings adds **No extension**.
- Improved: In narrow views the conversation header keeps the trajectory entry and subagent count first, hiding the execution directory badge first when space is short.
- Fixed: The read-aloud button in the reply action bar aligns vertically with the other action icons.

## 0.21.1（2026-12-28）

### 中文

- 改进：自动化任务采用 DSH `0.4.0-rc.1` 的日期和时间选择器，可精确到秒，并跟随编辑器主题和字号。
- 改进：自动化任务的投递目标明确区分「已有会话」「新建并复用」和「每次新建」，新任务默认选择「新建并复用」。
- 改进：自动化任务列表、入口指示灯和投递候选随当前 VS Code 窗口打开的文件夹更新，未打开文件夹时仍可管理全部任务。
- 修复：任务移出当前工作区范围后，先前打开的表单不能再修改、删除或立即运行该任务。
- 修复：切换新建会话方式时，即使原未分组目录不在候选列表中，也可保留该目录并保存任务。
- 修复：会话标题在标题栏、历史对话和自动化任务候选中同步更新，不再因刷新列表而回退或消失。
- 修复：切换或断开连接后，重新打开聊天面板不再显示上一台服务器的会话列表。
- 修复：新建会话期间已撤销的工作区归属不再因创建完成而恢复。
- 修复：切换执行主机后，聊天中已有的文件链接会按新主机重新识别文件和目录。

### English

- Improved: Automation tasks use the date and time pickers from DSH `0.4.0-rc.1`, with second-level precision and support for the editor theme and font size.
- Improved: Delivery options now distinguish **Existing conversation**, **Create and reuse**, and **New for every run**, with **Create and reuse** selected by default for new tasks.
- Improved: The automation task list, activity indicator, and delivery options follow the folders open in the current VS Code window, with all tasks available when no folder is open.
- Fixed: An open form can no longer modify, delete, or immediately run a task that has moved outside the current workspace scope.
- Fixed: Switching between **Create and reuse** and **New for every run** preserves the original ungrouped folder even if it is not listed as an option.
- Fixed: Conversation titles stay in sync across the header, history, and automation task picker without reverting or disappearing when the list refreshes.
- Fixed: Reopening the chat panel after switching servers or disconnecting no longer shows conversations from the previous server.
- Fixed: If a conversation is removed from a workspace while it is being created, it no longer reappears in that workspace when creation finishes.
- Fixed: After you switch execution hosts, existing links in chat are checked against the new host to distinguish files from folders.

## 0.21.0（2026-12-27）

### 中文

- 新增：接入 DSH `0.4.0-rc.1` 的官方语音输入。
- 新增：接入 DSH `0.4.0-rc.1` 的官方回复朗读。
- 新增：接入 DSH `0.4.0-rc.1` 的官方推理翻译，展开推理时按 DSH 设置翻译，并可切换查看原文。

### English

- Added: Official voice input from DSH `0.4.0-rc.1` records and transcribes in the local VS Code composer, replacing the original selection when safe without overwriting an edited draft, breaking a session reference, or sending the transcript automatically.
- Added: Official reply read-aloud from DSH `0.4.0-rc.1` works with remote connections and plays buffered audio through a retryable interruption, so you can resume from the failed segment when the service recovers.
- Added: Official reasoning translation from DSH `0.4.0-rc.1` translates expanded reasoning using your DSH settings and lets you switch back to the original.

## 0.20.0（2026-12-27）

### 中文

- 新增：对齐 DSH `0.4.0-rc.1`，可从「更多操作 → 工作区管理」新建或编辑多目录工作区，设置主目录并管理附加目录。
- 新增：保存工作区时可将选定目录同时加入当前 VS Code 窗口，资源管理器以「根」「子」角标区分主目录和附加目录。
- 新增：历史对话支持全文搜索，按所选目录和归档状态展示命中摘录，服务端不支持全文搜索时仍可筛选标题。
- 新增：会话标题栏显示远端执行主机，可从该主机打开只读文件和加载图片，主机不可用时不会改读本机同名文件。
- 新增：macOS 可用 `.app` 应用包路径或标准应用程序目录中的应用名指定 DSH 桌面端。
- 改进：新建会话和设置定时任务时可区分共用同一主目录的不同工作区。
- 改进：多根工作区的历史对话范围自动跟随当前目录，空窗口未选目录时列出所有可恢复的会话。
- 改进：停止当前回复后，待发消息会在会话空闲后按原顺序继续发送，也可手动选择「继续发送队列」。
- 改进：正文、工具详情、文件列表和草稿引用统一使用文件打开偏好与快捷键，悬停提示随目标和操作变化。
- 改进：单击目录链接时，工作区内的目录在 VS Code 资源管理器中定位，工作区外的目录由系统文件管理器打开；按住 Ctrl/Cmd 或 Alt/Option 单击可直接使用系统文件管理器。
- 修复：桌面端启动期间暂时无法验证凭据或服务尚未就绪时，扩展会等待重试，避免误报凭据被拒或重复启动应用。
- 修复：前台命令超时转入后台后，终端卡不再误报命令已成功完成。
- 修复：服务端未保存分支起点时，扩展会提示选择更早的已完成轮次，不再自动改用其他位置。

### English

- Added: With support for DSH `0.4.0-rc.1`, open **More Actions → Workspace management** to create or edit multi-folder workspaces, set the main folder, and manage additional folders.
- Added: When saving a workspace, you can also add selected folders to the current VS Code window, where Explorer marks main and additional folders with **R** and **C** badges.
- Added: Full-text search in chat history shows matching excerpts within the selected folder and archive scope, with title filtering still available on servers without full-text search.
- Added: The chat header identifies the remote execution host, and you can open read-only files and view images from that host without falling back to local files of the same name.
- Added: On macOS, you can specify the DSH desktop app by its `.app` bundle path or by name if installed in a standard Applications folder.
- Improved: New chats and scheduled tasks now distinguish between workspaces that share the same main folder.
- Improved: Chat history follows the current folder in multi-root workspaces and lists all recoverable chats when no folder is selected in an empty window.
- Improved: After you stop a reply, queued messages resume in order once the session is idle, or you can select **Resume queue** manually.
- Improved: Messages, tool details, file lists, and draft mentions now use consistent file opening preferences and shortcuts, with hover hints tailored to the target and available actions.
- Improved: Folder links reveal workspace folders in VS Code Explorer and open other folders in the system file manager; Ctrl/Cmd-click or Alt/Option-click opens either in the system file manager.
- Fixed: The extension retries while the desktop app is starting, avoiding false credential errors and duplicate launches when the service is not yet ready.
- Fixed: Terminal cards no longer report success when a foreground command times out and continues in the background.
- Fixed: If the server has not saved a branch point, the extension asks you to choose an earlier completed turn instead of silently switching to another point.

## 0.19.0（2026-12-26）

### 中文

- 新增：聊天顶栏的「更多操作」菜单集中提供设置、通知、日志、诊断和「在编辑器中打开」等入口。
- 新增：从「更多操作」或命令面板打开「DSH: 特殊配置」，可管理工具栏保留优先级和文件打开方式，面板会记住上次使用的页签。
- 新增：单击正文中的 Office、WPS、PDF 等文件链接，可选择在 VS Code 中打开只读副本或本机原件、用系统默认程序打开，或在本地 Windows 上选择其他程序，打开成功后可按扩展名记住选择。
- 新增：「文件打开方式」预设 22 种文件类型，支持筛选、增删和逐项指定打开方式，工具栏与文件偏好均支持 VS Code 设置同步。
- 改进：「单击时打开本机原件」已移至「文件打开方式」并自动迁移原有用户设置，正文中列入清单的文件仍按各自的打开方式处理。
- 改进：按住 Alt 或 Option 单击正文文件链接可直接用 VS Code 打开本机原件，按住 Ctrl 或 Cmd 单击清单内的文件链接可用系统默认程序打开。
- 改进：单击多文件补丁中的文件名可跳到对应的首处差异，跳转和打开文件使用不同图标。
- 改进：工具详情按内容分区，长内容可独立滚动，复制按钮只复制对应分区的内容。
- 改进：历史对话会记住上次查看的是普通还是归档列表，新建子代理会及时参与排序，子代理标题新增双气泡图标。
- 改进：权限命令不再占用聊天记录，执行失败时会通知发起操作的会话。
- 修复：编辑失败或中断时不再把预览当作实际改动，文件修改没有差异可显示时保留输入和输出。
- 修复：切换会话或窗口后，先前的文件打开和改动对比请求不再弹出过期视图，保存目标时也不会覆盖其他窗口已提交的修改。
- 修复：详细模式下手动展开的步骤在重新分组后保持可见，流式工具标题不再被不完整的参数替换。
- 修复：纠正轨迹中的轮次编号，解决工具卡多行文字重叠以及窄栏中长标题和图片溢出的问题。

### English

- Added: The **More Actions** menu in the chat header brings together settings, notifications, logs, diagnostics, and actions such as **Open in editor**.
- Added: Open **DSH: Special Settings** from **More Actions** or the Command Palette to manage toolbar priority and file opening preferences, with the last tab remembered.
- Added: Click an Office, WPS, PDF, or other supported file link in a message to open a read-only copy or the local original in VS Code, use the system default app, or choose another app on local Windows, with the option to remember successful choices by extension.
- Added: **File opening** includes 22 default file types you can filter, add, remove, or configure individually, and both toolbar and file preferences support VS Code Settings Sync.
- Improved: **Open local originals on click** moves to **File opening** and imports your existing user setting, while listed file types in messages keep their own opening methods.
- Improved: Alt-click or Option-click a file link in a message to open the local original directly in VS Code, or Ctrl-click or Cmd-click a listed type to use the system default app.
- Improved: Click a file name in a multi-file patch to jump to its first change, with distinct icons for jumping to changes and opening files.
- Improved: Tool details are grouped into independently scrollable sections, and each copy button copies only its section.
- Improved: Chat history remembers whether you last viewed active or archived chats, new subagents appear in the correct order sooner, and subagent titles have a double speech bubble icon.
- Improved: Permission commands no longer clutter chat history, and failures are reported in the session that issued the command.
- Fixed: Failed or interrupted edits no longer show previews as actual changes, and file edits retain their input and output when no diff is available.
- Fixed: Pending file and diff requests no longer open stale views after you switch sessions or windows, and saving a goal no longer overwrites changes submitted in another window.
- Fixed: Manually expanded steps stay visible after regrouping in Detailed mode, and incomplete arguments no longer replace streaming tool titles.
- Fixed: Corrected turn numbers in the trajectory view, overlapping lines in tool cards, and overflowing titles and images in narrow panels.

## 0.18.2（2026-12-22）

### 中文

- 修复：连接 DSH 桌面端后，定期连接检查不再反复新增设备绑定，避免长期使用时凭据文件持续膨胀、桌面端响应变慢甚至连接超时。
- 修复：桌面端会话续期后，后续请求和断线重连会使用新凭据，无需中断当前连接。
- 修复：手动停止连接后，尚未完成的桌面端连接检查不再触发自动重连。

### English

- Fixed: Periodic connection checks no longer create new device bindings on DSH Desktop, preventing credential file growth that could slow down the app or cause connection timeouts over time.
- Fixed: When a DSH Desktop session is renewed, subsequent requests and reconnects use the new credentials without interrupting the current connection.
- Fixed: A pending connection check no longer reconnects to DSH Desktop after you manually disconnect.

## 0.18.1（2026-12-21）

### 中文

- 改进：工作步骤跟随 DSH 通用设置中的「工作步骤展示」「工作步骤收起时机」「收起后显示的回复」，支持简洁、标准、详细、完全展开四档，按档位显示过程组头、运行中实时详情与已结算思考预览，并支持「下次有新消息时」收起和收起后仅显示最终回答。
- 改进：移除扩展设置 `dshChat.turnProcessThreshold`，工作步骤是否折叠改由 DSH 的展示档位、轮次状态与收起设置决定。
- 改进：流式工具调用在参数尚未生成完时即显示已确定的文件路径与操作摘要，不再等待完整参数。
- 修复：通过「DSH: 添加文件(或选区)到对话」插入引用后，输入框在隐藏或极窄布局恢复时不再异常变高，重叠的自动引用芯片同时撤下。

### English

- Improved: Work details now follow DSH's General settings for Work details, Collapse work details, and Replies after collapse, with Compact, Standard, Detailed, and Verbose modes that show process group headers, live task detail, and settled reasoning previews according to the mode, plus collapsing on the next new message and showing only the final answer after collapse.
- Improved: Removed the extension's `dshChat.turnProcessThreshold` setting; whether work steps fold is now determined by DSH's display mode, turn state, and collapse settings.
- Improved: Streaming tool calls now show the confirmed file path and action summary before their arguments finish generating, instead of waiting for the complete arguments.
- Fixed: After inserting a reference with “DSH: Add File (or Selection) to Chat”, the composer no longer grows abnormally tall when returning from a hidden or very narrow layout, and the overlapping automatic reference chip is dismissed.

## 0.18.0（2026-12-21）

### 中文

- 改进：对齐 DSH 0.3.0-rc.4 的工具调用节点呈现，为文件补丁、读图、交付申报、待办差异、Office、桌面操作、时间线任务，以及子代理、团队、后台任务、目标、定时任务、会话检索和持久终端等工具调用提供专用行、卡片或结构化详情；错误、中断或无法识别的结果仍回退通用输入输出。
- 改进：工具行、图标、详情卡、代码块与差异视图的视觉和排版对齐官方；流式工具调用在运行中即刷新专用视图，保留默认收起、开合、文件打开、复制与选区交互。
- 修复：新版 DSH 移除旧历史分页端点后，加载更早的历史不再报 HTTP 404，并继续兼容旧版 DSH。

### English

- Improved: Aligned tool call rendering with DSH 0.3.0-rc.4, adding dedicated rows, cards, or structured details for file patches, image reads, delivery reports, todo changes, Office, desktop actions, timeline tasks, and structured results from subagents, teams, background jobs, goals, scheduled tasks, session search, and persistent terminals; errors, interruptions, and unrecognized results still fall back to the generic input/output view.
- Improved: Tool rows, icons, detail cards, code blocks, and diff views now match the official visual design and layout; streaming tool calls refresh their dedicated views while running, while keeping default collapse, expand/collapse, file open, copy, and selection interactions.
- Fixed: Loading earlier history no longer fails with HTTP 404 after newer DSH versions remove the old paging endpoint, while older DSH versions remain supported.

## 0.17.3（2026-12-19）

### 中文

- 修复：从历史记录打开空会话时，不再额外创建空对话。
- 修复：在空会话中等待首条消息发送时，新输入的草稿和附件不会被清空，切换会话后未发送的内容会退回原会话。
- 修复：首条消息提交前断线时，重发不再附带原先自动引用的编辑器选区。
- 改进：新对话页的工作目录菜单紧贴目录按钮下方展开。

### English

- Fixed: Opening an empty conversation from history no longer creates an extra conversation.
- Fixed: While the first message is waiting to send, new draft text and attachments are preserved, and switching conversations returns the unsent message to the original conversation.
- Fixed: If the connection drops before the first message is submitted, retrying no longer includes the editor selection that was automatically attached.
- Improved: The working directory menu on the new chat page now opens directly below the directory button.

## 0.17.2（2026-12-17）

### 中文

- 改进：自动连接优先选择可达的外部 DSH，外部不可达时依次考虑已就绪的内部服务、可接入的桌面端和仍存活的内部服务，最后按配置启动内部服务或桌面端，而明确的证书错误直接提示，不切换到其他目标。
- 改进：内部后台的空闲退出时间按所在机器设置，自动连接开关仍按窗口设置；补充 Remote-SSH 与纯外部连接的说明。
- 改进：命令面板和连接条中的内部启动、连接、停止、重启入口会根据当前配置和本窗口实际持有的内部连接显示，没有内部连接时不再为停止或重启临时建立连接。
- 修复：重启内部 DSH 时立即取消尚未完成的旧连接尝试，即使新服务沿用原进程号也能识别并接入新地址，不再停留在旧连接或一直显示正在重启。

### English

- Improved: Auto-connect now prefers a reachable external DSH; if none is reachable, it selects a ready internal service, a connectable desktop app, or an existing internal service that is waiting to become ready, then starts the configured internal service or desktop app, in that order, while definite certificate errors are reported without switching targets.
- Improved: The internal background service's idle-exit timeout is now configured per machine while auto-connect stays per window, with documentation for Remote-SSH and external-only setups.
- Improved: Internal start, connect, stop, and restart actions are shown according to the current configuration and the control connection held by this window; stop and restart no longer open a temporary connection first.
- Fixed: Restarting the internal DSH cancels unfinished old connection attempts immediately and connects to the new address even when the new service reuses the same process ID, instead of keeping the old connection or remaining on “Restarting”.

## 0.17.1（2026-12-17）

### 中文

- 新增：HTTPS/WSS 连接默认同时信任扩展宿主操作系统证书库中的 CA，可在扩展设置中关闭，只使用运行时内置根证书与相应连接配置的 CA 文件。
- 改进：扩展设置按启动与连接、会话与输入、聊天界面、证书与信任分组，启动与连接相关设置优先显示。

### English

- Added: HTTPS/WSS connections now trust CA certificates from the extension host's operating system certificate store by default; this can be turned off to use only the runtime's built-in roots and CA files configured for the connection.
- Improved: Extension settings are grouped into Startup & Connections, Sessions & Input, Chat Interface, and Certificates & Trust, with startup and connection settings shown first.

## 0.17.0（2026-12-16）

### 中文

- 新增：内部与外部 DSH 连接可分别额外信任自定义 PEM CA 证书，以连接使用私有 CA 的 HTTPS/WSS 服务。
- 改进：授权卡的风险说明改为提示使用本扩展的停止按钮或「DSH: 停止生成」命令停止自动化操作。
- 修复：手动输入访问令牌后若会话凭据无法保存，明确提示保存失败并保持原连接不变，不再误报为令牌校验失败。

### English

- Added: Internal and external DSH connections can each trust an additional PEM CA certificate to connect to HTTPS/WSS servers that use a private CA.
- Improved: The permission card's risk notice now points to this extension's stop button and the “DSH: Stop Generating” command.
- Fixed: If the session credential obtained from a manually entered access token cannot be saved, the extension now clearly reports the save failure and leaves the current connection unchanged instead of misreporting it as a token check failure.

## 0.16.0（2026-12-14）

### 中文

- 新增：尚未锁定预设的历史会话可在下一轮开始前切换 Agent 预设。
- 新增：子代理列表显示累计耗时，悬停可查看当前轮次耗时或最近一轮的结束时间。
- 新增：应用访问和系统输入授权卡会说明授权范围，可直接允许或拒绝，支持持久授权的应用还可记住选择。
- 改进：对齐 DSH 0.3.0-rc.2，修复新版 DSH 的桌面端发现、模型列表加载和文件打开问题。
- 修复：快速切换预设时保留最后一次选择，断线或开始新一轮后不再补发旧选择。
- 修复：刷新列表、切换窗口或重连时，子代理的状态、顺序和计时保持同步，已移除的子代理不再残留。
- 修复：历史改动按当轮目录打开和对比文件，展开 @ 目录时使用当前会话的工作目录。
- 修复：正文中盘符前多一个斜杠的 Windows 文件链接现在可以正常打开。
- 修复：登录服务暂时不可用时重试原地址，不再误报令牌无效。

### English

- Added: Switch the Agent preset in an existing chat before the next turn starts if the preset is still unlocked.
- Added: The subagent list shows total elapsed time, with the current turn’s duration or the last turn’s end time available on hover.
- Added: Permission cards explain what app access or system input allows and let you approve or deny the request, with an option to remember the decision when the app supports it.
- Improved: Updated compatibility to DSH 0.3.0-rc.2 and fixed desktop app discovery, model list loading, and file opening on newer DSH versions.
- Fixed: Rapid preset changes keep your last choice, and queued changes are discarded on disconnect or when a new turn starts.
- Fixed: Subagent status, order, and timing stay in sync across refreshes, window switches, and reconnects, and removed subagents no longer linger in the list.
- Fixed: Files in past changes open and compare relative to that turn’s working directory, while @ folder references expand relative to the current chat’s working directory.
- Fixed: Windows file links in messages now open even with an extra slash before the drive letter.
- Fixed: When the login service is temporarily unavailable, the extension retries the same address instead of reporting an invalid token.

## 0.15.1（2026-11-28）

### 中文

- 新增：可设置为单击对话正文中的文件链接即打开可编辑的原文件，无法打开原文件时仍显示只读副本。
- 修复：在多根工作区手动添加文件或选区引用时，以当前会话的执行目录为准，目录外使用绝对路径。
- 修复：Windows 绝对路径引用统一使用大写盘符，其他路径字符的大小写保持不变。

### English

- Added: An option to open the editable original with a single click on a file link in a chat message, falling back to a read-only copy if the original cannot be opened.
- Fixed: File and selection references added manually in multi-root workspaces are relative to the active session's working directory, with absolute paths for files outside it.
- Fixed: Absolute Windows file references use uppercase drive letters without changing the case of any other path characters.

## 0.15.0（2026-11-26）

### 中文

- 新增：可自动附带编辑器选区或整文件引用（默认仅选区），发送前可预览或移除，且不修改草稿或影响斜杠命令。
- 新增：对话打开的普通只读副本支持自动和手动引用原文件，优先使用相对执行目录的路径，目录外使用绝对路径。
- 新增：按住 Alt（macOS 上为 Option）单击鲸鱼按钮可并排打开对话，普通单击仍在当前分组打开。
- 修复：发送前复核自动引用的目标会话和执行目录，避免在多根工作区切换时发出指向错误文件的引用；取消发送时保留原始草稿和附件。

### English

- Added: Automatically include editor selections or whole-file references (selections only by default), with a preview and a remove button, without changing drafts or slash commands.
- Added: Read-only copies opened from chat support automatic and manual references to the original file, using paths relative to the working directory when possible and absolute paths for files outside it.
- Added: Alt-click (Option-click on macOS) the whale button to open a chat beside the editor; a regular click still opens it in the current group.
- Fixed: Automatic references are rechecked against the target session and working directory before sending, preventing wrong-file references when switching roots and preserving the original draft and attachments if the send is canceled.

## 0.14.0（2026-11-20）

### 中文

- 新增：空会话可切换工作区根目录，也可选择工作区外的本机目录，各聊天窗口互不影响。
- 新增：多根工作区的历史列表可独立筛选当前目录、单个根目录或全部根目录，无需切换聊天的工作目录。
- 新增：可设置输入工具栏在空间不足时的保留优先级，并选择显示会话累计 Token 用量；悬停可查看精确的上下文用量和容量。
- 新增：模型选择器支持搜索，打开时自动聚焦搜索框。
- 改进：聊天标题栏更清楚地标识当前执行目录。
- 改进：聊天标签与扩展宿主失联时，会提示重载窗口，并保留已加载的轨迹和未发送草稿。

### English

- Added: Empty chats can switch workspace roots or select a local folder outside the workspace without affecting other chat views.
- Added: In multi-root workspaces, history can be filtered to the current directory, one root, or all roots without changing the chat's working directory.
- Added: Set which composer toolbar items are kept when space is limited and optionally show the session's total token usage; hover to see exact context usage and capacity.
- Added: The model picker supports search and focuses the search box when opened.
- Improved: The chat header labels the current execution directory more clearly.
- Improved: When a chat tab loses contact with the extension host, it offers to reload the window while keeping the loaded trajectory and unsent draft available.

## 0.13.3（2026-11-14）

### 中文

- 修复：内部后台退出后，手动连接不再因残留状态持续等待。
- 修复：取消连接、停止连接、切换目标或退出窗口后，未完成的连接操作不再意外启动或重新接入内部后台。

### English

- Fixed: Manually reconnecting after the internal background service exits no longer waits indefinitely on stale state.
- Fixed: Pending connection operations no longer unexpectedly start or reconnect to the internal background service after cancellation, disconnection, switching targets, or closing the window.

## 0.13.2（2026-11-12）

### 中文

- 改进：对齐 DSH 0.2.2-rc.2 的子代理消息发送、停止与列表展示，并保留旧版兼容。
- 修复：团队模式事件不再触发未知事件提示。

### English

- Improved: Subagent messaging, stopping, and list display align with DSH 0.2.2-rc.2 while retaining compatibility with older versions.
- Fixed: Team mode events no longer trigger unknown-event warnings.

## 0.13.1（2026-11-06）

### 中文

- 改进：自动化任务卡片与操作区布局更清晰，倒计时实时刷新，创建成功后自动收起编辑卡片。
- 修复：一次性任务不再被误判为已修改，删除、暂停与立即运行操作恢复可用。
- 改进：对齐 DSH 0.2.2-rc.1 的自动化规则校验、工作目录选择与目标续跑授权状态，重连后不再沿用旧连接的授权结果。
- 修复：问卷记录始终默认收起，展开后的逐题浏览仍遵循当前显示设置。
- 修复：重连后的消息回显与待发队列交接更可靠，避免将已受理的消息误判为发送失败。
- 改进：轨迹面板对齐 DSH 0.2.2-rc.1 的工具结果、请求状态与计时展示，并支持实时查看结果。
- 修复：切换连接后清除轨迹面板的旧选择，重新选中即可观察新连接的结果，压缩后的助手用时不再计入压缩耗时。
- 改进：对齐 DSH 0.2.2-rc.1 的 Markdown 路径链接、代码着色与终端状态展示。

### English

- Improved: Automation task cards and controls have a clearer layout, countdowns update live, and the creation card closes automatically after success.
- Fixed: One-time tasks are no longer incorrectly marked as modified, restoring deletion, pause, and run-now actions.
- Improved: Automation rule validation, working-directory selection, and goal continuation authorization align with DSH 0.2.2-rc.1, without reusing authorization results from an old connection.
- Fixed: Questionnaire records always start collapsed, while per-question browsing after expansion still follows the current display setting.
- Fixed: Message echoes and queued submissions are handed over more reliably after reconnection, avoiding false send failures for accepted messages.
- Improved: The trajectory panel aligns tool results, request states, and timing with DSH 0.2.2-rc.1 and supports live result viewing.
- Fixed: Switching connections clears the trajectory panel's old selection so reselecting can observe results on the new connection, and assistant durations after compaction no longer include compaction time.
- Improved: Markdown path links, syntax highlighting, and terminal status display align with DSH 0.2.2-rc.1.

## 0.13.0（2026-11-06）

### 中文

- 新增：自动化任务支持创建、编辑投递目标与工作目录、暂停恢复和立即运行，并提供本会话与全部任务视图。
- 改进：自动化任务管理对齐 DSH 0.2.2-rc.1，编辑冲突、执行占用、归档目标与投递间隔均有明确提示。
- 改进：已答问卷记录遵循当前一次显示题数，超出时可逐题浏览，并保留手动展开状态与整份复制能力。
- 修复：不带目录的文件名行号链接可正常打开，切换会话或连接后重新读取自动化任务投递限制。

### English

- Added: Automation tasks support creation, editing delivery targets and working directories, pausing and resuming, and running immediately, with views for this session and all tasks.
- Improved: Automation management aligns with DSH 0.2.2-rc.1, with clear feedback for edit conflicts, active executions, archived targets, and delivery intervals.
- Improved: Answered questionnaires follow the current question display limit, support per-question browsing when needed, and preserve manual expansion and copying the full questionnaire.
- Fixed: Bare filenames with line-number suffixes open correctly, and automation delivery limits are read again after switching sessions or connections.

## 0.12.3（2026-11-05）

### 中文

- 改进：对齐 DSH 0.2.2-rc.1，适配批量状态更新及新版自动化任务目录、运行记录、规则修改和删除，并保留旧版兼容。
- 新增：自动化任务支持查看与编辑 RRULE 规则，并区分暂停与结束状态。
- 改进：正文相对文件链接与图片跟随当前执行目录，文件链接支持行列后缀与 UNC 路径，无效行号不再阻止打开文件。
- 改进：复制按钮与相邻标题同行，问卷记录按提交批次决定默认展开。

### English

- Improved: Aligned with DSH 0.2.2-rc.1, including batched state updates and the new automation catalog, history, rule editing, and deletion, while retaining compatibility with older versions.
- Added: Automation tasks support viewing and editing RRULE rules and distinguish paused from ended states.
- Improved: Relative file links and images in messages follow the current execution directory; file links support line/column suffixes and UNC paths, and invalid line numbers no longer block opening a file.
- Improved: Copy buttons share a row with adjacent headings, and questionnaire records expand by submission batch.

## 0.12.2（2026-11-03）

### 中文

- 改进：按住 Alt 单击文件入口时不再按连接类型拒绝真实文件；本机同路径文件存在且内容一致即可编辑，内容不一致、缺失或超过 8 MiB 无法校验时回退只读。
- 改进：真实文件回退提示改为说明本机文件缺失、内容不一致或无法校验，不再笼统归因于执行世界不在本机。

### English

- Improved: Alt-clicking a file entry no longer refuses the editable real file based on the connection type; a local file at the same path opens for editing when its content matches, while a missing, different, or unverifiable file above 8 MiB falls back to read-only.
- Improved: The real-file fallback notice now explains that the local file is missing, different, or could not be verified instead of broadly blaming a remote execution world.

## 0.12.1（2026-11-02）

### 中文

- 修复：公式紧邻中文等非拉丁文字时不再回退成原文，排版与官方实现一致。
- 改进：代码着色改用官方高亮与语言映射，JS / JSX 按 TypeScript 语法着色，`.env`、`.toml`、`.vue` 等文件路径也能识别语言；着色逐字符保留原文，含孤立回车符的内容不再整块回退。
- 新增：全部复制入口统一为一枚图标按钮，点击后只把图标换成对勾；回答末尾的复制只复制该段正文，中间正文不再各挂按钮，用户消息仍可整条复制。
- 新增：思考、注入、技能正文、命令、提示、未知块、审批卡、待答问卷、待审计划、已答记录、diff、工具输入与输出、写入预览都能复制。
- 改进：轮尾时刻在非当日补上日期，非当年补上年份。
- 改进：终端卡命令行折行时，复制按钮与退出码和命令首行对齐。

### English

- Fixed: Math next to Chinese or other non-Latin text no longer falls back to its source and now matches the official layout.
- Improved: Syntax highlighting now uses the official highlighter and language map, so JS and JSX are highlighted as TypeScript and paths such as `.env`, `.toml` and `.vue` resolve to a language; highlighting preserves the source character by character, and content with lone carriage returns is no longer reverted as a whole.
- Added: Every copy entry is now a single icon button that switches to a check mark after clicking; the copy action at the end of a reply copies only that final body text, intermediate text no longer gets its own button, and user messages can still be copied whole.
- Added: Thinking, injected content, skill text, commands, prompts, unknown blocks, approval cards, pending questionnaires, plans awaiting review, answered records, diffs, tool input and output, and write previews can all be copied.
- Improved: Turn-end times include the date when not today and the year when not the current year.
- Improved: In terminal cards, the copy button and exit-code chip stay aligned with the command’s first line when it wraps.

## 0.12.0（2026-11-02）

### 中文

- 新增：正文改为整篇解析渲染，列表、引用与脚注里的代码与嵌套结构按原文完整呈现；原始 HTML 按文字显示，不再解析成富文本。
- 新增：回答结束后的正文代码、读取内容、写入与编辑预览、diff、脚本与 JSON 输出按语言着色，配色按浅色、深色与高对比主题分别适配。
- 新增：回答结束后的公式排版展示，支持 `$…$`、`$$…$$`、`\(…\)`、`\[…\]` 与 `math` 围栏；未闭合、超长或无效的公式显示原文，金额不会被误判为公式。
- 新增：write 工具行在参数生成过程中即可查看写入内容原文，并说明这只是参数预览、不代表文件已写入。
- 改进：图片结果并入工具输出的阅读框，与输出正文同框显示。
- 改进：读取、写入、编辑与技能节点悬停时给出两行提示，按住 Ctrl/Cmd 单击打开只读副本，按住 Alt 单击打开可编辑的真实文件。
- 改进：代码与工具内容的字号统一跟随扩展字号设置，不再随编辑器字号变化；各节点展开内容共用同一种阅读外框。
- 改进：移除代码块头部的「插入到当前编辑器」按钮，只保留复制。
- 改进：同一目录下的多个新会话标签共享同一条空会话，不再每个标签各占一条，也不再以「正在使用中」阻止删除。

### English

- Added: Message text is now parsed and rendered as a whole document, so code and nesting inside lists, blockquotes and footnotes are preserved; raw HTML is shown as text instead of rendering a limited rich-text subset.
- Added: After a turn ends, message code, read output, write and edit previews, diffs, scripts and JSON output are syntax-highlighted, with palettes adapted to light, dark and high-contrast themes.
- Added: Settled math is rendered, supporting `$…$`, `$$…$$`, `\(…\)`, `\[…\]` and `math` fences; unclosed, oversized or invalid math falls back to its source text, and amounts of money are not mistaken for formulas.
- Added: A write tool row shows the file content from its arguments while they are still streaming, labeled as an argument preview that does not confirm the file was saved.
- Improved: Image results now sit inside the tool output reading frame, sharing one frame with the output text.
- Improved: Hovering read, write, edit and skill rows gives two hints: hold Ctrl/Cmd to open a read-only copy and hold Alt to open the editable real file.
- Improved: Code and tool content now follow the extension font-size setting instead of the editor font size, and all expanded node content shares one reading frame.
- Improved: The “insert into the active editor” button is gone from code block headers; only copy remains.
- Improved: New session tabs in the same folder share one blank session instead of one per tab, and blank sessions are no longer blocked from deletion as “in use”.

## 0.11.7（2026-11-01）

### 中文

- 改进：问卷默认逐题展开，自定义回答输入框随内容增高，缩短内容后不再残留多余滚动条。
- 新增：文件入口支持按住 Alt/Option 单击打开可编辑的真实文件，仅在受控本机连接且文件校验通过时生效，否则回退只读预览并提示原因。
- 改进：精简本轮改动的悬停说明，减少重复信息。

### English

- Improved: Questionnaires now expand one question at a time by default, and custom-answer fields grow with their content without leaving unnecessary scrollbars after text is shortened.
- Added: Alt/Option-click on file entries opens the editable local file when a managed local connection and file validation permit it; otherwise, a read-only preview opens with an explanation.
- Improved: Shorter tooltips for the current turn’s changes reduce repeated information.

## 0.11.6（2026-10-29）

### 中文

- 修复：行内代码里的文件链接折行时，芯片不再错位，各行文字从同一起点排。
- 修复：正文中引用的本地图片在新版服务端上不再一律显示「加载失败」，可正常读取显示。

### English

- Fixed: File links inside inline code no longer misalign when they wrap; every line starts at the same position.
- Fixed: Local images referenced in message text are no longer always reported as failed to load on newer servers and now display normally.

## 0.11.5（2026-10-28）

### 中文

- 修复：对齐 DeepSeek Harness `0.2.2-alpha.2`，历史图片可正常显示与打开，并兼容旧版服务端及重连后的服务端升级或回滚。
- 修复：打开已有会话时与官方界面一致地恢复其后台运行状态，不再仅以只读方式跟随历史记录。
- 修复：停止或重启内部 DSH 时可靠送达操作请求，停止后不再自动接回正在退出的后台，也不影响当前外部连接或后来启动的新后台。
- 修复：连接和启动期间不再将正在退出的后台误判为可用，也不会重复启动后台或阻碍连接外部服务。
- 修复：文件路径带有前导相对路径标记时，仍可正确关联本轮改动并打开对应文件。

### English

- Fixed: Aligned with DeepSeek Harness `0.2.2-alpha.2` so historical images display and open correctly, while retaining compatibility with older servers and server upgrades or rollbacks after reconnection.
- Fixed: Opening an existing session now restores its background execution state as in the official interface, rather than only following its history in read-only mode.
- Fixed: Internal DSH stop and restart requests are delivered reliably, and stopping no longer reconnects to the exiting background service or disrupts the current external connection or a newly started background service.
- Fixed: Connecting or starting no longer treats an exiting background service as available, starts duplicate background services, or blocks connections to external services.
- Fixed: File paths with leading relative-path markers now match the current turn’s changes and open the corresponding files correctly.

## 0.11.4（2026-10-26）

- 新增：原图浮层支持滚轮缩放，向上滚放大、向下滚缩小，以光标所在位置为锚点；放大后可左键拖动查看，右键菜单里的「复原」一次性回到适配视口。
- 新增：可以只发附件、不写正文，与官方发送门一致。
- 改进：发出去的附件与正文并入同一枚气泡，文件项在上、图片在下；折叠只收正文，附件始终完整可见。
- 改进：文件与图片改由带认证的执行世界读取，相对引用按会话创建目录解析，正文里的本地图片不再受「必须在本机会话目录内」限制。
- 改进：图片是否按图片展示以 Host 报出的媒体类型为准，报了非图片类型就不再按扩展名兜底。
- 改进：文件路径统一按跨平台纯字符串判据比较，行内代码只有在本轮产物里唯一命中时才可点击；同一文件多次申报交付只保留最后一次。
- 改进：超过 20 行的代码块默认收起，短块保持展开，点过折展箭头后沿用你的选择。
- 改进：会话创建目录晚于终端卡到达时，补上终端卡的目录标签。
- 改进：运行状态里的「用时」与计时紧贴，不再夹一个空格。
- 修复：切换连接或会话后，正文与 HTML 块里的本地图片不再沿用上一条连接解析出的图，在途结果与已打开的原图浮层一并作废。
- 修复：图片加载失败的占位按范围隔离，切换之后不再被上一次的失败状态挡住。
- 修复：文件暂时取不到（权限或连接问题）时给中性提示，只有 Host 明确回答不存在才按删除处理。
- 修复：代码块收起态的渐隐不再吃掉左右描边。
- 修复：重载窗口或重新打开会话后，轮尾明细里的输出速度与首 token 用时不再消失，按会话记录还原成与重载前相同的数值。

## 0.11.3（2026-10-25）

- 新增：技能节点直接显示技能指令正文；读 / 写 / 编辑与技能节点可按住 `Ctrl/Cmd` 单击打开对应文件，读取节点定位到本次读取的起始行，行号后缀与路径一起显示可点提示；正文里的文件链接悬停显示完整路径、外链显示完整地址。
- 新增：HTML 文件（`.html` / `.htm` / `.xhtml` / `.shtml`）的文件链接按住 `Ctrl/Cmd` 单击改用系统浏览器打开，普通单击仍在编辑器里打开。
- 新增：文件芯片与改动卡片默认打开本轮 Agent 快照的对比，提交之后仍然看得到；悬停即提前取数，点击等待更短。
- 新增：运行状态改用官方鲸鱼尾动图，并显示本轮用时。
- 改进：子代理切换列表按各会话最近一条用户消息实时排序，打开时不再先按旧顺序排列再跳位。
- 改进：重启内部 DSH 时，发起窗口显示专用等待文案。
- 改进：轮尾与运行状态的用时格式对齐官方——秒不补零，满一小时显示「小时」。
- 修复：输入框折行处的光标不再比看得见的文字多走一格。
- 修复：发送后清空草稿，`/` 命令列表不再按旧查询重新弹出。
- 修复：完整命令或技能块内不再重新弹出补全，半截前缀仍然弹。
- 修复：正文里的外部链接一次点击只打开一次。
- 修复：代码块展开后的折叠箭头方向与其它正文折展一致，并补中英双语无障碍名。

## 0.11.2（2026-10-23）

- 新增：斜杠命令显示为链接，点击即在输入框打开命令补全菜单并列出匹配结果，不直接执行；技能命令可以打开它的指令文件。
- 改进：官方命令的说明随界面语言显示中文或英文，第三方命令与技能保留它们自己的描述。
- 改进：在会话正文里选中文字后按 Ctrl+C / Cmd+C 直接复制，跨行的空白与缩进原样保留；焦点在输入框等可编辑区域时仍是系统原生复制。
- 修复：被引号、括号、书名号或反引号等标点包住的命令（如 `(/plan)`、`【/plan】`）也能点开补全菜单；文件路径、网址、盘符与 `@` 引用里的斜杠不再被误认成命令。
- 修复：按回车选中一条命令之后，命令列表不再重新弹出。
- 修复：输入法组字时按 ESC 只取消候选，不再关掉补全列表或浮层，也不会停止正在生成的回复。
- 修复：草稿以换行结尾且长过输入框上限时，贴底滚动后看到的文字与光标、点击位置不再错开一行。

## 0.11.1（2026-10-21）

- 新增：子代理切换移到会话标题上，点击标题展开顶层会话与多层子代理树，可切换任意层级；标题后显示当前会话的子代理数。
- 改进：会话的执行目录移到标题右侧，显示目录名与所在路径，占满剩余宽度，与新建按钮保持固定间隔。
- 改进：问卷没答完就切走，半填的选项与自定义回答按会话留在内存里，切回来接着填。
- 修复：贴底后向上滚动不再被 40px 容差吸回，小步滚轮、拖动滚动条与中键自动滚动都能正常脱贴。
- 修复：子代理树里的条目不再只显示会话 ID，改用真实标题；运行状态与未读随子代理变化同步，读后消除。
- 修复：子代理运行圆点的光晕不再被计数容器裁掉。
- 修复：没有可用会话时，附件入口不再自行建会话或连后台，整批附件直接拒收并给出通知；文件还在上传或上传失败时不能发送。

## 0.11.0（2026-10-19）

- 新增：可以接入 DSH 桌面端**内置运行**的那套服务（对齐 DeepSeek Harness `0.2.1-rc.2` 的桌面端实现）——扩展自己找到它正在跑的端点，用同一份 DSH 主目录的凭据接上去，继续桌面端已经开着的会话；连接条上那颗按钮可以直接启动桌面端并接入，连的正是它时顶栏那颗按钮改成「打开 DSH 桌面端」。
- 新增：后台任务抽屉分成「自动化任务」与「后台任务」两个分区；自动化任务显示名称、启用状态、频率与下次运行（已过期的排在前面），展开可看最新 20 条执行记录（可继续往前翻），也可以按一次 / 固定间隔 / 每天 / 每周 / 自定义 cron 改运行时间，或两段式删除（消费 DeepSeek Harness `0.1.7-rc.2` 起的定时任务端点）。
- 新增：还有待执行的自动化任务时，顶栏那颗抽屉入口会亮起；真的有任务在跑时才呼吸，只是排着不闪。
- 新增：不便在会话里呈现、又需要知悉的信息进入顶部通知队列——红色表示影响会话执行的错误，黄色表示不阻断的问题，绿色表示重要变化；未确认的通知不自动消失，点「确认」才移入历史。「展开历史」与命令「DSH: 查看消息通知」打开通知抽屉，可逐条确认，确认同步到同一窗口的各个视图。
- 新增：历史抽屉的多选形态——抽屉顶部那颗开关点开才长出复选框与批量工具条，可全选并对选中项归档、恢复或删除（删除二次确认）；运行中的会话、当前会话与被别的窗口拿着的空会话不可选。
- 新增：`@` 补全能列出工作区外的路径——绝对路径直接作为列举根，裸 `@` 那一层多一行「上一层」，相对写法可以用 `..` 逐层往上（退到盘符根或共享根就停）；候选行悬停给出完整绝对路径，工作区外的引用同样可以直接点开。
- 新增：会话的执行目录决定 `@` 查询的基准，也显示在标题栏（没有打开文件夹时常显，打开文件夹时只在它与工作区不同时显示）；执行目录实时变化会有一条绿色通知。
- 改进：自动连接在扩展启动后只做一次，此后心跳、页面重载与设置改动都不再另起后台；使用途中的断线仍按原目标自动重连，只有明确停止或守护进程亲口告别才回到按钮态。
- 改进：`@` 列表在查询刷新期间整份留在屏上，内容只换一次；留屏期间键位与点击一并冻结，不再闪一下或误选上一层的行。
- 改进：空会话按会话窗口独占，不再被两个窗口共享；没被拿着的空会话照常出现在历史列表里，可归档、可删除，被拿着的锁住这两项。
- 改进：没有打开文件夹时，历史列表按窗口选定的目录收窄——还没选目录只列未分组的会话。
- 改进：模型弹层里模型列表独立滚动，思考强度常驻显示，不支持时隐藏。
- 改进：会话正文里以中文标点收尾的加粗不再把星号露出来（对齐官方渲染链的同一判据）。
- 修复：服务端受理了、这一轮却没有落盘的消息不再静默消失——按提交那一刻的位置显示成失败行；没有回显的那些会把正文与附件还原到原会话的输入框。
- 修复：工作区全量替换帧之后注册表与归档状态随之更新，不再停在旧值。
- 修复：引用补全的候选只属于当前查询，上一层的旧帧不再混进新一层的列表。
- 修复：「上一层」那一行按 Tab 与按 Enter 结果一致，都回上一层。
- 修复：内核新增的任务注册与结算等事件不再被当成「不认识的事件」逐条提示。

## 0.10.5（2026-10-14）

- 新增：输入框里的附件与消息里的文件附件单击即可在编辑器中打开，悬停显示原文件完整路径，不必再按住修饰键；本地原件路径会记住，重开 VS Code 之后历史消息里的文件附件照样打开磁盘上那个文件，原文件已不在了才改用暂存字节或内容副本兜底。
- 改进：粘贴进来的图片按会话内序号命名（中文「图1.png」、英文「image1.png」），不再一律叫 `image.png`，可以直接按「第 3 张图」说话；编号在同一会话里只增不回收，中途切换语言也接着往下排。
- 改进：粘贴截图不再等一次剪贴板命令的启动，图片直接按内容接取，一次粘多张时并发编码，芯片出现得更快。
- 改进：图片在接入时就按服务端的像素、单边尺寸、张数与单条消息图片总字节判断，连同草稿里已有的图片一起算；进不了内容块的图片改按文件上传并说明原因，不再等到发送之后才收到英文的超限报错。
- 改进：子代理目录按最新用户消息或最近一轮收尾的时间排序，两类消息同等对待；生成过程中的思考、工具调用与逐段正文不参与排序，目录不再在生成中反复重排。
- 改进：轨迹概述里正文块的复制与自动换行收进标题行，正文紧贴标题，不再看起来归到下一节。
- 修复：跟随分页的窗口里缺表头时，工具行不再一律显示「Schema 不可用」，按需向前回补调用时的工具目录。
- 修复：轮次目录条的刻线粗细不匀，字号调大后同一档位的刻线厚度一致。

## 0.10.4（2026-10-12）

- 改进：权限档位换成官方那套盾牌图标，只读、工作区写入、完全访问与自动审查四档在工具栏胶囊和权限列表里都能直接分辨。
- 改进：输入框里的会话引用只显示 `@标题`，不再显示发给服务端的原始写法；改过标题的引用按新标题重新匹配，按住 Ctrl / Cmd 单击仍可打开。
- 改进：轨迹账本不再显示每条记录前的编号，与官方轨迹视图一致。
- 修复：一次 ESC 只关掉当前最上面的那一层（依次为右键菜单、原图、会话历史或后台任务抽屉、查找条一类并列浮层）；停在轨迹整页或抽屉上时，这个键不再顺带中止正在生成的回复。
- 修复：任务清单每条前面的状态点与文字首行居中对齐，调大字号后不再偏上。

## 0.10.3（2026-10-11）

- 修复：右侧轮次目录条的刻线在鼠标移开之后留下一道很薄的灰色残影。
- 修复：键盘焦点落在轮次刻线上时，焦点环缺了右侧一竖；现在是一圈闭合的圆角环。

## 0.10.2（2026-10-11）

- 修复：子代理列表里的条目显示会话标题，此前一部分子代理只显示一串会话 ID，要进去看一眼才会变成标题、关掉列表再打开又变回 ID。
- 修复：子代理会话里生成过程中发出的消息落在它真实的时刻上，不再被移到本轮开头。
- 修复：`@` 引用列表按「这一段引用是否真能引用到内容」决定弹不弹——手打会话 ID 也会出候选，光标移进已经写好的引用（或从框外点回输入框）不再弹出用不上的列表。

## 0.10.1（2026-10-10）

- 改进：只发过一条消息的会话也显示右侧目录条，可以回到这条会话的开头；此前要发过两条以上才出现。

## 0.10.0（2026-10-10）

轨迹页按官方轨迹视图重做（对齐 DeepSeek Harness `0.2.0-rc.2` 的官方实现）：轮次与工具调用按官方同一套规则分组折叠，时间线提供四种模式并支持滚轮缩放、右键平移与点选区间，搜索带高亮与跳转，检查器分记录与请求两级（含用量与计时明细），系统提示词给出行级对照；从对话里的工具行可以直接跳进轨迹并定位到那次调用，记录与请求之间可双向跳转，记录很多时自动虚拟化。

- 新增：界面尺寸随字号等比缩放，字号调大后间距、内边距、圆角、图标、按钮与弹层一起放大，不再只有文字变大；目标条与轨迹页的字号也统一到聊天正文默认档。
- 新增：输入框工具栏在上下文容量右侧显示缓存命中率；悬停明细里的那一行与它是同一个数，构成明细的数字固定一位小数。
- 新增：`@` 引用可以直接点开——文件打开文件、目录在资源管理器里展开、会话在新标签页里打开；草稿里的引用平时呈蓝色，按住 Ctrl / Cmd 出现下划线与手型，按住 Ctrl / Cmd 单击打开。
- 新增：任务清单可以折叠，抬头整行可点、开合状态按会话记住；收起时优先留下最后一条进行中的条目（没有则留最后一条已完成），会话停止后进度点呈蓝色不再闪动。
- 新增：发送按钮随 Ctrl / Cmd 切换手势，按住时显示的是加速手势对应的那一条，点它也按当下的修饰键执行。
- 新增：模型与思考档位弹层打开时定位到当前选项，方向键可以移动高亮。
- 新增：没有打开文件夹时，会话标题栏在标题前显示这条会话自己的工作目录。
- 新增：输入队列里被截断的消息，悬停可以看到全文。
- 改进：`@` 候选列表只在「刚打出 `@`」与「正在目录里下钻」两种情况出现，把光标移进已经写好的引用或随手打的普通查询里不再弹出列表；目录内容超过服务器一次返回的上限时会补齐，鼠标扫过候选不再留下高亮残影。
- 改进：上下文占用圆环提为工具栏里最优先保留的一项，任何宽度下都显示。
- 改进：「在编辑器中打开」会话与点击会话引用不再每点一次多开一个编辑器分组；窗口本身就在编辑区时不再显示这个按钮。
- 修复：正文里用反斜杠写的 Windows 路径链接与图片不再被吞掉分隔符，此前点开报「找不到文件」、图片显示「图片加载失败」。
- 修复：发出去的 `@会话` 引用仍是可点开的会话引用，不再被当成同名文件。
- 修复：模型只回推理签名、没有思考正文时留下的空块，不再显示成一条条「未知内容块」。
- 修复：服务端报错收尾的一轮不再卡在「生成中」，发送失败也不再错乱会话的运行状态与未读标记。
- 修复：子代理列表如实显示生成中 / 已完成 / 已读，此前部分状态会丢。
- 修复：排队消息取回重编时，附件能完整还原才取回，还原不了就原样留在队列里并说明原因；等待期间切换会话不再把内容写进另一个会话的输入框。
- 修复：没有打开文件夹时，历史列表按各会话自己的工作目录隔离，不同目录的会话不再混在一起。
- 修复：空白页可以重新选择工作目录，选完立刻绑到新目录，不再被上一次的选择挡住。
- 修复：内置 agent 预设的说明与官方 Web 逐字一致。
- 修复：子代理会话与完整输入区之间来回切换后，输入框工具栏不再按旧宽度排版。

## 0.9.13（2026-10-03）

- 修复：回复正文里引用的本地图片（agent 给出的截图、图表）不再显示「图片加载失败」，只要文件还在就能看到。
- 修复：按预设**在界面上显示的名字**填写设置也能生效；此前只认内部 id，填名字会报找不到预设、会话整条建不出来。
- 改进：正文里的图片按缩略图尺寸显示，超出的等比缩小，要看原图点开即可；此前一张竖长的截图会把整个会话窗口占满。
- 改进：节点展开后的内容统一收进一张卡片（边框、底色与缩进都对齐到节点名下），不再看起来和正文同级；问卷记录与工具返回的图片都在卡片里。

## 0.9.12（2026-10-01）

- 修复：点「新建对话」之后发出的第一条消息不会再偶尔落进上一个对话里。
- 改进：新建对话页上选定的模型、权限与预设现在属于这条新会话本身，点「新建对话」不会再把它们弹回默认值；打开聊天窗口时就会准备好一条新会话，还没有开始对话的会话不出现在历史列表里。
- 改进：新建对话页显示的工作目录统一使用大写盘符。

## 0.9.11（2026-10-01）

- 新增：会话列表里的每一行都能复制会话 ID，当前会话同样可以。
- 修复：以反斜杠分隔的 Windows 绝对路径写的文件链接现在能打开；0.9.8 修好的是正斜杠写法，反斜杠写法此前点击毫无反应，悬停也只是文本光标。

## 0.9.10（2026-10-01）

- 修复：回复末尾显示的是回答**完成**的时刻（此前显示开始处理的时刻），长回答下不会再出现「刚说完却标着半小时前」。
- 改进：外部服务地址的默认值改为本机的 `http://127.0.0.1:3080`——本机跑着 `dsh web` 时开箱即可连上，不用先手填地址，连接外部服务的按钮也不再因为「没填地址」而置灰。

## 0.9.9（2026-09-28）

- 修复：回复正文不再因为鼠标悬停而暂停刷新（0.9.8 误引入的行为，已移除）；生成中的内容恢复持续滚动显示。

## 0.9.8（2026-09-28）

- 新增：会话内可以用 Ctrl+F 查找文字，支持高亮、计数与上下跳转。
- 修复：回复里的文件链接在生成期间也能点开了——此前生成中点击经常没反应，要等生成结束。
- 修复：以绝对路径写法的文件链接现在能打开文件，此前点击毫无反应。
- 修复：离开正在生成的会话后，会话列表里不再错误地残留未读标记。

## 0.9.7（2026-09-26）

- 新增：DSH 开启自动授权审查时，权限列表里会多出一档 Auto review；启用前会弹官方警告并要求确认。
- 改进：审批卡答完（允许 / 拒绝 / 撤回）之后整段消失，不再留在会话记录里。
- 改进：改动文件卡片的标题栏可以展开收起并带箭头指示，且不再自动展开第一个文件。
- 修复：图片加载失败时，会在降级文案后面列出是哪一张（本地引用给路径、外链给原样网址）。

## 0.9.6（2026-09-25）

- 新增：消息发出后立即显示在对话里，不再等服务器确认；发送失败的消息会留在原地并说明原因，重发不用重新输入。
- 修复：输入区的几处小问题——命令菜单的提示更准确、提示栏改为常驻不再闪没、鼠标悬停时不再抢走键盘高亮、排队中的消息能看出带了附件。
- 修复：输入 `/` 调用技能时，按下发送立即回显调用记录，不再等一轮往返。
- 改进：输入 `@` 选择文件时切换目录更快，快速连续输入不再显示过时的候选列表。

## 0.9.5（2026-09-24）

对齐 DeepSeek Harness `0.1.7-rc.2`：该版把「新建会话用哪个 agent 预设」的开关从服务端挪到了客户端，不跟上会让新建页的预设选择入口整个消失。

- 修复：升级到该版本后，新建会话页的 agent 预设选择入口不再消失；服务端不再表态时按允许处理，你在 DSH 那边关掉「代码工作工具」开关时它仍会隐藏。
- 改进：审批提示优先显示当前界面语言的说明，此前在部分场景（例如自动评审拒绝）只显示英文原文。

## 0.9.4（2026-09-24）

- 新增：后台任务可以点开看实时输出——正在跑的任务能看到输出持续追加，已经跑完的任务也能回看服务端还留着的输出；输出开头被丢掉或读取中断时会说明原因，输出再长也只在自己的框里滚动，不会把面板撑长。
- 新增：后台任务面板里，正在运行的任务可以就地停止（点两下确认：第一下亮出「确认停止」，几秒不确认自动退回）。
- 子代理导航重做：入口移到会话标题右侧，点开是本次会话的子代理清单，可以直接切进某个子代理的对话；在子代理页能看出自己在哪一层，可以切回主会话或同级的其它子代理。可继续的子代理能接着对话，一次性的子代理输入区显示为只读说明。
- 后台任务面板不再混入子代理派发的记录（子代理有自己的入口）。
- 修复：点「新建对话」之后、还没发第一条消息时，输入 `/` 或 `@` 什么都不弹；现在会按需把会话准备好再给出目录，没选工作目录时会说明原因。
- 修复：答过的问卷在重载 VS Code 后整个消失，只剩一条参数与答案是原始数据的工具记录；现在问句与答案合成一张记录卡，重载后仍在。
- 修复：历史列表里的未读蓝色标题不再被别处跑完的会话点亮——只有你离开时它还在生成、之后它自己跑完了，才算未读。

## 0.9.3（2026-09-23）

对齐 DeepSeek Harness `0.1.7-rc.1`：新版把消息来源、工具结果消息与后台任务通道都改了形状，
不跟上就会「发出去没反应、面板不动」。

- 修复：升级到该版本后，后台任务列表不再刷新（任务改由另一条通道下发，面板现在跟着它走）。
- 修复：升级后子代理列表取不到（旧接口已被移除），现在由会话目录与实时状态提供。
- 修复：升级后工具结果里的图片显示不出来，轨迹里工具失败也可能不标红。
- 修复：升级后「自动载入」节点的来源标签退化成技术标识（记忆、项目指令、技能目录等）。
- 修复：升级后工具条与新建页的预设名在中文界面里显示成英文。
- 修复：升级后同一会话偶尔弹出「不认识的事件」提示（新版新增的工具目录事件已登记）。
- 新增：会话正文里的文件链接可以直接点开——带行号的链接会一起定位到那一行，正文里提到的本轮文件同样成为可点的入口，网页类外链交给系统浏览器打开。
- 修复：正文里的文件链接不再动不动提示「文件已删除」；确实找不到时给出按会话工作目录解析出的路径，链接目标里多带的 `:行号` 也能识别。
- 修复：发出消息后，输入框里的文字有时会先消失、又闪回一下才真正清空。
- 修复：消息没有真的发出去时（取消选择工作目录、连接不可用、发送失败），刚写的内容会回到输入框，不再凭空消失。

## 0.9.2（2026-09-23）

- 会话正文的右键菜单改为「复制 / 引用」：选中一段文字后可以把它作为引用块放进输入框，接着写自己的话。
- 图片的右键菜单改为「复制 / 保存」：复制的是图片本身，直接粘到别的程序就能用；保存时自己选路径。
- 界面各处那个只有「剪切 / 复制 / 粘贴」的右键菜单收掉了：只有右键点在自己选中的文字上、或在输入框里才出现。

## 0.9.1（2026-09-23）

- 新会话页一次定好这次会话怎么起：工作目录、agent 预设、权限、模型与思考强度；没打开文件夹时工作目录显示「未选择工作区」，点它可以挑一个。
- 会话改为**发第一条消息时才建**：点「新建对话」只回到空态，不再留下没人用过的空记录。
- 会话开始后，输入框工具栏显示当前会话用的 agent 预设名。
- 工具栏更精简：权限与模型按钮去掉下箭头；模型名放得下时不再被截断，更宽裕时显示「提供商 / 模型名」。
- 历史会话列表里，正在生成或生成完还没看过的会话，标题显示蓝色，打开即恢复。
- 子代理列表与状态实时更新：一建立就出现，点开能看它的会话记录，运行状态一眼可见。
- 修复：子代理面板偶尔显示成「当前会话没有子代理」，点开子代理也看不到内容。
- 修复：新会话页的模型显示成 id、思考强度档不出现，以及工作目录与预设两行的图标偏上。
- 修复：生成中离开会话再回来会显示成空闲，此时发出的消息被排进队列。
- 修复：模型按钮的悬停提示是「思考深度」，现在显示「选择模型」。

## 0.9.0（2026-09-21）

- **生成中也能加载更早的历史**（此前生成期间按钮是灰的）。
- 空输入框的占位文案改为「发消息或创建任务，/ 调用指令，@ 文件或对话」。
- 修复：重载 VS Code 后，编辑区标签与恢复出来的会话对不上；标签现在显示会话标题。
- 修复：生成中离开会话再回来，思考节点分裂成两条。
- 修复：思考 / 正文节点从「生成中」转为「已完成」时被重挂，手动展开的节点会自己收回去。
- 工具结果里的图片改为展开才渲染，收起时不再占位。
- 修复：拖放或粘贴进来的文件附件上传成功却不进 prompt。
- 新增：会话页任意位置 `Ctrl+V`，剪贴板里的图片与文件直接进附件栏；目录按 `@目录/` 插入正文。
- 展开的节点：还在跑的贴底、已结束的置顶；上滑即脱跟随，滑回底部恢复。
- 「加载更早的历史」改为按需两档：按钮点一次取一页；点轮次横条上未加载的刻点会先取回那一轮再跳过去。
- 轮次结束后，助手消息尾部显示本轮改动文件卡片（文件数、`+a −d` 合计与逐文件明细）。
- 待答问卷卡新增「放弃整组问题」。
- 子代理面板：跑完的子代理读作「已完成」而不是「未运行」；点进去可看它的会话记录；分支会话与普通会话同级显示；有子代理或后台任务在跑时入口会亮起。
- 客户端不认识的事件会写进「DSH Chat」输出通道，一闪而过的提示从此可追溯。
- 配置项 `dshChat.autoConnect` 改动即时生效，不再提示重载窗口。

## 0.8.2（2026-09-19）

连接机制定型为「内部 DSH 优先、外部 DSH 备用」，并修掉三处「点了没反应」。

- 启动后自动选一次连接目标且不再改：内部守护进程在跑就接内部，否则 `dshChat.url` 可达就接外部，都没有就拉起一套内部。
- 配置项 `dshChat.autoStart` 改名 `dshChat.autoConnect`（关掉 = 启动后完全不自动连）；旧键不兼容。
- 连接条按钮改为「启动内部 DSH」/「连接内部 DSH」/「连接外部 DSH」/「重启内部 DSH」；命令面板同步新增连接内部 / 外部 DSH 两个命令。
- 连接类失败一直重试；启动类与认证类失败不重试，退回按钮态并显示原因。
- 修复：切到外部后内部 DSH 仍被反复拉起。
- 修复：点「停止连接」停不下来；停止后不再占用内部后台。
- 修复：「停止连接」之后点「重启内部 DSH」会假报「已重启」。

## 0.8.1（2026-09-18）

- 新增右侧轮次横条：点刻度跳到该轮，悬停给出预览；会话区太窄时自动撤掉。
- 修复：只发一条消息时，横条上不再冒出「第 0 轮」。

## 0.8.0（2026-09-18）

- 会话窗口里恢复显示待发消息列表。
- 图片在会话里直接可见：发出的图片显示缩略图、agent 交付与生成的图片画成图、正文引用的本地与外链图片按原样渲染、工具结果里的图片画在工具行下方；点任意图片看原图，`Esc` 关闭且不会中止正在生成的一轮。
- 本地图片解析失败不再静默：提示「图片加载失败」并带上原始路径。
- 修复：多行草稿每敲一个字，会话页底部就抖一下。
- 修复：生成中会突然不再贴底。现在只有主动上滑才停止跟随，脱贴时出现「回到最新」胶囊。
- 新增配置项 `dshChat.turnProcessThreshold`：过程折叠阈值，默认 5；`0` = 永不折叠，`1–2` = 永远折叠；改完即时生效。
- 轮级过程折叠只折起最后那段回答之前的内容，最后那段始终留在流里。
- 工具行改为按语义显示卡片（读取、搜索、终端、网页搜索、代码执行、待办清单…），展开体分输入 / 输出两段，折叠行右侧显示 `+N -M`，路径可直接点击；写入类节点固定单栏，命令行节点不再出现两层滚动条。
- 复制反馈调整：不再弹「已复制」提示条，改由按钮自己短暂换文案；生成过程中轮尾操作行整体不显示。
- 修复：切会话或重载窗口后问卷丢失、agent 卡在问卷步骤；问卷卡限高可内部滚动；问卷 / 审批卡在多窗口下只出一张。
- 问卷的「自定义回答」是多行输入框：`Enter` 换行、`Ctrl/Cmd+Enter` 提交；改选别的选项不清空已写内容；答完的问卷能复看当时选了什么。
- 计划模式下模型提交计划时显示审阅卡，包含完整计划正文。
- 轨迹页打开时占满整个会话窗口，切回会话时已填写的选择保留；支持滚轮缩放、右键平移、双击复位。
- 展开工具行、思考行等节点时不再把内容向上挤：默认停在内容顶部，展开时暂停自动贴底。
- 把文件拖进会话页面任意位置都能作为附件上传；拖拽期间整页提示「松开即添加」。VS Code 主窗口仍可能拦截拖放，按住 `Shift` 可放行。
- 顶部齿轮改为「在浏览器中打开 DSH Web」，用系统默认浏览器打开官方 Web 首页。
- 历史会话列表跟随当前工作区，没有打开文件夹时只显示「未分组」；修掉「切到 B 会话，重启后又回到 A」。
- `@` 引用补上「对话」组；编辑器选区与资源管理器右键添加都改为插入 `@文件#L12-L40` / `@目录/` 形式的引用。
- 历史加载改为一次取回全部（按钮文案「加载全部历史」）。
- 用户消息超过 5 行默认收缩；每轮的复制 / 分支 / 用时不再需要悬停才出现。
- 后台任务面板不再把正在停止 / 已取消的任务显示成运行中，在跑的任务恒排最前。
- dsh 崩溃后会被自动重新拉起；守护进程的内部错误会写进输出通道。
- 「停止连接」在正在连接时也能点；「尝试重连」改名「尝试连接」；「查看日志」恒显。
- 删除配置项 `dshChat.startTimeoutSec` 与 `dshChat.openPanelOnStartup`：不再每 90 秒冒一次假的「启动超时」；编辑框下方的速度改为平均输出速度。
- 编辑器标题栏新增「在本分组新建对话窗口」。
- 修复一批问题：切会话后「加载更早」卡死、工具结果行停在「运行中」、提示条不消失、按 `Esc` 连带中止生成、子代理面板跨会话不刷新、Diff 页签固定英文、一轮结束后抢焦点。
- `dshChat.command` 与 `dshChat.url` 不再允许被工作区设置覆盖（需改到用户设置）。
- 扩展的运行时数据目录迁到 `~/.dsh/dsh-chat-vscode`，旧目录不再被读取。
- 界面语言不再等到连接完成后才生效。
- 已知限制：子代理转录面板里的图片仍不显示。

## 0.7.0（2026-09-14）

- 后台 dsh 改由独立守护进程托管：重载窗口、打开文件夹、装扩展都不再打断后台，关闭 VS Code 也不再留下连不上的残留后台。
- 全部窗口关闭或崩溃后，后台在 `dshChat.supervisorIdleSec`（新增配置项，默认 10 秒）内保留，超时才连同 dsh 一起退出。
- 多窗口共用一个后台，不再弹出「输入令牌」；崩溃或未正常关闭留下的后台，下次激活会被接管。
- 关闭 `dshChat.autoStart` 后不再自行拉起后台，只显示「启动服务器」按钮；显式动作不受该配置限制。
- 连接条按状态给按钮：未启动显示「启动服务器」，连接中显示「停止连接」，连不上时给原因与「尝试重连 / 重启服务器 / 查看日志」；连接失败会一直重试。
- 新增命令「DSH: 停止服务器」；「重启服务器」改为请后台重起 dsh。
- 编辑器右键加进来的代码引用带行号（如 `src/config.ts:12-40`），发给模型的内容里也写明行范围。
- 跟随窗口只带最近 60 条消息，滚到顶部附近会自动加载更早的历史；手动按钮保留。
- 问卷题数超过 `dshChat.questionBatch`（新增配置项，默认 3，`0` = 始终一次展开）时改成一次一道；答完的问卷默认收缩成一行，可点开复看。
- 重开工作区时，各对话窗口各自接回上次的会话；不往项目目录写文件。
- 新增 markdown 脚注支持：`[^label]` 渲染为上标编号，定义收进文末脚注区。
- `/` 与 `@` 候选列表随键盘上下键滚动到可见范围。
- 自动加载更早的历史时，旧轮次一出现就是折叠好的最终态。
- 插件注入、项目指令、技能目录、运行时上下文等条目折进轮级过程按钮，标题统一为「上下文注入 / 跨会话召回 / 系统提示词」。
- 底部工具栏按实测宽度取舍：权限、模型、发送始终显示，其次是思考强度、附件、tps、上下文环，最宽裕时才显示权限名与 `44K/128K` 这类精确数值。
- 新会话会记进工作区注册表，在 DSH Web 上按工作区分组（此前一律「未分组」；已建好的会话不追溯）。
- 轮尾「本轮改动」不再显示净效果为零的临时文件。
- 纯新增文件在默认 `git.untrackedChanges: "mixed"` 下也会标 `[新增]`。
- 目标条正文一行放得下时不再显示展开按钮；访问令牌输入框的说明改为「存下来的是 token 换来的会话 cookie」。
- 修复：连续工具调用时思考 / 正文与工具行的顺序错位。

## 0.6.0（2026-09-13）

- 第一次点击文件芯片就能看到 diff；轮尾的文件改动行改为本轮结束后才出现。
- 拖放文件到输入框能加附件，单文件上限 8 MB，超限 / 目录 / 读不出的项逐个明确提示；从资源管理器拖要先按住 `Shift`。
- 上传失败的芯片在悬停里给出真实原因，并可点击重试。
- 文件芯片的 `[新增]` 与删除线在重载窗口、多窗口下不再丢失；文件也不再被误判为「已删除」（只有明确报「找不到」才算）。
- 相对路径拿不到会话工作目录、按住修饰键点已删除芯片，两处以前点了没反应，现在都有提示。
- 待处理的审批卡 / 提问卡移到输入框上方常显，提问优先于审批。
- 认不出的内容块不再静默丢弃（显示一条「未知内容块」记录）；上下文条目按类型分述正文。
- markdown 改为官方口径的软换行：单个换行按空格处理。
- 工具行展开体分输入 / 输出两段，折叠行右侧显示 `+N -M`，行内文件路径可直接点击预览；代码块改为自动换行。
- 一轮结束后，答案之前的过程折成一枚「N 次工具调用 · M 条消息 · K 个 subagent」按钮，点开可原样铺回。
- 思考段默认折叠；轮尾新增「用时 X」胶囊，点开显示本轮总用时、输出速度与首 token 用时。
- markdown 任务列表的复选框恢复显示；用户消息也补上操作行。
- 目标条正文默认一行截断，可点展开看全文，并支持条内内联编辑。
- 助手消息里的图片块现在会显示出来。
- 已知限制：公式按纯文本显示、代码块不着色。

## 0.5.1

- 目标条可以正常清除，切换会话时不再残留；上一会话的上下文占用、速度、统计、token 用量、轮次大纲一并清空。
- 会话历史里能看到分支会话：按血缘缩进显示在源会话下，标题带「分支: 」前缀。
- 斜杠命令列表不再截断命令名。
- 读取节点的行号紧贴文件名显示。
- 同一个文件不再同时出现在「本轮文件改动」和「交付文件」两处。

## 0.5.0

### 破坏性变更

- 附件不再内联文件正文：图片走内容块，其余文件选中即上传，`@` 引用只在正文里放路径。

### 新增

- 分支：任意助手回复可「从这里分支」，以该轮为界开一个新会话，原会话不动（生成中禁用）。
- 目标条：显示当前目标的阶段与进度，可暂停 / 恢复 / 清除。
- 上下文占用环：显示百分比，60% 起转黄、90% 起转红，悬停看构成明细。
- 「加载更早的消息」：跟随窗口只带 60 条，更早的内容可往前翻页。
- 斜杠命令节点：命令折成一行可展开的记录。
- 模型重试提示；回答因 max-tokens 被截断时明确告知。
- `/` 菜单列出技能并标注「技能」。
- 设置项 `dshChat.language`（中 / 英 / 跟随 VS Code）与 `dshChat.fontSize`（小 / 中 / 大 / 跟随 VS Code），改完即时生效。

### 修复

- `/plan` 进出都走命令通道，退出改用 `/plan off`；手打的斜杠命令现在会执行。
- 目标面板与计划模式按钮恢复正确显示与响应。
- 交付文件可见；工具行状态点不再盖住图标，失败 / 已停止才画点。
- 终端退出码与信号中断从正文剥出并呈现，非零退出标记为失败。
- 工具结果里的图片、纯图片用户消息不再被丢弃；中止后未结算的工具行不再卡在「运行中」。
- 上下文占用率恢复正常刷新，压缩后会下降。
- 崩溃后重启服务器不再被残留锁卡住。

### 已知限制

- 停止语义与官方有一处刻意偏离：仍是「摘空队列 → 停止 → 等空闲 → 按原序重发」。
- `schedule`、`agentPreset`、`subagentTiming` 三个面板尚未提供。

## 0.4.1

- 修复思考与执行节点的状态指示；开启「减少动效」时不再漏掉其中一个。
- 残留进程清理修掉「拿不到命令行反而误杀」的缺陷。
- 「不认识的事件」告警只对真正未知的事件触发，已知但有意不渲染的事件不再刷噪音。

## 0.4.0

- 编辑类节点渲染结构化 diff（单栏 / 双栏，`dshChat.diffLayout`）。
- 自动载入的提示词（系统提示词 / 插件注入 / 项目指令 / 技能目录）作为节点可见。
- 队列「取回重新编辑」与 `ESC` 中止并发出队首。
- 通用文件入口：按内容分派内嵌或插入路径。

更早的版本见 git 历史与 `Releases/` 下的 vsix。
