/** 在离线 DOM 内驱动生产 ScheduleEditor，自带几何夹具，不读取宿主或真实数据。 */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { scheduleChangeFromDraft, scheduleCreateDraft, zonedWallClock, type ScheduleTimingDraft } from "../src/shared/schedule";
import { ScheduleEditor } from "../src/webview/components/ScheduleEditor";
import { attachEscapeFallback, ESC_LAYER, registerEscapeLayer } from "../src/webview/escapeOwner";
import { revealClockOption } from "../src/webview/schedulePickerSurface";
import { dictionaryFor, LocaleContext, type Locale } from "../src/webview/texts";

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function equals(actual: unknown, expected: unknown, message: string): void {
  check(actual === expected, `${message}：期望 ${String(expected)}，实际 ${String(actual)}`);
}

function element<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T {
  const found = root.querySelector<T>(selector);
  check(found, `缺少 {{${selector}}} 元素`);
  return found;
}

function key(target: Element, key: string, options: KeyboardEventInit = {}): void {
  flushSync(() => target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options })));
}

function click(target: HTMLElement): void {
  flushSync(() => target.click());
}

export async function run(): Promise<void> {
  const host = document.body.appendChild(document.createElement("div"));
  const outside = document.body.appendChild(document.createElement("button"));
  const root = createRoot(host);
  let draft = scheduleCreateDraft();
  let disabled = false;
  let locale: Locale = "en";
  let drawerDismissals = 0;
  const release = registerEscapeLayer({ priority: ESC_LAYER.drawer, consume: () => { ++drawerDismissals; return true; } });
  const detachEscape = attachEscapeFallback({ isConversationForeground: () => false, isRunning: () => false, stop: () => {} });
  const draw = () => root.render(
    <LocaleContext.Provider value={locale}>
      <ScheduleEditor idPrefix="task" draft={draft} disabled={disabled} basicDisabled={false} allowRrule
        texts={dictionaryFor(locale)} sessions={[]} currentSessionId={undefined} storedTargetSessionId={undefined}
        onChange={(value) => { draft = value; draw(); }} />
    </LocaleContext.Provider>,
  );
  const seed = (values: Partial<ScheduleTimingDraft>) => {
    draft = { ...draft, timing: { ...draft.timing, ...values } };
    flushSync(draw);
  };
  const dateTrigger = () => element<HTMLButtonElement>("#task-date");
  const timeTrigger = () => element<HTMLButtonElement>("#task-time");
  const focused = () => document.activeElement ?? outside;
  const dialog = () => element<HTMLDivElement>("[role=dialog]");
  const expectClosed = () => equals(document.querySelector("[role=dialog]"), null, "浮层已关闭");

  try {
    seed({ date: "2028-01-31", time: "17:41:53.123", timeZone: "Europe/Berlin" });
    let anchorTop = 40;
    dateTrigger().getBoundingClientRect = () => new DOMRect(68, anchorTop, 110, 30);
    key(dateTrigger(), "ArrowDown");
    equals(dateTrigger().getAttribute("aria-controls"), dialog().id, "触发器关联实际弹窗");
    equals(dialog().parentElement, document.body, "面板处在不会被抽屉裁剪的 body portal");
    equals(focused().textContent, "31", "打开聚焦现有日期");
    equals(focused().getAttribute("aria-selected"), "true", "原日期高亮");
    equals(dialog().style.top, "74px", "初始位置紧邻日期字段");
    dialog().getBoundingClientRect = () => new DOMRect(0, 0, 246, 198);
    anchorTop = window.innerHeight - 65;
    host.dispatchEvent(new Event("scroll")); // 不冒泡的抽屉滚动同样要重算。
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    equals(dialog().style.top, `${anchorTop - 202}px`, "滚动后随触发器并翻到上方");

    key(focused(), "PageDown");
    equals(focused().textContent, "29", "从 1 月 31 翻到闰年的 2 月末");
    key(focused(), "PageDown", { shiftKey: true });
    equals(focused().textContent, "28", "Shift 翻年时裁到平年 2 月末");
    key(focused(), "PageUp", { shiftKey: true });
    key(focused(), "ArrowRight");
    equals(draft.timing.date, "2028-01-31", "翻页或移动键盘光标不写草稿");
    key(focused(), "Enter");
    expectClosed();
    equals(focused(), dateTrigger(), "选择日期后还原焦点");
    equals(draft.timing.date, "2028-02-29", "选日期写 ISO 日期");
    equals(draft.timing.time, "17:41:53.123", "选日期不改秒或原始毫秒");
    equals(draft.timing.timeZone, "Europe/Berlin", "选日期不改规则时区");

    click(timeTrigger());
    const labels = [...dialog().querySelectorAll("[role=listbox]")].map((list) => list.getAttribute("aria-label"));
    equals(labels.join("/"), "Hour/Minute/Second", "英文时分秒三列俱全");
    equals(focused().textContent, "17", "时钟打开聚焦原来的小时");
    equals([...dialog().querySelectorAll('[role=option][aria-selected="true"]')].map((option) => option.textContent).join(":"),
      "17:41:53", "每列单独选中原值");
    flushSync(() => element('[aria-label="Second"] > [role=option]', dialog()).dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
    equals(dialog().getAttribute("aria-label"), "Time", "点 portal 内的项不触发点外关闭");
    key(focused(), "ArrowRight");
    key(focused(), "Home");
    key(focused(), "Space");
    equals(draft.timing.time, "17:41:53.123", "单纯移动选项不改变草稿");
    key(focused(), " ");
    key(focused(), "ArrowRight");
    key(focused(), "End");
    key(focused(), "Enter");
    equals(draft.timing.time, "17:00:59", "选分或秒都保留其他列，并写完整整秒时钟");
    key(focused(), "Escape", { isComposing: true });
    equals(dialog().getAttribute("aria-label"), "Time", "输入法组字中的 Esc 保持弹层");
    key(focused(), "Escape");
    expectClosed();
    equals(focused(), timeTrigger(), "Esc 还焦点给时钟入口");
    equals(drawerDismissals, 0, "Esc 由 picker 消费，不能落到外层抽屉");
    key(focused(), "Escape");
    equals(drawerDismissals, 1, "没有 picker 时 Esc 仍归已有抽屉层");

    for (const repeat of ["daily", "weekly"] as const) {
      seed({ repeat, time: "09:18:21", weekdays: [3, 5], timeZone: "Asia/Shanghai" });
      equals(document.querySelector("#task-date"), null, "墙上时钟规则不加日期字段");
      click(timeTrigger());
      const seconds = element('[aria-label="Second"]');
      click(element('[role=option]:last-child', seconds));
      click(element(".schedule-clock-done"));
      expectClosed();
      equals(focused(), timeTrigger(), "完成按钮关弹层且还焦点");
      const result = scheduleChangeFromDraft(draft.timing);
      check("change" in result, `${repeat} 编辑后应仍通过原有 parser`);
      if (result.change.kind === "daily") {
        equals(result.change.daily.time, "09:18:59", "每天也能保存整秒");
        equals(result.change.daily.time_zone, "Asia/Shanghai", "每天保留时区");
      } else if (result.change.kind === "weekly") {
        equals(result.change.weekly.time, "09:18:59", "每周也能保存整秒");
        equals(result.change.weekly.weekdays.join(","), "3,5", "改钟不动星期");
        equals(result.change.weekly.time_zone, "Asia/Shanghai", "每周保留时区");
      } else throw new Error("改时间不应改变规则种类");
    }

    locale = "zh";
    seed({ repeat: "once", date: "", timeZone: "Pacific/Kiritimati" });
    click(dateTrigger());
    const today = zonedWallClock(new Date().toISOString(), draft.timing.timeZone).slice(0, 10);
    equals(element('[aria-current="date"]').textContent, String(Number(today.slice(8))), "空日期面板标记所选时区的今天");
    equals(element("[role=columnheader]").textContent, "周一", "中文日历周起点与每周的星期顺序一致");
    equals(dialog().getAttribute("aria-label"), "日期", "日期对话框使用中文词典");
    flushSync(() => outside.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
    expectClosed();
    equals(draft.timing.date, "", "仅打开再点外不产生日期草稿");

    seed({ date: "0100-01-01" });
    click(dateTrigger());
    equals(element<HTMLButtonElement>('[aria-label="上个月"]').disabled, true, "无法翻到解析器不支持的年份");
    key(focused(), "PageDown");
    key(focused(), "Enter");
    equals(draft.timing.date, "0100-02-01", "早期合法年份选中时仍保留四位");

    click(timeTrigger());
    equals(dialog().getAttribute("aria-label"), "时间", "时钟对话框使用中文词典");
    equals(element(".schedule-clock-done").textContent, "完成", "结束入口使用中文词典");
    key(focused(), "Tab", { shiftKey: true });
    expectClosed();
    equals(focused(), timeTrigger(), "从第一个时钟条目倒退 Tab 关闭并回表单锚点");
    click(timeTrigger());
    flushSync(() => outside.focus());
    expectClosed();
    equals(focused(), outside, "焦点主动移到外部时不抢回入口焦点");
    click(timeTrigger());
    disabled = true;
    flushSync(draw);
    expectClosed();
    equals(timeTrigger().disabled, true, "保存中或只读不允许操作时间");
    click(timeTrigger());
    expectClosed();
    disabled = false;
    flushSync(draw);
    expectClosed();

    seed({ date: "2028-03-12", time: "02:30:07", timeZone: "America/New_York" });
    equals(element(".job-notice.is-error").textContent, dictionaryFor("zh").scheduleRuleInvalid,
      "DST 跳时仍由原 parser 拒绝，不被 UI 自动纠正");

    const column = host.appendChild(document.createElement("div"));
    const option = column.appendChild(document.createElement("div"));
    column.getBoundingClientRect = () => new DOMRect(0, 12, 32, 100);
    option.getBoundingClientRect = () => new DOMRect(0, 132, 32, 26);
    column.scrollTop = 50;
    host.scrollTop = 17;
    revealClockOption(option);
    equals(column.scrollTop, 96, "只把当前列向下滚到选项完整可见");
    equals(host.scrollTop, 17, "不牵动外层滚动");
  } finally {
    detachEscape();
    release();
    flushSync(() => root.unmount());
    host.remove();
    outside.remove();
  }
}
