/**
 * agent 预设展示文案、历史回显与配置名匹配的折叠（`src/webview/presetDisplay.ts`）。
 *
 * 新代与官方 `@deepseek-ai/dsh-agent-preset-registry/display` 的 `presetDisplayText`
 * 同一套折叠（随产品交付的 id 走客户端词典、其余用作者原文）；旧服另有一份上一版官方
 * 词典（standard / ptc / cordis 改名前的名字与描述）。配置匹配同时认新旧名字。
 *
 * 为什么值得单独断言：映射写错（把 ptc 的名字挂到 standard 上）不会报任何错，
 * 界面上只是安静地显示另一个模式的名字。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { matchPresetInput } from "../src/shared/presetMatch";
import {
  isBuiltInPresetOption,
  isCurrentPresetOnlyChoice,
  presetDisplayText,
  presetLabel,
  presetMatchCandidates,
  presetMatchNames,
  presetMetadata,
} from "../src/webview/presetDisplay";
import { dictionaryFor } from "../src/webview/texts";
import type { AgentPresetOptionView, AgentPresetsView } from "../src/shared/chat";

const zh = dictionaryFor("zh");
const en = dictionaryFor("en");

// ---------- 1. 新代内置预设：名字与描述来自官方新词典 ----------
{
  const cases: [string, string, string][] = [
    ["standard", "传统模式", "Legacy mode"],
    ["chat", "聊天模式", "Chat mode"],
    ["ptc", "智能体模式", "Agent Mode"],
    ["minimal", "极简模式", "Minimal mode"],
  ];
  for (const [id, zhName, enName] of cases) {
    const option: AgentPresetOptionView = { id, isDefault: id === "ptc" };
    assert.strictEqual(isBuiltInPresetOption(option), true, `${id} 不发布 name 即内置`);
    assert.strictEqual(presetDisplayText(option, zh).name, zhName, `${id} 的中文名`);
    assert.strictEqual(presetDisplayText(option, en).name, enName, `${id} 的英文名`);
    assert.ok(presetDisplayText(option, zh).description, `${id} 应当有中文描述`);
    assert.ok(presetDisplayText(option, en).description, `${id} 应当有英文描述`);
  }
  // 官方 display.ts 的凭据口径：不发布 name 的已知 id 才吃词典；自己发布 name 的声明拥有自己的文案
  assert.strictEqual(isBuiltInPresetOption({ id: "standard", name: "Server name" }), false);
}
console.log("presetDisplay: 新代内置预设走新词典 ✓");

// ---------- 2. 已移除的内置 cordis：新代不套旧词典，自定义同名声明优先 ----------
{
  assert.strictEqual(isBuiltInPresetOption({ id: "cordis" }), false, "新代内置 cordis 已移除");
  assert.deepStrictEqual(presetDisplayText({ id: "cordis" }, zh), { name: "cordis" });
  assert.deepStrictEqual(
    presetDisplayText({ id: "cordis", name: "我们的流程", description: "团队工具" }, zh),
    { name: "我们的流程", description: "团队工具" },
    "自定义同名 cordis 的发布文案优先",
  );
  assert.strictEqual(isBuiltInPresetOption({ id: "cordis", name: "我们的流程" }), false);
  assert.strictEqual(
    presetDisplayText({ id: "standard", name: "Server name" }, zh).name,
    "Server name",
    "有 name 的声明不套词典（即使 id 撞内置）",
  );
}
console.log("presetDisplay: 新代 cordis 已移除，自定义同名优先 ✓");

// ---------- 3. 旧服：上一版官方词典（standard / ptc / cordis 的旧名与描述） ----------
{
  const cases: [string, string, string][] = [
    ["standard", "标准模式", "Standard mode"],
    ["chat", "聊天模式", "Chat mode"],
    ["ptc", "PTC 模式", "PTC mode"],
    ["minimal", "极简模式", "Minimal mode"],
    ["cordis", "创造模式", "Creator mode"],
  ];
  for (const [id, zhName, enName] of cases) {
    const option: AgentPresetOptionView = { id };
    assert.strictEqual(isBuiltInPresetOption(option, true), true, `旧服 ${id} 仍是内置`);
    assert.strictEqual(presetDisplayText(option, zh, true).name, zhName, `旧服 ${id} 的中文名`);
    assert.strictEqual(presetDisplayText(option, en, true).name, enName, `旧服 ${id} 的英文名`);
    assert.ok(presetDisplayText(option, zh, true).description, `旧服 ${id} 应当有中文描述`);
    assert.ok(presetDisplayText(option, en, true).description, `旧服 ${id} 应当有英文描述`);
  }
  assert.strictEqual(
    presetDisplayText({ id: "cordis", name: "Mine" }, zh, true).name,
    "Mine",
    "旧服具名自定义声明也保留自己的文案",
  );
}
console.log("presetDisplay: 旧服沿用上一版内置词典 ✓");

// ---------- 4. 用户自己写的：用原文；认不出的 id 也退回原文 ----------
{
  const user: AgentPresetOptionView = {
    id: "my-agent",
    name: "我的代理",
    description: "只跑测试",
  };
  assert.deepStrictEqual(presetDisplayText(user, zh), { name: "我的代理", description: "只跑测试" });
  assert.deepStrictEqual(presetDisplayText(user, en), { name: "我的代理", description: "只跑测试" });
  assert.deepStrictEqual(
    presetDisplayText({ id: "in-house", name: "In-house" }, zh),
    { name: "In-house" },
    "没有描述时不带 description 键",
  );
  assert.strictEqual(presetDisplayText({ id: "bare" }, zh).name, "bare");
  assert.deepStrictEqual(
    presetDisplayText({ id: "x", description: "" }, zh),
    { name: "x", description: "" },
    "与官方折叠一致：description 存在（即使是空串）就保留；列目录时坏类型/空串已被过滤",
  );
}
console.log("presetDisplay: 用户写的与认不出的走原文 ✓");

// ---------- 5. 匹配名：新旧内置名都认；自写只认作者名 ----------
{
  const standardNames = presetMatchNames({ id: "standard" });
  for (const expected of ["传统模式", "Legacy mode", "标准模式", "Standard mode"]) {
    assert.ok(standardNames.includes(expected), `standard 应能匹配 ${expected}：${standardNames.join(" / ")}`);
  }
  const ptcNames = presetMatchNames({ id: "ptc" });
  for (const expected of ["智能体模式", "Agent Mode", "PTC 模式", "PTC mode"]) {
    assert.ok(ptcNames.includes(expected), `ptc 应能匹配 ${expected}：${ptcNames.join(" / ")}`);
  }
  assert.ok(presetMatchNames({ id: "chat" }).includes("Chat mode"));
  assert.ok(presetMatchNames({ id: "minimal" }).includes("极简模式"));
  assert.deepStrictEqual(presetMatchNames({ id: "cordis" }), [], "新代无内置 cordis 的名字，只能填 id");
  assert.deepStrictEqual(presetMatchNames({ id: "cordis" }, true), ["创造模式", "Creator mode"]);
  assert.deepStrictEqual(presetMatchNames({ id: "my-agent", name: "我的代理" }), ["我的代理"]);
  assert.deepStrictEqual(
    presetMatchNames({ id: "standard", name: "My standard" }),
    ["My standard"],
    "发布 name 的 id 不套词典",
  );
  assert.deepStrictEqual(presetMatchNames({ id: "in-house" }), []);
}
console.log("presetDisplay: 匹配名认新旧内置名，自写只认作者名 ✓");

// ---------- 6. 目录元数据、历史回显与唯一选项 ----------
{
  const catalog: AgentPresetsView = {
    selectable: true,
    options: [{ id: "ptc", isDefault: true }],
    unavailable: {
      standard: { id: "standard" },
      cordis: { id: "standard" },
      custom: { id: "custom", name: "自定义", description: "说明" },
    },
  };
  assert.deepStrictEqual(presetMetadata(catalog, "ptc"), { id: "ptc", isDefault: true });
  assert.deepStrictEqual(presetMetadata(catalog, "standard"), { id: "standard" });
  assert.deepStrictEqual(
    presetMetadata(catalog, "cordis"),
    { id: "standard" },
    "cordis 别名按 unavailable 里指向的实际声明展示",
  );
  assert.strictEqual(presetMetadata(catalog, "missing"), undefined);
  assert.strictEqual(presetMetadata(undefined, "ptc"), undefined);
  assert.strictEqual(presetLabel(catalog, "ptc", zh), "智能体模式");
  assert.strictEqual(presetLabel(catalog, "standard", zh), "传统模式");
  assert.strictEqual(presetLabel(catalog, "cordis", zh), "传统模式");
  assert.strictEqual(presetLabel(catalog, "custom", zh), "自定义");
  assert.strictEqual(presetLabel(catalog, "chat", zh), "聊天模式", "目录没给的已知内置 id 仍走词典");
  assert.strictEqual(presetLabel(catalog, "missing", zh), "missing", "认不出的 id 原样显示");
  assert.strictEqual(
    presetLabel({ selectable: true, options: [{ id: "cordis" }], legacy: true }, "cordis", zh),
    "创造模式",
    "旧服历史 cordis 显示上一版名字",
  );
  assert.strictEqual(isCurrentPresetOnlyChoice(catalog, "ptc"), true);
  assert.strictEqual(isCurrentPresetOnlyChoice(catalog, "chat"), false);
  assert.strictEqual(
    isCurrentPresetOnlyChoice({ selectable: true, options: [{ id: "ptc" }, { id: "chat" }] }, "ptc"),
    false,
  );
  assert.strictEqual(isCurrentPresetOnlyChoice(undefined, "ptc"), false);
}
console.log("presetDisplay: unavailable 历史回显、词典回退与唯一选项 ✓");

// ---------- 7. 配置项匹配候选：可选目录 + unavailable 别名 + 旧名 ----------
{
  const catalog: AgentPresetsView = {
    selectable: true,
    options: [{ id: "ptc", isDefault: true }],
    unavailable: {
      standard: { id: "standard" },
      cordis: { id: "standard" },
    },
  };
  const candidates = presetMatchCandidates(catalog);
  assert.deepStrictEqual(candidates.map((candidate) => candidate.id), ["ptc", "standard", "cordis"]);
  assert.strictEqual(matchPresetInput("智能体模式", candidates), "ptc");
  assert.strictEqual(matchPresetInput("PTC 模式", candidates), "ptc", "旧配置名仍折成 ptc");
  assert.strictEqual(matchPresetInput("传统模式", candidates), "standard");
  assert.strictEqual(matchPresetInput("标准模式", candidates), "standard", "旧配置名仍折成 standard");
  assert.strictEqual(matchPresetInput("standard", candidates), "standard", "id 精确命中优先");
  assert.strictEqual(matchPresetInput("创造模式", candidates), "cordis", "已移除的旧内置名指向 cordis，由服务端解析别名");
  assert.strictEqual(matchPresetInput("Creator mode", candidates), "cordis");
  assert.strictEqual(matchPresetInput("查无此名", candidates), "查无此名");
  assert.deepStrictEqual(presetMatchCandidates(undefined), []);
  // 自定义同名 cordis（发布了自己的名字）优先，不混入旧内置名
  const customCordis: AgentPresetsView = {
    selectable: true,
    options: [{ id: "ptc" }, { id: "cordis", name: "我的创造模式" }],
  };
  const customCandidates = presetMatchCandidates(customCordis);
  assert.strictEqual(matchPresetInput("我的创造模式", customCandidates), "cordis");
  assert.strictEqual(matchPresetInput("创造模式", customCandidates), "创造模式");
  // 隐藏自定义声明的名字仍可匹配到记录 id
  const hiddenCustom: AgentPresetsView = {
    selectable: true,
    options: [{ id: "ptc" }],
    unavailable: { mine: { id: "mine", name: "Mine" } },
  };
  assert.strictEqual(matchPresetInput("Mine", presetMatchCandidates(hiddenCustom)), "mine");
}
console.log("presetDisplay: 配置匹配候选覆盖新旧名字与 unavailable 别名 ✓");

console.log("\npresetDisplay: all assertions passed");
