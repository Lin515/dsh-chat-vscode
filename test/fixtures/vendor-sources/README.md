# 固定上游源码见证

本目录保存来源锁需要的 **40 份官方原文字节**（覆盖 41 份 vendor 副本；完整 `recurrence.ts` 与错误摘录共享同一份原文见证），不保存用户日志、不进扩展发布包，也不是业务实现的第二份副本。

- `dsh-v0.2.2-rc.1`（[固定 commit](<https://github.com/deepseek-ai/deepseek-harness/tree/66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db>)）：轨迹、Markdown、KaTeX、语法高亮、终端状态和时间库，共 21 份。
- `dsh-v0.4.0-rc.1`（[固定 commit](<https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc>)）：推理翻译状态机、朗读全量状态机、PCM 播放器、录音波形绘制器和录音提供方判定共 5 份；自动化日期／时钟选择器、浮层与点外关闭共 4 份。
- `dsh-v0.4.1-alpha.1`（[固定 commit](<https://github.com/deepseek-ai/deepseek-harness/tree/c66d0951286d8351e85186dc50d660ae2703ba4c>)）：认证失败投影、预设展示与模式目录、PTC 子调用活动、PTC 派发边判定共 5 份。
- `dsh-v0.4.1-alpha.2`（[固定 commit](<https://github.com/deepseek-ai/deepseek-harness/tree/361c7c02f1cdfd9afb63042cbbdf7f909d127754>)）：网页搜索的图片来源分类、网页卡参数校验与来源投影、`WebBlock` 来源链接和缩略图选择、`InlineImages` 行内预览、工作区路径与媒体地址共 5 份。
- 子目录以 tag 命名，内部保留官方仓库相对路径。
- [锁登记](<../../../scripts/vendorSourceLock.json>)逐份登记官方路径、原字节数、原文 SHA-256、规范化摘要及允许适配。
- [来源校验模块](<../../../scripts/vendorSourceLock.ts>)与[正式回归](<../../../scripts/vendorSourceLock.test.ts>)共同读取这些文件；不会依赖本机上游 checkout 或联网获取。

## 允许与拒绝

规范化仅处理 AST 的 import/export 模块说明符，以及注释／排版；`.tsx` 按 TSX（JSX AST）解析，普通字符串、模板字符串、正则中的连续空白与 ASI 换行均保留语义。不使用全局字符串替换或压缩空白。

缺少／新增文件、原文字节变化、宿主字段污染、摘要与登记不符、规范化规则漂移都必须失败。原文、锁与本地 vendor 三方自洽，不等于外部签名认证；更新 tag 与摘要须显式审查，而不是为了通过测试重写锁。

## 离线复现

```powershell
npm run build:scripts
node build/vendor-source-lock.test.mjs
```

标准 `npm test` 已登记该回归，包含集合、原字节和语义变异的负对照（含 TSX 选项 / JSX 属性变异）。更新过程与许可登记见[vendor 索引](<../../../src/vendor/README.md>)；源文件仍按官方许可使用，版权与许可全文见[第三方声明](<../../../THIRD-PARTY-NOTICES.md>)。
