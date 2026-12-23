/**
 * 正文文件链接的共用清单、点击意图 / 发帧与悬停标题。
 *
 * 覆盖 shared/fileOpen.ts 的清单与字面扩展名判据、fileOpenPort.ts 各入口端口的
 * 点击动作与悬停标题矩阵（配置关闭 / 打开、清单内 / 外、Ctrl/Cmd/Alt/Shift 组合）、
 * fileOpenFrame 的帧形状、平台修饰键标签，以及宿主标记 `@externalFileUnavailable`
 * 在两种语言下都能解析。
 *
 * 只测纯函数与真实文案词典；不启动 DSH、不调用系统程序。DOM 点击矩阵见
 * scripts/fileOpenClick.test.ts。
 */
import assert from "node:assert";
import { FILE_OPEN_EXTENSIONS, offersOpenChoice } from "../src/shared/fileOpen";
import {
  auxiliaryMarkdownFileOpenPort,
  changesFileOpenPort,
  directFileOpenPort,
  fileOpenFrame,
  fileOpenPolicy,
  markdownFileOpenPort,
  READ_FILE_INTENT,
  REAL_FILE_INTENT,
  type FileOpenPolicy,
} from "../src/webview/fileOpenPort";
import {
  externalLinkHoverTitle,
  mergeHoverTitle,
  resolvedFilePath,
} from "../src/webview/linkHovers";
import { altLabelFor, modifierLabelFor } from "../src/webview/modifierLabel";
import { dictionaryFor, resolveText } from "../src/webview/texts";

const zh = dictionaryFor("zh");
const en = dictionaryFor("en");

// ---------- 1. 共用清单：原 16 种 Office/WPS + HTML 家族 + PDF/EPUB ----------
{
  const expected = [
    ".doc", ".docx", ".docm", ".xls", ".xlsx", ".xlsm", ".ppt", ".pptx", ".pptm",
    ".odt", ".ods", ".odp", ".rtf", ".wps", ".et", ".dps",
    ".html", ".htm", ".xhtml", ".shtml", ".pdf", ".epub",
  ];
  assert.deepStrictEqual([...FILE_OPEN_EXTENSIONS].sort(), [...expected].sort());
  assert.ok(FILE_OPEN_EXTENSIONS.every((ext) => ext.startsWith(".") && ext === ext.toLowerCase()));
  for (const ext of expected) {
    for (const path of [
      `report${ext}`,
      `D:\\dev\\demo\\report${ext.toUpperCase()}`,
      `../out/weekly.report${ext}`,
      `\\\\server\\share\\report${ext}`,
    ]) {
      assert.strictEqual(offersOpenChoice(path), true, `清单内应命中：${path}`);
    }
  }
  for (const path of [
    "",
    "pdf",
    ".pdf",
    "..pdf",
    "dir/.docx",
    "report.pdf?download=1",
    "report.pdf#page=2",
    "report.pdf ",
    "report.pdf.",
    "report.pdf\t",
    "report.pdf:stream",
    "report.pdf::$DATA",
    "C:report.pdf",
    "report.pdf.exe",
    "report.htmlx",
    "report.mhtml",
    "report.svg",
    "out/index.html/a.ts",
    "folder.html/a.ts",
  ]) {
    assert.strictEqual(offersOpenChoice(path), false, `不应进入选择器：${JSON.stringify(path)}`);
  }
}
console.log("linkHovers: 共用清单 22 项，按字面文件名末扩展名判大小写，拒绝伪扩展名 / ADS / 空白 / 纯扩展名 ✓");

// ---------- 1b. 平台修饰键标签：Mac 是 Cmd/Option，其余是 Ctrl/Alt ----------
{
  assert.strictEqual(modifierLabelFor("MacIntel"), "Cmd");
  assert.strictEqual(modifierLabelFor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "Cmd");
  assert.strictEqual(modifierLabelFor("Win32"), "Ctrl");
  assert.strictEqual(modifierLabelFor("Mozilla/5.0 (Windows NT 10.0; Win64; x64)"), "Ctrl");
  assert.strictEqual(modifierLabelFor("Linux x86_64"), "Ctrl");
  assert.strictEqual(modifierLabelFor(undefined), "Ctrl");
  assert.strictEqual(altLabelFor("MacIntel"), "Option");
  assert.strictEqual(altLabelFor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)"), "Option");
  assert.strictEqual(altLabelFor("Win32"), "Alt");
  assert.strictEqual(altLabelFor("Linux x86_64"), "Alt");
  assert.strictEqual(altLabelFor(undefined), "Alt");
}
console.log("linkHovers: 平台标签 Mac→Cmd/Option、Win/Linux→Ctrl/Alt ✓");

