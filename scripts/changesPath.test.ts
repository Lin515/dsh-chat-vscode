/**
 * 改动清单的坐标关联：根内相对 / 根外绝对 / 规范化根只能确定时关联。
 *
 * 清单是 Host 的固定根产物（`durablePathOf`：根内相对、根外绝对），而芯片路径可能是
 * 产物记录值或 `present` 申报。这里只做纯字符串比较：不用 basename、不转小写、
 * 不消点、不猜规范化根。证明不了同一目标时**不挂坐标**——真正打开只用清单自己的
 * `seq` / `index`，错误关联会让一行打开另一行的快照。
 *
 * 运行：npm test（已在 esbuild.scripts.mjs 的 entries 里登记）
 */
import assert from "node:assert";
import { basenameChangePath, changeIndexForPath, changesTurnRoot } from "../src/shared/changesSummary";
import type { ChangedFileView } from "../src/shared/chat";

const file = (path: string, display = path): ChangedFileView => ({
  path,
  display,
  added: 1,
  deleted: 0,
});

// ---------- 1. 根内相对与根外绝对共存 ----------
{
  const files = [file("src/a.ts"), file("D:/out/b.png")];
  const cwd = "D:/dev/app";
  // 绝对候选（产物记录值）能对上根内相对行
  assert.strictEqual(changeIndexForPath(files, cwd, "D:/dev/app/src/a.ts"), 0);
  // 相对候选（旧产物 / present 申报）也能对上同一行
  assert.strictEqual(changeIndexForPath(files, cwd, "src/a.ts"), 0);
  // 根外绝对行只能由绝对候选证明
  assert.strictEqual(changeIndexForPath(files, cwd, "D:/out/b.png"), 1);
  assert.strictEqual(changeIndexForPath(files, cwd, "out/b.png"), undefined);
  // basename 不参与：`a.ts` 不是清单里的路径
  assert.strictEqual(changeIndexForPath(files, cwd, "a.ts"), undefined);
}
console.log("changesPath: 根内相对 / 根外绝对各自只接受能证明的候选 ✓");

// ---------- 2. 规范化根与 header 拼写不同：拼不上就不挂坐标 ----------
{
  const files = [file("src/a.ts")];
  // header 是符号链接拼写，Host 记的是 realpath：绝对候选与拼出来的都不同 → 不关联
  assert.strictEqual(changeIndexForPath(files, "D:/link/app", "D:/real/app/src/a.ts"), undefined);
  assert.strictEqual(changeIndexForPath(files, "D:/link/app", "src/a.ts"), 0, "相对对相对仍是同一根");
  // 清单给绝对行、候选是相对：只有拼出来逐字相等才关联
  assert.strictEqual(changeIndexForPath([file("D:/real/app/src/a.ts")], "D:/link/app", "src/a.ts"), undefined);
  assert.strictEqual(changeIndexForPath([file("D:/link/app/src/a.ts")], "D:/link/app", "src/a.ts"), 0);
}
console.log("changesPath: 规范化根不同且拼不上时宁可没有坐标 ✓");

// ---------- 3. 大小写与点段不是身份证据 ----------
{
  const files = [file("src/A.ts"), file("src/b.ts")];
  assert.strictEqual(changeIndexForPath(files, "/work", "src/A.ts"), 0);
  assert.strictEqual(changeIndexForPath(files, "/work", "src/a.ts"), undefined, "POSIX 大小写是不同身份");
  assert.strictEqual(changeIndexForPath(files, "/work", "/work/src/A.ts"), 0);
  assert.strictEqual(changeIndexForPath(files, "/work", "/work/src/a.ts"), undefined);
  // 开头的 `./` 是可丢的语法前缀（0.2.2-alpha.2 起官方 `resolveWorkspacePath` 也丢掉它）：
  // 拼出来就是 `/work/src/A.ts`，可以关联。内部的 `.` / `..` 仍然证明不了（符号链接下
  // 还可能真的不同），不消。
  assert.strictEqual(changeIndexForPath(files, "/work", "./src/A.ts"), 0);
  assert.strictEqual(changeIndexForPath(files, "/work", "src/../src/A.ts"), undefined);
}
console.log("changesPath: 不 lowercase、只丢根上前缀、不消内部点（错误关联比没有坐标更糟） ✓");

