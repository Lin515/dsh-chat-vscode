/**
 * 扩展清单（package.json）的图标口径：编辑器标题栏（文件组右上角）的
 * 「在本分组新建对话窗口」必须是**鲸鱼**——与活动栏 / 扩展图标同一只 DeepSeek
 * 鲸鱼，不许退回会话气泡 codicon（`$(comment-discussion)`，正是被换掉的那个）。
 *
 * 用户 2026-09-15 口径：这个按钮要用鲸鱼图标，不要会话图标。
 *
 * 为什么是 `{light, dark}` 两份单色 SVG：VS Code 1.83.0 曾把命令文件图标改成
 * mask 着色，1.83.1 又回退成按 SVG 原色渲染（microsoft/vscode#194710），所以
 * 浅色主题给黑、深色主题给白，两份各管一边（VS Code 的 Command icon 规范：
 * 16×16、单色、SVG）。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const manifest = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
  main: string;
  icon: string;
  l10n: string;
  files?: string[];
  engines?: { node?: string };
  contributes?: {
    commands?: { command: string; title?: string; icon?: unknown }[];
    menus?: Record<string, { command: string; when?: string }[]>;
    configuration?: { properties?: Record<string, Record<string, unknown>> }[];
  };
};

// 兼容既有的 `pkg` 命名（下面第一节读的是同一次解析结果）
const pkg = manifest;

// ---------- 1. 命令图标指向鲸鱼的两份 SVG，不是 codicon ----------
const command = pkg.contributes?.commands?.find(
  (entry) => entry.command === "dshChat.newSessionInGroup",
);
assert.ok(command, "package.json 必须有 dshChat.newSessionInGroup 命令");
const icon = command.icon as { light?: string; dark?: string } | string | undefined;
assert.ok(
  typeof icon === "object" && icon !== null,
  "newSessionInGroup 的图标必须是 {light, dark} 两份文件（深浅主题各一份单色鲸鱼）",
);
const { light, dark } = icon as { light?: string; dark?: string };
assert.strictEqual(light, "media/whale-light.svg", "浅色主题的图标应是 media/whale-light.svg");
assert.strictEqual(dark, "media/whale-dark.svg", "深色主题的图标应是 media/whale-dark.svg");
for (const path of [light, dark]) {
  assert.ok(
    !/^\$\(/.test(path as string),
    "图标不许退回 $(…) codicon——会话气泡（comment-discussion）正是被换掉的那个",
  );
}

// 按住 Alt 的同一颗按钮走另一条命令：VS Code 会把图标换成那条命令自己的 icon
// （`MenuItemActionItem.updateClass`），没有 icon 就整颗变空。所以 Alt 分支也
// 必须声明同一只鲸鱼——按住 Alt 时按钮不换形、不变空。
const beside = pkg.contributes?.commands?.find(
  (entry) => entry.command === "dshChat.newSessionBeside",
);
assert.ok(beside, "package.json 必须有 dshChat.newSessionBeside 命令（鲸鱼的 Alt 分支）");
assert.deepStrictEqual(
  beside.icon,
  { light: "media/whale-light.svg", dark: "media/whale-dark.svg" },
  "Alt 分支的图标必须与单击那条一致（VS Code 会换成 alt 命令的 icon）",
);

// ---------- 2. 两份 SVG 必须真的在，且是「同一只鲸鱼」 ----------
//
// vsix 打包靠 `media/` 整目录进包，这里少一份按钮就哑成空白；路径数据与
// `media/icon.svg`（活动栏 / 扩展图标那只鲸鱼）逐字一致，只是尺寸（16×16）
// 与颜色（浅色黑 / 深色白）不同。
const brandD = /d="([^"]+)"/.exec(readFileSync(join(process.cwd(), "media", "icon.svg"), "utf8"))?.[1];
assert.ok(brandD, "media/icon.svg 里应当能取到鲸鱼的路径数据");
for (const [name, fill] of [
  ["media/whale-light.svg", "#000"],
  ["media/whale-dark.svg", "#fff"],
] as const) {
  const svg = readFileSync(join(process.cwd(), name), "utf8");
  assert.strictEqual(
    /d="([^"]+)"/.exec(svg)?.[1],
    brandD,
    `${name} 必须与 media/icon.svg 是同一只鲸鱼（路径数据一致）`,
  );
  assert.ok(svg.includes(`fill="${fill}"`), `${name} 的填充色应是 ${fill}（浅色黑 / 深色白）`);
  assert.ok(
    /width="16" height="16"/.test(svg),
    `${name} 应声明 16×16（命令图标规范：14×14 内容 + 1px 边距）`,
  );
}

console.log("manifest: newSessionInGroup / newSessionBeside = 同一只鲸鱼图标（两份单色 SVG，与品牌鲸同形）✓");

// ---------- 1c. 特殊配置入口：旧命令 ID 保留、显示名更新，文件打开偏好退出公开设置 ----------
//
// 旧命令 ID 要继续可用（快捷键 / API 不失效），但用户看到的名称改为「特殊配置」；
// 文件类型打开方式与单击打开本机原件都不再作为公开配置项暴露，统一在特殊配置里管理。
{
  const nlsEn = JSON.parse(readFileSync(join(process.cwd(), "package.nls.json"), "utf8")) as Record<string, string>;
  const nlsZh = JSON.parse(readFileSync(join(process.cwd(), "package.nls.zh-cn.json"), "utf8")) as Record<string, string>;

  const prefsCommand = manifest.contributes?.commands?.find(
    (entry) => entry.command === "dshChat.toolbarPreferences",
  );
  assert.ok(prefsCommand, "旧命令 ID dshChat.toolbarPreferences 必须保留");
  assert.strictEqual(
    prefsCommand.title,
    "%cmd.toolbarPreferences.title%",
    "特殊配置命令标题仍由 NLS 提供",
  );
  assert.strictEqual(
    nlsEn["cmd.toolbarPreferences.title"],
    "DSH: Special Settings",
    "英文显示名应为 DSH: Special Settings",
  );
  assert.strictEqual(nlsZh["cmd.toolbarPreferences.title"], "DSH: 特殊配置", "中文显示名应为 DSH: 特殊配置");

  const properties = Object.assign(
    {},
    ...(manifest.contributes?.configuration ?? []).map((section) => section.properties ?? {}),
  ) as Record<string, Record<string, unknown>>;
  assert.ok(
    !("dshChat.fileOpenChoices" in properties),
    "dshChat.fileOpenChoices 已不是公开配置项，打开方式只在特殊配置里管理",
  );
  assert.ok(
    !("config.fileOpenChoices" in nlsEn) && !("config.fileOpenChoices" in nlsZh),
    "删除 dshChat.fileOpenChoices 后，两份 NLS 的旧说明也要删掉",
  );

  assert.ok(
    !("dshChat.openRealFileOnClick" in properties),
    "dshChat.openRealFileOnClick 已移入特殊配置「文件打开方式」，不再是公开配置项",
  );
  assert.ok(
    !("config.openRealFileOnClick" in nlsEn) && !("config.openRealFileOnClick" in nlsZh),
    "删除 dshChat.openRealFileOnClick 后，两份 NLS 的旧说明也要删掉",
  );
}
console.log("manifest: 特殊配置命令与公开配置项（旧文件打开设置已移除） ✓");

// ---------- 2b. 内部 DSH 命令在命令面板按单个 context key 互斥展示 ----------
//
// 未配置时四条命令全部隐藏；已配置没有守护进程只显示启动；守护进程在但没有控制连接
// 只显示连接；本窗口已持有控制连接才显示停止与重启。判定在控制器，清单只按同一个
// context key 的取值门控。
{
  const entries = manifest.contributes?.menus?.commandPalette ?? [];
  const expected = new Map([
    ["dshChat.startServer", "start"],
    ["dshChat.connectInternal", "connect"],
    ["dshChat.stopServer", "stop"],
    ["dshChat.restartServer", "stop"],
  ]);
  for (const [command, action] of expected) {
    const matches = entries.filter((entry) => entry.command === command);
    assert.strictEqual(matches.length, 1, `${command} 在 commandPalette 中必须有且仅有一条门控`);
    assert.strictEqual(
      matches[0].when,
      `dshChat.internalAction == ${action}`,
      `${command} 必须只在 dshChat.internalAction == ${action} 时出现在命令面板`,
    );
  }
}
console.log("manifest: 内部 DSH 命令按单个 context key 互斥出现在命令面板 ✓");

// ---------- 2c. 控制面板：新命令 + 旧诊断别名 + 恢复激活事件 ----------
//
// 「DSH: 控制面板」从命令面板/快捷键/聊天更多操作都能打开同一份单例编辑器标签页；
// 旧 dshChat.showDiagnostics 保留为聚焦诊断区的别名，不删除既有命令 ID。
{
  const raw = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
    activationEvents?: string[];
    contributes?: { commands?: { command: string; title?: string }[] };
  };
  const open = raw.contributes?.commands?.find((entry) => entry.command === "dshChat.showControlPanel");
  assert.ok(open, "package.json 必须有 dshChat.showControlPanel 命令");
  assert.strictEqual(open.title, "%cmd.showControlPanel.title%", "控制面板命令标题由 NLS 提供");
  const legacy = raw.contributes?.commands?.find((entry) => entry.command === "dshChat.showDiagnostics");
  assert.ok(legacy, "旧命令 dshChat.showDiagnostics 必须保留（聚焦同一面板的诊断区）");
  const nlsEn = JSON.parse(readFileSync(join(process.cwd(), "package.nls.json"), "utf8")) as Record<string, string>;
  const nlsZh = JSON.parse(readFileSync(join(process.cwd(), "package.nls.zh-cn.json"), "utf8")) as Record<string, string>;
  assert.strictEqual(nlsEn["cmd.showControlPanel.title"], "DSH: Control Panel", "英文命令标题");
  assert.strictEqual(nlsZh["cmd.showControlPanel.title"], "DSH: 控制面板", "中文命令标题");
  assert.ok(
    raw.activationEvents?.includes("onWebviewPanel:dshChat.controlPanel"),
    "控制面板要保持打开：激活事件必须包含 onWebviewPanel:dshChat.controlPanel，重开工作区才能恢复",
  );
  assert.ok(
    raw.activationEvents?.includes("onWebviewPanel:dshChat.panel"),
    "聊天编辑区面板的激活事件保留",
  );
}
console.log("manifest: 控制面板命令、旧诊断别名与面板恢复激活事件 ✓");

// ---------- 3. 发布包用白名单 ----------
//
// `package.json` 的 `files` 是**白名单**（没列的不进包），`.vscodeignore` 是黑名单（没列的一律进包）。
// 黑名单已经漏过三次：`AGENTS.md`、四张测试截图、以及会话里随手写的 `ToDo.md`，每次都靠人记得补一行。
// 两条实测事实：
// ① vsce **不允许**两者共存——同时存在直接 exit 1（所以这个文件必须不存在）；
// ② `files` 里写错或过期的模式会让 vsce 退出 1 并点名，所以「写错」不会静默。
// 反过来，白名单会**静默漏掉需要的文件**：实测漏掉过 `CHANGELOG.md` 与 `LICENSE`（vsce 的
// readme / changelog / license 处理器只处理**通过了过滤**的文件，漏掉时不报错、包照出）。
// 所以下面按清单里真正被引用的位置逐条钉——删掉任何一条都会在这里变红。
{
  const root = process.cwd();
  assert.ok(
    !existsSync(join(root, ".vscodeignore")),
    "仓库里不许再出现 .vscodeignore：vsce 不允许它与 files 白名单共存，同时存在会让 npm run package 直接失败",
  );

  const files = manifest.files ?? [];
  assert.ok(files.length > 0, "package.json 必须有非空的 files 白名单，否则等于没有过滤");
  // 白名单模式一律用 `/`（npm/vsce 的约定），而 `join()` 在 Windows 上给反斜杠——断言必须两边都对，
  // 否则本地绿、Linux CI 红（或反之）
  const covered = (rawTarget: string): boolean => {
    const target = rawTarget.replace(/\\/g, "/");
    return files.some((pattern) => pattern === target || target.startsWith(`${pattern}/`));
  };

  // 由清单自己推导出「必须进包」的位置，而不是抄一份清单（抄的那份迟早与清单脱节）
  const required: [string, string][] = [
    [manifest.main, "main 指向的入口"],
    [manifest.icon, "扩展图标"],
    [join(manifest.l10n.replace(/^\.\//, ""), "bundle.l10n.zh-cn.json"), "VS Code 原生 UI 的中文译文"],
    ["package.nls.json", "package.json 里 %key% 的英文源串"],
    ["package.nls.zh-cn.json", "package.json 里 %key% 的中文串"],
    ["docs/demo.png", "README 引用的演示图（扩展详情页）"],
    ["CHANGELOG.md", "扩展页与商店页渲染的更新日志"],
    ["LICENSE", "许可证"],
    ["THIRD-PARTY-NOTICES.md", "随包第三方依赖的许可归属"],
  ];
  for (const [target, why] of required) {
    assert.ok(covered(target.replace(/^\.\//, "")), `files 白名单必须覆盖 ${target}（${why}）`);
  }
  for (const asset of ["dist/controlPanel.js", "dist/controlPanel.css"]) {
    assert.ok(covered(asset), `files 白名单必须覆盖独立控制面板产物 ${asset}`);
  }
}
console.log("manifest: 发布包走 files 白名单，且清单引用的位置都被覆盖 ✓");

// ---------- 4. 开发用 Node 版本只有一个来源 ----------
//
// Windows、WSL 与 CI 必须跑同一个补丁版本：WSL 曾因 Node 较旧而漏掉 zstd 尾随字节的
// 行为变化，本地全绿、CI 变红。`.nvmrc` 是唯一来源；工作流与 engines 只许跟着它走。
{
  const root = process.cwd();
  const nvmrc = readFileSync(join(root, ".nvmrc"), "utf8").trim();
  assert.match(nvmrc, /^\d+\.\d+\.\d+$/, ".nvmrc 必须是精确版本号（x.y.z）");
  const nodeRange = manifest.engines?.node;
  assert.ok(nodeRange, "package.json 的 engines 必须声明 node");
  assert.ok(
    nodeRange.includes(`>=${nvmrc}`),
    `engines.node 的下限必须与 .nvmrc 一致（期望 >=${nvmrc}，实际 ${nodeRange}）`,
  );
  const workflow = readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8");
  assert.ok(
    /node-version-file:\s*\.nvmrc/.test(workflow),
    "release 工作流必须用 node-version-file 读取 .nvmrc",
  );
  assert.ok(
    !/node-version:\s*["']?\d/.test(workflow),
    "release 工作流不得写死 node-version（会与 .nvmrc 漂移）",
  );
}
console.log("manifest: Node 版本由 .nvmrc 单一来源固定，CI 与 engines 跟它一致 ✓");

// 发布工作流：正式标签要把同一个 VSIX 发布到扩展商店，凭据只能用 GitHub OIDC
// （Marketplace Trusted Publishing），不保存 PAT；预发布标签由脚本跳过商店。
{
  const root = process.cwd();
  const workflow = readFileSync(join(root, ".github", "workflows", "release.yml"), "utf8");
  const vsceRange = (
    JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      devDependencies?: Record<string, string>;
    }
  ).devDependencies?.["@vscode/vsce"];
  assert.ok(
    typeof vsceRange === "string" && /^\^?4\./.test(vsceRange),
    `--oidc 需要 @vscode/vsce 4.x（当前 ${vsceRange ?? "未声明"}）`,
  );
  assert.match(workflow, /^\s*id-token:\s*write\b/m, "release 工作流必须声明 id-token: write");
  assert.match(
    workflow,
    /vsce publish[\s\S]*?--packagePath[\s\S]*?--skip-duplicate[\s\S]*?--oidc/,
    "release 工作流必须用 vsce publish --packagePath --skip-duplicate --oidc 发布已打包的 vsix",
  );
  assert.ok(!workflow.includes("VSCE_PAT"), "release 工作流不得依赖 VSCE_PAT 密钥");
}
console.log("manifest: 正式标签经 Trusted Publishing（OIDC）发布到扩展商店，不保存 PAT ✓");

// ---------- 5. 特殊配置的同步键在激活时统一登记 ----------
//
// 工具栏保留优先级与文件打开方式都通过 globalState 的同步键随 VS Code Settings Sync
// 走。键清单由 controller 导出，extension 在激活期统一登记一次，避免多处各登记一部分。
{
  const extension = readFileSync(join(process.cwd(), "src", "extension.ts"), "utf8");
  assert.match(
    extension,
    /context\.globalState\.setKeysForSync\(\s*SPECIAL_PREFERENCE_KEYS\s*\)/,
    "激活时必须用 SPECIAL_PREFERENCE_KEYS 调用 setKeysForSync",
  );
  assert.strictEqual(
    extension.split("context.globalState.setKeysForSync(").length - 1,
    1,
    "同步键清单只统一登记一次（不要在多个地方各登记一部分）",
  );
}
console.log("manifest: 激活时用 SPECIAL_PREFERENCE_KEYS 统一登记 VS Code Settings Sync ✓");
