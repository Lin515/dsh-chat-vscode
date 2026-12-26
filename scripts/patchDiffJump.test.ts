/**
 * 多文件 `apply_patch` 文件目标 → 下方 diff hunk 的定位判据。
 *
 * 覆盖绝对 / 相对拼写、可信历史根、Windows 分隔符与大小写、UNC 家族、
 * POSIX 大小写与反斜杠、同一文件的多个 hunk、移动目标先目标后源路径、无对应 hunk，
 * 以及整行目标集体认领（含删除目标只占用不可跳）。运行：npm test。
 */
import assert from "node:assert";
import type { DiffHunkView, ToolFileTargetView } from "../src/shared/chat";
import { patchTargetHunkIndex, patchTargetHunkIndexes } from "../src/webview/patchDiffJump";

const hunk = (path?: string): DiffHunkView => ({ path, lines: [], added: 0, removed: 0 });
const target = (
  filePath?: string,
  from?: string,
  label = filePath ?? from ?? "",
): Pick<ToolFileTargetView, "filePath" | "from" | "label"> => ({ label, filePath, from });

{
  const hunks = [hunk("/repo/src/a.ts"), hunk("/repo/src/b.ts")];
  assert.strictEqual(patchTargetHunkIndex(target("/repo/src/b.ts"), hunks), 1, "绝对路径精确命中");
  assert.strictEqual(patchTargetHunkIndex(target("/repo/src/c.ts"), hunks), -1, "没有对应 hunk");
  assert.strictEqual(patchTargetHunkIndex(target("/repo/src/a.ts"), [hunk(), hunk("/repo/src/a.ts")]), 1, "无路径 hunk 不参与匹配");
}
console.log("patchDiffJump: 绝对路径与无路径 hunk ✓");

{
  const hunks = [hunk("/repo/src/a.ts"), hunk("/repo/src/b.ts")];
  assert.strictEqual(patchTargetHunkIndex(target("src/b.ts"), hunks, "/repo"), 1, "相对目标按调用时的历史根补全");
  assert.strictEqual(patchTargetHunkIndex(target("../src/a.ts"), hunks, "/repo/sub"), 0, "相对路径折叠 ..");
  assert.strictEqual(
    patchTargetHunkIndex(target("src/b.ts"), hunks, "C:\\other"),
    1,
    "历史根拼写不同时仍可由唯一后缀认领",
  );
}
console.log("patchDiffJump: 相对目标按历史根补全 ✓");

{
  const hunks = [hunk("c:/repo/src/a.ts")];
  assert.strictEqual(patchTargetHunkIndex(target("SRC\\a.ts"), hunks, "C:\\Repo"), 0, "Windows 分隔符与大小写等价");
  assert.strictEqual(patchTargetHunkIndex(target("src/a.ts"), [hunk("D:/Repo/Src/A.ts")]), 0, "无历史根时 Windows 后缀不区分大小写");
  assert.strictEqual(
    patchTargetHunkIndex(target("src/a.ts"), [hunk("\\\\Server\\Share\\Repo\\Src\\A.ts")]),
    0,
    "UNC 被 workspacePathKey 转成斜杠后仍按 Windows 家族做大小写不敏感后缀匹配",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("\\\\SERVER\\SHARE\\REPO\\A.TS"), [hunk("\\\\server\\share\\repo\\a.ts")]),
    0,
    "UNC 精确身份保留大小写不敏感且不与 POSIX 双斜杠路径混淆",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("//server/share/repo/a.ts"), [hunk("\\\\server\\share\\repo\\a.ts")]),
    -1,
    "POSIX 双斜杠拼写不是 UNC 的别名",
  );
}
console.log("patchDiffJump: Windows / UNC 路径等价 ✓");

{
  const hunks = [hunk("/repo/src/a.ts")];
  assert.strictEqual(patchTargetHunkIndex(target("src/A.ts"), hunks, "/repo"), -1, "POSIX 大小写不能合并");
  assert.strictEqual(
    patchTargetHunkIndex(target("src\\a.ts"), [hunk("/repo/src/a.ts")], "/repo"),
    -1,
    "POSIX 上反斜杠是文件名字符，不当作分隔符",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("src/a.ts"), [hunk("/repo/src\\a.ts")], "/repo"),
    -1,
    "POSIX 上 hunk 路径里的反斜杠也不能被改写",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("/repo/dir/a\\b.ts"), [hunk("/repo/dir/./a\\b.ts")]),
    0,
    "POSIX 折叠点段时保留反斜杠文件名",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("/repo/dir/a\\b.ts"), [hunk("/repo/dir/a/b.ts")]),
    -1,
    "POSIX 反斜杠文件名不等于目录分隔符",
  );
}
console.log("patchDiffJump: POSIX 大小写与反斜杠语义 ✓");

