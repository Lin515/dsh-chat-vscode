# 自动化任务（DSH `schedule`）的管理面

**本文是什么**：本扩展对官方自动化任务的**消费口径**与**界面管理能力**——数据来自哪一条
请求、代际怎么判、编辑的乐观并发怎么走、哪些动作必须先取得用户确认。**什么时候读**：
改动 `src/dsh/scheduleView.ts`、`src/shared/schedule.ts`、`src/webview/components/Schedule*`
或 `src/dsh/controller.ts` 里 `schedule` 那几段之前。契约原文见
[DSH API 参考的自动化任务管理](<dsh-server-api.md>)，版本对齐与兼容层登记见
[版本兼容](<dsh-compat.md>)。

## 一条数据流，两种视图

宿主只读官方**零形参**的 `schedule/catalog`，把**整份全局目录**落进会话域
（`scope.schedules`），再用同一张字段表投影当前范围内的任务。理由：

- 宿主应保留完整条目及编辑基线；不能按当前会话或根目录改写缓存，否则范围放宽后会丢任务。
- 目录参数里没有会话，服务端每次返回的都已经是权威全量；再发一次「全局」请求只会多出
  两份互相打脸的清单（各自的读取状态、各自的迟到帧）。

有显式 VS Code 根时，自动化与工作区管理使用同一套**有效主目录**范围，不按附加目录匹配；
无根时保留全局视图。创建目标以明确的 `workspaceId` 为准；绑定会话优先取正式成员关系，
正式成员帧尚未到达时使用创建回执的临时归属，与 `SessionWorkspaceMembership.workspaceOf` 一致，
不能因为它的历史 `cwd` 恰好命中就显示范围外工作区的任务。未分组的明确 `cwd` 和旧端点
按实际目录比较，不据此推断工作区；未指定目录的宿主默认目标仍可见（若有已归属的复用会话，
按该会话范围判断）。未知的显式目标不能当作宿主默认。范围变化只更新投影，不重读目录；
「全部任务」和入口指示灯都基于这份可见目录。

有显式根时，宿主按同一规则下发 `scheduleSessionIds`。选择器与窗口列表取交集，只有范围内的
当前会话可以补入；已选但失效的会话只作禁用占位。无根时不限制，空数组则表示没有可选会话。
旧代改时间、新代编辑、删除、立即运行和暂停 / 恢复均在转发前检查**原任务**是否仍在范围内，
即使只改名称或改投可见目标也不例外。创建和改投还要检查新目标。越界时按原操作号返回
`invalid_target`，不发送 RPC。

「本会话」在可见目录上**继续派生过滤**：`scheduleForSession(items, sessionId)` 按
`scheduleInvolvesSession` 判断——与官方 `taskInvolvesSession` 同口径，**相关会话集合与
投递落点是「或」**：`involvedSessionIds.includes(sessionId) || taskSessionId(item) === sessionId`。
空的相关集合不是「与任何会话都无关」：目标落点恰好是当前会话时，这条任务仍属于这里；
只有两边都不匹配才为假。`new` 目标的落点是最近一次投递的目标会话（服务端首次投递前为空），
`new_once` 是预留的会话 id，`session` 是目标会话本身；旧代目录没有 `target` 时退回原始绑定
`sessionId`。相关会话集合描述「谁的相关任务」（创建者、编辑过的人等），投递落点描述
「投给谁」——两者都算这条任务在这个会话里可见。

## 代际：按形状判，空目录才探针

任务管理端点分两代：

| 能力 | 新代（0.2.2-rc.1 起） | 旧代 |
|---|---|---|
| 目录 / 执行记录 | `schedule/catalog`、`{request:{id,…}}` 的 history | 同左，但条目带 `sessionId` / `inactive` |
| 改时间 | `schedule/edit` 的 `patch.timing` + `expectedUpdatedAt` | `schedule/update` 的完整 `expected` |
| 删除 | `schedule/edit` 的 delete 分支 | `schedule/delete` |
| 创建 / 立即运行 / 暂停恢复 / 名称 / 指令 / 目标编辑 | `schedule/create`、`schedule/run`、`schedule/edit` 的完整 patch | **没有** |

判据（`scheduleCapabilityOf`）：

