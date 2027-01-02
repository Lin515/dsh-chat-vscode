/**
 * 正文文件链接里 Windows 盘符前多出的一个 `/`（`/D:/dev/x`）。
 *
 * 上游偶尔这样写。`/D:/…` 在 POSIX 上是**合法的绝对路径**，所以不能一律删首字符；
 * 扩展宿主平台也不是执行世界，不能按它推断。归一判据只有一条肯定证据：执行目录是
 * Windows 形态（盘符或 `\\server\share`）。
 *
 * 这份断言钉四段：
 * 1. **判据**（`shared/workspacePath` 的 `normalizeLinkTargetPath`）——Windows 执行
 *    目录成对放行，POSIX 与未知执行目录原样，其它路径形态一个字符都不动；
 * 2. **解码与定位**（`parseFileLink`）——百分号编码、`#L12` / `#L12-L40`、`:12` 与
 *    归一判据的先后关系；
 * 3. **悬停**（`linkHovers` 的 `resolvedFilePath`）——展示用户真正会点开的目标；
 * 4. **宿主接线**（结构断言）——打开正文引用与展开目录都在解析前套同一条规则，
 *    且仍走执行世界读取与本机原件校验。宿主那几段跑在真实 VS Code 里，本仓库的
 *    Node 环境没有它，所以与 `fileLinks.test.ts` 同口径，钉「判据还在、没被改道」。
 *
 * 这里刻意不用文件系统夹具：目标拼写属于**执行世界**，本机 `path.isAbsolute` 不代表
 * 它（见 docs/design-paths.md 的「正文引用与历史稳定性」）。纯路径字符串断言可以同时
 * 覆盖 Windows 与 POSIX 两种形态，不受宿主平台影响。
 *
 * 运行：npm test（已登记到 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { normalizeLinkTargetPath } from "../src/shared/workspacePath";
import { Markdown } from "../src/webview/components/Markdown";
import { parseFileLink } from "../src/webview/fileLinks";
import { DEFAULT_FILE_OPEN_PREFERENCE } from "../src/shared/fileOpen";
import { fileOpenPorts } from "../src/webview/fileOpenPort";
import { resolvedFilePath } from "../src/webview/linkHovers";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

const read = (...parts: string[]): string => readFileSync(join(process.cwd(), ...parts), "utf8");
const texts = dictionaryFor("zh");

/** 渲染一份正文（与正文段同一套 Texts 上下文）。 */
const render = (text: string, cwd?: string): string =>
  renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor("zh") },
      createElement(Markdown, { text, cwd }),
    ),
  );

// ---------- 1. Windows 执行目录：盘符前多出的 `/` 与盘符路径是同一个目标 ----------
//
// 成对用例：同一个路径的两种写法必须落到同一个结果。执行目录有三种 Windows
// 拼写（正斜杠盘符 / 反斜杠盘符 / UNC），都有同一条结论。
{
  const windowsCwds = ["D:/dev/proj", "D:\\dev\\proj", "\\\\server\\share\\proj", "D:/"];
  const paired: readonly (readonly [string, string])[] = [
    ["/D:/dev/proj/src/a.ts", "D:/dev/proj/src/a.ts"],
    ["/D:\\dev\\proj\\src\\a.ts", "D:\\dev\\proj\\src\\a.ts"],
    ["/E:/other/a.ts", "E:/other/a.ts"],
    ["/D:/", "D:/"],
  ];
  for (const cwd of windowsCwds) {
    for (const [rooted, plain] of paired) {
      assert.strictEqual(
        normalizeLinkTargetPath(cwd, rooted),
        plain,
        `Windows 执行目录 ${JSON.stringify(cwd)} 上 ${rooted} 应归到 ${plain}`,
      );
      // 同一路径本来就写成盘符形态时原样保留（成对的另一半）
      assert.strictEqual(normalizeLinkTargetPath(cwd, plain), plain);
    }
  }
}
console.log("fileLinkPaths: Windows 执行目录把 `/D:/…` 归到同一盘符绝对路径 ✓");

// ---------- 2. POSIX 执行目录与未知执行目录：原样保留 ----------
//
// `/D:/dev/proj/src/a.ts` 在 POSIX 上就是根下一个叫 `D:` 的目录，删掉首字符会打开
// 另一个文件。执行目录未知时同样不猜。
{
  for (const cwd of ["/home/u/proj", "/", "//srv/proj", ""]) {
    for (const path of ["/D:/dev/proj/src/a.ts", "/D:/", "/D:\\dev\\a.ts"]) {
      assert.strictEqual(
        normalizeLinkTargetPath(cwd, path),
        path,
        `执行目录 ${JSON.stringify(cwd)} 上的 ${path} 必须原样保留`,
      );
    }
  }
  assert.strictEqual(normalizeLinkTargetPath(undefined, "/D:/dev/proj/src/a.ts"), "/D:/dev/proj/src/a.ts");
  // 悬停与打开都拿不到执行目录时不冒充绝对位置
  assert.strictEqual(resolvedFilePath(undefined, "/D:/dev/proj/src/a.ts"), "/D:/dev/proj/src/a.ts");
}
console.log("fileLinkPaths: POSIX / 未知执行目录上的 `/D:/…` 原样保留 ✓");

