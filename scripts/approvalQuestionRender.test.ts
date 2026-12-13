/**
 * 授权意图卡的渲染断言（服务端渲染，无浏览器）。
 *
 * 用 `renderToStaticMarkup` 钉住用户**真能看见**的东西：目标名、范围、允许 / 拒绝两个
 * 明确动作、可选的记忆勾选框、官方风险说明，以及双语下这些文案都走词典 / 服务端
 * 本地化文案。还钉住两件安全口径：
 *
 * 1. 默认不勾记忆（`checked` 不出现在首帧 HTML 里）；
 * 2. 不渲染 `subject.icon`——夹具里给了一个远端 URL，产出里不许出现 `<img>` 或那个 URL。
 *
 * 另外钉住服务端把单个语言写成空串 / 纯空格时的展示回退：标题与范围退回原文、允许
 * 按钮退回词典（勾选记住时是 `allowAlways`），而发回去的仍是服务端点名的原始 label。
 *
 * 运行：npm test（已在 esbuild.scripts.mjs 的 entries 里登记）
 */
import assert from "node:assert";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { QuestionIntentView, QuestionItemView, QuestionView } from "../src/shared/chat";
import { approvalAllowLabel, approvalAnswer, approvalQuestionOf } from "../src/webview/approvalQuestion";
import { LocaleContext, TextsContext, dictionaryFor } from "../src/webview/texts";

// `bridge.ts` 在模块求值期就挂了 `window.addEventListener`；补一个最小 window 再 import。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};

const { ApprovalQuestionCard } = await import("../src/webview/components/ApprovalQuestionCard");

const appItem: QuestionItemView = {
  id: "cua-app-access",
  question: "Allow computer use to launch if needed, read, capture, and control Notepad?",
  detail: "Once allowed, the agent can view and operate this app. You can manage app permissions anytime in plugin settings.",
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
    subject: { name: "Notepad", icon: "https://example.invalid/should-never-load.png" },
    display: {
      question: {
        en: "Allow agent to control this application via computer use?",
        zh: "允许智能体自动操作此应用吗？",
      },
      detail: {
        en: "Once allowed, the agent can view and operate this app. You can manage app permissions anytime in plugin settings.",
        zh: "允许后，智能体将能够查看并操作此应用。你可随时在插件设置中管理应用权限。",
      },
      approve: { en: "Allow for this session", zh: "本会话允许" },
    },
  } as QuestionIntentView,
};

const systemItem: QuestionItemView = {
  id: "cua-system-input",
  question: "Allow the agent to directly control your keyboard and mouse?",
  detail:
    "Once allowed, the agent can send keystrokes and move or click the mouse, which may interrupt what you are doing. This permission applies only to this session.",
  options: [{ label: "Allow for this session" }, { label: "Deny" }],
  intent: {
    kind: "approval",
    approve: "Allow for this session",
    reject: "Deny",
    display: {
      question: {
        en: "Allow the agent to directly control your keyboard and mouse?",
        zh: "允许智能体直接控制你的键盘和鼠标吗？",
      },
      detail: {
        en: "Once allowed, the agent can send keystrokes and move or click the mouse, which may interrupt what you are doing.",
        zh: "允许后，智能体可直接输入按键、移动和点击鼠标，可能会打断你当前的操作。",
      },
      approve: { en: "Allow for this session", zh: "本会话允许" },
    },
  },
};

const render = (item: QuestionItemView, locale: "zh" | "en"): string => {
  const approval = approvalQuestionOf([item]);
  assert.ok(approval, "夹具必须能被识别成授权卡");
  const question: QuestionView = { requestId: "ev-cua", state: "waiting", items: [item] };
  return renderToStaticMarkup(
    createElement(
      LocaleContext.Provider,
      { value: locale === "zh" ? "zh-cn" : "en" },
      createElement(
        TextsContext.Provider,
        { value: dictionaryFor(locale) },
        createElement(ApprovalQuestionCard, { question, approval, sessionId: "s1" }),
      ),
    ),
  );
};

