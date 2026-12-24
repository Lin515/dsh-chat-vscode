/**
 * 问卷卡片的**渲染**断言（服务端渲染，无浏览器）。
 *
 * 为什么要有这一层：`scripts/questionFlow.test.ts` 钉的是判据（选了没选、能不能提交），
 * 而用户 2026-09-15 报的两件事都发生在**渲染**上：
 *
 * 1. 「答完的问题展开后没有显示用户的回答」——消息流里那张记录卡与输入区那张卡是
 *    **两个组件实例**（`Message.tsx` 与 `Composer.tsx` 各自渲染一个）。答完之后输入区
 *    那张消失、记录那张是**全新实例**（本地 state 全空），所以选项与自定义回答都必须
 *    从 `question.answers` 里读。这里把「answers 进了渲染」真渲染一遍钉住。
 * 2. 「自定义回答要和其它选项一样可以被选择」——它必须是选项列表里的一行
 *    （`.question-option.question-custom`），且那一行是**组合组件**：标题
 *    「自定义回答」+ 多行输入框（用户 2026-09-15 口径）。
 *
 * 用 `react-dom/server` 的 `renderToStaticMarkup`：断言落在**产出的 HTML** 上而不是
 * 源码正则上——正则只能证明「代码里有这行字」，渲染能证明「用户真能看见」。
 *
 * 记录卡始终默认收起；`Row` 不挂载 children，SSR 只能验证
 * 初始状态。点击展开、逐题复看、配置变化及提交到记录的交接由
 * `scripts/questionRecord.test.ts` 的独立 DOM realm 验证。
 *
 * 运行：npm test（记得登记到 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { QuestionView } from "../src/shared/chat";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

// `bridge.ts` 在模块求值期就挂了 `window.addEventListener`（webview 里那是真实存在的
// 宿主）。无头环境里补一个最小 window，免得 import 阶段就炸——补在 import 之前。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};

const { QuestionCard } = await import("../src/webview/components/Rows");
// 整条消息（含审批 / 提问两种交互段）：用来钉「只撤下被接管的那一条」（第 7 节）
const { Message } = await import("../src/webview/components/Message");
// 第 7 节的 `takenOver` 由公开入口现算（不手写段 id），选举 → 抑制 → 渲染一条链路都过一遍
const { resolveInteractions } = await import("../src/webview/pendingInteraction");
// 半填草稿的内存表：第 5c 节直接往表里种一份草稿，再渲染验证「切回来」的恢复
const { clearAllQuestionDrafts, questionDraftKey, writeQuestionDraft } = await import(
  "../src/webview/questionDraft"
);

/** 渲染成 HTML；语言按真实链路给（`useTexts` 的默认是英文，这里显式喂词典）。 */
const render = (
  question: QuestionView,
  locale: "zh" | "en" = "zh",
  sessionId?: string,
  batch = 3,
): string =>
  renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor(locale) },
      createElement(QuestionCard, { question, batch, sessionId }),
    ),
  );

const items: QuestionView["items"] = [
  {
    id: "scope",
    header: "范围",
    question: "这次改动覆盖到哪一层？",
    options: [{ label: "只改入口文件" }, { label: "连同配置读取一起收敛" }],
  },
  {
    id: "docs",
    header: "文档",
    question: "要不要同步更新 README？",
    options: [{ label: "要" }, { label: "不要" }],
  },
];

const selectedLabels = (html: string): string[] =>
  [...html.matchAll(/<button class="question-option is-selected"(?:\s[^>]*)?>[\s\S]*?<span class="question-option-label">([^<]*)<\/span>/g)].map(
    (match) => match[1],
  );

