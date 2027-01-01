/**
 * 后台任务名册 / 单任务输出流 / 「端点不存在」判据的离线断言。
 *
 * 这一条链修的是 0.1.7-alpha.1 的搬运：job 观察从 `session/control` 的帧搬到了
 * `dsh-api-job-controller` 的 `job` 命名空间（`job/list` 名册 + `job/follow` 单任务
 * 输出）。协议**没有版本协商**可用——只能按帧形状与回包现认，所以读取器抽成纯函数
 * 钉住：认不出就**不动手**（不发空名册、不猜输出坐标）。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { createRequire } from "node:module";
import { DshApiError, endpointAbsent } from "../src/dsh/client";
import { jobFollowFrameFromWire, jobItemsFromWire, jobRowsFromFrame } from "../src/dsh/jobView";

// ---------- 1. job/list 的帧：整表替换，认出 'rows' 才算名册 ----------

{
  const jobs = [{ id: "bash-1", kind: "bash", label: "npm test", status: "running", startedAt: 5 }];
  assert.deepStrictEqual(jobRowsFromFrame({ type: "rows", jobs }), jobs, "rows 帧取 jobs 数组");
  assert.deepStrictEqual(jobRowsFromFrame({ type: "rows", jobs: [] }), [], "空数组 = 名册确实是空的（清空面板）");
  assert.strictEqual(jobRowsFromFrame({ type: "rows" }), undefined, "rows 帧没带 jobs 数组算坏帧，不动手");
  assert.strictEqual(jobRowsFromFrame({ type: "rows", jobs: "bad" }), undefined, "jobs 不是数组认不出");
  assert.strictEqual(jobRowsFromFrame({ type: "baseline", value: { projections: {} } }), undefined, "控制流 baseline 不算空名册");
  assert.strictEqual(jobRowsFromFrame({ type: "jobs", jobs }), undefined, "不消费过期的 jobs 帧");
  // 关键的一条：未知帧类型**不是**空名册。把它当空名册会把面板凭空清空。
  assert.strictEqual(jobRowsFromFrame({ type: "roster", jobs }), undefined, "未知帧类型不动手");
  assert.strictEqual(jobRowsFromFrame(null), undefined, "null 认不出");
  assert.strictEqual(jobRowsFromFrame("rows"), undefined, "字符串认不出");
  assert.strictEqual(jobRowsFromFrame({}), undefined, "缺 type 认不出");
}
console.log("jobView: job/list 帧只认 'rows'，未知帧不当空名册 ✓");

// ---------- 2. 一条任务：字段缺失的容忍度 ----------

{
  const items = jobItemsFromWire([
    { id: "bash-1", kind: "bash", label: "npm test", status: "running", startedAt: 10, progress: "3/10" },
    // 词表外的状态**原样保留**（不许兜底成 completed——那是对未知给出肯定结论）
    { id: "bash-2", status: "weird", startedAt: 11 },
    // id 是承重字段：没有就整条丢弃，不编一个出来
    { kind: "bash", status: "running" },
    null,
  ]);
  assert.strictEqual(items.length, 2, "缺 id 的整条丢弃");
  assert.deepStrictEqual(items[0], {
    id: "bash-1",
    kind: "bash",
    label: "npm test",
    description: undefined,
    status: "running",
    progress: "3/10",
    output: undefined,
    detail: undefined,
    startedAt: 10,
    finishedAt: undefined,
  });
  assert.strictEqual(items[1]!.status, "weird", "词表外的状态原样保留");
  assert.strictEqual(items[1]!.kind, "job", "缺 kind 退化成 job");
  assert.strictEqual(items[1]!.label, "bash-2", "缺 label 退化成 id");
  assert.deepStrictEqual(jobItemsFromWire(undefined), [], "拿不到名册就是空表");
}
console.log("jobView: 任务字段按契约读取，缺 id 丢弃、未知状态原样保留 ✓");

// ---------- 2a. description：非空展示说明保留，空白 / 坏值视为没有 ----------

{
  const items = jobItemsFromWire([
    {
      id: "desc",
      kind: "bash",
      label: "pnpm test -- --run",
      description: "  运行离线测试  ",
      status: "running",
      startedAt: 1,
    },
    { id: "empty-desc", label: "echo empty", description: "", status: "running", startedAt: 2 },
    { id: "blank-desc", label: "echo blank", description: "   ", status: "running", startedAt: 3 },
    { id: "bad-desc", label: "echo bad", description: 42, status: "running", startedAt: 4 },
    { id: "id-fallback", label: "", description: "  仅描述  ", status: "running", startedAt: 5 },
  ]);
  assert.strictEqual(items[0]!.description, "运行离线测试", "非空 description 修剪后保留（官方只发修剪后的值）");
  assert.strictEqual(items[0]!.label, "pnpm test -- --run", "description 不替代原始 label");
  for (const item of items.slice(1, 4)) {
    assert.strictEqual(item!.description, undefined, `空、纯空白与非字符串 description 都视为没有：${item!.id}`);
  }
  assert.strictEqual(items[4]!.description, "仅描述", "仅有描述时也保留");
  assert.strictEqual(items[4]!.label, "id-fallback", "空 label 仍回退 id，不由 description 顶替");
}
console.log("jobView: description 非空才保留，空 label 仍回退 id ✓");

// ---------- 2b. 输出坐标（决定这一行能不能展开看实时输出） ----------

{
  const [withOutput, partial, malformed, emptyProgress] = jobItemsFromWire([
    { id: "a", status: "completed", startedAt: 1, output: { total: 4096, earliest: 0, spillPaths: ["C:\\tmp\\a.log"] } },
    // 只有 total：契约里两个数成对出现，缺一个就不算拿到了坐标——**不编** earliest
    { id: "b", status: "completed", startedAt: 1, output: { total: 10 } },
    { id: "c", status: "completed", startedAt: 1, output: "10" },
    { id: "d", status: "running", startedAt: 1, progress: "" },
  ]);
  assert.deepStrictEqual(
    withOutput!.output,
    { total: 4096, earliest: 0 },
    "两个数都在才读坐标（spillPaths 不消费）",
  );
  assert.strictEqual(partial!.output, undefined, "缺 earliest 就不算拿到坐标");
  assert.strictEqual(malformed!.output, undefined, "output 不是对象不算");
  assert.strictEqual(emptyProgress!.progress, undefined, "空字符串的 progress 视为没有");
}
console.log("jobView: 输出坐标成对读取、不编造缺的一半 ✓");

// ---------- 2c. `job/follow` 的帧（单任务实时输出） ----------

{
  // opened：锚点偏移 + 环里最旧的保留字节（两者一起才判得出「开头是不是没了」）
  assert.deepStrictEqual(
    jobFollowFrameFromWire({ type: "opened", job: { output: { total: 90, earliest: 40 } }, from: 40 }),
    { kind: "opened", from: 40, earliest: 40 },
    "opened 读出 from 与 earliest",
  );
  assert.strictEqual(
    jobFollowFrameFromWire({ type: "opened", job: { output: { total: 90 } }, from: 0 }),
    undefined,
    "opened 缺 earliest 整帧丢掉（半个锚点算不出「开头没了没有」）",
  );
  assert.strictEqual(
    jobFollowFrameFromWire({ type: "opened", job: { output: { total: 90, earliest: 0 } } }),
    undefined,
    "opened 缺 from 同理",
  );

  // output：多个 chunk 拼成一段；lossy 与 chunk.gapBefore 折算成一个 gapBefore
  assert.deepStrictEqual(
    jobFollowFrameFromWire({
      type: "output",
      chunks: [{ at: 0, text: "line1\n" }, { at: 6, text: "line2\n", gapBefore: true }],
      next: 12,
    }),
    { kind: "output", text: "line1\nline2\n", next: 12, gapBefore: true },
    "chunk 自己的 gapBefore 也算丢过字节",
  );
  assert.deepStrictEqual(
    jobFollowFrameFromWire({ type: "output", chunks: [{ text: "x" }], next: 1, lossy: true }),
    { kind: "output", text: "x", next: 1, gapBefore: true },
    "lossy 同样折算成 gapBefore",
  );
  assert.deepStrictEqual(
    jobFollowFrameFromWire({ type: "output", chunks: [], next: 0 }),
    { kind: "output", text: "", next: 0, gapBefore: false },
    "空批次是合法帧（只是没有字节）",
  );
  assert.strictEqual(
    jobFollowFrameFromWire({ type: "output", next: 0 }),
    undefined,
    "chunks 不是数组认不出",
  );
  assert.strictEqual(
    jobFollowFrameFromWire({ type: "output", chunks: [], next: "3" }),
    undefined,
    "next 不是数字认不出（续传游标读错会把输出接乱）",
  );

  // status：终态。宿主只用它收尾（名册行自己会变收场态），所以不带负载
  assert.deepStrictEqual(jobFollowFrameFromWire({ type: "status", job: { id: "bash-1" } }), {
    kind: "status",
  });

  // 未知帧与坏输入：认不出就不动手（不当成终态、不当成空输出）
  for (const bad of [undefined, null, "opened", {}, { type: "rows" }, { type: 7 }]) {
    assert.strictEqual(jobFollowFrameFromWire(bad), undefined, `认不出的帧不动手：${JSON.stringify(bad)}`);
  }
}
console.log("jobView: job/follow 三型帧的读取与折算 ✓");

// ---------- 3. 「端点不存在」：只认 404/405 这类肯定证据 ----------

{
  assert.strictEqual(
    endpointAbsent(new Error("workspaceFiles/list 失败：HTTP 404")),
    true,
    "网关回 404 = 这一版没有这个端点（0.1.7-rc.1 实测的形态）",
  );
  assert.strictEqual(endpointAbsent(new Error("workspaceFiles/list 失败：HTTP 405")), true, "405 同理");
  assert.strictEqual(
    endpointAbsent(new DshApiError("gateway/not-found", "no such route")),
    true,
    "信封回错误码时也认得出",
  );
  // 关键的一条：**业务**自己的 not-found（会话不存在）不是端点缺失——把它算进来
  // 会让一次业务拒绝永久关掉这条通道。
  assert.strictEqual(endpointAbsent(new DshApiError("session/not-found", "no such session")), false, "业务 not-found 不算端点缺失");
  assert.strictEqual(endpointAbsent(new DshApiError("job/not-found", "no such job")), false, "业务 not-found 不算端点缺失");
  // 关键的一条：超时 / 断线 / 5xx 都**不是**「端点不存在」——那些是「这次没拿到」，
  // 记成不存在会让一次瞬时故障永久关掉这条通道。
  assert.strictEqual(endpointAbsent(new Error("workspaceFiles/list 失败：HTTP 500")), false, "5xx 不算");
  assert.strictEqual(endpointAbsent(new Error("fetch failed")), false, "断线不算");
  assert.strictEqual(endpointAbsent(new DshApiError("session/not-found", "no such session")), false, "业务 not-found 不算端点缺失");
  assert.strictEqual(endpointAbsent(undefined), false, "没有错误不算");
}
console.log("endpointAbsent: 只认 404/405 与路由类错误码，瞬时故障不算 ✓");

// ---------- 4. 行标题 / 操作提示 / 展开原命令：真实 React DOM（离线 jsdom） ----------
//
// 官方 `jobActivities` 用 `job.description ?? job.label` 做行文本与悬停标题，
// `JobOutputPanel` 的 `command` / `copyText` 仍取 `job.label`。这里直接挂生产
// `JobsPanel`，钉住行标题、停止 / 展开提示和展开区的原命令与复制内容。
{
  const require = createRequire(import.meta.url);
  const { JSDOM } = require("jsdom") as typeof import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://jobs-description.test.invalid/",
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.HTMLElement = dom.window.HTMLElement;
  globals.Element = dom.window.Element;
  globals.Node = dom.window.Node;
  globals.Event = dom.window.Event;
  globals.MouseEvent = dom.window.MouseEvent;
  globals.MessageEvent = dom.window.MessageEvent;
  globals.MutationObserver = dom.window.MutationObserver;
  globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const frames: { type?: string; text?: string }[] = [];
  globals.acquireVsCodeApi = () => ({
    postMessage(frame: unknown) {
      frames.push(frame as { type?: string; text?: string });
    },
    setState() {},
  });

  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const { JobsPanel } = await import("../src/webview/components/Panels");
  const { TextsContext, dictionaryFor } = await import("../src/webview/texts");
  const texts = dictionaryFor("zh");
  const jobs = jobItemsFromWire([
    {
      id: "bash-described",
      kind: "bash",
      label: "pnpm test -- --run",
      description: "运行离线测试",
      status: "running",
      startedAt: 1,
      output: { total: 5, earliest: 0 },
    },
    { id: "bash-plain", kind: "bash", label: "pnpm run build", status: "running", startedAt: 2 },
    { id: "bash-id-only", kind: "bash", status: "running", startedAt: 3 },
  ]);
  const outputs = {
    "bash-described": { watchId: 1, opened: true, text: "hello\n", gapBefore: false },
  };
  const actions: unknown[] = [];
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  try {
    act(() => {
      root.render(
        React.createElement(
          TextsContext.Provider,
          { value: texts },
          React.createElement(JobsPanel, {
            jobs,
            outputs,
            schedules: [],
            schedulesStatus: "ready",
            schedulesCapability: "modern",
            sessions: [],
            dispatch: (action) => {
              actions.push(action);
            },
            onClose: () => {},
          }),
        ),
      );
    });

    assert.strictEqual(container.querySelector(".schedule-toolbar button")?.textContent, texts.scheduleNew);
    assert.strictEqual(container.querySelector(".schedule-tabs")?.getAttribute("aria-label"), texts.scheduleScopeLabel);
    assert.strictEqual(container.querySelector(".schedule-filters")?.getAttribute("aria-label"), texts.scheduleFilterLabel);
    assert.ok(container.querySelector(".schedule-empty")?.textContent?.includes(texts.scheduleEmptyAll));
    assert.ok(!container.querySelector(".jobs-empty"), "自动化目录为空不影响已有后台任务");

    const row = (heading: string): HTMLElement => {
      const label = [...container.querySelectorAll<HTMLElement>(".job-label")].find(
        (element) => element.textContent === heading,
      );
      assert.ok(label, `找不到任务行标题：${heading}`);
      const found = label.closest<HTMLElement>(".job-row");
      assert.ok(found, `任务行标题必须落在 .job-row 内：${heading}`);
      return found;
    };

    const describedRow = row("运行离线测试");
    assert.strictEqual(
      describedRow.querySelector(".job-label")?.getAttribute("title"),
      "运行离线测试",
      "任务行标题与 title 都用非空 description",
    );
    assert.ok(
      !describedRow.textContent?.includes("pnpm test -- --run"),
      "行标题显示 description 时不露出原命令",
    );
    const stop = describedRow.querySelector<HTMLButtonElement>(".job-stop");
    assert.ok(stop, "running 行应有停止按钮");
    assert.strictEqual(stop.title, texts.jobStopTitle("运行离线测试"), "停止按钮 title 用 description");
    assert.strictEqual(
      stop.getAttribute("aria-label"),
      texts.jobStopTitle("运行离线测试"),
      "停止按钮 aria-label 用 description",
    );
    const toggle = describedRow.querySelector<HTMLButtonElement>(".job-row-toggle");
    assert.ok(toggle, "有保留输出的行应可展开");
    assert.strictEqual(
      toggle.getAttribute("aria-label"),
      texts.jobExpandAria("运行离线测试"),
      "展开按钮无障碍名用 description",
    );

    const plainStop = row("pnpm run build").querySelector<HTMLButtonElement>(".job-stop");
    assert.strictEqual(plainStop?.title, texts.jobStopTitle("pnpm run build"), "无 description 时操作提示回退 label");
    const idStop = row("bash-id-only").querySelector<HTMLButtonElement>(".job-stop");
    assert.strictEqual(idStop?.title, texts.jobStopTitle("bash-id-only"), "无 label 时回退 id");

    act(() => toggle.click());
    assert.strictEqual(
      toggle.getAttribute("aria-label"),
      texts.jobCollapseAria("运行离线测试"),
      "收起按钮无障碍名也用 description",
    );
    const command = describedRow.querySelector<HTMLElement>(".job-panel-command");
    assert.ok(command, "展开后应显示原命令头");
    assert.strictEqual(command.textContent, "pnpm test -- --run", "展开区命令头仍显示原始 label");
    assert.strictEqual(command.getAttribute("title"), "pnpm test -- --run", "命令头 title 也是原始 label");
    assert.ok(describedRow.textContent?.includes("hello"), "展开区仍显示观察到的输出");

    const copy = describedRow.querySelector<HTMLButtonElement>(".job-panel-head button");
    assert.ok(copy, "展开区应有复制按钮");
    act(() => copy.click());
    assert.ok(
      frames.some((frame) => frame.type === "copy" && frame.text === "pnpm test -- --run"),
      "复制内容仍是原始 label",
    );
    assert.ok(
      !frames.some((frame) => frame.type === "copy" && frame.text === "运行离线测试"),
      "复制内容不得被 description 替代",
    );
    assert.ok(
      actions.some((action) => (action as { type?: string }).type === "ui/jobObserve"),
      "展开仍走原有的观察接线",
    );
  } finally {
    act(() => root.unmount());
    dom.window.close();
  }
}
console.log("jobView: 行标题与操作提示用 description，展开命令与复制仍用 label ✓");