// ---------- 1. 中文应用授权：目标 / 范围 / 两方向 / 风险说明 ----------
{
  const html = render(appItem, "zh");
  assert.match(html, /<section[^>]*class="approval-question has-subject"/, "授权卡根节点");
  assert.match(html, /aria-label="操作授权"/, "无障碍区域名走词典");
  assert.ok(html.includes("等待授权"), "条带文案走词典");
  assert.ok(html.includes("Notepad"), "目标应用名可见");
  assert.ok(html.includes("允许智能体自动操作此应用吗？"), "标题优先用 display.question 的当前语言");
  assert.ok(html.includes("允许后，智能体将能够查看并操作此应用。"), "范围优先用 display.detail 的当前语言");
  assert.ok(html.includes("本会话允许"), "允许按钮优先用 display.approve");
  assert.ok(html.includes(">拒绝</button>"), "拒绝按钮是卡片固定文案");
  assert.ok(html.includes("记住对此应用的选择"), "带目标时用「对这个应用」的记忆文案");
  assert.ok(html.includes('type="checkbox"'), "有 remember 时画勾选框");
  assert.ok(!/type="checkbox"[^>]*checked/.test(html), "记忆默认不勾选");
  assert.ok(html.includes("自动电脑操作风险提示"), "应用授权带官方风险标题");
  assert.ok(html.includes("网络游戏、即时通讯等应用可能对自动化操作有所限制"), "风险正文可见");
  assert.ok(!html.includes("should-never-load"), "远端图标 URL 不得出现在产出里");
  assert.ok(!/<img/i.test(html), "不渲染任何目标图标");
  assert.ok(html.includes("card-copy-actions"), "保留问卷题头的复制入口");
}
console.log("approvalQuestionRender: 中文应用授权卡（目标 / 范围 / 记忆 / 风险） ✓");

// ---------- 2. 英文同一条链路 ----------
{
  const html = render(appItem, "en");
  assert.ok(html.includes("Waiting for approval"));
  assert.ok(html.includes("Allow agent to control this application via computer use?"));
  assert.ok(html.includes("Allow for this session"));
  assert.ok(html.includes(">Reject</button>"));
  assert.ok(html.includes("Remember my choice for this app"));
  assert.ok(html.includes("Computer use risks"));
  assert.ok(html.includes("Online games, messaging apps, and other apps may restrict automation."));
}
console.log("approvalQuestionRender: 英文应用授权卡 ✓");

// ---------- 3. 系统输入：无记忆方向、无风险说明、无目标名 ----------
{
  const zh = render(systemItem, "zh");
  assert.ok(!zh.includes('type="checkbox"'), "系统输入不画记忆勾选框");
  assert.ok(!zh.includes("记住"), "没有记忆文案");
  assert.ok(!zh.includes("风险提示"), "系统输入不显示应用授权风险");
  assert.ok(!zh.includes("approval-question-subject"), "没有目标应用行");
  assert.ok(zh.includes("允许智能体直接控制你的键盘和鼠标吗？"));
  assert.ok(zh.includes("本会话允许"));

  const en = render(systemItem, "en");
  assert.ok(!en.includes('type="checkbox"'));
  assert.ok(en.includes("Allow the agent to directly control your keyboard and mouse?"));
}
console.log("approvalQuestionRender: 系统输入无 remember / 无风险说明 ✓");

// ---------- 4. 没有 display 时退回原文；没有 remember 不能推断权限有效期 ----------
{
  const plain: QuestionItemView = {
    id: "cua-system-input",
    question: "Allow the agent to directly control your keyboard and mouse?",
    detail: "This permission applies only to this session.",
    options: [{ label: "Allow once" }, { label: "Deny" }],
    intent: { kind: "approval", approve: "Allow once", reject: "Deny" },
  };
  const zh = render(plain, "zh");
  assert.ok(zh.includes("Allow the agent to directly control your keyboard and mouse?"), "缺 display 时退回原文标题");
  assert.ok(zh.includes("This permission applies only to this session."), "缺 display 时退回原文范围");
  assert.ok(zh.includes(">允许</button>"), "没有展示文案时不猜测有效期");
  assert.ok(!zh.includes('type="checkbox"'));
  assert.ok(!zh.includes("记住我的选择"));
}
console.log("approvalQuestionRender: 缺展示文案时退回原文、不猜有效期 ✓");

// ---------- 5. 中文一侧的空白本地化文案：空串 / 纯空格按缺失回退 ----------
//
// 服务端只要求 `en` 非空（见 `localizedTextFrom`），单个语言写成 `""` / `"   "` 仍是
// 合法形状。展示层必须把空白当缺失，否则就是一个空标题、空范围段或一串空格的按钮。
const blankZhItem: QuestionItemView = {
  id: "cua-system-input",
  question: "Allow the agent to directly control your keyboard and mouse?",
  detail: "This permission applies only to this session.",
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
    display: {
      question: { en: "Localized question?", zh: "" },
      detail: { en: "Localized detail.", zh: "   " },
      approve: { en: "Allow for this session", zh: " \t " },
    },
  } as QuestionIntentView,
};