// ---------- 3. 其它形态一个字符都不动 ----------
{
  const unchanged = [
    // 普通盘符路径、UNC（两种分隔符）、相对路径
    "D:/dev/proj/src/a.ts",
    "D:\\dev\\proj\\src\\a.ts",
    "\\\\server\\share\\a.ts",
    "//server/share/a.ts",
    "src/a.ts",
    "./src/a.ts",
    "../a.ts",
    // 驱动器相对写法：`/D:`、`/D:foo` 与盘符绝对路径语义不同，不能顺手补分隔符
    "/D:",
    "/D:foo",
    // 不是盘符的根形态
    "/home/u/a.ts",
    "/work/D:/a.ts",
    // 空串与只有分隔符
    "",
    "/",
  ];
  for (const cwd of ["D:/dev/proj", "/home/u/proj", undefined]) {
    for (const path of unchanged) {
      assert.strictEqual(
        normalizeLinkTargetPath(cwd, path),
        path,
        `执行目录 ${JSON.stringify(cwd)} 上的 ${JSON.stringify(path)} 不该被改动`,
      );
    }
  }
}
console.log("fileLinkPaths: 普通盘符 / UNC / 相对 / 驱动器相对形态不受影响 ✓");

// ---------- 4. 解码与行号：归一发生在解码之后、定位之外 ----------
{
  // 带空格的文件名（百分号编码由 parseFileLink 解码）
  assert.deepStrictEqual(parseFileLink("/D:/dev/proj/my%20file.ts"), { path: "/D:/dev/proj/my file.ts" });
  assert.strictEqual(
    normalizeLinkTargetPath("D:/dev/proj", parseFileLink("/D:/dev/proj/my%20file.ts")!.path),
    "D:/dev/proj/my file.ts",
  );
  // GitHub 锚点只取消选行，不改变归一结论
  assert.deepStrictEqual(parseFileLink("/D:/dev/proj/src/a.ts#L12-L40"), {
    path: "/D:/dev/proj/src/a.ts",
    line: 12,
  });
  assert.strictEqual(
    normalizeLinkTargetPath("D:/dev/proj", parseFileLink("/D:/dev/proj/src/a.ts#L12-L40")!.path),
    "D:/dev/proj/src/a.ts",
  );
  // 冒号后缀同理
  assert.deepStrictEqual(parseFileLink("/D:/dev/proj/src/a.ts:12:3"), {
    path: "/D:/dev/proj/src/a.ts",
    line: 12,
  });
  // 编码过的反斜杠（DOM 里盘符路径的实际写法）解码后仍能归一
  assert.deepStrictEqual(parseFileLink("/D:%5Cdev%5Ca.ts"), { path: "/D:\\dev\\a.ts" });
  assert.strictEqual(normalizeLinkTargetPath("D:/dev", parseFileLink("/D:%5Cdev%5Ca.ts")!.path), "D:\\dev\\a.ts");
  // POSIX 执行目录下同一个解码结果保持 POSIX 绝对路径
  assert.strictEqual(
    normalizeLinkTargetPath("/home/u", parseFileLink("/D:/dev/proj/my%20file.ts")!.path),
    "/D:/dev/proj/my file.ts",
  );
}
console.log("fileLinkPaths: 百分号编码与行号定位不影响归一口径 ✓");

// ---------- 5. 悬停：展示用户真正会点开的目标 ----------
{
  // 悬停与点击共用 `resolvedFilePath`：Windows 执行目录给盘符路径
  assert.strictEqual(resolvedFilePath("D:/dev/proj", "/D:/dev/proj/src/a.ts"), "D:/dev/proj/src/a.ts");
  assert.strictEqual(resolvedFilePath("\\\\server\\share\\proj", "/D:/dev/a.ts"), "D:/dev/a.ts");
  // POSIX 执行目录按 POSIX 根归一（根就是 `/`，不删 `D:` 这一段）
  assert.strictEqual(resolvedFilePath("/home/u/proj", "/D:/dev/proj/src/a.ts"), "/D:/dev/proj/src/a.ts");
  // 相对链接照旧拼执行目录
  assert.strictEqual(resolvedFilePath("D:/dev/proj", "src/a.ts"), "D:/dev/proj/src/a.ts");

  const { body } = fileOpenPorts({
    policy: DEFAULT_FILE_OPEN_PREFERENCE,
    texts,
    alt: "Alt",
    modifier: "Ctrl",
  });
  assert.strictEqual(
    body.title("D:/dev/proj", "/D:/dev/proj/src/a.ts"),
    `D:/dev/proj/src/a.ts\n${texts.openRealFileHint("Alt")}`,
  );
  assert.strictEqual(
    body.title("/home/u/proj", "/D:/dev/proj/src/a.ts"),
    `/D:/dev/proj/src/a.ts\n${texts.openRealFileHint("Alt")}`,
  );
}
console.log("fileLinkPaths: 悬停按执行世界给完整路径（Windows / POSIX 成对） ✓");