// ---------- 1. 待回答：自定义回答是选项列表里的一行（标题 + 多行输入框的组合） ----------
{
  const html = render({ requestId: "ev1", state: "waiting", items });
  // 用户 2026-09-15 口径：它是一个**组合组件**——标题「自定义回答」+ 多行输入框，
  // 整行是一个 `.question-option`（与普通选项同权，可选中 / 可取消选中）。
  const custom =
    /<div class="question-option question-custom">[\s\S]*?<span class="question-custom-title"[^>]*>自定义回答<\/span>[\s\S]*?<textarea class="question-input"[^>]*><\/textarea>/.exec(
      html,
    );
  assert.ok(
    custom,
    `自定义回答必须是「标题 + 多行输入框」的一行（.question-option.question-custom）：${
      html.slice(html.indexOf("question-custom"), html.indexOf("question-custom") + 400)
    }`,
  );
  // 每道题的自定义回答都在**该题的选项之后**（官方 `customRow` 同一个位置）。
  // 拿第一题的最后一个选项与第一行自定义回答比（跨题比较没有意义）。
  assert.ok(
    html.indexOf("question-custom") > html.indexOf("连同配置读取一起收敛"),
    "自定义回答排在普通选项**之后**（官方 `customRow` 同一个位置）",
  );
  assert.deepStrictEqual(selectedLabels(html), [], "还没选任何东西时没有选中态");
  assert.ok(
    !/question-custom is-selected/.test(html),
    "输入框里没字、也没点过它时，这一行不该是选中态（选中态与「有没有字」是两件事）",
  );
  assert.ok(html.includes("提交"), "提交按钮在");
  assert.ok(!html.includes("已作答"), "还在等回答时不该显示「已作答 N 题」");
}
console.log("questionRender: 待回答的自定义回答与选项同列表 ✓");

// ---------- 1b. 复制入口与第一题题头**同一行** ----------
//
// 用户 2026-11-05 口径：待答问卷的复制按钮此前排在题面上方、自己独占一行，一枚
// 图标就白占一整行高度；它应当落在「题头」行的右端。这里在产出的 HTML 上确认两者
// 在同一个父元素里，且不再有独立的复制动作行。记录卡展开后的同一处落点（SSR 不
// 挂载收起卡的正文）由 `scripts/nodeCopyBrowser.tsx` 在真实 DOM 上确认。
{
  const html = render({ requestId: "ev-copy", state: "waiting", items });
  const head = /<div class="question-head">([\s\S]*?)<\/div>/.exec(html)?.[1] ?? "";
  assert.match(head, /class="question-head-label"/, `题头文字要在题头行里：${head}`);
  assert.match(
    head,
    /class="card-copy-actions"><button[^>]*title="复制"/,
    `复制按钮要在题头行右端、与抬头同一行：${head}`,
  );
  assert.ok(!html.includes("node-copy-actions"), "复制按钮不再单独占一行");
  assert.strictEqual(
    (html.match(/class="card-copy-actions"/g) ?? []).length,
    1,
    "整张待答卡只有一枚复制入口（落在第一题题头）",
  );

  // 依次问答：一次只画一道题，复制入口仍跟着当前题落在卡顶那一行
  const stepped = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor("zh") },
      createElement(QuestionCard, { question: { requestId: "ev-copy-step", state: "waiting", items }, batch: 1 }),
    ),
  );
  assert.ok(stepped.includes("第 1 / 2 题"), "阈值 1 时走依次问答");
  assert.strictEqual(
    (stepped.match(/<div class="question-item">/g) ?? []).length,
    1,
    "依次问答一次只画当前这一题",
  );
  assert.strictEqual(
    (stepped.match(/class="card-copy-actions"/g) ?? []).length,
    1,
    "依次问答时复制入口仍在当前题的题头行上",
  );
  const steppedHead = /<div class="question-head">([\s\S]*?)<\/div>/.exec(stepped)?.[1] ?? "";
  assert.match(steppedHead, /class="card-copy-actions"/, "依次问答的复制入口也在题头行里");
}
console.log("questionRender: 复制入口与第一题题头同一行 ✓");