// ---------- 2. 点击意图：两轴矩阵（对象，不把组合展开成枚举） ----------
{
  const ev = (keys: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}) => ({
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...keys,
  });
  const plain = ev();
  const shift = ev({ shiftKey: true });
  const ctrl = ev({ ctrlKey: true });
  const meta = ev({ metaKey: true });
  const ctrlShift = ev({ ctrlKey: true, shiftKey: true });
  const metaShift = ev({ metaKey: true, shiftKey: true });
  const alt = ev({ altKey: true });
  const altShift = ev({ altKey: true, shiftKey: true });
  const ctrlAlt = ev({ ctrlKey: true, altKey: true });
  const metaAlt = ev({ metaKey: true, altKey: true });
  const list = ["docs/report.pptx", "out/index.html", "docs/manual.pdf", "books/guide.epub", "site/page.XHTML"];
  const other = ["src/a.ts", "notes.md", "archive.htmlx", "report.pdf "];

  const off = fileOpenPolicy(false);
  const on = fileOpenPolicy(true);
  assert.deepStrictEqual(fileOpenPolicy(undefined), off, "缺省 / 坏值一律当配置关闭");
  const bodyOff = markdownFileOpenPort({ policy: off, texts: zh, alt: "Alt", modifier: "Ctrl" });
  const bodyOn = markdownFileOpenPort({ policy: on, texts: zh, alt: "Alt", modifier: "Ctrl" });

  // 配置关闭、清单内：普通 / Alt 都 choose，Ctrl/Cmd（含与 Alt 组合）只发 default（不带 real）。
  for (const path of list) {
    for (const key of [plain, shift]) {
      assert.deepStrictEqual(bodyOff.action(key, path), { openWith: "choose" });
    }
    for (const key of [ctrl, meta, ctrlShift, metaShift, ctrlAlt, metaAlt]) {
      assert.deepStrictEqual(bodyOff.action(key, path), { openWith: "default" });
    }
    for (const key of [alt, altShift]) {
      assert.deepStrictEqual(bodyOff.action(key, path), { openWith: "choose", real: true });
    }
  }

  // 配置关闭、清单外：普通无 Ctrl 也发 choose（Host 按最终 stat 裁决）；Ctrl/Cmd 只读；
  // Alt 发 choose+real；Ctrl/Cmd+Alt 仍按 Alt 的真实文件档，不带 openWith。
  for (const path of other) {
    for (const key of [plain, shift]) {
      assert.deepStrictEqual(bodyOff.action(key, path), { openWith: "choose" });
    }
    for (const key of [ctrl, meta, ctrlShift, metaShift]) {
      assert.deepStrictEqual(bodyOff.action(key, path), READ_FILE_INTENT);
    }
    for (const key of [alt, altShift]) {
      assert.deepStrictEqual(bodyOff.action(key, path), { openWith: "choose", real: true });
    }
    for (const key of [ctrlAlt, metaAlt]) {
      assert.deepStrictEqual(bodyOff.action(key, path), REAL_FILE_INTENT);
    }
  }

  // 配置打开、清单内：普通 / Alt 的 real = 配置开启 || Alt；Ctrl/Cmd 仍是 default。
  for (const path of list) {
    for (const key of [plain, shift, alt, altShift]) {
      assert.deepStrictEqual(bodyOn.action(key, path), { openWith: "choose", real: true });
    }
    for (const key of [ctrl, meta, ctrlShift, metaShift, ctrlAlt, metaAlt]) {
      assert.deepStrictEqual(bodyOn.action(key, path), { openWith: "default" });
    }
  }

  // 配置打开、清单外：普通 / Alt 真实（仍无 openWith）；Ctrl/Cmd 只读；Ctrl/Cmd+Alt 真实。
  for (const path of other) {
    for (const key of [plain, shift, alt, altShift]) {
      assert.deepStrictEqual(bodyOn.action(key, path), { openWith: "choose", real: true });
    }
    for (const key of [ctrl, meta, ctrlShift, metaShift]) {
      assert.deepStrictEqual(bodyOn.action(key, path), READ_FILE_INTENT);
    }
    for (const key of [ctrlAlt, metaAlt]) {
      assert.deepStrictEqual(bodyOn.action(key, path), REAL_FILE_INTENT);
    }
  }

  // 发帧：两轴原样带上，缺省只读；旧的 plainClick / openFileInBrowser 不再存在。
  assert.deepStrictEqual(fileOpenFrame("docs/report.pptx", 12, { openWith: "choose" }), {
    type: "openFile",
    path: "docs/report.pptx",
    line: 12,
    link: true,
    openWith: "choose",
  });
  assert.deepStrictEqual(fileOpenFrame("docs/report.pptx", undefined, { openWith: "default" }), {
    type: "openFile",
    path: "docs/report.pptx",
    line: undefined,
    link: true,
    openWith: "default",
  });
  assert.deepStrictEqual(fileOpenFrame("docs/report.pptx", undefined, { openWith: "choose", real: true }), {
    type: "openFile",
    path: "docs/report.pptx",
    line: undefined,
    link: true,
    real: true,
    openWith: "choose",
  });
  assert.deepStrictEqual(fileOpenFrame("src/a.ts", undefined, REAL_FILE_INTENT), {
    type: "openFile",
    path: "src/a.ts",
    line: undefined,
    link: true,
    real: true,
  });
  assert.deepStrictEqual(fileOpenFrame("src/a.ts", undefined), {
    type: "openFile",
    path: "src/a.ts",
    line: undefined,
    link: true,
  });
}
console.log("linkHovers: 清单内 choose/default 与 real 两轴矩阵、清单外原行为、发帧字段 ✓");

