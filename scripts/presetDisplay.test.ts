/**
 * agent 预设展示文案的折叠（`src/webview/presetDisplay.ts`）。
 *
 * 与官方 `@deepseek-ai/dsh-agent-preset-registry/display` 的 `presetDisplayText`
 * **同一套口径**，这条断言把两半都钉住：
 *
 * 1. 随产品交付的 id 走**客户端词典**——它们**不发布 `name`**（`isBuiltInPreset`
 *    就是拿这一点判的），名字与描述由客户端按语言给；
 * 2. 其余（用户自己写的、或认不出的 id）用它自己发布的文案，没有就用 id
 *    ——作者写下的字**不翻译**。
 *
 * 为什么值得单独断言：映射写错（把 ptc 的名字挂到 standard 上）不会报任何错，
 * 界面上只是安静地显示另一个模式的名字；而「官方词典该长什么样」在
 * `scripts/i18n.test.ts` 里查不到（那边只管键与解析，不管**哪一条**对哪个 id）。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { presetDisplayText } from "../src/webview/presetDisplay";
import { dictionaryFor } from "../src/webview/texts";
import type { AgentPresetOptionView } from "../src/shared/chat";

const zh = dictionaryFor("zh");
const en = dictionaryFor("en");

// ---------- 1. 内置预设：名字与描述都来自词典 ----------
{
  // 真实形状：只有 id / isDefault / broken，**没有 name**
  const cases: [string, string, string][] = [
    ["standard", "标准模式", "Standard mode"],
    ["chat", "聊天模式", "Chat mode"],
    ["ptc", "PTC 模式", "PTC mode"],
    ["minimal", "极简模式", "Minimal mode"],
    ["cordis", "创造模式", "Creator mode"],
  ];
  for (const [id, zhName, enName] of cases) {
    const option: AgentPresetOptionView = { id, isDefault: id === "standard" };
    assert.strictEqual(presetDisplayText(option, zh).name, zhName, `${id} 的中文名`);
    assert.strictEqual(presetDisplayText(option, en).name, enName, `${id} 的英文名`);
    // 描述也必须真的存在；不做长度断言
    assert.ok(presetDisplayText(option, zh).description, `${id} 应当有中文描述`);
    assert.ok(presetDisplayText(option, en).description, `${id} 应当有英文描述`);
  }
}
console.log("presetDisplay: 内置预设走词典 ✓");

// ---------- 2. 用户自己写的：用原文；认不出的 id 也退回原文 ----------
{
  const user: AgentPresetOptionView = {
    id: "my-agent",
    name: "我的代理",
    description: "只跑测试",
  };
  // 用户写的名字中英两份都一样——**作者写下的字不翻译**
  assert.deepStrictEqual(presetDisplayText(user, zh), { name: "我的代理", description: "只跑测试" });
  assert.deepStrictEqual(presetDisplayText(user, en), { name: "我的代理", description: "只跑测试" });

  // 认不出的 id（部署自己加的内置预设）：没有词典条目，照样用原文
  const unknownInHouse: AgentPresetOptionView = { id: "in-house", name: "In-house" };
  assert.deepStrictEqual(
    presetDisplayText(unknownInHouse, zh),
    { name: "In-house" },
    "没有描述时**不带这个键**（不是带一个 undefined）——界面按「有没有」给替代文案",
  );
  // 没有发布名字就用 id（那是唯一还认得出的身份）
  assert.strictEqual(presetDisplayText({ id: "bare" }, zh).name, "bare");
  // 自己发布了名字：**name 说了算**（有 `name` 的声明拥有自己的文案）——
  // 即便 id 撞上内置的那个，也不该套词典，否则用户自己写的预设会被静默改名
  assert.strictEqual(
    presetDisplayText({ id: "standard", name: "Server name" }, zh).name,
    "Server name",
    "有 name 时不该套词典",
  );
  // 空描述当「没有描述」（界面给替代文案），不显示一个空行
  assert.deepStrictEqual(presetDisplayText({ id: "x", description: "" }, zh), { name: "x" });
}
console.log("presetDisplay: 用户写的与认不出的走原文 ✓");

console.log("\npresetDisplay: all assertions passed");