// ---------- 4. 分隔符：只对 Windows 形态做等价合并 ----------
{
  const files = [file("src/a.ts")];
  assert.strictEqual(changeIndexForPath(files, "D:\\dev\\app", "D:\\dev\\app\\src\\a.ts"), 0);
  assert.strictEqual(changeIndexForPath(files, "D:\\dev\\app", "D:/dev/app/src/a.ts"), 0);
  // POSIX 反斜杠是字面字符：不能因为看起来像分隔符就合并
  assert.strictEqual(changeIndexForPath([file("src/a.ts")], "/work", "src\\a.ts"), undefined);
  assert.strictEqual(changeIndexForPath([file("src\\a.ts")], "/work", "src/a.ts"), undefined);
  const variants = [file("notes"), file("\\notes"), file(".\\notes"), file("\\\\notes")];
  for (const [index, row] of variants.entries()) {
    assert.strictEqual(basenameChangePath(`/work/${row.path}`), row.path);
    assert.strictEqual(changeIndexForPath(variants, "/work", `/work/${row.path}`), index);
    assert.strictEqual(changeIndexForPath(variants, "/work", row.path), index);
  }
  assert.strictEqual(basenameChangePath("C:\\work\\notes"), "notes");
  assert.strictEqual(changeIndexForPath([file("\\notes")], "/work", "/work/notes"), undefined);
  assert.strictEqual(changeIndexForPath([file("\\\\notes")], "/work", "//notes"), undefined);
}
console.log("changesPath: Windows 分隔符可合并，POSIX 反斜杠保持字面身份 ✓");

// ---------- 5. 空清单 / 空候选安全 ----------
{
  assert.strictEqual(changeIndexForPath([], "/work", "a.ts"), undefined);
  assert.strictEqual(changeIndexForPath([file("a.ts")], "/work", ""), undefined);
}
console.log("changesPath: 空清单 / 空候选安全 ✓");

// ---------- 6. 唯一命中才挂坐标：多行可证明同一目标时返回 undefined ----------
//
// 真实 Host 的清单通常不重复，但外部 wire / 规范化拼写仍可能造出「相对 x」与
// 「绝对 cwd/x」并存、或同一路径出现两次。首次命中即返回会静默选第一行；设计禁止
// 这种推断——猜错会让一行打开另一行的快照。
{
  const cwd = "D:/w";
  assert.strictEqual(
    changeIndexForPath([file("src/x.ts"), file("D:/w/src/x.ts")], cwd, "src/x.ts"),
    undefined,
    "相对行与绝对行都能被同一候选证明时，不能取先出现的那一行",
  );
  assert.strictEqual(
    changeIndexForPath([file("D:/w/src/x.ts"), file("src/x.ts")], cwd, "D:/w/src/x.ts"),
    undefined,
    "反过来的顺序同样歧义",
  );
  assert.strictEqual(
    changeIndexForPath([file("src/x.ts"), file("src/x.ts")], cwd, "src/x.ts"),
    undefined,
    "同一路径重复出现也是多行，不能默选第一行",
  );
  assert.strictEqual(
    changeIndexForPath([file("src/x.ts"), file("src/y.ts")], cwd, "src/x.ts"),
    0,
    "唯一命中照旧给下标",
  );
}
console.log("changesPath: 多行可证明同一目标时不挂坐标（唯一才关联） ✓");

