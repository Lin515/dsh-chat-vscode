/** 底栏 / 文件打开偏好的离线宿主回归：驱动真控制器，不连接 DSH。 */
import assert from "node:assert/strict";
import * as vscode from "vscode";
import { ChatController, SPECIAL_PREFERENCE_KEYS } from "../src/dsh/controller";
import { fileOpenChoices } from "../src/dsh/externalOpen";
import { FILE_OPEN_PREFERENCE_KEY } from "../src/dsh/fileOpenPreferences";
import {
  DEFAULT_FILE_OPEN_CHOICES,
  FILE_OPEN_EXTENSIONS,
  NO_FILE_EXTENSION,
  type FileOpenChoice,
  type FileOpenPreference,
} from "../src/shared/fileOpen";
import type { HostToWebview, WebviewToHost } from "../src/shared/ipc";
import { DEFAULT_TOOLBAR_PREFERENCE, type ToolbarPreference } from "../src/shared/toolbarPreference";
import {
  nativeErrors,
  resetTestConfig,
  setTestConfigValue,
  setTestWorkspaceConfigValue,
} from "./vscodeTestStub";

const key = "toolbarPreference";
const panel = { type: "ui/openPanel", panel: "toolbar-preferences" } as const;
const openPanel = { type: "panel/open", panel: "toolbar-preferences" } as const;
const closePanel = { type: "panel/closed", panel: "toolbar-preferences" } as const;
const preference = (value: ToolbarPreference) => ({ type: "toolbar/preference", preference: value } as const);

function fakeMemento(seed: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(seed));
  const writes: Array<{ key: string; value: unknown }> = [];
  let beforeUpdate: (() => Promise<void>) | undefined;
  let optimistic = false;
  return {
    get: (key: string) => data.get(key),
    keys: () => [...data.keys()],
    writes,
    /** 模拟真实 Memento：update 在异步成功前就把 get 可见值改掉（失败时可能残留）。 */
    setOptimistic: (value: boolean) => { optimistic = value; },
    beforeNextUpdate: (callback: () => Promise<void>) => { beforeUpdate = callback; },
    async update(key: string, value: unknown) {
      writes.push({ key, value });
      const callback = beforeUpdate;
      beforeUpdate = undefined;
      if (optimistic) data.set(key, value);
      if (callback) await callback();
      data.set(key, value);
    },
  };
}

function makeHarness(state = fakeMemento()) {
  const workspaceState = fakeMemento();
  const logs: string[] = [];
  const controller = new ChatController(
    {
      commandConfigured: true,
      desktopConfigured: false,
      freshToken: () => undefined,
      onHeartbeat() {},
      dispose() {},
      snapshot: () => ({ status: {}, supervisorAlive: false }),
    } as never,
    (line) => logs.push(line),
    state as never,
    workspaceState as never,
    { delete: async () => undefined } as never,
  );
  const frames: Array<{ target: string; frame: HostToWebview }> = [];
  const subscription = controller.subscribe((target, frame) => frames.push({ target, frame }));
  return {
    controller, frames, logs, workspaceState, state,
    dispose() { subscription.dispose(); controller.dispose(); },
  };
}

const relevantFrames = (frames: ReturnType<typeof makeHarness>["frames"]) =>
  frames.filter(({ frame }) =>
    frame.type === "toolbar/preference" || frame.type === "fileOpen/preference" || frame.type === "ui/openPanel",
  );

const availableChoices = (): readonly FileOpenChoice[] =>
  fileOpenChoices(process.platform, Boolean(vscode.env.remoteName));
const filePreference = (
  extensions: readonly string[] = FILE_OPEN_EXTENSIONS,
  choices: Record<string, FileOpenChoice> = {},
  available: readonly FileOpenChoice[] = availableChoices(),
  openRealFileOnClick = false,
): FileOpenPreference => ({
  extensions: [...extensions],
  choices: {
    ...Object.fromEntries(Object.entries(DEFAULT_FILE_OPEN_CHOICES).filter(([extension]) => extensions.includes(extension))),
    ...choices,
  },
  available,
  openRealFileOnClick,
});
const filePref = (
  extensions: readonly string[] = FILE_OPEN_EXTENSIONS,
  choices: Record<string, FileOpenChoice> = {},
  available: readonly FileOpenChoice[] = availableChoices(),
  openRealFileOnClick = false,
) => ({
  type: "fileOpen/preference",
  preference: filePreference(extensions, choices, available, openRealFileOnClick),
} as const);

const flush = async (): Promise<void> => {
  await new Promise<void>((resolve) => setImmediate(resolve));
};

