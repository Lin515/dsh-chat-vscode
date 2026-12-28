/**
 * 文件打开入口的共用清单、点击意图 / 发帧与悬停标题。
 *
 * 覆盖 shared/fileOpen.ts 的清单与字面扩展名判据、fileOpenPort.ts 各入口端口的
 * 点击动作与悬停标题矩阵（普通单击偏好关闭 / 打开、清单内 / 外、Ctrl/Cmd/Alt/Shift
 * 组合）、fileOpenFrame 的帧形状、平台修饰键标签，以及宿主标记
 * `@externalFileUnavailable` 在两种语言下都能解析。
 *
 * 所有真正打开文件的入口（正文 / 辅助 Markdown、直接按钮、改动入口的修饰键档、
 * 补丁目标与行头修饰键提示）都用同一份文件链接分派。
 *
 * 只测纯函数与真实文案词典；不启动 DSH、不调用系统程序。DOM 点击矩阵见
 * scripts/fileOpenClick.test.ts。
 */
import assert from "node:assert";
import {
  BINARY_FILE_OPEN_EXTENSIONS, DEFAULT_FILE_OPEN_PREFERENCE, FILE_OPEN_CHOICES,
  FILE_OPEN_EXTENSIONS, NO_FILE_EXTENSION, offersOpenChoice,
} from "../src/shared/fileOpen";
import { isFileLinkInfo, type FileLinkInfo } from "../src/shared/fileLinkInfo";
import {
  fileOpenFrame,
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
const off = DEFAULT_FILE_OPEN_PREFERENCE;
const on = { ...off, openRealFileOnClick: true };
const zhOff = fileOpenPorts({ policy: off, texts: zh, ...ctrlLabels });
const zhOn = fileOpenPorts({ policy: on, texts: zh, ...ctrlLabels });
const enMac = fileOpenPorts({ policy: off, texts: en, ...cmdLabels });
const folderHint = zh.folderSystemHint("Ctrl", "Alt");
const folderHintCmd = zh.folderSystemHint("Cmd", "Option");
const folderHintEn = en.folderSystemHint("Cmd", "Option");

// ---------- 1. 共用清单：原有文档类型、常见二进制与无后缀 ----------
{
  const expected = [
    ".doc", ".docx", ".docm", ".xls", ".xlsx", ".xlsm", ".ppt", ".pptx", ".pptm",
    ".odt", ".ods", ".odp", ".rtf", ".wps", ".et", ".dps",
    ".html", ".htm", ".xhtml", ".shtml", ".pdf", ".epub",
  ];
  assert.deepStrictEqual(FILE_OPEN_EXTENSIONS, [NO_FILE_EXTENSION, ...expected, ...BINARY_FILE_OPEN_EXTENSIONS]);
  assert.strictEqual(new Set(FILE_OPEN_EXTENSIONS).size, FILE_OPEN_EXTENSIONS.length);
  assert.ok(FILE_OPEN_EXTENSIONS.slice(1).every((ext) => ext.startsWith(".") && ext === ext.toLowerCase()));
  for (const ext of [".exe", ".dll", ".so", ".app", ".dmg", ".apk"]) {
    assert.ok(BINARY_FILE_OPEN_EXTENSIONS.includes(ext), `常见二进制应纳入清单：${ext}`);
  }
  for (const ext of [...expected, ...BINARY_FILE_OPEN_EXTENSIONS]) {
    for (const path of [
      `report${ext}`,
      `D:\\dev\\demo\\report${ext.toUpperCase()}`,
      `../out/weekly.report${ext}`,
      `\\\\server\\share\\report${ext}`,
    ]) {
      assert.strictEqual(offersOpenChoice(path), true, `清单内应命中：${path}`);
    }
  }
  for (const path of ["report", "../out/tool", ".pdf", "..pdf", "dir/.docx", "report.pdf.exe", "libdemo.so.1.2"]) {
    assert.strictEqual(offersOpenChoice(path), true, `无后缀或二进制应进入选择器：${path}`);
  }
  for (const path of [
    "",
    "out/",
    "report.pdf?download=1",
    "report.pdf#page=2",
    "report.pdf ",
    "report.pdf.",
    "report.pdf\t",
    "report.pdf:stream",
    "report.pdf::$DATA",
    "C:report.pdf",
    "report.htmlx",
    "report.mhtml",
    "report.svg",
    "out/index.html/a.ts",
    "folder.html/a.ts",
  ]) {
    assert.strictEqual(offersOpenChoice(path), false, `不应进入选择器：${JSON.stringify(path)}`);
  }
}
console.log("linkHovers: 默认包含文档、二进制与无后缀，按字面文件名不区分大小写，拒绝伪扩展名 / ADS / 尾部空白 ✓");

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

  assert.strictEqual(off.openRealFileOnClick, false, "缺省按配置关闭");
  const bodyOff = zhOff.body;
  const bodyOn = zhOn.body;

  // 清单内：普通 / Shift 固定只发 choose（不带 real，不跟随普通单击偏好）；Alt 只发
  // real（不带 openWith）；Ctrl/Cmd（含与 Alt 组合）优先只发 default。
  for (const path of list) {
    for (const body of [bodyOff, bodyOn]) {
      for (const key of [plain, shift, undefined]) {
        assert.deepStrictEqual(body.action(key, path), { openWith: "choose" });
      }
      for (const key of [ctrl, meta, ctrlShift, metaShift, ctrlAlt, metaAlt]) {
        assert.deepStrictEqual(body.action(key, path), { openWith: "default", openDirectoryInOS: true });
      }
      for (const key of [alt, altShift]) {
        assert.deepStrictEqual(body.action(key, path), { real: true, openDirectoryInOS: true });
        assert.ok(!("openWith" in body.action(key, path)), "Alt 直接走本机原件，不再带 openWith");
      }
    }
  }

  // 清单外、偏好关闭：普通 / Shift 发 choose（Host 按最终 stat 裁决）；Ctrl/Cmd 只读；
  // Alt 只发 real（不带 openWith）；Ctrl/Cmd+Alt 同样只请求本机原件。
  for (const path of other) {
    for (const key of [plain, shift, undefined]) {
      assert.deepStrictEqual(bodyOff.action(key, path), { openWith: "choose" });
    }
    for (const key of [ctrl, meta, ctrlShift, metaShift]) {
      assert.deepStrictEqual(bodyOff.action(key, path), { openDirectoryInOS: true });
    }
    for (const key of [alt, altShift]) {
      assert.deepStrictEqual(bodyOff.action(key, path), { real: true, openDirectoryInOS: true });
    }
    for (const key of [ctrlAlt, metaAlt]) {
      assert.deepStrictEqual(bodyOff.action(key, path), { real: true, openDirectoryInOS: true });
    }
  }

  // 清单外、偏好打开：普通 / Shift 请求本机原件并保留 choose（清单外仍交宿主裁决）；
  // Ctrl/Cmd 只读；Alt 只发 real（不再带 openWith）；Ctrl/Cmd+Alt 同样只请求本机原件。
  for (const path of other) {
    for (const key of [plain, shift, undefined]) {
      assert.deepStrictEqual(bodyOn.action(key, path), { openWith: "choose", real: true });
    }
    for (const key of [ctrl, meta, ctrlShift, metaShift]) {
      assert.deepStrictEqual(bodyOn.action(key, path), { openDirectoryInOS: true });
    }
    for (const key of [alt, altShift]) {
      assert.deepStrictEqual(bodyOn.action(key, path), { real: true, openDirectoryInOS: true });
    }
    for (const key of [ctrlAlt, metaAlt]) {
      assert.deepStrictEqual(bodyOn.action(key, path), { real: true, openDirectoryInOS: true });
    }
  }

  // 改动入口：普通单击看改动；所有修饰键档按同一份文件链接分派打开文件。
  for (const ports of [zhOff, zhOn]) {
    for (const path of [...list, ...other]) {
      assert.deepStrictEqual(ports.changes.action(plain, path), { diff: true });
      assert.deepStrictEqual(ports.changes.action(undefined, path), { diff: true });
      for (const key of [shift, ctrl, meta, ctrlShift, metaShift, alt, altShift, ctrlAlt, metaAlt]) {
        assert.deepStrictEqual(
          ports.changes.action(key, path),
          { diff: false, intent: ports.body.action(key, path) },
          `改动入口修饰键档与文件链接一致：${path}`,
        );
      }
    }
  }

  // 多文件补丁目标：有对应 diff 时普通单击只跳转，其余组合按文件链接分派打开；
  // 没有对应 diff（新增文件等）时所有单击都按文件链接分派打开。
  for (const { body, patchTarget } of [zhOff, zhOn]) {
    for (const path of [...list, ...other]) {
      assert.deepStrictEqual(patchTarget.action(plain, true, path), { kind: "jump" });
      assert.deepStrictEqual(patchTarget.action(undefined, true, path), { kind: "jump" });
      for (const key of [shift, ctrl, meta, ctrlShift, metaShift, alt, altShift, ctrlAlt, metaAlt]) {
        assert.deepStrictEqual(
          patchTarget.action(key, true, path),
          { kind: "open", diff: false, intent: body.action(key, path) },
        );
        assert.deepStrictEqual(
          patchTarget.action(key, false, path),
          { kind: "open", diff: false, intent: body.action(key, path) },
        );
      }
      assert.deepStrictEqual(
        patchTarget.action(plain, false, path),
        { kind: "open", diff: false, intent: body.action(plain, path) },
      );
    }
  }

  // 发帧：两轴原样带上，直接入口附带 diff:false，改动入口附带 diff 与坐标；旧的
  // plainClick / openFileInBrowser 不再存在。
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
  assert.deepStrictEqual(fileOpenFrame("src", undefined, { openDirectoryInOS: true }), {
    type: "openFile",
    path: "src",
    line: undefined,
    link: true,
    openDirectoryInOS: true,
  });
  assert.deepStrictEqual(fileOpenFrame("src/a.ts", undefined, bodyOn.action(plain, "src/a.ts"), { diff: false }), {
    type: "openFile",
    path: "src/a.ts",
    line: undefined,
    link: true,
    diff: false,
    real: true,
    openWith: "choose",
  });
  assert.deepStrictEqual(
    fileOpenFrame("docs/manual.pdf", undefined, bodyOff.action(plain, "docs/manual.pdf"), {
      diff: false,
      changes: { seq: 5, turn: 2, index: 0 },
    }),
    {
      type: "openFile",
      path: "docs/manual.pdf",
      line: undefined,
      link: true,
      diff: false,
      changes: { seq: 5, turn: 2, index: 0 },
      openWith: "choose",
    },
  );
  console.log("linkHovers: 清单内普通 choose / Alt 本机原件 / Ctrl 默认程序、清单外原行为、发帧字段 ✓");

  // 行头等只挂修饰键动作的入口：普通单击不开文件；Ctrl/Cmd 与 Alt 按文件链接分派。
  for (const ports of [zhOff, zhOn]) {
    for (const path of [...list, ...other]) {
      assert.strictEqual(
        ports.body.modifierHints(path, "Alt 技能"),
        `${offersOpenChoice(path, ports === zhOff ? off.extensions : on.extensions) ? zh.openWithDefaultHint("Ctrl") : zh.readonlyCopyHint("Ctrl")}\nAlt 技能`,
      );
    }
    assert.strictEqual(
      ports.body.modifierHints("src/a.ts"),
      `${zh.readonlyCopyHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
    );
    assert.strictEqual(
      ports.body.modifierHints("docs/report.pptx"),
      `${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
    );
  }
}
console.log("linkHovers: 正文 / 改动 / 补丁目标与行头共用同一份文件链接分派和提示 ✓");

// ---------- 2b. 草稿引用的完整标题：完整路径 + 两档修饰键提示，不受单击开关影响 ----------
{
  const special = "docs/report.pptx";
  const normal = "src/a.ts";
  for (const ports of [zhOff, zhOn]) {
    assert.strictEqual(
      ports.body.modifierTitle("D:/dev/app", special, "file"),
      `D:/dev/app/${special}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
      "特殊类型草稿引用：完整路径、Ctrl/Cmd 默认程序与 Alt 本机原件两行都保留",
    );
    assert.strictEqual(
      ports.body.modifierTitle("D:/dev/app", normal, "file"),
      `D:/dev/app/${normal}\n${zh.readonlyCopyHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
      "普通文件草稿引用：完整路径、Ctrl/Cmd 只读与 Alt 本机原件两行都保留",
    );
    assert.strictEqual(
      ports.body.modifierTitle("D:/dev/app", "docs/", "directory"),
      `D:/dev/app/docs\n${zh.folderSystemHint("Ctrl", "Alt")}`,
      "目录草稿引用：完整路径后给修饰键直接打开系统资源管理器的提示",
    );
  }
  const macDraft = fileOpenPorts({ policy: on, texts: zh, ...cmdLabels }).body;
  assert.strictEqual(
    macDraft.modifierTitle("D:/dev/app", special, "file"),
    `D:/dev/app/${special}\n${zh.openWithDefaultHint("Cmd")}\n${zh.openRealFileHint("Option")}`,
  );
  assert.strictEqual(
    macDraft.modifierTitle("D:/dev/app", normal, "file"),
    `D:/dev/app/${normal}\n${zh.readonlyCopyHint("Cmd")}\n${zh.openRealFileHint("Option")}`,
  );
  assert.strictEqual(
    macDraft.modifierTitle("D:/dev/app", "docs/", "directory"),
    `D:/dev/app/docs\n${zh.folderSystemHint("Cmd", "Option")}`,
  );
  const enDraft = fileOpenPorts({ policy: on, texts: en, ...cmdLabels }).body;
  assert.strictEqual(
    enDraft.modifierTitle("D:/dev/app", special, "file"),
    `D:/dev/app/${special}\n${en.openWithDefaultHint("Cmd")}\n${en.openRealFileHint("Option")}`,
  );
  assert.strictEqual(
    enDraft.modifierTitle("D:/dev/app", normal, "file"),
    `D:/dev/app/${normal}\n${en.readonlyCopyHint("Cmd")}\n${en.openRealFileHint("Option")}`,
  );
  // 草稿标题不得向宿主询问目标类型：未发出的草稿不能每次按键 / 悬停都触发 stat。
  let statLookups = 0;
  const noStat = fileOpenPorts({
    policy: off,
    texts: zh,
    ...ctrlLabels,
    linkInfo: () => {
      statLookups += 1;
      return { kind: "file" };
    },
  }).body;
  assert.strictEqual(
    noStat.modifierTitle("D:/dev/app", special, "file"),
    `D:/dev/app/${special}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    noStat.modifierTitle("D:/dev/app", "docs/", "directory"),
    `D:/dev/app/docs\n${zh.folderSystemHint("Ctrl", "Alt")}`,
  );
  assert.strictEqual(statLookups, 0, "草稿悬停标题只看路径与策略，不触发链接目标探测");
}
console.log("linkHovers: 草稿引用完整路径与两档修饰键提示、不随开关变化且不触发 stat ✓");

// ---------- 2c. 一棵树共享的三个端口：同一份策略 / 词典 / 平台标签 ----------
{
  const ports = fileOpenPorts({
    policy: off,
    texts: zh,
    alt: "Option",
    modifier: "Cmd",
  });
  assert.strictEqual(new Set([ports.body, ports.changes, ports.patchTarget]).size, 3);
  const plain = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
  assert.deepStrictEqual(ports.body.action(plain, "src/a.ts"), { openWith: "choose" });
  assert.deepStrictEqual(ports.changes.action(plain, "src/a.ts"), { diff: true });
  assert.strictEqual(
    ports.body.title("D:/dev/app", "src/a.ts"),
    `D:/dev/app/src/a.ts\n${zh.openRealFileHint("Option")}`,
  );
  assert.strictEqual(
    ports.body.title("D:/dev/app", "src/a.ts", ["文件描述"]),
    `D:/dev/app/src/a.ts\n文件描述\n${zh.openRealFileHint("Option")}`,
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
    ports.body.title("D:/dev/app", "out/index.html"),
    `D:/dev/app/out/index.html\n${zh.openWithDefaultHint("Cmd")}\n${zh.openRealFileHint("Option")}`,
  );
  assert.strictEqual(
    ports.changes.title("docs/manual.pdf"),
    `docs/manual.pdf\n${zh.openWithDefaultHint("Cmd")}\n${zh.openChangesHint("Option")}`,
  );
  assert.strictEqual(
    ports.patchTarget.title("docs/manual.pdf", true),
    `docs/manual.pdf\n${zh.patchTargetJumpHint}\n${zh.openWithDefaultHint("Cmd")}\n${zh.openChangesHint("Option")}`,
  );
}
console.log("linkHovers: 三个端口由同一份策略 / 词典 / 平台标签构造，直接入口与正文标题组成一致 ✓");

// ---------- 3. 悬停标题：完整路径 + 按目标类型与设置同步的提示 ----------
{
  const path = "out/index.html";
  const resolved = "D:/dev/app/out/index.html";
  const { body: bodyOffZh, changes } = zhOff;
  const { body: bodyOnZh } = zhOn;
  // 清单内可交给系统程序的类型：无论普通单击偏好开关，悬停都给 Ctrl/Cmd 默认程序与 Alt 本机原件两行
  // 提示（完整路径在最前）。
  assert.strictEqual(
    bodyOffZh.title("D:/dev/app", path),
    `${resolved}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    bodyOnZh.title("D:/dev/app", path),
    `${resolved}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
    "偏好打开后清单内悬停仍保留两行提示",
  );
  const bodyOnCmd = fileOpenPorts({ policy: on, texts: zh, ...cmdLabels }).body;
  assert.strictEqual(
    bodyOnCmd.title("D:/dev/app", path),
    `${resolved}\n${zh.openWithDefaultHint("Cmd")}\n${zh.openRealFileHint("Option")}`,
  );
  // 英文词典同构，使用平台标签。
  const { body: bodyOffEn } = enMac;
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

  // 直接按钮使用同一份标题：特殊类型给默认程序与 Alt；普通文件只跟随配置留一档。
  for (const target of [path, "src/a.ts", "docs/weekly-report.pdf"]) {
    const resolvedTarget = resolvedFilePath("D:/dev/app", target);
    assert.strictEqual(
      bodyOffZh.title("D:/dev/app", target),
      offersOpenChoice(target)
        ? `${resolvedTarget}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`
        : `${resolvedTarget}\n${zh.openRealFileHint("Alt")}`,
    );
    const onTitle = zhOn.body.title("D:/dev/app", target);
    assert.strictEqual(
      onTitle,
      offersOpenChoice(target)
        ? `${resolvedTarget}\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`
        : `${resolvedTarget}\n${zh.readonlyCopyHint("Ctrl")}`,
      "直接按钮与正文的文件链接悬停完全一致",
    );
  }
  assert.strictEqual(
    bodyOffEn.title("D:/dev/app", path),
    `${resolved}\n${en.openWithDefaultHint("Cmd")}\n${en.openRealFileHint("Option")}`,
    "直接入口使用注入的平台标签",
  );
  assert.strictEqual(
    bodyOffZh.title("D:/dev/app", "src/a.ts", ["文件描述"]),
    `${source}\n文件描述\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    bodyOnZh.title("D:/dev/app", "src/a.ts", ["文件描述"]),
    `${source}\n文件描述\n${zh.readonlyCopyHint("Ctrl")}`,
  );

  // 改动入口不跟随普通单击偏好：看改动的普通单击不变；修饰键档按目标类型提示。
  assert.strictEqual(
    changes.title("src/a.ts", ["文件描述"]),
    `src/a.ts\n文件描述\n${zh.readonlyCopyHint("Ctrl")}\n${zh.openChangesHint("Alt")}`,
  );
  assert.strictEqual(
    changes.title("docs/manual.pdf", ["文件描述"]),
    `docs/manual.pdf\n文件描述\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openChangesHint("Alt")}`,
  );
  assert.strictEqual(
    zhOff.patchTarget.title("docs/manual.pdf", false),
    `docs/manual.pdf\n${zh.openWithDefaultHint("Ctrl")}\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    zhOn.patchTarget.title("src/a.ts", false),
    `src/a.ts\n${zh.readonlyCopyHint("Ctrl")}`,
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
  assert.strictEqual(
    bodyOffZh.title("D:/dev/app", "docs/"),
    "D:/dev/app/docs",
    "目录形态在探测回来前只显示路径，不先亮出普通文件提示",
  );
  assert.strictEqual(
    bodyOffZh.directoryTitle("D:/dev/app", "docs"),
    "D:/dev/app/docs",
  );
  assert.strictEqual(externalLinkHoverTitle("https://example.com/a"), "https://example.com/a");
}
console.log("linkHovers: 各入口端口的悬停标题与单击策略同步 ✓");

// 受保护的清单内文件直接打开时只提示不同的 Alt 动作；普通单击不打开文件的入口仍提示 Ctrl/Cmd。
{
  for (const [ports, texts, modifier, alt] of [
    [zhOff, zh, "Ctrl", "Alt"], [zhOn, zh, "Ctrl", "Alt"], [enMac, en, "Cmd", "Option"],
  ] as const) {
    for (const path of ["out/app.EXE", "out/tool", "out/libdemo.so.1"]) {
      const openHint = texts.openRealFileHint(alt);
      const configuredHint = texts.openWithConfiguredHint(modifier);
      const openChangesHint = texts.openChangesHint(alt);
      assert.strictEqual(ports.body.title(undefined, path), `${path}\n${openHint}`);
      assert.strictEqual(ports.patchTarget.title(path, false), `${path}\n${openHint}`);
      assert.strictEqual(ports.changes.title(path), `${path}\n${configuredHint}\n${openChangesHint}`);
      assert.strictEqual(ports.patchTarget.title(path, true), `${path}\n${texts.patchTargetJumpHint}\n${configuredHint}\n${openChangesHint}`);
      assert.strictEqual(ports.body.modifierHints(path), `${configuredHint}\n${openHint}`);
      assert.strictEqual(ports.body.modifierTitle(undefined, path), `${path}\n${configuredHint}\n${openHint}`);
    }
  }
  const removed = fileOpenPorts({ policy: { ...on, extensions: [] }, texts: zh, ...ctrlLabels });
  assert.strictEqual(removed.body.title(undefined, "out/app.exe"), `out/app.exe\n${zh.readonlyCopyHint("Ctrl")}`,
    "移出清单后，单击可打开原件而 Ctrl 走只读，仍保留有区别的提示");
}

// 只有直接打开入口比较普通单击的有效方式；非直接入口的动作不能因记忆丢失提示。
for (const [texts, labels] of [[zh, ctrlLabels], [en, cmdLabels]] as const) {
  const alt = texts.openRealFileHint(labels.alt);
  const ctrl = texts.openWithDefaultHint(labels.modifier);
  for (const [path, extension, choice, hints] of [
    ["notes.PDF", ".pdf", "externalDefault", [alt]],
    ["notes.pdf", ".pdf", "vscodeReal", [ctrl]],
    ["notes.pdf", ".pdf", "vscode", [ctrl, alt]],
    ["notes.pdf", ".pdf", "revealFolder", [ctrl, alt]],
    ["notes.csv", ".csv", "externalDefault", [alt]],
    ["out/app.exe", ".exe", "vscodeReal", []],
    ["out/tool", NO_FILE_EXTENSION, "vscodeReal", []],
  ] as const) {
    const policy = { ...on, extensions: [extension], choices: { [extension]: choice }, available: FILE_OPEN_CHOICES };
    const ports = fileOpenPorts({ policy, texts, ...labels });
    assert.strictEqual(ports.body.title(undefined, path, ["info"]), [path, "info", ...hints].join("\n"));
    assert.strictEqual(ports.patchTarget.title(path, false), [path, ...hints].join("\n"));
    assert.deepStrictEqual(ports.body.action(undefined, path), { openWith: "choose" });
    const ask = fileOpenPorts({ policy: { ...policy, choices: {} }, texts, ...labels });
    assert.strictEqual(ports.changes.title(path), ask.changes.title(path));
    assert.strictEqual(ports.patchTarget.title(path, true), ask.patchTarget.title(path, true));
    assert.strictEqual(ports.body.modifierTitle(undefined, path), ask.body.modifierTitle(undefined, path));
  }
  const unavailable = fileOpenPorts({ policy: { ...off, choices: { ".pdf": "externalDefault" } }, texts, ...labels });
  assert.strictEqual(unavailable.body.title(undefined, "file.pdf"), ["file.pdf", ctrl, alt].join("\n"),
    "不可用的旧记忆按询问处理，不能当作普通单击的动作");
}

// ---------- 3a. 动态目标信息：文件、工作区内目录、工作区外目录与缺失路径区分提示 ----------
{
  const infoPorts = (
    info: FileLinkInfo,
  ) => fileOpenPorts({
    policy: off,
    texts: zh,
    ...ctrlLabels,
    linkInfo: () => info,
  });
  const inside = infoPorts({ kind: "directory", inWorkspace: true });
  assert.strictEqual(
    inside.body.title("D:/dev/app", "docs"),
    `D:/dev/app/docs\n${folderHint}`,
    "工作区内目录只提示普通单击做不到的修饰键动作",
  );
  assert.strictEqual(
    inside.body.title("D:/dev/app", "docs/", ["说明"]),
    `D:/dev/app/docs\n说明\n${folderHint}`,
    "目录保留路径与附加说明，不混入普通文件的打开方式提示",
  );
  assert.strictEqual(inside.body.directoryTitle("D:/dev/app", "docs/"), `D:/dev/app/docs\n${folderHint}`);
  const bundle = { kind: "directory", inWorkspace: true, bundle: true } as const;
  assert.ok(isFileLinkInfo(bundle));
  assert.ok(!isFileLinkInfo({ ...bundle, bundle: "true" }));
  assert.ok(!isFileLinkInfo({ ...bundle, kind: "file" }));
  assert.strictEqual(infoPorts(bundle).body.title(undefined, "Sample.app"), "Sample.app");
  assert.strictEqual(infoPorts(bundle).body.directoryTitle(undefined, "Sample.app/"), "Sample.app/");

  const outside = infoPorts({ kind: "directory", inWorkspace: false });
  assert.strictEqual(
    outside.body.title("D:/dev/app", "docs"),
    "D:/dev/app/docs",
    "工作区外目录普通单击已直接打开系统资源管理器，不再提示快捷键",
  );
  assert.strictEqual(outside.body.directoryTitle("D:/dev/app", "docs"), "D:/dev/app/docs");

  const file = infoPorts({ kind: "file" });
  assert.strictEqual(
    file.body.title("D:/dev/app", "src/a.ts"),
    `D:/dev/app/src/a.ts\n${zh.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    file.body.title("D:/dev/app", "src/a.ts", ["说明"]),
    `D:/dev/app/src/a.ts\n说明\n${zh.openRealFileHint("Alt")}`,
  );

  for (const kind of ["missing", "unavailable"] as const) {
    assert.strictEqual(
      infoPorts({ kind }).body.title("D:/dev/app", "gone.ts"),
      "D:/dev/app/gone.ts",
      `${kind} 目标只给路径，不提示无效的打开动作`,
    );
  }

  const macPorts = fileOpenPorts({
    policy: off,
    texts: zh,
    ...cmdLabels,
    linkInfo: () => ({ kind: "directory", inWorkspace: true }),
  });
  assert.strictEqual(macPorts.body.title("D:/dev/app", "docs"), `D:/dev/app/docs\n${folderHintCmd}`);
  const enPorts = fileOpenPorts({
    policy: off,
    texts: en,
    ...cmdLabels,
    linkInfo: () => ({ kind: "directory", inWorkspace: true }),
  });
  assert.strictEqual(enPorts.body.title("D:/dev/app", "docs"), `D:/dev/app/docs\n${folderHintEn}`);

  // 已发出的 `@目录` 不会打开文件：探测结果即使是文件（错误类型 / 同名文件），
  // 目录标题也只显示路径，不挂文件的两档快捷键提示。
  assert.strictEqual(file.body.directoryTitle("D:/dev/app", "docs"), "D:/dev/app/docs");
  assert.strictEqual(file.body.title("D:/dev/app", "docs/"), "D:/dev/app/docs");
}
console.log("linkHovers: 文件 / 工作区内目录 / 工作区外目录 / 缺失目标的悬停动态区分 ✓");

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
  assert.ok(
    !("mentionClickHint" in zh) && !("mentionClickHint" in en),
    "草稿静态提示已移除：悬停标题改由命中目标与文件打开端口产出",
  );
  assert.notStrictEqual(zh.openWithDefaultHint("Ctrl"), en.openWithDefaultHint("Ctrl"));
}
console.log("linkHovers: 新宿主标记双语登记、旧浏览器提示键已删除 ✓");

console.log("\nlinkHovers: all assertions passed");
