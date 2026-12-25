# test/preview/ — 预览页的独立数据

本目录只放离线预览页 `test/preview.html` 消费的数据，不进入扩展发布包。取不到时预览不合成回退。

- [multi-root-history-frames.json](<multi-root-history-frames.json>) — 多根工作区与历史范围的帧，由 `ChatController` 在离屏 `vscode` stub 中实际发出后原样保存。`?roots=1` 时预览页读取它；`historyScope` / `switchRoot` 的目录参数必须与已录帧中的路径完全相同，没有录到的目标不回帧，也不合成替代帧。
- [file-open-preference-frames.json](<file-open-preference-frames.json>) — 文件打开偏好帧，由 `scripts/previewFileOpenFramesCli.ts` 调宿主 `fileOpenChoices` / `fileOpenPreferenceFromStored` 生成（先 `npm run build:scripts`，再 `node build/preview-file-open-frames.mjs`）。录有非远端的 win32 / darwin / linux 与 Windows 宿主的远端窗口四份；所有预览入口都读取它，默认 win32，`?platform=darwin|linux|remote` 切换，`?realClick=1` 只把 `openRealFileOnClick` 置真。取不到录制帧不推帧、不合成替代帧。

预览入口：

- `?roots=1`：主故事 + 真实工作区 / 历史帧，可打开历史抽屉切换范围；
- `?empty=1&roots=1`：空态页，目录胶囊展开工作区根目录菜单；
- `?scope=roots|alpha|beta`：历史抽屉的起始范围（默认 `current`）；
- 默认、`?empty=1`、`?lock=1` 不加载多根 / 历史帧；文件打开偏好帧在所有入口都加载。
