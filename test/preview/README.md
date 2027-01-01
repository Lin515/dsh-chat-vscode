# test/preview/ — 预览页的独立数据

本目录只放离线预览页 `test/preview.html` 消费的数据，不进入扩展发布包。取不到时预览不合成回退。

- [control-panel-frames.json](<control-panel-frames.json>) — 控制面板各场景的中英文 `ControlPanelViewState`，由 `scripts/previewControlPanelFramesCli.ts` 调用真实宿主 `buildControlPanelViewState` 生成（占位命令、回环地址与假 PID，不含令牌或用户路径）。`npm run build:scripts` 后执行 `node build/preview-control-panel-frames.mjs` 重录；`test/controlPanel.html` 只回放该产物，不改写字段。

- [multi-root-history-frames.json](<multi-root-history-frames.json>) — 多根工作区与历史范围的帧，由 `ChatController` 在离屏 `vscode` stub 中实际发出后原样保存。`?roots=1` 时预览页读取它；`historyScope` / `switchRoot` 的目录参数必须与已录帧中的路径完全相同，没有录到的目标不回帧，也不合成替代帧。
- [file-open-preference-frames.json](<file-open-preference-frames.json>) — 文件打开偏好帧，由 `scripts/previewFileOpenFramesCli.ts` 调宿主 `fileOpenChoices` / `fileOpenPreferenceFromStored` 生成（先 `npm run build:scripts`，再 `node build/preview-file-open-frames.mjs`）。录有非远端的 win32 / darwin / linux 与 Windows 宿主的远端窗口四份；所有预览入口都读取它，默认 win32，`?platform=darwin|linux|remote` 切换，`?realClick=1` 只把 `openRealFileOnClick` 置真。取不到录制帧不推帧、不合成替代帧。
- [media-frames.json](<media-frames.json>) — 媒体宿主帧，由 `OfficialMedia` 和 `SessionAdapter` 使用固定会话事件、模拟 DSH 响应及合成 PCM 生成；重录用 `npm run build:scripts` 后执行 `node build/preview-media-frames.mjs`。无真实会话、麦克风或服务提供方；朗读部分播放两段短测试音，不是合成语音。朗读按 `media/readPlan` 与逐段 `media/readSynthesize` 回放，宿主计划与每段精确 range 校验一致；另录有在模拟 DSH 超时错误下由 `OfficialMedia` 实际产生的 `media/readFailed` 失败帧。帧载荷原样回放，页面只按交互调度并替换请求号；缺夹具不合成其他帧。

预览入口：

- `?roots=1`：主故事 + 真实工作区 / 历史帧，可打开历史抽屉切换范围；
- `?empty=1&roots=1`：空态页，目录胶囊展开工作区根目录菜单；
- `?scope=roots|alpha|beta`：历史抽屉的起始范围（默认 `current`）；
- `?media=1&width=320&locale=en` / `?media=1&width=320&locale=zh`：独立媒体预览。选中草稿中的 `replace` / `待替换`，点录音按钮检查取消、实时波形、停止按钮与其余工具是否隐藏；停止录音后等转写，应只替换开录时的选区。也可用 Esc 取消，确认草稿不变。轮尾点朗读，检查播放／停止状态：先取计划，再依次请求两段测试音；展开工作过程和其中的推理行，切换译文／原文。
- `?media=1&readFailure=1`：与常规朗读相同，但第二段首次合成请求回放实际录制的 timeout 失败帧，相同分段再次请求成功；重新开始朗读会再次出现该失败档。
- 默认、`?empty=1`、`?lock=1` 不加载多根 / 历史帧；文件打开偏好帧在所有入口都加载。
