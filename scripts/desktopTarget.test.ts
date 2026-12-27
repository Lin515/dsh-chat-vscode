/**
 * 离线断言：**桌面端启动目标解析**（`src/dsh/desktopTarget.ts`）与 macOS 写法下的认人收窄。
 *
 * 只测纯解析与注入的文件系统探测，不读真实 `/Applications`、不启动任何应用：
 * 1. 非 macOS 原样返回（不猜 `.app`）；
 * 2. macOS 可执行文件路径（含 `.app/Contents/MacOS/...`）原样返回；
 * 3. `.app` 包路径 → `Contents/Info.plist` 的 `CFBundleExecutable` → `Contents/MacOS/<name>`；
 * 4. `Info.plist` 缺失 / 非法 / 指向包外时回退到包名；
 * 5. 应用名（带或不带 `.app`）在 `/Applications`、`~/Applications` 中解析；
 * 6. 找不到的应用名原样返回，由 `spawn` 如实报错；
 * 7. `.app` 路径与应用名都能匹配宿主子进程的命令行（认人收窄沿用配置原文）。
 *
 * 运行：npm test（已登记到 esbuild.scripts.mjs 的 entries）
 */
import {
  appBundleExecutable,
  bundleExecutableName,
  resolveDesktopExecutable,
  type DesktopPathProbe,
} from "../src/dsh/desktopTarget";
import { isDesktopHostCommand } from "../src/dsh/desktopSession";

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`   ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

const PLIST = (executable: string) => [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  '<plist version="1.0">',
  "<dict>",
  "  <key>CFBundleName</key>",
  "  <string>DeepSeek Harness</string>",
  "  <key>CFBundleExecutable</key>",
  `  <string>${executable}</string>`,
  "</dict>",
  "</plist>",
].join("\n");

/** 按给定文件表造一个探测实现；目录与文件分别登记。 */
function probeOf(entries: Record<string, string | "dir">): DesktopPathProbe {
  const files = new Map<string, string>();
  const directories = new Set<string>();
  for (const [path, value] of Object.entries(entries)) {
    if (value === "dir") directories.add(path);
    else files.set(path, value);
  }
  return {
    isFile: (path) => files.has(path),
    isDirectory: (path) => directories.has(path),
    readText: (path) => files.get(path),
  };
}

const APP = "/Applications/DeepSeek Harness.app";
const EXE = `${APP}/Contents/MacOS/DeepSeek Harness`;
const installed = probeOf({
  [APP]: "dir",
  [`${APP}/Contents/Info.plist`]: PLIST("DeepSeek Harness"),
  [EXE]: "",
});

// ---------- 1. 非 macOS：原样返回 ----------
{
  check(
    "Windows 上 `.app` 路径原样返回（不改写其它平台的可执行文件语义）",
    resolveDesktopExecutable("C:\\Apps\\DeepSeek Harness.app", { platform: "win32" }) === "C:\\Apps\\DeepSeek Harness.app",
  );
  check(
    "Windows 上应用名原样返回",
    resolveDesktopExecutable("DeepSeek Harness", { platform: "win32", probe: installed }) === "DeepSeek Harness",
  );
  check("Linux 上原样返回", resolveDesktopExecutable(APP, { platform: "linux", probe: installed }) === APP);
  check("空白配置保持空白", resolveDesktopExecutable("   ", { platform: "darwin", probe: installed }) === "");
}

// ---------- 2. macOS：直接可执行文件路径 ----------
{
  check(
    "包内可执行文件路径原样返回（旧写法不受影响）",
    resolveDesktopExecutable(EXE, { platform: "darwin", probe: installed }) === EXE,
  );
  check(
    "普通可执行文件路径原样返回",
    resolveDesktopExecutable("/usr/local/bin/dsh-desktop", { platform: "darwin", probe: installed }) === "/usr/local/bin/dsh-desktop",
  );
  check(
    "未被导入为应用包的文件路径不会按 `.app` 解析",
    resolveDesktopExecutable("/opt/tools/helper", { platform: "darwin", probe: installed }) === "/opt/tools/helper",
  );
}

// ---------- 3. macOS：`.app` 应用包路径 ----------
{
  check(
    "`.app` 路径解析到 `Contents/MacOS/<CFBundleExecutable>`",
    resolveDesktopExecutable(APP, { platform: "darwin", probe: installed }) === EXE,
    resolveDesktopExecutable(APP, { platform: "darwin", probe: installed }),
  );
  check(
    "`.app` 路径末尾带斜杠同样解析",
    resolveDesktopExecutable(`${APP}/`, { platform: "darwin", probe: installed }) === EXE,
  );
  const named = "/Applications/Harness Beta.app";
  const renamed = probeOf({
    [named]: "dir",
    [`${named}/Contents/Info.plist`]: PLIST("ds-desktop"),
    [`${named}/Contents/MacOS/ds-desktop`]: "",
  });
  check(
    "包内可执行文件名可以与包名不同（以 Info.plist 为准）",
    resolveDesktopExecutable(named, { platform: "darwin", probe: renamed }) === `${named}/Contents/MacOS/ds-desktop`,
    resolveDesktopExecutable(named, { platform: "darwin", probe: renamed }),
  );
  check(
    "应用包装在自定义目录时按 `.app` 路径解析",
    resolveDesktopExecutable("/Users/me/Downloads/DeepSeek Harness.app", { platform: "darwin", probe: installed }) ===
      "/Users/me/Downloads/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness",
  );
}

// ---------- 4. Info.plist 读取与回退 ----------
{
  check(
    "从 XML plist 取 CFBundleExecutable",
    bundleExecutableName(PLIST("DeepSeek Harness")) === "DeepSeek Harness",
  );
  check(
    "CFBundleExecutable 的 XML 实体被解码",
    bundleExecutableName(PLIST("DeepSeek &amp; Co")) === "DeepSeek & Co",
  );
  check("plist 里没有这一项给 undefined", bundleExecutableName("<plist><dict></dict></plist>") === undefined);
  check("空白的 CFBundleExecutable 不算", bundleExecutableName(PLIST("   ")) === undefined);
  check("带路径分隔符的 CFBundleExecutable 不算（不越出 Contents/MacOS）", bundleExecutableName(PLIST("../evil")) === undefined);
  check("`..` 不算", bundleExecutableName(PLIST("..")) === undefined);

  const other = "/Applications/Other.app";
  const noPlist = probeOf({
    [other]: "dir",
    [`${other}/Contents/MacOS/Other`]: "",
  });
  check(
    "没有 Info.plist 时回退到 `Contents/MacOS/<包名>`",
    resolveDesktopExecutable(other, { platform: "darwin", probe: noPlist }) === `${other}/Contents/MacOS/Other`,
  );
  const badPlist = probeOf({
    [other]: "dir",
    [`${other}/Contents/Info.plist`]: PLIST("../evil"),
    [`${other}/Contents/MacOS/Other`]: "",
  });
  check(
    "Info.plist 指向包外时回退到包名（不拼出包外路径）",
    resolveDesktopExecutable(other, { platform: "darwin", probe: badPlist }) === `${other}/Contents/MacOS/Other`,
  );
  const declaredMissing = probeOf({
    [other]: "dir",
    [`${other}/Contents/Info.plist`]: PLIST("OtherHelper"),
  });
  check(
    "Info.plist 声明的文件不存在且包名候选也不在时，仍返回声明的路径交给 spawn 报 ENOENT",
    appBundleExecutable(other, declaredMissing) === `${other}/Contents/MacOS/OtherHelper`,
  );
  const declaredMissingFallback = probeOf({
    [other]: "dir",
    [`${other}/Contents/Info.plist`]: PLIST("OtherHelper"),
    [`${other}/Contents/MacOS/Other`]: "",
  });
  check(
    "声明文件不在但包名候选在时回退到实际存在的候选",
    appBundleExecutable(other, declaredMissingFallback) === `${other}/Contents/MacOS/Other`,
  );
}

// ---------- 5. macOS：DMG 安装版只填应用名 ----------
{
  check(
    "只写应用名（不带 `.app`）：从 `/Applications` 找到并解析",
    resolveDesktopExecutable("DeepSeek Harness", { platform: "darwin", home: "/Users/tester", probe: installed }) === EXE,
  );
  check(
    "只写应用包文件名（带 `.app`）：同样解析",
    resolveDesktopExecutable("DeepSeek Harness.app", { platform: "darwin", home: "/Users/tester", probe: installed }) === EXE,
  );
  check(
    "大小写不敏感匹配 `.app` 后缀写法",
    resolveDesktopExecutable("DeepSeek Harness.APP", { platform: "darwin", home: "/Users/tester", probe: installed }) === EXE,
  );

  const userApp = "/Users/tester/Applications/Tool.app";
  const userInstalled = probeOf({
    [userApp]: "dir",
    [`${userApp}/Contents/Info.plist`]: PLIST("Tool"),
    [`${userApp}/Contents/MacOS/Tool`]: "",
  });
  check(
    "`/Applications` 没有时从 `~/Applications` 找到（DMG 也可拖到用户应用目录）",
    resolveDesktopExecutable("Tool", { platform: "darwin", home: "/Users/tester", probe: userInstalled }) ===
      `${userApp}/Contents/MacOS/Tool`,
  );
  const userHarness = "/Users/tester/Applications/DeepSeek Harness.app";
  const both = probeOf({
    [APP]: "dir",
    [`${APP}/Contents/Info.plist`]: PLIST("System"),
    [`${APP}/Contents/MacOS/System`]: "",
    [userHarness]: "dir",
    [`${userHarness}/Contents/Info.plist`]: PLIST("User"),
    [`${userHarness}/Contents/MacOS/User`]: "",
  });
  check(
    "同名应用在两处都存在时 `/Applications` 胜出",
    resolveDesktopExecutable("DeepSeek Harness", {
      platform: "darwin",
      home: "/Users/tester",
      probe: both,
    }) === `${APP}/Contents/MacOS/System`,
  );

  check(
    "找不到的应用名原样返回（不猜路径，交给 spawn 如实报错）",
    resolveDesktopExecutable("Not Installed", { platform: "darwin", home: "/Users/tester", probe: installed }) ===
      "Not Installed",
  );
  check(
    "找不到的应用包文件名也原样返回",
    resolveDesktopExecutable("Not Installed.app", { platform: "darwin", home: "/Users/tester", probe: installed }) ===
      "Not Installed.app",
  );
  check(
    "主目录为空时只查 `/Applications`",
    resolveDesktopExecutable("DeepSeek Harness", { platform: "darwin", home: "", probe: installed }) === EXE,
  );
}

// ---------- 6. 认人收窄：`.app` 路径与应用名都出现在宿主命令行里 ----------
{
  const MAC_APP = "/Applications/DeepSeek Harness.app";
  const MAC_EXE = `${MAC_APP}/Contents/MacOS/DeepSeek Harness`;
  const HOST_COMMAND =
    `"${MAC_EXE}" --expose-internals "${MAC_APP}/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/index.js" ` +
    `"${MAC_APP}/Contents/Resources" "/Users/me/.dsh/desktop" ""`;
  check("macOS 宿主命令行带签名时认", isDesktopHostCommand(HOST_COMMAND));
  check(
    "配置 `.app` 路径时能收窄到这份安装（命令行包含包路径）",
    isDesktopHostCommand(HOST_COMMAND, MAC_APP),
  );
  check(
    "配置 `.app/`（末尾斜杠）同样能收窄",
    isDesktopHostCommand(HOST_COMMAND, `${MAC_APP}/`),
  );
  check(
    "只配置应用包名（带 `.app`）能收窄",
    isDesktopHostCommand(HOST_COMMAND, "DeepSeek Harness.app"),
  );
  check(
    "只配置应用名（不带 `.app`）能收窄",
    isDesktopHostCommand(HOST_COMMAND, "DeepSeek Harness"),
  );
  check(
    "配置另一份同名安装的完整路径时认不到（收窄仍有效）",
    !isDesktopHostCommand(HOST_COMMAND, "/Users/me/Applications/DeepSeek Harness.app"),
  );
  check(
    "配置包内可执行文件路径（旧写法）仍能收窄",
    isDesktopHostCommand(HOST_COMMAND, MAC_EXE),
  );
  check(
    "Windows 路径收窄口径不受末尾斜杠处理影响",
    isDesktopHostCommand(
      '"C:\\Apps\\DSH Desktop\\dsh-desktop.exe" --expose-internals "C:\\Apps\\DSH Desktop\\runtime\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js"',
      "C:\\Apps\\DSH Desktop\\dsh-desktop.exe",
    ),
  );
}

if (failures > 0) {
  console.error(`\n✗ 桌面端启动目标解析：${failures} 项未通过`);
  process.exitCode = 1;
} else {
  console.log("\n✓ 桌面端启动目标解析（`.app` / 安装版应用名 / Info.plist 回退 / 认人收窄）全通过");
}
