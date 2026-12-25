/**
 * 多文件 `apply_patch` 文件目标 → 下方 diff hunk 的定位判据。
 *
 * 覆盖绝对 / 相对拼写、Windows 分隔符与大小写、POSIX 大小写与反斜杠、同一文件的多个
 * hunk、移动目标先目标后源路径、无对应 hunk 与唯一后缀认领。运行：npm test。
 */
import assert from "node:assert";
import type { DiffHunkView, ToolFileTargetView } from "../src/shared/chat";
import { patchTargetHunkIndex } from "../src/webview/patchDiffJump";

const hunk = (path?: string): DiffHunkView => ({ path, lines: [], added: 0, removed: 0 });
const target = (
  filePath?: string,
  from?: string,
): Pick<ToolFileTargetView, "filePath" | "from"> => ({ filePath, from });

{
  const hunks = [hunk("/repo/src/a.ts"), hunk("/repo/src/b.ts")];
  assert.strictEqual(patchTargetHunkIndex(target("/repo/src/b.ts"), hunks), 1, "绝对路径精确命中");
  assert.strictEqual(patchTargetHunkIndex(target("/repo/src/c.ts"), hunks), -1, "没有对应 hunk");
  assert.strictEqual(patchTargetHunkIndex(target("/repo/src/a.ts"), [hunk(), hunk("/repo/src/a.ts")]), 1, "无路径 hunk 不参与匹配");
}
console.log("patchDiffJump: 绝对路径与无路径 hunk ✓");

{
  const hunks = [hunk("/repo/src/a.ts"), hunk("/repo/src/b.ts")];
  assert.strictEqual(patchTargetHunkIndex(target("src/b.ts"), hunks, "/repo"), 1, "相对目标按执行目录补全");
  assert.strictEqual(patchTargetHunkIndex(target("../src/a.ts"), hunks, "/repo/sub"), 0, "相对路径折叠 ..");
  assert.strictEqual(
    patchTargetHunkIndex(target("src/b.ts"), hunks, "C:\\other"),
    1,
    "执行目录已变时仍可由唯一后缀认领历史目标",
  );
}
console.log("patchDiffJump: 相对目标按执行目录补全 ✓");

{
  const hunks = [hunk("c:/repo/src/a.ts")];
  assert.strictEqual(patchTargetHunkIndex(target("SRC\\a.ts"), hunks, "C:\\Repo"), 0, "Windows 分隔符与大小写等价");
  assert.strictEqual(patchTargetHunkIndex(target("src/a.ts"), [hunk("D:/Repo/Src/A.ts")]), 0, "无目录时 Windows 后缀不区分大小写");
}
console.log("patchDiffJump: Windows 路径等价 ✓");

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
  const sameFile = [hunk("/repo/src/a.ts"), hunk("/repo/src/b.ts"), hunk("/repo/src/a.ts")];
  assert.strictEqual(patchTargetHunkIndex(target("src/a.ts"), sameFile, "/repo"), 0, "同一文件多个 hunk 取第一条");
  assert.strictEqual(
    patchTargetHunkIndex(target("src/a.ts"), [hunk("/repo/src/a.ts"), hunk("/repo/src/a.ts")]),
    0,
    "无目录唯一后缀同样取同一文件的第一条",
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
    "无执行目录时唯一后缀可认领",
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

console.log("\npatchDiffJump: all assertions passed");
