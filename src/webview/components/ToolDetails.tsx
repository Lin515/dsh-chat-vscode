/**
 * 工具行的结构化详情展开体（对齐官方 `ToolDetails.tsx` 与 `DetailsRow` 的标题/摘要规则）。
 *
 * `DetailsView` 是宿主折好的语言无关模型；这里按当前界面词典与 `Intl` 渲染：
 * 标题、摘要、字段、徽标、状态、分组、Markdown 与代码块。图标由行壳负责，
 * 本组件只用现有基础图标画状态（完成 / 进行中）与折叠箭头。
 */
import type { ToolCallView } from "../../shared/chat";
import { completeToolArgs } from "../../shared/toolCard";
import {
  detailStatusLabel,
  type DetailKey,
  type DetailsToolName,
  isDetailsTool,
  type DetailArg,
  type DetailsItem,
  type DetailsText,
  type DetailsView,
} from "../../shared/toolDetails";
import { IconCheck, IconChevronRight, IconPlay } from "../icons";
import { textsLocale, useLocale, useTexts, type Texts } from "../texts";
import { CodeBlock } from "./CodeBlock";
import { Markdown } from "./Markdown";

/** 编译期自检：`DetailKey` 里的每个键都必须在 `Texts` 里登记过。 */
type MissingDetailTexts = Exclude<DetailKey, keyof Texts>;
// 导出供类型检查引用，避免未使用局部变量；断言失败时这里直接报错。
export const detailTextsComplete: MissingDetailTexts extends never ? true : never = true;

/** `Texts` 中值为纯字符串的键；带参数的函数成员不能拿来当标题或星期。 */
type StringTextKey = {
  [K in keyof Texts]: Texts[K] extends string ? K : never;
}[keyof Texts];

/** 详情标题只接受 `toolTitle*` 的纯字符串条目。 */
type DetailTitleKey = Extract<StringTextKey, `toolTitle${string}`>;

/** `DetailKey` 中登记为带参数函数的条目。 */
type DetailFunctionKey = Exclude<DetailKey, StringTextKey>;

type DetailScalar = string | number;

type DetailMessageRenderer = (texts: Texts, args: readonly DetailScalar[]) => string;

const TITLE_KEYS = {
  create_goal: "toolTitleCreateGoal",
  get_goal: "toolTitleGetGoal",
  update_goal: "toolTitleUpdateGoal",
  schedule_create: "toolTitleCreateSchedule",
  schedule_list: "toolTitleListSchedules",
  schedule_view: "toolTitleViewSchedule",
  schedule_edit: "toolTitleEditSchedule",
  cordis_inspect: "toolTitleInspectProviders",
  session_event_read: "toolTitleReadEvent",
  session_event_search: "toolTitleSearchEvents",
  session_event_trace: "toolTitleTraceEvent",
  session_search: "toolTitleSearchSessions",
  session_trace: "toolTitleTraceSession",
  list_subagent_models: "toolTitleListModels",
  subagent: "toolTitleSubagent",
  subagent_fork: "toolTitleSubagentFork",
  list_agents: "toolTitleListAgents",
  send_message: "toolTitleSendMessage",
  session_send_message: "toolTitleSendMessage",
  interrupt_agent: "toolTitleInterruptAgent",
  wait_agent: "toolTitleWaitAgent",
  spawn_teammate: "toolTitleSpawnTeammate",
  team_task_create: "toolTitleCreateTeamTask",
  team_task_get: "toolTitleGetTeamTask",
  team_task_update: "toolTitleUpdateTeamTask",
  team_task_list: "toolTitleListTeamTasks",
  job_list: "toolTitleListJobs",
  job_output: "toolTitleReadJob",
  job_kill: "toolTitleKillJob",
  terminal_open: "toolTitleOpenTerminal",
  terminal_read: "toolTitleReadTerminal",
  terminal_list: "toolTitleListTerminals",
  terminal_signal: "toolTitleSignalTerminal",
  terminal_close: "toolTitleCloseTerminal",
} as const satisfies Record<DetailsToolName, DetailTitleKey>;

/** 1–7 的星期键；索引与存储的星期编号一一对应。 */
const WEEKDAY_KEYS = [
  "detailWeekday1",
  "detailWeekday2",
  "detailWeekday3",
  "detailWeekday4",
  "detailWeekday5",
  "detailWeekday6",
  "detailWeekday7",
] as const satisfies readonly StringTextKey[];

function formatDetailDate(value: string | number, style: "medium" | "scheduled", locale: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value);
  try {
    return style === "medium"
      ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(date)
      : new Intl.DateTimeFormat(locale, {
          year: "numeric",
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          timeZoneName: "short",
        }).format(date);
  } catch {
    return String(value);
  }
}