// 未知项和跨分组的重复项不进入首帧；没有窗口时只让主侧栏消费待开意图。
{
  resetTestConfig();
  const state = fakeMemento({ [key]: { enabled: ["tps:full", "obsolete"], hidden: ["tps:full", "attach:full"] } });
  const normalized: ToolbarPreference = {
    enabled: ["tps:full", ...DEFAULT_TOOLBAR_PREFERENCE.enabled.filter((id) => id !== "tps:full" && id !== "attach:full")],
    hidden: ["attach:full", "tokens:full"],
  };
  const { controller, frames, dispose } = makeHarness(state);
  const calls: string[] = [];
  const commands = vscode.commands as unknown as { executeCommand(command: string): Promise<void> };
  const executeCommand = commands.executeCommand;
  commands.executeCommand = async (command) => { calls.push(command); };
  try {
    controller.openToolbarPreferences();
    assert.deepEqual(calls, ["dshChat.view.focus"]);
    assert.deepEqual(relevantFrames(frames), []);

    controller.bindView("editor");
    controller.bindViewKind("editor", "panel");
    await controller.handle({ type: "ready" }, "editor");
    assert.deepEqual(relevantFrames(frames), [
      { target: "editor", frame: preference(normalized) },
      { target: "editor", frame: filePref() },
    ]);

    controller.bindView("sidebar");
    controller.bindViewKind("sidebar", "primary");
    await controller.handle({ type: "ready" }, "sidebar");
    assert.deepEqual(relevantFrames(frames).slice(2), [
      { target: "sidebar", frame: preference(normalized) },
      { target: "sidebar", frame: filePref() },
      { target: "sidebar", frame: panel },
    ]);
    const snapshotAt = frames.findIndex(({ target, frame }) => target === "sidebar" && frame.type === "state");
    const preferenceAt = frames.findIndex(({ target, frame }) => target === "sidebar" && frame.type === "toolbar/preference");
    const filePreferenceAt = frames.findIndex(({ target, frame }) => target === "sidebar" && frame.type === "fileOpen/preference");
    assert.ok(snapshotAt >= 0 && snapshotAt < preferenceAt && preferenceAt < filePreferenceAt, "偏好应在首帧快照之后、打开抽屉之前到达");

    const reveals: string[] = [];
    controller.registerRevealer("sidebar", () => reveals.push("sidebar"));
    controller.registerRevealer("editor", () => reveals.push("editor"));
    const beforeJump = frames.length;
    controller.openToolbarPreferences();
    await controller.handle(openPanel, "editor");
    assert.deepEqual(reveals, ["sidebar", "sidebar"], "命令和编辑器菜单均跳转到已打开的主侧栏");
    assert.equal(frames.slice(beforeJump).some(({ frame }) => frame.type === "ui/openPanel"), false);
    await controller.handle(closePanel, "sidebar");
    const afterReady = frames.length;
    controller.openToolbarPreferences();
    assert.deepEqual(relevantFrames(frames.slice(afterReady)), [
      { target: "editor", frame: preference(normalized) },
      { target: "editor", frame: filePref() },
      { target: "editor", frame: panel },
    ], "侧栏 ready 消费原命令，但不抢走当前活动窗口");

    controller.bindView("late");
    controller.bindViewKind("late", "panel");
    const afterAttach = frames.length;
    controller.openToolbarPreferences();
    assert.deepEqual(relevantFrames(frames.slice(afterAttach)), [
      { target: "editor", frame: preference(normalized) },
      { target: "editor", frame: filePref() },
    ], "后台登记不抢走活动窗口，重新聚焦不重发打开帧");
    await controller.handle(openPanel, "sidebar");
    assert.equal(reveals.at(-1), "editor", "侧栏跳转到已打开特殊配置的编辑器");
    await controller.handle(closePanel, "editor");

    controller.noteActiveView("late");
    const beforeLate = frames.length;
    controller.openToolbarPreferences();
    assert.deepEqual(relevantFrames(frames.slice(beforeLate)), [], "已切到未就绪窗口时，命令等待该窗口 ready");
    await controller.handle({ type: "ready" }, "late");
    assert.deepEqual(relevantFrames(frames.slice(beforeLate)), [
      { target: "late", frame: preference(normalized) },
      { target: "late", frame: filePref() },
      { target: "late", frame: panel },
    ]);
    assert.deepEqual(calls, ["dshChat.view.focus"], "已有活动视图不应唤起主侧栏");
    await controller.handle({ type: "ready" }, "late");
    await controller.handle(openPanel, "sidebar");
    assert.deepEqual(frames.at(-1), { target: "sidebar", frame: panel }, "页面重载释放旧面板");
    controller.unbindView("sidebar");
    await controller.handle(openPanel, "editor");
    assert.deepEqual(frames.at(-1), { target: "editor", frame: panel }, "视图销毁释放旧面板");
    await controller.handle(closePanel, "editor");
    controller.bindView("loading");
    controller.noteActiveView("loading");
    controller.openToolbarPreferences();
    await controller.handle(openPanel, "editor");
    await controller.handle(closePanel, "editor");
    const beforeDelayedReady = frames.length;
    await controller.handle({ type: "ready" }, "loading");
    assert.ok(!frames.slice(beforeDelayedReady).some(({ frame }) => frame.type === "ui/openPanel"),
      "迟到的 ready 不会重新打开其他视图已经打开并关闭的面板");
    assert.deepEqual(state.writes.filter((write) => write.key === key), [], "读取历史偏好不触发写入");
    assert.deepEqual(state.writes.filter((write) => write.key === FILE_OPEN_PREFERENCE_KEY), [], "无旧配置不迁移、不写文件偏好");
  } finally {
    commands.executeCommand = executeCommand;
    dispose();
  }
}

// 写入必须串行；拒绝不能改变权威状态，随后动作从最近一次成功提交继续。
{
  resetTestConfig();
  const state = fakeMemento();
  const { controller, frames, logs, workspaceState, dispose } = makeHarness(state);
  controller.bindView("a");
  controller.bindView("b");
  try {
    let rejectWrite!: (reason: Error) => void;
    const blocked = new Promise<void>((_resolve, reject) => { rejectWrite = reject; });
    state.beforeNextUpdate(() => blocked);
    const first = controller.handle({ type: "toolbar/change", action: { type: "hide", id: "effort:full" } }, "a");
    const second = controller.handle({ type: "toolbar/change", action: { type: "hide", id: "attach:full" } }, "b");
    const third = controller.handle({ type: "toolbar/change", action: { type: "enable", id: "tokens:full" } }, "a");
    await Promise.resolve();
    assert.equal(state.writes.filter((write) => write.key === key).length, 1, "前一笔写入完成前不尝试后续写入");
    assert.deepEqual(relevantFrames(frames), [], "存储成功前不广播");
    assert.equal(state.get(key), undefined);

    rejectWrite(new Error("测试存储失败"));
    await Promise.all([first, second, third]);
    const afterHide = {
      enabled: DEFAULT_TOOLBAR_PREFERENCE.enabled.filter((id) => id !== "attach:full"),
      hidden: ["tokens:full", "attach:full"],
    } satisfies ToolbarPreference;
    const committed = { enabled: [...afterHide.enabled, "tokens:full"], hidden: ["attach:full"] } satisfies ToolbarPreference;
    assert.deepEqual(relevantFrames(frames), [
      { target: "a", frame: preference(DEFAULT_TOOLBAR_PREFERENCE) },
      { target: "all", frame: preference(afterHide) },
      { target: "all", frame: preference(committed) },
    ]);
    assert.ok(logs.some((line) => line.includes("保存底栏显示偏好失败")));
    assert.deepEqual(state.get(key), committed);
    assert.equal(workspaceState.get(key), undefined, "偏好不写入工作区存储");

    const invalid = { type: "toolbar/change", action: { type: "enable", id: "obsolete" } } as unknown as WebviewToHost;
    const afterWrites = frames.length;
    await controller.handle(invalid, "a");
    await controller.handle({ type: "toolbar/change", action: { type: "hide", id: "attach:full" } }, "b");
    assert.equal(state.writes.filter((write) => write.key === key).length, 3, "无效动作和空操作不落盘");
    assert.deepEqual(relevantFrames(frames.slice(afterWrites)), [
      { target: "a", frame: preference(committed) },
      { target: "b", frame: preference(committed) },
    ]);

    const restarted = makeHarness(state);
    try {
      restarted.controller.bindView("reload");
      await restarted.controller.handle({ type: "ready" }, "reload");
      assert.deepEqual(relevantFrames(restarted.frames), [
        { target: "reload", frame: preference(committed) },
        { target: "reload", frame: filePref() },
      ]);
    } finally {
      restarted.dispose();
    }
  } finally {
    dispose();
  }
}