1. 目录里任何一条带 `target` / `involvedSessionIds` → `modern`；
2. 目录非空但没有这些成员 → `legacy`；
3. 目录为空 → 用**零形参只读**的 `schedule/deliveryLimits` 探一次：拿到有效的
   `newSessionIntervalSeconds` 才算 `modern`；只有**明确的 `endpointAbsent`**（404/405 一类
   网关证据）才算 `legacy`；传输失败、超时、5xx 一律 `unknown`。

`unknown` 不下结论：界面允许试一次创建（真 404 会被宿主降级为 `legacy`，入口随之消失），
但不声称「这个版本不支持」。**不许**用有副作用的请求（创建 / 编辑一次）去试代际——那会把
一次能力探测变成一次真实的写入。

旧代目录不暴露创建、立即运行、暂停恢复与目标编辑；既有「改时间 / 删除 / 执行记录」保留。
这条规则由 `scheduleCapability` 与每条的 `api === 'edit'` 双重把关。

## 目标代际：旧 `cwd` 与新版 `workspaceId`

0.4.0-alpha.1 起，`new` / `new_once` 的 `target.create` 用 `workspaceId` 指定工作区；
`create.cwd` 改表示「不属于任何工作区的目录」，一个目标两者最多有其一。旧服务端只取
`cwd` / `agentPreset`，未知的 `workspaceId` 会被静默剥离。因此宿主按连接记录
`scheduleWorkspaceTargets`，随 `scheduleProjects` 同一 patch 下发：

- 只有当前连接 `workspace/follow` 的完整 `baseline` / `replace` 带新版形状
  （`environments` 数组，或非空 items 全部带 `defaultEnvironmentId`）才为真；
  不从 upsert 猜，也不看请求成败。
- 连接清理、断线离开 connected、新开 workspace 流时立即清零并广播，直到下一份完整
  baseline 到达。未确认时界面继续用旧目录下拉（`cwd` 值）；已读到 `workspaceId` 的
  草稿在断线期间目标选择只读，避免把新版字段发给可能换回的旧服务端。宿主在
  `schedule/create` / `schedule/edit` 转发前再拦一道：未确认能力的请求带
  `workspaceId` 或目标已离开显式根范围时回 `invalid_target`，不调用服务端。
- 新版候选与默认值来自 `scheduleWorkspaceChoices`，值必须是 `workspaceId`；
  同名或同目录的工作区按 id 全部保留，不再按路径去重。下拉显示标题与主目录；标题和
  路径都相同的候选再追加**完整** `workspaceId`（`scheduleWorkspaceOptionLabels`），
  截断前缀会撞，不能拿来区分。旧代仍用 `scheduleProjectChoices` 的路径候选。
- `ScheduleEditorDraft` 同时保存 `workspaceId` 与 `cwd`。`scheduleTargetRequest`
  只发其中之一：有 `workspaceId` 时不发 `cwd`，没有时才用 `cwd`；宿主
  `targetFromWire` 也拒绝同时带两者的请求。只改名称时目标组不算变化，不重写已迁移的
  `workspaceId`；改选工作区只发 `workspaceId`，换工作区不沿用旧 `agentPreset`，
  工作区没变（旧代是目录没变）才保留。未分组目录（新版只有 `cwd`）在草稿里原样保留，
  只改名称 / 指令仍不发 `target`。在 `new` 与 `new_once` 之间切换并沿用原未分组目录时，
  不要求它出现在候选中；宿主仍检查原任务与新目标的范围。
- 冲突重放把目标组当成一组：用户改过目标就保留草稿的目标（含 `workspaceId`），没改过
  才跟随最新目录。新建卡在用户未触碰目标时补迟到默认值：默认取标题为
  `default-workspace` 的可见工作区，否则首项；已有具体落点或用户选过「未分组」时不再
  被注册表变化覆盖。若选中的工作区后来不可用，保留原 ID，要求用户重选后才能提交。
  新建卡默认「新建并复用」，切到现有会话时仅在当前会话可选时默认选中它。当前会话的调度候选优先用
  标题栏的实时标题（没有真实标题才沿用列表标题），不改写历史列表。

## 编辑：基线与并发

新代的比较基准是**用户开始编辑那一刻**看到的 `updatedAt`（`base`），不是宿主现读的值：