// ---------- 2. 有答案时，选项高亮与自定义文本都由 `question.answers` 驱动 ----------
//
// 这正是记录卡展开后要走的那对读取器（`selectedOf` / `customOf`）：本地 state 是空的，
// 只有 answers 能给出「用户当时选了什么 / 写了什么」。
{
  const html = render({
    requestId: "ev2",
    state: "waiting",
    items,
    answers: {
      scope: { selected: ["连同配置读取一起收敛"] },
      docs: { selected: [], custom: "顺手把分节标题也统一一下" },
    },
  });
  assert.deepStrictEqual(
    selectedLabels(html),
    ["连同配置读取一起收敛"],
    "answers 里选中的选项要渲染成选中态（记录卡本地 state 是空的，只能靠它）",
  );
  assert.ok(
    /<div class="question-option question-custom is-selected">[\s\S]*?<textarea class="question-input"[^>]*>顺手把分节标题也统一一下<\/textarea>/.test(
      html,
    ),
    "自定义回答的选中态与文本都要从 answers 里回填（此前它只活在输入框里，答完就没了）",
  );
}
console.log("questionRender: 选项高亮与自定义文本都由 answers 驱动 ✓");

// ---------- 3. 已答完：所有题数、配置和语言均默认收起 ----------
{
  for (const locale of ["zh", "en"] as const) {
    for (const count of [1, 2, 4]) {
      for (const batch of [0, 1, 2, 3, -1, 1.5, Number.NaN]) {
        const html = render({ requestId: "answered", state: "answered",
          items: Array.from({ length: count }, (_, i) => ({ ...items[i % items.length]!, id: String(i) })),
        }, locale, undefined, batch);
        assert.match(html, /<button class="row-head" aria-expanded="false">/,
          locale + " / " + count + " 题 / 配置 " + batch + "：已答节点默认收起");
        assert.ok(!html.includes("question-options"), "收起时不挂载正文");
        assert.ok(!/<input|<textarea/.test(html), "只读记录不出现输入框");
      }
    }
  }
}
console.log("questionRender: 已答节点默认收起与题数配置无关 ✓");

// ---------- 3b. 计划审阅记录同样默认收起 ----------
{
  const planItems: QuestionView["items"] = [
    {
      id: "plan",
      header: "计划审阅",
      question: "同意这份计划吗？",
      detail: "# Plan\n\n- step",
      options: [{ label: "Approve" }, { label: "Reject" }],
      intent: { kind: "plan-review", approve: "Approve" },
    },
  ];
  const html = render({
    requestId: "ev-plan",
    state: "answered",
    items: planItems,
    answers: { plan: { selected: ["Approve"] } },
  });
  assert.ok(html.includes("计划待审"), `计划记录要画出自己的标题：${html.slice(0, 240)}`);
  assert.ok(
    /<button class="row-head" aria-expanded="false">/.test(html),
    "计划审阅记录始终默认收缩（展开体是整份计划，不由题数决定）",
  );
  assert.ok(!html.includes("question-options"), "计划正文不在首帧展开");
}
console.log("questionRender: 计划审阅的记录始终收缩 ✓");

// ---------- 4. 已撤回：摘要与「已作答」分开 ----------
{
  const html = render({ requestId: "ev4", state: "cancelled", items });
  assert.ok(html.includes("已取消 2 题"), `撤回的问卷要说「已取消」：${html.slice(0, 240)}`);
  assert.ok(!html.includes("已作答"), "没人回答过就不能写「已作答」");
  // 撤回不是「完成」：没有回答可看，不参与阈值，始终收缩
  assert.ok(
    /<button class="row-head" aria-expanded="false">/.test(html),
    "已撤回的记录始终默认收缩",
  );
  assert.ok(!html.includes("question-options"), "撤回时正文不挂载");
}
console.log("questionRender: 撤回的问卷与已作答分得开 ✓");

