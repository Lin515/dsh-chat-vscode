# src/vendor/ui-tool/ — 工具状态的官方纯函数

来源：`terminal-status.ts` 摘自 `@deepseek-ai/dsh-client-ui-tool@0.2.2-rc.1`，固定 commit `66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db`；`sub-call-activity.ts` 来自同包 `0.4.1-alpha.1`（tag `dsh-v0.4.1-alpha.1`，commit `c66d0951286d8351e85186dc50d660ae2703ba4c`）。
[search-image.ts](<search-image.ts>) 与 [web-card.ts](<web-card.ts>) 来自同包 `0.4.1-alpha.2`（tag `dsh-v0.4.1-alpha.2`，commit `361c7c02f1cdfd9afb63042cbbdf7f909d127754`）。
许可、来源锁与升级流程见[上级索引](<../README.md>)；改写约束见[AGENTS.md](<../AGENTS.md>)。

- [terminal-status.ts](<terminal-status.ts>) — 摘录官方 `src/client/tool/models/terminal-card-model.ts` 的 `parseExitStatus` / `terminalFailed`，函数体逐字相同；仅导出解析函数、把模型依赖替换为最小结构类型壳。信号优先，识别负退出码与显式 `null`，运行中不判失败。
- [sub-call-activity.ts](<sub-call-activity.ts>) — 官方 `src/client/tool/models/sub-call-activity.ts` 的完整副本：内置工具名到共用活动（`SubCallActivity`）的分组表、`subagent_<preset>` 前缀规则，以及 `sharedSubCallActivity` 的“全部子调用同一活动才命名，空表、混合或未知工具返回 undefined”判定。仅把跨包 `ToolCallBlock` 类型 import 换成只读取 `name` 的本地最小结构，分组表与函数体逐字相同。
- [search-image.ts](<search-image.ts>) — 官方 `src/client/tool/models/tool-call-model.ts` 的 `SearchImageSource` / `searchImageSource` 摘录；函数体逐字相同，用于图片搜索来源分类与纯图无查询摘要。
- [web-card.ts](<web-card.ts>) — 官方 `src/client/tool/models/web-card-model.ts` 的 `validSearchArgs`、`webSourceImage`、`webSources` 与来源类型摘录；函数体逐字相同，来源图片按官方口径校验 `originUrl` 后不保留。

[shared/toolMeta.ts](<../../shared/toolMeta.ts>) 与 [shared/ptcActivity.ts](<../../shared/ptcActivity.ts>) 只做形状适配 / 转导出，聊天行和终端卡片共享同一份退出状态事实，PTC 程序调用的子调用活动分类直接消费官方副本。正式回归见[toolMeta.test.ts](<../../../scripts/toolMeta.test.ts>)；原始完整上游文件也登记为离线来源见证，不依赖本机官方 checkout。
