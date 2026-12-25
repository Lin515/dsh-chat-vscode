/**
 * 正文文件链接的共用清单、点击意图 / 发帧与悬停标题。
 *
 * 覆盖 shared/fileOpen.ts 的清单与字面扩展名判据、fileOpenPort.ts 各入口端口的
 * 点击动作与悬停标题矩阵（普通单击偏好关闭 / 打开、清单内 / 外、Ctrl/Cmd/Alt/Shift
 * 组合）、fileOpenFrame 的帧形状、平台修饰键标签，以及宿主标记
 * `@externalFileUnavailable` 在两种语言下都能解析。
 *
 * 只测纯函数与真实文案词典；不启动 DSH、不调用系统程序。DOM 点击矩阵见
 * scripts/fileOpenClick.test.ts。
 */
import assert from "node:assert";
import { FILE_OPEN_EXTENSIONS, offersOpenChoice } from "../src/shared/fileOpen";
import {
  fileOpenFrame,
  fileOpenPolicy,
  fileOpenPorts,
  READ_FILE_INTENT,
  REAL_FILE_INTENT,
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
const ctrlLabels = { alt: "Alt", modifier: "Ctrl" };
const cmdLabels = { alt: "Option", modifier: "Cmd" };
const off = fileOpenPolicy(false);
const on = fileOpenPolicy(true);
const zhOff = fileOpenPorts({ policy: off, texts: zh, ...ctrlLabels });
const zhOn = fileOpenPorts({ policy: on, texts: zh, ...ctrlLabels });
const enMac = fileOpenPorts({ policy: off, texts: en, ...cmdLabels });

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
  const list = ["docs/report.pptx", "out/index.html", "docs/manual.pdf", "books/guide.epub", "site/page.XHTML"];
  const other = ["src/a.ts", "notes.md", "archive.htmlx", "report.pdf "];

  assert.deepStrictEqual(fileOpenPolicy(undefined), off, "缺省 / 坏值一律当配置关闭");
  const bodyOff = zhOff.body;
  const bodyOn = zhOn.body;

  // 清单内：普通 / Shift 固定只发 choose（不带 real，不跟随普通单击偏好）；Alt 只发
  // real（不带 openWith）；Ctrl/Cmd（含与 Alt 组合）优先只发 default。
  for (const path of list) {
    for (const body of [bodyOff, bodyOn]) {
      for (const key of [plain, shift]) {
        assert.deepStrictEqual(body.action(key, path), { openWith: "choose" });
      }
      for (const key of [ctrl, meta, ctrlShift, metaShift, ctrlAlt, metaAlt]) {
        assert.deepStrictEqual(body.action(key, path), { openWith: "default" });
      }
      for (const key of [alt, altShift]) {
        assert.deepStrictEqual(body.action(key, path), REAL_FILE_INTENT);
        assert.ok(!("openWith" in body.action(key, path)), "Alt 直接走本机原件，不再带 openWith");
      }
    }
  }

  // 清单外、偏好关闭：普通 / Shift 发 choose（Host 按最终 stat 裁决）；Ctrl/Cmd 只读；
  // Alt 只发 real（不带 openWith）；Ctrl/Cmd+Alt 同样只请求本机原件。
  for (const path of other) {
    for (const key of [plain, shift]) {
      assert.deepStrictEqual(bodyOff.action(key, path), { openWith: "choose" });
    }
    for (const key of [ctrl, meta, ctrlShift, metaShift]) {
      assert.deepStrictEqual(bodyOff.action(key, path), READ_FILE_INTENT);
    }
    for (const key of [alt, altShift]) {
      assert.deepStrictEqual(bodyOff.action(key, path), REAL_FILE_INTENT);
    }
    for (const key of [ctrlAlt, metaAlt]) {
      assert.deepStrictEqual(bodyOff.action(key, path), REAL_FILE_INTENT);
    }
  }

  // 清单外、偏好打开：普通 / Shift 请求本机原件并保留 choose（清单外仍交宿主裁决）；
  // Ctrl/Cmd 只读；Alt 只发 real（不再带 openWith）；Ctrl/Cmd+Alt 同样只请求本机原件。
  for (const path of other) {
    for (const key of [plain, shift]) {
      assert.deepStrictEqual(bodyOn.action(key, path), { openWith: "choose", real: true });
    }
    for (const key of [ctrl, meta, ctrlShift, metaShift]) {
      assert.deepStrictEqual(bodyOn.action(key, path), READ_FILE_INTENT);
    }
    for (const key of [alt, altShift]) {
      assert.deepStrictEqual(bodyOn.action(key, path), REAL_FILE_INTENT);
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
  console.log("linkHovers: 清单内普通 choose / Alt 本机原件 / Ctrl 默认程序、清单外原行为、发帧字段 ✓");

  // 辅助 Markdown：配置关闭时普通 / Ctrl/Cmd/Shift 只读，Alt 本机原件；配置打开后普通
  // 与 Shift 本机原件，Ctrl/Cmd 仍只读，Alt 仍为本机原件。键盘激活按普通单击处理。路径参数
  // 与正文同形但被忽略，绝不因目标是清单内文件而发送 openWith。
  const auxiliaryOff = zhOff.auxiliary;
  const auxiliaryOn = zhOn.auxiliary;
  for (const key of [plain, shift, ctrl, meta, ctrlShift, metaShift]) {
    assert.deepStrictEqual(auxiliaryOff.action(key, "docs/report.pptx"), READ_FILE_INTENT);
  }
  for (const key of [alt, altShift, ctrlAlt, metaAlt]) {
    assert.deepStrictEqual(auxiliaryOff.action(key, "docs/report.pptx"), REAL_FILE_INTENT);
  }
  for (const key of [plain, shift, alt, altShift, ctrlAlt, metaAlt]) {
    assert.deepStrictEqual(auxiliaryOn.action(key, "docs/report.pptx"), REAL_FILE_INTENT);
  }
  for (const key of [ctrl, meta, ctrlShift, metaShift]) {
    assert.deepStrictEqual(auxiliaryOn.action(key, "docs/report.pptx"), READ_FILE_INTENT);
  }
  assert.deepStrictEqual(auxiliaryOff.action(), READ_FILE_INTENT);
  assert.deepStrictEqual(auxiliaryOn.action(), REAL_FILE_INTENT);
  for (const action of [
    auxiliaryOff.action(plain, "docs/report.pptx"),
    auxiliaryOn.action(plain, "docs/report.pptx"),
    auxiliaryOff.action(alt, "docs/report.pptx"),
  ]) {
    assert.ok(!("openWith" in action), "辅助 Markdown 绝不发送 openWith");
  }

  // 直接打开按钮：Alt 恒为本机原件，Ctrl/Cmd/Shift 恒只读；配置打开后无修饰键的普通单击
  // 才请求本机原件。所有组合一律 diff: false，且绝不发送 openWith。
  for (const key of [plain, undefined]) {
    assert.deepStrictEqual(zhOff.direct.action(key), { diff: false });
    assert.deepStrictEqual(zhOn.direct.action(key), { diff: false, real: true });
  }
  for (const { direct, changes } of [zhOff, zhOn]) {
    assert.deepStrictEqual(changes.action(plain), { diff: true });
    assert.deepStrictEqual(changes.action(), { diff: true });
    for (const port of [direct, changes]) {
      for (const key of [shift, ctrl, meta, ctrlShift, metaShift]) {
        assert.deepStrictEqual(port.action(key), { diff: false });
      }
      for (const key of [alt, ctrlAlt, metaAlt, altShift]) {
        assert.deepStrictEqual(port.action(key), { diff: false, real: true });
      }
    }
  }

  // 多文件补丁目标：有对应 diff 时普通单击只跳转，不发打开帧；Alt 恒为本机原件，
  // Ctrl/Cmd/Shift 恒只读，配置不改变。没有对应 diff（新增文件等）时回退直接打开，
  // 普通单击才受配置影响。
  for (const { patchTarget } of [zhOff, zhOn]) {
    for (const key of [plain, undefined]) {
      assert.deepStrictEqual(patchTarget.action(key, true), { kind: "jump" });
    }
    for (const key of [shift, ctrl, meta, ctrlShift, metaShift]) {
      assert.deepStrictEqual(patchTarget.action(key, true), { kind: "open", diff: false });
      assert.deepStrictEqual(patchTarget.action(key, false), { kind: "open", diff: false });
    }
    for (const key of [alt, ctrlAlt, metaAlt, altShift]) {
      assert.deepStrictEqual(patchTarget.action(key, true), { kind: "open", diff: false, real: true });
      assert.deepStrictEqual(patchTarget.action(key, false), { kind: "open", diff: false, real: true });
    }
  }
  assert.deepStrictEqual(zhOff.patchTarget.action(plain, false), { kind: "open", diff: false });
  assert.deepStrictEqual(zhOn.patchTarget.action(plain, false), { kind: "open", diff: false, real: true });
}
console.log("linkHovers: 辅助 Markdown、直接按钮、改动入口与补丁目标的动作矩阵 ✓");

// ---------- 2c. 一棵树共享的五个端口：同一份策略 / 词典 / 平台标签 ----------
{
  const ports = fileOpenPorts({
    policy: fileOpenPolicy(false),
    texts: zh,
    alt: "Option",
    modifier: "Cmd",
  });
  assert.strictEqual(new Set([ports.body, ports.auxiliary, ports.direct, ports.changes, ports.patchTarget]).size, 5);
  const plain = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
  assert.deepStrictEqual(ports.direct.action(plain), { diff: false });
  assert.deepStrictEqual(ports.direct.action({ ...plain, altKey: true }), { diff: false, real: true });
  assert.deepStrictEqual(ports.changes.action(plain), { diff: true });
  assert.strictEqual(
    ports.auxiliary.title("D:/dev/app", "src/a.ts"),
    `D:/dev/app/src/a.ts\n${zh.openRealFileHint("Option")}`,
  );
  assert.strictEqual(
    ports.direct.title("src/a.ts", ["文件描述"]),
    `src/a.ts\n文件描述\n${zh.openRealFileHint("Option")}`,
  );
  assert.strictEqual(
    ports.changes.title("src/a.ts"),
    `src/a.ts\n${zh.readonlyCopyHint("Cmd")}\n${zh.openChangesHint("Option")}`,
  );
  assert.strictEqual(
    ports.patchTarget.title("src/a.ts", true),
    `src/a.ts\n${zh.patchTargetJumpHint}\n${zh.readonlyCopyHint("Cmd")}\n${zh.openChangesHint("Option")}`,
  );
  assert.strictEqual(
    ports.patchTarget.title("src/a.ts", false),
    `src/a.ts\n${zh.openRealFileHint("Option")}`,
  );
  assert.strictEqual(
    ports.body.title("D:/dev/app", "src/a.ts"),
    `D:/dev/app/src/a.ts\n${zh.openRealFileHint("Option")}`,
  );
}
console.log("linkHovers: 五个端口由同一份策略 / 词典 / 平台标签构造，辅助与直接入口共用标题组成 ✓");

// ---------- 3. 悬停标题：完整路径 + 按入口与设置同步的提示 ----------
{
  const path = "out/index.html";
  const resolved = "D:/dev/app/out/index.html";
  const { body: bodyOffZh, auxiliary: auxiliaryOff, direct: buttonOff, changes } = zhOff;
  const { body: bodyOnZh, auxiliary: auxiliaryOn, direct: buttonOn } = zhOn;
  // 清单内正文链接：无论普通单击偏好开关，悬停都同时给 Ctrl/Cmd 默认程序与 Alt 本机
  // 原件两行提示（完整路径在最前）。
  assert.strictEqual(
    bodyOffZh.title("D:/dev/app", path),
    `${resolved}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    bodyOnZh.title("D:/dev/app", path),
    `${resolved}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
    "偏好打开后清单内正文悬停仍保留两行提示",
  );
  const bodyOnCmd = fileOpenPorts({ policy: on, texts: zh, ...cmdLabels }).body;
  assert.strictEqual(
    bodyOnCmd.title("D:/dev/app", path),
    `${resolved}\n${zh.openWithDefaultHint("Cmd")}\n${zh.openRealFileHint("Option")}`,
  );
  // 英文词典同构，使用平台标签。
  const { body: bodyOffEn, auxiliary: auxiliaryEn, direct: macDirect } = enMac;
  assert.strictEqual(
    bodyOffEn.title("D:/dev/app", path),
    `${resolved}\n${en.openWithDefaultHint("Cmd")}\n${en.openRealFileHint("Option")}`,
  );
  assert.ok(en.openWithDefaultHint("Cmd").includes("Cmd") && en.openWithDefaultHint("Cmd").includes("local original"));

  // 清单外：偏好关闭普通单击与 Ctrl 同为只读，只给 Alt；偏好打开后普通单击为本机原件，
  // 改留 Ctrl 只读提示并省掉 Alt。
  const source = "D:/dev/app/src/a.ts";
  assert.strictEqual(
    bodyOffZh.title("D:/dev/app", "src/a.ts"),
    `${source}\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    bodyOnZh.title("D:/dev/app", "src/a.ts"),
    `${source}\n${zh.readonlyCopyHint("Ctrl")}`,
  );

  // 辅助 Markdown：清单内文件也不说明选择器或外部程序；偏好关闭时普通单击已是只读，
  // 只留 Alt 提示；偏好打开后普通单击为本机原件，改留 Ctrl/Cmd 只读提示。
  for (const target of [path, "src/a.ts", "docs/weekly-report.pdf"]) {
    const resolved = resolvedFilePath("D:/dev/app", target);
    const expected = `${resolved}\n${zh.openRealFileHint("Alt")}`;
    assert.strictEqual(auxiliaryOff.title("D:/dev/app", target), expected);
    assert.ok(!expected.includes(zh.readonlyCopyHint("Ctrl")), "配置关闭时不重复提示 Ctrl 只读");
    assert.ok(!expected.includes(zh.openWithDefaultHint("Ctrl")), "辅助入口不出现正文默认程序提示");
    const on = auxiliaryOn.title("D:/dev/app", target);
    assert.strictEqual(on, `${resolved}\n${zh.readonlyCopyHint("Ctrl")}`, "配置打开后只保留完整路径与只读提示");
    assert.ok(!on.includes(zh.openRealFileHint("Alt")), "配置打开后省掉 Alt 提示");
    assert.ok(!on.includes(zh.openWithDefaultHint("Ctrl")), "直接入口不出现正文默认程序提示");
  }
  assert.strictEqual(
    auxiliaryEn.title("D:/dev/app", path),
    `${resolved}\n${en.openRealFileHint("Option")}`,
    "辅助入口使用注入的平台标签",
  );

  // 直接打开按钮：所有入口共用同一种悬停组成——偏好关闭时路径 / 详情后只留 Alt；
  // 偏好打开后只留 Ctrl/Cmd 只读提示，不再按入口位置切换文案。
  assert.strictEqual(
    buttonOff.title("src/a.ts"),
    `src/a.ts\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    buttonOn.title("src/a.ts"),
    `src/a.ts\n${zh.readonlyCopyHint("Ctrl")}`,
  );
  assert.strictEqual(
    buttonOff.title("src/a.ts", ["文件描述"]),
    `src/a.ts\n文件描述\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    buttonOn.title("src/a.ts", ["文件描述"]),
    `src/a.ts\n文件描述\n${zh.readonlyCopyHint("Ctrl")}`,
  );
  assert.strictEqual(
    macDirect.title("src/a.ts"),
    `src/a.ts\n${en.openRealFileHint("Option")}`,
    "直接入口使用注入的平台标签",
  );

  // 改动入口不跟随普通单击偏好：悬停固定给只读与 Alt 提示，附加说明位于路径之后。
  assert.strictEqual(
    changes.title("src/a.ts", ["文件描述"]),
    `src/a.ts\n文件描述\n${zh.readonlyCopyHint("Ctrl")}\n${zh.openChangesHint("Alt")}`,
  );

  // 绝对路径归一（盘符保留、分隔符统一）；没有 cwd 不猜绝对位置。
  assert.strictEqual(
    bodyOffZh.title("D:/dev/app", "D:\\dev\\demo\\report.pdf"),
    `D:/dev/demo/report.pdf\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    bodyOffZh.title(undefined, "out/index.html"),
    `out/index.html\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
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
  assert.notStrictEqual(zh.openWithDefaultHint("Ctrl"), en.openWithDefaultHint("Ctrl"));
}
console.log("linkHovers: 新宿主标记双语登记、旧浏览器提示键已删除 ✓");

console.log("\nlinkHovers: all assertions passed");