- 判「有没有改」与装配 `patch` 都相对**基线**（`scheduleEditorDirty(draft, base)` /
  `schedulePatchOf(draft, base)`），不是相对最新目录。后台只改了别的字段时，草稿与基线
  都没变，界面不会凭空出现「有未保存的修改」；用户只改名称时 patch 也只带名称，不会把
  别人刚改的指令 / 目标当成自己的修改再提交回去。状态机在 `webview/scheduleEditorState.ts`。
- 后台刷新（`schedule/changed`、重连）只更新目录；**没有本地修改**时草稿与基线一起跟上
  最新值，有未保存修改时两者都保留（覆盖草稿会吞掉用户输入，替换基线会让他的修改凭空
  变成「相对新值」的差异）。
- 提交时把那份基线随请求带回（缺失明确发 `null`）。宿主不替换它——现读会让「保存时才发现
  别人改过」变成一次静默覆盖。
- 目录里的 `updatedAt` 已经不等于基线且草稿确实改过东西时，界面显示冲突说明与
  「重新应用我的修改」（`scheduleReapplyDraft`）：逐字段组比较草稿与基线，改过的那组保留用户
  的值、没改的那组换用最新值。整份草稿覆盖最新值会把别人刚做的修改悄悄改回去。
- **保存成功**时宿主先读回权威目录、再发结算帧；界面把草稿与基线一起换成刷新后的那一版
  （`scheduleEditorState` 的 `saved` 动作）。只清失败提示、不推进基线，下一次刷新就会把
  「自己刚保存的那一版」误判成冲突。等待结算期间表单只读，因此这次替换不会吞掉新输入。

一次性（`at` / `after`）的时间差异与官方 `taskDraftPatch` 一样，先把当前草稿与从基线生成的
草稿做**相同的提交形态转换**再比较（本扩展用 `scheduleChangeFromDraft`）：编辑器是整秒控件，
目录时钟带毫秒，不能只把一边截成整秒再与另一边的 `.mmm` 文本比较。否则刚读取的任务就会
被误判为有未保存修改，连带禁用删除 / 暂停 / 运行，也阻止后续权威目录更新草稿。
回归覆盖 `at` / `after` 的 `.000` 与非零毫秒、只改名称不重写时间、真实日期 / 时间 / 时区修改，
以及中英文展开 / 折叠状态的三个操作按钮。

cron 的「有没有改」与「提交什么」都走**官方规范式**：`src/shared/cron.ts` 的
`canonicalCronExpression` 是从官方 `packages/util/time/src/cron.ts` 的
`parseCronExpression` 及其纯字段闭包摘录的同一份实现（只适配失败形状，不另写语法或 STAR
归约，不引入 Temporal 与时区 / 发生时刻算术；来源锁随 vendor 摘录登记）。于是
`1,2,3,4,5` 与 `1-5`、前导零 `07` 与 `7`、星期日 `7` 与 `0` 都是同一条规则，不算修改；
提交也发规范式，避免服务端再改写一次。STAR 标记**不参与归约**：`0 9 * * *` 与
`0 9 1-31 * *` 在 Vixie 的日 / 星期 AND-OR 判定下不是同一条规则，规范式保留前导 `*`。
非法的表达式**保持 dirty**，保存时仍由字段级校验（`cronFieldError`，中英文指名哪一段坏了）
拒绝——不能因为两侧都读不出就把它当成「已完成」。

RRULE 与一次性时刻的有效性**直接用官方 parser**，不写第二套日历 / 时区 / DST 判断
（`src/shared/scheduleRule.ts`）：

- `RRule.parse(text, { rejectIneffectiveSetPositions: true })` 与官方 `taskDraftIssue`
  同一入口：两行 DTSTART/RRULE 形态、DTSTART 的 `Z` 或显式 `TZID`、TZID 必须是 UTC /
  IANA Area/Location、年份 0100–9999、真实日历、DST 缺口里的 DTSTART、FREQ / INTERVAL /
  COUNT / UNTIL（UNTIL 必须是 UTC `Z`）、WKST 与全部 BY 段的范围 / 去重 / 组合、BYSETPOS
  上界与「周期只有一个候选时 BYSETPOS 无效」、一个周期最多 10080 个候选的密度上限；
- 一次性草稿按官方 `timingFromDraft` 的同一形态（`DTSTART;TZID=…` +
  `FREQ=DAILY;COUNT=1`）交给同一个 parser，因此不存在的日期、DST 春季缺口都会被拦下，
  秋季重叠按 parser 的「取较早一次」接受；