function intervalText(seconds: number, texts: Texts): string {
  if (seconds % 86400 === 0) return texts.detailDays(seconds / 86400);
  if (seconds % 3600 === 0) return texts.detailHours(seconds / 3600);
  if (seconds % 60 === 0) return texts.detailMinutes(seconds / 60);
  return texts.detailSeconds(seconds);
}

/** 把 1–7 的星期编号折成当前语言；没有任何有效星期时交给调用方本地化兜底。 */
function weekdayText(days: readonly number[], texts: Texts): string | undefined {
  const labels: string[] = [];
  for (const day of days) {
    const key = Number.isInteger(day) ? WEEKDAY_KEYS[day - 1] : undefined;
    if (key !== undefined) labels.push(texts[key]);
  }
  return labels.length === 0 ? undefined : labels.join(texts.detailWeekdayJoin);
}

function countMessage(render: (texts: Texts, count: number) => string): DetailMessageRenderer {
  return (texts, args) => {
    const count = args[0];
    return typeof count === "number" && Number.isFinite(count)
      ? render(texts, count)
      : texts.detailNone;
  };
}

function oneStringMessage(render: (texts: Texts, value: string) => string): DetailMessageRenderer {
  return (texts, args) => {
    const value = args[0];
    return typeof value === "string" ? render(texts, value) : texts.detailNone;
  };
}

function twoStringsMessage(
  render: (texts: Texts, first: string, second: string) => string,
): DetailMessageRenderer {
  return (texts, args) => {
    const [first, second] = args;
    return typeof first === "string" && typeof second === "string"
      ? render(texts, first, second)
      : texts.detailNone;
  };
}

function threeStringsMessage(
  render: (texts: Texts, first: string, second: string, third: string) => string,
): DetailMessageRenderer {
  return (texts, args) => {
    const [first, second, third] = args;
    return typeof first === "string" && typeof second === "string" && typeof third === "string"
      ? render(texts, first, second, third)
      : texts.detailNone;
  };
}

/** 带参数消息的类型安全分派表；`satisfies` 保证函数型 `DetailKey` 一个不漏。 */
const DETAIL_MESSAGES = {
  detailDays: countMessage((texts, count) => texts.detailDays(count)),
  detailHours: countMessage((texts, count) => texts.detailHours(count)),
  detailMinutes: countMessage((texts, count) => texts.detailMinutes(count)),
  detailSeconds: countMessage((texts, count) => texts.detailSeconds(count)),
  detailScheduleEvery: oneStringMessage((texts, interval) => texts.detailScheduleEvery(interval)),
  detailScheduleCount: countMessage((texts, count) => texts.detailScheduleCount(count)),
  detailScheduleDaily: twoStringsMessage((texts, time, zone) => texts.detailScheduleDaily(time, zone)),
  detailScheduleWeekly: threeStringsMessage((texts, days, time, zone) =>
    texts.detailScheduleWeekly(days, time, zone),
  ),
  detailScheduleCron: twoStringsMessage((texts, expression, zone) =>
    texts.detailScheduleCron(expression, zone),
  ),
  detailMoreInInspect: countMessage((texts, count) => texts.detailMoreInInspect(count)),
  detailAgentsCount: countMessage((texts, count) => texts.detailAgentsCount(count)),
  detailJobsCount: countMessage((texts, count) => texts.detailJobsCount(count)),
  detailTerminalsCount: countMessage((texts, count) => texts.detailTerminalsCount(count)),
  detailTasksCount: countMessage((texts, count) => texts.detailTasksCount(count)),
  detailTasksNextPage: oneStringMessage((texts, cursor) => texts.detailTasksNextPage(cursor)),
  detailOutputLines: threeStringsMessage((texts, begin, end, total) =>
    texts.detailOutputLines(begin, end, total),
  ),
  detailProvidersCount: countMessage((texts, count) => texts.detailProvidersCount(count)),
  detailMatchesCount: countMessage((texts, count) => texts.detailMatchesCount(count)),
} satisfies Record<DetailFunctionKey, DetailMessageRenderer>;

function isDetailFunctionKey(key: DetailKey): key is DetailFunctionKey {
  return Object.hasOwn(DETAIL_MESSAGES, key);
}