// ---------- 5. 多选：自定义回答同样在列表里 ----------
{
  const html = render({
    requestId: "ev5",
    state: "waiting",
    items: [{ ...items[0], multiSelect: true }],
  });
  assert.ok(/class="question-option question-custom/.test(html), "多选同样有自定义回答行");
}
console.log("questionRender: 多选问卷同样可选自定义回答 ✓");

// ---------- 5b. 主动放弃整组问题（2026-09-21 与官方 web 端同步） ----------
//
// 官方 `QuestionComposer` 卡头有一枚 ✕（`nav.cancel`「放弃整组问题」），点了以
// `ASK_CANCELLED` 拒绝整份等待。宿主侧 `cancelQuestion` 分支早已就位（计划审阅卡的
// 「去聊天里说」在用），这里钉的是**通用问卷卡真的把这枚出口画了出来**——以及它
// 只画在能作答的卡上：已收场的卡都是记录，不给出口。
{
  const zh = render({ requestId: "ev-d1", state: "waiting", items });
  assert.ok(
    /<button type="button" class="btn btn-ghost question-dismiss"[^>]*aria-label="放弃整组问题"/.test(zh),
    `待答卡要渲染出「放弃整组问题」按钮：${zh.slice(zh.indexOf("question-footer"), zh.indexOf("question-footer") + 300)}`,
  );
  assert.ok(zh.includes("放弃整组问题"), "按钮文案走词典（zh）");
  // 次要出口与主操作（提交）同在 footer、且排在提交之前——放题头旁边会被误读成「只关这一题」
  assert.ok(
    zh.indexOf("question-dismiss") > zh.indexOf("question-footer") &&
      zh.indexOf("question-dismiss") < zh.indexOf(">提交<"),
    "放弃按钮在 footer 里、提交之前",
  );

  const en = render({ requestId: "ev-d2", state: "waiting", items }, "en");
  assert.ok(en.includes("Dismiss all questions"), `英文文案走词典（官方 nav.cancel 逐字）：${en.slice(0, 400)}`);

  // 已收场的卡（答完 / 撤回）都是记录，没有可点的出口
  for (const state of ["answered", "cancelled"] as const) {
    const done = render({ requestId: `ev-d-${state}`, state, items });
    assert.ok(!done.includes("question-dismiss"), `${state} 的记录卡不渲染放弃按钮`);
  }
}
console.log("questionRender: 待答卡可放弃整组问题、收场卡没有出口 ✓");

// ---------- 5c. 待答卡的半填状态：切走会话再回来按内存草稿恢复 ----------
//
// 用户 2026-10-21 口径：问卷填了一半切去别的会话，切回来不能从头再填；草稿**不落盘**
// （DSH 重启后问卷本来就要重新发起）。这里直接往内存表种一份草稿，再用同一把键渲染，
// 验证选项、自定义回答的文字与选中态、依次问答的停靠题位都真的回到了界面上。
{
  clearAllQuestionDrafts();
  writeQuestionDraft(questionDraftKey("session-a", "ev-draft"), {
    selected: { scope: ["只改入口文件"] },
    custom: { docs: "README 先不动" },
    customChosen: { docs: true },
    index: 0,
  });

  const restored = render({ requestId: "ev-draft", state: "waiting", items }, "zh", "session-a");
  assert.deepStrictEqual(selectedLabels(restored), ["只改入口文件"], "切回来时选中的选项要恢复");
  assert.ok(
    /<div class="question-option question-custom is-selected">[\s\S]*?<textarea class="question-input"[^>]*>README 先不动<\/textarea>/.test(
      restored,
    ),
    "自定义回答的文字与选中态要一起恢复",
  );

  // 草稿键带会话 id：别的会话里同名的问卷不借用这份半填状态
  const otherSession = render({ requestId: "ev-draft", state: "waiting", items }, "zh", "session-b");
  assert.deepStrictEqual(selectedLabels(otherSession), [], "别的会话不会恢复出选项");
  assert.ok(!/question-custom is-selected/.test(otherSession), "别的会话不会恢复出自定义回答的选中态");

  // 依次问答还要恢复停在第几题（题目数 > 阈值才分页）
  const steppedItems: QuestionView["items"] = [
    { id: "s1", question: "第一个问题", options: [{ label: "一" }] },
    { id: "s2", question: "第二个问题", options: [{ label: "二" }] },
    { id: "s3", question: "第三个问题", options: [{ label: "三" }] },
    { id: "s4", question: "第四个问题", options: [{ label: "四" }] },
  ];
  writeQuestionDraft(questionDraftKey("session-a", "ev-step"), {
    selected: {},
    custom: {},
    customChosen: {},
    index: 2,
  });
  const stepped = render(
    { requestId: "ev-step", state: "waiting", items: steppedItems },
    "zh",
    "session-a",
  );
  assert.ok(stepped.includes("第 3 / 4 题"), `切回来时停在第 3 题：${stepped.slice(0, 400)}`);
  assert.ok(stepped.includes("第三个问题"), "渲染的是恢复的那一题");
  assert.ok(!stepped.includes("第一个问题"), "没有从头回到第一题");
  clearAllQuestionDrafts();
}
console.log("questionRender: 问卷半填草稿按会话恢复 ✓");

// ---------- 6. 英文同一条链路（双语规则：文案走词典，不写死） ----------
{
  const html = render({ requestId: "ev6", state: "answered", items }, "en");
  const partial: QuestionView = { requestId: "partial", state: "answered", items,
    answers: { scope: { selected: [], custom: "only one" }, docs: { selected: [] } } };
  assert.ok(render(partial, "zh").includes("1/2 已回答"));
  assert.ok(render(partial, "en").includes("1/2 answered"));
  assert.ok(html.includes("2 questions answered"), `英文摘要：${html.slice(0, 240)}`);
  const waiting = render({ requestId: "ev7", state: "waiting", items }, "en");
  assert.ok(
    /placeholder="Or type your own answer…"/.test(waiting),
    "英文下自定义回答的提示也要走词典",
  );
  assert.ok(
    /<span class="question-custom-title"[^>]*>Custom answer<\/span>/.test(waiting),
    "自定义回答那一行的标题同样走词典（英文下是 Custom answer）",
  );
}
console.log("questionRender: 英文渲染同一条链路 ✓");

// ---------- 7. 待处理的卡片：只撤下**被输入区接管的那一条** ----------
//
// 官方框架按会话只留一个 pending interaction（`SessionPendingInteractionSnapshot =
// ReadonlyMap<SessionId, …>`），但宿主侧的卡片补投（`heldEvents` 回放、重连时重放进适配器）
// **有机会**造出「两张 waiting 并存」。那时如果按「凡是 waiting 就撤下」处理，输入区只画一张、
// 另一张谁也渲染不了——用户看不到它，也就答不了它，而 agent 正在等那次审批。
// 2026-09-19 用这个渲染口实测过那个丢卡现场，所以这里钉住它。
{
  const approvalSegment = {
    kind: "approval",
    id: "seg-approval",
    approval: { requestId: "ev-approval", toolName: "pwsh", detail: "rm -rf build" },
  };
  const questionSegment = {
    kind: "question",
    id: "seg-question",
    question: { requestId: "ev-question", state: "waiting", items: [items[0]] },
  };
  const message = {
    id: "a:1",
    role: "assistant",
    ts: 1_700_000_000_000,
    segments: [approvalSegment, questionSegment],
  };

  const html = (takenOver: ReadonlySet<string>): string =>
    renderToStaticMarkup(
      createElement(
        TextsContext.Provider,
        { value: dictionaryFor("zh") },
        createElement(Message!, { message: message as never, takenOver, transcriptView: "verbose" }),
      ),
    );

  // 两张 waiting 并存：`takenOver` 由公开入口 `resolveInteractions` 从**同一份消息流**
  // 现算（真实链路：选举 → 抑制 → 渲染）。当选的是问卷（官方优先级 1 > 0），
  // 问卷卡撤下（输入区渲染它），**审批卡必须留在流里**
  const electedQuestion = html(resolveInteractions([message as never]).takenOver);
  assert.ok(
    !/question-option/.test(electedQuestion),
    "被选中的问卷卡不该出现在流里（由输入区渲染）",
  );
  assert.ok(
    /class="approval"/.test(electedQuestion) && electedQuestion.includes("rm -rf build"),
    `没被选中的审批卡必须留在流里、能被回答：${electedQuestion.slice(0, 400)}`,
  );

  // 反过来：被选中的是审批 → 问卷卡留在流里（两张都还是 waiting，这里把「当选的是审批」
  // 直接交给渲染层——选举本身选不出这个结果，优先级永远是问卷在前）
  const electedApproval = html(new Set(["seg-approval"]));
  assert.ok(!/class="approval"/.test(electedApproval), "被选中的审批卡不在流里");
  assert.ok(/question-option/.test(electedApproval), "没被选中的问卷卡留在流里");

  // 没有待处理交互：两张都留在流里
  const none = html(new Set());
  assert.ok(/class="approval"/.test(none) && /question-option/.test(none), "没有待处理交互时两张都留在流里");
}
console.log("questionRender: 只撤下被输入区接管的那一条 ✓");

// ---------- 8. `ask_user_question` 的节点就是那张问卷记录 ----------
//
// 用户 2026-09-24 口径：答案与问卷合并成一个节点，不再单独开一条。适配器把题目
// （取自调用参数）与答案（取自工具结果）折进 `tool.question`，界面据此**直接画
// 记录卡**——不画工具行的 IN/OUT（那才是「输入问句 JSON / 输出答案 JSON」的来源）。
// 这里渲染整条消息，钉住「画的是记录卡、不是通用工具行」。
{
  const toolMessage = {
    id: "a:9",
    role: "assistant",
    ts: 1_700_000_000_000,
    segments: [
      {
        id: "tool:q1",
        kind: "tool",
        tool: {
          id: "q1",
          name: "ask_user_question",
          title: "",
          detail: '{"questions":[{"id":"scope"',
          status: "ok",
          input: '{"questions":[{"id":"scope","question":"这次改动覆盖到哪一层？","options":[{"label":"只改入口文件"},{"label":"一起收敛"}]}]}',
          output: '{"answers":[{"id":"scope","selected":["一起收敛"]}]}',
          question: {
            requestId: "q1",
            state: "answered",
            items: [
              {
                id: "scope",
                header: "范围",
                question: "这次改动覆盖到哪一层？",
                options: [{ label: "只改入口文件" }, { label: "一起收敛" }],
              },
            ],
            answers: { scope: { selected: ["一起收敛"] } },
          },
        },
      },
    ],
  };

  const html = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor("zh") },
      createElement(Message!, { message: toolMessage as never, transcriptView: "verbose" }),
    ),
  );

  assert.ok(html.includes("已作答 1 题"), `工具节点要画成问卷记录卡：${html.slice(0, 400)}`);
  assert.ok(!/io-section/.test(html), "不再画通用 IN/OUT（参数 JSON 与答案 JSON 都不出现）");
  assert.ok(!html.includes("questions"), "参数 JSON 不该露出来");
  assert.match(html, /<button class="row-head" aria-expanded="false">/,
    "单题工具节点也默认收起");
  assert.ok(!html.includes("question-options"), "用户手动展开前不挂载正文");
  assert.ok(!/<textarea/.test(html), "记录卡没有输入框");

  // 已取消的形态同样画记录卡（撤回 / 中止之后没人回答过）
  const cancelled = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor("zh") },
      createElement(Message!, {
        message: {
          ...toolMessage,
          segments: [
            {
              ...toolMessage.segments[0],
              tool: { ...toolMessage.segments[0].tool, status: "stopped", question: { requestId: "q1", state: "cancelled", items: toolMessage.segments[0].tool.question.items } },
            },
          ],
        } as never,
        transcriptView: "verbose",
      }),
    ),
  );
  assert.ok(cancelled.includes("已取消 1 题"), `撤回/中止之后也是同一张记录卡：${cancelled.slice(0, 400)}`);
  assert.ok(
    /<button class="row-head" aria-expanded="false">/.test(cancelled),
    "已取消的记录始终收缩（没有回答可看）",
  );
}
console.log("questionRender: ask_user_question 节点渲染成问卷记录 ✓");