// 文件打开偏好：globalState 相对默认清单的增删差量 + 记忆 + 单击开关；动作串行、成功广播、无效动作只回发。
{
  resetTestConfig();
  const state = fakeMemento();
  const { controller, frames, dispose } = makeHarness(state);
  controller.bindView("a");
  controller.bindView("b");
  try {
    assert.deepEqual(SPECIAL_PREFERENCE_KEYS, ["toolbarPreference", "fileOpenPreference"], "同步键：工具栏原键 + 文件偏好新键");

    await controller.handle({ type: "fileOpen/change", action: { type: "add", extension: " XYZ " } }, "a");
    let stored = { added: [".xyz"], removed: [], choices: {}, openRealFileOnClick: false };
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), stored);
    assert.deepEqual(relevantFrames(frames), [
      { target: "all", frame: filePref([...FILE_OPEN_EXTENSIONS, ".xyz"]) },
    ]);

    await controller.handle({ type: "fileOpen/change", action: { type: "set", extension: ".xyz", choice: "externalOther" } }, "b");
    stored = { added: [".xyz"], removed: [], choices: { ".xyz": "externalOther" }, openRealFileOnClick: false };
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), stored);

    await controller.handle({ type: "fileOpen/change", action: { type: "set", extension: ".pdf", choice: "vscode" } }, "a");
    stored = { added: [".xyz"], removed: [], choices: { ".xyz": "externalOther", ".pdf": "vscode" }, openRealFileOnClick: false };
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), stored);

    // 删除默认项：写入 removed 差量，同时清掉该类型的记忆；重新添加恢复。
    await controller.handle({ type: "fileOpen/change", action: { type: "remove", extension: ".pdf" } }, "b");
    stored = { added: [".xyz"], removed: [".pdf"], choices: { ".xyz": "externalOther" }, openRealFileOnClick: false };
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), stored);
    assert.ok(!(filePreferenceFromLatest(frames).extensions as readonly string[]).includes(".pdf"), "删除的默认项不再启用");
    await controller.handle({ type: "fileOpen/change", action: { type: "add", extension: "pdf" } }, "a");
    stored = { added: [".xyz"], removed: [], choices: { ".xyz": "externalOther" }, openRealFileOnClick: false };
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), stored);

    // 每次询问只删记忆；删除自定义项同时清掉记忆。
    await controller.handle({ type: "fileOpen/change", action: { type: "set", extension: ".xyz", choice: "ask" } }, "b");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [".xyz"], removed: [], choices: {}, openRealFileOnClick: false,
    });
    await controller.handle({ type: "fileOpen/change", action: { type: "remove", extension: ".xyz" } }, "a");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [], removed: [], choices: {}, openRealFileOnClick: false,
    });

    // 普通单击是否默认打开本机原件：与类型偏好同一份存储、同一写队列，只改布尔。
    await controller.handle({ type: "fileOpen/change", action: { type: "setOpenRealFileOnClick", value: true } }, "a");
    stored = { added: [], removed: [], choices: {}, openRealFileOnClick: true };
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), stored);
    assert.deepEqual(
      filePreferenceFromLatest(frames),
      filePreference(FILE_OPEN_EXTENSIONS, {}, availableChoices(), true),
      "开启后广播的权威偏好带布尔 true",
    );
    await controller.handle({ type: "fileOpen/change", action: { type: "add", extension: ".xyz" } }, "b");
    stored = { added: [".xyz"], removed: [], choices: {}, openRealFileOnClick: true };
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), stored, "增删类型保留单击开关");
    await controller.handle({ type: "fileOpen/change", action: { type: "set", extension: ".xyz", choice: "vscode" } }, "a");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [".xyz"], removed: [], choices: { ".xyz": "vscode" }, openRealFileOnClick: true,
    }, "记住类型的方式保留单击开关");

    // 同值 / 非布尔开关：不落盘，只向发起视图回发权威值。
    const writesBeforeNoop = state.writes.filter((w) => w.key === FILE_OPEN_PREFERENCE_KEY).length;
    const framesBeforeNoop = frames.length;
    await controller.handle({ type: "fileOpen/change", action: { type: "setOpenRealFileOnClick", value: true } }, "a");
    await controller.handle(
      { type: "fileOpen/change", action: { type: "setOpenRealFileOnClick", value: "false" } } as unknown as WebviewToHost,
      "b",
    );
    assert.equal(state.writes.filter((w) => w.key === FILE_OPEN_PREFERENCE_KEY).length, writesBeforeNoop, "同值 / 非布尔开关不落盘");
    assert.deepEqual(relevantFrames(frames.slice(framesBeforeNoop)), [
      { target: "a", frame: filePref([...FILE_OPEN_EXTENSIONS, ".xyz"], { ".xyz": "vscode" }, availableChoices(), true) },
      { target: "b", frame: filePref([...FILE_OPEN_EXTENSIONS, ".xyz"], { ".xyz": "vscode" }, availableChoices(), true) },
    ]);

    // 无效动作 / 未启用类型 set：不落盘，只向发起视图回发权威值。
    const writesBeforeInvalid = state.writes.filter((w) => w.key === FILE_OPEN_PREFERENCE_KEY).length;
    const afterInvalid = frames.length;
    await controller.handle(
      { type: "fileOpen/change", action: { type: "set", extension: ".pdf", choice: "bogus" } } as unknown as WebviewToHost,
      "a",
    );
    await controller.handle(
      { type: "fileOpen/change", action: { type: "set", extension: ".txt", choice: "vscode" } } as unknown as WebviewToHost,
      "b",
    );
    assert.equal(state.writes.filter((w) => w.key === FILE_OPEN_PREFERENCE_KEY).length, writesBeforeInvalid, "无效动作不落盘");
    assert.deepEqual(relevantFrames(frames.slice(afterInvalid)), [
      { target: "a", frame: filePref([...FILE_OPEN_EXTENSIONS, ".xyz"], { ".xyz": "vscode" }, availableChoices(), true) },
      { target: "b", frame: filePref([...FILE_OPEN_EXTENSIONS, ".xyz"], { ".xyz": "vscode" }, availableChoices(), true) },
    ]);

    // 恢复默认：清空记忆、开关复位为 false，并写回默认对象（阻断旧配置重迁移）。
    await controller.handle({ type: "fileOpen/change", action: { type: "add", extension: ".ps1" } }, "a");
    await controller.handle({ type: "fileOpen/change", action: { type: "set", extension: ".pdf", choice: "externalDefault" } }, "a");
    const framesBeforeReset = frames.length;
    await controller.handle({ type: "fileOpen/change", action: { type: "reset" } }, "b");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [], removed: [], choices: {}, openRealFileOnClick: false,
    });
    assert.deepEqual(relevantFrames(frames.slice(framesBeforeReset)), [
      { target: "all", frame: filePref() },
    ], "恢复默认把开关复位为 false 并广播");
    const writesBeforeDefaultReset = state.writes.filter((w) => w.key === FILE_OPEN_PREFERENCE_KEY).length;
    await controller.handle({ type: "fileOpen/change", action: { type: "reset" } }, "b");
    assert.equal(
      state.writes.filter((w) => w.key === FILE_OPEN_PREFERENCE_KEY).length,
      writesBeforeDefaultReset + 1,
      "已是默认值时 reset 仍写回默认对象",
    );
  } finally {
    dispose();
  }
}