/** 把模型里的受控文本描述符解析为当前语言的可显示字符串。 */
export function detailText(value: DetailsText, texts: Texts, locale: string): string {
  if (typeof value === "string") return value;
  switch (value.kind) {
    case "message": {
      const entry: Texts[DetailKey] = texts[value.key];
      if (typeof entry === "string") return entry;
      if (typeof entry === "function" && isDetailFunctionKey(value.key)) {
        const args = (value.args ?? []).map((arg: DetailArg) =>
          typeof arg === "object" ? detailText(arg, texts, locale) : arg,
        );
        return DETAIL_MESSAGES[value.key](texts, args);
      }
      return texts.detailNone;
    }
    case "join":
      return value.parts.map((part) => detailText(part, texts, locale)).join(value.separator);
    case "date":
      return formatDetailDate(value.value, value.style, locale);
    case "interval":
      return intervalText(value.seconds, texts);
    case "weekdays":
      return weekdayText(value.days, texts) ?? texts.detailNone;
    case "goalState":
      if (value.phase === "active") {
        return value.activation === "disarmed" ? texts.detailGoalDisarmed : texts.detailGoalActive;
      }
      return value.phase === "paused"
        ? texts.detailGoalPaused
        : value.phase === "blocked"
          ? texts.detailGoalBlocked
          : texts.detailGoalComplete;
    case "frequency": {
      const frequency = value.frequency;
      switch (frequency.kind) {
        case "once":
          return texts.detailScheduleOnce;
        case "every":
          return texts.detailScheduleEvery(intervalText(frequency.seconds, texts));
        case "daily":
          return texts.detailScheduleDaily(frequency.time, frequency.zone);
        case "weekly": {
          const days = weekdayText(frequency.weekdays, texts);
          return days === undefined
            ? texts.detailNone
            : texts.detailScheduleWeekly(days, frequency.time, frequency.zone);
        }
        case "cron":
          return texts.detailScheduleCron(frequency.expression, frequency.zone);
        case "custom":
          return texts.detailScheduleCustom;
      }
    }
    // eslint-disable-next-line no-fallthrough
    case "status":
      return detailText(detailStatusLabel(value.status), texts, locale);
  }
}

function localizedSummary(view: DetailsView, texts: Texts, locale: string): string | undefined {
  if (view.summary !== undefined) return detailText(view.summary, texts, locale);
  const firstTitle = view.items[0]?.title;
  if (firstTitle !== undefined) return detailText(firstTitle, texts, locale);
  if (view.empty !== undefined) return detailText(view.empty, texts, locale);
  return undefined;
}

/** 官方 `subagentSummary`：流式期间读 `description`，旧调用/无描述时回退 `prompt` 首行。 */
function subagentSummary(tool: ToolCallView): string {
  const args = completeToolArgs(tool.input ?? "");
  const description = typeof args?.description === "string" ? args.description.trimStart() : undefined;
  if (description) return description.split(/\r?\n/u, 1)[0] ?? "";
  const prompt = typeof args?.prompt === "string" ? args.prompt.trimStart() : undefined;
  return prompt ? (prompt.split(/\r?\n/u, 1)[0] ?? "") : "";
}

/**
 * 行头标题与摘要（官方 `DetailsRow` 的 `title` / `summary` 选择规则）。
 * 非目标工具返回 undefined，调用方保持原有通用标题；目标工具（含运行中）返回
 * 本地化标题与摘要。`detail` 恒为 string（可能为空串），有 heading 时请直接采用，
 * 不要再用 `tool.detail` 兜底，否则 `wait_agent` 会漏出参数原文。
 */
export function detailsHeading(
  tool: ToolCallView,
  texts: Texts,
  open = false,
): { title: string; detail?: string } | undefined {
  if (!isDetailsTool(tool.name)) return undefined;
  const locale = textsLocale(texts);
  const key = TITLE_KEYS[tool.name];
  if (tool.name === "cordis_inspect") {
    const args = completeToolArgs(tool.input ?? "");
    const title = args?.query === undefined ? texts.toolTitleInspectProviders : texts.toolTitleQueryRuntime;
    const detail = tool.details
      ? (localizedSummary(tool.details, texts, locale) ?? tool.detail ?? "")
      : (tool.detail ?? "");
    return { title, detail };
  }
  if (tool.name === "wait_agent") {
    const title =
      tool.details?.summary !== undefined
        ? detailText(tool.details.summary, texts, locale)
        : texts.toolTitleWaitAgent;
    return { title, detail: "" };
  }
  const title = texts[key];
  if (tool.name === "subagent" || tool.name === "subagent_fork") {
    return { title, detail: subagentSummary(tool) };
  }
  // 回执状态已在卡面出现；只在收起时把它拼进行头。
  if (open && tool.details?.expandedSummary !== undefined) {
    return { title, detail: detailText(tool.details.expandedSummary, texts, locale) };
  }
  const detail = tool.details
    ? (localizedSummary(tool.details, texts, locale) ?? tool.detail ?? "")
    : (tool.detail ?? "");
  return { title, detail };
}