// ---------- 2b. 直接打开文件的按钮 / 链接：只跟随真实 / 只读档 ----------
{
  const ev = (keys: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = {}) => ({
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...keys,
  });
  const plain = ev();
  const shift = ev({ shiftKey: true });
  const ctrl = ev({ ctrlKey: true });
  const meta = ev({ metaKey: true });
  const ctrlShift = ev({ ctrlKey: true, shiftKey: true });
  const metaShift = ev({ metaKey: true, shiftKey: true });
  const alt = ev({ altKey: true });
  const altShift = ev({ altKey: true, shiftKey: true });
  const ctrlAlt = ev({ ctrlKey: true, altKey: true });
  const metaAlt = ev({ metaKey: true, altKey: true });
  const off = fileOpenPolicy(false);
  const on = fileOpenPolicy(true);

  // 辅助 Markdown：配置关闭时普通 / Ctrl/Cmd/Shift 只读，Alt 真实；配置打开后普通
  // 与 Shift 真实，Ctrl/Cmd 仍只读，Alt 仍真实。键盘激活按普通单击处理。
  const auxiliaryOff = auxiliaryMarkdownFileOpenPort({ policy: off, texts: zh, alt: "Alt" });
  const auxiliaryOn = auxiliaryMarkdownFileOpenPort({ policy: on, texts: zh, alt: "Alt" });
  for (const key of [plain, shift, ctrl, meta, ctrlShift, metaShift]) {
    assert.deepStrictEqual(auxiliaryOff.action(key), READ_FILE_INTENT);
  }
  for (const key of [alt, altShift, ctrlAlt, metaAlt]) {
    assert.deepStrictEqual(auxiliaryOff.action(key), REAL_FILE_INTENT);
  }
  for (const key of [plain, shift, alt, altShift, ctrlAlt, metaAlt]) {
    assert.deepStrictEqual(auxiliaryOn.action(key), REAL_FILE_INTENT);
  }
  for (const key of [ctrl, meta, ctrlShift, metaShift]) {
    assert.deepStrictEqual(auxiliaryOn.action(key), READ_FILE_INTENT);
  }
  assert.deepStrictEqual(auxiliaryOff.action(), READ_FILE_INTENT);
  assert.deepStrictEqual(auxiliaryOn.action(), REAL_FILE_INTENT);

  // 直接打开按钮：Alt 恒真实，Ctrl/Cmd/Shift 恒只读；配置打开后无修饰键的普通单击
  // 才请求真实文件，普通单击带 diff: true，任何修饰键都直接打开。
  const button = (policy: FileOpenPolicy) =>
    directFileOpenPort({
      policy,
      texts: zh,
      alt: "Alt",
      modifier: "Ctrl",
      presentation: { diff: "onPlainClick", readonlyCopy: true, altHint: "tool" },
    });
  const buttonOff = button(off);
  const buttonOn = button(on);
  assert.deepStrictEqual(buttonOff.action(plain), { diff: true });
  assert.deepStrictEqual(buttonOff.action(shift), { diff: false });
  assert.deepStrictEqual(buttonOff.action(ctrl), { diff: false });
  assert.deepStrictEqual(buttonOff.action(meta), { diff: false });
  assert.deepStrictEqual(buttonOff.action(alt), { diff: false, real: true });
  assert.deepStrictEqual(buttonOff.action(ctrlAlt), { diff: false, real: true });
  assert.deepStrictEqual(buttonOff.action(altShift), { diff: false, real: true });
  assert.deepStrictEqual(buttonOff.action(), { diff: true });
  assert.deepStrictEqual(buttonOn.action(plain), { diff: true, real: true });
  assert.deepStrictEqual(buttonOn.action(shift), { diff: false });
  assert.deepStrictEqual(buttonOn.action(ctrl), { diff: false });
  assert.deepStrictEqual(buttonOn.action(meta), { diff: false });
  assert.deepStrictEqual(buttonOn.action(ctrlShift), { diff: false });
  assert.deepStrictEqual(buttonOn.action(metaShift), { diff: false });
  assert.deepStrictEqual(buttonOn.action(alt), { diff: false, real: true });
  assert.deepStrictEqual(buttonOn.action(ctrlAlt), { diff: false, real: true });
  assert.deepStrictEqual(buttonOn.action(), { diff: true, real: true });

  const detailOn = directFileOpenPort({
    policy: on,
    texts: zh,
    alt: "Alt",
    modifier: "Ctrl",
    presentation: { diff: "never", readonlyCopy: false, altHint: "real" },
  });
  assert.deepStrictEqual(detailOn.action(plain), { diff: false, real: true });
  assert.deepStrictEqual(detailOn.action(), { diff: false, real: true });
  assert.deepStrictEqual(detailOn.action(ctrl), { diff: false });

  // 带本轮坐标的改动入口：不跟随单击配置，普通单击看改动、Alt 真实、其余修饰键只读。
  const changes = changesFileOpenPort({ texts: zh, alt: "Alt", modifier: "Ctrl" });
  assert.deepStrictEqual(changes.action(plain), { diff: true });
  assert.deepStrictEqual(changes.action(shift), { diff: false });
  assert.deepStrictEqual(changes.action(ctrl), { diff: false });
  assert.deepStrictEqual(changes.action(meta), { diff: false });
  assert.deepStrictEqual(changes.action(alt), { diff: false, real: true });
  assert.deepStrictEqual(changes.action(ctrlAlt), { diff: false, real: true });
  assert.deepStrictEqual(changes.action(), { diff: true });
}
console.log("linkHovers: 辅助 Markdown、直接按钮与改动入口的动作矩阵 ✓");