function filePreferenceFromLatest(frames: { frame: HostToWebview }[]): FileOpenPreference {
  const latest = [...frames].reverse().find(({ frame }) => frame.type === "fileOpen/preference");
  assert.ok(latest && latest.frame.type === "fileOpen/preference", "缺少 fileOpen/preference 帧");
  return latest.frame.preference;
}

// 旧版存储只有差量：升级自动显示新增默认项，不覆盖原偏好；新版删除后重启仍保持删除。
{
  resetTestConfig();
  const beforeUpgrade = {
    added: [".csv"], removed: [".pdf"], choices: { ".csv": "vscode" }, openRealFileOnClick: true,
  };
  const state = fakeMemento({ [FILE_OPEN_PREFERENCE_KEY]: beforeUpgrade });
  const upgraded = makeHarness(state);
  try {
    upgraded.controller.bindView("v");
    await upgraded.controller.handle({ type: "ready" }, "v");
    const pref = filePreferenceFromLatest(upgraded.frames);
    assert.equal(pref.extensions[0], NO_FILE_EXTENSION, "旧版用户自动获得无后缀类型");
    assert.equal(pref.choices[NO_FILE_EXTENSION], undefined, "无后缀默认询问");
    for (const extension of [".exe", ".dll", ".so", ".app", ".dmg", ".apk"]) {
      assert.ok(pref.extensions.includes(extension), `旧版用户自动获得 ${extension}`);
      assert.equal(pref.choices[extension], "revealFolder");
    }
    assert.ok(!pref.extensions.includes(".pdf"), "旧版主动删除的默认项仍不显示");
    assert.ok(pref.extensions.includes(".csv"));
    assert.equal(pref.choices[".csv"], "vscode");
    assert.equal(pref.openRealFileOnClick, true);
    assert.ok(!state.writes.some(({ key }) => key === FILE_OPEN_PREFERENCE_KEY), "新增默认项无需重写用户存储");

    for (const extension of [".exe", NO_FILE_EXTENSION]) {
      await upgraded.controller.handle({ type: "fileOpen/change", action: { type: "remove", extension } }, "v");
    }
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      ...beforeUpgrade, removed: [".pdf", ".exe", NO_FILE_EXTENSION],
    }, "新版主动删除的类型写入原有 removed 列表");
  } finally {
    upgraded.dispose();
  }

  const restarted = makeHarness(state);
  try {
    restarted.controller.bindView("r");
    await restarted.controller.handle({ type: "ready" }, "r");
    const pref = filePreferenceFromLatest(restarted.frames);
    for (const extension of [".pdf", ".exe", NO_FILE_EXTENSION]) {
      assert.ok(!pref.extensions.includes(extension), `重启不能补回主动删除的类型：${JSON.stringify(extension)}`);
    }
    assert.equal(pref.choices[".dll"], "revealFolder", "删除不应影响其他新增默认项");
  } finally {
    restarted.dispose();
  }
}

// 受保护类型的持久化：默认方式、显式询问、删后重加、空白查重与无效修改的回发。
{
  resetTestConfig();
  const { controller, frames, dispose, state } = makeHarness();
  const change = async (action: Extract<WebviewToHost, { type: "fileOpen/change" }>["action"]) => {
    await controller.handle({ type: "fileOpen/change", action }, "v");
    return filePreferenceFromLatest(frames);
  };
  try {
    controller.bindView("v");
    await controller.handle({ type: "ready" }, "v");
    assert.strictEqual(filePreferenceFromLatest(frames).choices[".exe"], "revealFolder");
    assert.strictEqual(filePreferenceFromLatest(frames).choices[NO_FILE_EXTENSION], undefined);

    await change({ type: "set", extension: ".exe", choice: "ask" });
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [], removed: [], choices: { ".exe": "ask" }, openRealFileOnClick: false,
    });
    const restarted = makeHarness(state);
    try {
      restarted.controller.bindView("r");
      await restarted.controller.handle({ type: "ready" }, "r");
      assert.strictEqual(filePreferenceFromLatest(restarted.frames).choices[".exe"], undefined);
    } finally {
      restarted.dispose();
    }
    assert.ok(!(await change({ type: "remove", extension: ".exe" })).extensions.includes(".exe"));
    assert.strictEqual((await change({ type: "add", extension: " EXE " })).choices[".exe"], "revealFolder");
    assert.ok(!(await change({ type: "remove", extension: NO_FILE_EXTENSION })).extensions.includes(NO_FILE_EXTENSION));
    const restored = await change({ type: "add", extension: " \t " });
    assert.strictEqual(restored.extensions[0], NO_FILE_EXTENSION);
    assert.strictEqual(restored.choices[NO_FILE_EXTENSION], undefined);
    const writes = state.writes.length;
    assert.deepEqual(await change({ type: "add", extension: " " }), restored);
    assert.deepEqual(await change({ type: "set", extension: " ", choice: "externalDefault" }), restored);
    assert.deepEqual(await change({ type: "set", extension: ".exe", choice: "externalOther" }), restored);
    assert.strictEqual(state.writes.length, writes, "重复添加和受保护类型的外部选项均不落盘");
  } finally {
    dispose();
  }
}

// 远端 / 不支持的记忆仍保留在 choices 与 globalState，只是 available 不含它。
{
  resetTestConfig();
  const state = fakeMemento({
    [FILE_OPEN_PREFERENCE_KEY]: { added: [], removed: [], choices: { ".pdf": "externalOther" }, openRealFileOnClick: false },
  });
  const oldRemote = vscode.env.remoteName;
  Object.assign(vscode.env, { remoteName: "ssh-remote" });
  const { controller, frames, dispose } = makeHarness(state);
  try {
    controller.bindView("v");
    await controller.handle({ type: "ready" }, "v");
    const pref = filePreferenceFromLatest(frames);
    assert.deepEqual(pref.available, ["vscode", "vscodeReal", "revealFolder"]);
    assert.deepEqual(pref.choices, { ...DEFAULT_FILE_OPEN_CHOICES, ".pdf": "externalOther" }, "不可用的记忆仍下发且不丢");
    await controller.handle({ type: "fileOpen/change", action: { type: "set", extension: ".pdf", choice: "vscode" } }, "v");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [],
      removed: [],
      choices: { ".pdf": "vscode" },
      openRealFileOnClick: false,
    });
  } finally {
    Object.assign(vscode.env, { remoteName: oldRemote });
    dispose();
  }
}