- `daily` / `weekly` / `cron` 的时区走官方 `canonicalizeTimeZone`；`once` 的时区错误报
  `invalid_time_zone`，时间本身不存在报 `invalid_rule`；
- RRULE 的 dirty 与提交都取官方 `RRule.expression`：只归一化两行的首尾空白与空行，
  不改写字段顺序或 BY 写法，因此「只多一行空白」不算修改；
- 拒绝档沿用服务端 `domain.ts` 的映射：`syntax` → `invalid_rule`、`time_zone` →
  `invalid_time_zone`、`density` → `frequency_too_high`；界面展示规则本身不合法时应优先用
  规则级提示，而不是把密度问题说成「间隔小于 60 秒」；
- 未来时刻、发生时刻枚举与「下一次触发不存在」**不**在本地判断（官方 `taskDraftIssue`
  同样把 `not_future` 留给 Host），服务端仍是权威。`daily` / `weekly` 没有保存规则锚点
  日期，本地无法复现官方对「锚点日期 + 时钟落在缺口」的那一条检查；这条差异只在编辑
  跨 DST 的锚点日时出现，提交后由服务端裁决。

**未触碰的已存坏规则保持原样**（官方 `taskDraftIssue` 在 `changes.timing === undefined`
时直接放行）：只改名称 / 指令 / 目标不触发规则重写，也不因存储里的旧坏文本禁用保存；
只有用户真正改到时间那一组时才用上面的 parser 校验。界面对应的入口是
`scheduleTimingIssue(timing, base?)`：创建时省略基线做完整校验，编辑时传入比较基线，
时间组没变就返回 `undefined`。

`patch` 只带**真正改过的字段**（名称 / 指令 / 目标 / 时间 / `active`），由
`schedulePatchOf` 装配：时间没动就不带 `timing`（否则一次只改名称的保存会把时刻重新锚定），
目录没变就不带 `target`，并保留原来的 `agentPreset`——只改名字的用户不该丢掉他选的预设。

目标切到「发往会话」时必须选中一个会话：下拉框在没有匹配项时只显示第一项、提交的仍是
空 id，因此界面给空值一个占位项并显示 `invalid_target` 说明、同时禁用保存
（`scheduleTargetError`）。已存的目标会话不在当前列表里（归档 / 别的目录）时原样保留为
一项，不让下拉框显示成别的会话。

旧的「改时间」端点仍按原样使用读取时留下的完整规则原文（`scope.scheduleExpected`），
两代在同一界面里并存，互不影响。

## 变更入口的串行与权威条件

所有同一行的变更共用一个 `busy`（等待结算 / 删除等待 / 目录读取中），删除按钮不能只看
自己的删除阶段——否则保存 / 运行 / 暂停在飞时再点删除，两个操作会各自记账、互相覆盖
等待态。可用性判定集中在 `webview/scheduleControls.ts`（纯函数，离线可断言），与官方
`TaskDetail` 同口径：

- 目录读取中 / 读取失败 / 代际未知时不是权威目录：保存、暂停、删除、立即运行都不可用
  （字段仍可继续填）；代际未知时保存按钮**禁用并显示说明**，不是可点但静默返回。
- 删除与暂停还要求没有未保存修改、没有正在执行；已结束的行不显示暂停。
- 表单字段只在等待结算、删除中、目标会话执行中时只读。

## 迟到帧：三层隔离

一次请求的结果只属于**发它的那个上下文**：

1. **读取代号**：`scope.schedulesEpoch` 每次目录读取自增。同一个域可能同时有正式读 + 后台
   刷新 / 变更后的重读在飞，先发的旧读晚回来不许覆盖后发那次已经落地的结果（成功、失败与
   空目录探针的每条 `await` 之后都比对）。
2. **视图 / 域 / 客户端绑定**：结算帧发出前比对 `scopeOfView(viewId) === scope`、域仍在表里、
   客户端没被换掉；执行记录与投递间隔读取在 `await` 之后同样比对，迟到的结果直接丢弃。
   变更请求 `await` 之后的**副作用**（读回目录、把变更响应并回目录、给域降级）走同一个
   判据（`scheduleMutationCurrent`）：旧连接的一次 404 **不得**给当前域降级成旧代，也不许
   用新客户端去读旧域的目录。界面的投递限制缓存（含端点缺席与读取失败）在切会话或客户端
   身份变化时清空；客户端身份沿用宿主的 `images/scope` 通知，同一身份的重复通知不清空。
   新范围按需重新读取，不能因旧缓存已有值而跳过。
