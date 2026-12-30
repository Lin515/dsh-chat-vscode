/**
 * 0.4.1-alpha.1 预设目录与 `ui-agent-preset.chatEnabled` 的宿主接线（离线、真控制器）。
 *
 * 纯折叠在 projections.test.ts；这里钉住控制器确实把设置命名空间喂进去、隐藏内置聊天、
 * 清掉不再可选的暂存选择，并且新代不再受 `ui-settings.enabled` 影响（旧服仍受影响）。
 */
import assert from "node:assert";

const { resetTestConfig, setTestConfigValue } = await import("vscode");
const { ChatController } = await import("../src/dsh/controller");

interface PresetView {
  options: { id: string; name?: string; description?: string; isDefault?: boolean }[];
  selectable: boolean;
  unavailable?: Record<string, { id: string; name?: string; description?: string }>;
  chatEnabled?: boolean;
  legacyEnabled?: boolean;
  legacyIds?: string[];
  legacy?: true;
}
interface Internals {
  client: unknown;
  connection: string;
  connectionGeneration: number;
  agentPresetCatalog: PresetView;
  viewAgentPreset: Map<string, string>;
  loadAgentPresets(): Promise<void>;
  onEventFrame(frame: { type: "emit"; event: string; args: unknown[] }): Promise<void>;
  configChanges: { handle(): void };
  applyChatPreference(settings: { ns?: string; value?: unknown }[]): void;
  applyDeveloperTools(settings: { ns?: string; value?: unknown }[]): void;
  configuredAgentPreset(): string | undefined;
}
const memento = () => {
  const map = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => (map.has(key) ? map.get(key) : fallback),
    update: async (key: string, value: unknown) => { map.set(key, value); },
    keys: () => [...map.keys()],
  };
};
function harness(roster: unknown): Internals {
  const controller = new ChatController(
    {
      externalUrl: undefined,
      commandConfigured: true,
      onHeartbeat() {},
      snapshot() { return { status: { info: undefined }, supervisorAlive: false }; },
      stop: async () => false,
    } as never,
    () => undefined,
    memento() as never,
    memento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const c = controller as unknown as Internals;
  c.client = { listAgentPresets: async () => roster };
  c.connection = "connected";
  return c;
}

const nextRoster = {
  presets: [
    { id: "ptc", isDefault: true },
    { id: "chat" },
    { id: "mine", name: "Mine", description: "我的模式" },
  ],
  legacyEnabled: false,
  legacyIds: ["standard", "cordis"],
  unavailable: {
    standard: { id: "standard" },
    cordis: { id: "standard" },
    minimal: { id: "minimal" },
  },
};

// ---------- 新代：目录可见性、暂存清理与设置 ----------
{
  const c = harness(nextRoster);
  // 目录到手前暂存的旧选择：chat / legacy 关闭的 standard 被清掉，可用档保留。
  c.viewAgentPreset.set("v-chat", "chat");
  c.viewAgentPreset.set("v-std", "standard");
  c.viewAgentPreset.set("v-ptc", "ptc");
  c.viewAgentPreset.set("v-mine", "mine");
  await c.loadAgentPresets();
  assert.deepStrictEqual([...c.viewAgentPreset.keys()], ["v-ptc", "v-mine"], "关闭内置聊天 / legacy 时清暂存");
  assert.deepStrictEqual(c.agentPresetCatalog.options.map((option) => option.id), ["ptc", "mine"]);
  assert.strictEqual(c.agentPresetCatalog.selectable, true);
  assert.strictEqual(c.agentPresetCatalog.chatEnabled, false);
  assert.strictEqual(c.agentPresetCatalog.legacyEnabled, false);
  assert.deepStrictEqual(c.agentPresetCatalog.legacyIds, ["standard", "cordis"]);
  assert.deepStrictEqual(c.agentPresetCatalog.unavailable, {
    chat: { id: "chat" },
    standard: { id: "standard" },
    cordis: { id: "standard" },
    minimal: { id: "minimal" },
  });
  // 打开聊天模式：内置聊天回到菜单，不再在 unavailable 里。
  c.applyChatPreference([{ ns: "ui-agent-preset", value: { chatEnabled: true } }]);
  assert.deepStrictEqual(c.agentPresetCatalog.options.map((option) => option.id), ["ptc", "chat", "mine"]);
  assert.strictEqual(c.agentPresetCatalog.chatEnabled, true);
  assert.ok(!Object.hasOwn(c.agentPresetCatalog.unavailable ?? {}, "chat"));
  // 再次关闭聊天：清掉新暂存的 chat。
  c.viewAgentPreset.set("v-chat2", "chat");
  c.applyChatPreference([{ ns: "ui-agent-preset", value: { chatEnabled: false } }]);
  assert.ok(!c.viewAgentPreset.has("v-chat2"));
  assert.ok(!c.agentPresetCatalog.options.some((option) => option.id === "chat"));
  // 新代不再受 ui-settings.enabled 影响。
  c.applyDeveloperTools([{ ns: "ui-settings", value: { enabled: false } }]);
  assert.strictEqual(c.agentPresetCatalog.selectable, true, "新代关掉代码工作工具不影响预设选择");
  assert.ok(c.agentPresetCatalog.options.some((option) => option.id === "ptc"));

  // 配置项写名字：新旧内置名、unavailable 别名与自定义名都折成 id。
  resetTestConfig();
  const expectPreset = (raw: string, expected: string): void => {
    setTestConfigValue("agentPreset", raw);
    assert.strictEqual(c.configuredAgentPreset(), expected, `配置名 ${raw}`);
  };
  expectPreset("智能体模式", "ptc");
  expectPreset("Agent Mode", "ptc");
  expectPreset("PTC 模式", "ptc");
  expectPreset("传统模式", "standard");
  expectPreset("Legacy mode", "standard");
  expectPreset("标准模式", "standard");
  expectPreset("创造模式", "cordis");
  expectPreset("Creator mode", "cordis");
  expectPreset("Mine", "mine");
  expectPreset("查无此名", "查无此名");
  resetTestConfig();
}
console.log("agentPresetSettings: 新代目录可见性、暂存清理、聊天设置与配置名匹配 ✓");

// ---------- 旧服：目录形状没有新字段，仍按 ui-settings.enabled 且全部健康预设可选 ----------
{
  const c = harness({
    presets: [
      { id: "standard", isDefault: true },
      { id: "chat" },
      { id: "cordis" },
      { id: "minimal" },
    ],
  });
  await c.loadAgentPresets();
  assert.strictEqual(c.agentPresetCatalog.legacy, true);
  assert.deepStrictEqual(c.agentPresetCatalog.options.map((option) => option.id), ["standard", "chat", "cordis", "minimal"]);
  assert.strictEqual(c.agentPresetCatalog.selectable, true);
  c.applyDeveloperTools([{ ns: "ui-settings", value: { enabled: false } }]);
  assert.deepStrictEqual(c.agentPresetCatalog, { options: [], selectable: false, legacy: true });
  c.applyDeveloperTools([{ ns: "ui-settings", value: { enabled: true } }]);
  assert.strictEqual(c.agentPresetCatalog.selectable, true);
  assert.ok(c.agentPresetCatalog.options.some((option) => option.id === "cordis"));
}
console.log("agentPresetSettings: 旧服保留 ui-settings.enabled 选择开关 ✓");

// 传统模式在 Host 端筛选。旧读取即使后到也不能覆盖广播触发的新目录。
{
  const c = harness(nextRoster);
  c.configChanges = { handle() {} };
  let resolveOld!: (roster: unknown) => void;
  const old = new Promise<unknown>(resolve => { resolveOld = resolve; });
  let reads = 0;
  c.client = { listAgentPresets: () => ++reads === 1 ? old : Promise.resolve(nextRoster) };
  const initial = c.loadAgentPresets();
  await c.onEventFrame({ type: "emit", event: "settings/document-updated", args: ["agent-preset-registry", 2] });
  resolveOld({ presets: [{ id: "standard" }], legacyEnabled: true });
  await initial;
  assert.strictEqual(reads, 2);
  assert.strictEqual(c.agentPresetCatalog.legacyEnabled, false);
  assert.deepStrictEqual(c.agentPresetCatalog.options.map(option => option.id), ["ptc", "mine"]);
}

console.log("\nagentPresetSettings: all assertions passed");