// 多窗口：ready / 打开或聚焦面板 / 写入前会重读 globalState 的最新值。
{
  resetTestConfig();
  const state = fakeMemento({
    [FILE_OPEN_PREFERENCE_KEY]: { added: [], removed: [], choices: {}, openRealFileOnClick: false },
  });
  const { controller, frames, dispose } = makeHarness(state);
  try {
    controller.bindView("v");
    controller.bindViewKind("v", "primary");
    await controller.handle({ type: "ready" }, "v");
    assert.deepEqual(filePreferenceFromLatest(frames).choices, DEFAULT_FILE_OPEN_CHOICES);
    controller.bindView("editor");
    controller.bindViewKind("editor", "panel");
    await controller.handle({ type: "ready" }, "editor");

    // 另一个窗口直接更新了存储。
    const syncedToolbar: ToolbarPreference = {
      enabled: [...DEFAULT_TOOLBAR_PREFERENCE.enabled, "tokens:full"], hidden: [],
    };
    await state.update(key, syncedToolbar);
    await state.update(FILE_OPEN_PREFERENCE_KEY, {
      added: [], removed: [], choices: { ".exe": "vscode" }, openRealFileOnClick: false,
    });
    const beforeRefresh = frames.length;
    await controller.handle(openPanel, "v");
    const refreshed = relevantFrames(frames.slice(beforeRefresh));
    const syncedFile = filePref(FILE_OPEN_EXTENSIONS, { ".exe": "vscode" });
    assert.deepEqual(refreshed, [
      { target: "v", frame: preference(syncedToolbar) },
      { target: "all", frame: syncedFile },
      { target: "v", frame: panel },
    ], "侧栏读到外部变更时，文件偏好同步给编辑区，只在侧栏打开面板");

    const beforeRepeat = frames.length;
    await controller.handle(openPanel, "v");
    assert.deepEqual(relevantFrames(frames.slice(beforeRepeat)), [
      { target: "v", frame: preference(syncedToolbar) },
      { target: "v", frame: syncedFile },
    ], "偏好未变时只回复请求视图");

    // 重新打开特殊配置面板也会读到最新值。
    await controller.handle(closePanel, "v");
    await state.update(FILE_OPEN_PREFERENCE_KEY, {
      added: [], removed: [".pdf"], choices: { ".pdf": "vscode" }, openRealFileOnClick: false,
    });
    const beforePanel = frames.length;
    controller.openToolbarPreferences();
    const opened = relevantFrames(frames.slice(beforePanel));
    assert.deepEqual(opened, [
      { target: "v", frame: preference(syncedToolbar) },
      { target: "all", frame: filePref(FILE_OPEN_EXTENSIONS.filter((ext) => ext !== ".pdf")) },
      { target: "v", frame: panel },
    ], "移除 .pdf 并清除记忆后同步所有视图，面板仍只在活动视图打开");

    await state.update(FILE_OPEN_PREFERENCE_KEY, {
      added: [".csv"], removed: [], choices: {}, openRealFileOnClick: false,
    });
    const beforeAdd = frames.length;
    await controller.handle({ type: "fileOpen/change", action: { type: "add", extension: ".csv" } }, "v");
    assert.deepEqual(relevantFrames(frames.slice(beforeAdd)), [
      { target: "all", frame: filePref([...FILE_OPEN_EXTENSIONS, ".csv"]) },
    ], "写入前发现另一窗口已添加同一类型时只广播一次");

    // 另一窗口改开单击开关：刷新时整份偏好（含布尔）同步给所有视图。
    await state.update(FILE_OPEN_PREFERENCE_KEY, {
      added: [".csv"], removed: [], choices: {}, openRealFileOnClick: true,
    });
    const beforeToggleSync = frames.length;
    await controller.handle(openPanel, "v");
    assert.deepEqual(relevantFrames(frames.slice(beforeToggleSync)), [
      { target: "v", frame: preference(syncedToolbar) },
      { target: "all", frame: filePref([...FILE_OPEN_EXTENSIONS, ".csv"], {}, availableChoices(), true) },
    ], "另一窗口改开的单击开关随偏好帧同步");

    // 写入前重读：先并入其它窗口的更新，再应用本次动作，不覆盖别人。
    await state.update(key, DEFAULT_TOOLBAR_PREFERENCE);
    await controller.handle({ type: "toolbar/change", action: { type: "hide", id: "attach:full" } }, "v");
    const committed = {
      enabled: DEFAULT_TOOLBAR_PREFERENCE.enabled.filter(id => id !== "attach:full"),
      hidden: ["tokens:full", "attach:full"],
    } satisfies ToolbarPreference;
    assert.deepEqual(state.get(key), committed, "工具栏动作应合并另一窗口的新值");
    state.setOptimistic(true);
    state.beforeNextUpdate(async () => {
      await controller.handle(openPanel, "v");
      throw new Error("模拟工具栏写入失败");
    });
    const beforeFailure = frames.length;
    await controller.handle({ type: "toolbar/change", action: { type: "reset" } }, "v");
    assert.deepEqual(relevantFrames(frames.slice(beforeFailure)).filter(({frame}) => frame.type === "toolbar/preference"), [
      { target: "v", frame: preference(committed) },
      { target: "v", frame: preference(committed) },
    ], "写入中刷新与失败后回滚都不能显示未提交的工具栏值");
    await state.update(FILE_OPEN_PREFERENCE_KEY, {
      added: [".ps1"], removed: [], choices: {}, openRealFileOnClick: false,
    });
    await controller.handle({ type: "fileOpen/change", action: { type: "set", extension: ".ps1", choice: "externalDefault" } }, "v");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [".ps1"],
      removed: [],
      choices: { ".ps1": "externalDefault" },
      openRealFileOnClick: false,
    });
  } finally {
    dispose();
  }
}