3. **操作标识**：界面每次请求带一个 **webview 生命周期内唯一、单调递增**的 `opId`
   （`webview/scheduleOps.ts` 的模块级发号器；行卸载重挂、新建卡重开、执行记录请求共用
   一个序号），宿主原样回显。界面只让 `scheduleResultSettles(pending, frame)` 为真的那一帧
   结算自己的等待态——种类不同、非创建操作的任务 id 不同、`opId` 不是当前这次，都不结算。
   创建在请求时还没有 id，回帧带新 id 也算同一次；旧宿主不回 `opId` 时退回按种类与 id
   匹配（唯一的兼容退路）。执行记录的回帧必须与**最近一次请求**的 `opId` 相等，迟到或
   对不上号的整帧丢弃。
   `code`（任务不存在 / 游标失效）是这次读取的**终点**：同一次展开里不再自动重发，否则
   每收到一帧就再发一次，成为无上限往返；界面保留手动重试，收起后再展开会重读一次第一页
   （`scheduleHistoryShouldLoad`）。失败与宿主不可用同样只由手动重试收场。

真到了「帧回来时上下文已经换了」的地步，仍发一帧带 `code: 'stale'` 的失败：界面据此说
「未确认」，而不是把一次没落定的请求说成成功或失败，也不会永远停在保存等待态。

## 立即运行：不是更改计划

`schedule/run` 立刻投递一次，**不消耗、不移动原计划时刻**；它会在目标会话触发一条用户消息，
可能执行模型并消耗 token。因此：

- 必须由用户在界面里**明确确认**（就地确认块里写明后果），不做任何自动触发；
- 有未保存修改、`executionActive`、投递间隔未到、目标会话已归档、或目录/代际不是权威
  （读取中、读取失败、代际未知）时按钮不可用；旧代**整块不出现**（不是灰一个永远点不动的
  按钮）；
- 归档判据只认**肯定证据**：目标会话出现在宿主的归档列表里（`archivedSessions`）。
  「不在活跃会话列表里」可能只是别的目录，不能据此判归档；`new` 目标每次新建会话，不参与
  归档判定；
- `schedule_execution_pending` 是**正常的等待**（同一任务另一次执行还占着位置），用单独一句
  文案说明，不报成故障；`schedule/target-archived` 单独一句「目标会话已归档」。

宿主只转发与结算，绝不自己发起。

## 运行状态与限制

目录条目自带两位实际状态，界面必须如实展示：

- `executionActive`：最近一次投递仍在目标会话里排队或执行（`new` 目标不设这一位）；
- `deliveryFloorEndsAt`：最小投递间隔的结束时刻。**下一次运行时刻**取它与其计划时刻的较晚者
  （`scheduleNextRunAt`），不能报一个比 floor 更早的时间；面板里的时钟每秒重采样真实时刻，
  倒计时不依赖目录更新，后台节流后不累计漂移（与官方 `ScheduleCatalogAction` 展开态同口径）。
  空目录 / 面板卸载时停表；floor 结束那一刻仍额外叫醒一次，让「立即运行」准时恢复可用。

`schedule/deliveryLimits` 的 `newSessionIntervalSeconds` **只约束 `target.kind === 'new'`**
（每次投递都新建会话）：`new_once` 首次建会话之后复用同一个会话，不受这条间隔限制。因此说明
只在目标选为「每次新建会话」时显示并按需读取，本扩展**不新增**同名扩展配置——服务端给的默认
60 秒就是权威值。

### 时间用哪个时区读

两处口径必须分开（与官方 `formatScheduleAbsolute` / `recordTimeZone` 一致）：

- **下次运行**（列表与详情摘要）按**读者设备时区**读：读者拿它和自己的钟表对时。规则自己的
  时区只出现在频率行（规则时区 ≠ 系统时区时才附标签），`scheduleFrequency` 与
  `formatScheduleStamp` 的本地实现是仓库自己的写法（固定两位、24 小时制；cron / rrule 显示
  原文），不宣称与官方逐字等价。
