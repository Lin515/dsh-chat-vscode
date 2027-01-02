# DSH Chat

![DSH Chat 在 VS Code 中 / DSH Chat in VS Code](docs/demo.png)

在 VS Code 中使用 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（`dsh`）的第三方前端。扩展自绘 webview，不嵌入官方网页；会话、模型与工具能力由 DSH 提供，数据语义与官方 Web UI 对齐。

[English](#english) | 简体中文

## 安装

先安装 DSH `npm i -g @deepseek-ai/dsh@latest` 或 [DSH 桌面端](https://www.deepseek.com/harness/) ，并按首次使用引导配置模型凭据。

扩展可从 [VSCode 扩展市场](https://marketplace.visualstudio.com/items?itemName=Lin515.dsh-chat) 直接安装，如需源码打包：

```bash
npm install
npm run package  # Releases/dsh-chat-<version>.vsix
```

扩展可连接三种 DSH：内部 DSH、外部 DSH 与 DSH 桌面端，分别由 `dshChat.command`、`dshChat.url`、`dshChat.desktopExecutable` 配置。三种目标可以同时保留，激活时按下方优先级选择；把对应配置留空可关闭该目标。使用 HTTPS 时可通过 `dshChat.internalCaFile` / `dshChat.externalCaFile` 分别为内部或外部连接额外信任 CA 证书。连接设置的修改生效方式见[配置](#配置)。

DSH 必须与 VS Code 扩展宿主运行在同一环境，同一绝对路径指向同一份文件。外部地址不限于回环地址，扩展不会检测两端是否同机。使用远端 DSH 时，请通过 Remote-SSH、WSL 或 Dev Containers 打开 DSH 所在环境。仅转发端口不能让 VS Code 访问远端工作区。

## 连接

开启 `dshChat.autoConnect` 时，扩展宿主每次激活只自动连接**一次**，按以下优先级选路：

| 优先级条件 | 行为 |
|---|---|
| 外部 DSH 已配置且可达 | 连接 `dshChat.url`；需要授权时输入启动 URL 的 `?token=` 值，也可用命令「DSH: 输入访问令牌」 |
| 内部 DSH 正在运行且可连接 | 连接扩展托管的内部 DSH，自动取得启动令牌 |
| DSH 桌面端的内置服务可接入 | 连接该服务，继续桌面端已有的会话 |
| 只有内部守护进程在运行，DSH 尚未就绪（例如正在启动或重启） | 选择已有的内部 DSH 并等待就绪，不另起一套 |
| 没有可接入的服务，内部 DSH 已配置 | 按 `dshChat.command` 启动内部 DSH |
| 内部 DSH 未配置，DSH 桌面端已配置 | 以 `dshChat.desktopExecutable` 启动桌面端 |

如果 `dshChat.url` 的主机和端口与内部 DSH 相同，且扩展确认监听服务由当前内部守护进程管理，该地址只作为内部 DSH 连接；内部服务退出、同一地址改由外部服务接管后，按外部连接处理（打开或刷新控制面板、修改地址、内部换代与显式连接外部或设置令牌前会重新核实归属）。重载窗口或打开第二个窗口时，扩展会复用内部服务并保持控制连接。

外部地址不可达时，扩展继续尝试下一项。如果检测到证书校验失败等明确的 TLS 错误，扩展会显示错误并停止，不切换目标，也不降级为明文 HTTP。没有可选目标时，只显示连接入口。

- `dshChat.url` 默认为 `http://127.0.0.1:3080`，与显式填写同一地址等效；留空关闭外部目标。
- 断线后只重连原目标，不会自动切换到后来可用的其他服务。仍有窗口使用内部 DSH 时，守护进程会在 DSH 意外退出后重启它。
- **只使用外部 DSH**：清空 `dshChat.command` 和 `dshChat.desktopExecutable`，填写 `dshChat.url`。外部不可达时不会启动内部 DSH 或桌面端，只保留连接入口。
- **只使用桌面端**：清空 `dshChat.command` 和 `dshChat.url`，配置 `dshChat.desktopExecutable`；否则可达的外部地址会优先于桌面端。
- 在内部 DSH 模式下，相同启动命令的 VS Code 窗口共用后台；最后一个窗口断开后，整套后台默认空闲 10 秒才退出。在此宽限期内重载不会中断后台。
- `dshChat.url` 填外部 DSH 服务的 HTTP(S) 根地址，例如 `http://127.0.0.1:3080`。不要粘贴登录链接或令牌。修改不会打断当前连接，在下一次连接外部 DSH 时生效。
- HTTPS 证书须由受信的 CA 签发。默认信任运行时内置的根证书以及扩展宿主系统证书库中的 CA（由 `dshChat.trustSystemCertificates` 控制，默认开启）；也可按目标额外信任 CA：内部 DSH 用 `dshChat.internalCaFile`，外部 DSH 用 `dshChat.externalCaFile`。两项都取扩展宿主上的绝对路径，指向 PEM 格式的 CA 证书（例如 mkcert 的 `rootCA.pem`，不是私钥），只增加对应目标的信任锚，服务器证书仍须与所连接的地址匹配；两项互不继承，留空不追加，修改后在下一次连接对应目标时生效，不打断当前连接。Remote-SSH 中，这些路径按远端扩展宿主解释，不要填本机路径。关闭 `dshChat.trustSystemCertificates` 后，不再并入系统证书库，只使用运行时内置根证书与启动环境已有的额外 CA。桌面端内置服务不使用这两项 CA 文件配置。
- 配置了额外 CA 的目标若实际以明文 HTTP 连接，在发送凭据之前会提示明文风险，默认取消，只有明确同意才继续本次连接；对同一端点的自动重试不再重复提示。不携带凭据的匿名探活可用。

### 内部 DSH 的启动、停止与重启

清空 `dshChat.command` 后，命令面板隐藏全部内部 DSH 命令。配置后，命令取决于本窗口与守护进程的连接状态：

| 状态 | 可用命令 |
|---|---|
| 守护进程未运行 | DSH: 启动内部 DSH |
| 守护进程已运行，本窗口尚未连接 | DSH: 连接内部 DSH |
| 本窗口已与守护进程建立控制连接 | DSH: 停止内部 DSH、DSH: 重启内部 DSH |

连接条的「停止连接」只断开本窗口。「停止内部 DSH」会关闭共享后台，其他使用它的窗口也会断开；「重启内部 DSH」保留守护进程，只重新启动 DSH。停止和重启必须使用已有的控制连接，连接条上的重启按钮也受此限制。「DSH 控制面板」提供同一组内部操作，并沿用上述控制连接条件；面板中的停止与重启始终先确认并说明共享影响，面板中的断开只影响当前窗口。

## DSH 桌面端

桌面端（Electron 应用）自己内置运行着一套 DSH 服务，扩展直接接入它，不另起第二套 `dsh web`。

- `dshChat.desktopExecutable` 指向桌面端可执行文件或应用包（机器作用域）；留空则整条支路关闭。macOS 也支持 `.app` 应用包路径；从 DMG 安装到 `/Applications` 或 `~/Applications` 后可只填应用名（`DeepSeek Harness` 或 `DeepSeek Harness.app`），其他目录请填写 `.app` 路径。两边必须用**同一个 DSH 主目录**，否则凭据会被拒。「DSH 控制面板」可启动、连接或打开桌面端；打开只启动或聚焦应用，不改变当前连接，扩展与面板都不会停止或重启桌面端。

## 配置

### 配置作用域与 Remote-SSH

`dshChat.autoConnect` 是 `window` 作用域，可按窗口设置；`dshChat.supervisorIdleSec` 与连接地址、启动命令、可执行文件、证书信任设置一样是 `machine` 作用域，禁止工作区覆盖。

在 Remote-SSH 窗口中，扩展运行在远端扩展宿主，DSH 也必须运行在该远端环境，相同路径指向同一份文件。请在对应主机的远程设置（例如「远程 [SSH: 主机]」）中配置 `dshChat.command`、`dshChat.url`、`dshChat.desktopExecutable`、`dshChat.supervisorIdleSec`、`dshChat.internalCaFile`、`dshChat.externalCaFile` 和 `dshChat.trustSystemCertificates`。命令在远端执行，外部地址从远端访问，默认 `http://127.0.0.1:3080` 也指远端主机的回环地址；`dshChat.desktopExecutable` 和两个 CA 文件路径按远端扩展宿主解释（macOS 应用名也在远端主机查找），系统证书库也取远端主机的，不能填本机路径。

### 启动与连接

| 键 | 默认 | 作用域 | 作用 |
|---|---|---|---|
| `dshChat.autoConnect` | `true` | `window` | 扩展宿主激活时自动连接一次；关闭后只探测并显示连接入口，显式操作仍可用。热改不触发连接 |
| `dshChat.command` | `dsh web --port 0 --no-open` | `machine` | 内部 DSH 的启动命令，原样执行，不追加参数；留空关闭内部 DSH |
| `dshChat.url` | `http://127.0.0.1:3080` | `machine` | 外部 DSH 的 HTTP(S) 直连根地址（不要填登录链接或令牌）；DSH 必须与 VS Code 扩展宿主运行在同一环境，如需使用远端 DSH 请通过 Remote-SSH 等扩展连接到 DSH 所在环境；留空关闭外部目标 |
| `dshChat.desktopExecutable` | 空 | `machine` | DSH 桌面端可执行文件或应用包：填写可执行文件路径，或 macOS 的 `.app` 包路径；应用位于 `/Applications` 或 `~/Applications` 时也可只填应用名。需与桌面端使用同一个 DSH 主目录（如果没有特别配置过 DSH 主目录，那么默认就是满足的）；留空关闭桌面端目标 |
| `dshChat.supervisorIdleSec` | `10` | `machine` | 无 VS Code 窗口保持与内部守护进程的控制连接后，整套后台的退出宽限期，5–600 秒 |

### 会话与输入

| 键 | 默认 | 作用 |
|---|---|---|
| `dshChat.agentPreset` | 空 | 新会话预设 id 或中英文显示名；空值使用服务端默认预设 |
| `dshChat.autoSelection` | `selection` | 发送时自动把编辑器选区附带为引用：`off` 关闭 / `selection` 仅引用选区 / `file` 无选区时引用整个文件 |

### 聊天界面

| 键 | 默认 | 作用 |
|---|---|---|
| `dshChat.diffLayout` | `auto` | 编辑 diff：窄单栏 / 宽双栏，或固定 `unified` / `split` |
| `dshChat.language` | `auto` | 聊天语言：跟随 VS Code，或 `zh-cn` / `en` |
| `dshChat.fontSize` | `0` | 整数 px；`0` 跟随 VS Code，非零值最小 8 px，基准为 13px。字体会直接使用设定值，整个界面会根据设定值与基准值的比例进行缩放。开启 VS Code 的 `editor.mouseWheelZoom` 后，可在聊天界面按住 Ctrl（macOS 为 Cmd）滚动滚轮，在 8～24 px 之间调整 |
| `dshChat.questionBatch` | `1` | 问卷一次展开的题数；超出时逐题作答，已答记录默认收起、点开后也逐题复看，`0` 始终显示全部 |

工具栏保留优先级与文件打开方式不通过设置项配置，统一在「DSH: 特殊配置」中管理，详见[特殊配置](#特殊配置)。

### 证书与信任

| 键 | 默认 | 作用域 | 作用 |
|---|---|---|---|
| `dshChat.internalCaFile` | 空 | `machine` | 仅为内部 DSH 额外信任的 PEM CA 证书的扩展宿主绝对路径；不填私钥；留空用默认信任；配置后明文 HTTP 连接须经确认 |
| `dshChat.externalCaFile` | 空 | `machine` | 仅为外部 DSH 额外信任的 PEM CA 证书的扩展宿主绝对路径；不填私钥；留空用默认信任；配置后明文 HTTP 连接须经确认 |
| `dshChat.trustSystemCertificates` | `true` | `machine` | 校验 HTTPS/WSS 服务器证书时，同时信任扩展宿主系统证书库中的 CA；关闭后只使用运行时内置的受信 CA 与对应目标配置的 CA 文件 |

### 修改何时生效

修改连接设置不要求重载窗口，也不打断当前连接、不自动启动、停止或切换目标。在设置页或「DSH 控制面板」中修改同一份配置效果相同；「待生效」表示本窗口中已修改、但对应服务尚未使用的设置。即使未连接或正在使用其他服务，也会显示标记。改回上次使用的值，或服务采用新值后，标记消失。

| 设置 | 生效时机 |
|---|---|
| `dshChat.autoConnect` | 只更新自动连接许可；不影响当前连接，下一次扩展宿主激活的自动连接才使用新值 |
| `dshChat.supervisorIdleSec` | 热读；下一次空闲判断使用新值，不重启后台 |
| `dshChat.command` | 下一次内部 DSH 启动 |
| `dshChat.url` | 下一次连接外部 DSH |
| `dshChat.desktopExecutable` | 下一次启动或连接 DSH 桌面端 |
| `dshChat.internalCaFile` / `dshChat.externalCaFile` / `dshChat.trustSystemCertificates` | 下一次连接对应目标 |

修改 `dshChat.command` 不会停止或替换正在运行 / 已连接的内部组；重启内部 DSH 仍重启当前组并沿用其原启动命令。要使用新命令，先断开本窗口的内部连接（只影响本窗口），待旧组停止或空闲退出后，再显式启动 / 连接内部 DSH。两个 CA 文件与 `dshChat.trustSystemCertificates` 只影响下一次连接内部或外部 DSH，桌面端内置服务不使用这些设置。

实际连接状态、配置值和本窗口能否操作服务分开显示：尚未生效的配置不会显示为已连接，也不能据此停止或重启内部 DSH。

## 使用

### 面板与会话

- 可在活动栏、辅助侧栏或编辑器中使用。命令「DSH: 在编辑器中打开对话」与活动栏头部按钮将对话开到已有编辑器分组；编辑器标题栏的鲸鱼按钮单击在**当前分组**新建会话窗口，按住 `Alt` 单击则在**代码区右侧并排**新建，代码与对话可同时查看

- 聊天页顶栏的「更多操作」菜单提供扩展设置、特殊配置、收藏、消息通知，最后一组依次为「在编辑器中打开」（仅辅助栏和侧栏会话显示，编辑区标签内不显示）、「DSH 控制面板」，以及「在浏览器中打开 DSH Web」或「打开 DSH 桌面端」（当前连接桌面端内置服务时）；编辑区标签内没有编辑器项，控制面板紧接在浏览器 / 桌面端入口上方。原先独立的「查看日志」「诊断信息」入口已移入控制面板，原命令仍保留。
- 将鼠标悬停在会话标题上可查看当前执行目录。如果创建目录不同，提示中会同时列出两个路径。会话另选了执行主机时，提示中还会列出主机 ID。
- **选择新会话的工作目录**：单击空白会话中的目录按钮，在 VS Code 中选择文件夹。已有工作区时，可切换到其他根目录或选择「选择其他文件夹…」。远程窗口或另选执行主机的会话只能使用已打开的工作区根，不能另选文件夹。
- 连接支持多目录的 DSH（自 `0.4.0-alpha.1` 起）后，打开「更多操作 → 工作区管理」。VS Code 只打开一个文件夹时直接编辑对应工作区；打开多个文件夹时只列出这些文件夹对应的工作区；未打开文件夹时列出全部 DSH 工作区。
- 在同一 VS Code 窗口中，「工作区管理」和「特殊配置」各自只打开一处。从编辑区、主侧栏或辅助栏再次打开同一面板，会跳转到原视图，保留当前草稿或页签。关闭后可在其他视图重新打开。
- **保存默认只更新 DSH**，移除目录不会删除文件。点击目录旁的 `+`，或在「添加文件夹」后确认同时加入 VS Code，都会标记为「保存后加入 VS Code」。点击 `×` 可撤回标记，不会移除 DSH 目录。即使没有其他改动，也只有保存成功后才会将标记的目录追加为当前 VS Code 工作区的根目录。
- 当 DSH 工作区包含当前窗口的 VS Code 根目录时，资源管理器会按该工作区的目录列表显示角标：列表第一项（主目录）为根工作区，显示「根」；其余目录为子工作区，显示「子」（英文界面为 R / C，悬停显示「根工作区」/「子工作区」完整说明）。同一目录既是某工作区主目录、又是另一工作区附加目录时按子工作区显示。归属只看 DSH 工作区是否包含该目录，不按磁盘目录结构推断；不属于任何 DSH 工作区的根目录不显示角标。仅当目录归属实际变化时更新角标，角标仅作装饰，根目录仍保持平铺。
- 仅在已连接 DSH、受信任的本机 VS Code 窗口中，且会话未另选执行主机时，才能在「工作区管理」中选择、定位或导入目录。
- 新会话目录旁的 `+N` 表示附加目录数。同一主目录对应多个工作区时，在目录菜单中明确选择。更改主目录决定新会话的起点，不迁移已有对话的执行目录；目录列表的修改会影响该工作区其他会话的后续轮次。
- 历史对话默认按当前会话的创建目录或新会话选定的目录筛选。多根工作区会自动选中对应的目录名，也可以查看其他根或全部根。VS Code 未打开文件夹且新会话未选目录时，历史对话显示所有可恢复的会话，归档会话仍单独列出。
- 在历史对话中输入关键词可立即筛选标题。扩展会将关键词发送到当前连接的 DSH 进行全文搜索，仅显示所选目录范围和归档状态下的会话及命中摘录。旧版服务端或未启用索引时仍可搜索标题。
- 会话另选执行主机时，扩展会显示主机 ID，但不支持打开、编辑或引用该主机上的文件，也不会尝试打开本机的同名文件。
- 可从会话具体节点分支，分支标题带「分支: 」前缀。
- 点击回答下方的书签图标即可收藏该回答，再点一次取消。有收藏时顶栏会出现书签按钮，点击后列出本对话的收藏，选择一条可跳回原文；也可从「更多操作 → 收藏」打开。历史对话列表会用小书签标出有收藏的对话。收藏只保存在本机 VS Code 中，删除对话时一并清除。
- 删除单条或多条对话时，请在 3 秒内再次点击原删除按钮确认。在支持永久删除的 DSH 上，删除对话也会删除关联的子代理和侧聊历史，以及向已删对话投递的定时任务。此操作无法撤销。若要保留历史，请使用归档。
- 有子代理时点击标题可展开顶层会话与多层子代理树，切换任意层级；标题后显示当前会话的子代理数，一次性子代理只读，可继续子代理支持续聊。
- 后台任务抽屉分两个分区：**自动化任务**（显示频率、下次运行与当前状态，可展开看执行记录）与**后台任务**（bash / pwsh 等，可展开看实时输出）。自动化任务支持手动创建（名称、指令、运行时间、投递目标）、修改名称 / 指令 / 目标 / 运行时间、暂停与恢复、立即运行（需确认：会向目标会话投递一次，可能消耗模型 token，且不改变原计划时刻）与删除，并可切换「本会话 / 全部任务」两种视图查看所有会话的任务。抽屉里有后台任务在跑、或还有待执行的自动化任务时，顶栏那颗入口按钮会亮起（有任务真的在跑时还会呼吸；只是排着时不闪）。
- 轨迹提供账本、时间线与详情检查器。
- 如需进行服务端设置，可通过「更多操作」菜单中的「在浏览器中打开 DSH Web」进入官方 Web UI；当前连的是桌面端内置服务时，菜单项为「打开 DSH 桌面端」（那套服务不向浏览器开放）。

### DSH 控制面板

从聊天页「更多操作 → DSH 控制面板」或命令面板的「DSH: 控制面板」打开。每个 VS Code 窗口只有一个控制面板编辑器标签页；再次打开会聚焦原标签，切换到聊天或其他编辑器不会关闭它。

- **当前连接与三张服务卡片**：总览只显示实际连接与地址，不把配置值当成已连接；连接中或已连接时可在此「断开此窗口」，只影响当前窗口，不请求后台停止。当前连接下方始终显示内部 DSH、外部 DSH、DSH 桌面端三张服务卡片，未配置时也显示为未配置。内部 DSH 卡片按本窗口与守护进程的关系提供启动并连接 / 连接 / 切换至此、停止、重启；停止、重启仅在本窗口已有内部控制连接时可用，并始终先确认、说明会断开其他共用窗口或中断任务。外部 DSH 卡片区分检测中、内部占用、不可达（可重试）、可用、需要认证、已连接；可用时可连接或切换至此，需要认证时以设置令牌为主操作，已连接时提供「断开此窗口」，「设置令牌」在可用、需要认证与已连接时都可操作；按新配置重新连接由待生效设置的快捷操作发起。桌面端卡片按状态提供启动并连接 / 连接 / 切换至此 / 打开，已连接时为「断开此窗口」并仍可打开；打开只启动或聚焦应用，扩展不停止或重启桌面端，打开桌面端也不改变当前连接。
- **共享设置**：面板与 VS Code 原生设置编辑同一份配置，包括 `autoConnect`、内部启动命令、外部地址、桌面端可执行文件、空闲退出时间、两个 CA 文件与系统证书信任。`autoConnect` 按窗口设置，其余为机器级设置（Remote-SSH 窗口中作用于远端主机）；面板不绕过已有作用域，机器级设置不会写入工作区。修改不重载窗口、不打断当前连接、不自动启动或切换，面板会标明待生效并提供相应快捷操作；具体生效时机见[修改何时生效](#修改何时生效)。面板中疑似凭据的设置文本以隐去标记显示，修改这类字段需重新填写完整值。 面板仅编辑单行启动命令，保存时去除首尾空白。已有多行命令请在 VS Code 原生设置中修改，保存其他字段不会覆盖它。
- **诊断、日志与刷新**：面板显示脱敏后的服务状态、实际地址、归属、进程、会合目录与日志尾部，可复制诊断、查看日志与手动刷新。打开、刷新与后台心跳只读取或复核状态，不会启动、切换或接管服务。「更多操作」中不再单列「查看日志」「诊断信息」；原命令仍保留，诊断命令会打开控制面板并聚焦诊断区。

### 消息通知

需要关注、又未在会话中明确呈现的信息会进入通知队列：红色表示影响会话执行的错误，黄色表示非阻断问题，绿色表示重要变化。顶部优先显示最新未确认项，必须点击「确认」才会移入历史，不会自动消失；确认只表示知悉。

通过「展开历史」、命令「DSH: 查看消息通知」或「更多操作」菜单中的「消息通知」打开通知抽屉。每个视图只显示当前会话与共享通知，确认会同步到同窗口的其他视图。未确认的同类通知合并计数，确认后再次发生会重新提醒。已确认历史最多保留 500 条，未确认通知不自动淘汰；通知仅保存在扩展宿主内存中，重开面板或切换会话不会清除，重载窗口或退出 VS Code 后清空。

### 特殊配置

在命令面板运行「DSH: 特殊配置」，或从「更多操作」菜单选择「特殊配置」，打开含两个页签的面板；面板会记住上次打开的页签：

- **工具栏保留优先级**：调整窄窗口优先保留哪些项目，不改变它们的左右位置。默认布局不变；如想让会话累计 **Token 用量** 紧挨上下文圆环，启用它并隐藏「上下文数值」。悬停于上下文圆环可查看精确的占用量与容量。
- **文件打开方式**：「单击时编辑文件」默认关闭，只影响清单外的文件。清单内可以按类型选择「每次询问」、在 VS Code 中打开「只读副本」或「编辑文件」、「打开所在文件夹」，以及适用类型的系统默认程序或其他程序（后者仅限本地 Windows）。「打开所在文件夹」在 DSH Host 的系统文件管理器中定位目标，不会启动文件。
- 在「添加或筛选文件类型」中输入 `.csv` 或 `csv` 可立即筛选，不区分大小写；按回车或单击「添加」可添加类型。空输入或只输入空格时，添加的是「无后缀」类型（也称「无扩展名文件」），同样检查重复，并始终置于列表顶部。所有类型（包括默认项）均可删除，删除会清除该类型的记忆；重新添加时使用该类型的默认方式。

两个页签可分别「恢复默认」。文件打开方式页签会关闭最上方的开关，清除自定义类型与记忆，恢复默认清单和方式：Office／WPS 文档、HTML、PDF、EPUB 与无后缀文件默认「每次询问」；`.exe`、`.dll`、`.so`、`.app`、`.dmg`、`.apk` 等常见二进制产物默认「打开所在文件夹」。常见二进制产物和无后缀文件都不允许使用系统默认程序或其他程序，即使把它们从清单移除也一样。

**同步与迁移**：升级后，新版新增的默认文件类型会自动显示；主动从清单移除的默认类型不会在以后的升级中自动加回。启用 VS Code 设置同步后，两项偏好随账户同步，包括「文件打开方式」页签最上方的「单击时编辑文件」开关。尚未保存文件偏好时，扩展会从旧版用户设置 `dshChat.fileOpenChoices` 一次性导入默认类型的有效选择；旧版用户设置 `dshChat.openRealFileOnClick` 的显式用户级值也会迁移一次。两项迁移都不读取工作区设置。当前环境不支持的选择会保留并标注，打开时暂按「每次询问」处理。「特殊配置」记住的上次页签只保存在本机界面存储，不参与设置同步。

**自定义类型的安全确认**：自定义类型通过 `Ctrl/Cmd` 或已记住的偏好请求系统默认程序时，需要先确认。在选择器中明确选择程序时不再重复确认。

### 输入、引用与附件

- `/` 打开命令与技能菜单；`@` 引用文件、目录或历史会话，写入 `@path`、`@dir/` 或 `@[标题](dsh-session:…)`，由模型自行读取，不占附件通道。文件候选来自当前会话与 VS Code 扩展宿主环境；会话另选执行主机时，该主机的文件操作不受支持。
- 目录行主体进入目录，右侧「整个目录」按钮引用目录；键盘用 Enter 引用、Tab 进入。已发送的引用可直接单击。草稿中，单击只定位光标；悬停可查看对应快捷键。文件引用遵循下方的单击与修饰键规则；按住 `Ctrl/Cmd` 或 `Alt`/`Option` 单击目录引用，直接以系统文件管理器打开。会话引用在新标签页打开，沿用编辑器分组规则。
- 先将焦点放在 VS Code 的文本编辑器里（不是聊天输入框），再按 `Alt+Shift+2`（macOS 上为 `Option+Shift+2`）。「添加文件或选区到对话」会在活动对话的草稿光标处插入 `@path#L12-L40`；未选中文字时插入整文件引用。引用按活动对话的执行目录折算，文件不在该目录下时使用绝对路径。
- 编辑器里选中内容后，输入框上方会出现**选区芯片**，显示将随消息发送的引用（如 `@path#Lx-Ly`）；悬停可看完整引用和原文预览。发送普通消息时只附带引用，收起芯片而不改动草稿；`/` 命令不附带引用。本机文件只有路径按字面位于活动会话的执行目录下时才自动附带。会话另选了执行主机时不附带本机编辑器选区。三档可选（`dshChat.autoSelection`）：`off` 关闭 / `selection` 仅引用选区（默认，只有光标不显示）/ `file` 无选区时引用整个文件。
- 对话打开的普通**只读副本**也支持芯片和手动添加，引用原始文件而不是编辑器中的副本。仅在产生它的连接仍有效、活动对话绑定同一会话时才可引用：优先使用相对执行目录的路径，不在目录内或目录未知时用可安全表示的绝对路径。差异对比及其快照不参与。
- 只把焦点移回**同一**对话不会清除选区芯片。切换对话窗口（点另一侧栏或编辑器对话的空白处也算）、会话、执行目录或连接时，不会把旧引用带过去；从已有对话通过鲸鱼按钮（含 `Alt` 并排）打开新对话也一样。需要时请在编辑器里重新选择。只有本机文件的选区可在首次打开对话时按执行目录匹配保留。后台加载或恢复的页面不会抢占活动对话。
- 所有按路径真正打开文件的入口——正文与工具详情 / 计划 / 轨迹中的文件链接、已发出的 `@文件` 与草稿引用、工具行摘要链接、工具文件列表、交付与本轮改动文件列表、补丁文件目标，以及行头修饰键——都执行同一份文件链接行为。悬停显示完整路径（文件描述等附加说明排在路径之后）和适用快捷键；网页链接显示完整地址。
- 文件链接与 `@目录` 引用使用相同的目录规则。普通单击工作区内的普通目录时，VS Code 在资源管理器中定位该目录；工作区外的普通目录直接在系统文件管理器中打开。按住 `Ctrl/Cmd` 或 `Alt` 单击普通目录可直接使用系统文件管理器，因此只有工作区内的普通目录会显示这条快捷键提示。对于目录型应用包、目录符号链接或类型不明确的目录，系统文件管理器只定位目标，不启动关联程序。
- 清单内文件的普通单击使用该类型的记忆或默认方式，不受最上方开关影响。设为「每次询问」时，选择器显示宿主确认的完整路径和该类型可用的方式。**先勾选记住该类型的打开方式，再选择方式**；只有选定方式成功后才保存，取消或按 Esc 不打开也不保存。「编辑文件」失败而回退到只读副本时不保存；记住 Windows 的「其他程序」后，每次仍会显示系统的程序选择窗口。
- 按住 `Alt`/`Option` 单击文件会绕过记忆和选择器，直接请求 VS Code 编辑文件。`Ctrl/Cmd` 单击（含 `Ctrl/Cmd+Alt`）对清单内允许使用系统程序的类型请求系统默认程序，不改变记忆；对清单内受保护的二进制产物和无后缀文件，按该类型的配置打开或询问。macOS 的目录型应用包（如 `.app`）使用系统文件管理器定位，不作为普通文件或程序打开。
- 其他文件不弹选择器，普通单击跟随页签最上方的开关：关闭时打开只读副本，开启时编辑文件。`Alt` 编辑文件，`Ctrl/Cmd` 打开只读副本（`Ctrl/Cmd+Alt` 按「编辑文件」处理）。`Shift` 不改变文件链接与直接打开按钮的普通单击结果；看改动或跳转 diff 的入口按 `Shift` 时与其他修饰键一样打开文件。
- 单击改动卡片或已列入本轮改动的文件芯片，普通单击仍显示本轮对比；`apply_patch` 中有对应 diff 的多文件目标，普通单击仍跳到该文件的 diff 块；读 / 写 / 编辑与技能节点行头、`apply_patch` 行头的普通单击仍开合节点；草稿引用普通单击仍只定位光标。这些入口只要在修饰键档真正打开文件，仍按上述文件链接规则决定只读副本、编辑文件、特殊类型方式或系统默认程序。附件芯片仍通过附件解析链打开其本地原件或副本，不进入文件链接分派。
- 悬停只提示会改变普通单击行为的修饰键。例如，已记住用系统默认程序打开时不再提示 `Ctrl/Cmd`，已记住「编辑文件」时不再提示 `Alt`。清单内受保护的二进制产物和无后缀文件，`Ctrl/Cmd` 始终与普通单击相同；若普通单击已进入编辑模式，则两档提示都省略。清单外文件在开关关闭时只提示 `Alt` 编辑文件，开启后只提示 `Ctrl/Cmd` 只读。查看改动、跳转 diff、开合行头或定位草稿光标的入口仍提示两档打开文件的修饰键；已删除文件的芯片只提示删除状态。
- 文件名本身含冒号（如 `report:2024.pdf`）时，所有平台均按「其他文件」处理，不提供打开方式选择或系统程序直开。Windows 盘符后的冒号不属于文件名。
- **编辑文件**：VS Code 直接打开并保存原件。若 DSH 已确认文件存在，但 VS Code 无法打开原件，扩展会提示并打开只读副本。
- 扩展不比对文件内容，也不限制原件大小。外部程序只支持扩展宿主本机的原件，VS Code 远程窗口（Remote-SSH / WSL / 容器）不开放本机系统程序；不可用时仅提示，不启动，也不创建临时副本。系统程序不支持 UNC 路径。「打开所在文件夹」需要 DSH Host 能定位该文件并使用桌面文件管理器；不可用时仅提示，不回退到系统程序。
- 回形针选择文件：图片发送为内容块，其余文件上传，芯片显示上传状态。此路径通道不受拖放的 8 MB 限制。
- 拖放须按住 `Shift`：文件走字节通道，单文件最多 8 MB，不支持目录。Windows 复制文件或目录后粘贴可由宿主取回真路径：文件走附件、目录变成正文引用；其它平台与截图粘贴回退到同一字节通道。纯文本粘贴不变。粘贴进来的图片按会话内序号命名（中文界面 `图1.png`、英文界面 `image1.png`），编号只增不回收，便于在对话里直接指代。
- 图片另受服务端准入限制：单张不超过 20 MiB、宽 × 高不超过 64,000,000 像素、单边不超过 8192，一条消息最多 20 张且合计不超过 200 MiB（默认值，可配置）。进不了内容块的图片不会被当成图片发送，而是**作为文件上传**（内容寻址的只读副本，模型也能用工具处理它）：逐图超限的副本模型需先缩小才能直接查看，张数或总量超出的副本模型可直接读取。提示报的是上限（像素按「6400万」这类缩写），不会只说「太大了」。
- 用户、模型与工具返回的图片，以及交付或本轮生成的图片文件均可预览。正文中的文件图片从 DSH 与扩展宿主所在环境读取，相对路径以当前执行目录为准，执行目录未知时使用会话创建目录；会话另选执行主机时该主机的文件操作不受支持。HTTPS 图片不发送 referrer。点击看原图，`Esc` 关闭。

### 生成与交互

在本机 VS Code 桌面版中，连接的 DSH 启用官方语音输入后，点击输入框的麦克风可用系统默认麦克风录音。点击「停止并识别」提交录音，或按 `Esc` 取消。每次录音使用开始时 DSH 选定的提供方和语言；若使用云端识别，麦克风按钮会提示。识别结果不会自动发送：草稿未改动时插入开录位置，否则保留结果供手动插入。Windows 使用系统录音组件；macOS 和 Linux 需要安装 FFmpeg 并使其在 VS Code 的 `PATH` 中可用（分别使用 AVFoundation 和 ALSA）。录音能力不按外部地址区分；VS Code 远程窗口（Remote-SSH / WSL / 容器）不开放本机录音设备。

启用官方语音朗读且服务就绪时，可从回答末尾开始或停止朗读。启用官方推理翻译后，展开思考行会按 DSH 配置的提供方和语言翻译，仍可查看原文。若使用云端提供方，录音或文字由 DSH 按其设置交给该提供方处理。

工具行可展开查看输入输出、结果、专用卡片或结构化 diff，运行时显示耗时。编辑行有 diff 时由 diff 承担正文，无 diff 时保留通用输入输出，失败、中断或尚无预览的未完成编辑也保留参数，轨迹入口保留。审批、问卷和计划审阅有专属卡片；问卷可放弃整组回答。未被图片、菜单或编辑操作消费的 `Esc` 停止当前轮；队列非空时会按原序重发待发消息。

当 DSH 返回图片搜索结果时，展开工具行可查看图片网格并访问来源页。收起的读图、搜图和程序调用行也可显示缩略图；悬停可放大，单击可查看原图或访问搜索来源页。网络缩略图会直接从图片站点加载。

工作步骤跟随 DSH 通用设置中的「工作步骤展示」「工作步骤收起时机」「收起后显示的回复」（`ui-chat.transcriptView` / `ui-chat.collapseTiming` / `ui-chat.foldedReplies`）。展示分简洁、标准、详细、完全展开四档：简洁 / 标准 / 详细把已完成轮次的过程收在带分隔线的整轮控件后，并按档位显示过程组头、运行中实时详情或已结算思考预览；详细在运行中直接平铺过程行；完全展开不折叠整轮、不分组，并始终展开程序调用行。收起时机可选回答结束后或下次有新消息时（最新交互段保持运行中的展开 / 平铺呈现，直到下一次普通输入）；收起后显示的回复可选全部回复或仅最终回答（阶段回复随过程收起，只保留最终回答）。未保存偏好时按官方默认：Desktop 用标准、Web 用详细，回答结束后收起，显示全部回复。

在详细模式下，运行时手动展开的步骤在转为分组显示后仍然可见。手动收起过程组或整轮后，以你的选择为准。

界面提供中英双语、上下文占用、目标条与轮次导航。窗口布局与会话身份存于 VS Code 工作区缓存，不写入项目；消息记录从 DSH 恢复，展开状态保留在界面内存中，不保证跨重载恢复。Markdown 支持任务列表、表格、脚注与嵌套代码，原始 HTML 按文字显示；完成态代码块提供语法高亮，可折叠与复制；完成态公式已接入正文；用户整条消息、回答末尾正文与代码复制按钮均取原文，回答末尾只复制该段正文，选区复制沿用原生读取。

## 开发与验证

先读 [AGENTS.md](AGENTS.md)。设计与契约入口见 [docs/README.md](docs/README.md)，测试与诊断入口见 [scripts/README.md](scripts/README.md)。构建使用 Node 24.22.1（见 `.nvmrc`）。常规验证不调用模型：

```bash
npm run typecheck
npm test
npm run build
```

`npm run preview` 预览 webview；`npm run build` 后同一预览服务可在 `/test/controlPanel.html` 预览控制面板（`scenario`、`locale=en`、`width` 参数切换场景、语言与宽度）。`npm run package` 打包。`smoke`、真实探针与 e2e 会启动 DSH 或调用模型，运行前须取得用户当次明确批准。

## 已知限制

- 无协议版本协商；当前核对基准与兼容边界见 [dsh-compat.md](docs/dsh-compat.md)。
- 接入桌面端内置服务依赖桌面端与 `dsh-client-connection` 的内部实现（凭据记录、`dsh-desktop-host` 的入口与 spawn 形态），已登记在 [dsh-compat.md](docs/dsh-compat.md)，随官方版本对拍。
- 停止刻意采用「摘空队列 → cancel → 按原序重发」：历史实测中只 cancel 不可靠地接续队列。
- 后台任务的 ANSI 着色与部分官方统计展示尚未实现。
- 自动化任务：会话头部的提醒时钟、`schedule_create` 的对话卡片与「活跃指示」尚未实现；本扩展对 `cron` 显示规范表达式本身，不渲染官方那句自然语言描述。删除是硬删（执行记录一并消失），且不会取消已经在途的那一次投递。手动创建、立即运行、暂停恢复与目标编辑需要服务端 0.2.2-rc.1 及以上；更老的服务端只保留查看、改时间与删除。
- 拖放受 VS Code iframe 门控与字节通道限制；其它平台的大文件请用回形针，目录请用 `@`。
- 面板恢复依赖 VS Code 工作区缓存与 `window.restoreWindows`。

## 许可与归属

[MIT](LICENSE)。来源与取舍详见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)：协议类型来自 DeepSeek Harness，传输层结构继承自 DeepSeek-Harness-for-VS-Code；早期视觉参考 Continue，未复制其源码。

---

<a id="english"></a>

# DSH Chat

A third-party VS Code frontend for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`). It draws its own webview rather than embedding the official page. DSH supplies sessions, models and tools; data semantics follow the official Web UI.

## Install

Install DSH with `npm i -g @deepseek-ai/dsh` or the [DSH desktop app](https://www.deepseek.com/harness/), and follow its first-use credential setup.

Install the extension directly from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=Lin515.dsh-chat), or build from source:

```bash
npm install
npm run package  # Releases/dsh-chat-<version>.vsix
```

The extension can connect to three DSH targets: internal DSH, external DSH and the DSH desktop app, configured by `dshChat.command`, `dshChat.url` and `dshChat.desktopExecutable` respectively. The targets can coexist and are chosen by the priority below; clear a setting to disable its target. For HTTPS, optionally set `dshChat.internalCaFile` or `dshChat.externalCaFile` to trust an additional CA certificate for the internal or external connection respectively. See [Settings](#settings) for when connection changes take effect.

DSH and the VS Code extension host must run in the same environment, where the same absolute path points to the same file. External URLs are not limited to loopback addresses. The extension does not check whether both processes run on the same machine. For remote development, open the environment where DSH runs with Remote-SSH, WSL, or Dev Containers. Port forwarding alone does not give VS Code access to the remote workspace.

## Connection

With `dshChat.autoConnect` enabled, the extension connects automatically **once** each time the extension host activates, using this priority:

| Priority condition | Action |
|---|---|
| External DSH is configured and reachable | Connect to `dshChat.url`; when required, enter the launch URL's `?token=` value, or use the command **DSH: Enter Access Token** |
| Internal DSH is running and reachable | Connect to the extension-managed internal DSH; obtain the launch token automatically |
| The desktop app's built-in service is available | Connect to that service and continue existing desktop sessions |
| Only the internal supervisor is running, and DSH is not ready yet (for example, starting or restarting) | Select the existing internal DSH and wait for readiness; do not start a second instance |
| No service is available to attach and internal DSH is configured | Start internal DSH using `dshChat.command` |
| Internal DSH is not configured and the DSH desktop app is configured | Launch the desktop app using `dshChat.desktopExecutable` |

If the host and port in `dshChat.url` match internal DSH and the extension confirms that its supervisor manages the listener, the address is treated only as internal DSH; if the internal service exits and an external service takes over the same address, the address is treated as external (ownership is rechecked when the Control Panel is opened or refreshed, the address changes, the internal service is replaced, or external DSH is connected or given a token). Reloading a window or opening a second window reuses the service and maintains a control connection.

If the external address is unreachable, the extension tries the next option. If it detects a TLS error such as a certificate verification failure, it reports the error and stops without switching targets or downgrading to plain HTTP. If no target is available, it shows the connection buttons.

- `dshChat.url` defaults to `http://127.0.0.1:3080`. Setting that address explicitly has the same effect. An empty value disables the external target.
- After a disconnect, the extension retries only the original target. It does not switch when another service becomes available. If internal DSH exits unexpectedly while a window is using it, the supervisor restarts it.
- **External DSH only:** clear `dshChat.command` and `dshChat.desktopExecutable`, and set `dshChat.url`. When external is unreachable, neither internal DSH nor the desktop app is started; only the connection actions remain.
- **Desktop app only:** clear `dshChat.command` and `dshChat.url`, and configure `dshChat.desktopExecutable`; otherwise a reachable external address takes priority over the desktop app.
- In internal DSH mode, VS Code windows with the same launch command share a backend. After the last window disconnects, the backend exits after an idle grace period of 10 seconds by default; reloading within that period leaves it running.
- Set `dshChat.url` to the HTTP(S) root URL of the external DSH service, for example `http://127.0.0.1:3080`. Do not paste a login link or token. Changes apply on the next external DSH connection without interrupting the current one.
- HTTPS certificates must be issued by a trusted CA. By default, the trust includes the runtime's built-in root certificates and CA certificates in the extension host's system certificate store (controlled by `dshChat.trustSystemCertificates`, on by default). You can also trust an additional CA per target: `dshChat.internalCaFile` for internal DSH and `dshChat.externalCaFile` for external DSH. Both are absolute paths on the extension host to a PEM CA certificate (for example mkcert's `rootCA.pem`, not a private key) and only add a trust anchor for their own target; the server certificate must still match the address being connected to. Neither inherits from the other; empty adds nothing, and a change leaves the current connection alone and takes effect the next time its target is connected. Over Remote-SSH, these paths are on the remote extension host—do not enter paths from your local machine. When `dshChat.trustSystemCertificates` is off, the system certificate store is not included and only the runtime's built-in roots and extra CAs from the startup environment are used. The desktop app's built-in service does not use either CA file setting.
- When a target has an additional CA configured but actually connects over plain HTTP, credentials are sent only after a plaintext-risk prompt: the default is cancel, and only explicit consent continues that connection. Automatic retries to the same endpoint do not ask again. Anonymous reachability probes without credentials remain available.

### Starting, stopping and restarting internal DSH

The Command Palette hides all internal DSH commands when `dshChat.command` is empty. Otherwise, the available commands depend on this window's connection to the supervisor:

| State | Available commands |
|---|---|
| Supervisor not running | DSH: Start Internal DSH |
| Supervisor running, this window not connected | DSH: Connect to Internal DSH |
| This window has a live control connection to the supervisor | DSH: Stop Internal DSH, DSH: Restart Internal DSH |

**Stop connection** disconnects only this window. **Stop Internal DSH** shuts down the shared backend and disconnects other windows using it. **Restart Internal DSH** restarts DSH but keeps the supervisor running. Both operations require an existing control connection, including when you use the restart button in the connection bar. The **DSH Control Panel** offers the same internal operations under the same control-connection rule; its stop and restart always ask for confirmation and explain the shared impact, while its disconnect affects only the current window.

## DSH desktop app

The desktop app (Electron) already runs a DSH service of its own, and the extension attaches to it instead of starting a second `dsh web`.

- `dshChat.desktopExecutable` points at the app's executable or app bundle (machine-scoped); empty disables the branch. On macOS it also accepts a `.app` bundle path; after installing the DMG to `/Applications` or `~/Applications`, the app name alone (`DeepSeek Harness` or `DeepSeek Harness.app`) is enough; use the `.app` path for other locations. Both sides must use the **same DSH home**, otherwise the credential is rejected. The **DSH Control Panel** can start, connect to or open the desktop app; open only launches or focuses the app without changing the current connection, and neither the panel nor the extension stops or restarts the desktop app.

## Settings

### Setting scopes and Remote-SSH

`dshChat.autoConnect` is `window`-scoped and can differ per window. `dshChat.supervisorIdleSec`, the connection address, launch command, executable path and certificate-trust settings are `machine`-scoped and cannot be overridden by a workspace.

In a Remote-SSH window the extension runs in the remote extension host, and DSH must also run in that remote environment, where the same path refers to the same file. Configure `dshChat.command`, `dshChat.url`, `dshChat.desktopExecutable`, `dshChat.supervisorIdleSec`, `dshChat.internalCaFile`, `dshChat.externalCaFile` and `dshChat.trustSystemCertificates` in that host's Remote settings (for example **Remote [SSH: host]**). The command runs remotely, the external address is reached from the remote host, and the default `http://127.0.0.1:3080` also refers to the remote host's loopback address. `dshChat.desktopExecutable` and both CA file paths are interpreted on the remote extension host (macOS app names are looked up on the remote host too), and the system certificate store is the remote host's; do not enter local paths.

### Startup & Connections

| Key | Default | Scope | Purpose |
|---|---|---|---|
| `dshChat.autoConnect` | `true` | `window` | Connect automatically once when the extension host activates; when off, only probe and show connection actions, while explicit actions remain available. Changing it does not trigger a connection |
| `dshChat.command` | `dsh web --port 0 --no-open` | `machine` | Internal DSH launch command, executed verbatim without extra arguments; empty disables internal DSH |
| `dshChat.url` | `http://127.0.0.1:3080` | `machine` | HTTP(S) direct root address of external DSH (do not paste a login link or token); DSH must run in the same environment as the VS Code extension host. To use a remote DSH, connect to its environment with a VS Code extension such as Remote-SSH; empty disables the external target |
| `dshChat.desktopExecutable` | empty | `machine` | DSH desktop app executable or bundle: an executable path, a macOS `.app` bundle path, or just the app name when installed in `/Applications` or `~/Applications`. Both sides must use the same DSH home (the default is fine unless you have customised it); empty disables the desktop target |
| `dshChat.supervisorIdleSec` | `10` | `machine` | Exit grace period for the whole backend after no VS Code window keeps a control connection to the internal supervisor, 5–600 seconds |

### Sessions & Input

| Key | Default | Purpose |
|---|---|---|
| `dshChat.agentPreset` | empty | New-session preset id or Chinese/English display name; empty uses the server default |
| `dshChat.autoSelection` | `selection` | Attach the editor selection as a reference when sending: `off` disables it / `selection` references selections only / `file` also references the whole file without a selection |

### Chat Interface

| Key | Default | Purpose |
|---|---|---|
| `dshChat.diffLayout` | `auto` | Narrow unified / wide split diff, or fixed `unified` / `split` |
| `dshChat.language` | `auto` | Follow VS Code, or use `zh-cn` / `en` |
| `dshChat.fontSize` | `0` | Integer px; `0` follows VS Code, nonzero values are at least 8 px, baseline 13px. The font uses the value directly and the whole UI scales by its ratio to the baseline. With VS Code's `editor.mouseWheelZoom` on, hold Ctrl (macOS: Cmd) and scroll over the chat to adjust it between 8 and 24 px |
| `dshChat.questionBatch` | `1` | Number of questions shown together; larger sets use one question per page, including completed records when opened (collapsed by default); `0` always shows all |

Toolbar retention priority and file opening methods are not settings; manage them in **DSH: Special Settings** (see [Special Settings](#special-settings)).

### Certificates & Trust

| Key | Default | Scope | Purpose |
|---|---|---|---|
| `dshChat.internalCaFile` | empty | `machine` | Absolute path on the extension host to a PEM CA certificate additionally trusted for internal DSH only; never a private key; empty uses the default trust; when set, plain HTTP connections require confirmation |
| `dshChat.externalCaFile` | empty | `machine` | Absolute path on the extension host to a PEM CA certificate additionally trusted for external DSH only; never a private key; empty uses the default trust; when set, plain HTTP connections require confirmation |
| `dshChat.trustSystemCertificates` | `true` | `machine` | Also trust CA certificates in the extension host's system certificate store when verifying HTTPS/WSS server certificates; when off, only the runtime's built-in trusted CAs and the CA certificate files configured for the target are used |

### When changes take effect

Changing connection settings does not require a window reload, does not interrupt the current connection, and never starts, stops or switches a target on its own. Changes have the same effect whether made in the Settings UI or in the DSH Control Panel; a setting is marked pending when changed in this window but not yet used by the relevant service, even while disconnected or connected to another service. The marker clears when the service uses the new value or you restore the previous one.

| Setting | Takes effect |
|---|---|
| `dshChat.autoConnect` | Updates only the automatic-connection permission; the current connection is unaffected and the new value is used by the next automatic connection when the extension host activates |
| `dshChat.supervisorIdleSec` | Hot-read; the next idle check uses the new value without restarting the backend |
| `dshChat.command` | The next internal DSH start |
| `dshChat.url` | The next external DSH connection |
| `dshChat.desktopExecutable` | The next start or connection of the DSH desktop app |
| `dshChat.internalCaFile` / `dshChat.externalCaFile` / `dshChat.trustSystemCertificates` | The next connection to the respective target |

Changing `dshChat.command` does not stop or replace a running or connected internal group; **Restart Internal DSH** still restarts the current group with its original launch command. To use the new command, disconnect this window (affecting only this window), let the old group stop or exit when idle, then start or connect internal DSH explicitly. The two CA file settings and `dshChat.trustSystemCertificates` apply only to the next internal or external connection; the desktop app's built-in service does not use them.

Actual connection state, configuration values and whether this window may control a service are shown separately: a setting that has not taken effect is never shown as connected and never grants permission to stop or restart internal DSH.

## Use

### Panels and sessions

- Use the activity bar, secondary sidebar or editor area. **DSH: Open in Editor** and the activity-bar header button open a conversation in an existing editor group; the whale button in the editor title bar creates a session in the **current group**, or opens it **beside the code** when you hold `Alt` and click, so code and conversation stay visible together.
- The chat header's **More Actions** menu offers Extension Settings, Special Settings, Bookmarks, Notifications, and a final group ordered **Open in editor** (shown only in the sidebar and secondary sidebar, hidden in editor tabs), **DSH Control Panel**, then **Open DSH Web in browser** or **Open the DSH desktop app** when connected to the desktop app's built-in service. In editor tabs the editor item is absent, so the Control Panel sits directly above the browser / desktop entry. The former separate **Show logs** and **Diagnostics** items now live in the Control Panel; their commands remain.
- Hover over the chat title to see the current execution directory. If the chat was created in a different directory, both paths are shown. When the session selects another execution host, the tooltip also shows the execution host ID.
- **Choose a working directory for a new chat**: Click the folder button in an empty chat to open the VS Code folder picker. If a workspace is open, switch roots or select **Choose another folder…**. In remote windows and sessions using another execution host, you can switch between open workspace roots but cannot pick another folder.
- With a multi-folder DSH server (introduced in `0.4.0-alpha.1`), open **More Actions → Workspace management**. With one folder open in VS Code, you go straight to its workspace editor. With multiple folders, the list shows only matching workspaces. With no folders open, it shows all DSH workspaces.
- **Workspace management** and **Special Settings** each open in one chat view per VS Code window. Opening the same panel again from an editor or either sidebar takes you back to the original view, preserving your draft or selected tab. Close the panel to reopen it elsewhere.
- **Saving updates DSH only by default**. Removing a folder does not delete files. Click `+` next to a folder or accept the VS Code prompt after **Add folder** to mark it for addition. Click `×` to undo without removing the folder from DSH. Marked folders become roots of the current VS Code workspace only after a successful save, even when there are no other changes.
- When a DSH workspace includes roots of the current VS Code window, Explorer shows a badge according to that workspace's folder list: the first folder (the main folder) gets **R** and the remaining folders get **C** (Chinese UI: 根 / 子); hover shows the full descriptions Root workspace / Child workspace (Chinese UI: 根工作区 / 子工作区). A folder that is both a main folder in one workspace and an additional folder in another shows as a child workspace. Membership depends only on whether the DSH workspace includes the folder, not on directory nesting on disk; roots not in any DSH workspace get no badge. Badges update only when directory membership actually changes, and the badges are decoration only: roots remain flat.
- Selecting, importing, or revealing folders in **Workspace management** requires a DSH connection and a trusted local VS Code window. These actions are unavailable when the session uses another execution host.
- `+N` next to a new chat’s folder counts additional folders. If several workspaces share a main folder, choose one in the folder menu. Changing the main folder sets the starting point for new sessions without moving existing conversations. Changes to the folder list apply to subsequent turns in other sessions of that workspace too.
- History defaults to the folder where the session was created or the folder selected for a new chat. In a multi-root workspace, the matching folder is selected by name. You can also browse another root or all roots. If VS Code has no folders open and you haven’t selected a folder for a new chat, history shows all resumable sessions, with archived sessions listed separately.
- Typing in History filters titles immediately. For full-text search, the extension sends your query to the connected DSH server and shows matching excerpts only for sessions in the selected folder scope and archive view. Title search remains available on older servers and when indexing is disabled.
- When a session uses another execution host, the extension shows its ID but cannot open, edit, or reference files on that host. It does not try to open local files with the same path.
- You can branch from a specific session node; branch titles have a “Branch: ” prefix.
- Select the bookmark icon below a reply to bookmark it, and select it again to remove the bookmark. Once a chat has bookmarks, a bookmark button appears in the top bar; it lists that chat's bookmarks, and selecting one takes you back to the reply. You can also open the list from **More Actions → Bookmarks**. Chats with bookmarks show a small bookmark icon in chat history. Bookmarks are stored only in VS Code on this machine and are removed when the chat is deleted.
- To delete one or more chats, click the same delete button again within 3 seconds to confirm. On DSH hosts that support permanent deletion, deleting a chat also deletes its subagent and side chat histories and scheduled tasks that deliver to the deleted chats. This cannot be undone. Archive the chat instead to keep its history.
- Click the title when subagents exist to expand the top-level session and the multi-level subagent tree and switch across any level; the count after the title shows how many subagents the current session has. One-shot agents are read-only, continuable agents support follow-up chat.
- The jobs drawer has two sections: **Scheduled tasks** (frequency, next run and current state, with expandable execution records) and **Background jobs** (bash / pwsh and similar jobs, with expandable live output). Scheduled tasks can be created manually (name, instruction, run time, delivery target), renamed, re-instructed, retargeted or rescheduled, paused and resumed, run once now (with a confirmation: it delivers to the target conversation immediately, may consume model tokens, and does not change the scheduled occurrence) and deleted; a "This session / All tasks" switch shows tasks across sessions. The header button lights up while a background job is running or a scheduled task is pending; it pulses only while something is actually running, not just scheduled.
- Trajectory provides a ledger, timeline and inspector.
- To change server-side settings, use **Open DSH Web in browser** in the **More Actions** menu to reach the official Web UI; while attached to the DSH desktop app's built-in service, that menu item is **Open the DSH desktop app** instead, because that service is not exposed to browsers.

### DSH Control Panel

Open it from **More Actions → DSH Control Panel** in the chat header or from the Command Palette with **DSH: Control Panel**. Each VS Code window has one Control Panel editor tab; opening it again focuses that tab, and switching to the chat or another editor does not close it.

- **Current connection and three service cards**: the overview shows only the actual connection and address, never presenting a configured value as connected; while connecting or connected it offers **Disconnect this window**, which affects only this window and never asks the backend to stop. The internal DSH, external DSH and DSH desktop cards are always shown below it, with unconfigured ones shown as not configured. The internal DSH card offers start and connect / connect / switch here, stop and restart according to this window's relationship with the supervisor; stop and restart are available only while this window holds an internal control connection, always ask for confirmation, and explain that other windows sharing the backend are disconnected or running tasks are interrupted. The external DSH card distinguishes checking, occupied by internal DSH, unreachable (retryable), available, authentication required and connected; when available it offers connect or switch here, authentication required makes set-token the primary action, and when connected it offers **Disconnect this window**; set-token is available when available, authentication is required or connected, and reconnecting with a new configuration is offered only as a pending-setting shortcut. The desktop card offers start and connect / connect / switch here / open by state, and offers **Disconnect this window** plus open when connected; open only launches or focuses the app, and the extension never stops or restarts the desktop app. Opening the desktop app does not change the current connection.
- **Shared settings**: the panel and VS Code's native Settings edit the same configuration, including `autoConnect`, the internal launch command, external address, desktop executable, idle exit time, both CA files and system certificate trust. `autoConnect` is per window; the others are machine-scoped (in a Remote-SSH window they apply to the remote host). The panel respects existing scopes and never writes machine-scoped settings to a workspace. Changes do not reload the window, interrupt the current connection, or start or switch anything automatically; the panel marks pending changes and offers the matching shortcut actions. See [When changes take effect](#when-changes-take-effect) for timing. Setting text that looks like a credential is shown with a hidden marker in the panel; editing such a field requires entering the full value again. The panel edits single-line launch commands only and trims surrounding whitespace when saving. Edit existing multiline commands in VS Code Settings. Saving other fields leaves them unchanged.
- **Diagnostics, logs and refresh**: the panel shows redacted service state, actual addresses, ownership, processes, the rendezvous directory and the log tail, and lets you copy diagnostics, view logs and refresh manually. Opening, refreshing and background heartbeats only read or recheck state; they never start, switch or take over a service. **Show logs** and **Diagnostics** are no longer separate items in **More Actions**; their commands remain, and the diagnostics command opens the Control Panel focused on its diagnostics section.

### Notifications

Important information not already shown clearly in the conversation enters the notification queue: red for errors blocking session execution, yellow for non-blocking issues, and green for important changes. The newest unacknowledged item stays at the top until you explicitly acknowledge it; acknowledgment means awareness, not resolution.

Open the notification drawer with **Show history**, **DSH: View Notifications**, or **Notifications** in the **More Actions** menu. Each view shows its current session and shared notifications, with acknowledgments synchronized across views in the same window. Repeated unacknowledged items are grouped and counted; recurrence after acknowledgment creates a new item. Up to 500 acknowledged items are retained; unacknowledged items are never evicted automatically. Notifications stay only in extension-host memory: reopening panels or switching sessions keeps them, while reloading the window or exiting VS Code clears them.

### Special Settings

Run **DSH: Special Settings** from the Command Palette or choose **Special Settings** from the **More Actions** menu to open a panel with two tabs; the panel remembers the last tab you used:

- **Toolbar priority**: choose what stays visible first in narrow views without changing where items appear. The default layout is unchanged. To put the session's cumulative **Token usage** beside the context ring, enable it and hide **Context numbers**. Hover over the ring for exact context usage and capacity.
- **File opening**: **Edit files on click** is off by default and applies only to unlisted types. For listed types, choose **Ask every time**, **Read-only copy** or **Edit file** in VS Code, **Open containing folder**, or, for eligible types, the system default app or another app (local Windows only). **Open containing folder** locates the target in the DSH Host's system file manager without launching it.
- Type `.csv` or `csv` in **Add or filter file types** to filter case-insensitively. Press Enter or click **Add** to add a type. An empty or whitespace-only entry adds **No extension**; it has the same duplicate check and stays at the top of the list. Any type can be removed, including defaults. Removing it clears its saved choice; adding it back restores its default method.

**Reset to defaults** affects only the current tab. On the File opening tab it turns the top switch off, clears custom types and saved choices, and restores the default types and methods. Office/WPS documents, HTML, PDF, EPUB and extensionless files default to **Ask every time**. Common binary artifacts such as `.exe`, `.dll`, `.so`, `.app`, `.dmg` and `.apk` default to **Open containing folder**. Binary artifacts and extensionless files cannot be sent to the system default app or another app, even if you remove their types from the list.

**Sync and migration**: new default file types appear automatically after an update. Default types you removed are not added back by later updates. Enable VS Code Settings Sync to sync both preferences with your account, including the **Edit files on click** switch at the top of File opening. If no file preferences are saved yet, the extension imports valid choices for default types once from the old `dshChat.fileOpenChoices` user setting; the explicit user-level value of the old `dshChat.openRealFileOnClick` setting is also migrated once. Both migrations ignore workspace settings. Unavailable choices stay saved and are marked in the panel. Until they become available, VS Code asks each time. The last tab remembered by Special Settings is stored only in local UI storage and is not synced.

**Safety check for custom types**: requesting the system default app with `Ctrl/Cmd`-click or a saved choice requires confirmation. Choosing an app explicitly in the picker does not require a second confirmation.

### Input, references and attachments

- `/` opens commands and skills; `@` references files, folders or past sessions using `@path`, `@dir/` or `@[title](dsh-session:…)`. The model reads references itself; they are not attachments. File suggestions come from the current session and the VS Code extension host environment; file operations for a separately selected execution host are not supported.
- A folder row navigates into it; its “Entire folder” button references it. Enter references, Tab navigates. Click references in sent messages directly. In a draft, a plain click positions the caret. Hover over a reference to see its shortcuts. File references follow the rules below; `Ctrl/Cmd` or `Alt`/`Option` opens a folder in the system file manager. Session links open a new tab using the same editor-group rules.
- Focus the VS Code text editor (not the chat input), then press `Alt+Shift+2` (`Option+Shift+2` on macOS). **Add File or Selection to Chat** inserts `@path#L12-L40` at the active chat’s draft caret, or a whole-file reference if no text is selected. References are resolved against the active chat’s working directory; files outside it use an absolute path.
- Selecting text in the editor shows a **selection chip** above the input with the reference that will be sent (for example, `@path#Lx-Ly`). Hover for the full reference and a preview of the selected text. Sending a regular message attaches only the reference and clears the chip without editing the draft; slash commands never receive it. A local file is attached this way only when its path falls under the active session’s working directory. Sessions using another execution host do not attach local editor selections. Three modes (`dshChat.autoSelection`): `off` / `selection` (default, only when text is selected) / `file` (references the whole file when there is no selection).
- Regular **read-only copies** opened from chat also support chips and manual insertion. Both reference the original file, and only work when the connection that opened it is still valid and the active chat is bound to that same session. References prefer a path relative to the session’s working directory, with a safe absolute path for files outside it or when the directory is unknown. Diff editors and snapshots are excluded.
- Returning focus to the **same** chat keeps the chip. Switching to another sidebar or editor chat (even by clicking blank space), switching sessions, changing the working directory, or changing connections clears it. The same applies when the whale button opens a new chat, including `Alt`-click to open beside the code. Select text again to attach it. Only a local file selection can carry into the first chat when its working directory matches. Background loading and tab restoration do not take over the active chat.
- Every entry that actually opens a file by path—file links in message body text and in tool details, plans and the trajectory, sent `@file` and draft references, tool-row summary links, tool file lists, delivered and changed file lists, patch file targets, and row-header modifiers—uses the same file-link behavior. Hover shows the full path, optional details and applicable shortcuts. Web links show the full URL.
- File links and `@folder` references follow the same folder rules. A plain click reveals an ordinary folder in VS Code Explorer inside the workspace or opens it in the system file manager outside the workspace. Holding `Ctrl/Cmd` or `Alt` opens an ordinary folder directly in the system file manager, so only folders inside the workspace need this shortcut hint. For application bundles, folder symlinks, or folders of uncertain type, the system file manager reveals the target instead of launching an associated app.
- A plain click on a listed file uses the saved or default method for its type, regardless of the switch at the top. When set to **Ask every time**, the chooser shows the full path confirmed by the host and the options available for that type. **Check the box before choosing a method** to remember it. The choice is saved only if the selected method succeeds; cancelling or falling back from editing to a read-only copy does not save anything. Saving **Another app** on Windows still opens the system app picker each time.
- `Alt`/`Option`-click bypasses saved choices and the chooser and opens the file for editing in VS Code. `Ctrl/Cmd`-click (including `Ctrl/Cmd+Alt`) requests the system default app for eligible listed types without changing the saved choice. For protected binary artifacts and extensionless files in the list, it uses the configured method or asks. macOS application bundles that are folders (such as `.app`) are located in the system file manager, not opened as files or launched as apps.
- Other files do not open the chooser; their plain click follows the switch at the top of the tab: off opens a read-only copy, on opens the file for editing. `Alt` opens the file for editing, and `Ctrl/Cmd` opens a read-only copy (`Ctrl/Cmd+Alt` requests editing). `Shift` does not change the plain-click result of file links and direct-open buttons; on change-viewing or diff-jumping entries, `Shift` opens the file like the other modifiers.
- A plain click on a change card or a chip for a file listed in this turn’s changes still shows this turn’s diff; on a multi-file `apply_patch` target with a matching diff, a plain click still jumps to that file’s diff block; on read / write / edit and skill row headers, and on `apply_patch` row headers, a plain click still toggles the node; a plain click on a draft reference still only positions the caret. Whenever any of these entries actually opens a file with a modifier, it follows the same file-link rules to choose a read-only copy, editing in VS Code, a type-specific method or the system default app. Attachment chips still open their local original or copy through the attachment resolution chain and do not enter the file-link dispatch.
- Hover lists only modifiers that change what a plain click does. For example, saving the default app hides the `Ctrl/Cmd` hint, and choosing **Edit file** as the default hides the `Alt` hint. For listed protected binaries and extensionless files, `Ctrl/Cmd` always matches a plain click. If a plain click already opens the file for editing, neither hint appears. For unlisted files, only `Alt` is shown when the switch is off and only `Ctrl/Cmd` (read-only) when it is on. Change entries, diff jumps, expandable row headers and draft references retain both file-opening modifier hints; deleted file chips show only the deletion notice.
- A colon in the filename itself (e.g. `report:2024.pdf`) puts the link in the “other files” category on all platforms. Neither the chooser nor the system app shortcut is available. The colon after a Windows drive letter is not part of the filename.
- **Edit file**: VS Code opens and saves the original file directly. If DSH confirms the file exists but VS Code cannot open the original, the extension shows a notice and opens a read-only copy.
- The extension does not compare contents or impose a size limit on originals. External apps require an original file on the extension host's local machine; VS Code remote windows (Remote-SSH / WSL / containers) do not open local system apps. If unavailable, the extension shows a notice without launching the app or creating a temporary file. External apps do not support UNC paths. **Open containing folder** requires DSH Host to locate the target and have access to a desktop file manager. Failure shows a notice and never falls back to launching an app.
- The paperclip sends images as content blocks and uploads other files, showing upload status on their chips. This path channel is not subject to the drop channel's 8 MB cap.
- Hold `Shift` to drop files. Drops use bytes, allow up to 8 MB per file and do not support folders. On Windows, pasting copied files/folders retrieves their paths: files become attachments, folders become text references. Other platforms and pasted screenshots use the same byte channel. Plain-text paste is unchanged. Pasted images are named by session order (`图1.png` in the Chinese interface, `image1.png` in the English one); numbers only grow and are never reused, so you can refer to an image by name in the conversation.
- Images are also subject to server admission limits: at most 20 MiB each, 64,000,000 pixels (width × height), 8192 per side, and 20 images per message totalling at most 200 MiB (defaults; configurable). An image over a limit is never sent as an image; it is **uploaded as a file** instead (a content-addressed read-only copy that the model can also process with tools). A copy that broke a per-image limit must be downscaled before the model can view it, while one that only broke the count or total-byte limit can be read directly. Messages state the limit (pixel counts are abbreviated, e.g. 64M) rather than just "too large".
- Preview images from users, models, tools, deliverables and files generated this turn. Images referenced by file path are read from the DSH and extension host environment. Relative paths use the current working directory, falling back to the session's creation directory when the working directory is unknown; file operations for a separately selected execution host are not supported. HTTPS images send no referrer. Click for the original; `Esc` closes it.

### Generation and interaction

In local VS Code desktop windows, when the connected DSH host enables official voice input, click the microphone in the composer to record from your system default microphone. Click **Stop and transcribe** to submit the recording, or press `Esc` to cancel. Each recording uses the provider and language DSH selected at the start; the microphone button indicates when transcription uses the cloud. The transcript is never sent as a message. It goes into the draft at the original cursor position if the draft is unchanged; otherwise, you can insert it manually. Windows uses a system recorder. On macOS and Linux, FFmpeg must be available on VS Code's `PATH` (with AVFoundation or ALSA, respectively). Recording does not depend on the external address; VS Code remote windows (Remote-SSH / WSL / containers) do not grant access to local recording devices.

When official read-aloud is enabled and ready, the reply-end button starts or stops playback. If official reasoning translation is enabled, expanding a reasoning row translates it with the provider and language configured in DSH; the original remains available. If a cloud provider is configured, DSH sends the audio or text to that provider for processing.

Expand tool rows to view inputs and outputs, results, dedicated cards or structured diffs; running tools show elapsed time. Edit rows with a diff use the diff as their body, while rows without a diff keep generic input/output; failed, interrupted or unfinished edits without a preview also keep their arguments, and the trajectory entry remains available. Approvals, questionnaires and plan reviews have dedicated cards, and a questionnaire can be abandoned as a group. An `Esc` not consumed by an image, menu or edit stops the turn; queued messages are then resent in their original order.

When DSH returns image search results, expand the tool row to browse the image grid and open source pages. Collapsed image reads, searches and program calls can also show thumbnails. Hover to preview an image, or click to view it or visit its source page. Web thumbnails load directly from image sites.

Work details follow DSH's General settings for Work details, Collapse work details and Replies after collapse (`ui-chat.transcriptView` / `ui-chat.collapseTiming` / `ui-chat.foldedReplies`). Compact, Standard and Detailed fold a completed turn's process behind the ruled turn control and show process group headers, live task detail or settled reasoning previews according to the mode; Detailed keeps a running turn flat; Verbose never folds the turn or groups process rows and always expands program-call rows. Collapse timing can fold after the answer or on the next new message (the latest exchange keeps its running, expanded or flat presentation until the next ordinary input); Replies after collapse can keep all replies or only the final answer (intermediate replies fold with the process). Without a saved preference the official defaults apply: Standard for Desktop, Detailed for Web, collapse after the answer, keep all replies.

In Detailed mode, steps you expand during a turn stay visible when the steps are grouped. If you collapse a group or the entire turn, your choice takes precedence.

The UI offers Chinese/English, context usage, goals and turn navigation. Window layout and session identity are cached per workspace by VS Code, not written to project files. Message history is restored from DSH; expansion state is held in UI memory and is not guaranteed to survive a reload. Markdown supports task lists, tables, footnotes and nested code, with raw HTML shown as text; settled code blocks are syntax-highlighted and can be folded and copied. Settled math is rendered in messages; whole-message copy (user messages), the copy action at the end of an assistant reply and code copy buttons all use the original source. The reply-end action copies only that final body text, not prose stitched across tool calls; selection copying uses the native selection.

## Development

Read [AGENTS.md](AGENTS.md) first. See [docs/README.md](docs/README.md) for designs and contracts, and [scripts/README.md](scripts/README.md) for tests and diagnostics. Builds use Node 24.22.1 (see `.nvmrc`). Routine validation makes no model calls:

```bash
npm run typecheck
npm test
npm run build
```

Use `npm run preview` for the webview; after `npm run build`, the same preview server also serves the Control Panel at `/test/controlPanel.html` (`scenario`, `locale=en` and `width` select the scenario, language and width). Use `npm run package` for a VSIX. Smoke tests, live probes and e2e may start DSH or call models; obtain explicit user approval for each invocation.

## Limitations

- No protocol version negotiation; see [dsh-compat.md](docs/dsh-compat.md) for the current checked baseline and compatibility boundaries.
- Attaching to the desktop app's built-in service relies on internal implementations of the app and of `dsh-client-connection` (the credential record, and the `dsh-desktop-host` entry and spawn shape); they are registered in [dsh-compat.md](docs/dsh-compat.md) and checked against new upstream versions.
- Stop intentionally drains the queue, cancels and resends in order: historical probes did not reliably resume queued work after a bare cancel.
- ANSI coloring for background jobs and some upstream statistics remain unimplemented.
- Scheduled tasks: the session-header reminder clock, the `schedule_create` conversation card and its activity indicator are not implemented; `cron` is shown as the expression itself rather than as the upstream natural-language description. Deletion is hard (execution records go with it) and does not cancel a delivery already in flight. Manual creation, run now, pause/resume and retargeting require host 0.2.2-rc.1 or newer; older hosts keep viewing, rescheduling and deletion only.
- Drops are constrained by VS Code's iframe gate and the byte channel. On other platforms, use the paperclip for large files and `@` for folders.
- Panel restoration depends on VS Code's workspace cache and `window.restoreWindows`.

## Licence and attribution

[MIT](LICENSE). See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for sources and design choices: protocol types come from DeepSeek Harness; transport structure derives from DeepSeek-Harness-for-VS-Code; early visuals referenced Continue without copying its source.
