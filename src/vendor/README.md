# src/vendor/ — 从上游逐字搬进来的官方源码

这个目录放的是**上游官方源码副本**（不是我们写的；改写约束见 [AGENTS.md](AGENTS.md)）。
来源包括轨迹这一页「一行显示什么 / 时间线怎么摆 / 搜索怎么匹配」的**纯决策**，
正文数学的 **KaTeX→React 适配器**、代码面的**语法高亮核心与路径语言表**，
以及终端退出状态、Cron 与时间库、自动化日期／时钟选择器，还有推理翻译、PCM 朗读播放与录音波形。
纯决策从前是照着官方文档与源码**手工等价实现**的——手抄必然漂移
（真踩过：`duration` 模式的轮次边界把原始 Unix 毫秒当域值，每一根边界都被渲染端丢掉）。
搬进来之后这些口径只有一份实现，且那一份是官方原文；KaTeX 适配器让元素树与官方逐字一致，
高亮别名、流式增量会话与扩展名语言映射也不再由本地另维护一份；工具退出状态也直接摘录官方纯函数。

## 来源与版本

| 项 | 值 |
|---|---|
| 来源包 | `@deepseek-ai/dsh-client-ui-trajectory`、`@deepseek-ai/dsh-client-ui-primitives` 、`@deepseek-ai/dsh-util-code-language` 、`@deepseek-ai/dsh-client-ui-tool`、`@deepseek-ai/dsh-client-ui-chat` 与 `@deepseek-ai/dsh-util-time`（同属 DeepSeek Harness 官方仓库） |
| 轨迹、渲染和实用工具版本 | `0.2.2-rc.1`（上游 tag `dsh-v0.2.2-rc.1`，commit `66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db`） |
| 媒体、自动化选择器版本 | `0.4.0-rc.1`（上游 tag `dsh-v0.4.0-rc.1`，commit `a27af8b2726eccfcbdbffc1c79b5100248bb81bc`） |
| 媒体、自动化选择器来源包 | `@deepseek-ai/dsh-experimental-client-ui-cot-translation`、`@deepseek-ai/dsh-client-ui-read-aloud`、`@deepseek-ai/dsh-experimental-client-ui-voice-input`、`@deepseek-ai/dsh-client-ui-schedule`、`@deepseek-ai/dsh-client-ui-primitives` |
| 失败诊断、会话模式、PTC 子调用活动与 PTC 派发边来源 | `@deepseek-ai/dsh-agent-preset-registry`、`@deepseek-ai/dsh-client-ui-agent-preset`、`@deepseek-ai/dsh-client-ui-trajectory`、`@deepseek-ai/dsh-client-ui-tool`、`@deepseek-ai/dsh-client-ui-chat`（tag `dsh-v0.4.1-alpha.1`，commit `c66d0951286d8351e85186dc50d660ae2703ba4c`） |
| 网页搜索图片、来源链接、网页卡参数来源、行内预览与文件媒体地址 | `@deepseek-ai/dsh-util-workspace-path`、`@deepseek-ai/dsh-client-ui-attachment`、`@deepseek-ai/dsh-client-ui-primitives`、`@deepseek-ai/dsh-client-ui-tool`（tag `dsh-v0.4.1-alpha.2`，commit `361c7c02f1cdfd9afb63042cbbdf7f909d127754`） |
| 上游仓库 | https://github.com/deepseek-ai/deepseek-harness |
| 许可 | MIT（Copyright (c) 2026 DeepSeek）——归属说明见[第三方声明](<../../THIRD-PARTY-NOTICES.md>) |
| 离线来源见证 | [40 份官方原文（覆盖 41 份副本）](<../../test/fixtures/vendor-sources/README.md>) |
| 自动来源锁 | [登记](<../../scripts/vendorSourceLock.json>)、[校验模块](<../../scripts/vendorSourceLock.ts>)、[正式回归](<../../scripts/vendorSourceLock.test.ts>) |