- **执行记录**按**规则自己的时区**读：`recordTimeZone` 摘录自官方同名函数（daily / weekly /
  cron 用存的 `timeZone`，rrule 用 `DTSTART;TZID=…`，一次性与固定间隔没有规则时区、按设备
  时区读）。两处不能共用同一个「规则时区」——那会让列表把规则时区的钟点当成读者钟点，rrule
  的执行记录又会丢掉 TZID 退回设备时区。

## 界面结构

- `SchedulesSection`：视图切换（本会话 / 全部任务）+ 状态筛选 + 新建入口 + 行清单；
- `ScheduleRow`：摘要、暂停恢复、删除（两段式确认）、编辑表单、立即运行确认块与执行记录；
- `ScheduleEditor`：名称、指令、投递目标（已有会话 / 新建并复用 / 每次新建，新建类目标可选工作区）
  与运行时间规则（一次 / 固定间隔 / 每天 / 每周 / cron / RRULE），创建与编辑共用；
  旧代只放开时间字段（`basicDisabled`）。
- `ScheduleTimingPicker`：一次性日期和一次性 / 每天 / 每周的秒级时钟复用官方选择器；
  使用编辑器主题和字号，浮层随抽屉滚动定位。日期按规则时区标记今天，时分秒分别可选。
  选值只写草稿，保存仍走原有校验。Esc 仅收起浮层并把焦点还给字段，不关闭抽屉。
- 目标会话候选包含**空壳会话**（`blank`）：官方候选就是全部 `sessions.ids`，按「有没有内容」
  筛掉会在界面上凭空少一个用户看得到的会话。
- 新建任务的默认时刻是「一小时后的**整分**」（`…:00`，官方 `defaultTiming` 口径），不是打开
  表单那一刻的秒位。本次创建的成功结算回帧到达后自动收起新建卡；失败则保留草稿和错误提示，
  迟到或不匹配的回帧不关闭卡片。
- `new` / `new_once` 的目标选择分两代：新版用 `workspaceId` 候选（同名 / 同目录都保留，
  重名同路径追加完整 ID 供辨别；已删除或移出范围的工作区显示「工作区不可用」，未选为「未分组」），
  默认取 `default-workspace` 标题项否则首项；旧代才显示目录候选，先取 Workspace 注册表，
  再合并会话 `cwd` 回退，按路径去重并保持注册顺序。注册表基线、增删改序、能力位与连接
  清理经 `scheduleProjects` / `scheduleWorkspaceTargets` 专用桥传递，缺键不改、`null`
  清空、`[]` 表示已知空表，旧连接迟到帧不回填。新建草稿只在用户尚未选择目标时补入迟到
  的默认项，用户已选的「未分组」不被覆盖。

样式类在 `src/webview/styles/app.css` 的自动化任务段（`.schedule-toolbar`、`.schedule-tab`、
`.schedule-chip`、`.schedule-confirm` 等），按 flex 布局容纳英文，不按字数定宽。窄侧栏用
`npm run preview` 的真实旧代夹具观察：预览页的根宽度是可配置的（`?width=320`，默认 420 是
模拟侧栏宽度），不要把「视口比默认根窄」当成组件把页面撑宽——旧代夹具在 320 宽、中英文下
的工具条与详情表单都没有横向溢出；「新建任务」卡只在代际未判明时出现，320 宽实测右边缘
仍在根内（306 / 320），其现代字段由离线 SSR 断言覆盖。

## 来源与改动边界

新代纯函数与官方 `packages/client/ui-schedule`（目标版本 `dsh-v0.2.2-rc.1`，commit
`66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db`）的同名口径对齐：`taskNextRunAt`、
`taskSessionId`、`taskInvolvesSession`、`taskDraft`、`taskDraftPatch`、`reapplyTaskDraft`、
`draftTarget`、`taskDraftIssue` 的判定规则逐条保留，落在 `src/shared/schedule.ts`、
`src/dsh/scheduleView.ts` 与 `src/webview/scheduleEditorState.ts` / `scheduleControls.ts`。
其中 `taskInvolvesSession` 是**逐条照搬**的「相关会话集合或投递落点」，不是本扩展的改写；
`TaskDetail` 的 `runHeld` / 保存 / 删除 / 暂停禁用条件也逐条落在 `scheduleControls.ts`。

