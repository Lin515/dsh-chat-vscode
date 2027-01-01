# test/ — 离线预览与夹具

本目录不进入扩展发布包；用于真实组件的离线界面验收，不是可启动真实模型会话的入口。

- [预览页](<preview.html>)消费正式 webview 产物。轨迹参数 `trajectory=small|long|compaction` 异步载入已授权生成的真实脱敏夹具；`locale=en|zh` 切中英，载入后点击顶栏轨迹按钮。缺载荷或不合格时失败，不退回合成轨迹。
- `write=1` 从现有真实脱敏长会话夹具取一份 write 参数，显示其累计前缀；`window.__writePreviewInfo` 保留出处和原参数，`window.__writePreview.set(end, status, diff)` 回放追加／中断／diff 交接。切点与状态用于 UI 验收，不声称历史 chunk 或实际落盘；不启动真实 DSH、不读取用户日志。
- 默认聊天演示、`empty=1`／`rail=one` 等仍是独立界面材料，不算真实轨迹语料；`trajectory=ptc` 明确无真实样本，不伪造工具调用。
- `approval=1` 预览 Computer Use 应用授权卡（目标 / 范围 / 两方向记忆 / 官方风险说明，停止入口按扩展语境改写），`approval=system` 预览系统输入授权（无记忆方向）；字段逐字取自官方 0.3.0-rc.1 的 CUA 生产者，`?locale=en` 可对照英文排版。两个入口都会让授权卡接管输入区，默认预览不受影响。
- `roots=1` 从[预览帧目录](<preview/README.md>)读取宿主实际发出的工作区 / 历史帧（`empty=1&roots=1` 看空态目录菜单，`scope=roots|alpha|beta` 选历史起始范围）；默认与 `lock=1` 不加载。
- 文件打开偏好帧也从[预览帧目录](<preview/README.md>)读取，由宿主 `fileOpenChoices` / `fileOpenPreferenceFromStored` 生成：默认 win32 非远端，`platform=darwin|linux|remote` 切换录制形态；`realClick=1` 只模拟普通单击直接打开本机原件，不改其它字段。
- `media=1&width=320&locale=en|zh` 回放[离线媒体宿主帧](<preview/README.md>)，可操作录音／停止／取消、分段朗读和推理翻译；不使用真实麦克风、后端或服务提供方。
- `timing=1` 给标题清单的目录行挂上子代理计时素材（运行中 / 已中断 / 最近一轮已结束 / 旧版只有累计四种形态，数值取自官方投影回归的边界并说明出处）；默认不挂，保留旧版缺字段的界面形态。
- [控制面板预览页](<controlPanel.html>) 消费正式面板产物 `dist/controlPanel.js` / `dist/controlPanel.css`，回放[真实宿主生成的双语夹具](<preview/README.md>)：在仓库根目录运行 `npm run build` 后 `npm run preview`，访问 `/test/controlPanel.html?scenario=pending-command&locale=en&width=360`。页面工具栏切换场景、中英文、宽度（360 单列 / 720 两列 / 980 三列）与“模拟保存失败 / 聚焦诊断”；不启动真实 DSH、不读取用户配置、不包含令牌。
- [预览回归](<../scripts/previewFixture.test.ts>)检查真实载荷接线、失败路径、预览状态和既有语法／重复键启发式；不能把 `Function` 编译成功当成重复键不存在的证明。
- [滚动探针页](<scroll-probe.html>)是单独的离线量测入口；不能替代真实完整载荷的组件与连续 DOM 验收。
- [夹具根索引](<fixtures/README.md>)区分用户会话脱敏材料与固定上游源码见证，两者都可离线消费，不读用户日志。

纯逻辑回归放[脚本目录](<../scripts/README.md>)，新增测试必须进入[构建登记](<../esbuild.scripts.mjs>)才会被标准 `npm test` 执行。完整载荷量测由[正式 benchmark CLI](<../scripts/trajectoryPayloadBenchCli.ts>)生成独立浏览器工件，不改预览页或生产组件。