{
  const approval = approvalQuestionOf([blankZhItem]);
  assert.ok(approval, "夹具必须能被识别成授权卡");

  const zh = render(blankZhItem, "zh");
  assert.ok(zh.includes("Allow the agent to directly control your keyboard and mouse?"), "中文空串标题回退原文");
  assert.ok(!zh.includes("Localized question?"), "空串本地化标题不得上屏");
  assert.ok(zh.includes("This permission applies only to this session."), "中文纯空格范围段回退原文");
  assert.ok(!zh.includes("Localized detail."), "纯空格本地化范围不得上屏");
  assert.ok(zh.includes(">允许</button>"), "纯空格允许按钮回退词典");
  assert.ok(!/>[\s\u00a0]+<\/button>/.test(zh), "没有纯空白的按钮");
  assert.match(zh, /<div class="approval-question-title">\S[^<]*<\/div>/, "标题非空");
  assert.match(zh, /<p class="approval-question-scope">\S[^<]*<\/p>/, "范围段非空");

  const en = render(blankZhItem, "en");
  assert.ok(en.includes("Localized question?"), "英文用本地化标题");
  assert.ok(en.includes("Localized detail."), "英文用本地化范围");
  assert.ok(en.includes(">Allow for this session</button>"), "英文用本地化允许按钮");
  assert.ok(!en.includes(">允许</button>"), "英文界面不出现中文词典");

  // 展示回退只改按钮上写什么，发回去的永远是服务端点名的 label。
  assert.deepStrictEqual(
    approvalAnswer(approval, "allow", false),
    { id: "cua-system-input", selected: ["Allow for this session"] },
    "空白展示值仍然发出原始 approve label",
  );
  assert.deepStrictEqual(
    approvalAnswer(approval, "allow", true),
    { id: "cua-system-input", selected: ["Always allow"] },
    "勾选记住仍回服务端的 remember.approve label",
  );
  assert.deepStrictEqual(
    approvalAnswer(approval, "reject", false),
    { id: "cua-system-input", selected: ["Deny"] },
    "拒绝仍是原始 reject label",
  );
  assert.deepStrictEqual(
    approvalAnswer(approval, "reject", true),
    { id: "cua-system-input", selected: ["Always deny"] },
    "勾选记住时拒绝走 remember.reject",
  );

  assert.strictEqual(approvalAllowLabel(approval, false, dictionaryFor("zh"), "zh-cn"), "允许", "空白允许按钮回退 texts.allow");
  assert.strictEqual(approvalAllowLabel(approval, true, dictionaryFor("zh"), "zh-cn"), "始终允许", "勾选记住回退 texts.allowAlways");
  assert.strictEqual(approvalAllowLabel(approval, false, dictionaryFor("en"), "en"), "Allow for this session", "英文有本地化文案时用它");
  assert.strictEqual(approvalAllowLabel(approval, true, dictionaryFor("en"), "en"), "Always allow", "英文勾选记住回退 texts.allowAlways");
}
console.log("approvalQuestionRender: 中文空白本地化文案按缺失回退、作答 label 不变 ✓");

// ---------- 6. 英文一侧的空白本地化文案（en 是纯空格也算空白） ----------
const blankEnItem: QuestionItemView = {
  id: "cua-system-input",
  question: "Allow the agent to directly control your keyboard and mouse?",
  detail: "This permission applies only to this session.",
  options: [{ label: "Allow for this session" }, { label: "Deny" }],
  intent: {
    kind: "approval",
    approve: "Allow for this session",
    reject: "Deny",
    display: {
      question: { en: "   ", zh: "允许智能体直接控制你的键盘和鼠标吗？" },
      detail: { en: " \t ", zh: "允许后，智能体可直接输入按键、移动和点击鼠标。" },
      approve: { en: "   ", zh: "本会话允许" },
    },
  },
};

{
  const en = render(blankEnItem, "en");
  assert.ok(en.includes("Allow the agent to directly control your keyboard and mouse?"), "英文纯空格标题回退原文");
  assert.ok(en.includes("This permission applies only to this session."), "英文纯空格范围段回退原文");
  assert.ok(en.includes(">Allow</button>"), "英文纯空格允许按钮回退词典");
  assert.ok(!/>[\s\u00a0]+<\/button>/.test(en), "没有纯空白的按钮");
  assert.match(en, /<div class="approval-question-title">\S[^<]*<\/div>/, "英文标题非空");
  assert.match(en, /<p class="approval-question-scope">\S[^<]*<\/p>/, "英文范围段非空");

  const zh = render(blankEnItem, "zh");
  assert.ok(zh.includes("允许智能体直接控制你的键盘和鼠标吗？"), "中文用本地化标题");
  assert.ok(zh.includes("允许后，智能体可直接输入按键、移动和点击鼠标。"), "中文用本地化范围");
  assert.ok(zh.includes(">本会话允许</button>"), "中文用本地化允许按钮");
}
console.log("approvalQuestionRender: 英文空白本地化文案按缺失回退 ✓");

console.log("\napprovalQuestionRender: all assertions passed");