{
  assert.strictEqual(
    patchTargetHunkIndex(target("\\a.ts"), [hunk("/repo/a.ts")], "/repo"),
    -1,
    "POSIX 根下 \\a.ts 是另一个文件名，不能误剥反斜杠后匹配 a.ts",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("\\a.ts"), [hunk("/repo/\\a.ts")], "/repo"),
    0,
    "POSIX 根下保留文件名开头的单反斜杠并精确匹配",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("a.ts"), [hunk("/repo/\\a.ts")], "/repo"),
    -1,
    "POSIX 根下 a.ts 不等于文件名带反斜杠的 \\a.ts",
  );
}
console.log("patchDiffJump: POSIX 根下补根保留反斜杠文件名 ✓");

{
  const sameFile = [hunk("/repo/src/a.ts"), hunk("/repo/src/b.ts"), hunk("/repo/src/a.ts")];
  assert.strictEqual(patchTargetHunkIndex(target("src/a.ts"), sameFile, "/repo"), 0, "同一文件多个 hunk 取第一条");
  assert.strictEqual(
    patchTargetHunkIndex(target("src/a.ts"), [hunk("/repo/src/a.ts"), hunk("/repo/src/a.ts")]),
    0,
    "无历史根时唯一后缀同样取同一文件的第一条",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("src/a.ts"), [hunk("/one/src/a.ts"), hunk("/two/src/a.ts")]),
    -1,
    "后缀命中不同文件时视为歧义",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("src/a.ts"), [hunk("/repo/src/a.ts"), hunk("/other/src/a.ts")]),
    -1,
    "不同路径的同名文件不认领",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("src/a.ts"), [hunk("/repo/src/a.ts")]),
    0,
    "无历史根时唯一后缀可认领",
  );
}
console.log("patchDiffJump: 同文件多 hunk 与唯一后缀 ✓");

{
  const destination = hunk("/repo/src/to.ts");
  const source = hunk("/repo/src/from.ts");
  assert.strictEqual(
    patchTargetHunkIndex(target("src/to.ts", "src/from.ts"), [source, destination], "/repo"),
    1,
    "移动目标优先跳到目标路径的改动",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("src/to.ts", "src/from.ts"), [source], "/repo"),
    0,
    "目标没有改动时回退到源路径的删除块",
  );
  assert.strictEqual(
    patchTargetHunkIndex(target("src/new.ts", "src/from.ts"), [hunk("/repo/src/from.ts")], "/repo"),
    0,
    "目标路径缺席时使用源路径",
  );
}
console.log("patchDiffJump: 移动目标优先目标路径，缺失时回退源路径 ✓");

{
  assert.strictEqual(patchTargetHunkIndex(target("src/new.ts"), [hunk("/repo/src/old.ts")], "/repo"), -1, "新增文件没有 diff 可跳");
  assert.strictEqual(patchTargetHunkIndex(target(undefined, undefined), [hunk("/repo/src/a.ts")], "/repo"), -1, "没有路径的目标不跳转");
}
console.log("patchDiffJump: 无对应改动时不误跳 ✓");

{
  const targets = [
    { id: 1, ...target("foo.ts") },
    { id: 2, ...target("sub/foo.ts") },
  ];
  const hunks = [hunk("/repo/foo.ts"), hunk("/repo/sub/foo.ts")];
  assert.deepStrictEqual(
    patchTargetHunkIndexes(targets, hunks, "/repo"),
    [0, 1],
    "历史根 /repo 下 foo.ts 与 sub/foo.ts 各自命中自己的绝对 hunk，不能被最新目录 /repo/sub 合并到第二个",
  );
  assert.deepStrictEqual(
    patchTargetHunkIndexes(targets, hunks),
    [-1, 1],
    "缺历史根时 foo.ts 的后缀命中两个路径而歧义；sub/foo.ts 的唯一后缀不能被 root 目标抢走",
  );

  const moved = [target("../shared/a.ts")];
  const sharedHunks = [hunk("/repo/apps/shared/a.ts"), hunk("/repo/shared/a.ts")];
  assert.deepStrictEqual(
    patchTargetHunkIndexes(moved, sharedHunks, "/repo/apps/web"),
    [0],
    "原 /repo/apps/web 的 ../shared/a.ts 按历史根落到 /repo/apps/shared/a.ts，切到 /repo/sub 后不漂移",
  );
  assert.deepStrictEqual(
    patchTargetHunkIndexes(moved, sharedHunks, "/repo/sub"),
    [1],
    "只有错误地传入最新目录才会漂到 /repo/shared/a.ts",
  );
  assert.deepStrictEqual(
    patchTargetHunkIndexes(moved, sharedHunks),
    [-1],
    "缺少历史根时含 .. 的相对目标不靠后缀猜",
  );
}
console.log("patchDiffJump: 历史执行根下的多目标与父目录相对目标 ✓");

