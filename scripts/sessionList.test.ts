/**
 * 会话列表行的可见性与分支的呈现。
 *
 * 用户 2026-09-12 反馈：「创建了分支，但新分支会话不会在会话历史里显示」。
 * 根因是过滤判据写错——契约里 `parentSessionId` 分支与子代理**都有**，
 * 只有 `origin` 能区分（`'subagent'`）。这组断言把判据钉死，并覆盖分支行
 * 与普通会话**同级**（不缩进、靠标题前缀「分支: 」区分，用户 2026-09-19 口径）。
 *
 * 还钉住**发帧前的按窗口收窄**（用户 2026-10-10 口径）：没有打开文件夹时，每个会话
 * 可以各自选一个工作目录，历史列表跟着**这个窗口当前那条会话的 cwd**——纯函数判据在
 * 这里，行为级回归（驱动真控制器）在 `scripts/sessionListScope.test.ts`。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { normalizePath, upperDriveLetter, visibleForView, visibleForWorkspace, visibleSessionCandidates, visibleSessionRows } from "../src/dsh/sessionList";
import type { SessionSummaryView } from "../src/shared/chat";
import { dictionaryFor, TextsContext } from "../src/webview/texts";

// `bridge.ts`（`History.tsx` 间接引入）在模块求值期就挂了 `window.addEventListener`
// （webview 里那是真实存在的宿主）。无头环境里补一个最小 window，且必须补在
// **动态 import 之前**（同 `questionRender.test.ts` 的做法）。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
};
const { HistoryPanel } = await import("../src/webview/components/History");

// ---------- 1. 分支必须留着，子代理必须藏起来 ----------
//
// 形状取自真实 `session/list`（scripts/sessionListProbe.ts 实测）：
// fork 子会话 = { parentSessionId: 源会话, origin: undefined }
// 子代理会话 = { parentSessionId: 源会话, origin: 'subagent' }
// 侧栏会话（0.2.3-alpha.4 起）= { parentSessionId: 源会话, origin: 'side' }
{
  const rows = [
    { sessionId: "root" },
    { sessionId: "branch", parentSessionId: "root" },
    { sessionId: "branch-of-branch", parentSessionId: "branch" },
    { sessionId: "subagent-child", parentSessionId: "root", origin: "subagent" },
    { sessionId: "side-child", parentSessionId: "root", origin: "side" },
  ];
  const visible = visibleSessionRows(rows).map((row) => row.sessionId);
  assert.deepStrictEqual(
    visible,
    ["root", "branch", "branch-of-branch"],
    "分支（有 parent、origin 为空）必须在列表里；origin='subagent' 与 'side' 都该藏",
  );
  assert.ok(
    !visible.includes("subagent-child"),
    "子代理会话仍然不该出现在历史列表里",
  );
  assert.ok(
    !visible.includes("side-child"),
    "官方侧栏会话（origin='side'）与子代理一样隐藏：官方侧栏就是这么滤的",
  );
}
console.log("sessionList: 分支可见、子代理与侧栏会话隐藏 ✓");

// ---------- 2. 分支与普通会话**同级**：不缩进，靠标题前缀区分 ----------
//
// 用户 2026-09-12 的诉求是「分支要看得见」，2026-09-19 追加口径：**不缩进**，
// 和普通会话一样平铺，新会话的名字读作「分支: 原会话标题」。所以这里钉住
// 「界面按 `parentSessionId` 判断是不是分支」+「没有缩进那套东西」。
{
  const history = readFileSync(
    join(process.cwd(), "src", "webview", "components", "History.tsx"),
    "utf8",
  );
  assert.ok(
    /const forked = session\.parentSessionId !== undefined;/.test(history),
    "History 必须按 parentSessionId 判断分支（depth 已随缩进一起删掉）",
  );
  assert.ok(
    /\{forked \? texts\.forkedTitle\(title\) : title\}/.test(history),
    "分支行的标题必须走词典的 forkedTitle（「分支: 」/「Fork: 」两套文案）",
  );
  assert.ok(
    !/session-indent|is-child/.test(history),
    "分支行不再缩进（用户 2026-09-19 口径）：History 里不该再有缩进类或缩进变量",
  );
  const styles = readFileSync(join(process.cwd(), "src", "webview", "styles", "app.css"), "utf8");
  assert.ok(
    !/session-indent|\.session-item\.is-child/.test(styles),
    "缩进与分支竖线的样式必须一起删掉（留着就是死样式，下次改样式会被它误导）",
  );

  // 词典：中英都要有，且都带标题参数（TS 会强制，这里顺带钉住形态）
  // 两种语言统一「半角冒号 + 一个空格」（用户口径）
  // 词典断言（连参数一起验），不 grep 源文件里的字面量——文案表现在住在 messages.ts
  assert.strictEqual(dictionaryFor("zh").forkedTitle("x"), "分支: x", "中文前缀是「分支: 」");
  assert.strictEqual(dictionaryFor("en").forkedTitle("x"), "Fork: x", "英文前缀是「Fork: 」");
}
console.log("sessionList: 分支与普通会话同级（标题前缀区分）✓");

// ---------- 2a. 行内「复制会话 ID」：常驻（当前会话 / 运行中的会话也有），且在归档左边 ----------
//
// 用户 2026-10-01 口径。两件事都容易在后续改动里悄悄回退：归档 / 删除那排按钮整体被
// `locked ? null :` 包着，把复制按钮顺手写进去就会出现「最需要它的当前会话反而没有」；
// 位置要求（归档左边）也只是书写顺序，没有任何编译期约束。
{
  const history = readFileSync(
    join(process.cwd(), "src", "webview", "components", "History.tsx"),
    "utf8",
  );
  const actionsStart = history.indexOf('<span className="session-item-actions">');
  const copyButton = history.indexOf("<CopyButton", actionsStart);
  const lockedBranch = history.indexOf("{locked ? null : (", actionsStart);
  const archiveButton = history.indexOf("<IconArchive size={13}", actionsStart);
  assert.ok(actionsStart > 0, "取不到会话行的操作区（.session-item-actions）");
  assert.ok(copyButton > actionsStart, "会话行操作区里必须有复制会话 ID 按钮");
  assert.ok(
    /<CopyButton text=\{session\.id\} title=\{texts\.copySessionId\} \/>/.test(history),
    "复制按钮复制的是 session.id，title 走词典的 copySessionId（中英各一份）",
  );
  assert.ok(
    lockedBranch > 0 && lockedBranch > copyButton,
    "复制会话 ID 必须在 locked 分支**之外**——当前会话与运行中的会话同样要能复制自己的 ID",
  );
  assert.ok(
    archiveButton > 0 && copyButton < archiveButton,
    "复制按钮要在归档按钮左边（用户 2026-10-01 的位置口径）",
  );
}
console.log("sessionList: 复制会话 ID 常驻且在归档左边 ✓");

// ---------- 2b. 历史列表的多选与批量动作（用户 2026-10-15 口径） ----------
//
// 用户 2026-10-15：抽屉顶部加一颗**多选形态开关**（在归档切换按钮左边，与它同一套切换制：
// 点开才长出复选框与批量工具条，再点一次退出）；多选形态下可全选、对选中项归档 / 恢复 /
// 删除（删除要二次确认）；切到归档列表复用同一套逻辑，只是归档那颗变成**恢复**。
//
// 纯判据（可选 / 选择集跟随列表 / 全选翻转）在 `sessionSelection.test.ts` 里钉；这里钉
// 组件与宿主侧的接线——它们漏一处都不会编译报错，只会让按钮点了没反应或选错了对象：
// ① 复选框与行内那两颗按钮必须用**同一个**可选判据（`sessionLocked`）：各写各的，就会出现
//    「复选框勾得上、点下去却被宿主拒」；
// ② 复选框与工具条**只在多选形态里**渲染（平时抽屉是一张干净列表）；
// ③ 归档视图那条恢复链路（`unarchiveSession` 从界面一路到控制器）；
// ④ 批量删除与行内垃圾桶同一条二次确认口径（`DELETE_ARM_MS`）。
{
  const history = readFileSync(
    join(process.cwd(), "src", "webview", "components", "History.tsx"),
    "utf8",
  );
  assert.ok(
    /const locked = sessionLocked\(session, currentId\);/.test(history),
    "行内归档 / 恢复 / 删除与复选框必须共用 sessionLocked（写两遍判据迟早漂）",
  );
  assert.ok(
    /<input[\s\S]{0,300}?type="checkbox"[\s\S]{0,300}?checked=\{selected\.has\(session\.id\)\}[\s\S]{0,300}?disabled=\{locked\}/.test(
      history,
    ),
    "多选形态的行要有复选框：勾选态读选择集、禁用位读那个共用的可选判据",
  );
  assert.ok(
    /pruneSelection/.test(history) && /selectableSessionIds/.test(history) && /toggleAllSelection/.test(history),
    "多选判据必须走 sessionSelection 那三个纯函数（选择集跟随列表 + 全选翻转都在那里）",
  );

  // 多选形态开关：位置（归档切换左边）、切换制（aria-pressed + is-active）、进出都清干净
  const headStart = history.indexOf('<div className="drawer-head">');
  const multiToggle = history.indexOf("title={multiSelect ? texts.multiSelectExit : texts.multiSelect}", headStart);
  const archiveToggle = history.indexOf("title={texts.archiveList}", headStart);
  assert.ok(
    headStart > 0 && multiToggle > headStart && archiveToggle > multiToggle,
    "多选开关必须在顶部归档切换按钮的**左边**（用户 2026-10-15 的位置口径）",
  );
  assert.ok(
    /aria-pressed=\{multiSelect\}/.test(history) &&
      /className=\{`icon-btn\$\{multiSelect \? " is-active" : ""\}`\}/.test(history),
    "多选开关是切换制：状态写在 aria-pressed 上，打开时有按下态（与归档入口同一套 is-active）",
  );
  // 两道闸门：一道给行首复选框、一道给批量工具条（顺序也是这两处）
  const gates = [...history.matchAll(/\{multiSelect \? \(/g)].map((match) => match.index ?? -1);
  assert.strictEqual(gates.length, 2, "复选框与批量工具条各要一道 `{multiSelect ? (` 闸门");
  const checkBox = history.indexOf("session-item-check");
  const batchBar = history.indexOf('<div className="drawer-batch">');
  assert.ok(
    checkBox > 0 && batchBar > 0 && gates[0] < checkBox && gates[1] < batchBar,
    "复选框与工具条只在多选形态里渲染（平时不该长出来）",
  );
  assert.ok(
    /if \(multiSelect\) \{[\s\S]{0,200}?if \(!locked\) changeSelection\(toggleSelection\(selected, session\.id\)\);/.test(
      history,
    ),
    "多选形态下点整行 = 勾选 / 取消勾选（不打开会话、不关抽屉），锁定行点了没反应",
  );
  assert.ok(
    /const toggleMultiSelect = \(\) => \{[\s\S]{0,300}?setSelected\(NO_SELECTION\)/.test(history),
    "进出多选形态都要清掉选择集（退出时收干净，进来时不带上次的残留）",
  );

  // 归档视图：行内那颗与工具条那颗都是**恢复**
  assert.ok(
    /if \(archived\) post\(\{ type: "unarchiveSession", sessionId: session\.id \}\);/.test(history),
    "归档视图里行内那颗按钮要走 unarchiveSession（同一位置、同一套行为，只把方向反过来）",
  );
  assert.ok(
    /onClick=\{archived \? restoreSelected : archiveSelected\}/.test(history),
    "多选工具条那颗按钮按视图在恢复 / 归档之间翻转",
  );
  assert.ok(
    /const restoreSelected = \(\) => \{[\s\S]{0,120}?post\(\{ type: "unarchiveSessions", sessionIds: visibleSelected \}\);/.test(history),
    "批量恢复只发一条 unarchiveSessions，由宿主逐条调用官方端点并合并收批后的广播",
  );
  // 批量删除的二次确认：与行内同一条时长常量，确认文案带影响条数
  assert.ok(
    /if \(!armed\) \{/.test(history) &&
      /setTimeout\(\(\) => setArmedBatch\(false\), DELETE_ARM_MS\)/.test(history) &&
      /texts\.deleteSelectedConfirm\(selectedCount\)/.test(history),
    "批量删除必须两段式：第一下只武装，第二下才发（与行内垃圾桶共用 DELETE_ARM_MS 与确认文案）",
  );
  assert.ok(
    /className="btn btn-ghost drawer-batch-all"/.test(history) &&
      /allChecked \? texts\.selectNone : texts\.selectAll/.test(history),
    "「全选 / 取消全选」按是否已全选翻转（判据在 sessionSelection 的 allSelected）",
  );

  // 恢复链路的宿主侧：IPC 消息 → 客户端端点 → 控制器的归档集合与列表刷新
  const ipc = readFileSync(join(process.cwd(), "src", "shared", "ipc.ts"), "utf8");
  assert.ok(
    /\{ type: "unarchiveSession"; sessionId: string \}/.test(ipc),
    "界面要能发 unarchiveSession（ipc.ts 的消息联合）",
  );
  const client = readFileSync(join(process.cwd(), "src", "dsh", "client.ts"), "utf8");
  assert.ok(
    /unarchiveSession\(sessionId: string\)[\s\S]{0,200}?"workspace\/unarchiveSession", \{ request: \{ sessionId \} \}/.test(
      client,
    ),
    "客户端要打到官方端点 workspace/unarchiveSession（请求体只有 sessionId）",
  );
  const controller = readFileSync(join(process.cwd(), "src", "dsh", "controller.ts"), "utf8");
  assert.ok(
    /case "unarchiveSession":/.test(controller) && /private async unarchiveSession\(sessionId: string\)/.test(controller),
    "控制器要有 unarchiveSession 分派与实现",
  );
  assert.ok(
    /archivedSessionIds\.delete\(sessionId\)/.test(controller),
    "恢复后要把它从归档集合退掉（列表立刻回到普通视图），权威值仍由 workspace/follow 流确认",
  );
  assert.ok(
    /\{ type: "unarchiveSessions"; sessionIds: string\[\] \}/.test(ipc),
    "界面要能发批量恢复消息 unarchiveSessions（ipc.ts 的消息联合）",
  );
  assert.ok(
    /case "unarchiveSessions":/.test(controller) &&
      /private async unarchiveSessions\(sessionIds: unknown\)/.test(controller),
    "控制器要有批量恢复分派与实现",
  );

  // 文案：条数必须真的进到确认文案里（中英各一份）
  assert.ok(dictionaryFor("zh").deleteSelectedConfirm(2).includes("2"), "中文确认文案要报出条数");
  assert.ok(dictionaryFor("en").deleteSelectedConfirm(2).includes("2"), "英文确认文案要报出条数");
  assert.ok(dictionaryFor("en").selectedCount(3).includes("3"), "已选数量要报出条数");
}
console.log("sessionList: 多选、批量归档 / 恢复 / 删除与二次确认 ✓");

// ---------- 2c. 真渲染抽屉：复选框的禁用位与工具条的禁用位对上（SSR 静态渲染） ----------
//
// 2b 是源码形状，这一条是**渲染出来的标记**：每行一颗复选框、运行中与当前会话那两颗
// 是禁用的、没有选中项时工具条上两颗动作按钮都不可点（但「全选」可点）。本仓库没有
// jsdom（不为测试引入依赖），所以只渲染静态标记，事件行为靠 2b 与
// `sessionSelection.test.ts` 的纯判据覆盖。
{
  const now = Date.now();
  const markup = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: dictionaryFor("zh") },
      createElement(HistoryPanel, {
        sessions: [
          { id: "plain", title: "PLAIN", updatedAt: now, running: false },
          { id: "busy", title: "BUSY", updatedAt: now, running: true },
          { id: "current", title: "CURRENT", updatedAt: now, running: false },
        ],
        archivedSessions: [{ id: "arch", title: "ARCH", updatedAt: now, running: false }],
        currentId: "current",
        onClose: () => {},
      }),
    ),
  );

  const bodyStart = markup.indexOf('class="drawer-body"');
  assert.ok(bodyStart > 0, "渲染结果里没有抽屉的列表区");
  const body = markup.slice(bodyStart);

  // 默认是**普通形态**：一颗复选框都没有、也没有批量工具条（多选开关点开才长出来）。
  // 多选形态本身是组件内部状态，SSR 点不动它——那边的接线由 2b 的源码断言与预览页实测覆盖。
  assert.strictEqual(
    (body.match(/type="checkbox"/g) ?? []).length,
    0,
    "没开多选时列表里不该有任何复选框（用户 2026-10-15：不是常驻多选）",
  );
  assert.ok(!/drawer-batch/.test(markup), "没开多选时不该有批量工具条");
  assert.ok(
    (body.match(/session-item-main/g) ?? []).length === 3,
    "列表照常渲染三行（当前视图只有 sessions 那份，归档那份不渲染）",
  );

  // 顶部那颗多选开关：未打开时 aria-pressed=false，且排在归档切换左边
  const toggle = /<button[^>]*aria-pressed="false"[^>]*>/.exec(markup);
  assert.ok(toggle, "抽屉顶部要有多选形态开关，未打开时 aria-pressed=false");
  assert.ok(
    markup.indexOf(toggle[0]) < markup.indexOf('title="归档列表"'),
    "多选开关在归档切换按钮左边（用户 2026-10-15 的位置口径）",
  );
}
console.log("sessionList: 抽屉真渲染（默认普通形态：无复选框 / 无工具条 / 有多选开关）✓");

// ---------- 3. 工作区可见性：打开文件夹跟随工作区；没有文件夹保留完整候选（收窄在发帧那一步） ----------
//
// 用户 2026-09-15 / 2026-10-17 的设计口径。判据按**服务端工作区注册表**（会话不在任何
// 工作区记录里 = 未分组），路径比较只做兜底。「没有文件夹」不再在这一层收窄：那一档由
// `visibleForView` 按窗口决定（空态列未分组、有目录列该目录）。
{
  const rows = [
    { sessionId: "own", cwd: "D:/dev/demo-app" },
    { sessionId: "own-late", cwd: "d:\\dev\\Demo-App\\" }, // 大小写/斜杠写法不同
    { sessionId: "other-project", cwd: "D:/dev/other" },
    { sessionId: "ungrouped", cwd: "C:/tmp/scratch" },
    { sessionId: "own-registry", cwd: "D:/somewhere/else" }, // 注册表记账（cwd 不同）
    { sessionId: "no-cwd" },
  ];
  const withFolder = visibleForWorkspace(rows, {
    workspacePath: "d:/dev/demo-app",
    workspaceSessionIds: new Set(["own-registry"]),
    openCwds: [],
  }).map((row) => row.sessionId);
  assert.deepStrictEqual(
    withFolder,
    ["own", "own-late", "own-registry"],
    "打开了文件夹：只显示本工作区的会话（路径兜底 + 注册表记账），未分组与别的项目都不显示",
  );

  // 没有打开文件夹：这一层**只挡没有 cwd 的行**，目录 / 分组收窄留到最后那一层
  // （`visibleForView`：空态列未分组、有目录列该目录——上游先滤会让「刚选一个还没有
  // 已打开域的目录」拿不回该目录里已分组的会话）
  const noFolder = visibleForWorkspace(rows, { openCwds: [] }).map((row) => row.sessionId);
  assert.deepStrictEqual(
    noFolder,
    ["own", "own-late", "other-project", "ungrouped", "own-registry"],
    "没有打开文件夹：全局候选是**完整**的（含注册表记账的会话），收窄在发帧那一步",
  );

  // 「任何已打开域的 cwd」这条兜底属于**打开着文件夹**那一档（恢复窗口时不能因为路径
  // 写法差异把要接回的会话滤掉）；没有文件夹时不再需要它——那一层不收窄
  const folderWithOpenScope = visibleForWorkspace(rows, {
    workspacePath: "d:/dev/demo-app",
    workspaceSessionIds: new Set(["own-registry"]),
    openCwds: ["d:\\dev\\other\\"],
  }).map((row) => row.sessionId);
  assert.ok(
    folderWithOpenScope.includes("other-project"),
    "**任何已打开域**的 cwd 一律放行：恢复窗口时不能因为路径写法差异把要接回的会话滤掉",
  );
  assert.ok(
    !folderWithOpenScope.includes("ungrouped"),
    "打开了文件夹时，既不属于本工作区、也没有被任何窗口打开的会话不可见",
  );
  assert.ok(
    !folderWithOpenScope.includes("no-cwd"),
    "没有 cwd 的会话不显示（服务端建会话时必给 cwd 或 workspaceId）",
  );
}
console.log("sessionList: 工作区可见性（有文件夹 / 无文件夹 / 已打开域兜底）✓");

// ---------- 3a. 发帧那一步按**窗口**收窄：没有文件夹时只看当前会话的 cwd ----------
//
// 用户 2026-10-10 口径：VS Code 没有打开文件夹时，每个会话可以各自选一个工作目录，
// 历史列表必须跟着**这个窗口当前那条会话的 cwd**（两个面板各开一个目录时，各自的历史
// 里不许混进对方的会话）。全局那一份（`visibleForWorkspace` 的结论）保持并集不变——
// 打开会话 / 空壳复用 / running 打底都读它（行为级回归见 `sessionListScope.test.ts`）。
{
  // 行形状取 `this.sessions` 那一份（`SessionSummaryView`：`id` + `cwd`）——`visibleForView`
  // 的「未分组」判据读的就是 `id`
  const rows = [
    { id: "a-1", sessionId: "a-1", cwd: "C:/work/alpha" },
    { id: "a-2", sessionId: "a-2", cwd: "c:\\WORK\\Alpha\\" }, // 同一目录的另一种写法
    { id: "b-1", sessionId: "b-1", cwd: "C:/work/beta" },
    { id: "no-cwd", sessionId: "no-cwd" },
  ];

  // ① 无文件夹 + 窗口有 cwd：只留同一目录（大小写 / 斜杠算同一个）
  assert.deepStrictEqual(
    visibleForView(rows, { folderOpen: false, cwd: "C:/work/ALPHA", groupedSessionIds: new Set() }).map((row) => row.sessionId),
    ["a-1", "a-2"],
    "窗口当前会话在 alpha：历史只许有 alpha 的会话（写法不同也算同一个目录）",
  );

  // ② 无文件夹 + 窗口没有 cwd（还是空态）：只留**未分组**（不属于任何工作区）的行
  //    ——用户 2026-10-17 口径：空会话的历史列未分组下的会话
  assert.deepStrictEqual(
    visibleForView(rows, { folderOpen: false, groupedSessionIds: new Set(["b-1"]) }).map((row) => row.sessionId),
    ["a-1", "a-2", "no-cwd"],
    "空态（没选目录）只列未分组：注册表记账的 b-1 属于某个目录，此刻没有证据说明用户想看它",
  );

  // ③ 打开着文件夹：原样放行 —— 目录跟随 VS Code，所有窗口同一份（旧口径不动）
  assert.deepStrictEqual(
    visibleForView(rows, { folderOpen: true, cwd: "C:/work/beta", groupedSessionIds: new Set(["b-1"]) }).map((row) => row.sessionId),
    ["a-1", "a-2", "b-1", "no-cwd"],
    "打开着文件夹时不做按窗口收窄（folder 的注册表 + cwd 口径在 visibleForWorkspace 里）",
  );

  // ④ 返回的就是入参本身（第 1 档）：调用方不许改它，也不该有人误以为拿到了副本
  assert.strictEqual(
    visibleForView(rows, { folderOpen: true, groupedSessionIds: new Set() }),
    rows,
    "不收窄的那一档直接返回入参（省一次分配；语义是只读视图）",
  );
}
console.log("sessionList: 窗口级收窄（有 cwd 跟随、空态按未分组、folder 放行）✓");

// ---------- 4. 结构不变量：控制器必须走这两个函数，不能自己写过滤 ----------
{
  const controller = readFileSync(join(process.cwd(), "src", "dsh", "controller.ts"), "utf8");
  const refreshStart = controller.indexOf("async refreshSessions(");
  const refresh = controller.slice(refreshStart, controller.indexOf("\n  private ", refreshStart));
  const omitted = refresh.indexOf("!this.isSessionOmitted(item.sessionId)");
  assert.ok(
    omitted >= 0 && refresh.indexOf("visibleSessionRows(items)") > omitted,
    "refreshSessions 必须先按共享判据排除新旧已删记录，再用 visibleSessionRows 过滤子代理",
  );
  assert.ok(
    controller.includes("this.currentWorkspaceViews(allViews)") &&
      controller.includes("return visibleForWorkspaceViews(rows,"),
    "refreshSessions 的工作区可见性必须走共享判据（视图行版 visibleForWorkspaceViews）",
  );
  assert.ok(
    !/return cwd === workspace \|\| openCwds\.includes\(cwd\)/.test(controller),
    "不能再回到「cwd == 当前工作区」的老判据——没有文件夹时它会把未分组会话全滤掉",
  );
  assert.ok(
    !/\.filter\(\(item\) => !item\.origin && !item\.parentSessionId\)/.test(controller),
    "不能再回到「有 parent 就滤掉」的老判据——那会把分支会话一起藏了",
  );
  assert.ok(
    !/lineageDepths/.test(controller),
    "血缘深度已随缩进一起删掉（用户 2026-09-19：分支和普通会话同级）",
  );

  // 发帧那一步按窗口收窄：判据是**这个窗口当前会话的 cwd**（`viewCwd`），
  // 不是 activeViewId 那一个窗口、也不是「本窗口打开过的所有 cwd」的并集。
  const emitStart = controller.indexOf("private emitSessionLists(): void {");
  assert.ok(emitStart > 0, "取不到 emitSessionLists");
  const emitBody = controller.slice(emitStart, controller.indexOf("\n  private viewCwd(", emitStart));
  assert.ok(
    /visibleForView\(this\.sessions, \{ folderOpen: false, cwd: this\.viewCwd\(viewId\), groupedSessionIds \}\)/.test(emitBody),
    "无文件夹时必须按窗口收窄（`visibleForView` + 该窗口的 `viewCwd` + 注册表那份未分组判据）",
  );
  assert.ok(
    /const groupedSessionIds = this\.groupedSessionIds\(\)/.test(emitBody) &&
      /private groupedSessionIds\(\)[^}]*for \(const row of this\.workspaces \?\? \[\]\) \{\s*for \(const id of row\.sessionIds \?\? \[\]\) ids\.add\(id\)/.test(controller) &&
      /visibleForView\(this\.sessions, \{ folderOpen: false, cwd: this\.viewCwd\(viewId\), groupedSessionIds \}\)/.test(emitBody),
    "「未分组」的判据取**全部**工作区注册记录的会话 id（每次发帧现算），并交给 visibleForView",
  );
  assert.ok(
    !/activeViewId/.test(emitBody),
    "收窄判据不许读 activeViewId（那是一个窗口的 cwd，两个面板会拿到同一份列表）",
  );
  assert.ok(
    /vscode\.workspace\.workspaceFolders\?\.\[0\]/.test(emitBody) &&
      /this\.rootPath\(viewId\)/.test(emitBody) &&
      /this\.emitToView\(viewId, \{ type: "sessions", sessions: active \}\)/.test(emitBody),
    "打开着文件夹时按窗口的根发旧列表（单根与旧广播逐字相同；多根时每个窗口跟自己选中的根）",
  );
  assert.ok(
    emitBody.includes("this.emitSessionRows(this.liveViewIds(), bookmarked)") && emitBody.includes("for (const viewId of viewIds)"),
    "按窗口发帧时收件人取活窗口名册（viewOrder ∪ viewSessions ∪ viewKinds），不许漏掉已有窗口",
  );
  assert.ok(
    /this\.sessions = views;/.test(controller),
    "全局 this.sessions 仍是 visibleForWorkspace 的并集（打开 / 空壳复用 / running 打底都读它）",
  );

  // 权威 cwd 账本：从 `session/list` 的**原始行**建（在任何可见性过滤之前），
  // 因为窗口当前会话可能是**子代理会话**——它不在 `this.sessions` 里，cwd 只能靠账本。
  assert.ok(
    /private sessionCwds = new Map<string, string>\(\)/.test(controller) &&
      /cwds\.set\(item\.sessionId, item\.cwd\)/.test(controller),
    "权威 cwd 账本要从 session/list 的原始行整份重建（子代理会话的 cwd 也要记进去）",
  );
  assert.ok(
    /this\.sessionCwds\.clear\(\)/.test(controller),
    "换连接 / 断线收场要清空权威 cwd 账本（生命周期收口，下次列表到达重建）",
  );

  const viewCwdStart = controller.indexOf("private viewCwd(viewId: string)");
  assert.ok(viewCwdStart > 0, "取不到 viewCwd");
  const viewCwdBody = controller.slice(viewCwdStart, controller.indexOf("\n  /**", viewCwdStart + 10));
  assert.ok(
    /this\.viewSessions\.get\(viewId\)/.test(viewCwdBody) &&
      /this\.sessionCwds\.get\(sessionId\)/.test(viewCwdBody),
    "绑了会话就以**那条会话的 cwd** 为准（会话的创建事实，判据读权威账本而不是可见列表）",
  );
  assert.ok(
    /this\.newSessionCwd/.test(viewCwdBody),
    "没绑会话（空态页）才退回用户选定的目录（newSessionCwd）",
  );
  assert.ok(
    !/this\.sessions\b/.test(viewCwdBody),
    "viewCwd 不许读 `this.sessions`——那份是界面该看见的历史，子代理会话不在里面（读它会让子代理页退回跨目录全列）",
  );
  assert.ok(
    !/activeViewId/.test(viewCwdBody) && !/openCwds/.test(viewCwdBody),
    "viewCwd 不许读 activeViewId / openCwds 并集",
  );

  // 换绑 / 退回空态时，列表与空态页那行目录要在同一刻跟着换（否则界面停在旧 cwd 的口径上）
  assert.ok(
    /this\.emitViewScopedState\(\);/.test(controller) &&
      /this\.emitSessionLists\(\);\s*\n\s*this\.emitWorkspaceViews\(\);/m.test(controller),
    "绑定 / 解绑要经 `emitViewScopedState` 同时重发历史列表与按窗口的工作目录",
  );
  assert.ok(
    /private workspaceView\(viewId\?: string\)/.test(controller) &&
      /this\.workspaceView\(viewId\)/.test(controller),
    "空态页那行目录按窗口取（先看该窗口当前会话的 cwd）——与历史列表同一套判据",
  );
}
console.log("sessionList: 控制器与界面都接上了 ✓");

// ---------- 5. @ 提及的「对话候选」也不显示子代理会话（用户 2026-09-22 口径），
//             也不显示还没开始对话的空会话（它们连标题都没有，候选行只能显示会话 id） ----------
//
// 候选 RPC（sessionReferenceResolver/candidates）的行不带 origin、也不带 blank（契约
// SessionReferenceMentionCandidate 只有 sessionId/label/displayTitle/cwd/
// sameWorkspace/createdAt/mention），两种身份只能由客户端维护的 id 集合判断。
// 集合的来源都必须接上，缺一路就有漏网。
{
  const subagentIds = new Set(["sub-a", "sub-b"]);
  const blankIds = new Set(["empty-1"]);
  const candidates = [
    { sessionId: "root" },
    { sessionId: "sub-a" },
    { sessionId: "branch", parentSessionId: "root" }, // 分支照样可见
    { sessionId: "empty-1" },
    { sessionId: "sub-b" },
  ];
  assert.deepStrictEqual(
    visibleSessionCandidates(candidates, subagentIds).map((row) => row.sessionId),
    ["root", "branch", "empty-1"],
    "子代理会话必须从 @ 对话候选里滤掉，分支与普通会话留下",
  );
  assert.deepStrictEqual(
    visibleSessionCandidates(candidates, subagentIds, blankIds).map((row) => row.sessionId),
    ["root", "branch"],
    "还没开始对话的空会话也要从 @ 对话候选里滤掉（它连标题都没有，候选行只能显示会话 id）",
  );
  assert.deepStrictEqual(
    visibleSessionCandidates(candidates, new Set()).length,
    candidates.length,
    "集合为空（比如刚启动还没拉到列表）时一个候选都不能少",
  );

  // 控制器接线：queryFiles 走 visibleSessionCandidates，且两个隐藏集合都传进去
  // （判据取 `queryFiles` 的函数体，不绑某一行的书写形状——它现在住在
  //  `files/sessions` 那一帧的发射点里，见 `controller.queryFiles`）
  const controller = readFileSync(join(process.cwd(), "src", "dsh", "controller.ts"), "utf8");
  const queryFilesStart = controller.indexOf("private async queryFiles(");
  const queryFiles = controller.slice(
    queryFilesStart,
    controller.indexOf("\n  private ", queryFilesStart + 10),
  );
  assert.ok(queryFilesStart > 0, "取不到 queryFiles");
  assert.ok(
    /visibleSessionCandidates\(\s*rows \?\? \[\],\s*this\.subagentSessionIds,\s*this\.blankSessionIds\(\),/.test(
      queryFiles,
    ),
    "queryFiles 必须用 visibleSessionCandidates 过滤 @ 对话候选，并同时传子代理 id 与空会话 id" +
      "（判据在 sessionList.ts 里注释着）",
  );
  assert.ok(
    /item\.origin === "subagent"\)\s*\{[^}]*this\.subagentSessionIds\.add\(item\.sessionId\)/.test(controller),
    "subagentSessionIds 必须由 session/list 原始行的 origin 打底（refreshSessions）",
  );
  assert.ok(
    /this\.subagentSessionIds\.add\(entry\.id\)/.test(controller),
    "subagentSessionIds 必须由子代理目录的并入点（mergeSubagentEntries）实时补充",
  );
  // 历史列表是否还挡空会话是**行为**（不是源码形状）：由 `emptyComposer.test.ts` 的
  // 「空会话进历史列表」一段驱动真控制器断言（空壳在列、有窗口停着的带 occupied 锁，空壳由窗口共享）。
}
console.log("sessionList: @ 对话候选隐藏子代理会话与空会话 ✓");

// ---------- 7. 盘符大写（用户 2026-10-01：空态页工作目录的盘符应为大写） ----------
//
// VS Code 以小写盘符打开文件夹（命令行 `code d:\dev`）时 `fsPath` 原样保留小写，
// 空态页照抄就显示小写。只动开头盘符；路径其余大小写有意义，不碰。
{
  assert.strictEqual(upperDriveLetter("d:\\dev\\demo-app"), "D:\\dev\\demo-app");
  assert.strictEqual(upperDriveLetter("d:/dev/demo-app"), "D:/dev/demo-app");
  assert.strictEqual(upperDriveLetter("D:\\dev"), "D:\\dev", "已是大写时原样");
  assert.strictEqual(
    upperDriveLetter("d:\\Dev\\src"),
    "D:\\Dev\\src",
    "只动盘符，路径其余部分的大小写保留",
  );
  assert.strictEqual(upperDriveLetter("/home/user"), "/home/user", "POSIX 路径原样");
  assert.strictEqual(upperDriveLetter(""), "", "空串原样");
}
console.log("sessionList: 盘符大写 ✓");

// ---------- 8. 删除能力门控与原按钮两击确认 ----------
// 未知 / none 不显示删除入口；local 与 server 共用交互，悬停提示区分删除范围。
// 能力切换、选择集变化与既有锁定（运行中 / 当前会话）都必须让确认失效。
{
  const zh = dictionaryFor("zh");
  const en = dictionaryFor("en");
  const now = Date.now();
  const rows: SessionSummaryView[] = [
    { id: "plain", title: "PLAIN", updatedAt: now, running: false },
    { id: "busy", title: "BUSY", updatedAt: now, running: true },
    { id: "current", title: "CURRENT", updatedAt: now, running: false },
  ];
  const renderWithMode = (deleteMode?: "server" | "local" | "none"): string =>
    renderToStaticMarkup(
      createElement(
        TextsContext.Provider,
        { value: zh },
        createElement(HistoryPanel, {
          sessions: rows,
          archivedSessions: [],
          currentId: "current",
          connected: true,
          deleteMode,
          onClose: () => {},
        }),
      ),
    );
  const countTitle = (markup: string, title: string): number =>
    markup.split(`title="${title}"`).length - 1;

  // 未知与 none：删除入口整个不渲染，归档入口不受影响。
  for (const mode of [undefined, "none"] as const) {
    const markup = renderWithMode(mode);
    assert.strictEqual(countTitle(markup, zh.deleteSession), 0, `删除能力 ${String(mode)} 时不能显示旧版本机删除`);
    assert.strictEqual(
      countTitle(markup, zh.deleteSessionServer),
      0,
      `删除能力 ${String(mode)} 时不能显示官方永久删除`,
    );
    assert.strictEqual(countTitle(markup, zh.archive), 1, "归档入口不受删除能力门控影响");
  }

  // local：保持旧入口文案，且只有未锁定的行有垃圾桶（运行中 / 当前会话仍是 locked）。
  const localMarkup = renderWithMode("local");
  assert.strictEqual(countTitle(localMarkup, zh.deleteSession), 1, "local 只给未锁定的行显示本地删除入口");
  assert.strictEqual(countTitle(localMarkup, zh.deleteSessionServer), 0, "local 不使用官方永久删除文案");

  // server：仅未锁定行显示永久删除入口。
  const serverMarkup = renderWithMode("server");
  assert.strictEqual(
    countTitle(serverMarkup, zh.deleteSessionServer),
    1,
    "server 只给未锁定的行显示永久删除入口（运行中与当前会话保持既有锁定）",
  );
  assert.strictEqual(countTitle(serverMarkup, zh.deleteSession), 0, "server 不显示旧版本机删除文案");

  // 服务端删除入口须说明不可撤销和关联清理。
  assert.ok(zh.deleteSessionServer.includes("无法恢复"), "中文说明必须写明无法恢复");
  assert.ok(zh.deleteSessionServer.includes("子智能体"), "中文说明必须写明关联子智能体会话");
  assert.ok(zh.deleteSessionServer.includes("侧边对话"), "中文说明必须写明关联侧边对话");
  assert.ok(zh.deleteSessionServer.includes("定时任务"), "中文说明必须写明绑定的定时任务");
  assert.ok(/cannot be undone/i.test(en.deleteSessionServer), "英文说明必须写明无法撤销");
  assert.ok(/subagent/i.test(en.deleteSessionServer), "英文说明必须写明关联子智能体会话");
  assert.ok(/side conversations/i.test(en.deleteSessionServer), "英文说明必须写明关联侧边对话");
  assert.ok(/scheduled tasks/i.test(en.deleteSessionServer), "英文说明必须写明绑定的定时任务");

  // 证明 App 把能力投影接到抽屉上。
  const app = readFileSync(join(process.cwd(), "src", "webview", "App.tsx"), "utf8");
  assert.ok(
    /<HistoryPanel[\s\S]{0,300}?deleteMode=\{state\.sessionDelete\}/.test(app),
    "App 必须把 ChatState.sessionDelete 作为 deleteMode 交给 HistoryPanel",
  );
}
console.log("sessionList: 删除能力门控、锁定保护与双语永久删除文案 ✓");

// ---------- 8a. jsdom 交互：single / batch / local / 能力切换清空确认 ----------
{
  const require = createRequire(import.meta.url);
  const { JSDOM } = require("jsdom") as typeof import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://history-delete.test.invalid/",
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.HTMLElement = dom.window.HTMLElement;
  globals.Element = dom.window.Element;
  globals.Node = dom.window.Node;
  globals.Event = dom.window.Event;
  globals.MouseEvent = dom.window.MouseEvent;
  globals.MessageEvent = dom.window.MessageEvent;
  globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const frames: { type?: string; sessionId?: string }[] = [];
  globals.acquireVsCodeApi = () => ({
    postMessage(frame: unknown) {
      frames.push(frame as { type?: string; sessionId?: string });
    },
    setState() {},
  });
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { act } = React;
  const zh = dictionaryFor("zh");
  const rows: SessionSummaryView[] = [
    { id: "plain", title: "PLAIN", updatedAt: Date.now(), running: false },
    { id: "second", title: "SECOND", updatedAt: Date.now(), running: false },
  ];
  const byTitle = (container: HTMLElement, title: string): HTMLButtonElement | undefined =>
    [...container.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.title === title);
  const harness = () => {
    const container = dom.window.document.createElement("div");
    dom.window.document.body.appendChild(container);
    const root = createRoot(container);
    const mount = (deleteMode: "server" | "local" | "none", sessions = rows): void => {
      act(() => {
        root.render(
          createElement(
            TextsContext.Provider,
            { value: zh },
            createElement(HistoryPanel, {
              sessions,
              archivedSessions: [],
              connected: true,
              deleteMode,
              onClose: () => {},
            }),
          ),
        );
      });
    };
    const dispose = (): void => {
      act(() => root.unmount());
      container.remove();
    };
    return { container, mount, dispose };
  };
  const postedDeletes = () => frames.filter((frame) => frame.type === "deleteSession");

  for (const mode of ["server", "local"] as const) {
    frames.length = 0;
    const h = harness();
    h.mount(mode);
    const title = mode === "server" ? zh.deleteSessionServer : zh.deleteSession;
    const single = byTitle(h.container, title)!;
    act(() => single.click());
    assert.strictEqual(h.container.querySelector('[role="alertdialog"]'), null);
    assert.ok(single.classList.contains("is-danger"), `${mode} 首次点击只标红原按钮`);
    assert.strictEqual(h.container.querySelector(".session-item-delete-hint")?.textContent, zh.deleteSessionConfirm);
    assert.deepStrictEqual(postedDeletes(), []);
    act(() => single.click());
    assert.deepStrictEqual(postedDeletes(), [{ type: "deleteSession", sessionId: "plain" }]);
    assert.strictEqual(single.title, title, "确认后恢复原提示");

    frames.length = 0;
    act(() => byTitle(h.container, zh.multiSelect)!.click());
    const rowMain = (title: string): HTMLButtonElement =>
      [...h.container.querySelectorAll<HTMLButtonElement>(".session-item-main")].find((button) =>
        button.textContent?.includes(title),
      )!;
    const batch = h.container.querySelector<HTMLButtonElement>(".drawer-batch-delete")!;
    const count = () => h.container.querySelector(".drawer-batch-count")?.textContent;
    act(() => rowMain("PLAIN").click());
    assert.strictEqual(batch.title, title);
    act(() => batch.click());
    assert.strictEqual(h.container.querySelector('[role="alertdialog"]'), null);
    assert.ok(batch.classList.contains("is-danger"));
    assert.strictEqual(count(), zh.deleteSelectedConfirm(1));
    act(() => rowMain("SECOND").click());
    assert.ok(!batch.classList.contains("is-danger"), "选择集变化后旧确认必须作废");
    act(() => batch.click());
    assert.strictEqual(count(), zh.deleteSelectedConfirm(2));
    assert.deepStrictEqual(postedDeletes(), [], "目标改变后必须重新确认");
    act(() => batch.click());
    assert.deepStrictEqual(
      postedDeletes().sort((a, b) => (a.sessionId ?? "").localeCompare(b.sessionId ?? "")),
      [
        { type: "deleteSession", sessionId: "plain" },
        { type: "deleteSession", sessionId: "second" },
      ],
      "批量确认后逐条发送选中会话的 deleteSession",
    );
    assert.ok(batch.disabled, "批量删除后清空选择");
    h.dispose();
  }

  // 目标重新可选或切换删除方式后，下一次点击仍须从第一步开始。
  {
    frames.length = 0;
    const h = harness();
    h.mount("server");
    act(() => byTitle(h.container, zh.deleteSessionServer)!.click());
    h.mount("server", rows.map(row => ({ ...row, running: true })));
    h.mount("server");
    assert.strictEqual(byTitle(h.container, zh.deleteSessionConfirm), undefined);
    act(() => byTitle(h.container, zh.deleteSessionServer)!.click());
    h.mount("local");
    act(() => byTitle(h.container, zh.deleteSession)!.click());
    assert.ok(byTitle(h.container, zh.deleteSessionConfirm));
    h.mount("none");
    assert.strictEqual(byTitle(h.container, zh.deleteSessionConfirm), undefined);
    assert.deepStrictEqual(postedDeletes(), []);
    h.dispose();
  }
}
console.log("sessionList: 官方与本机共用原按钮两击删除（单条 / 批量 / 目标锁定 / 能力切换）✓");

console.log("\nsessionList: all assertions passed");
