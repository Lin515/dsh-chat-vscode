# src/vendor/ui-schedule/ — 官方自动化时间选择器

固定于 DeepSeek Harness `dsh-v0.4.0-rc.1`（`a27af8b2726eccfcbdbffc1c79b5100248bb81bc`，MIT）。
来源为 `packages/client/ui-schedule/src/client` 和 `packages/client/ui-primitives/src/client`；原文字节与本地允许补丁在[来源锁](<../../../scripts/vendorSourceLock.json>)登记，归属见[第三方声明](<../../../THIRD-PARTY-NOTICES.md>)。

- [DatePicker.tsx](<DatePicker.tsx>) — 周一起始的月历、月切换、日期选择、日期键盘光标。接入规则时区的当天，按现有一次性规则的合法年份保留四位年；额外支持键盘翻月与翻年。
- [ClockPicker.tsx](<ClockPicker.tsx>) — 逐列选择并组合 `HH:MM:SS`，复用官方键盘游标；扩展仅补可见列名、完成按钮和独立列滚动。
- [PickerPopover.tsx](<PickerPopover.tsx>) — 共用的 `body` portal、对话框和点外关闭桥接；定位、主题、Tab 交接走扩展接缝，不使用 DSH Web 的 CSS anchor 回退表。
- [useDismissOnOutsidePointer.ts](<useDismissOnOutsidePointer.ts>) — `ui-primitives` 的原样 hook，将触发器与 portal 内容均视为内部。

消费入口是[日期时间字段](<../../webview/components/ScheduleTimingPicker.tsx>)及[浮层接缝](<../../webview/schedulePickerSurface.ts>)。未复制官方 `TaskEditorFields`：整个表单依赖官方工作区、规则控件、翻译槽位和 `TimingDraft` 模型，包含扩展并不使用的 RRULE preset 政策。扩展使用已有时间字段和 parser，且所有墙钟档都显示秒；选择器不调用 RPC，时间回写后仍按原创建／编辑的规则保存。