{
  const targets = [
    { id: 1, ...target("README.md") },
    { id: 2, ...target("docs/README.md") },
  ];
  const hunks = [hunk("/repo/docs/README.md")];
  assert.deepStrictEqual(
    patchTargetHunkIndexes(targets, hunks, "/repo"),
    [-1, 0],
    "新增的根 README.md 没有 hunk，不能抢走已被 docs/README.md 精确认领的唯一 hunk",
  );
  assert.deepStrictEqual(
    patchTargetHunkIndexes(targets, hunks),
    [-1, 0],
    "没有历史根时更具体的 docs/README.md 后缀认领唯一 hunk，根 README.md 不抢",
  );
  assert.deepStrictEqual(
    patchTargetHunkIndexes(
      [{ id: 1, ...target("foo.ts") }, { id: 2, ...target("sub/foo.ts") }],
      [hunk("/repo/sub/foo.ts")],
      "/repo",
    ),
    [-1, 0],
    "foo.ts 的后缀虽然唯一，但该 hunk 已被 sub/foo.ts 精确认领，根目标不能抢跳",
  );
  assert.deepStrictEqual(
    patchTargetHunkIndexes(
      [{ id: 1, ...target("foo.ts") }, { id: 2, ...target("sub/foo.ts") }],
      [hunk("/repo/sub/foo.ts")],
    ),
    [-1, 0],
    "无历史根且两个目标都只能靠后缀认领同一条 hunk 时只让更具体的 sub/foo.ts 认领",
  );
}
console.log("patchDiffJump: 整行集体匹配——精确优先、安全唯一认领、根目标不抢跳 ✓");

{
  const targets = [
    { id: 1, ...target("README.md") },
    { id: 2, ...target("docs/b.md", "docs/README.md") },
  ];
  const hunks = [hunk("/repo/docs/README.md"), hunk("/repo/docs/b.md")];
  assert.deepStrictEqual(
    patchTargetHunkIndexes(targets, hunks, "/repo"),
    [-1, 1],
    "有可靠根时无 hunk 的根 README.md 不能靠后缀抢走已匹配移动目标的源侧 docs/README.md",
  );
  assert.deepStrictEqual(
    patchTargetHunkIndexes(targets, hunks),
    [-1, 1],
    "无历史根时移动目标两侧的唯一后缀都由它占用，根 README.md 不能抢源侧",
  );
}
console.log("patchDiffJump: 移动目标两侧占用，根同名文件不抢源 ✓");

{
  const targets = [
    { id: 1, ...target("README.md") },
    { id: 2, label: "docs/README.md", filePath: undefined },
  ];
  const hunks = [hunk("/repo/docs/README.md")];
  assert.deepStrictEqual(
    patchTargetHunkIndexes(targets, hunks, "/repo"),
    [-1, -1],
    "有可靠根时新增的根 README.md 不能抢删除目标 docs/README.md 的删除 hunk，删除目标本身也不可跳",
  );
  assert.deepStrictEqual(
    patchTargetHunkIndexes(targets, hunks),
    [-1, -1],
    "无历史根时删除目标的 label 仍占住删除 hunk，根 README.md 不能靠后缀抢走",
  );
}
console.log("patchDiffJump: 删除目标以 label 占用 hunk，永不产出可跳结果 ✓");

{
  assert.deepStrictEqual(
    patchTargetHunkIndexes([], [hunk("/repo/a.ts")], "/repo"),
    [],
    "没有目标时不建索引",
  );
  assert.deepStrictEqual(
    patchTargetHunkIndexes([{ id: 1, label: "", filePath: undefined }], [hunk("/repo/a.ts")], "/repo"),
    [-1],
    "空静态目标不参与占用",
  );
}
console.log("patchDiffJump: 非补丁行与空目标不建后缀索引 ✓");

console.log("\npatchDiffJump: all assertions passed");