// 写入失败：即使 Memento 的 get 已提前变成未提交值，也回滚到旧权威值且不读回它；下一笔成功写入恢复。
{
  resetTestConfig();
  nativeErrors.length = 0;
  const state = fakeMemento({
    [FILE_OPEN_PREFERENCE_KEY]: { added: [], removed: [], choices: {}, openRealFileOnClick: false },
  });
  state.setOptimistic(true);
  const { controller, frames, dispose } = makeHarness(state);
  controller.bindView("a");
  controller.bindView("b");
  try {
    state.beforeNextUpdate(async () => { throw new Error("测试文件偏好写入失败"); });
    await controller.handle({ type: "fileOpen/change", action: { type: "add", extension: ".xyz" } }, "a");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [".xyz"], removed: [], choices: {}, openRealFileOnClick: false,
    }, "夹具确认 get 已提前出现未提交值");
    assert.deepEqual(relevantFrames(frames), [{ target: "a", frame: filePref() }], "失败只向发起视图回发旧值（回滚）");
    assert.ok(nativeErrors.some((message) => message.includes("Failed to save file opening preferences.")));

    // 失败后 ready 不应回读未提交值。
    controller.bindView("c");
    const afterFailure = frames.length;
    await controller.handle({ type: "ready" }, "c");
    assert.deepEqual(filePreferenceFromLatest(frames.slice(afterFailure)), filePreference(), "失败后 ready 仍下发旧权威值");

    // 下一笔动作从旧权威值出发，成功后覆盖存储并恢复信任。
    const beforeNext = frames.length;
    await controller.handle({ type: "fileOpen/change", action: { type: "add", extension: ".ps1" } }, "b");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [".ps1"], removed: [], choices: {}, openRealFileOnClick: false,
    });
    assert.deepEqual(relevantFrames(frames.slice(beforeNext)), [
      { target: "all", frame: filePref([...FILE_OPEN_EXTENSIONS, ".ps1"]) },
    ]);

    // 开关写入失败同样回滚：回发旧布尔，不读回提前可见的未提交值。
    const beforeToggleFailure = frames.length;
    state.beforeNextUpdate(async () => { throw new Error("测试开关写入失败"); });
    await controller.handle({ type: "fileOpen/change", action: { type: "setOpenRealFileOnClick", value: true } }, "a");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [".ps1"], removed: [], choices: {}, openRealFileOnClick: true,
    }, "夹具确认开关的未提交值已提前可见");
    assert.deepEqual(relevantFrames(frames.slice(beforeToggleFailure)), [
      { target: "a", frame: filePref([...FILE_OPEN_EXTENSIONS, ".ps1"]) },
    ], "开关写入失败只向发起视图回发旧布尔");
    const beforeToggleRecovery = frames.length;
    await controller.handle({ type: "fileOpen/change", action: { type: "setOpenRealFileOnClick", value: true } }, "b");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [".ps1"], removed: [], choices: {}, openRealFileOnClick: true,
    });
    assert.deepEqual(relevantFrames(frames.slice(beforeToggleRecovery)), [
      { target: "all", frame: filePref([...FILE_OPEN_EXTENSIONS, ".ps1"], {}, availableChoices(), true) },
    ], "开关下一笔成功写入从旧权威值恢复");
  } finally {
    dispose();
  }
}

// 旧 dshChat.fileOpenChoices 迁移：只读 globalValue 一次，已有新键 / 恢复默认后不再覆盖。
{
  resetTestConfig();
  setTestConfigValue("fileOpenChoices", {
    ".PPTX": "externalDefault",
    pdf: "vscode",
    ".exe": "externalDefault",
    ".docx": "bogus",
    ".doc": 1,
  });
  setTestWorkspaceConfigValue("fileOpenChoices", { ".xls": "vscode" });
  const state = fakeMemento();
  const harness = makeHarness(state);
  try {
    await flush();
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [],
      removed: [],
      choices: { ".pptx": "externalDefault", ".pdf": "vscode" },
      openRealFileOnClick: false,
    }, "只迁移默认类型中合法的打开方式，不读工作区值");
    assert.deepEqual(state.writes.map((w) => w.key), [FILE_OPEN_PREFERENCE_KEY]);
    assert.ok(!JSON.stringify(state.get(FILE_OPEN_PREFERENCE_KEY)).includes(".xls"), "工作区旧设置不迁移");

    harness.controller.bindView("v");
    await harness.controller.handle({ type: "ready" }, "v");
    assert.deepEqual(filePreferenceFromLatest(harness.frames).choices, { ...DEFAULT_FILE_OPEN_CHOICES, ".pptx": "externalDefault", ".pdf": "vscode" });

    // 恢复默认写回空对象；重启后旧配置仍在，但不得再次迁移。
    await harness.controller.handle({ type: "fileOpen/change", action: { type: "reset" } }, "v");
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [], removed: [], choices: {}, openRealFileOnClick: false,
    });
    const writesAfterReset = state.writes.length;
    const restarted = makeHarness(state);
    try {
      await flush();
      assert.equal(state.writes.length, writesAfterReset, "已有新键（含 reset 写回的默认对象）不重复迁移");
      restarted.controller.bindView("r");
      await restarted.controller.handle({ type: "ready" }, "r");
      assert.deepEqual(filePreferenceFromLatest(restarted.frames).choices, DEFAULT_FILE_OPEN_CHOICES);
    } finally {
      restarted.dispose();
    }
  } finally {
    harness.dispose();
  }

  // 已有新数据：完全不读旧配置覆盖。
  const existing = fakeMemento({
    [FILE_OPEN_PREFERENCE_KEY]: {
      added: [".exe"], removed: [".pdf"], choices: { ".exe": "externalDefault" }, openRealFileOnClick: false,
    },
  });
  const existingHarness = makeHarness(existing);
  try {
    await flush();
    assert.deepEqual(existing.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [".exe"],
      removed: [".pdf"],
      choices: { ".exe": "externalDefault" },
      openRealFileOnClick: false,
    });
    assert.equal(existing.writes.length, 0, "已有新偏好不写、不覆盖");
    existingHarness.controller.bindView("v");
    await existingHarness.controller.handle({ type: "ready" }, "v");
    assert.strictEqual(filePreferenceFromLatest(existingHarness.frames).choices[".exe"], "revealFolder", "已写盘的旧外部方式不生效");
  } finally {
    existingHarness.dispose();
  }

  // 不可用值也迁移保留（非 Windows 的 externalOther 仍存着，按平台 available 现算）。
  resetTestConfig();
  setTestConfigValue("fileOpenChoices", { ".pdf": "externalOther" });
  const unsupportedState = fakeMemento();
  const unsupportedHarness = makeHarness(unsupportedState);
  try {
    await flush();
    assert.deepEqual(unsupportedState.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [],
      removed: [],
      choices: { ".pdf": "externalOther" },
      openRealFileOnClick: false,
    });
  } finally {
    unsupportedHarness.dispose();
  }

  // inspect 缺失 / getConfiguration 返回不完整对象：按无旧值处理，不抛、不写。
  resetTestConfig();
  setTestConfigValue("fileOpenChoices", { ".pdf": "vscode" });
  const workspace = vscode.workspace as unknown as { getConfiguration: (section: string) => unknown };
  const originalGetConfiguration = workspace.getConfiguration;
  workspace.getConfiguration = () => ({});
  const noInspectState = fakeMemento();
  try {
    const noInspect = makeHarness(noInspectState);
    try {
      await flush();
      assert.equal(noInspectState.writes.length, 0, "inspect 缺失时不迁移、不写");
    } finally {
      noInspect.dispose();
    }
  } finally {
    workspace.getConfiguration = originalGetConfiguration;
    resetTestConfig();
  }
}