function DetailItem({
  item,
  texts,
  locale,
}: {
  item: DetailsItem;
  texts: Texts;
  locale: string;
}) {
  const status = item.status;
  const render = (value: DetailsText): string => detailText(value, texts, locale);
  return (
    <li className="td-item" data-change={item.change?.value}>
      {item.title !== undefined && (
        <div className="td-heading" data-has-status={status !== undefined || undefined}>
          {status !== undefined && (
            <span
              className="td-status"
              role="img"
              aria-label={item.change?.label !== undefined ? render(item.change.label) : render(status.label)}
            >
              {item.change?.value === "added" ? (
                "+"
              ) : item.change?.value === "removed" ? (
                "−"
              ) : status.value === "completed" ? (
                <IconCheck size={14} />
              ) : status.value === "in_progress" ? (
                <IconPlay size={14} />
              ) : (
                <span className="td-pending" />
              )}
            </span>
          )}
          <span className="td-text">{render(item.title)}</span>
          {item.badge !== undefined && (
            <span className="td-badge" data-tone={item.badge.tone}>
              {render(item.badge.label)}
            </span>
          )}
          {status !== undefined && (
            <span className="td-status-text">
              {item.previousStatus !== undefined && (
                <>
                  <span className="td-previous">{render(item.previousStatus)}</span>
                  <span> → </span>
                </>
              )}
              <span>{render(status.label)}</span>
              {item.change?.value === "updated" && item.previousStatus === undefined && (
                <span> · {render(item.change.label)}</span>
              )}
            </span>
          )}
        </div>
      )}
      {item.subtitle !== undefined && <div className="td-subtitle">{render(item.subtitle)}</div>}
      {item.description !== undefined && <p className="td-description">{render(item.description)}</p>}
      {item.fields.length > 0 && (
        <dl className="td-fields">
          {item.fields.map((field, index) => (
            <div key={index} className="td-field">
              <dt>{render(field.label)}</dt>
              <dd>{render(field.value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {item.lines !== undefined && (
        <ul className="td-lines">
          {item.lines.map((line, index) => (
            <li key={index}>{render(line)}</li>
          ))}
        </ul>
      )}
      {item.markdown !== undefined && (
        <div className="td-prose">
          <Markdown text={item.markdown} />
        </div>
      )}
      {item.code !== undefined && (
        <div className="td-code">
          <CodeBlock lang={item.code.language} code={item.code.text} fallbackLabel={texts.toolCodeBlock} />
        </div>
      )}
      {item.groups?.map((group, index) => (
        <details key={index} className="td-group">
          <summary>
            <IconChevronRight size={12} />
            <span>{render(group.label)}</span>
          </summary>
          <ul className="td-list">
            {group.items.map((child, childIndex) => (
              <DetailItem key={childIndex} item={child} texts={texts} locale={locale} />
            ))}
          </ul>
        </details>
      ))}
    </li>
  );
}

/**
 * 展开区详情体：渲染记录值、字段、状态、分组、Markdown 与代码块。
 * 它是 `.row-body.tool-detail` 里的一个 `.tool-section`：caption 固定、`.td-body`
 * 独立滚动；外框与段间分隔由行壳的统一布局负责。
 */
export function ToolDetails({ view }: { view: DetailsView }) {
  const texts = useTexts();
  const locale = useLocale() ?? textsLocale(texts);
  const render = (value: DetailsText): string => detailText(value, texts, locale);
  const singleCode =
    view.items.length === 1 &&
    view.items[0]?.code !== undefined &&
    view.items[0].groups === undefined &&
    view.unchanged === undefined;
  return (
    <section
      className="tool-section td-root"
      data-compact={view.compact || undefined}
      data-caption={view.caption !== undefined || undefined}
    >
      {view.caption !== undefined && <div className="tool-section-head td-caption">{render(view.caption)}</div>}
      <div className={`tool-section-body td-body${singleCode ? " is-single-code" : ""}`}>
        {view.items.length === 0 ? (
          <p className="td-empty">{view.empty === undefined ? "" : render(view.empty)}</p>
        ) : (
          <ul className="td-list">
            {view.items.map((item, index) => (
              <DetailItem key={index} item={item} texts={texts} locale={locale} />
            ))}
          </ul>
        )}
        {view.unchanged !== undefined && (
          <details className="td-unchanged">
            <summary>
              <IconChevronRight size={12} />
              {render(view.unchanged.label)}
            </summary>
            <ul className="td-list">
              {view.unchanged.items.map((item, index) => (
                <DetailItem key={index} item={item} texts={texts} locale={locale} />
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  );
}