// ---------- 6. 渲染：href 保留作者拼写，悬停给可解析的目标 ----------
//
// `href` 不是导航通道（点击被接手并 preventDefault），保留原文便于对照模型写了什么；
// 用户看到的悬停与真正点开的目标才是归一后的那一个。
{
  const windows = render("[看这里](/D:/dev/proj/src/a.ts#L12)", "D:/dev/proj");
  assert.match(windows, /<a href="\/D:\/dev\/proj\/src\/a\.ts#L12"/, "href 保留作者拼写与行号");
  assert.ok(
    windows.includes('title="D:/dev/proj/src/a.ts\n'),
    `Windows 执行目录的悬停要给盘符路径：${windows}`,
  );
  assert.ok(
    !windows.includes('title="/D:/dev/proj/src/a.ts'),
    "Windows 执行目录的悬停不能还留着多出的首斜杠",
  );

  const posix = render("[看这里](/D:/dev/proj/src/a.ts#L12)", "/home/u/proj");
  assert.ok(
    posix.includes('title="/D:/dev/proj/src/a.ts\n'),
    `POSIX 执行目录的悬停要保留 POSIX 绝对路径：${posix}`,
  );

  // 没有执行目录：原样展示，不猜绝对位置
  const unknown = render("[看这里](/D:/dev/proj/src/a.ts)", undefined);
  assert.ok(
    unknown.includes('title="/D:/dev/proj/src/a.ts\n'),
    `没有执行目录时保留链接上的原样拼写：${unknown}`,
  );

  // 百分号编码的悬停给解码后的路径，href 仍是编码形态
  const encoded = render("[看这里](/D:/dev/proj/my%20file.ts)", "D:/dev/proj");
  assert.match(encoded, /href="\/D:\/dev\/proj\/my%20file\.ts"/, "href 保留百分号编码");
  assert.ok(
    encoded.includes('title="D:/dev/proj/my file.ts\n'),
    `悬停给解码后的完整路径：${encoded}`,
  );
}
console.log("fileLinkPaths: 渲染 href 保真、悬停按执行世界归一 ✓");

// ---------- 7. 宿主接线：同一条规则，且不绕开执行世界读取 ----------
{
  const controller = read("src", "dsh", "controller.ts");
  const hovers = read("src", "webview", "linkHovers.ts");

  assert.ok(
    /resolveDisplayPath\(cwd, normalizeLinkTargetPath\(cwd, path\)\)/.test(hovers),
    "悬停的完整路径必须先按执行世界归一链接目标",
  );
  assert.ok(
    /import \{[^}]*normalizeLinkTargetPath[^}]*\} from "\.\.\/shared\/workspacePath";/.test(controller),
    "宿主必须复用同一条归一判据（各写一份就会与悬停指向两个目标）",
  );
  // 只检查方法自己的实现，不能由后面另一个方法里的同名调用代替。
  const method = (signature: string) => {
    const start = controller.indexOf(`  private ${signature}(`);
    assert.notStrictEqual(start, -1, `找不到方法 ${signature}`);
    const end = controller.indexOf("\n  }", start);
    assert.notStrictEqual(end, -1, `找不到方法 ${signature} 的结束位置`);
    return controller.slice(start, end);
  };
  assert.ok(
    method("sessionFilePath").includes("resolveWorkspacePath(cwd, normalizeLinkTargetPath(cwd, path))"),
    "打开正文引用要按执行目录归一链接目标，再拼执行目录",
  );
  assert.ok(
    method("async revealPath").includes("resolveExecutionWorldPath(cwd, normalizeLinkTargetPath(cwd, path))"),
    "目录引用展开走同一条规则（悬停与动作不能指向两个目录）",
  );
  // 归一只是拼写容忍，不是另开一条读取通道：仍先过 `workspaceFiles.stat`，本机原件
  // 档还要检查本机文件（见 localPath.test.ts）。
  assert.ok(
    /message\.link === true \? this\.sessionFilePath\(scope, message\.path\) : message\.path/.test(controller),
    "正文链接仍交给 sessionFilePath 解析（帧里的原始拼写不可信）",
  );
  const statTarget = method("async statOpenTarget");
  assert.ok(
    method("async openFile").includes("this.statOpenTarget(access, sessionId, openPath, line,") &&
      statTarget.includes("access.stat(sessionId, path)") &&
      statTarget.includes("access.stat(sessionId, split.path)"),
    "归一后的目标与拆行号重试均先经过 Host stat，不直接当成本机文件",
  );
  assert.ok(
    method("captureWorldFileRequest").includes("scope?.workingDirectoryHost) return undefined;") &&
      method("async openFile").includes("if (scope?.workingDirectoryHost) return this.reportRemoteExecutionUnsupported("),
    "另选执行主机时拒绝文件请求，主动打开要明确提示",
  );
}
console.log("fileLinkPaths: 宿主打开 / 展开同一条规则，仍走执行世界读取 ✓");

console.log("\nfileLinkPaths: all assertions passed");