// 旧 dshChat.openRealFileOnClick 迁移：只认显式全局布尔，已有类型偏好但缺布尔字段也迁一次。
{
  // 只有旧全局 true（工作区 false 不覆盖）：写回完整对象并广播 true。
  resetTestConfig();
  setTestConfigValue("openRealFileOnClick", true);
  setTestWorkspaceConfigValue("openRealFileOnClick", false);
  const state = fakeMemento();
  const harness = makeHarness(state);
  try {
    await flush();
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [], removed: [], choices: {}, openRealFileOnClick: true,
    }, "旧全局 true 迁移为显式布尔，不读工作区 false");
    assert.deepEqual(state.writes.map((w) => w.key), [FILE_OPEN_PREFERENCE_KEY]);
    harness.controller.bindView("v");
    await harness.controller.handle({ type: "ready" }, "v");
    assert.strictEqual(filePreferenceFromLatest(harness.frames).openRealFileOnClick, true, "迁移后偏好帧带 true");
    // 旧设置随后改成 false，重启不得重导入（新字段已存在）。
    setTestConfigValue("openRealFileOnClick", false);
    const writesAfterMigration = state.writes.length;
    const restarted = makeHarness(state);
    try {
      await flush();
      assert.equal(state.writes.length, writesAfterMigration, "迁移写回后不重复迁移");
      restarted.controller.bindView("r");
      await restarted.controller.handle({ type: "ready" }, "r");
      assert.strictEqual(filePreferenceFromLatest(restarted.frames).openRealFileOnClick, true, "重启后保留迁移值");
    } finally {
      restarted.dispose();
    }
  } finally {
    harness.dispose();
  }

  // 旧显式 false 也写回一次，作为已迁移标记。
  resetTestConfig();
  setTestConfigValue("openRealFileOnClick", false);
  const falseState = fakeMemento();
  const falseHarness = makeHarness(falseState);
  try {
    await flush();
    assert.deepEqual(falseState.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [], removed: [], choices: {}, openRealFileOnClick: false,
    }, "旧全局显式 false 也写回显式 false");
    assert.equal(falseState.writes.length, 1);
  } finally {
    falseHarness.dispose();
  }

  // 工作区 true、global 无值：不迁移、不写盘。
  resetTestConfig();
  setTestWorkspaceConfigValue("openRealFileOnClick", true);
  const workspaceOnlyState = fakeMemento();
  const workspaceOnlyHarness = makeHarness(workspaceOnlyState);
  try {
    await flush();
    assert.equal(workspaceOnlyState.writes.length, 0, "工作区旧设置不迁移");
    assert.equal(workspaceOnlyState.get(FILE_OPEN_PREFERENCE_KEY), undefined);
    workspaceOnlyHarness.controller.bindView("w");
    await workspaceOnlyHarness.controller.handle({ type: "ready" }, "w");
    assert.strictEqual(
      filePreferenceFromLatest(workspaceOnlyHarness.frames).openRealFileOnClick,
      false,
      "只读工作区值时为默认 false",
    );
  } finally {
    workspaceOnlyHarness.dispose();
  }

  // 已有类型偏好的旧存储（缺布尔字段）：并入旧全局 true 后写回，保留已有类型偏好。
  resetTestConfig();
  setTestConfigValue("openRealFileOnClick", true);
  const oldShapeState = fakeMemento({
    [FILE_OPEN_PREFERENCE_KEY]: { added: [".exe", ".xyz"], removed: [".pdf"], choices: { ".exe": "externalDefault", ".xyz": "vscode" } },
  });
  const oldShapeHarness = makeHarness(oldShapeState);
  try {
    await flush();
    assert.deepEqual(oldShapeState.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [".xyz"], removed: [".pdf"], choices: { ".xyz": "vscode" }, openRealFileOnClick: true,
    }, "旧类型偏好仅保留合法方式，并补入迁移的布尔");
    assert.equal(oldShapeState.writes.length, 1);
    oldShapeHarness.controller.bindView("v");
    await oldShapeHarness.controller.handle({ type: "ready" }, "v");
    assert.deepEqual(
      filePreferenceFromLatest(oldShapeHarness.frames),
      filePreference(
        [...FILE_OPEN_EXTENSIONS.filter((ext) => ext !== ".pdf"), ".xyz"],
        { ".xyz": "vscode" },
        availableChoices(),
        true,
      ),
    );
  } finally {
    oldShapeHarness.dispose();
  }

  // 旧存储缺布尔字段、旧全局无值：不写盘，按默认 false。
  resetTestConfig();
  const oldShapeNoLegacyState = fakeMemento({
    [FILE_OPEN_PREFERENCE_KEY]: { added: [], removed: [], choices: { ".pdf": "vscode" } },
  });
  const oldShapeNoLegacyHarness = makeHarness(oldShapeNoLegacyState);
  try {
    await flush();
    assert.equal(oldShapeNoLegacyState.writes.length, 0, "没有可迁移的旧值时旧存储不写盘");
    oldShapeNoLegacyHarness.controller.bindView("v");
    await oldShapeNoLegacyHarness.controller.handle({ type: "ready" }, "v");
    const pref = filePreferenceFromLatest(oldShapeNoLegacyHarness.frames);
    assert.strictEqual(pref.openRealFileOnClick, false);
    assert.deepEqual(pref.choices, { ...DEFAULT_FILE_OPEN_CHOICES, ".pdf": "vscode" });
  } finally {
    oldShapeNoLegacyHarness.dispose();
  }

  // 新字段已存在但坏值：不再读旧全局 true，归一为 false。
  resetTestConfig();
  setTestConfigValue("openRealFileOnClick", true);
  const badValueState = fakeMemento({
    [FILE_OPEN_PREFERENCE_KEY]: { added: [], removed: [], choices: {}, openRealFileOnClick: "yes" },
  });
  const badValueHarness = makeHarness(badValueState);
  try {
    await flush();
    assert.equal(badValueState.writes.length, 0, "字段已存在（坏值）不读旧项、不写盘");
    badValueHarness.controller.bindView("v");
    await badValueHarness.controller.handle({ type: "ready" }, "v");
    assert.strictEqual(
      filePreferenceFromLatest(badValueHarness.frames).openRealFileOnClick,
      false,
      "坏值按 false 防止意外启用",
    );
  } finally {
    badValueHarness.dispose();
  }

  // 新字段显式 false + 旧全局 true：新字段权威，不重导入。
  resetTestConfig();
  setTestConfigValue("openRealFileOnClick", true);
  const explicitFalseState = fakeMemento({
    [FILE_OPEN_PREFERENCE_KEY]: { added: [], removed: [], choices: {}, openRealFileOnClick: false },
  });
  const explicitFalseHarness = makeHarness(explicitFalseState);
  try {
    await flush();
    assert.equal(explicitFalseState.writes.length, 0, "新字段已存在不读旧项");
    explicitFalseHarness.controller.bindView("v");
    await explicitFalseHarness.controller.handle({ type: "ready" }, "v");
    assert.strictEqual(
      filePreferenceFromLatest(explicitFalseHarness.frames).openRealFileOnClick,
      false,
      "显式 false 挡住旧全局 true",
    );
  } finally {
    explicitFalseHarness.dispose();
  }

  // 恢复默认把迁移来的 true 复位为 false，写回后旧全局值不再重导入。
  resetTestConfig();
  setTestConfigValue("openRealFileOnClick", true);
  const resetState = fakeMemento();
  const resetHarness = makeHarness(resetState);
  try {
    await flush();
    resetHarness.controller.bindView("v");
    await resetHarness.controller.handle({ type: "ready" }, "v");
    await resetHarness.controller.handle({ type: "fileOpen/change", action: { type: "reset" } }, "v");
    assert.deepEqual(resetState.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [], removed: [], choices: {}, openRealFileOnClick: false,
    }, "恢复默认重置为 false");
    const writesAfterReset = resetState.writes.length;
    const restarted = makeHarness(resetState);
    try {
      await flush();
      assert.equal(resetState.writes.length, writesAfterReset, "恢复默认后不重导入旧全局 true");
      restarted.controller.bindView("r");
      await restarted.controller.handle({ type: "ready" }, "r");
      assert.strictEqual(filePreferenceFromLatest(restarted.frames).openRealFileOnClick, false);
    } finally {
      restarted.dispose();
    }
  } finally {
    resetHarness.dispose();
  }
  resetTestConfig();
}