每份副本固定于实际核对过的上游版本。更新媒体来源时无需挪动其他版本的来源锚。
来源锁按 tag 和官方路径定位原文，校验双向文件集合、原文字节与允许适配后的摘要；枚举 `src/vendor/**/*.ts` 与 `*.tsx`，
`.tsx` 按 TSX（JSX AST）解析。规范化只处理 AST 模块说明符、注释与排版，保留字符串／模板／正则空白和 ASI 语义。锁与原文自洽不是外部签名认证。

## 子目录

- [agent-preset-registry](<agent-preset-registry/README.md>) — 内置模式词典与自定义文案解析。
- [ui-agent-preset](<ui-agent-preset/README.md>) — 模式可见性、可选项与历史元数据查询。
- [ui-attachment](<ui-attachment/README.md>) — 行内图片的去重键、可见性与展示常量。
- [ui-trajectory](<ui-trajectory/README.md>) — 失败诊断过滤、预览投影、记录身份、时间线、搜索索引、PTC 代码程序。
- [ui-primitives](<ui-primitives/README.md>) — Markdown 纯文本投影与解析语法、KaTeX→React 数学适配器、客户端语法高亮核心，以及网页搜索来源的安全链接与缩略图选择。
- [util-time](<util-time/README.md>) — 严格 Cron 字段解析 / 规范化与原文错误类型摘录，不引入时区算术。
- [util-workspace-path](<util-workspace-path/README.md>) — 绝对路径判据和文件媒体地址。
- [dsh-util-time](<dsh-util-time/README.md>) — 完整 RRULE、严格日历 / 时区 / DST 与 recurrence 结果。仅 `rrule` 的默认导入改为命名空间导入以兼容 esbuild 的 CJS / browser ESM；函数体和常量保持官方原文，差异显式登记。
- [ui-tool](<ui-tool/README.md>) — 终端退出状态解析与失败判定、PTC 子调用活动分类、图片搜索来源分类与网页卡参数 / 来源校验的官方纯函数摘录。
- [ui-chat](<ui-chat/README.md>) — PTC 派发边 `acceptsEdge` 与 `MAX_DEPTH` 的官方纯函数摘录。
- [code-language](<code-language/README.md>) — 扩展名 → 语法高亮语言表与 read 卡片短 id 的官方实现。
- [media](<media/README.md>) — 官方推理翻译状态机、全量朗读状态机、PCM 播放器、录音波形绘制器与录音提供方判定。
- [ui-schedule](<ui-schedule/README.md>) — 官方月份日历、整秒时钟、浮层结构与点外关闭。

常驻约束（不许手改、允许的偏差、消费方要求、升级先 diff）见 [AGENTS.md](AGENTS.md)，本页不重复。

## 升级 DSH 时怎么重新同步

`dsh:watch` / `dsh:check` 只追踪服务端契约包，不监控 UI 语义。现在标准 `npm test` 另有**离线 vendor 来源锁**，旧的「这里只能手工发现漂移」口径不再适用；但它不会自动联网升级。

1. 显式选择新 tag／commit，逐一 diff 官方与本地实现，审查文件头允许适配是否仍成立；不要只更新摘要求绿。
2. 对确需更新的实现整份同步，再重做获准适配；同步对应官方原文字节与[锁登记](<../../scripts/vendorSourceLock.json>)。保留固定 tag／SHA，不用不稳定的 HEAD。
3. 先跑离线来源锁与[适配回归](<../../scripts/trajectoryVendor.test.ts>)，再跑 `npm run typecheck`、`npm test`、`npm run build`、`git diff --check`。
4. 真实日志对拍**另需当次授权**。获准后用显式 `--source <指定文件>`；`missing`、覆盖缺口与错配分列，不能只报「错配 0」。标准测试不读取用户日志，也不默认扫描家目录。
5. 同步本文件、子目录索引与[第三方声明](<../../THIRD-PARTY-NOTICES.md>)。官方入参增字段时在[宿主适配层](<../webview/trajectoryVendor.ts>)补真实填充路径，不污染 vendor 接口。