// ---------- 9. 相同配置必须同时约束待答卡、独立交互段与 durable 工具记录 ----------
// 不直接给 QuestionCard 塞 batch 就宣称链路正确：生产中的已答问卷从 Message 的
// tool 段进入，待答问卷则由输入区接管。两条入口必须在同一题数 / 配置矩阵上对拍。
{
  const question: QuestionView = {
    requestId: "batch-record",
    state: "answered",
    items,
    answers: { scope: { selected: ["连同配置读取一起收敛"] }, docs: { selected: ["要"] } },
  };
  for (const batch of [1, 2, 0]) {
    const showAll = batch !== 1;
    const waiting = render({ ...question, state: "waiting", answers: undefined }, "zh", undefined, batch);
    assert.strictEqual(
      (waiting.match(/<div class="question-item">/g) ?? []).length,
      showAll ? 2 : 1,
      `待答问卷：阈值 ${batch} 决定是否一次展开两题`,
    );
    for (const kind of ["question", "tool"] as const) {
      const segment = kind === "question"
        ? { id: "batch-segment", kind, question }
        : { id: "batch-segment", kind, tool: {
            id: "batch-record", name: "ask_user_question", title: "", detail: "", status: "ok" as const, question,
          } };
      const html = renderToStaticMarkup(createElement(TextsContext.Provider, { value: dictionaryFor("zh") },
        createElement(Message, { message: { id: "batch-message", role: "assistant", ts: 1, segments: [segment] },
          questionBatch: batch, transcriptView: "verbose" })));
      assert.ok(html.includes("已作答 2 题"), `${kind} 入口必须实际渲染记录卡`);
      assert.ok(
        html.includes('class="row-head" aria-expanded="false"'),
        `${kind} 入口的已答记录在配置 ${batch} 下也必须默认收起：${html}`,
      );
      assert.strictEqual(html.includes("question-options"), false, `${kind} 入口的正文挂载与展开态一致`);
    }
  }
}
console.log("questionRender: 配置控制待答展示，但两种已答入口均默认收起 ✓");