两处是**摘录**（不是本地重写，来源随 `src/vendor/util-time` 的摘录一起锁）：

- `recordTimeZone`（官方同名函数）：只做字段收窄适配（本仓库 `rrule` 可选），rrule 的 TZID
  判定与官方一致；
- `canonicalCronExpression`（官方 `parseCronExpression` 及其纯字段闭包）：只适配失败形状，
  语法与 STAR 归约沿用官方实现。

RRULE 与本地时刻的校验不是摘录，而是**整份官方原文副本**：`src/vendor/dsh-util-time/`
下的 `rrule.ts`、`instant.ts`、`recurrence.ts` 与 `@deepseek-ai/dsh-util-time@0.2.2-rc.1`
（commit 固定同前）逐字相同，只去掉同目录相对 import 的 `.ts` 后缀；另外 `rrule.ts` 有一处
**导入绑定**适配：`import rrulePackage from 'rrule'` 改为命名空间导入，因为 esbuild 对带
`__esModule` 的 CJS 产物不补 `default`，而 webview 的 browser 构建又会取该包无 `default` 的
ESM 入口；函数、常量与校验体不变。运行期依赖是两个与官方
`packages/util/time/package.json` 一致的精确版本（`@js-temporal/polyfill@0.5.1`、
`rrule@2.8.1`）。`src/shared/scheduleRule.ts` 只做拒绝档映射与一次性草稿的形态拼装，不复制
日历、时区或 DST 判断；官方的发生时刻算术虽然在副本里，但界面只调用 `RRule.parse`，
不驱动投递。显示格式仍是本仓库自己的实现。

显示格式（频率句子、绝对时间文本、cron / rrule 的呈现）是本仓库自己的实现，**不声明**与官方
`schedule-format.ts` 逐字等价：cron 显示规范表达式而不是句子式描述、rrule 显示原文、时钟固定
两位 24 小时制。官方实现的运行期依赖（slot / store / 品牌类型）不引入。

官方实现依赖它自己的 slot / store 与品牌类型，本扩展改为自己的视图模型与纯函数接口，
不引入官方 UI 组件的运行期依赖；界面按本仓库既有自绘风格实现，没有逐字复制官方组件。

**本轮四项对齐之外的界面差异**：`TaskManagerPage` 的搜索与批量清除已结束任务的入口；
模型侧 `schedule_create` / `schedule_turn` 卡片的呈现；
旧代（0.1.x）服务端的真实往返未实测；`daily` / `weekly` 没有保存官方 guided 草稿里的锚点
日期，本地无法复现「锚点日期 + 时钟落在 DST 缺口」这一条官方检查；本地 RRULE 输入框只接受
RRULE 原文，官方 advanced 框在不以 `DTSTART` 开头时还会把输入当 cron 表达式校验（本地 cron
是独立输入档，时区行也不同），这是界面分档差异而不是校验放宽；RRULE 的**实际推进**
（`next` / `resolve`）仍只在服务端执行，离线证据只覆盖解析与校验。这些属于独立范围，不与
本轮修复混做。

## 验证边界

离线回归在 `scripts/schedule.test.ts`（线格式、频率、时间编辑、cron 规范式与 dirty、
RRULE 官方接受/拒绝集与 TZID / UNTIL / 密度、一次性真实日历与 DST 缺口、旧代兼容）、
`scripts/scheduleManage.test.ts`（目录字段、归属过滤、请求体校验、客户端载荷、宿主接线、
界面接线与文案；`workspaceId` 往返、互斥、迁移目标保留、未分组目录、同名同目录候选）
与 `scripts/scheduleEditor.test.ts`（编辑状态机、变更入口策略、结算账本、
执行记录的读取终点与重展开、时区口径、未触碰坏规则短路、RRULE 行空白噪声、目标会话候选
与空壳会话、选中会话的渲染、归档目标提示）以及 `scripts/scheduleConcurrency.test.ts`
（驱真控制器 + 假客户端：成功结算前先读回目录、迟到上下文不写当前域 / 不降级 / 不换客户端
读旧域）。这些是**纯离线**断言：不启动真实 DSH、不发送模型消息、不调用真实 `schedule/run`。
真实服务端的端到端行为（限流时序、归档目标、RRULE 的实际推进）不在离线证据范围内，需要时
按当次批准单独验证。