// 特殊配置命令路由与刷新帧：固定命令，不接受界面传命令名。
{
  resetTestConfig();
  const state = fakeMemento({
    [FILE_OPEN_PREFERENCE_KEY]: { added: [], removed: [], choices: {}, openRealFileOnClick: false },
  });
  const { controller, frames, dispose } = makeHarness(state);
  controller.bindView("v");
  await controller.handle({ type: "ready" }, "v");
  const commands = vscode.commands as unknown as {
    executeCommand(command: string, ...args: unknown[]): Promise<unknown>;
  };
  const originalExecute = commands.executeCommand;
  const calls: Array<{ command: string; args: unknown[] }> = [];
  commands.executeCommand = async (command: string, ...args: unknown[]) => {
    calls.push({ command, args });
    return undefined;
  };
  try {
    await controller.handle({ type: "openExtensionSettings" } as unknown as WebviewToHost, "v");
    await controller.handle({ type: "showControlPanel" } as unknown as WebviewToHost, "v");
    assert.deepEqual(calls, [
      { command: "workbench.action.openSettings", args: ["@ext:Lin515.dsh-chat"] },
      { command: "dshChat.showControlPanel", args: [] },
    ]);
  } finally {
    commands.executeCommand = originalExecute;
    dispose();
  }
}

// 迁移写入在途：添加后缀须等待迁移完成，同一时间工具栏写入不受影响；释放后数据合并。
{
  resetTestConfig();
  setTestConfigValue("fileOpenChoices", { ".pdf": "vscode" });
  const state = fakeMemento();
  let releaseMigration!: () => void;
  const migrationBlocked = new Promise<void>((resolve) => { releaseMigration = resolve; });
  state.beforeNextUpdate(() => migrationBlocked);
  const { controller, frames, dispose } = makeHarness(state);
  controller.bindView("v");
  try {
    const fileChange = controller.handle({ type: "fileOpen/change", action: { type: "add", extension: ".xyz" } }, "v");
    const toolbarChange = controller.handle({ type: "toolbar/change", action: { type: "hide", id: "attach:full" } }, "v");
    await flush();

    const toolbarCommitted = {
      enabled: DEFAULT_TOOLBAR_PREFERENCE.enabled.filter((id) => id !== "attach:full"),
      hidden: [...DEFAULT_TOOLBAR_PREFERENCE.hidden, "attach:full"],
    } satisfies ToolbarPreference;
    assert.deepEqual(state.get(key), toolbarCommitted, "文件偏好迁移阻塞时工具栏写入仍独立完成");
    assert.deepEqual(
      state.writes.filter((write) => write.key === FILE_OPEN_PREFERENCE_KEY).map((write) => write.value),
      [{ added: [], removed: [], choices: { ".pdf": "vscode" }, openRealFileOnClick: false }],
      "后续文件偏好动作排在迁移写入之后，不越过它",
    );
    assert.deepEqual(
      relevantFrames(frames),
      [{ target: "all", frame: preference(toolbarCommitted) }],
      "工具栏成功写入立即广播，不等文件偏好迁移",
    );

    releaseMigration();
    await Promise.all([fileChange, toolbarChange]);
    assert.deepEqual(state.get(FILE_OPEN_PREFERENCE_KEY), {
      added: [".xyz"],
      removed: [],
      choices: { ".pdf": "vscode" },
      openRealFileOnClick: false,
    }, "释放迁移后，排队的添加动作在迁移值之上合并");
    assert.deepEqual(
      state.writes.filter((write) => write.key === FILE_OPEN_PREFERENCE_KEY).map((write) => write.value),
      [
        { added: [], removed: [], choices: { ".pdf": "vscode" }, openRealFileOnClick: false },
        { added: [".xyz"], removed: [], choices: { ".pdf": "vscode" }, openRealFileOnClick: false },
      ],
    );
    assert.deepEqual(
      filePreferenceFromLatest(frames),
      filePreference([...FILE_OPEN_EXTENSIONS, ".xyz"], { ".pdf": "vscode" }),
    );
  } finally {
    releaseMigration();
    dispose();
  }
}

console.log("toolbar-preferences-host: 就绪顺序、活动窗口路由、特殊配置双偏好、迁移与串行回显 ✓");
