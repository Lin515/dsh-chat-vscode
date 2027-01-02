/**
 * 工作区管理抽屉的离线回归。
 *
 * 1. 纯逻辑：路径规范化、根目录范围（单根 / 多根 / 无根，远端仍筛选）、落点解析、
 *    草稿运算、基线指纹与请求标识，以及通过编辑状态机驱动的宿主事件序列；
 * 2. 真实 React DOM（jsdom）：单根直达编辑与同根多 ID 选择、未注册根预填新建、
 *    多根 / 无根列表与搜索边界、远端只禁用本机操作、根集合变化不串草稿、冲突与
 *    越界 initialId、保存 / 取消 / 关闭 / ESC、目录菜单与失败回执；
 * 3. 词典：工作区入口与管理抽屉的中英文文案，且不再出现范围切换。
 *
 * 运行：npm test。
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DirectoryOption, WorkspaceView } from "../src/shared/chat";
import type {
  ManagedWorkspace,
  WorkspaceManagement,
  WorkspaceOperation,
  WorkspaceRequest,
  WorkspaceResult,
} from "../src/shared/workspaceManagement";
import { WorkspacePanel } from "../src/webview/components/WorkspacePanel";
import {
  canCompleteWorkspaceFolders,
  createWorkspacePanelState,
  isBlockingWorkspaceProblem,
  readWorkspacePanel,
  stepWorkspacePanel,
  type WorkspacePanelEvent,
  type WorkspaceRequestIntent,
} from "../src/webview/components/workspacePanelState";
import { dispatchEscape } from "../src/webview/escapeOwner";
import { TextsContext, dictionaryFor } from "../src/webview/texts";
import {
  addWorkspaceFolders,
  createWorkspaceDraft,
  draftFromWorkspace,
  isVscodeRootFolder,
  isWorkspaceFolderUnavailable,
  missingWorkspaceRoots,
  nextWorkspaceRequestId,
  normalizeWorkspacePath,
  removeWorkspaceFolder,
  sameFolderList,
  sameWorkspacePath,
  setWorkspaceMainFolder,
  uniqueWorkspaceFolders,
  workspaceAdditionalCount,
  workspaceDraftDirty,
  workspaceFailureTextKey,
  workspaceFingerprint,
  workspaceFolderCount,
  workspaceFoldersSignature,
  workspaceInScope,
  workspaceListRows,
  workspacePanelLanding,
  workspaceProblemTextKey,
  workspaceRootMode,
  workspaceRootsSignature,
  workspaceSaveOperation,
  type WorkspaceDraft,
  type WorkspaceListRow,
} from "../src/webview/workspaceEditor";

const ALPHA = "/work/alpha";
const SHARED = "/work/shared";
const BETA = "/work/beta";
const GAMMA = "/work/gamma";
const NEW_ROOT = "/work/new-root";

const ROOT_ALPHA: DirectoryOption = { path: ALPHA, name: "alpha" };
const ROOT_BETA: DirectoryOption = { path: BETA, name: "beta" };
const ROOT_NEW: DirectoryOption = { path: NEW_ROOT, name: "new-root" };
const ROOTS: DirectoryOption[] = [ROOT_ALPHA, ROOT_NEW];
const BETA_ROOTS: DirectoryOption[] = [ROOT_ALPHA, ROOT_BETA];
const SINGLE_ROOT: DirectoryOption[] = [ROOT_ALPHA];

function item(overrides: Partial<ManagedWorkspace> = {}): ManagedWorkspace {
  return {
    workspaceId: "ws-alpha",
    title: "Alpha One",
    path: ALPHA,
    sessionCount: 3,
    folders: [ALPHA, SHARED],
    ...overrides,
  };
}

function management(overrides: Partial<WorkspaceManagement> = {}): WorkspaceManagement {
  return {
    generation: 7,
    local: true,
    currentId: "ws-alpha",
    items: [
      item(),
      item({ workspaceId: "ws-alpha-two", title: "Alpha Two", sessionCount: 1, folders: [ALPHA] }),
      item({ workspaceId: "ws-beta", title: "Beta", path: BETA, folders: [BETA], sessionCount: 5 }),
      item({ workspaceId: "ws-gamma", title: "Gamma", path: GAMMA, folders: [GAMMA], sessionCount: 0 }),
    ],
    ...overrides,
  };
}

function workspaceView(
  mg: WorkspaceManagement = management(),
  extra: Partial<WorkspaceView> = {},
): WorkspaceView {
  return { path: ALPHA, locked: false, roots: ROOTS, ...extra, management: mg };
}

function rowIds(rows: WorkspaceListRow[]): string[] {
  return rows.map((row) => (row.kind === "workspace" ? row.workspace.workspaceId : `root:${row.path}`));
}

// ---------- 1. 词典：入口与抽屉的中英文文案（不再有范围切换） ----------

const zh = dictionaryFor("zh");
const en = dictionaryFor("en");
{
  assert.strictEqual(zh.workspaceManage, "工作区管理");
  assert.ok(en.workspaceManage.length > 0);
  assert.ok(zh.workspaceManageCurrent.includes("管理当前工作区"));
  assert.ok(en.workspaceManageCurrent.includes("Manage current workspace"));
  assert.ok(zh.workspaceName.includes("工作区名称"));
  assert.ok(zh.workspaceMainFolder.includes("主目录"));
  assert.ok(zh.workspaceAdditionalCount(2).includes("2 个附加目录"));
  assert.ok(en.workspaceAdditionalCount(2).includes("2 additional folders"));
  assert.ok(en.workspaceAdditionalCount(1).includes("1 additional folder"));
  assert.ok(zh.workspaceAddVscodeRoot(SHARED).includes(SHARED));
  assert.ok(zh.workspaceAddVscodeRoot(SHARED).includes("VS Code"));
  assert.ok(en.workspaceAddVscodeRoot(SHARED).includes(SHARED));
  assert.ok(en.workspaceAddVscodeRoot(SHARED).includes("VS Code"));
  assert.match(zh.workspaceAddVscodeRoot(SHARED), /保存后.*×.*撤回/);
  assert.match(en.workspaceAddVscodeRoot(SHARED), /on save.*×.*undo/);
  for (const texts of [zh, en]) {
    assert.ok(texts.workspaceUndoVscodeRoot(SHARED).includes(SHARED));
    assert.ok(texts.workspaceUndoVscodeRoot(SHARED).includes("DSH"));
  }
  assert.ok(zh.workspaceFolderCount(1).includes("1 个目录"));
  assert.ok(en.workspaceSessionCount(2).includes("2 sessions"));
  assert.ok(zh.workspaceCurrentScopeEmpty.length > 0);
  assert.ok(en.workspaceCurrentScopeEmpty.length > 0);
  assert.strictEqual(workspaceFailureTextKey("partial"), "workspaceErrPartial");
  assert.strictEqual(workspaceProblemTextKey("conflict"), "workspaceConflictChanged");
  assert.strictEqual(workspaceProblemTextKey("removed"), "workspaceConflictRemoved");

  const markup = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: en },
      createElement(WorkspacePanel, { workspace: workspaceView(), onClose: () => {} }),
    ),
  );
  assert.ok(markup.includes("Workspace management"));
  assert.ok(markup.includes("Not registered"));
  assert.ok(!markup.includes("Workspace scope"));
  assert.ok(!markup.includes("Current VS Code"));
  assert.ok(!markup.includes("All DSH"));
  assert.ok(!markup.includes("ws-scope"));
  assert.ok(markup.includes('role="dialog"'));

  // 单根直达编辑：英文标题，且没有返回列表按钮。
  const singleMarkup = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: en },
      createElement(WorkspacePanel, {
        workspace: workspaceView(management(), { roots: SINGLE_ROOT }),
        initialId: "ws-alpha",
        onClose: () => {},
      }),
    ),
  );
  assert.ok(singleMarkup.includes("Edit workspace"));
  assert.ok(singleMarkup.includes("Alpha One"));
  assert.ok(!singleMarkup.includes("Back to workspaces"));
  assert.ok(!singleMarkup.includes("Workspace scope"));
  assert.ok(singleMarkup.includes(`aria-label="${en.workspaceAddVscodeRoot(SHARED)}"`));
}

// ---------- 2. 路径、根目录范围与列表行 ----------

{
  assert.strictEqual(normalizeWorkspacePath("C:\\Work\\Alpha\\"), "c:/work/alpha");
  assert.ok(sameWorkspacePath("C:\\Work\\Alpha\\", "c:/work/alpha"));
  assert.ok(sameWorkspacePath("\\\\Server\\Share\\Dir\\", "//server/share/dir"));
  assert.ok(!sameWorkspacePath("/work/Alpha", "/work/alpha"), "POSIX 路径保持大小写敏感");
  assert.ok(sameWorkspacePath("/work//alpha/", "/work/alpha"));
  assert.ok(!sameWorkspacePath("/work/a\\b", "/work/a/b"));
  assert.ok(!sameWorkspacePath("/work/alpha", "/work/alpha2"));

  assert.strictEqual(workspaceRootMode(undefined), "all");
  assert.strictEqual(workspaceRootMode([]), "all");
  assert.strictEqual(workspaceRootMode(SINGLE_ROOT), "single");
  assert.strictEqual(workspaceRootMode(ROOTS), "multi");

  // 只按主目录匹配，不看附加目录；无根时全部 DSH 都在范围内。
  assert.ok(workspaceInScope(item(), SINGLE_ROOT));
  assert.ok(!workspaceInScope(item({ path: BETA, folders: [ALPHA] }), SINGLE_ROOT), "附加目录命中不算在范围内");
  assert.ok(workspaceInScope(item({ path: BETA }), []), "无根时全部在范围内");
  assert.ok(workspaceInScope(item({ path: GAMMA }), ROOTS) === false);
  assert.ok(workspaceInScope(item({ path: "C:\\Work\\Alpha" }), [{ path: "c:/work/alpha", name: "alpha" }]));

  assert.strictEqual(
    workspaceRootsSignature([ROOT_ALPHA, ROOT_NEW]),
    workspaceRootsSignature([{ ...ROOT_NEW }, { ...ROOT_ALPHA, path: `${ALPHA}/` }]),
    "根集合签名与顺序、重复项、分隔符无关",
  );
  assert.strictEqual(workspaceRootsSignature([ROOT_ALPHA, ROOT_ALPHA]), workspaceRootsSignature([ROOT_ALPHA]));
  assert.notStrictEqual(workspaceRootsSignature(SINGLE_ROOT), workspaceRootsSignature(ROOTS));
  assert.strictEqual(workspaceRootsSignature(undefined), workspaceRootsSignature([]));
}

{
  const mg = management();
  // 多根：只列主目录对应根目录的工作区，再列本机未注册根；同路径多 ID 全部保留。
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, ROOTS, "")), [
    "ws-alpha",
    "ws-alpha-two",
    "root:/work/new-root",
  ]);
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, BETA_ROOTS, "")), [
    "ws-alpha",
    "ws-alpha-two",
    "ws-beta",
  ]);
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, SINGLE_ROOT, "")), ["ws-alpha", "ws-alpha-two"]);
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, [ROOT_NEW, ROOT_NEW], "")), ["root:/work/new-root"]);

  // 搜索只在根范围内生效，不改变「根是否已注册」的判定。
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, ROOTS, "shared")), ["ws-alpha"]);
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, ROOTS, "alpha")), ["ws-alpha", "ws-alpha-two"]);
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, ROOTS, "new-root")), ["root:/work/new-root"]);
  assert.deepStrictEqual(workspaceListRows(mg, ROOTS, "beta"), [], "根外工作区不能通过搜索进入");
  assert.deepStrictEqual(workspaceListRows(mg, ROOTS, "no-such"), []);

  // 无根：列全部 DSH，不列未注册根。
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, [], "")), [
    "ws-alpha",
    "ws-alpha-two",
    "ws-beta",
    "ws-gamma",
  ]);
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, undefined, "")), [
    "ws-alpha",
    "ws-alpha-two",
    "ws-beta",
    "ws-gamma",
  ]);
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, [], "beta")), ["ws-beta"]);

  // local=false 仍按根筛选，只是不列本机未注册根。
  const remote = management({ local: false });
  assert.deepStrictEqual(rowIds(workspaceListRows(remote, ROOTS, "")), ["ws-alpha", "ws-alpha-two"]);
  assert.deepStrictEqual(rowIds(workspaceListRows(remote, SINGLE_ROOT, "")), ["ws-alpha", "ws-alpha-two"]);
  assert.deepStrictEqual(rowIds(workspaceListRows(remote, [ROOT_NEW], "")), []);
  assert.deepStrictEqual(rowIds(workspaceListRows(remote, [], "")), [
    "ws-alpha",
    "ws-alpha-two",
    "ws-beta",
    "ws-gamma",
  ]);

  // 附加目录命中不算根注册：主目录在根外的工作区既不出现，也不占用该根。
  const folderOnly = management({
    items: [item({ workspaceId: "ws-elsewhere", path: BETA, folders: [ALPHA] })],
  });
  assert.deepStrictEqual(rowIds(workspaceListRows(folderOnly, SINGLE_ROOT, "")), ["root:/work/alpha"]);

  // 根目录导入：规范化比较，已加入的不再出现。
  assert.deepStrictEqual(
    missingWorkspaceRoots([`${ALPHA}/`], ROOTS).map((root) => root.path),
    [NEW_ROOT],
  );
  assert.deepStrictEqual(missingWorkspaceRoots([ALPHA, NEW_ROOT], ROOTS), []);
  assert.ok(isVscodeRootFolder(ALPHA, ROOTS));
  assert.ok(isVscodeRootFolder(`${ALPHA}/`, [ROOT_ALPHA]));
  assert.ok(!isVscodeRootFolder(SHARED, ROOTS));
  assert.ok(!isVscodeRootFolder(SHARED, undefined));
  assert.ok(isWorkspaceFolderUnavailable([`${SHARED}/`], SHARED));
  assert.ok(!isWorkspaceFolderUnavailable([ALPHA], SHARED));
}

// ---------- 2b. 落点解析：单根直达、同根多 ID、未注册根、远端与越界 ----------

{
  const mg = management();

  // 单根：显式有效 initialId 优先于 currentId。
  let landing = workspacePanelLanding(mg, SINGLE_ROOT, "ws-alpha-two");
  assert.strictEqual(landing.view, "edit");
  assert.strictEqual(landing.origin, "direct");
  assert.strictEqual(landing.base?.workspaceId, "ws-alpha-two");
  assert.deepStrictEqual(
    landing.draft,
    draftFromWorkspace(mg.items.find((entry) => entry.workspaceId === "ws-alpha-two")!),
  );

  // 单根：没有 initialId 时 currentId 优先于同根多 ID 的歧义。
  landing = workspacePanelLanding(mg, SINGLE_ROOT);
  assert.strictEqual(landing.view, "edit");
  assert.strictEqual(landing.base?.workspaceId, "ws-alpha");

  // 单根：根外 initialId 不能越界直达；当前 ID 仍在根内时用它。
  landing = workspacePanelLanding(mg, SINGLE_ROOT, "ws-beta");
  assert.strictEqual(landing.base?.workspaceId, "ws-alpha");

  // 单根：currentId 指向根外、同根多 ID → 只让选该根 ID，不猜。
  landing = workspacePanelLanding(management({ currentId: "ws-beta" }), SINGLE_ROOT);
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.base, undefined);
  assert.deepStrictEqual(landing.draft, { title: "", folders: [] });
  assert.strictEqual(landing.listNotice, null);

  // 单根：currentId 根外但同根唯一匹配 → 可直达该唯一匹配。
  const singleMatch = management({
    currentId: "ws-beta",
    items: [item(), item({ workspaceId: "ws-beta", title: "Beta", path: BETA, folders: [BETA] })],
  });
  landing = workspacePanelLanding(singleMatch, SINGLE_ROOT);
  assert.strictEqual(landing.base?.workspaceId, "ws-alpha");

  // 单根：无 currentId 且唯一匹配 → 直达；多匹配 → 只列该根的选择页。
  landing = workspacePanelLanding(
    management({
      currentId: undefined,
      items: [item(), item({ workspaceId: "ws-beta", title: "Beta", path: BETA, folders: [BETA] })],
    }),
    SINGLE_ROOT,
  );
  assert.strictEqual(landing.base?.workspaceId, "ws-alpha");
  landing = workspacePanelLanding(management({ currentId: undefined }), SINGLE_ROOT);
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.origin, "list");
  assert.strictEqual(landing.base, undefined);
  assert.strictEqual(landing.listNotice, null);

  // 选择页上的缺失 initialId 仍提示找不到，不进入编辑。
  landing = workspacePanelLanding(management({ currentId: undefined }), SINGLE_ROOT, "ws-gone");
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.listNotice, "missing");

  // 单根：本机未注册根 → 直达预填新建草稿（不写库）。
  landing = workspacePanelLanding(mg, [ROOT_NEW]);
  assert.strictEqual(landing.view, "edit");
  assert.strictEqual(landing.origin, "list");
  assert.strictEqual(landing.base, undefined);
  assert.deepStrictEqual(landing.draft, { title: "new-root", folders: [NEW_ROOT] });
  assert.strictEqual(landing.listNotice, null);
  landing = workspacePanelLanding(management({ currentId: "ws-beta" }), [ROOT_NEW], "ws-beta");
  assert.deepStrictEqual(landing.draft, { title: "new-root", folders: [NEW_ROOT] }, "根外 ID 不覆盖未注册根的预填草稿");

  // 单根远端未匹配 → 只停在列表提示，不建草稿。
  landing = workspacePanelLanding(management({ local: false }), [ROOT_NEW]);
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.base, undefined);
  assert.deepStrictEqual(landing.draft, { title: "", folders: [] });
  // 远端单根已有匹配：仍可直达编辑 / 同根多 ID 选择。
  landing = workspacePanelLanding(management({ local: false }), SINGLE_ROOT);
  assert.strictEqual(landing.base?.workspaceId, "ws-alpha");
  landing = workspacePanelLanding(management({ local: false, currentId: undefined }), SINGLE_ROOT);
  assert.strictEqual(landing.view, "list");

  // 多根：默认列表，即使 currentId 或唯一匹配也不自动编辑。
  landing = workspacePanelLanding(
    management({
      currentId: undefined,
      items: [item(), item({ workspaceId: "ws-beta", title: "Beta", path: BETA, folders: [BETA] })],
    }),
    ROOTS,
  );
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.base, undefined);
  landing = workspacePanelLanding(mg, ROOTS);
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.base, undefined);
  assert.strictEqual(landing.listNotice, null);

  // 多根：目录详情带来的显式有效 ID 继续直达；越界 ID 不进入编辑也不误报已删除。
  landing = workspacePanelLanding(mg, BETA_ROOTS, "ws-beta");
  assert.strictEqual(landing.view, "edit");
  assert.strictEqual(landing.origin, "direct");
  assert.strictEqual(landing.base?.workspaceId, "ws-beta");
  landing = workspacePanelLanding(mg, ROOTS, "ws-beta");
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.base, undefined);
  assert.strictEqual(landing.listNotice, null);
  landing = workspacePanelLanding(mg, ROOTS, "ws-gone");
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.listNotice, "missing");

  // 远端多根同样按根筛选：根外显式 ID 被忽略，根内显式 ID 可直达。
  landing = workspacePanelLanding(management({ local: false }), ROOTS, "ws-beta");
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.base, undefined);
  landing = workspacePanelLanding(management({ local: false }), ROOTS, "ws-alpha");
  assert.strictEqual(landing.view, "edit");
  assert.strictEqual(landing.base?.workspaceId, "ws-alpha");

  // 无根：默认列全部 DSH（即使只有一项或已有 currentId）；显式有效 ID 直达。
  landing = workspacePanelLanding(mg, []);
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.base, undefined);
  assert.strictEqual(landing.listNotice, null);
  landing = workspacePanelLanding(mg, undefined);
  assert.strictEqual(landing.view, "list");
  landing = workspacePanelLanding(mg, [], "ws-beta");
  assert.strictEqual(landing.view, "edit");
  assert.strictEqual(landing.origin, "direct");
  assert.strictEqual(landing.base?.workspaceId, "ws-beta");
  landing = workspacePanelLanding(mg, [], "ws-gone");
  assert.strictEqual(landing.view, "list");
  assert.strictEqual(landing.listNotice, "missing");

  landing = workspacePanelLanding(undefined, SINGLE_ROOT, "ws-alpha");
  assert.strictEqual(landing.view, "list");
  assert.deepStrictEqual(landing.draft, { title: "", folders: [] });
}

// ---------- 3. 草稿运算与保存基线 ----------

{
  const base = item();
  const clean = draftFromWorkspace(base);
  assert.strictEqual(workspaceDraftDirty(base, clean), false);
  assert.strictEqual(workspaceDraftDirty(base, { ...clean, title: "Alpha Renamed" }), true);
  assert.strictEqual(workspaceDraftDirty(base, { ...clean, folders: [SHARED, ALPHA] }), true);
  assert.strictEqual(workspaceDraftDirty(base, { ...clean, folders: [`${ALPHA}/`, SHARED] }), false);
  assert.strictEqual(workspaceDraftDirty(undefined, { title: "", folders: [] }), false);
  assert.strictEqual(workspaceDraftDirty(undefined, { title: "New", folders: [] }), true);
  assert.strictEqual(workspaceDraftDirty(undefined, { title: "", folders: [ALPHA] }), true);
  // 宿主尚未送达完整目录列表：不能拿主目录当完整列表写回，但也不因此显示「已改目录」。
  const partial = item({ folders: undefined });
  assert.strictEqual(workspaceDraftDirty(partial, draftFromWorkspace(partial)), false);
  assert.deepStrictEqual(draftFromWorkspace(partial), { title: "Alpha One", folders: [ALPHA] });
  assert.strictEqual(workspaceFolderCount(partial), 1);
  assert.strictEqual(workspaceAdditionalCount(item()), 1);
  assert.strictEqual(workspaceFolderCount(item({ folders: [ALPHA, SHARED, BETA] })), 3);

  assert.deepStrictEqual(setWorkspaceMainFolder([ALPHA, SHARED, BETA], SHARED), [
    SHARED,
    ALPHA,
    BETA,
  ]);
  assert.deepStrictEqual(setWorkspaceMainFolder([ALPHA, SHARED], ALPHA), [ALPHA, SHARED]);
  assert.deepStrictEqual(setWorkspaceMainFolder([ALPHA], "/nope"), [ALPHA]);
  assert.deepStrictEqual(removeWorkspaceFolder([ALPHA, SHARED], SHARED), [ALPHA]);
  assert.deepStrictEqual(removeWorkspaceFolder([ALPHA], ALPHA), [ALPHA], "只剩一个时移除无效");
  assert.deepStrictEqual(removeWorkspaceFolder([ALPHA, SHARED], "/nope"), [ALPHA, SHARED]);
  assert.deepStrictEqual(addWorkspaceFolders([ALPHA], [`${ALPHA}/`, SHARED, SHARED]), [
    ALPHA,
    SHARED,
  ]);
  assert.deepStrictEqual(
    addWorkspaceFolders(["C:\\Work\\Alpha"], ["c:/work/alpha/", "D:\\New"]),
    ["C:\\Work\\Alpha", "D:\\New"],
    "Windows 盘符路径按大小写不敏感去重，保留首次拼写",
  );
  assert.deepStrictEqual(uniqueWorkspaceFolders(["", ALPHA, `${ALPHA}/`]), [ALPHA]);
  assert.ok(sameFolderList([`${ALPHA}/`, SHARED], [ALPHA, SHARED]));
  assert.ok(!sameFolderList([SHARED, ALPHA], [ALPHA, SHARED]));
  assert.strictEqual(
    workspaceFoldersSignature([ALPHA, SHARED]),
    workspaceFoldersSignature([`${ALPHA}/`, SHARED]),
  );

  assert.strictEqual(
    workspaceFingerprint(item({ sessionCount: 99 })),
    workspaceFingerprint(item()),
    "会话数变化不算基线冲突",
  );
  assert.notStrictEqual(
    workspaceFingerprint(item({ title: "Other" })),
    workspaceFingerprint(item()),
  );
  assert.notStrictEqual(
    workspaceFingerprint(item({ folders: [SHARED, ALPHA] })),
    workspaceFingerprint(item()),
  );

  const saved = workspaceSaveOperation(base, { title: "  New Name  ", folders: [SHARED, ALPHA] });
  assert.deepStrictEqual(saved, {
    kind: "save",
    base,
    title: "New Name",
    folders: [SHARED, ALPHA],
  });
  const created = workspaceSaveOperation(undefined, { title: " New ", folders: [ALPHA] });
  assert.deepStrictEqual(created, { kind: "save", title: "New", folders: [ALPHA] });
  assert.ok(!("base" in created), "新建不带 base");
  const withVscodeRoots = workspaceSaveOperation(
    base,
    { title: "New Name", folders: [SHARED, ALPHA] },
    [ALPHA, "/work/removed"],
  );
  assert.deepStrictEqual(withVscodeRoots.vscodeRoots, [ALPHA], "只回传仍在草稿里的已确认目录");
  const withoutVscodeRoots = workspaceSaveOperation(
    base,
    { title: "New Name", folders: [SHARED, ALPHA] },
    ["/work/removed"],
  );
  assert.ok(!("vscodeRoots" in withoutVscodeRoots), "没有确认目录时不发送该字段");

  const ids = new Set<string>();
  for (let index = 0; index < 200; index += 1) ids.add(nextWorkspaceRequestId(7));
  assert.strictEqual(ids.size, 200, "requestId 必须唯一");
  assert.ok([...ids].every((id) => id.includes("-7-")));

  const create = createWorkspaceDraft({ path: ALPHA });
  assert.deepStrictEqual(create, { title: "", folders: [ALPHA] });
  assert.deepStrictEqual(createWorkspaceDraft(), { title: "", folders: [] });
}

// ---------- 3b. 阻断态与缺环境补全判据 ----------

{
  assert.ok(isBlockingWorkspaceProblem("conflict"));
  assert.ok(isBlockingWorkspaceProblem("removed"));
  assert.ok(isBlockingWorkspaceProblem("stale"));
  for (const ordinary of ["partial", "unavailable", "invalid", "denied", "failed", "exists", null, undefined] as const) {
    assert.ok(!isBlockingWorkspaceProblem(ordinary), `${String(ordinary)} 不是阻断态`);
  }

  const missingEnvironment = item({ folders: undefined, environmentId: undefined });
  const arrived = item({ environmentId: "env-alpha", folders: [ALPHA, SHARED] });
  assert.ok(
    canCompleteWorkspaceFolders(missingEnvironment, arrived),
    "原来缺环境、身份兼容且服务端标题未变时可以补全",
  );
  assert.ok(
    !canCompleteWorkspaceFolders(missingEnvironment, { ...arrived, title: "Server Changed" }),
    "服务端标题已变是真实并发，不补全",
  );
  assert.ok(
    !canCompleteWorkspaceFolders(missingEnvironment, { ...arrived, path: BETA }),
    "目录身份不兼容，不补全",
  );
  assert.ok(
    !canCompleteWorkspaceFolders(missingEnvironment, { ...arrived, folders: undefined }),
    "环境仍未到齐，不补全",
  );
  assert.ok(
    !canCompleteWorkspaceFolders(item({ environmentId: "env-1" }), item({ environmentId: "env-2" })),
    "已有环境换 ID 不补全",
  );
  const envWithoutFolders = item({ environmentId: "env-1", folders: undefined });
  const envArrived = item({ environmentId: "env-1", folders: [ALPHA, SHARED] });
  assert.ok(
    canCompleteWorkspaceFolders(envWithoutFolders, envArrived),
    "原基线有 environmentId 但缺 folders，同 ID 的环境增量可以补全",
  );
  assert.ok(
    !canCompleteWorkspaceFolders(envWithoutFolders, { ...envArrived, environmentId: "env-2" }),
    "原基线有 environmentId 但缺 folders，换 ID 不补全",
  );
  assert.ok(
    canCompleteWorkspaceFolders(missingEnvironment, { ...arrived, path: `${ALPHA}/` }),
    "主目录允许同一目录的不同规范化拼写",
  );
  assert.ok(
    !canCompleteWorkspaceFolders(item(), arrived),
    "完整基线不因环境增量重置",
  );
}

// ---------- 3c. 纯编辑状态机：用与 React 适配器相同的事件 / 状态接口驱动 ----------

function editorMachine(snapshot = workspaceView(), initialId = "ws-alpha") {
  let state = createWorkspacePanelState(snapshot, initialId);
  let sequence = 0;
  function step(event: WorkspacePanelEvent) {
    const next = stepWorkspacePanel(state, event);
    state = next.state;
    return next;
  }
  function request(intent: WorkspaceRequestIntent) {
    return step({ type: "request", intent, requestId: `request-${++sequence}` }).request;
  }
  function send(intent: WorkspaceRequestIntent) {
    const sent = request(intent);
    assert.ok(sent, `预期发送 ${intent.kind}`);
    return sent;
  }
  return {
    step, request, send,
    read: () => readWorkspacePanel(state),
    view: () => snapshot,
    observe(next: WorkspaceView, result?: WorkspaceResult) {
      snapshot = next;
      return step({ type: "observe", snapshot, result });
    },
    settle(sent: WorkspaceRequest, fields?: Omit<WorkspaceResult, "type" | "requestId">) {
      return step({ type: "observe", snapshot, result: resultFor(sent, fields) });
    },
  };
}

function viewWithItem(row: ManagedWorkspace): WorkspaceView {
  return workspaceView(management({ items: [row] }));
}

{
  const incomplete = viewWithItem(item({ folders: undefined }));
  const m = editorMachine(incomplete);
  const oldCheck = m.send({ kind: "check" });
  m.step({ type: "rename", title: "未保存名称" });
  assert.strictEqual(m.read().canSave, false);
  assert.strictEqual(m.request({ kind: "save" }), undefined);

  const hydrated = viewWithItem(item({ environmentId: "env-alpha" }));
  // 同一轮镜像与旧回执都到达：先补齐目录而不是让旧 stale 变成阻断态。
  m.observe(hydrated, resultFor(oldCheck, { error: "stale" }));
  assert.deepStrictEqual(m.read().draft, { title: "未保存名称", folders: [ALPHA, SHARED] });
  assert.strictEqual(m.read().problem, null);
  const currentCheck = m.send({ kind: "check" });
  assert.deepStrictEqual(currentCheck.operation, { kind: "check", folders: [ALPHA, SHARED] });
  m.settle(oldCheck, { unavailable: [SHARED] });
  assert.strictEqual(m.read().busy, true, "不匹配的回执不能释放当前请求槽");

  m.observe(viewWithItem(item({ environmentId: "env-alpha", title: "另一窗口的名称" })));
  m.settle(currentCheck, { error: "failed" });
  assert.strictEqual(m.read().problem, "conflict", "旧 check 失败不能覆盖冲突");
  assert.strictEqual(m.read().draft.title, "未保存名称");
  assert.strictEqual(m.read().canSave, false);
  assert.strictEqual(m.request({ kind: "save" }), undefined);
  m.step({ type: "reload" });
  assert.strictEqual(m.read().problem, null);
  assert.strictEqual(m.read().draft.title, "另一窗口的名称");
  assert.strictEqual(m.read().dirty, false);
  m.send({ kind: "check" });
}

for (const error of ["partial", "stale"] as const) {
  for (const order of ["mirror-first", "result-first", "together"] as const) {
    const m = editorMachine();
    m.settle(m.send({ kind: "check" }));
    m.step({ type: "rename", title: "  修订名称  " });
    m.step({ type: "setMain", path: SHARED });
    m.settle(m.send({ kind: "check" }));
    assert.strictEqual(m.read().canSave, true);
    const send = m.send({ kind: "save" });
    assert.strictEqual(m.read().canSave, false);
    assert.strictEqual(m.request({ kind: "save" }), undefined, "发送同步占槽，不能重复发送");

    const saved = item({ title: "修订名称", environmentId: "env-alpha" });
    const mirror = viewWithItem(saved);
    const result = resultFor(send, { error, saved });
    if (order === "mirror-first") {
      m.observe(mirror);
      assert.strictEqual(m.read().saving, true);
      assert.strictEqual(m.read().problem, null, "保存中不能把自己的镜像变化误判成冲突");
      m.observe(mirror, result);
    } else if (order === "result-first") {
      m.observe(m.view(), result);
      m.observe(mirror);
    } else {
      m.observe(mirror, result);
    }
    assert.deepStrictEqual(m.read().base, saved, `${error}: ${order} 校正保存基线`);
    assert.deepStrictEqual(m.read().draft, { title: "  修订名称  ", folders: [SHARED, ALPHA] });
    assert.strictEqual(m.read().problem, error === "partial" ? "partial" : "conflict");
    m.settle(m.send({ kind: "check" }));
    assert.strictEqual(m.read().canSave, error === "partial");
    if (error === "partial") {
      assert.deepStrictEqual(m.send({ kind: "save" }).operation, {
        kind: "save", base: saved, title: "修订名称", folders: [SHARED, ALPHA],
      });
    } else {
      assert.strictEqual(m.request({ kind: "save" }), undefined);
    }
  }
}

{
  const m = editorMachine();
  m.settle(m.send({ kind: "check" }));
  m.step({ type: "rename", title: "草稿" });
  m.step({ type: "setMain", path: SHARED });
  m.settle(m.send({ kind: "check" }));
  const save = m.send({ kind: "save" });
  const saved = item({ title: "草稿" });
  // 镜像确有独立修改时，不应被 partial 回执当成已观察的同一行而跳过。
  m.observe(viewWithItem(item({ title: "外部编辑" })));
  m.settle(save, { error: "partial", saved });
  assert.deepStrictEqual(m.read().base, saved);
  assert.strictEqual(m.read().problem, "conflict");
  assert.strictEqual(m.request({ kind: "save" }), undefined);
}

{
  const m = editorMachine();
  m.settle(m.send({ kind: "check" }));
  const cancelledPick = m.send({ kind: "pick" });
  m.settle(cancelledPick);
  assert.strictEqual(m.read().dirty, false);
  assert.strictEqual(m.request({ kind: "check" }), undefined, "取消选择不触发新校验");
  m.settle(m.send({ kind: "pick" }), { path: `${SHARED}/`, vscodeRoot: true });
  assert.deepStrictEqual(m.read().draft.folders, [ALPHA, SHARED]);
  assert.strictEqual(m.read().canSave, true, "重选已有目录时仅追加根标记也能保存");
  const toggle = m.send({ kind: "toggleRoot", path: SHARED });
  assert.ok(toggle.operation.kind === "setVscodeRootPending" && !toggle.operation.pending);
  m.settle(toggle);
  assert.strictEqual(m.read().dirty, false);
  const mark = m.send({ kind: "toggleRoot", path: SHARED });
  m.observe(workspaceView(management({ local: false })));
  m.observe(workspaceView());
  assert.strictEqual(m.read().busy, true, "已失效的请求在收到回执前仍占槽");
  m.settle(mark, { vscodeRoot: true });
  assert.deepStrictEqual(m.read().pendingVscodeRoots, [], "失权后迟到的确认不能随权限恢复复活");

  m.settle(m.send({ kind: "toggleRoot", path: SHARED }), { vscodeRoot: true });
  m.observe(workspaceView(management(), { roots: [...ROOTS, { path: SHARED, name: "shared" }] }));
  m.observe(workspaceView());
  assert.deepStrictEqual(m.read().pendingVscodeRoots, [], "目录已成为根时永久清掉待加入标记");
  m.settle(m.send({ kind: "toggleRoot", path: SHARED }), { vscodeRoot: true });
  m.step({ type: "remove", path: SHARED });
  m.settle(m.send({ kind: "pick" }), { path: SHARED });
  assert.deepStrictEqual(m.read().pendingVscodeRoots, [], "移除再选回目录也不恢复旧标记");

  const pick = m.send({ kind: "pick" });
  m.observe(workspaceView(management(), { roots: [ROOT_BETA] }), resultFor(pick, { path: SHARED, vscodeRoot: true }));
  assert.strictEqual(m.read().base?.workspaceId, "ws-beta");
  assert.deepStrictEqual(m.read().draft.folders, [BETA], "换根同批次的迟到回执不能串到新编辑页");
  assert.deepStrictEqual(m.read().pendingVscodeRoots, []);
}

// ---------- 3d. 目录分区标题在窄栏省略 ----------

{
  const css = readFileSync(
    join(process.cwd(), "src", "webview", "styles", "workspacePanel.css"),
    "utf8",
  );
  const title = /^[ \t]*\.ws-section-title[ \t]*\{([\s\S]*?)\}/mu.exec(css);
  assert.ok(title, "workspacePanel.css 里找不到 .ws-section-title");
  for (const declaration of [
    "flex: 0 1 auto",
    "min-width: 0",
    "overflow: hidden",
    "text-overflow: ellipsis",
    "white-space: nowrap",
  ]) {
    assert.ok(title[1]!.includes(declaration), `.ws-section-title 必须有 ${declaration}`);
  }
  const head = /^[ \t]*\.ws-section-head[ \t]*\{([\s\S]*?)\}/mu.exec(css);
  assert.ok(head && /min-width:\s*0/.test(head[1]!), ".ws-section-head 必须允许子项收缩");
}

// ---------- 4. jsdom：真实 React DOM ----------

const require = createRequire(import.meta.url);
const { JSDOM } = require("jsdom") as typeof import("jsdom");
const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "https://workspace-panel.test.invalid/",
  pretendToBeVisual: true,
});
const globals = globalThis as unknown as Record<string, unknown>;
globals.window = dom.window;
globals.document = dom.window.document;
globals.HTMLElement = dom.window.HTMLElement;
globals.HTMLInputElement = dom.window.HTMLInputElement;
globals.HTMLButtonElement = dom.window.HTMLButtonElement;
globals.Element = dom.window.Element;
globals.Node = dom.window.Node;
globals.Event = dom.window.Event;
globals.MouseEvent = dom.window.MouseEvent;
globals.KeyboardEvent = dom.window.KeyboardEvent;
globals.MessageEvent = dom.window.MessageEvent;
globals.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
globals.IS_REACT_ACT_ENVIRONMENT = true;

const frames: unknown[] = [];
globals.acquireVsCodeApi = () => ({
  postMessage(frame: unknown) {
    frames.push(frame);
  },
  setState() {},
});

const { act } = await import("react");
const { createRoot } = await import("react-dom/client");

interface PanelProps {
  workspace: WorkspaceView;
  initialId?: string;
  result?: WorkspaceResult;
  onClose: () => void;
}

interface Mounted {
  container: HTMLDivElement;
  rerender(props: PanelProps): void;
  unmount(): void;
}

function mountPanel(props: PanelProps, texts = zh): Mounted {
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  const render = (next: PanelProps): void => {
    act(() => {
      root.render(
        createElement(
          TextsContext.Provider,
          { value: texts },
          createElement(WorkspacePanel, next),
        ),
      );
    });
  };
  render(props);
  return {
    container,
    rerender: render,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

function buttonByText(container: ParentNode, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.replace(/\s+/g, " ").trim() === text,
  );
  assert.ok(found, `找不到按钮：${text}`);
  return found;
}

function buttonByTitle(container: ParentNode, title: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.getAttribute("title") === title,
  );
  assert.ok(found, `找不到按钮（title）：${title}`);
  return found;
}

function rowButton(container: ParentNode, title: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>(".ws-row-main")].find(
    (button) => button.querySelector(".ws-row-title")?.textContent?.trim() === title,
  );
  assert.ok(found, `找不到工作区行：${title}`);
  return found;
}

function click(element: HTMLElement): void {
  act(() => {
    element.click();
  });
}

function typeInto(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value")?.set;
  assert.ok(setter);
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  });
}

function requests(): WorkspaceRequest[] {
  return frames.filter(
    (frame): frame is WorkspaceRequest =>
      typeof frame === "object" && frame !== null && (frame as { type?: string }).type === "workspace/manage",
  );
}

function lastRequest(): WorkspaceRequest {
  const list = requests();
  assert.ok(list.length > 0, "还没有发出 workspace/manage 请求");
  return list[list.length - 1]!;
}

function resultFor(
  request: WorkspaceRequest,
  fields: Omit<WorkspaceResult, "type" | "requestId"> = {},
): WorkspaceResult {
  return { type: "workspace/result", requestId: request.requestId, ...fields };
}

function openEditor(
  mounted: Mounted,
  props: PanelProps,
  title: string,
  unavailable: string[] = [],
): { request: WorkspaceRequest; props: PanelProps } {
  click(rowButton(mounted.container, title));
  const request = lastRequest();
  assert.strictEqual(request.operation.kind, "check");
  const next: PanelProps = { ...props, result: resultFor(request, { unavailable }) };
  mounted.rerender(next);
  return { request, props: next };
}

function freshProps(overrides: Partial<PanelProps> = {}): PanelProps {
  return {
    workspace: workspaceView(),
    onClose: () => {},
    ...overrides,
  };
}

// ---------- 4a. 多根列表：只列根对应工作区、未注册根、搜索边界、无范围切换 ----------

{
  frames.length = 0;
  let closed = 0;
  const props: PanelProps = {
    workspace: workspaceView(),
    onClose: () => {
      closed += 1;
    },
  };
  const mounted = mountPanel(props);
  try {
    const text = mounted.container.textContent ?? "";
    assert.ok(text.includes("工作区管理"));
    assert.ok(text.includes("Alpha One") && text.includes("Alpha Two"), "同路径两个 ID 都显示");
    assert.ok(text.includes("new-root") && text.includes("尚未注册"), "本机未注册根保留一行");
    assert.ok(!text.includes("Beta") && !text.includes("Gamma"), "多根只列主目录对应根目录的工作区");
    assert.ok(!text.includes("当前 VS Code") && !text.includes("全部 DSH"), "不再有范围切换文案");
    assert.strictEqual(mounted.container.querySelector(".ws-scope"), null, "不再渲染范围切换栏目");
    assert.ok(text.includes("2 个目录") && text.includes("3 个会话"));
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 3);
    assert.ok(mounted.container.querySelector(".ws-row.is-current")?.textContent?.includes("当前"));
    assert.strictEqual(dom.window.document.activeElement, mounted.container.querySelector(".drawer-search"));
    assert.strictEqual(requests().length, 0, "只打开列表不发任何管理请求，也不自动注册");
    assert.strictEqual(closed, 0);

    const search = mounted.container.querySelector<HTMLInputElement>(".drawer-search")!;
    typeInto(search, "beta");
    assert.ok((mounted.container.textContent ?? "").includes("没有匹配的工作区"));
    assert.ok(!(mounted.container.textContent ?? "").includes("Beta"), "根外工作区不能通过搜索进入");
    typeInto(search, "shared");
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 1);
    assert.ok((mounted.container.textContent ?? "").includes("Alpha One"));
    typeInto(search, "new-root");
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 1);
    assert.ok((mounted.container.textContent ?? "").includes("尚未注册"));
    typeInto(search, "zzz");
    assert.ok((mounted.container.textContent ?? "").includes("没有匹配的工作区"));
    typeInto(search, "");
    assert.ok(!mounted.container.textContent?.includes("ws-alpha-two"), "标题不同不额外展示 ID");
    const identical = management({ items: [item(), item({ workspaceId: "ws-alpha-two" })] });
    mounted.rerender({ ...props, workspace: workspaceView(identical) });
    assert.ok(mounted.container.textContent?.includes("ws-alpha-two"), "同名同路径按 ID 区分");
    typeInto(search, "ws-alpha-two");
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 1);
    assert.ok(mounted.container.textContent?.includes("ws-alpha-two"), "筛选后仍展示 ID");
    assert.strictEqual(requests().length, 0);
  } finally {
    mounted.unmount();
  }
}

// ---------- 4a2. 无根列表：列出全部 DSH，搜索只在全部 DSH 内过滤 ----------

{
  frames.length = 0;
  let closed = 0;
  const props: PanelProps = {
    workspace: workspaceView(management(), { roots: [] }),
    onClose: () => {
      closed += 1;
    },
  };
  const mounted = mountPanel(props);
  try {
    const text = mounted.container.textContent ?? "";
    assert.ok(text.includes("工作区管理"));
    assert.ok(text.includes("Alpha One") && text.includes("Alpha Two"));
    assert.ok(text.includes("Beta") && text.includes("Gamma"), "无根列全部 DSH");
    assert.ok(!text.includes("尚未注册"));
    assert.ok(!text.includes("当前 VS Code") && !text.includes("全部 DSH"));
    assert.strictEqual(mounted.container.querySelector(".ws-scope"), null);
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 4);
    assert.strictEqual(requests().length, 0);
    assert.strictEqual(closed, 0);
    const search = mounted.container.querySelector<HTMLInputElement>(".drawer-search")!;
    typeInto(search, "beta");
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 1);
    assert.ok((mounted.container.textContent ?? "").includes("Beta"));
    typeInto(search, "");
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 4);
  } finally {
    mounted.unmount();
  }
}

// ---------- 4b. 编辑：check、不可用标记、菜单键盘、复制、移除保留一个、设为主目录 ----------

{
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One", [SHARED]);
    assert.strictEqual(opened.request.generation, 7);
    assert.deepStrictEqual(opened.request.operation, { kind: "check", folders: [ALPHA, SHARED] });
    assert.strictEqual(requests().length, 1, "进入编辑只发 check，不切会话");
    assert.ok(!(mounted.container.textContent ?? "").includes("正在检查目录"), "目录校验期间不显示检查提示");
    assert.ok(!frames.some((frame) => (frame as { type?: string }).type === "openSession"));
    const nameInput = mounted.container.querySelector<HTMLInputElement>(".ws-input")!;
    assert.strictEqual(nameInput.value, "Alpha One");
    assert.strictEqual(dom.window.document.activeElement, nameInput, "进入编辑聚焦名称输入");
    assert.ok((mounted.container.textContent ?? "").includes(ALPHA));
    assert.ok((mounted.container.textContent ?? "").includes(SHARED));
    assert.ok((mounted.container.textContent ?? "").includes("主目录"));

    // 回执带不可用目录：不可用标记显示，设为主目录禁用，仍可移除。
    const editText = mounted.container.textContent ?? "";
    assert.ok(editText.includes("不可用"));
    assert.strictEqual(mounted.container.querySelectorAll(".ws-tag.is-warning").length, 1);
    const unavailableQuickAdd = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${zh.workspaceAddVscodeRoot(SHARED)}"]`,
    );
    assert.ok(unavailableQuickAdd);
    assert.strictEqual(unavailableQuickAdd.disabled, true, "不可用目录不能快捷加入 VS Code");
    assert.strictEqual(unavailableQuickAdd.getAttribute("title"), "此目录不存在或不是文件夹");

    const sharedMenuButton = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="目录操作：${SHARED}"]`,
    );
    assert.ok(sharedMenuButton);
    click(sharedMenuButton);
    let menu = mounted.container.querySelector<HTMLDivElement>(".ws-folder-menu");
    assert.ok(menu, "点击目录菜单出现菜单");
    assert.strictEqual(menu.getAttribute("role"), "menu");
    assert.strictEqual(buttonByText(menu, "设为主目录").disabled, true);
    assert.strictEqual(buttonByText(menu, "在资源管理器显示").disabled, false);
    assert.strictEqual(buttonByText(menu, "移除").disabled, false);
    assert.strictEqual(dom.window.document.activeElement, buttonByText(menu, "在资源管理器显示"), "菜单聚焦第一项可用项");

    // 菜单内 ESC 只收菜单并回到触发钮（由元素层 stopPropagation，不走抽屉）。
    act(() => {
      menu!.dispatchEvent(
        new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    assert.strictEqual(mounted.container.querySelector(".ws-folder-menu"), null);
    assert.strictEqual(dom.window.document.activeElement, sharedMenuButton, "关闭菜单后焦点回到触发钮");

    // 复制路径走宿主剪贴板帧，不修改草稿。
    click(sharedMenuButton.closest(".ws-folder")!.querySelector<HTMLButtonElement>('button[aria-label="复制路径"]')!);
    assert.ok(
      frames.some((frame) => (frame as { type?: string; text?: string }).type === "copy" && (frame as { text?: string }).text === SHARED),
      "复制路径发送 copy 帧",
    );
    assert.strictEqual(mounted.container.querySelector(".ws-folder-menu"), null);

    // 移除不可用目录后只剩一个：再次打开主目录菜单，移除禁用；并排队新的 check。
    const before = requests().length;
    click(sharedMenuButton);
    menu = mounted.container.querySelector<HTMLDivElement>(".ws-folder-menu")!;
    click(buttonByText(menu, "移除"));
    assert.ok(!(mounted.container.textContent ?? "").includes(SHARED), "目录已从草稿移除");
    assert.strictEqual(mounted.container.querySelectorAll(".ws-folder").length, 1);
    assert.strictEqual(requests().length, before + 1, "目录变化后自动 check");
    assert.deepStrictEqual(lastRequest().operation, { kind: "check", folders: [ALPHA] });

    const mainMenuButton = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="目录操作：${ALPHA}"]`,
    )!;
    click(mainMenuButton);
    menu = mounted.container.querySelector<HTMLDivElement>(".ws-folder-menu")!;
    assert.strictEqual(buttonByText(menu, "设为主目录").disabled, true);
    assert.strictEqual(buttonByText(menu, "移除").disabled, true, "只剩一个目录时移除禁用");
    click(mainMenuButton);
  } finally {
    mounted.unmount();
  }
}

// ---------- 4c. 设为主目录（本地草稿重排）与未保存关闭确认 ----------

{
  frames.length = 0;
  let closed = 0;
  const props: PanelProps = {
    workspace: workspaceView(),
    onClose: () => {
      closed += 1;
    },
  };
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    const sharedMenuButton = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="目录操作：${SHARED}"]`,
    )!;
    click(sharedMenuButton);
    const menu = mounted.container.querySelector<HTMLDivElement>(".ws-folder-menu")!;
    click(buttonByText(menu, "设为主目录"));
    const folders = [...mounted.container.querySelectorAll<HTMLLIElement>(".ws-folder")];
    assert.strictEqual(folders.length, 2);
    assert.ok(folders[0]!.textContent?.includes(SHARED), "设为主目录后该目录置顶");
    assert.ok(folders[0]!.textContent?.includes("主目录"));
    assert.deepStrictEqual(lastRequest().operation, {
      kind: "check",
      folders: [SHARED, ALPHA],
    });

    // 空壳身份 / 会话数变化不重置草稿（仅 currentId 与 sessionCount 变）。
    const updated = management({
      currentId: "ws-alpha-two",
      items: management().items.map((entry) =>
        entry.workspaceId === "ws-alpha" ? { ...entry, sessionCount: 99 } : entry,
      ),
    });
    mounted.rerender({ ...opened.props, workspace: workspaceView(updated) });
    const foldersAfter = [...mounted.container.querySelectorAll<HTMLLIElement>(".ws-folder")];
    assert.ok(foldersAfter[0]!.textContent?.includes(SHARED), "currentId / 会话数变化不重置草稿");

    // 有未保存草稿：点关闭弹确认；继续编辑保留草稿并聚焦名称。
    click(buttonByTitle(mounted.container, "关闭"));
    let confirm = mounted.container.querySelector<HTMLDivElement>(".ws-confirm-card");
    assert.ok(confirm, "有未保存草稿时关闭要确认");
    assert.ok(confirm.textContent?.includes("放弃未保存的更改"));
    assert.strictEqual(closed, 0);
    click(buttonByText(confirm, "继续编辑"));
    assert.strictEqual(mounted.container.querySelector(".ws-confirm-card"), null);
    assert.ok(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value === "Alpha One");
    assert.strictEqual(dom.window.document.activeElement, mounted.container.querySelector(".ws-input"));

    // 取消：有草稿先确认；放弃后回列表，不写保存。
    click(buttonByText(mounted.container, "取消"));
    confirm = mounted.container.querySelector<HTMLDivElement>(".ws-confirm-card")!;
    assert.ok(confirm);
    const saveCount = requests().filter((request) => request.operation.kind === "save").length;
    click(buttonByText(confirm, "放弃更改"));
    assert.ok((mounted.container.textContent ?? "").includes("工作区管理"), "放弃后回列表");
    assert.strictEqual(
      requests().filter((request) => request.operation.kind === "save").length,
      saveCount,
      "放弃草稿不发 save",
    );
    assert.strictEqual(closed, 0, "从多根列表进入的编辑取消后回列表而不是关抽屉");
  } finally {
    mounted.unmount();
  }
}

// ---------- 4d. 保存：失败保留草稿、partial 校正基线后可重试、成功回列表 ----------

{
  frames.length = 0;
  let closed = 0;
  const props: PanelProps = {
    workspace: workspaceView(),
    onClose: () => {
      closed += 1;
    },
  };
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    const nameInput = mounted.container.querySelector<HTMLInputElement>(".ws-input")!;
    typeInto(nameInput, "Alpha Renamed");
    const saveButton = () => buttonByText(mounted.container, "保存");
    assert.strictEqual(saveButton().disabled, false);
    const beforeSave = requests().length;
    act(() => {
      const button = saveButton();
      button.click();
      button.click();
    });
    assert.strictEqual(requests().length, beforeSave + 1, "同一渲染中的重复保存只发送一次");
    let request = lastRequest();
    assert.deepStrictEqual(request.operation, {
      kind: "save",
      base: item(),
      title: "Alpha Renamed",
      folders: [ALPHA, SHARED],
    });
    assert.ok(request.requestId !== opened.request.requestId);

    // 普通失败：错误显示、草稿保留、仍可重试。
    mounted.rerender({ ...opened.props, result: resultFor(request, { error: "failed" }) });
    assert.ok((mounted.container.textContent ?? "").includes("操作失败，请重试。"));
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Alpha Renamed");
    assert.strictEqual(saveButton().disabled, false);
    assert.strictEqual(closed, 0);

    click(saveButton());
    request = lastRequest();
    assert.strictEqual(request.operation.kind, "save");
    // partial：创建/重命名已成功但后续保存失败，用 saved 校正草稿基线。
    const saved: ManagedWorkspace = {
      workspaceId: "ws-alpha",
      title: "Alpha Renamed",
      path: ALPHA,
      sessionCount: 3,
      folders: [ALPHA],
    };
    mounted.rerender({ ...opened.props, result: resultFor(request, { error: "partial", saved }) });
    assert.ok((mounted.container.textContent ?? "").includes("名称已保存，但目录保存失败"));
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Alpha Renamed");
    // partial 后会自动 check 草稿目录；回执落地后重试保存，base 必须是 saved。
    const partialCheck = lastRequest();
    assert.strictEqual(partialCheck.operation.kind, "check");
    mounted.rerender({
      ...opened.props,
      result: resultFor(partialCheck, { unavailable: [] }),
    });
    assert.strictEqual(saveButton().disabled, false);
    click(saveButton());
    request = lastRequest();
    assert.deepStrictEqual(request.operation, {
      kind: "save",
      base: saved,
      title: "Alpha Renamed",
      folders: [ALPHA, SHARED],
    });

    // 成功：从列表进入的编辑回列表，不关闭整个抽屉。
    mounted.rerender({
      ...opened.props,
      result: resultFor(request, {
        saved: { ...saved, folders: [ALPHA, SHARED] },
      }),
    });
    assert.ok((mounted.container.textContent ?? "").includes("工作区管理"));
    assert.strictEqual(closed, 0);
  } finally {
    mounted.unmount();
  }
}

// ---------- 4e. 添加文件夹：pick 回执追加、自动 check、重复回执只消费一次 ----------

{
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    const addButton = buttonByText(mounted.container, "添加文件夹");
    click(addButton);
    const pick = lastRequest();
    assert.deepStrictEqual(pick.operation, { kind: "pick" });
    assert.strictEqual(buttonByText(mounted.container, "添加文件夹").disabled, true, "pick 在途时不允许并发");
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
    assert.ok(!(mounted.container.textContent ?? "").includes("正在处理"), "pick 在途时不显示处理提示");

    const picked = "/work/picked";
    mounted.rerender({ ...opened.props, result: resultFor(pick, { path: picked }) });
    assert.ok((mounted.container.textContent ?? "").includes(picked));
    assert.strictEqual(mounted.container.querySelectorAll(".ws-folder").length, 3);
    assert.strictEqual(lastRequest().operation.kind, "check");
    assert.deepStrictEqual(lastRequest().operation, {
      kind: "check",
      folders: [ALPHA, SHARED, picked],
    });

    // 同一回执对象重复到达：不重复追加目录。
    mounted.rerender({ ...opened.props, result: resultFor(pick, { path: picked }) });
    assert.strictEqual(mounted.container.querySelectorAll(".ws-folder").length, 3);
  } finally {
    mounted.unmount();
  }
}

// ---------- 4e2. 新选与重选已有目录均采纳原生确认，保存时只回传一次 ----------

for (const picked of ["/work/picked-vscode", SHARED]) {
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    click(buttonByText(mounted.container, "添加文件夹"));
    const pick = lastRequest();
    assert.strictEqual(pick.operation.kind, "pick");
    mounted.rerender({
      ...opened.props,
      result: resultFor(pick, { path: picked, vscodeRoot: true }),
    });
    assert.ok(
      (mounted.container.textContent ?? "").includes("保存后加入 VS Code"),
      "已确认待追加的目录显示保存后加入 VS Code 标记",
    );
    if (picked === SHARED) {
      assert.strictEqual(lastRequest().requestId, pick.requestId, "重选没有改变目录列表，不重复检查");
    } else {
      const check = lastRequest();
      assert.strictEqual(check.operation.kind, "check");
      mounted.rerender({ ...opened.props, result: resultFor(check, { unavailable: [] }) });
    }
    const saveButton = buttonByText(mounted.container, "保存");
    assert.strictEqual(saveButton.disabled, false);
    click(saveButton);
    assert.deepStrictEqual(lastRequest().operation, {
      kind: "save",
      base: item(),
      title: "Alpha One",
      folders: picked === SHARED ? [ALPHA, SHARED] : [ALPHA, SHARED, picked],
      vscodeRoots: [picked],
    });
  } finally {
    mounted.unmount();
  }
}

// ---------- 4e3. 无草稿改动时也只标记，可重试、撤回；失去本机权限不保留标记 ----------

{
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  const addButton = (path: string): HTMLButtonElement | null =>
    mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${zh.workspaceAddVscodeRoot(path)}"]`,
    );
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    assert.strictEqual(addButton(ALPHA), null, "已是 VS Code 根目录的目录不显示快捷添加按钮");
    const button = addButton(SHARED);
    assert.ok(button, "未加入 VS Code 的目录显示快捷添加按钮");
    assert.strictEqual(button.disabled, false);
    assert.strictEqual(button.getAttribute("title"), zh.workspaceAddVscodeRoot(SHARED));
    click(button);
    let request = lastRequest();
    assert.deepStrictEqual(request.operation, {
      kind: "setVscodeRootPending",
      pending: true,
      workspaceId: "ws-alpha",
      path: SHARED,
    });
    assert.strictEqual(addButton(SHARED)?.disabled, true, "请求在途时禁用快捷添加");

    // 失败：退出等待态并可重试，避免目录一直不可点。
    mounted.rerender({ ...opened.props, result: resultFor(request, { error: "failed" }) });
    assert.ok((mounted.container.textContent ?? "").includes("操作失败，请重试。"));
    assert.strictEqual(addButton(SHARED)?.disabled, false, "失败后允许重试快捷添加");

    click(addButton(SHARED)!);
    request = lastRequest();
    mounted.rerender({ ...opened.props, result: resultFor(request, { vscodeRoot: true }) });
    assert.ok(mounted.container.textContent?.includes(zh.workspaceVscodePending));
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, false);
    assert.strictEqual(button.title, zh.workspaceUndoVscodeRoot(SHARED));
    assert.strictEqual(button.getAttribute("aria-label"), button.title);
    click(button);
    request = lastRequest();
    assert.deepStrictEqual(request.operation, {
      kind: "setVscodeRootPending", pending: false, workspaceId: "ws-alpha", path: SHARED,
    });
    mounted.rerender({ ...opened.props, result: resultFor(request, {}) });
    assert.strictEqual(addButton(SHARED), button);
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
    assert.ok(!(mounted.container.textContent ?? "").includes("保存后加入 VS Code"));

    click(buttonByText(mounted.container, "添加文件夹"));
    mounted.rerender({ ...opened.props, result: resultFor(lastRequest(), { path: SHARED, vscodeRoot: true }) });
    assert.strictEqual(button.title, zh.workspaceUndoVscodeRoot(SHARED), "重选已有目录同样采纳原生确认");
    mounted.rerender({ ...opened.props, workspace: workspaceView(management({ local: false })) });
    assert.ok(!mounted.container.textContent?.includes(zh.workspaceVscodePending));
    mounted.rerender(opened.props);
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true, "恢复本机权限不复活旧标记");

    // 根目录投影到达：按钮消失，不显示待加入标记。
    mounted.rerender({
      ...opened.props,
      workspace: workspaceView(management(), {
        roots: [...ROOTS, { path: SHARED, name: "shared" }],
      }),
    });
    assert.strictEqual(addButton(SHARED), null, "已加入 VS Code 后不再显示快捷添加按钮");
    assert.ok(!(mounted.container.textContent ?? "").includes("保存后加入 VS Code"));
  } finally {
    mounted.unmount();
  }
}

// ---------- 4e4. 有草稿改动时快捷添加只标记待加入；草稿恢复原样仍可保存追加 ----------

{
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  const addButton = (path: string): HTMLButtonElement | null =>
    mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${zh.workspaceAddVscodeRoot(path)}"]`,
    );
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    const nameInput = mounted.container.querySelector<HTMLInputElement>(".ws-input")!;
    typeInto(nameInput, "Alpha Renamed");
    click(addButton(SHARED)!);
    let request = lastRequest();
    assert.deepStrictEqual(request.operation, {
      kind: "setVscodeRootPending",
      workspaceId: "ws-alpha",
      path: SHARED,
      pending: true,
    });
    mounted.rerender({ ...opened.props, result: resultFor(request, { vscodeRoot: true }) });
    assert.ok((mounted.container.textContent ?? "").includes("保存后加入 VS Code"));
    assert.strictEqual(addButton(SHARED), null, "待加入后快捷添加变成撤回");

    // 草稿改回基线：待加入本身仍让保存可用，保存只追加根目录且不改写 DSH。
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Alpha One");
    const saveButton = buttonByText(mounted.container, "保存");
    assert.strictEqual(saveButton.disabled, false, "仅有待加入根目录时仍可保存");
    click(saveButton);
    request = lastRequest();
    assert.deepStrictEqual(request.operation, {
      kind: "save",
      base: item(),
      title: "Alpha One",
      folders: [ALPHA, SHARED],
      vscodeRoots: [SHARED],
    });
  } finally {
    mounted.unmount();
  }
}

// ---------- 4e5. 选择新目录时未确认加入 VS Code，仍可在目录行补点快捷添加 ----------

{
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    click(buttonByText(mounted.container, "添加文件夹"));
    const pick = lastRequest();
    const picked = "/work/picked-declined";
    mounted.rerender({ ...opened.props, result: resultFor(pick, { path: picked }) });
    const check = lastRequest();
    assert.strictEqual(check.operation.kind, "check");
    mounted.rerender({ ...opened.props, result: resultFor(check, { unavailable: [] }) });
    const addButton = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${zh.workspaceAddVscodeRoot(picked)}"]`,
    );
    assert.ok(addButton, "新选入草稿、未确认加入 VS Code 的目录也显示快捷添加按钮");
    click(addButton);
    let request = lastRequest();
    assert.deepStrictEqual(request.operation, {
      kind: "setVscodeRootPending",
      workspaceId: "ws-alpha",
      path: picked,
      pending: true,
    });
    mounted.rerender({ ...opened.props, result: resultFor(request, { vscodeRoot: true }) });
    assert.ok((mounted.container.textContent ?? "").includes("保存后加入 VS Code"));
    click(buttonByText(mounted.container, "保存"));
    request = lastRequest();
    assert.deepStrictEqual(request.operation, {
      kind: "save",
      base: item(),
      title: "Alpha One",
      folders: [ALPHA, SHARED, picked],
      vscodeRoots: [picked],
    });
  } finally {
    mounted.unmount();
  }
}

// 撤回原生询问的确认仍保留 DSH 新目录。
{
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    const path = "/work/keep-in-dsh";
    click(buttonByText(mounted.container, "添加文件夹"));
    mounted.rerender({ ...opened.props, result: resultFor(lastRequest(), { path, vscodeRoot: true }) });
    mounted.rerender({ ...opened.props, result: resultFor(lastRequest(), { unavailable: [path] }) });
    click(mounted.container.querySelector<HTMLButtonElement>(`button[aria-label="${zh.workspaceUndoVscodeRoot(path)}"]`)!);
    assert.deepStrictEqual(lastRequest().operation, {
      kind: "setVscodeRootPending", workspaceId: "ws-alpha", path, pending: false,
    }, "目录变得不可用仍可撤回");
    mounted.rerender({ ...opened.props, result: resultFor(lastRequest(), {}) });
    click(buttonByText(mounted.container, "保存"));
    assert.deepStrictEqual(lastRequest().operation, {
      kind: "save", base: item(), title: "Alpha One", folders: [ALPHA, SHARED, path],
    });
  } finally {
    mounted.unmount();
  }
}

// ---------- 4f. local=false：仍按根筛选，只禁用本机导入 / 选择 / 定位 ----------

{
  frames.length = 0;
  let closed = 0;
  const remoteMg = management({ local: false });
  const props: PanelProps = {
    workspace: workspaceView(remoteMg),
    onClose: () => {
      closed += 1;
    },
  };
  const mounted = mountPanel(props);
  try {
    const listText = mounted.container.textContent ?? "";
    assert.ok(listText.includes("Alpha One") && listText.includes("Alpha Two"));
    assert.ok(!listText.includes("Beta") && !listText.includes("Gamma"), "远端仍只列根目录对应工作区");
    assert.ok(!listText.includes("尚未注册"), "远端不列本机未注册根");
    assert.ok(listText.includes(zh.workspaceRemoteNote));
    assert.strictEqual(mounted.container.querySelector(".ws-scope"), null);
    const newButton = buttonByTitle(mounted.container, zh.workspaceNewDisabled);
    assert.strictEqual(newButton.disabled, true);
    const search = mounted.container.querySelector<HTMLInputElement>(".drawer-search")!;
    typeInto(search, "beta");
    assert.ok(!(mounted.container.textContent ?? "").includes("Beta"));
    assert.ok((mounted.container.textContent ?? "").includes("没有匹配的工作区"));
    typeInto(search, "");

    const opened = openEditor(mounted, props, "Alpha One");
    assert.deepStrictEqual(opened.request.operation, { kind: "check", folders: [ALPHA, SHARED] });
    assert.strictEqual(buttonByText(mounted.container, "添加文件夹").disabled, true);
    const remoteQuickAdd = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${zh.workspaceAddVscodeRoot(SHARED)}"]`,
    );
    assert.ok(remoteQuickAdd);
    assert.strictEqual(remoteQuickAdd.disabled, true, "本机目录操作不可用时不能快捷加入本机目录");
    assert.strictEqual(remoteQuickAdd.getAttribute("title"), zh.workspaceLocalDisabled);
    assert.ok(!(mounted.container.textContent ?? "").includes("VS Code 根目录"), "远端不导入本机根");
    assert.ok((mounted.container.textContent ?? "").includes(zh.workspaceRemoteNote));

    const sharedMenuButton = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="目录操作：${SHARED}"]`,
    )!;
    click(sharedMenuButton);
    const menu = mounted.container.querySelector<HTMLDivElement>(".ws-folder-menu")!;
    assert.strictEqual(buttonByText(menu, "在资源管理器显示").disabled, true);
    assert.strictEqual(buttonByText(menu, "设为主目录").disabled, false);
    click(sharedMenuButton);

    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Remote Renamed");
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    assert.deepStrictEqual(save.operation, {
      kind: "save",
      base: item(),
      title: "Remote Renamed",
      folders: [ALPHA, SHARED],
    });
    assert.strictEqual(closed, 0);
  } finally {
    mounted.unmount();
  }

  const english = mountPanel(props, en);
  try {
    assert.ok(english.container.textContent?.includes(en.workspaceRemoteNote));
    assert.strictEqual(buttonByTitle(english.container, en.workspaceNewDisabled).disabled, true);
    assert.match(en.workspaceRemoteNote, /cannot select, reveal, or import folders/);
    assert.match(zh.workspaceRemoteNote, /无法选择、定位或导入文件夹/);
  } finally {
    english.unmount();
  }

  // 根外 initialId 在远端也不能直达；已存在的根外 ID 不误报「找不到」。
  const outOfScope = mountPanel({
    workspace: workspaceView(remoteMg),
    initialId: "ws-beta",
    onClose: () => {},
  });
  try {
    const text = outOfScope.container.textContent ?? "";
    assert.ok(text.includes("Alpha One"));
    assert.ok(!text.includes("Beta"), "根外 initialId 不进入编辑");
    assert.strictEqual(outOfScope.container.querySelector(".ws-input"), null);
    assert.ok(!text.includes("找不到该工作区"));
    assert.strictEqual(outOfScope.container.querySelector(".ws-scope"), null);
  } finally {
    outOfScope.unmount();
  }

  // 远端单根已匹配当前 ID：直接编辑，仅本机操作禁用。
  const singleRemote = mountPanel({
    workspace: workspaceView(remoteMg, { roots: SINGLE_ROOT }),
    onClose: () => {},
  });
  try {
    assert.ok((singleRemote.container.textContent ?? "").includes("编辑工作区"));
    assert.strictEqual(singleRemote.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Alpha One");
    assert.strictEqual(singleRemote.container.querySelector(".ws-row"), null);
    assert.strictEqual(buttonByText(singleRemote.container, "添加文件夹").disabled, true);
    const sharedMenu = singleRemote.container.querySelector<HTMLButtonElement>(
      `button[aria-label="目录操作：${SHARED}"]`,
    )!;
    click(sharedMenu);
    const menu = singleRemote.container.querySelector<HTMLDivElement>(".ws-folder-menu")!;
    assert.strictEqual(buttonByText(menu, "在资源管理器显示").disabled, true);
    assert.strictEqual(buttonByText(menu, "设为主目录").disabled, false);
    click(sharedMenu);
  } finally {
    singleRemote.unmount();
  }

  // 远端单根多 ID 未明确：只列该根 ID，不列根外。
  const chooser = mountPanel({
    workspace: workspaceView(management({ local: false, currentId: undefined }), { roots: SINGLE_ROOT }),
    onClose: () => {},
  });
  try {
    const text = chooser.container.textContent ?? "";
    assert.ok(text.includes("Alpha One") && text.includes("Alpha Two"));
    assert.ok(!text.includes("Beta") && !text.includes("Gamma"));
    assert.strictEqual(chooser.container.querySelectorAll(".ws-row").length, 2);
  } finally {
    chooser.unmount();
  }
}

// ---------- 4g. 并发修改冲突、重新加载、已删除与 stale、越界 initialId ----------

{
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Local Draft");
    const changed = management({
      items: management().items.map((entry) =>
        entry.workspaceId === "ws-alpha" ? { ...entry, title: "Server Changed" } : entry,
      ),
    });
    mounted.rerender({ ...opened.props, workspace: workspaceView(changed) });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Local Draft");

    // 重新加载：有草稿时先确认；放弃后基线 / 草稿换成服务端最新值。
    click(buttonByText(mounted.container, "重新加载"));
    const confirm = mounted.container.querySelector<HTMLDivElement>(".ws-confirm-card")!;
    assert.ok(confirm);
    click(buttonByText(confirm, "放弃更改"));
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Server Changed",
    );
    assert.ok(!(mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));

    // 已删除：提示并禁用保存。
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Again");
    const removed = management({
      items: management().items.filter((entry) => entry.workspaceId !== "ws-alpha"),
    });
    mounted.rerender({ ...opened.props, workspace: workspaceView(removed) });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被删除"));
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);

    // 已删除的 initialId：回列表并提示，不进入编辑。
    const missing = mountPanel({
      workspace: workspaceView(),
      initialId: "ws-gone",
      onClose: () => {},
    });
    try {
      const missingText = missing.container.textContent ?? "";
      assert.ok(missingText.includes("找不到该工作区"));
      assert.ok(missingText.includes("工作区管理"), "找不到工作区时停在列表");
      assert.ok(!missingText.includes("目录操作："));
    } finally {
      missing.unmount();
    }

    // 根外但存在的 initialId：多根下不能直达，只显示根范围内的列表。
    const outOfScope = mountPanel({
      workspace: workspaceView(),
      initialId: "ws-beta",
      onClose: () => {},
    });
    try {
      const text = outOfScope.container.textContent ?? "";
      assert.ok(text.includes("Alpha One"));
      assert.ok(!text.includes("Beta"), "根外 initialId 不能进入编辑或出现在列表");
      assert.strictEqual(outOfScope.container.querySelector(".ws-input"), null);
      assert.ok(!text.includes("找不到该工作区"), "存在的根外 ID 不误报已删除");
    } finally {
      outOfScope.unmount();
    }
  } finally {
    mounted.unmount();
  }
}

// ---------- 4h. 多根直达（initialId）与 ESC 归属 ----------

{
  frames.length = 0;
  let closed = 0;
  const props: PanelProps = {
    workspace: workspaceView(),
    initialId: "ws-alpha",
    onClose: () => {
      closed += 1;
    },
  };
  const pressEscape = (): void => {
    act(() => {
      dispatchEscape({
        key: "Escape",
        preventDefault() {},
        stopPropagation() {},
      });
    });
  };
  const mounted = mountPanel(props);
  try {
    assert.ok((mounted.container.textContent ?? "").includes("编辑工作区"), "多根 initialId 直接进入编辑");
    assert.ok(buttonByTitle(mounted.container, "返回工作区列表"), "多根直达仍可返回根范围列表");
    assert.strictEqual(requests().length, 1);
    assert.strictEqual(requests()[0]!.operation.kind, "check");
    assert.strictEqual(dom.window.document.activeElement, mounted.container.querySelector(".ws-input"));
    // 没有改动时 ESC 直接关闭抽屉。
    pressEscape();
    assert.strictEqual(closed, 1);
  } finally {
    mounted.unmount();
  }

  // 有草稿时 ESC 先弹确认，不关闭；确认层上再按 ESC 只收确认，仍在编辑。
  let secondClosed = 0;
  const secondProps: PanelProps = {
    workspace: workspaceView(),
    initialId: "ws-alpha",
    onClose: () => {
      secondClosed += 1;
    },
  };
  const second = mountPanel(secondProps);
  try {
    const check = lastRequest();
    second.rerender({
      ...secondProps,
      result: resultFor(check, { unavailable: [] }),
    });
    typeInto(second.container.querySelector<HTMLInputElement>(".ws-input")!, "Unsaved");
    pressEscape();
    assert.ok(second.container.querySelector(".ws-confirm-card"), "ESC 有草稿时弹确认");
    assert.strictEqual(secondClosed, 0);
    pressEscape();
    assert.strictEqual(second.container.querySelector(".ws-confirm-card"), null);
    assert.strictEqual(second.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Unsaved");
    assert.strictEqual(secondClosed, 0);
  } finally {
    second.unmount();
  }
}

// ---------- 4i. 单根直达编辑：无返回列表，保存 / 取消 / 关闭回聊天 ----------

{
  frames.length = 0;
  let closed = 0;
  const props: PanelProps = {
    workspace: workspaceView(management(), { roots: SINGLE_ROOT }),
    onClose: () => {
      closed += 1;
    },
  };
  const mounted = mountPanel(props);
  try {
    const text = mounted.container.textContent ?? "";
    assert.ok(text.includes("编辑工作区"));
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Alpha One");
    assert.strictEqual(mounted.container.querySelector(".ws-row"), null);
    assert.strictEqual(mounted.container.querySelector(".ws-scope"), null);
    assert.strictEqual(mounted.container.querySelector('button[title="返回工作区列表"]'), null, "单根不能返回全局列表");
    assert.deepStrictEqual(requests().map((request) => request.operation), [
      { kind: "check", folders: [ALPHA, SHARED] },
    ]);
    assert.ok(!requests().some((request) => request.operation.kind === "save"), "进入编辑不自动保存");
    click(buttonByText(mounted.container, "取消"));
    assert.strictEqual(closed, 1, "单根取消回聊天");
    assert.ok(!requests().some((request) => request.operation.kind === "save"));
  } finally {
    mounted.unmount();
  }

  let closedByX = 0;
  const x = mountPanel({
    workspace: workspaceView(management(), { roots: SINGLE_ROOT }),
    onClose: () => {
      closedByX += 1;
    },
  });
  try {
    click(buttonByTitle(x.container, "关闭"));
    assert.strictEqual(closedByX, 1, "单根关闭回聊天");
  } finally {
    x.unmount();
  }

  // 有未保存草稿：取消先确认，确认后回聊天，不写保存。
  let dirtyClosed = 0;
  const dirty = mountPanel({
    workspace: workspaceView(management(), { roots: SINGLE_ROOT }),
    onClose: () => {
      dirtyClosed += 1;
    },
  });
  try {
    typeInto(dirty.container.querySelector<HTMLInputElement>(".ws-input")!, "Changed");
    click(buttonByText(dirty.container, "取消"));
    const confirm = dirty.container.querySelector<HTMLDivElement>(".ws-confirm-card");
    assert.ok(confirm);
    assert.strictEqual(dirtyClosed, 0);
    click(buttonByText(confirm, "放弃更改"));
    assert.strictEqual(dirtyClosed, 1, "单根确认放弃后回聊天");
    assert.ok(!requests().some((request) => request.operation.kind === "save"));
  } finally {
    dirty.unmount();
  }

  // 保存成功：单根直接回聊天，不回到任何列表。
  let savedClosed = 0;
  const saveProps: PanelProps = {
    workspace: workspaceView(management(), { roots: SINGLE_ROOT }),
    onClose: () => {
      savedClosed += 1;
    },
  };
  const saving = mountPanel(saveProps);
  try {
    const initialCheck = lastRequest();
    saving.rerender({ ...saveProps, result: resultFor(initialCheck, { unavailable: [] }) });
    typeInto(saving.container.querySelector<HTMLInputElement>(".ws-input")!, "Alpha Renamed");
    click(buttonByText(saving.container, "保存"));
    const save = lastRequest();
    assert.strictEqual(save.operation.kind, "save");
    assert.strictEqual(save.operation.kind === "save" ? save.operation.title : "", "Alpha Renamed");
    saving.rerender({ ...saveProps, result: resultFor(save, { saved: { ...item(), title: "Alpha Renamed" } }) });
    assert.strictEqual(savedClosed, 1, "单根保存成功回聊天");
    assert.strictEqual(saving.container.querySelector(".ws-row"), null, "保存成功不回到全局列表");
  } finally {
    saving.unmount();
  }
}

// ---------- 4j. 单根：显式 initialId 优先、同根多 ID 选择、搜索不越界 ----------

{
  frames.length = 0;
  let closed = 0;
  const explicit = mountPanel({
    workspace: workspaceView(management(), { roots: SINGLE_ROOT }),
    initialId: "ws-alpha-two",
    onClose: () => {
      closed += 1;
    },
  });
  try {
    assert.ok((explicit.container.textContent ?? "").includes("编辑工作区"));
    assert.strictEqual(explicit.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Alpha Two");
    assert.ok(!(explicit.container.textContent ?? "").includes("Alpha One"), "显式 initialId 优先于 currentId");
    assert.strictEqual(explicit.container.querySelector(".ws-row"), null);
    assert.strictEqual(explicit.container.querySelector('button[title="返回工作区列表"]'), null);
    assert.deepStrictEqual(lastRequest().operation, { kind: "check", folders: [ALPHA] });
  } finally {
    explicit.unmount();
  }

  frames.length = 0;
  let chooserClosed = 0;
  const chooser = mountPanel({
    workspace: workspaceView(management({ currentId: undefined }), { roots: SINGLE_ROOT }),
    onClose: () => {
      chooserClosed += 1;
    },
  });
  try {
    const text = chooser.container.textContent ?? "";
    assert.ok(text.includes("Alpha One") && text.includes("Alpha Two"));
    assert.ok(!text.includes("Beta") && !text.includes("Gamma"));
    assert.ok(!text.includes("当前 VS Code") && !text.includes("全部 DSH"));
    assert.strictEqual(chooser.container.querySelector(".ws-scope"), null);
    assert.strictEqual(chooser.container.querySelector('button[title="返回工作区列表"]'), null);
    assert.strictEqual(chooser.container.querySelectorAll(".ws-row").length, 2, "只列该根的两个 ID");
    assert.strictEqual(requests().length, 0, "同根多 ID 选择页不发写请求");

    const search = chooser.container.querySelector<HTMLInputElement>(".drawer-search")!;
    typeInto(search, "beta");
    assert.ok((chooser.container.textContent ?? "").includes("没有匹配的工作区"));
    assert.ok(!(chooser.container.textContent ?? "").includes("Beta"));
    typeInto(search, "alpha");
    assert.strictEqual(chooser.container.querySelectorAll(".ws-row").length, 2);
    typeInto(search, "");

    click(rowButton(chooser.container, "Alpha Two"));
    assert.ok((chooser.container.textContent ?? "").includes("编辑工作区"));
    assert.strictEqual(chooser.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Alpha Two");
    assert.strictEqual(chooser.container.querySelector('button[title="返回工作区列表"]'), null, "单根选择后也不能回列表");
    assert.deepStrictEqual(lastRequest().operation, { kind: "check", folders: [ALPHA] });
    click(buttonByText(chooser.container, "取消"));
    assert.strictEqual(chooserClosed, 1, "单根从选择页进入编辑后取消回聊天");
    assert.ok(!requests().some((request) => request.operation.kind === "save"));
  } finally {
    chooser.unmount();
  }

  // currentId 指向根外：同根多 ID 仍只让选该根 ID。
  const outsideCurrent = mountPanel({
    workspace: workspaceView(management({ currentId: "ws-beta" }), { roots: SINGLE_ROOT }),
    onClose: () => {},
  });
  try {
    const text = outsideCurrent.container.textContent ?? "";
    assert.ok(text.includes("Alpha One") && text.includes("Alpha Two"));
    assert.ok(!text.includes("Beta") && !text.includes("Gamma"));
    assert.strictEqual(outsideCurrent.container.querySelectorAll(".ws-row").length, 2);
    assert.strictEqual(outsideCurrent.container.querySelector(".ws-input"), null);
  } finally {
    outsideCurrent.unmount();
  }
}

// ---------- 4k. 单根未注册本机根：预填新建草稿、不自动写入、保存 / 关闭回聊天 ----------

{
  frames.length = 0;
  let closed = 0;
  const props: PanelProps = {
    workspace: workspaceView(management(), { roots: [ROOT_NEW], path: NEW_ROOT }),
    onClose: () => {
      closed += 1;
    },
  };
  const mounted = mountPanel(props);
  try {
    const text = mounted.container.textContent ?? "";
    assert.ok(text.includes("新建工作区"));
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value, "new-root");
    assert.ok(text.includes(NEW_ROOT));
    assert.strictEqual(mounted.container.querySelector(".ws-row"), null);
    assert.strictEqual(mounted.container.querySelector('button[title="返回工作区列表"]'), null);
    assert.strictEqual(mounted.container.querySelector(".ws-scope"), null);
    assert.deepStrictEqual(requests().map((request) => request.operation), [
      { kind: "check", folders: [NEW_ROOT] },
    ], "只校验目录，不自动保存");
    assert.ok(!requests().some((request) => request.operation.kind === "save"));
    mounted.rerender({ ...props, result: resultFor(lastRequest(), { unavailable: [] }) });

    click(buttonByTitle(mounted.container, "关闭"));
    const confirm = mounted.container.querySelector<HTMLDivElement>(".ws-confirm-card");
    assert.ok(confirm, "预填草稿关闭前确认");
    click(buttonByText(confirm, "继续编辑"));
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value, "new-root");

    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "My New");
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    assert.deepStrictEqual(save.operation, { kind: "save", title: "My New", folders: [NEW_ROOT] });
    assert.ok(!("base" in save.operation));
    mounted.rerender({
      ...props,
      result: resultFor(save, {
        saved: {
          workspaceId: "ws-new",
          title: "My New",
          path: NEW_ROOT,
          sessionCount: 0,
          folders: [NEW_ROOT],
        },
      }),
    });
    assert.strictEqual(closed, 1, "单根新建保存成功回聊天");
  } finally {
    mounted.unmount();
  }
}

// ---------- 4l. 单根远端未匹配：只显示提示，不建本机目录 / 草稿 ----------

{
  frames.length = 0;
  const textsZh = dictionaryFor("zh");
  const mounted = mountPanel({
    workspace: workspaceView(management({ local: false }), { roots: [ROOT_NEW], path: NEW_ROOT }),
    onClose: () => {},
  });
  try {
    const text = mounted.container.textContent ?? "";
    assert.ok(text.includes(textsZh.workspaceCurrentScopeEmpty));
    assert.ok(text.includes(textsZh.workspaceRemoteNote));
    assert.strictEqual(mounted.container.querySelector(".ws-input"), null, "远端未匹配不进入新建草稿");
    assert.strictEqual(mounted.container.querySelector(".ws-edit-body"), null);
    assert.strictEqual(mounted.container.querySelector(".ws-row"), null);
    assert.strictEqual(mounted.container.querySelector(".ws-scope"), null);
    assert.strictEqual(
      buttonByTitle(mounted.container, textsZh.workspaceNewDisabled).disabled,
      true,
    );
    assert.strictEqual(requests().length, 0, "远端未匹配不校验本机目录也不保存");
  } finally {
    mounted.unmount();
  }

  // 根外 initialId 不能把远端未匹配根变成编辑。
  const leaked = mountPanel({
    workspace: workspaceView(management({ local: false }), { roots: [ROOT_NEW] }),
    initialId: "ws-alpha",
    onClose: () => {},
  });
  try {
    assert.ok((leaked.container.textContent ?? "").includes(textsZh.workspaceCurrentScopeEmpty));
    assert.strictEqual(leaked.container.querySelector(".ws-input"), null);
    assert.ok(!(leaked.container.textContent ?? "").includes("Alpha One"));
  } finally {
    leaked.unmount();
  }
}

// ---------- 4m. 根集合变化：不串草稿，目标仍有效时不重置 ----------

{
  frames.length = 0;
  const props: PanelProps = {
    workspace: workspaceView(management(), { roots: SINGLE_ROOT }),
    onClose: () => {},
  };
  const mounted = mountPanel(props);
  try {
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Alpha One");
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Alpha Draft");
    const before = requests().length;
    assert.strictEqual(before, 1);

    // 增加第二个根：当前编辑的 ALPHA 仍在范围内，保留草稿、不重新校验。
    mounted.rerender({
      ...props,
      workspace: workspaceView(management(), { roots: [ROOT_ALPHA, ROOT_BETA] }),
    });
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Alpha Draft",
      "加根保留当前根草稿",
    );
    assert.ok(buttonByTitle(mounted.container, "返回工作区列表"), "多根编辑出现返回列表");
    assert.strictEqual(requests().length, before, "目标仍在范围内不重新校验 / 重置");

    // 切到只开 BETA 的单根：旧根草稿不能串到新根的目标上。
    mounted.rerender({
      ...props,
      workspace: workspaceView(management(), { roots: [ROOT_BETA] }),
    });
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Beta",
      "旧根草稿不串到新根",
    );
    assert.ok(!(mounted.container.textContent ?? "").includes("Alpha Draft"));
    assert.ok((mounted.container.textContent ?? "").includes(BETA));
    assert.strictEqual(mounted.container.querySelector('button[title="返回工作区列表"]'), null);
    assert.deepStrictEqual(lastRequest().operation, { kind: "check", folders: [BETA] }, "新根重新排队目录校验");
    assert.ok(requests().length > before);
  } finally {
    mounted.unmount();
  }
}

{
  frames.length = 0;
  const props: PanelProps = {
    workspace: workspaceView(management(), { roots: [ROOT_NEW], path: NEW_ROOT }),
    onClose: () => {},
  };
  const mounted = mountPanel(props);
  try {
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value, "new-root");
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "New Root Draft");
    const before = requests().length;

    // 锚定的 NEW_ROOT 仍在：保留预填新建草稿，不重置。
    mounted.rerender({
      ...props,
      workspace: workspaceView(management(), { roots: [ROOT_NEW, ROOT_BETA] }),
    });
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "New Root Draft",
      "锚定根仍在时保留新建草稿",
    );
    assert.ok((mounted.container.textContent ?? "").includes(NEW_ROOT));
    assert.strictEqual(requests().length, before);
    assert.ok(buttonByTitle(mounted.container, "返回工作区列表"));

    // 锚定的根被移除：未注册根的新建草稿不能串到新根。
    mounted.rerender({
      ...props,
      workspace: workspaceView(management(), { roots: [ROOT_BETA] }),
    });
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Beta",
      "未注册根的新建草稿不串到新根",
    );
    assert.ok(!(mounted.container.textContent ?? "").includes("New Root Draft"));
    assert.ok(!(mounted.container.textContent ?? "").includes(NEW_ROOT));
    assert.deepStrictEqual(lastRequest().operation, { kind: "check", folders: [BETA] });
  } finally {
    mounted.unmount();
  }
}

{
  frames.length = 0;
  const props: PanelProps = {
    workspace: workspaceView(management(), { roots: ROOTS }),
    onClose: () => {},
  };
  const mounted = mountPanel(props);
  try {
    const search = mounted.container.querySelector<HTMLInputElement>(".drawer-search")!;
    typeInto(search, "alpha");
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 2);
    // 同一根集合仅顺序变化：不重置搜索与列表。
    mounted.rerender({
      ...props,
      workspace: workspaceView(management(), { roots: [ROOT_NEW, ROOT_ALPHA] }),
    });
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".drawer-search")!.value,
      "alpha",
      "根集合重排不重置搜索",
    );
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 2);
    assert.strictEqual(requests().length, 0);

    typeInto(mounted.container.querySelector<HTMLInputElement>(".drawer-search")!, "");
    // 多根列表切到单根：currentId 优先直达编辑。
    mounted.rerender({
      ...props,
      workspace: workspaceView(management(), { roots: SINGLE_ROOT }),
    });
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Alpha One");
    assert.strictEqual(mounted.container.querySelector('button[title="返回工作区列表"]'), null);
    assert.deepStrictEqual(lastRequest().operation, { kind: "check", folders: [ALPHA, SHARED] });
  } finally {
    mounted.unmount();
  }
}

// 保存把主目录切到根外（partial）：快照先到也不能把编辑切走、丢掉 save 回执与重试。
{
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    const sharedMenuButton = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="目录操作：${SHARED}"]`,
    )!;
    click(sharedMenuButton);
    const menu = mounted.container.querySelector<HTMLDivElement>(".ws-folder-menu")!;
    click(buttonByText(menu, "设为主目录"));
    assert.deepStrictEqual(lastRequest().operation, {
      kind: "check",
      folders: [SHARED, ALPHA],
    });
    const mainCheck = lastRequest();
    mounted.rerender({
      ...opened.props,
      workspace: workspaceView(management()),
      result: resultFor(mainCheck, { unavailable: [] }),
    });
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    assert.strictEqual(save.operation.kind, "save");
    assert.strictEqual(save.operation.kind === "save" ? save.operation.title : "", "Alpha One");
    // 服务端已把主目录落到根外 SHARED，但目录保存失败（partial）：saved 是根外主目录。
    const saved: ManagedWorkspace = {
      workspaceId: "ws-alpha",
      title: "Alpha One",
      path: SHARED,
      sessionCount: 3,
      folders: [ALPHA],
    };
    const moved = management({
      items: management().items.map((entry) =>
        entry.workspaceId === "ws-alpha" ? saved : entry,
      ),
    });
    mounted.rerender({
      ...opened.props,
      workspace: workspaceView(moved),
      result: resultFor(save, { error: "partial", saved }),
    });
    assert.ok((mounted.container.textContent ?? "").includes("名称已保存，但目录保存失败"));
    assert.ok((mounted.container.textContent ?? "").includes("编辑工作区"), "partial 后仍停在该编辑");
    assert.strictEqual(mounted.container.querySelector(".ws-row"), null);
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Alpha One");
    // 自动 check 回执落地后重试：base 是 partial 返回的 saved，回执没有被快照切换吞掉。
    const check = lastRequest();
    assert.strictEqual(check.operation.kind, "check");
    mounted.rerender({ ...opened.props, workspace: workspaceView(moved), result: resultFor(check, { unavailable: [] }) });
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, false, "partial 后可重试保存");
    click(buttonByText(mounted.container, "保存"));
    const retry = lastRequest();
    assert.strictEqual(retry.operation.kind, "save");
    assert.deepStrictEqual(retry.operation.kind === "save" ? retry.operation.base : undefined, saved);
  } finally {
    mounted.unmount();
  }
}

// ---------- 4n. 多根 / 无根显式有效 ID 直达后的保存、取消与列表返回 ----------

{
  frames.length = 0;
  let closed = 0;
  const multi = mountPanel({
    workspace: workspaceView(management(), { roots: ROOTS }),
    initialId: "ws-alpha",
    onClose: () => {
      closed += 1;
    },
  });
  try {
    assert.ok((multi.container.textContent ?? "").includes("编辑工作区"));
    assert.ok(buttonByTitle(multi.container, "返回工作区列表"), "多根直达仍可返回根范围列表");
    assert.strictEqual(multi.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Alpha One");
    click(buttonByText(multi.container, "取消"));
    assert.strictEqual(closed, 1, "多根直达取消回聊天");
  } finally {
    multi.unmount();
  }

  frames.length = 0;
  let savedClosed = 0;
  const noRootsProps: PanelProps = {
    workspace: workspaceView(management(), { roots: [] }),
    initialId: "ws-beta",
    onClose: () => {
      savedClosed += 1;
    },
  };
  const noRoots = mountPanel(noRootsProps);
  try {
    assert.strictEqual(noRoots.container.querySelector<HTMLInputElement>(".ws-input")!.value, "Beta");
    assert.ok(!(noRoots.container.textContent ?? "").includes("Gamma"));
    assert.deepStrictEqual(lastRequest().operation, { kind: "check", folders: [BETA] });
    noRoots.rerender({ ...noRootsProps, result: resultFor(lastRequest(), { unavailable: [] }) });
    typeInto(noRoots.container.querySelector<HTMLInputElement>(".ws-input")!, "Beta Renamed");
    click(buttonByText(noRoots.container, "保存"));
    const save = lastRequest();
    assert.strictEqual(save.operation.kind, "save");
    noRoots.rerender({
      ...noRootsProps,
      result: resultFor(save, {
        saved: item({ workspaceId: "ws-beta", title: "Beta Renamed", path: BETA, folders: [BETA] }),
      }),
    });
    assert.strictEqual(savedClosed, 1, "无根直达保存成功回聊天");
  } finally {
    noRoots.unmount();
  }
}

// 无根从列表进入编辑：保存成功回列表；取消回列表。
{
  frames.length = 0;
  let closed = 0;
  const props: PanelProps = {
    workspace: workspaceView(management(), { roots: [] }),
    onClose: () => {
      closed += 1;
    },
  };
  const mounted = mountPanel(props);
  try {
    click(rowButton(mounted.container, "Beta"));
    assert.deepStrictEqual(lastRequest().operation, { kind: "check", folders: [BETA] });
    mounted.rerender({ ...props, result: resultFor(lastRequest(), { unavailable: [] }) });
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Beta Renamed");
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    const renamedMg = management({
      items: management().items.map((entry) =>
        entry.workspaceId === "ws-beta" ? { ...entry, title: "Beta Renamed" } : entry,
      ),
    });
    mounted.rerender({
      ...props,
      workspace: workspaceView(renamedMg, { roots: [] }),
      result: resultFor(save, {
        saved: item({ workspaceId: "ws-beta", title: "Beta Renamed", path: BETA, folders: [BETA] }),
      }),
    });
    assert.strictEqual(closed, 0, "无根从列表保存后不关闭抽屉");
    assert.ok((mounted.container.textContent ?? "").includes("工作区管理"));
    assert.ok((mounted.container.textContent ?? "").includes("Beta Renamed"));
    assert.strictEqual(mounted.container.querySelector(".ws-input"), null);
  } finally {
    mounted.unmount();
  }
}

// ---------- 4o. 无根列表的 ＋ 打开空草稿，目录由管理页选择器确认；有根仍预填 ----------

{
  frames.length = 0;
  const props = freshProps({ workspace: workspaceView(management(), { roots: [] }) });
  const mounted = mountPanel(props);
  try {
    click(buttonByTitle(mounted.container, "新建工作区"));
    const nameInput = mounted.container.querySelector<HTMLInputElement>(".ws-input");
    assert.ok(nameInput, "无根新建进入编辑视图");
    assert.strictEqual(nameInput.value, "", "无根新建不预填聊天 cwd 作为标题");
    assert.strictEqual(mounted.container.querySelector(".ws-folder"), null, "无根新建不预填聊天 cwd 作为目录");
    assert.ok((mounted.container.textContent ?? "").includes("还没有目录，请添加文件夹。"));
    assert.ok(!(mounted.container.textContent ?? "").includes(ALPHA), "草稿里不出现聊天 cwd");
    assert.strictEqual(requests().length, 0, "空草稿不发 check，也不自动保存");
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);

    click(buttonByText(mounted.container, "添加文件夹"));
    const pick = lastRequest();
    assert.deepStrictEqual(pick.operation, { kind: "pick" });
    const picked = "/work/picked";
    mounted.rerender({ ...props, result: resultFor(pick, { path: picked }) });
    assert.ok((mounted.container.textContent ?? "").includes(picked));
    assert.deepStrictEqual(lastRequest().operation, { kind: "check", folders: [picked] });
    mounted.rerender({
      ...props,
      result: resultFor(lastRequest(), { unavailable: [] }),
    });

    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Brand New");
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, false);
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    assert.deepStrictEqual(save.operation, {
      kind: "save",
      title: "Brand New",
      folders: [picked],
    });
    assert.ok(!("base" in save.operation), "无根新建不带基线");
    assert.strictEqual(
      requests().filter((request) => request.operation.kind === "save").length,
      1,
      "只有用户点保存才发 save",
    );
  } finally {
    mounted.unmount();
  }
}

{
  frames.length = 0;
  const mounted = mountPanel(freshProps());
  try {
    click(buttonByTitle(mounted.container, "新建工作区"));
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "alpha",
      "有根时仍按当前根预填标题",
    );
    assert.ok((mounted.container.querySelector(".ws-folder")?.textContent ?? "").includes(ALPHA));
    assert.deepStrictEqual(lastRequest().operation, { kind: "check", folders: [ALPHA] });
  } finally {
    mounted.unmount();
  }
}

// ---------- 4p. 缺环境只改名称时环境增量到达：补全基线与目录并保留输入标题 ----------

{
  frames.length = 0;
  const missing = item({ folders: undefined, environmentId: undefined });
  const missingMg = management({
    items: management().items.map((entry) =>
      entry.workspaceId === "ws-alpha" ? missing : entry,
    ),
  });
  const props = freshProps({ workspace: workspaceView(missingMg, { roots: SINGLE_ROOT }) });
  const mounted = mountPanel(props);
  try {
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Alpha One",
    );
    assert.ok(!(mounted.container.textContent ?? "").includes("正在读取工作区的目录信息"));
    const initialCheck = lastRequest();
    assert.deepStrictEqual(initialCheck.operation, { kind: "check", folders: [ALPHA] });
    mounted.rerender({ ...props, result: resultFor(initialCheck, { unavailable: [] }) });

    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Local Rename");
    // 用户改完名称后，一次 check 失败留下普通错误；随后环境增量到达应清掉它。
    act(() => {
      dom.window.dispatchEvent(new dom.window.Event("focus"));
    });
    const failedCheck = lastRequest();
    assert.strictEqual(failedCheck.operation.kind, "check");
    mounted.rerender({ ...props, result: resultFor(failedCheck, { error: "denied" }) });
    assert.ok(
      (mounted.container.textContent ?? "").includes("没有权限执行此操作"),
      "缺环境期间旧 check 的普通错误先显示",
    );
    const arrived = item({ environmentId: "env-alpha", folders: [ALPHA, SHARED] });
    const arrivedMg = management({
      items: management().items.map((entry) =>
        entry.workspaceId === "ws-alpha" ? arrived : entry,
      ),
    });
    mounted.rerender({
      ...props,
      workspace: workspaceView(arrivedMg, { roots: SINGLE_ROOT }),
    });

    assert.ok(
      !(mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"),
      "缺环境的身份兼容增量不应误判冲突",
    );
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Local Rename",
      "补全基线后保留用户输入标题",
    );
    assert.strictEqual(mounted.container.querySelectorAll(".ws-folder").length, 2, "补全完整目录");
    assert.ok((mounted.container.textContent ?? "").includes(SHARED));
    assert.ok(
      !(mounted.container.textContent ?? "").includes("没有权限执行此操作"),
      "环境补齐后清掉过时的非阻断 check 错误",
    );
    const completionCheck = lastRequest();
    assert.deepStrictEqual(completionCheck.operation, {
      kind: "check",
      folders: [ALPHA, SHARED],
    });
    mounted.rerender({
      ...props,
      workspace: workspaceView(arrivedMg, { roots: SINGLE_ROOT }),
      result: resultFor(completionCheck, { unavailable: [] }),
    });
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, false);
    assert.ok(
      !requests().some((request) => request.operation.kind === "save"),
      "环境增量到达不自动提交保存",
    );
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    assert.deepStrictEqual(save.operation, {
      kind: "save",
      base: arrived,
      title: "Local Rename",
      folders: [ALPHA, SHARED],
    });
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
    assert.ok(!(mounted.container.textContent ?? "").includes("正在保存"), "保存在途时按钮不切换文案");
  } finally {
    mounted.unmount();
  }
}

// ---------- 4p2. 旧 check 在途时环境补齐：旧目录的迟到错误不应用，新目录仍重新校验 ----------

{
  frames.length = 0;
  const missing = item({ folders: undefined, environmentId: undefined });
  const missingMg = management({
    items: management().items.map((entry) =>
      entry.workspaceId === "ws-alpha" ? missing : entry,
    ),
  });
  const props = freshProps({ workspace: workspaceView(missingMg, { roots: SINGLE_ROOT }) });
  const mounted = mountPanel(props);
  try {
    const oldCheck = lastRequest();
    assert.deepStrictEqual(oldCheck.operation, { kind: "check", folders: [ALPHA] });
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Local Rename");
    const arrived = item({ environmentId: "env-alpha", folders: [ALPHA, SHARED] });
    const arrivedMg = management({
      items: management().items.map((entry) =>
        entry.workspaceId === "ws-alpha" ? arrived : entry,
      ),
    });
    mounted.rerender({
      ...props,
      workspace: workspaceView(arrivedMg, { roots: SINGLE_ROOT }),
    });
    assert.strictEqual(mounted.container.querySelectorAll(".ws-folder").length, 2);
    assert.strictEqual(requests().length, 1, "旧 check 仍在途，新目录校验等它落地后再发");

    // 旧目录 [ALPHA] 的迟到 stale 失败回执：不得写入，也不得拦住新草稿。
    mounted.rerender({
      ...props,
      workspace: workspaceView(arrivedMg, { roots: SINGLE_ROOT }),
      result: resultFor(oldCheck, { error: "stale" }),
    });
    assert.ok(
      !(mounted.container.textContent ?? "").includes(dictionaryFor("zh").workspaceErrStale),
      "旧目录的迟到错误不应用",
    );
    assert.ok(!(mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    const freshCheck = lastRequest();
    assert.notStrictEqual(freshCheck.requestId, oldCheck.requestId);
    assert.deepStrictEqual(
      freshCheck.operation,
      { kind: "check", folders: [ALPHA, SHARED] },
      "目录变化后仍会按新目录重新发校验",
    );
    assert.strictEqual(requests().filter((request) => request.operation.kind === "check").length, 2);

    mounted.rerender({
      ...props,
      workspace: workspaceView(arrivedMg, { roots: SINGLE_ROOT }),
      result: resultFor(freshCheck, { unavailable: [] }),
    });
    assert.strictEqual(
      buttonByText(mounted.container, "保存").disabled,
      false,
      "旧 check 的 stale 不阻断新草稿",
    );
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    assert.deepStrictEqual(save.operation, {
      kind: "save",
      base: arrived,
      title: "Local Rename",
      folders: [ALPHA, SHARED],
    });
  } finally {
    mounted.unmount();
  }
}

{
  // 真实并发（服务端标题已变）不补全，有草稿时仍拦。
  frames.length = 0;
  const missing = item({ folders: undefined, environmentId: undefined });
  const missingMg = management({
    items: management().items.map((entry) =>
      entry.workspaceId === "ws-alpha" ? missing : entry,
    ),
  });
  const props = freshProps({ workspace: workspaceView(missingMg, { roots: SINGLE_ROOT }) });
  const mounted = mountPanel(props);
  try {
    mounted.rerender({
      ...props,
      result: resultFor(lastRequest(), { unavailable: [] }),
    });
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Local Rename");
    const concurrent = item({
      title: "Server Changed",
      environmentId: "env-alpha",
      folders: [ALPHA, SHARED],
    });
    const concurrentMg = management({
      items: management().items.map((entry) =>
        entry.workspaceId === "ws-alpha" ? concurrent : entry,
      ),
    });
    mounted.rerender({
      ...props,
      workspace: workspaceView(concurrentMg, { roots: SINGLE_ROOT }),
    });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Local Rename",
    );
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
  } finally {
    mounted.unmount();
  }
}

{
  // 环境换 ID 不补全，有草稿时仍拦。
  frames.length = 0;
  const firstEnv = item({ environmentId: "env-1", folders: [ALPHA, SHARED] });
  const firstMg = management({
    items: management().items.map((entry) =>
      entry.workspaceId === "ws-alpha" ? firstEnv : entry,
    ),
  });
  const props = freshProps({ workspace: workspaceView(firstMg, { roots: SINGLE_ROOT }) });
  const mounted = mountPanel(props);
  try {
    mounted.rerender({
      ...props,
      result: resultFor(lastRequest(), { unavailable: [] }),
    });
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Local Rename");
    const secondEnv = item({ environmentId: "env-2", folders: [ALPHA, SHARED] });
    const secondMg = management({
      items: management().items.map((entry) =>
        entry.workspaceId === "ws-alpha" ? secondEnv : entry,
      ),
    });
    mounted.rerender({
      ...props,
      workspace: workspaceView(secondMg, { roots: SINGLE_ROOT }),
    });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Local Rename",
    );
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
  } finally {
    mounted.unmount();
  }
}

// ---------- 4q. stale + saved：更新基线、保留草稿并保持冲突阻断；非保存错误不能覆盖 ----------

{
  frames.length = 0;
  const envItem = item({ environmentId: "env-1" });
  const startMg = management({
    items: management().items.map((entry) =>
      entry.workspaceId === "ws-alpha" ? envItem : entry,
    ),
  });
  const props: PanelProps = { workspace: workspaceView(startMg), onClose: () => {} };
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Alpha Renamed");
    const sharedMenuButton = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="目录操作：${SHARED}"]`,
    )!;
    click(sharedMenuButton);
    const menu = mounted.container.querySelector<HTMLDivElement>(".ws-folder-menu")!;
    click(buttonByText(menu, "设为主目录"));
    const folderCheck = lastRequest();
    assert.deepStrictEqual(folderCheck.operation, { kind: "check", folders: [SHARED, ALPHA] });
    mounted.rerender({ ...opened.props, result: resultFor(folderCheck, { unavailable: [] }) });
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    assert.strictEqual(save.operation.kind, "save");
    assert.deepStrictEqual(save.operation.kind === "save" ? save.operation.folders : undefined, [
      SHARED,
      ALPHA,
    ]);

    // 改名已成功写入，但目录尚未保存时被其他窗口并发修改：saved 是最新可信行。
    const saved = item({ title: "Alpha Renamed", environmentId: "env-1" });
    assert.deepStrictEqual(saved.folders, [ALPHA, SHARED]);
    mounted.rerender({ ...opened.props, result: resultFor(save, { error: "stale", saved }) });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Alpha Renamed",
      "保留用户标题",
    );
    assert.ok(
      [...mounted.container.querySelectorAll(".ws-folder")][0]?.textContent?.includes(SHARED),
      "保留用户未保存的目录顺序草稿",
    );
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true, "禁止直接覆盖他人修改");
    assert.strictEqual(
      requests().filter((request) => request.operation.kind === "save").length,
      1,
      "stale + saved 不自动提交",
    );

    // stale + saved 后的目录校验失败不能把冲突提示覆盖成可保存状态。
    const afterStaleCheck = lastRequest();
    assert.strictEqual(afterStaleCheck.operation.kind, "check");
    mounted.rerender({
      ...opened.props,
      result: resultFor(afterStaleCheck, { error: "failed" }),
    });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);

    // 窗口重新聚焦触发 check，其错误同样不能覆盖阻断态。
    act(() => {
      dom.window.dispatchEvent(new dom.window.Event("focus"));
    });
    const focusCheck = lastRequest();
    assert.strictEqual(focusCheck.operation.kind, "check");
    assert.notStrictEqual(focusCheck.requestId, afterStaleCheck.requestId);
    mounted.rerender({
      ...opened.props,
      result: resultFor(focusCheck, { error: "unavailable" }),
    });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);

    // pick 失败不能覆盖阻断态。
    click(buttonByText(mounted.container, "添加文件夹"));
    const pick = lastRequest();
    assert.strictEqual(pick.operation.kind, "pick");
    mounted.rerender({ ...opened.props, result: resultFor(pick, { error: "denied" }) });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.ok(!(mounted.container.textContent ?? "").includes("没有权限执行此操作"));
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);

    // reveal 失败不能覆盖阻断态。
    const sharedMenuAgain = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="目录操作：${SHARED}"]`,
    )!;
    click(sharedMenuAgain);
    const menuAgain = mounted.container.querySelector<HTMLDivElement>(".ws-folder-menu")!;
    click(buttonByText(menuAgain, "在资源管理器显示"));
    const reveal = lastRequest();
    assert.strictEqual(reveal.operation.kind, "reveal");
    mounted.rerender({ ...opened.props, result: resultFor(reveal, { error: "failed" }) });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);

    // 服务端快照到达 saved：恰等于重置后的基线，也不能自动清除冲突保护或吞掉草稿。
    const savedMg = management({
      items: management().items.map((entry) =>
        entry.workspaceId === "ws-alpha" ? saved : entry,
      ),
    });
    mounted.rerender({ ...opened.props, workspace: workspaceView(savedMg) });
    assert.ok(
      (mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"),
      "基线已重置也不能因快照等于基线而自动恢复保存",
    );
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
    assert.ok(
      [...mounted.container.querySelectorAll(".ws-folder")][0]?.textContent?.includes(SHARED),
      "快照到达后仍保留未保存的目录草稿",
    );

    // 只有用户显式重新加载才解除阻断，并取当前快照作为新基线。
    click(buttonByText(mounted.container, "重新加载"));
    const confirm = mounted.container.querySelector<HTMLDivElement>(".ws-confirm-card")!;
    assert.ok(confirm);
    click(buttonByText(confirm, "放弃更改"));
    assert.ok(!(mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Alpha Renamed",
    );
    assert.ok(
      [...mounted.container.querySelectorAll(".ws-folder")][0]?.textContent?.includes(ALPHA),
      "重新加载取服务端当前目录顺序",
    );
    const reloadCheck = lastRequest();
    assert.deepStrictEqual(reloadCheck.operation, {
      kind: "check",
      folders: [ALPHA, SHARED],
    });
    mounted.rerender({
      ...opened.props,
      workspace: workspaceView(savedMg),
      result: resultFor(reloadCheck, { unavailable: [] }),
    });
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Alpha Again");
    click(buttonByText(mounted.container, "保存"));
    const retry = lastRequest();
    assert.strictEqual(retry.operation.kind, "save");
    assert.deepStrictEqual(
      retry.operation.kind === "save" ? retry.operation.base : undefined,
      saved,
      "stale + saved 的 saved 已成为后续保存基线",
    );
  } finally {
    mounted.unmount();
  }
}

{
  // 仅改名成功、草稿与 saved 一致：基线确实已更新（取消不再弹未保存确认）。
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Alpha Renamed");
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    const saved = item({ title: "Alpha Renamed" });
    mounted.rerender({ ...opened.props, result: resultFor(save, { error: "stale", saved }) });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Alpha Renamed",
    );
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
    click(buttonByText(mounted.container, "取消"));
    assert.strictEqual(
      mounted.container.querySelector(".ws-confirm-card"),
      null,
      "草稿与 saved 基线一致，不再提示未保存",
    );
    assert.ok((mounted.container.textContent ?? "").includes("工作区管理"));
    assert.strictEqual(mounted.container.querySelector(".ws-input"), null);
  } finally {
    mounted.unmount();
  }
}

{
  // 仅 stale（无权限 / 换线 / 删除）：仍阻断保存，且不能被后续 check 错误覆盖。
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    typeInto(mounted.container.querySelector<HTMLInputElement>(".ws-input")!, "Draft");
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    mounted.rerender({ ...opened.props, result: resultFor(save, { error: "stale" }) });
    const staleText = dictionaryFor("zh").workspaceErrStale;
    assert.ok((mounted.container.textContent ?? "").includes(staleText));
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>(".ws-input")!.value,
      "Draft",
    );
    act(() => {
      dom.window.dispatchEvent(new dom.window.Event("focus"));
    });
    const check = lastRequest();
    assert.strictEqual(check.operation.kind, "check");
    mounted.rerender({ ...opened.props, result: resultFor(check, { error: "denied" }) });
    assert.ok((mounted.container.textContent ?? "").includes(staleText));
    assert.ok(!(mounted.container.textContent ?? "").includes("没有权限执行此操作"));
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
  } finally {
    mounted.unmount();
  }
}

dom.window.close();
console.log("workspacePanel.test: 工作区管理抽屉离线回归通过 ✓");
