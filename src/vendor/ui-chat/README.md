# src/vendor/ui-chat/ — 聊天会话节点的官方纯函数

来源：`ptc-edge.ts` 摘自 `@deepseek-ai/dsh-client-ui-chat@0.4.1-alpha.1`（tag `dsh-v0.4.1-alpha.1`，commit `c66d0951286d8351e85186dc50d660ae2703ba4c`）。
许可、来源锁与升级流程见[上级索引](<../README.md>)；改写约束见[AGENTS.md](<../AGENTS.md>)。

- [ptc-edge.ts](<ptc-edge.ts>) — 摘录官方 `src/client/conversation-nodes/tool.ts` 的 `MAX_DEPTH` 与 `acceptsEdge`，函数体逐字相同。`acceptsEdge` 判定 PTC 派发边能否挂接：子调用只能有一个父调用、父子不能相同、父链与子树均不得成环，且父链深度与子树最大深度之和不超过 `MAX_DEPTH`。仅导出两者，并用本地最小 `ToolState` 类型壳（`calls.parents` / `calls.children`）替代官方装配类型。