// ---------- 7. 清单的解析根：该轮记录根优先，只有有效旧摘要才回退创建目录 ----------
//
// Host 从 0.2.3-alpha.1 起随清单下发 `cwd`（该轮开始时的目录）。清单与 `changes.diff`
// 的 `path` 都相对它；**不是**相对当前执行目录，也不一定是创建目录：会话在工作树里跑的
// 那一轮，清单根是工作树。旧 Host 缺字段时才按原规则回退创建目录；清单不可用（null /
// undefined，含字段坏掉被整份丢弃）时没有可信根——调用方不许拿创建目录或执行目录替代。
{
  const creation = "D:/dev/app";
  const worktree = "D:/dev/app/.agent/worktree/turn-2";

  // A：第 1 轮在创建目录里
  assert.strictEqual(changesTurnRoot({ cwd: creation }, creation), creation);
  // B：第 2 轮切进工作树 —— 根是记录值，不是创建目录，也不是「当前执行目录」
  assert.strictEqual(changesTurnRoot({ cwd: worktree }, creation), worktree);
  assert.strictEqual(changesTurnRoot({ cwd: worktree }, undefined), worktree, "有记录根就不需要创建目录");
  // A+C：有效旧摘要缺 cwd → 按原规则回退创建目录
  assert.strictEqual(changesTurnRoot({}, creation), creation, "旧摘要缺字段才退创建目录");
  // 界面这一层：没有清单的轮次沿用旧口径（创建目录）做悬停与坐标关联
  assert.strictEqual(changesTurnRoot(null, creation), creation, "没有清单时界面按原口径");
  assert.strictEqual(changesTurnRoot(undefined, creation), creation);
  // 需要「不可信就不猜」的消费方（带坐标打开 / 读当前文本）先判清单有效，再调这里；
  // 两者都没有时同样不猜。
  assert.strictEqual(changesTurnRoot({}, undefined), undefined, "两者都没有：不猜");
}
console.log("changesPath: 清单根取该轮记录值，只有有效旧摘要才回退创建目录 ✓");

// ---------- 8. 坐标关联按该轮记录根：A → B（工作树）→ A ----------
//
// 同一个相对别名（`src/a.ts`）在三轮里指向三个不同目标。芯片候选是绝对记录值时，
// 只有拼上**那一轮**的根才能证明同一目标；拿创建目录去拼历史轮次会挂错坐标（于是
// 点开另一轮的快照）。
{
  const creation = "D:/dev/app";
  const worktree = "D:/dev/app-worktree";
  const turnFiles = [file("src/a.ts")];

  const root1 = changesTurnRoot({ cwd: creation }, creation);
  assert.strictEqual(changeIndexForPath(turnFiles, root1, "D:/dev/app/src/a.ts"), 0, "第 1 轮：创建目录");

  const root2 = changesTurnRoot({ cwd: worktree }, creation);
  assert.strictEqual(
    changeIndexForPath(turnFiles, root2, "D:/dev/app-worktree/src/a.ts"),
    0,
    "第 2 轮：工作树里的同一相对行由工作树根的绝对候选证明",
  );
  assert.strictEqual(
    changeIndexForPath(turnFiles, creation, "D:/dev/app-worktree/src/a.ts"),
    undefined,
    "拿创建目录拼历史轮次证明不了同一目标 → 不挂坐标",
  );

  // 第 3 轮切回创建目录：同一相对行按创建目录关联（不沿用上一轮的根）
  const root3 = changesTurnRoot({ cwd: creation }, creation);
  assert.strictEqual(changeIndexForPath(turnFiles, root3, "D:/dev/app/src/a.ts"), 0);
  assert.strictEqual(changeIndexForPath(turnFiles, root3, "D:/dev/app-worktree/src/a.ts"), undefined);

  // 有效旧摘要（缺 cwd）回退创建目录：相对候选仍能对上根内相对行
  const legacyRoot = changesTurnRoot({}, creation);
  assert.strictEqual(changeIndexForPath(turnFiles, legacyRoot, "src/a.ts"), 0);

  // POSIX 形态同样只按字符串拼（不按本机 OS 判断）
  const posixRoot = changesTurnRoot({ cwd: "/home/u/wt" }, "/home/u/app");
  assert.strictEqual(changeIndexForPath(turnFiles, posixRoot, "/home/u/wt/src/a.ts"), 0);
  assert.strictEqual(changeIndexForPath(turnFiles, "/home/u/app", "/home/u/wt/src/a.ts"), undefined);
}
console.log("changesPath: A → 工作树 → A 三轮的坐标关联各按自己的记录根 ✓");

console.log("\nchangesPath: all assertions passed");