// ---------- 3. 悬停标题：完整路径 + 按入口与设置同步的提示 ----------
{
  const path = "out/index.html";
  const resolved = "D:/dev/app/out/index.html";
  const bodyOffZh = markdownFileOpenPort({
    policy: fileOpenPolicy(false),
    texts: zh,
    alt: "Alt",
    modifier: "Ctrl",
  });
  const bodyOnZh = markdownFileOpenPort({
    policy: fileOpenPolicy(true),
    texts: zh,
    alt: "Alt",
    modifier: "Ctrl",
  });
  assert.strictEqual(
    bodyOffZh.title("D:/dev/app", path),
    `${resolved}\n${zh.openWithChoiceHint}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openWithAltRealHint("Alt")}`,
  );
  const bodyOnCmd = markdownFileOpenPort({
    policy: fileOpenPolicy(true),
    texts: zh,
    alt: "Option",
    modifier: "Cmd",
  });
  assert.strictEqual(
    bodyOnCmd.title("D:/dev/app", path),
    `${resolved}\n${zh.openWithChoiceHint}\n${zh.openWithDefaultHint("Cmd")}\n${zh.openWithSettingRealHint}`,
  );
  // 英文词典同构，使用平台标签。
  const bodyOffEn = markdownFileOpenPort({
    policy: fileOpenPolicy(false),
    texts: en,
    alt: "Option",
    modifier: "Cmd",
  });
  assert.strictEqual(
    bodyOffEn.title("D:/dev/app", path),
    `${resolved}\n${en.openWithChoiceHint}\n${en.openWithDefaultHint("Cmd")}\n${en.openWithAltRealHint("Option")}`,
  );
  assert.ok(en.openWithAltRealHint("Alt").includes("Alt") && en.openWithSettingRealHint.includes("VS Code"));

  // 清单外：配置关闭给 Alt，配置打开只给路径。
  const source = "D:/dev/app/src/a.ts";
  assert.strictEqual(
    bodyOffZh.title("D:/dev/app", "src/a.ts"),
    `${source}\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    bodyOnZh.title("D:/dev/app", "src/a.ts"),
    source,
  );

  // 辅助 Markdown：清单内文件也不说明选择器或外部程序；配置关闭保留 Alt 提示。
  const auxiliaryOff = auxiliaryMarkdownFileOpenPort({
    policy: fileOpenPolicy(false),
    texts: zh,
    alt: "Alt",
  });
  const auxiliaryOn = auxiliaryMarkdownFileOpenPort({
    policy: fileOpenPolicy(true),
    texts: zh,
    alt: "Alt",
  });
  for (const target of [path, "src/a.ts", "docs/weekly-report.pdf"]) {
    const expected = auxiliaryOff.title("D:/dev/app", target);
    assert.ok(expected.endsWith(`\n${zh.openRealFileHint("Alt")}`), `辅助入口只保留 Alt 提示：${expected}`);
    assert.ok(!expected.includes(zh.openWithChoiceHint) && !expected.includes(zh.openWithDefaultHint("Ctrl")));
    const on = auxiliaryOn.title("D:/dev/app", target);
    assert.strictEqual(on, resolvedFilePath("D:/dev/app", target), "配置打开后只保留完整路径");
    assert.ok(
      !on.includes(zh.openWithChoiceHint) && !on.includes(zh.openWithDefaultHint("Ctrl")),
      "直接入口不出现选择器或外部程序提示",
    );
  }

  // 直接打开按钮：配置关闭保留 Alt 提示，配置打开后只保留完整路径与只读提示。
  const buttonOff = directFileOpenPort({
    policy: fileOpenPolicy(false),
    texts: zh,
    alt: "Alt",
    modifier: "Ctrl",
    presentation: { diff: "onPlainClick", readonlyCopy: true, altHint: "tool" },
  });
  const buttonOn = directFileOpenPort({
    policy: fileOpenPolicy(true),
    texts: zh,
    alt: "Alt",
    modifier: "Ctrl",
    presentation: { diff: "onPlainClick", readonlyCopy: true, altHint: "tool" },
  });
  assert.strictEqual(
    buttonOff.title("src/a.ts"),
    `src/a.ts\n${zh.readonlyCopyHint("Ctrl")}\n${zh.toolOpenFileHint("Alt")}`,
  );
  assert.strictEqual(
    buttonOn.title("src/a.ts"),
    `src/a.ts\n${zh.readonlyCopyHint("Ctrl")}`,
  );
  const detailOff = directFileOpenPort({
    policy: fileOpenPolicy(false),
    texts: zh,
    alt: "Alt",
    modifier: "Ctrl",
    presentation: { diff: "never", readonlyCopy: false, altHint: "real" },
  });
  const detailOn = directFileOpenPort({
    policy: fileOpenPolicy(true),
    texts: zh,
    alt: "Alt",
    modifier: "Ctrl",
    presentation: { diff: "never", readonlyCopy: false, altHint: "real" },
  });
  assert.strictEqual(detailOff.title("src/a.ts"), `src/a.ts\n${zh.openRealFileHint("Alt")}`);
  assert.strictEqual(detailOn.title("src/a.ts"), "src/a.ts");

  // 改动入口不跟随单击配置：悬停固定给只读与 Alt 提示，附加说明位于路径之后。
  const changes = changesFileOpenPort({ texts: zh, alt: "Alt", modifier: "Ctrl" });
  assert.strictEqual(
    changes.title("src/a.ts", ["文件描述"]),
    `src/a.ts\n文件描述\n${zh.readonlyCopyHint("Ctrl")}\n${zh.openChangesHint("Alt")}`,
  );

  // 绝对路径归一（盘符保留、分隔符统一）；没有 cwd 不猜绝对位置。
  assert.strictEqual(
    bodyOffZh.title("D:/dev/app", "D:\\dev\\demo\\report.pdf"),
    `D:/dev/demo/report.pdf\n${zh.openWithChoiceHint}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openWithAltRealHint("Alt")}`,
  );
  assert.strictEqual(
    bodyOffZh.title(undefined, "out/index.html"),
    `out/index.html\n${zh.openWithChoiceHint}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openWithAltRealHint("Alt")}`,
  );
  assert.strictEqual(externalLinkHoverTitle("https://example.com/a"), "https://example.com/a");
}
console.log("linkHovers: 各入口端口的悬停标题与单击策略同步 ✓");

// ---------- 3b. 作者 title 与完整目标合成到同一个 title 属性 ----------
{
  assert.strictEqual(mergeHoverTitle(null, "D:/a/b.ts"), "D:/a/b.ts");
  assert.strictEqual(mergeHoverTitle(undefined, "D:/a/b.ts"), "D:/a/b.ts");
  assert.strictEqual(mergeHoverTitle("作者写的说明", "D:/a/b.ts"), "作者写的说明\nD:/a/b.ts");
  assert.strictEqual(mergeHoverTitle("D:/a/b.ts", "D:/a/b.ts"), "D:/a/b.ts", "重复的同一条不必叠两遍");
  assert.strictEqual(mergeHoverTitle("只有作者说明", undefined), "只有作者说明");
  assert.strictEqual(mergeHoverTitle(null, undefined), undefined);
  assert.strictEqual(mergeHoverTitle("", "hint"), "hint");
}
console.log("linkHovers: 作者 title 与完整目标合成、空值不编标题 ✓");

// ---------- 4. 文案：新宿主标记双语可解析，旧浏览器提示已移除 ----------
{
  for (const locale of ["zh", "en"] as const) {
    const value = resolveText("@externalFileUnavailable", dictionaryFor(locale));
    assert.notStrictEqual(value, "@externalFileUnavailable", `${locale} 缺 externalFileUnavailable 文案`);
    assert.ok(value.length > 0 && !value.includes("undefined"), `${locale} 文案必须完整`);
  }
  assert.notStrictEqual(
    resolveText("@externalFileUnavailable", zh),
    resolveText("@externalFileUnavailable", en),
    "宿主标记必须有中英两份文案",
  );
  assert.ok(!("webFileBrowserHint" in zh), "HTML 浏览器提示已移除");
  assert.notStrictEqual(zh.openWithChoiceHint, en.openWithChoiceHint);
  assert.notStrictEqual(zh.openWithAltRealHint("Alt"), en.openWithAltRealHint("Alt"));
  assert.notStrictEqual(zh.openWithSettingRealHint, en.openWithSettingRealHint);
  assert.notStrictEqual(zh.openWithDefaultHint("Ctrl"), en.openWithDefaultHint("Ctrl"));
}
console.log("linkHovers: 新宿主标记双语登记、旧浏览器提示键已删除 ✓");

console.log("\nlinkHovers: all assertions passed");