// ---------- 10. 授权意图的等待段由固定动作卡渲染（不走通用问卷） ----------
//
// 这是一条 `user-questions/request`，但在 `Message` 里必须与计划审阅一样先按意图
// 收窄：普通问卷卡会给自由文本与逐项勾选，而授权只允许两个明确动作。
{
  const approvalMessage = {
    id: "a:cua",
    role: "assistant",
    ts: 1_700_000_000_000,
    segments: [
      {
        id: "seg-cua",
        kind: "question",
        question: {
          requestId: "ev-cua",
          state: "waiting",
          items: [
            {
              id: "cua-app-access",
              question: "Allow computer use to control Notepad?",
              detail: "Once allowed, the agent can view and operate this app.",
              options: [
                { label: "Allow for this session" },
                { label: "Deny" },
                { label: "Always allow" },
                { label: "Always deny" },
              ],
              intent: {
                kind: "approval",
                approve: "Allow for this session",
                reject: "Deny",
                remember: { approve: "Always allow", reject: "Always deny" },
                subject: { name: "Notepad" },
                display: {
                  question: { en: "Allow agent to control this application via computer use?" },
                  approve: { en: "Allow for this session" },
                },
              },
            },
          ],
        },
      },
    ],
  };
  const html = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor("zh") },
      createElement(Message, { message: approvalMessage as never, takenOver: new Set(), transcriptView: "verbose" }),
    ),
  );
  assert.ok(html.includes('class="approval-question has-subject"'), "等待中的授权段画成固定动作卡");
  assert.ok(html.includes("Notepad"), "目标应用名可见");
  assert.ok(html.includes("Allow agent to control this application via computer use?"), "标题走服务端 display");
  assert.ok(html.includes('type="checkbox"'), "记忆方向可见（默认未勾选）");
  assert.ok(!html.includes("question-options"), "不画通用问卷的逐项勾选");
  assert.ok(!html.includes("<textarea"), "授权卡没有自由文本输入");

  // 被输入区接管的那一段不在流里重复渲染（与审批 / 问卷同一条抑制规则）
  const taken = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor("zh") },
      createElement(Message, { message: approvalMessage as never, takenOver: new Set(["seg-cua"]), transcriptView: "verbose" }),
    ),
  );
  assert.ok(!taken.includes("approval-question"), "被接管的那段不在消息流里再画一次");
}
console.log("questionRender: 授权意图走固定动作卡、不画通用问卷 ✓");

console.log("\nquestionRender: all assertions passed");
