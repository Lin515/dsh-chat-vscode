/**
 * 工作区管理入口的离线回归。
 *
 * 覆盖：
 * - 新会话目录菜单的 +N、同路径多 ID 工作区分别显示、switchRoot 携带 workspaceId；
 * - 菜单底部「管理当前工作区…」只在管理快照存在时出现，未注册根 / 歧义路径只开列表；
 * - 已有会话目录详情只在明确归属且非远端执行主机时可点，不提供更换目录；
 * - 工作区管理抽屉的 generation / initialId key、result 单槽与丢失能力关闭 / 恢复；
 * - 中英文文案都走词典。
 *
 * 不连接 DSH、不发真实消息。运行：npm test（已登记到离线脚本入口）。
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { DirectoryOption, SessionSummaryView, WorkspaceView } from "../src/shared/chat";
import type { ManagedWorkspace, WorkspaceManagement } from "../src/shared/workspaceManagement";
import { workspaceDirView } from "../src/webview/composerDir";
import { dictionaryFor, TextsContext } from "../src/webview/texts";
import {
  currentManagedWorkspace,
  explicitManagedWorkspace,
  managedSessionDirBadge,
  managementHasMultipleDirectories,
  sessionWorkspaceAttribution,
  workspaceAdditionalCount,
  workspaceAdditionalFolders,
  workspaceFolders,
  workspaceRootChoices,
  workspaceRootSwitch,
} from "../src/webview/workspaceEntry";
import {
  draftFromWorkspace,
  normalizeWorkspacePath,
  uniqueWorkspaceFolders,
  workspaceAdditionalCount as editorWorkspaceAdditionalCount,
  workspaceAdditionalFolders as editorWorkspaceAdditionalFolders,
  workspaceDraftDirty,
  workspaceFolderCount,
  workspaceFoldersOf,
  workspaceSaveOperation,
} from "../src/webview/workspaceEditor";
import {
  initialState,
  isPanelKind,
  PANEL_KINDS,
  reducer,
  type AppState,
} from "../src/webview/state";

// `bridge.ts` 在模块求值期挂 window 监听：无头环境补一个最小 window（先于动态 import）。
(globalThis as { window?: unknown }).window = {
  addEventListener: () => {},
  removeEventListener: () => {},
  acquireVsCodeApi: () => ({ postMessage: () => {}, getState: () => undefined, setState: () => {} }),
};
const { EmptyMeta, WorkspaceDirDetails, WorkspaceMenu } = await import(
  "../src/webview/components/EmptyMeta"
);

const root = process.cwd();
const read = (...parts: string[]): string => readFileSync(join(root, ...parts), "utf8");

const dir = (path: string): DirectoryOption => ({
  path,
  name: path.split(/[/\\]/u).filter(Boolean).pop() ?? path,
});
const workspaceOf = (
  workspaceId: string,
  path: string,
  title: string,
  over: Partial<ManagedWorkspace> = {},
): ManagedWorkspace => ({
  workspaceId,
  title,
  path,
  sessionCount: 0,
  ...over,
});
const managementOf = (
  items: ManagedWorkspace[],
  over: Partial<WorkspaceManagement> = {},
): WorkspaceManagement => ({
  generation: 7,
  items,
  local: true,
  ...over,
});
const workspaceView = (
  management: WorkspaceManagement | undefined,
  over: Partial<WorkspaceView> = {},
): WorkspaceView => ({
  path: "/work/alpha",
  locked: true,
  roots: [dir("/work/alpha"), dir("/work/beta")],
  ...(management === undefined ? {} : { management }),
  ...over,
});
const summary = (over: Partial<SessionSummaryView> = {}): SessionSummaryView => ({
  id: "s1",
  title: "Session",
  updatedAt: 1,
  running: false,
  blank: false,
  cwd: "/work/alpha",
  ...over,
});

// ---------- 1. 附加目录计数：缺 folders 不猜；主目录不重复计数 ----------
{
  const full = workspaceOf("w1", "/work/alpha", "Alpha", {
    folders: ["/work/alpha", "/work/alpha-docs", "/work/alpha-tests"],
  });
  assert.deepEqual(workspaceAdditionalFolders(full), ["/work/alpha-docs", "/work/alpha-tests"]);
  assert.equal(workspaceAdditionalCount(full), 2, "folders 含主目录时 +N 只数附加目录");
  const extrasOnly = workspaceOf("w2", "/work/alpha", "Alpha", {
    folders: ["/work/alpha-docs", "/work/alpha-tests"],
  });
  assert.equal(workspaceAdditionalCount(extrasOnly), 2, "folders 只给附加目录时同样计数");
  assert.equal(
    workspaceAdditionalCount(workspaceOf("w3", "/work/alpha", "Alpha")),
    0,
    "环境未到齐（folders 缺省）时不把主目录当附加目录",
  );
  assert.equal(
    workspaceAdditionalCount(
      workspaceOf("w4", "/work/alpha", "Alpha", { folders: ["/work/alpha", "/work/alpha/"] }),
    ),
    0,
    "同一目录的不同尾斜杠不算附加目录",
  );
  assert.equal(managementHasMultipleDirectories(managementOf([full])), true, "一个工作区多目录也算多目录");
  assert.equal(
    managementHasMultipleDirectories(managementOf([workspaceOf("w5", "/work/alpha", "Alpha")])),
    false,
    "单个单目录工作区保持原单根隐藏行为",
  );
  assert.equal(
    managementHasMultipleDirectories(
      managementOf([
        workspaceOf("w1", "/work/alpha", "Alpha"),
        workspaceOf("w2", "/work/alpha", "Alpha 2"),
      ]),
    ),
    true,
    "同路径多 ID 也是多个管理对象",
  );

  // POSIX 路径末尾空格是目录名的一部分：只拿 trim 判空，不拿它改身份或展示拼写。
  const spacedMain = workspaceOf("w6", "/work/alpha ", "Spaced", {
    folders: ["/work/alpha ", "/work/alpha", "/work/alpha  ", "/work/alpha/"],
  });
  assert.deepEqual(
    workspaceFolders(spacedMain),
    ["/work/alpha ", "/work/alpha", "/work/alpha  "],
    "主目录与尾空格目录各自保留原拼写，尾斜杠等价项按统一身份去重",
  );
  assert.deepEqual(
    workspaceAdditionalFolders(spacedMain),
    ["/work/alpha", "/work/alpha  "],
    "POSIX 尾空格不会被裁剪成另一个已存在的目录",
  );
  assert.equal(workspaceAdditionalCount(spacedMain), 2);
  assert.notEqual(
    normalizeWorkspacePath("/work/alpha "),
    normalizeWorkspacePath("/work/alpha"),
    "统一目录身份保留 POSIX 尾空格",
  );
  assert.deepEqual(
    uniqueWorkspaceFolders(["/work/alpha ", "/work/alpha", "/work/alpha/"]),
    ["/work/alpha ", "/work/alpha"],
    "展示去重只合并同一目录身份，保留首次拼写",
  );

  // 入口与编辑器的计数共用同一口径；缺环境只读回退，不虚构附加目录。
  const pending = workspaceOf("w-pending", "/work/alpha", "Pending");
  assert.deepEqual(workspaceFolders(pending), ["/work/alpha"], "缺环境时只展示已知主目录");
  assert.equal(workspaceAdditionalCount(pending), 0, "缺环境时不虚构附加目录");
  assert.equal(editorWorkspaceAdditionalCount(pending), 0, "编辑器计数与入口一致");
  assert.equal(workspaceFolderCount(pending), 1, "既有只读回退计数保持兼容");
  assert.deepEqual(
    draftFromWorkspace(pending),
    { title: "Pending", folders: ["/work/alpha"] },
    "既有只读展示回退不变（保存仍由面板 foldersReady 门禁）",
  );
  assert.deepEqual(workspaceFoldersOf(pending), ["/work/alpha"]);

  // 编辑 / 保存保留宿主真实有序列表；展示计数才按目录身份去重，不能反写草稿。
  const ordered = workspaceOf("w-order", "/work/alpha", "Ordered", {
    folders: ["/work/alpha", "/work/beta", "/work/alpha-docs", "/work/alpha-docs/"],
  });
  const orderedFolders = ["/work/alpha", "/work/beta", "/work/alpha-docs", "/work/alpha-docs/"];
  assert.deepEqual(
    draftFromWorkspace(ordered).folders,
    orderedFolders,
    "编辑草稿原样保留宿主给出的顺序与拼写",
  );
  assert.deepEqual(workspaceFoldersOf(ordered), orderedFolders);
  assert.deepEqual(
    workspaceSaveOperation(undefined, draftFromWorkspace(ordered)).folders,
    orderedFolders,
    "保存操作沿用真实有序列表，不用展示去重后的列表替代",
  );
  assert.equal(workspaceDraftDirty(ordered, draftFromWorkspace(ordered)), false);
  assert.equal(workspaceAdditionalCount(ordered), 2, "展示计数按统一目录身份去重");
  assert.equal(editorWorkspaceAdditionalCount(ordered), workspaceAdditionalCount(ordered));
  assert.deepEqual(
    editorWorkspaceAdditionalFolders(ordered),
    workspaceAdditionalFolders(ordered),
    "入口与编辑器共享同一份附加目录列表",
  );
}

// ---------- 2. 根菜单：无管理时保持原样；同路径多 ID 分别显示并带 +N ----------
{
  const legacyView = workspaceDirView(workspaceView(undefined))!;
  const legacy = workspaceRootChoices(legacyView);
  assert.deepEqual(
    legacy.map((choice) => [choice.label, choice.workspaceId, choice.additionalCount]),
    [
      ["alpha", undefined, 0],
      ["beta", undefined, 0],
    ],
    "没有管理快照时仍是旧根菜单（不带 workspaceId / +N）",
  );
  assert.equal(legacy[0]?.current, true);

  const alphaOne = workspaceOf("w-alpha-1", "/work/alpha", "Same", {
    folders: ["/work/alpha", "/work/alpha-docs"],
  });
  const alphaTwo = workspaceOf("w-alpha-2", "/work/alpha", "Same");
  const beta = workspaceOf("w-beta-1", "/work/beta", "Beta", {
    folders: ["/work/beta", "/work/beta-docs", "/work/beta-tests"],
  });
  const management = managementOf([alphaOne, alphaTwo, beta], { currentId: "w-alpha-2" });
  const view = workspaceDirView(workspaceView(management))!;
  const choices = workspaceRootChoices(view, management);
  assert.equal(choices.length, 3, "两个同路径工作区 + 一个 beta 根 = 三行，不合并同路径 ID");
  const alphaChoices = choices.filter((choice) => choice.path === "/work/alpha");
  assert.deepEqual(
    alphaChoices.map((choice) => choice.workspaceId),
    ["w-alpha-1", "w-alpha-2"],
  );
  assert.ok(
    alphaChoices.every((choice) => choice.label.includes("Same") && choice.label.includes(choice.workspaceId!)),
    "同标题时标签追加完整 workspaceId 消歧",
  );
  assert.deepEqual(
    alphaChoices.map((choice) => choice.additionalCount),
    [1, 0],
    "每个 ID 各自显示自己的 +N",
  );
  assert.deepEqual(
    alphaChoices.map((choice) => choice.current),
    [false, true],
    "同路径以 management.currentId 认当前行，不按路径把两行都打勾",
  );
  const betaChoice = choices.find((choice) => choice.path === "/work/beta")!;
  assert.equal(betaChoice.workspaceId, "w-beta-1");
  assert.equal(betaChoice.additionalCount, 2);

  assert.equal(workspaceRootSwitch(alphaChoices[1]!), undefined, "当前行不重复发 switchRoot");
  assert.deepEqual(
    workspaceRootSwitch(alphaChoices[0]!),
    { type: "switchRoot", path: "/work/alpha", workspaceId: "w-alpha-1" },
    "点同路径另一个 ID 时 switchRoot 必须带 workspaceId",
  );
  assert.deepEqual(
    workspaceRootSwitch(betaChoice),
    { type: "switchRoot", path: "/work/beta", workspaceId: "w-beta-1" },
    "点已注册的另一个根也带 workspaceId",
  );

  // 未注册的根：仍列出来，switchRoot 不带 workspaceId。
  const unregistered = managementOf([alphaOne], { currentId: "w-alpha-1" });
  const unregisteredView = workspaceDirView(
    workspaceView(unregistered, {
      path: "/work/alpha",
      roots: [dir("/work/alpha"), dir("/work/beta")],
    }),
  )!;
  const unregisteredChoices = workspaceRootChoices(unregisteredView, unregistered);
  const betaPlain = unregisteredChoices.find((choice) => choice.path === "/work/beta")!;
  assert.equal(betaPlain.workspaceId, undefined, "未注册根不编造工作区 ID");
  assert.deepEqual(
    workspaceRootSwitch(betaPlain),
    { type: "switchRoot", path: "/work/beta" },
    "未注册根只发目录",
  );

  // 单个匹配工作区：当前行必须同时是当前根且 currentId 明确指向它，不能只看 pathCurrent。
  const single = managementOf([alphaOne], { currentId: "w-alpha-1" });
  const singleChoices = workspaceRootChoices(
    workspaceDirView(workspaceView(single))!,
    single,
  );
  const singleAlpha = singleChoices.find((choice) => choice.path === "/work/alpha")!;
  assert.equal(singleAlpha.current, true, "currentId 指向该唯一工作区时才是当前行");
  assert.equal(workspaceRootSwitch(singleAlpha), undefined, "当前行不重复发 switchRoot");

  // 已绑定同路径未分组空壳：currentId 缺失，不能按路径把唯一匹配的工作区打勾。
  const ungrouped = managementOf([alphaOne]);
  const ungroupedChoices = workspaceRootChoices(
    workspaceDirView(workspaceView(ungrouped))!,
    ungrouped,
  );
  const ungroupedAlpha = ungroupedChoices.find((choice) => choice.path === "/work/alpha")!;
  assert.equal(ungroupedAlpha.current, false, "未分组空壳 currentId 缺失时不误勾唯一匹配");
  assert.deepEqual(
    workspaceRootSwitch(ungroupedAlpha),
    { type: "switchRoot", path: "/work/alpha", workspaceId: "w-alpha-1" },
    "未分组空壳可显式切换到同路径的已注册工作区",
  );

  // 已绑定到别的工作区的空壳（currentId 不符）：同路径唯一匹配也不能冒充当前行。
  const otherGroup = managementOf([alphaOne, beta], { currentId: "w-beta-1" });
  const otherGroupChoices = workspaceRootChoices(
    workspaceDirView(workspaceView(otherGroup))!,
    otherGroup,
  );
  const otherAlpha = otherGroupChoices.find((choice) => choice.path === "/work/alpha")!;
  assert.equal(otherAlpha.current, false, "currentId 不符时不误勾同路径工作区");
  assert.deepEqual(
    workspaceRootSwitch(otherAlpha),
    { type: "switchRoot", path: "/work/alpha", workspaceId: "w-alpha-1" },
    "其它组空壳可显式切换到同路径工作区",
  );
  const otherBeta = otherGroupChoices.find((choice) => choice.path === "/work/beta")!;
  assert.equal(otherBeta.current, false, "当前根不是 beta 时即使 currentId 是 beta 也不打勾");
  assert.deepEqual(
    workspaceRootSwitch(otherBeta),
    { type: "switchRoot", path: "/work/beta", workspaceId: "w-beta-1" },
    "当前根与 currentId 不一致时仍可显式切到该根",
  );

  // 未注册根遇到指向别处工作区的 currentId：不误勾，显式切到未分组根仍可达。
  const outsideGroup = managementOf([beta], { currentId: "w-beta-1" });
  const outsideGroupChoices = workspaceRootChoices(
    workspaceDirView(workspaceView(outsideGroup))!,
    outsideGroup,
  );
  const outsideAlpha = outsideGroupChoices.find((choice) => choice.path === "/work/alpha")!;
  assert.equal(outsideAlpha.current, false, "未注册根在 currentId 指向别处时不误勾");
  assert.deepEqual(
    workspaceRootSwitch(outsideAlpha),
    { type: "switchRoot", path: "/work/alpha" },
    "未注册根仍可显式切换到未分组目标",
  );
  // 根身份与宿主 directoryPathKey 一致：不在配对时压缩 POSIX 路径内部的 //。
  const doubled = managementOf([workspaceOf("w-double", "/work//alpha", "Double")]);
  const doubledChoices = workspaceRootChoices(
    workspaceDirView(workspaceView(doubled))!,
    doubled,
  );
  const doubledAlpha = doubledChoices.find((choice) => choice.path === "/work/alpha")!;
  assert.equal(doubledAlpha.workspaceId, undefined, "内部 // 路径不与宿主根配对");
  assert.equal(doubledAlpha.additionalCount, 0, "未配对根不借用该工作区的附加计数");
  const noSnapshot = workspaceRootChoices(
    workspaceDirView(workspaceView(undefined))!,
    undefined,
  );
  assert.deepEqual(
    noSnapshot.map((choice) => choice.current),
    [true, false],
    "无管理快照时保留旧的按当前路径打勾行为",
  );
}

// ---------- 3. 「管理当前工作区…」：只带已注册 ID；未注册 / 歧义由面板处理 ----------
{
  const alphaOne = workspaceOf("w-alpha-1", "/work/alpha", "Alpha");
  const alphaTwo = workspaceOf("w-alpha-2", "/work/alpha", "Alpha 2");
  const beta = workspaceOf("w-beta-1", "/work/beta", "Beta");
  const management = managementOf([alphaOne, alphaTwo, beta], { currentId: "w-alpha-2" });
  assert.equal(
    currentManagedWorkspace(management, "/work/alpha")?.workspaceId,
    "w-alpha-2",
    "同路径多 ID 以 currentId 为当前管理对象",
  );
  assert.equal(currentManagedWorkspace(management, "/work/beta")?.workspaceId, "w-beta-1", "唯一匹配的根可直达编辑");
  assert.equal(currentManagedWorkspace(management, "/work/unregistered"), undefined, "未注册根不指定 ID");
  assert.equal(
    currentManagedWorkspace(management, "/work/alpha-docs"),
    undefined,
    "currentId 不覆盖该路径时不借用别的工作区",
  );
  assert.equal(
    currentManagedWorkspace(managementOf([alphaOne, alphaTwo]), "/work/alpha"),
    undefined,
    "歧义路径不显示任意一行的 +N",
  );
  assert.equal(
    currentManagedWorkspace(managementOf([alphaOne]), "/work/alpha")?.workspaceId,
    "w-alpha-1",
    "唯一路径匹配保留给管理快捷入口",
  );
  assert.equal(
    explicitManagedWorkspace(managementOf([alphaOne]), "/work/alpha"),
    undefined,
    "唯一路径匹配不是会话归属 / 附加计数依据",
  );
  assert.equal(
    explicitManagedWorkspace(
      managementOf([alphaOne], { currentId: "w-alpha-1" }),
      "/work/alpha",
    )?.workspaceId,
    "w-alpha-1",
    "明确 currentId 才给出归属",
  );
  assert.equal(
    explicitManagedWorkspace(
      managementOf(
        [
          workspaceOf("w-alpha-1", "/work/alpha", "Alpha", {
            folders: ["/work/alpha", "/work/alpha-docs"],
          }),
        ],
        { currentId: "w-alpha-1" },
      ),
      "/work/alpha-docs",
    )?.workspaceId,
    "w-alpha-1",
    "明确 currentId 覆盖附加目录",
  );
  assert.equal(
    explicitManagedWorkspace(
      managementOf([alphaOne], { currentId: "w-alpha-1" }),
      "/work/beta",
    ),
    undefined,
    "明确 currentId 不覆盖无关路径",
  );
  assert.equal(
    explicitManagedWorkspace(
      managementOf([alphaOne], { currentId: "missing" }),
      "/work/alpha",
    ),
    undefined,
    "currentId 指向已删除项时不给归属",
  );
}

// ---------- 4. 已有会话归属：只在明确、本机时给出详情 ----------
{
  const alpha = workspaceOf("w-alpha-1", "/work/alpha", "Alpha Main", {
    folders: ["/work/alpha", "/work/alpha-docs"],
  });
  const management = managementOf([alpha], { currentId: "w-alpha-1" });
  const view = workspaceView(management);
  const attr = sessionWorkspaceAttribution({
    workspace: view,
    session: summary(),
    workingDirectory: "/work/alpha/sub",
  });
  assert.ok(attr, "本机 + currentId 指向存在的工作区 = 明确归属");
  assert.equal(attr.workspace.workspaceId, "w-alpha-1");
  assert.equal(attr.executionDirectory, "/work/alpha/sub", "显示会话当前执行目录");
  assert.deepEqual(attr.otherFolders, ["/work/alpha", "/work/alpha-docs"], "其他目录列出主目录与附加目录");
  assert.equal(attr.differentCreationDirectory, "/work/alpha", "执行目录偏离创建目录时一并保留");
  const badge = managedSessionDirBadge({
    workspace: view,
    session: summary(),
    workingDirectory: "/work/alpha/sub",
  });
  assert.equal(badge?.name, "sub");
  assert.equal(badge?.directory, "/work/alpha/sub");

  assert.equal(
    sessionWorkspaceAttribution({
      workspace: workspaceView(managementOf([alpha])),
      session: summary(),
    }),
    undefined,
    "没有 currentId 不按路径猜归属",
  );
  assert.equal(
    sessionWorkspaceAttribution({
      workspace: workspaceView(managementOf([alpha], { currentId: "missing" })),
      session: summary(),
    }),
    undefined,
    "currentId 指向已删除项时不猜",
  );
  assert.equal(
    sessionWorkspaceAttribution({
      workspace: view,
      session: summary(),
      workingDirectory: "/work/alpha",
      workingDirectoryHost: { id: "remote", cwd: "/work/alpha" },
    }),
    undefined,
    "远端执行主机不猜本机工作区",
  );
  assert.equal(
    sessionWorkspaceAttribution({ workspace: view, session: summary({ cwd: "" }) }),
    undefined,
    "执行目录与创建目录都未知时不猜",
  );
  const fromCreation = sessionWorkspaceAttribution({
    workspace: view,
    session: summary(),
    workingDirectory: "  ",
  });
  assert.equal(fromCreation?.executionDirectory, "/work/alpha", "执行目录缺省回退创建目录");
  assert.deepEqual(fromCreation?.otherFolders, ["/work/alpha-docs"], "执行目录在主目录时不再把它列为其他目录");
  assert.equal(fromCreation?.differentCreationDirectory, undefined);

  // POSIX 尾空格：cwd / workingDirectory 保留原样，只拿 trim 判空，不裁剪真实路径。
  const spaced = workspaceOf("w-alpha-space", "/work/alpha ", "Spaced", {
    folders: ["/work/alpha ", "/work/alpha-docs"],
  });
  const spacedManagement = managementOf([spaced], { currentId: "w-alpha-space" });
  const spacedView = workspaceView(spacedManagement, {
    path: "/work/alpha ",
    roots: [dir("/work/alpha ")],
  });
  const spacedAttr = sessionWorkspaceAttribution({
    workspace: spacedView,
    session: summary({ cwd: "/work/alpha " }),
    workingDirectory: "/work/alpha /sub ",
  });
  assert.ok(spacedAttr);
  assert.equal(spacedAttr.executionDirectory, "/work/alpha /sub ", "执行目录保留 POSIX 尾空格");
  assert.equal(spacedAttr.differentCreationDirectory, "/work/alpha ", "创建目录保留 POSIX 尾空格");
  assert.deepEqual(
    spacedAttr.otherFolders,
    ["/work/alpha ", "/work/alpha-docs"],
    "其他目录按保留空格的目录身份比较",
  );
  const spacedFallback = sessionWorkspaceAttribution({
    workspace: spacedView,
    session: summary({ cwd: "/work/alpha " }),
    workingDirectory: "   ",
  });
  assert.equal(
    spacedFallback?.executionDirectory,
    "/work/alpha ",
    "空白执行目录回退创建目录时保留原路径",
  );
  assert.equal(spacedFallback?.differentCreationDirectory, undefined);
  assert.deepEqual(spacedFallback?.otherFolders, ["/work/alpha-docs"]);
  const spacedDifferent = sessionWorkspaceAttribution({
    workspace: spacedView,
    session: summary({ cwd: "/work/alpha" }),
    workingDirectory: "/work/alpha ",
  });
  assert.equal(
    spacedDifferent?.differentCreationDirectory,
    "/work/alpha",
    "尾空格目录与无空格目录不是同一目录",
  );
}

// ---------- 5. reducer：入口门禁、面板、回执、丢失能力与恢复 ----------
{
  assert.ok((PANEL_KINDS as readonly string[]).includes("workspaces"), "PanelKind 登记 workspaces");
  assert.equal(isPanelKind("workspaces"), true);
  assert.equal(isPanelKind("unknown"), false);

  const alpha = workspaceOf("w-alpha-1", "/work/alpha", "Alpha");
  const management = managementOf([alpha], { currentId: "w-alpha-1" });
  const view = workspaceView(management);
  const base: AppState = {
    ...initialState,
    workspace: view,
    session: summary(),
    messages: [],
  };

  const withoutManagement = reducer(
    { ...initialState, workspace: workspaceView(undefined), session: summary() },
    { type: "ui/openWorkspaceManage", workspaceId: "w-alpha-1" },
  );
  assert.equal(withoutManagement.panel, "none", "没有 management 时管理入口不生效");

  const opened = reducer(base, { type: "ui/openWorkspaceManage", workspaceId: "w-alpha-1" });
  assert.equal(opened.panel, "workspaces");
  assert.equal(opened.workspaceManageId, "w-alpha-1");

  const listed = reducer(base, { type: "ui/openWorkspaceManage" });
  assert.equal(listed.panel, "workspaces");
  assert.equal(listed.workspaceManageId, undefined, "未指定 ID 时打开列表");

  const hostOpened = reducer(base, { type: "ui/openPanel", panel: "workspaces" });
  assert.equal(hostOpened.panel, "workspaces", "宿主命令面板也能打开同一个抽屉");
  assert.equal(hostOpened.workspaceManageId, undefined);

  const ignoredHostOpen = reducer(
    { ...initialState, workspace: workspaceView(undefined), session: summary() },
    { type: "ui/openPanel", panel: "workspaces" },
  );
  assert.equal(ignoredHostOpen.panel, "none", "没有 management 时宿主打开 workspaces 也被忽略");

  const result = {
    type: "workspace/result" as const,
    requestId: "req-1",
    error: "stale" as const,
  };
  const withResult = reducer(opened, result);
  assert.deepEqual(withResult.workspaceResult, result, "抽屉打开时收下 workspace/result 回执");
  const closedResult = reducer(base, result);
  assert.equal(closedResult.workspaceResult, undefined, "抽屉关闭时丢弃回执");

  const nextResult = { type: "workspace/result" as const, requestId: "req-2", path: "/work/alpha" };
  const replaced = reducer(withResult, nextResult);
  assert.deepEqual(replaced.workspaceResult, nextResult, "最近一帧回执替换单槽（抽屉串行请求）");

  const switchedSession = reducer(withResult, {
    type: "patch",
    patch: { session: summary({ id: "s2", title: "Another session" }) },
  });
  assert.equal(switchedSession.panel, "workspaces", "切换会话不关闭正在编辑的工作区抽屉");
  assert.equal(
    switchedSession.workspaceManageId,
    "w-alpha-1",
    "切换会话不丢失正在直达编辑的对象 ID",
  );
  assert.deepEqual(
    switchedSession.workspaceResult,
    result,
    "切换会话不丢尚未消费的保存 / 部分成功回执",
  );

  const closed = reducer(withResult, { type: "ui/setPanel", panel: "none" });
  assert.equal(closed.panel, "none");
  assert.equal(closed.workspaceResult, undefined, "关闭抽屉清掉回执");
  assert.equal(closed.workspaceManageId, undefined, "关闭抽屉清掉直达 ID");

  const lost = reducer(withResult, {
    type: "patch",
    patch: { workspace: workspaceView(undefined) },
  });
  assert.equal(lost.panel, "none", "管理能力丢失时抽屉关闭，界面不卡在空抽屉");
  assert.equal(lost.workspaceResult, undefined);
  assert.equal(lost.workspaceManageId, undefined);
  const capabilityRestored = reducer(lost, {
    type: "patch",
    patch: { workspace: view },
  });
  const recovered = reducer(capabilityRestored, { type: "ui/openWorkspaceManage" });
  assert.equal(recovered.panel, "workspaces", "能力恢复后可再次打开");
  assert.equal(recovered.workspaceManageId, undefined);

  const nextGeneration = managementOf([alpha], { generation: 8, currentId: "w-alpha-1" });
  const generationChanged = reducer(withResult, {
    type: "patch",
    patch: { workspace: workspaceView(nextGeneration) },
  });
  assert.equal(generationChanged.panel, "workspaces", "generation 变化时保持抽屉打开并重建列表");
  assert.equal(generationChanged.workspaceManageId, undefined, "旧代直达 ID 作废");
  assert.equal(generationChanged.workspaceResult, undefined, "旧代回执作废");

  const cleared = reducer(withResult, { type: "ui/openWorkspaceManage", workspaceId: "w-alpha-1" });
  assert.equal(cleared.workspaceResult, undefined, "重新打开入口清掉上一轮回执");
}

// ---------- 6. 渲染：+N、多 ID、管理入口与只读详情，中英都走词典 ----------
const alphaOne = workspaceOf("w-alpha-1", "/work/alpha", "Same", {
  folders: ["/work/alpha", "/work/alpha-docs"],
});
const alphaTwo = workspaceOf("w-alpha-2", "/work/alpha", "Same");
const beta = workspaceOf("w-beta-1", "/work/beta", "Beta", {
  folders: ["/work/beta", "/work/beta-docs", "/work/beta-tests"],
});
const management = managementOf([alphaOne, alphaTwo, beta], { currentId: "w-alpha-1" });
const view = workspaceView(management);
const dirView = workspaceDirView(view)!;
const appCss = read("src", "webview", "styles", "app.css");
const countStyle = appCss.match(/\.workspace-extra-count\s*\{([^}]+)\}/)?.[1] ?? "";
assert.match(countStyle, /color:\s*var\(--muted\)/, "附加目录数使用辅助文字色");
assert.doesNotMatch(countStyle, /background|--badge-/, "附加目录数不是通知徽标");
const esc = (text: string): string =>
  text
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#x27;");

for (const lang of ["zh", "en"] as const) {
  const texts = dictionaryFor(lang);
  const menu = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: texts },
      createElement(WorkspaceMenu, {
        view: dirView,
        onClose: () => {},
        management,
        onManage: () => {},
      }),
    ),
  );
  assert.ok(menu.includes("w-alpha-1") && menu.includes("w-alpha-2"), `${lang}: 同路径两个 ID 都出现`);
  assert.ok(
    menu.includes('class="workspace-extra-count"') && menu.includes(esc(texts.workspaceAdditionalCount(1))) &&
      menu.includes(esc(texts.workspaceAdditionalCount(2))),
    `${lang}: 菜单根行按各自工作区显示 +N`,
  );
  assert.ok(menu.includes(esc(texts.workspaceManageCurrent)), `${lang}: 菜单底部有管理当前工作区入口`);
  assert.ok(menu.includes(esc(texts.dirOtherFolder)), `${lang}: 原有选择其他文件夹入口保留`);

  const outside = { ...view, roots: [dir("/work/beta")] };
  const outsideMenu = renderToStaticMarkup(createElement(TextsContext.Provider, { value: texts },
    createElement(WorkspaceMenu, {
      view: workspaceDirView(outside)!, management, onClose: () => {}, onManage: () => {},
    }),
  ));
  assert.ok(!outsideMenu.includes(esc(texts.workspaceManageCurrent)), `${lang}: 根外目录不误导到另一工作区`);
  const outsideDetails = renderToStaticMarkup(createElement(TextsContext.Provider, { value: texts },
    createElement(WorkspaceDirDetails, {
      attribution: sessionWorkspaceAttribution({ workspace: outside, session: summary() })!, onManage: () => {},
    }),
  ));
  assert.ok(outsideDetails.includes("/work/alpha-docs") && !outsideDetails.includes(esc(texts.workspaceManageCurrent)),
    `${lang}: 移出根的工作区只显示目录详情`);

  const legacyMenu = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: texts },
      createElement(WorkspaceMenu, { view: dirView, onClose: () => {} }),
    ),
  );
  assert.ok(
    !legacyMenu.includes(esc(texts.workspaceManageCurrent)),
    `${lang}: 没有管理快照 / 回调时不渲染管理入口`,
  );
  assert.ok(!legacyMenu.includes("data-workspace-id"), `${lang}: 没有管理快照时不带 workspaceId`);

  const meta = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: texts },
      createElement(EmptyMeta, {
        workspace: view,
        onManageWorkspace: () => {},
      }),
    ),
  );
  assert.ok(
    meta.includes('class="workspace-extra-count"') && meta.includes(esc(texts.workspaceAdditionalCount(1))),
    `${lang}: 新会话目录胶囊显示当前工作区的 +N`,
  );
  const ungroupedMeta = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: texts },
      createElement(EmptyMeta, {
        workspace: workspaceView(managementOf([alphaOne, beta])),
        onManageWorkspace: () => {},
      }),
    ),
  );
  assert.ok(
    !ungroupedMeta.includes('class="workspace-extra-count"'),
    `${lang}: 未分组空壳不显示同路径工作区的 +N`,
  );

  const attr = sessionWorkspaceAttribution({
    workspace: view,
    session: summary(),
    workingDirectory: "/work/alpha/sub",
  })!;
  const details = renderToStaticMarkup(
    createElement(
      TextsContext.Provider,
      { value: texts },
      createElement(WorkspaceDirDetails, { attribution: attr, onManage: () => {} }),
    ),
  );
  assert.ok(details.includes(esc("Same")), `${lang}: 目录详情显示工作区标题`);
  assert.ok(
    details.includes(esc(texts.sessionDir("/work/alpha/sub"))),
    `${lang}: 目录详情显示会话执行目录`,
  );
  assert.ok(details.includes(esc(texts.workspaceOtherFolders)), `${lang}: 其他目录分组走词典`);
  assert.ok(
    details.includes("/work/alpha-docs") && details.includes("/work/alpha"),
    `${lang}: 其他目录列出同工作区的其他目录`,
  );
  assert.ok(
    details.includes(esc(texts.workspaceManageCurrent)),
    `${lang}: 目录详情底部直达管理当前工作区`,
  );
  assert.ok(!details.includes(esc(texts.dirOtherFolder)), `${lang}: 已有会话详情不提供更换目录入口`);
  assert.ok(!details.includes(esc(texts.dirSwitchRoot)), `${lang}: 已有会话详情没有根目录切换菜单`);
}

// ---------- 7. 源码接线：唯一抽屉、key、回执、只读详情不换目录 ----------
{
  const app = read("src", "webview", "App.tsx");
  const empty = read("src", "webview", "components", "EmptyMeta.tsx");
  const stateSource = read("src", "webview", "state.ts");
  assert.match(
    app,
    /<WorkspacePanel\s+key=\{`\$\{state\.workspace\.management\.generation\}:\$\{state\.workspaceManageId \?\? ""\}`\}\s+workspace=\{state\.workspace\}\s+initialId=\{state\.workspaceManageId\}\s+result=\{state\.workspaceResult\}\s+onClose=\{closePanel\}\s*\/>/,
    "App 用 generation + initialId 做 key 渲染 WorkspacePanel，并把回执与关闭回调传给它",
  );
  assert.ok(
    /state\.panel === "workspaces" && state\.workspace\?\.management/.test(app),
    "没有 management 时 App 不渲染工作区抽屉",
  );
  assert.ok(
    /workspaceManageable=\{state\.workspace\?\.management !== undefined\}/.test(app),
    "更多操作入口仅在 management 存在时启用",
  );
  assert.equal(
    app.split('postUserAction({ type: "panel/open", panel: "workspaces", workspaceId })').length - 1, 2,
    "新会话目录菜单与已有会话详情均由宿主定位工作区面板",
  );
  for (const panel of ["workspaces", "toolbar-preferences"]) {
    assert.ok(app.includes(`post({ type: "panel/closed", panel: "${panel}" })`), `${panel} 关闭时通知宿主`);
  }
  const headerDir = app.slice(app.indexOf("function HeaderDir"), app.indexOf("function SubagentCatalogRow"));
  assert.match(headerDir, /align="center"\s+drop="down"\s+className="header-dir-popover"/, "目录详情居中向下展开");
  assert.match(appCss, /\.header-dir-anchor > \.header-dir\s*\{[^}]*anchor-name:\s*--header-dir;/, "以执行目录按钮为锚点");
  assert.match(
    appCss,
    /\.header-dir-popover\s*\{[^}]*left:\s*clamp\([^;]*anchor\(--header-dir center/,
    "目录详情跟随按钮中心，窄栏限制在视口内",
  );
  assert.ok(
    headerDir.includes("sessionWorkspaceAttribution(state)") &&
      headerDir.includes("managementHasMultipleDirectories(management)") &&
      headerDir.includes("managedSessionDirBadge(state)"),
    "标题目录标签只在明确归属 / 多目录时显示为管理详情入口",
  );
  assert.ok(
    !/type: "switchRoot"|pickWorkspace|pickOtherRoot|workspace\/manage/.test(headerDir),
    "已有会话的目录详情不赋予更换目录能力，也不自己注册工作区",
  );
  assert.ok(
    empty.includes("currentManagedWorkspace(management, view.path)") &&
      empty.includes("onManage(current?.workspaceId)") &&
      /data-action="manage-workspaces"/.test(empty),
    "新会话目录菜单底部管理当前工作区走已注册 ID，缺省由面板按根处理",
  );
  assert.ok(
    /case "ui\/openWorkspaceManage":[\s\S]{0,260}?panel: "workspaces"/.test(stateSource) &&
      /case "workspace\/result":[\s\S]{0,160}?workspaceResult: action/.test(stateSource),
    "state 负责登记同一抽屉与回执槽",
  );
}

console.log("workspaceEntry.test: ok");
