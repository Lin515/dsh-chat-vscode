/**
 * 工作区管理抽屉的离线回归。
 *
 * 1. 纯逻辑：路径规范化、范围筛选（含同路径多 ID / 未注册根 / 搜索）、草稿运算、
 *    基线指纹与请求标识；
 * 2. 真实 React DOM（jsdom）：列表默认范围、范围切换与搜索、进入编辑自动 check、
 *    不可用标记、目录菜单键盘、移除保留一个、设为主目录、未保存确认、保存失败 /
 *    partial 基线校正、local=false 的禁用面与远端说明；
 * 3. 词典：工作区入口与管理抽屉的中英文文案。
 *
 * 运行：npm test。
 */
import assert from "node:assert";
import { createRequire } from "node:module";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkspaceView } from "../src/shared/chat";
import type {
  ManagedWorkspace,
  WorkspaceManagement,
  WorkspaceOperation,
  WorkspaceRequest,
  WorkspaceResult,
} from "../src/shared/workspaceManagement";
import { WorkspacePanel } from "../src/webview/components/WorkspacePanel";
import { dispatchEscape } from "../src/webview/escapeOwner";
import { TextsContext, dictionaryFor } from "../src/webview/texts";
import {
  addWorkspaceFolders,
  createWorkspaceDraft,
  defaultWorkspaceScope,
  draftFromWorkspace,
  isWorkspaceFolderUnavailable,
  missingWorkspaceRoots,
  nextWorkspaceRequestId,
  normalizeWorkspacePath,
  removeWorkspaceFolder,
  sameFolderList,
  sameWorkspacePath,
  setWorkspaceMainFolder,
  uniqueWorkspaceFolders,
  usableWorkspaceRoots,
  workspaceAdditionalCount,
  workspaceDraftDirty,
  workspaceFailureTextKey,
  workspaceFingerprint,
  workspaceFolderCount,
  workspaceFoldersSignature,
  workspaceListRows,
  workspaceProblemTextKey,
  workspaceSaveOperation,
  type WorkspaceDraft,
  type WorkspaceListRow,
} from "../src/webview/workspaceEditor";

const ALPHA = "/work/alpha";
const SHARED = "/work/shared";
const BETA = "/work/beta";
const GAMMA = "/work/gamma";
const NEW_ROOT = "/work/new-root";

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

const ROOTS = [
  { path: ALPHA, name: "alpha" },
  { path: NEW_ROOT, name: "new-root" },
];

function workspaceView(
  mg: WorkspaceManagement = management(),
  extra: Partial<WorkspaceView> = {},
): WorkspaceView {
  return { path: ALPHA, locked: false, roots: ROOTS, ...extra, management: mg };
}

function rowIds(rows: WorkspaceListRow[]): string[] {
  return rows.map((row) => (row.kind === "workspace" ? row.workspace.workspaceId : `root:${row.path}`));
}

// ---------- 1. 词典：入口与抽屉的中英文文案 ----------

{
  const zh = dictionaryFor("zh");
  const en = dictionaryFor("en");
  assert.strictEqual(zh.workspaceManage, "工作区管理");
  assert.ok(en.workspaceManage.length > 0);
  assert.ok(zh.workspaceManageCurrent.includes("管理当前工作区"));
  assert.ok(en.workspaceManageCurrent.includes("Manage current workspace"));
  assert.ok(zh.workspaceOtherFolders.includes("附加目录"));
  assert.ok(en.workspaceOtherFolders.includes("Additional folders"));
  assert.ok(zh.workspaceName.includes("工作区名称"));
  assert.ok(zh.workspaceMainFolder.includes("主目录"));
  assert.ok(zh.workspaceAdditionalCount(2).includes("2 个附加目录"));
  assert.ok(en.workspaceAdditionalCount(2).includes("2 additional folders"));
  assert.ok(en.workspaceAdditionalCount(1).includes("1 additional folder"));
  assert.ok(zh.workspaceFolderCount(1).includes("1 个目录"));
  assert.ok(en.workspaceSessionCount(2).includes("2 sessions"));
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
  assert.ok(markup.includes("Current VS Code"));
  assert.ok(markup.includes("All DSH"));
  assert.ok(markup.includes("Current"));
  assert.ok(markup.includes("Not registered"));
  assert.ok(markup.includes("Workspace management") && markup.includes('role="dialog"'));
}

// ---------- 2. 路径与列表筛选 ----------

{
  assert.strictEqual(normalizeWorkspacePath("C:\\Work\\Alpha\\"), "c:/work/alpha");
  assert.ok(sameWorkspacePath("C:\\Work\\Alpha\\", "c:/work/alpha"));
  assert.ok(sameWorkspacePath("\\\\Server\\Share\\Dir\\", "//server/share/dir"));
  assert.ok(!sameWorkspacePath("/work/Alpha", "/work/alpha"), "POSIX 路径保持大小写敏感");
  assert.ok(sameWorkspacePath("/work//alpha/", "/work/alpha"));
  assert.ok(!sameWorkspacePath("/work/a\\b", "/work/a/b"));
  assert.ok(!sameWorkspacePath("/work/alpha", "/work/alpha2"));

  const mg = management();
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, ROOTS, "current", "")), [
    "ws-alpha",
    "ws-alpha-two",
    "root:/work/new-root",
  ]);
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, ROOTS, "all", "")), [
    "ws-alpha",
    "ws-alpha-two",
    "ws-beta",
    "ws-gamma",
  ]);
  // 同路径多个 ID 全部显示；搜索不改变「根是否已注册」的判定。
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, ROOTS, "current", "shared")), ["ws-alpha"]);
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, ROOTS, "current", "alpha")), [
    "ws-alpha",
    "ws-alpha-two",
  ]);
  assert.deepStrictEqual(rowIds(workspaceListRows(mg, ROOTS, "current", "new-root")), [
    "root:/work/new-root",
  ]);
  assert.deepStrictEqual(workspaceListRows(mg, ROOTS, "current", "no-such"), []);

  // local=false：本机根不参与筛选 / 导入，默认全部 DSH。
  const remote = workspaceView(management({ local: false }));
  assert.deepStrictEqual(usableWorkspaceRoots(remote), []);
  assert.strictEqual(defaultWorkspaceScope(usableWorkspaceRoots(remote)), "all");
  assert.strictEqual(defaultWorkspaceScope(ROOTS), "current");
  assert.strictEqual(defaultWorkspaceScope([]), "all");
  assert.strictEqual(defaultWorkspaceScope(undefined), "all");

  // 根目录导入：规范化比较，已加入的不再出现。
  assert.deepStrictEqual(
    missingWorkspaceRoots([`${ALPHA}/`], ROOTS).map((root) => root.path),
    [NEW_ROOT],
  );
  assert.deepStrictEqual(missingWorkspaceRoots([ALPHA, NEW_ROOT], ROOTS), []);
  assert.ok(isWorkspaceFolderUnavailable([`${SHARED}/`], SHARED));
  assert.ok(!isWorkspaceFolderUnavailable([ALPHA], SHARED));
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

  const ids = new Set<string>();
  for (let index = 0; index < 200; index += 1) ids.add(nextWorkspaceRequestId(7));
  assert.strictEqual(ids.size, 200, "requestId 必须唯一");
  assert.ok([...ids].every((id) => id.includes("-7-")));

  const create = createWorkspaceDraft({ path: ALPHA });
  assert.deepStrictEqual(create, { title: "", folders: [ALPHA] });
  assert.deepStrictEqual(createWorkspaceDraft(), { title: "", folders: [] });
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

function mountPanel(props: PanelProps): Mounted {
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  const render = (next: PanelProps): void => {
    act(() => {
      root.render(
        createElement(
          TextsContext.Provider,
          { value: dictionaryFor("zh") },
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

// ---------- 4a. 列表：默认范围、当前标记、同路径多 ID、未注册根、搜索 ----------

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
    assert.ok(text.includes("当前 VS Code") && text.includes("全部 DSH"));
    assert.ok(text.includes("Alpha One") && text.includes("Alpha Two"), "同路径两个 ID 都显示");
    assert.ok(text.includes("new-root") && text.includes("尚未注册"), "未注册根列在当前范围");
    assert.ok(!text.includes("Beta") && !text.includes("Gamma"), "当前范围只列主目录对应根的工作区");
    assert.ok(text.includes("2 个目录") && text.includes("3 个会话"));
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 3);
    assert.ok(mounted.container.querySelector(".ws-row.is-current")?.textContent?.includes("当前"));
    assert.strictEqual(dom.window.document.activeElement, mounted.container.querySelector("input"));
    assert.strictEqual(requests().length, 0, "只打开列表不发任何管理请求，也不自动注册");
    assert.strictEqual(closed, 0);

    click(buttonByText(mounted.container, "全部 DSH"));
    const allText = mounted.container.textContent ?? "";
    assert.ok(allText.includes("Beta") && allText.includes("Gamma"));
    assert.ok(!allText.includes("尚未注册"), "全部 DSH 不列未注册根");
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 4);

    const search = mounted.container.querySelector<HTMLInputElement>("input")!;
    typeInto(search, "beta");
    assert.ok((mounted.container.textContent ?? "").includes("Beta"));
    assert.ok(!(mounted.container.textContent ?? "").includes("Alpha One"));
    typeInto(search, "zzz");
    assert.ok((mounted.container.textContent ?? "").includes("没有匹配的工作区"));

    typeInto(search, "new-root");
    click(buttonByText(mounted.container, "当前 VS Code"));
    assert.strictEqual(mounted.container.querySelectorAll(".ws-row").length, 1);
    assert.ok((mounted.container.textContent ?? "").includes("尚未注册"));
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
    assert.ok(!frames.some((frame) => (frame as { type?: string }).type === "openSession"));
    const nameInput = mounted.container.querySelector<HTMLInputElement>("input")!;
    assert.strictEqual(nameInput.value, "Alpha One");
    assert.strictEqual(dom.window.document.activeElement, nameInput, "进入编辑聚焦名称输入");
    assert.ok((mounted.container.textContent ?? "").includes(ALPHA));
    assert.ok((mounted.container.textContent ?? "").includes(SHARED));
    assert.ok((mounted.container.textContent ?? "").includes("主目录"));

    // 回执带不可用目录：不可用标记显示，设为主目录禁用，仍可移除。
    const editText = mounted.container.textContent ?? "";
    assert.ok(editText.includes("不可用"));
    assert.strictEqual(mounted.container.querySelectorAll(".ws-tag.is-warning").length, 1);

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
    assert.ok(mounted.container.querySelector<HTMLInputElement>("input")!.value === "Alpha One");
    assert.strictEqual(dom.window.document.activeElement, mounted.container.querySelector("input"));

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
    assert.strictEqual(closed, 0, "从列表进入的编辑取消后回列表而不是关抽屉");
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
    const nameInput = mounted.container.querySelector<HTMLInputElement>("input")!;
    typeInto(nameInput, "Alpha Renamed");
    const saveButton = () => buttonByText(mounted.container, "保存");
    assert.strictEqual(saveButton().disabled, false);
    click(saveButton());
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
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>("input")!.value, "Alpha Renamed");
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
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>("input")!.value, "Alpha Renamed");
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

// ---------- 4f. local=false：不导入本机根，禁用选择 / 定位，仍可改名与保存 ----------

{
  frames.length = 0;
  const mg = management({ local: false });
  const props = freshProps({ workspace: workspaceView(mg) });
  const mounted = mountPanel(props);
  try {
    const listText = mounted.container.textContent ?? "";
    assert.ok(listText.includes("Beta") && listText.includes("Gamma"), "远端默认全部 DSH");
    assert.ok(!listText.includes("尚未注册"), "远端不列本机未注册根");
    const currentScope = buttonByText(mounted.container, "当前 VS Code");
    assert.strictEqual(currentScope.disabled, true);
    const newButton = buttonByTitle(mounted.container, "远端连接不能选择本机目录，无法新建工作区");
    assert.strictEqual(newButton.disabled, true);
    assert.ok(listText.includes("远端连接"));

    const opened = openEditor(mounted, props, "Alpha One");
    assert.deepStrictEqual(opened.request.operation, { kind: "check", folders: [ALPHA, SHARED] });
    assert.strictEqual(buttonByText(mounted.container, "添加文件夹").disabled, true);
    assert.ok(!(mounted.container.textContent ?? "").includes("VS Code 根目录"), "远端不导入本机根");
    assert.ok((mounted.container.textContent ?? "").includes("远端连接"));

    const sharedMenuButton = mounted.container.querySelector<HTMLButtonElement>(
      `button[aria-label="目录操作：${SHARED}"]`,
    )!;
    click(sharedMenuButton);
    const menu = mounted.container.querySelector<HTMLDivElement>(".ws-folder-menu")!;
    assert.strictEqual(buttonByText(menu, "在资源管理器显示").disabled, true);
    assert.strictEqual(buttonByText(menu, "设为主目录").disabled, false);
    click(sharedMenuButton);

    typeInto(mounted.container.querySelector<HTMLInputElement>("input")!, "Remote Renamed");
    click(buttonByText(mounted.container, "保存"));
    const save = lastRequest();
    assert.deepStrictEqual(save.operation, {
      kind: "save",
      base: item(),
      title: "Remote Renamed",
      folders: [ALPHA, SHARED],
    });
  } finally {
    mounted.unmount();
  }
}

// ---------- 4g. 并发修改冲突、重新加载、已删除与 stale ----------

{
  frames.length = 0;
  const props = freshProps();
  const mounted = mountPanel(props);
  try {
    const opened = openEditor(mounted, props, "Alpha One");
    typeInto(mounted.container.querySelector<HTMLInputElement>("input")!, "Local Draft");
    const changed = management({
      items: management().items.map((entry) =>
        entry.workspaceId === "ws-alpha" ? { ...entry, title: "Server Changed" } : entry,
      ),
    });
    mounted.rerender({ ...opened.props, workspace: workspaceView(changed) });
    assert.ok((mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));
    assert.strictEqual(buttonByText(mounted.container, "保存").disabled, true);
    assert.strictEqual(mounted.container.querySelector<HTMLInputElement>("input")!.value, "Local Draft");

    // 重新加载：有草稿时先确认；放弃后基线 / 草稿换成服务端最新值。
    click(buttonByText(mounted.container, "重新加载"));
    const confirm = mounted.container.querySelector<HTMLDivElement>(".ws-confirm-card")!;
    assert.ok(confirm);
    click(buttonByText(confirm, "放弃更改"));
    assert.strictEqual(
      mounted.container.querySelector<HTMLInputElement>("input")!.value,
      "Server Changed",
    );
    assert.ok(!(mounted.container.textContent ?? "").includes("此工作区已被其他窗口修改"));

    // 已删除：提示并禁用保存。
    typeInto(mounted.container.querySelector<HTMLInputElement>("input")!, "Again");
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
  } finally {
    mounted.unmount();
  }
}

// ---------- 4h. 直接编辑（initialId）与 ESC 归属 ----------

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
    assert.ok((mounted.container.textContent ?? "").includes("编辑工作区"), "initialId 直接进入编辑");
    assert.strictEqual(requests().length, 1);
    assert.strictEqual(requests()[0]!.operation.kind, "check");
    assert.strictEqual(dom.window.document.activeElement, mounted.container.querySelector("input"));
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
    typeInto(second.container.querySelector<HTMLInputElement>("input")!, "Unsaved");
    pressEscape();
    assert.ok(second.container.querySelector(".ws-confirm-card"), "ESC 有草稿时弹确认");
    assert.strictEqual(secondClosed, 0);
    pressEscape();
    assert.strictEqual(second.container.querySelector(".ws-confirm-card"), null);
    assert.strictEqual(second.container.querySelector<HTMLInputElement>("input")!.value, "Unsaved");
    assert.strictEqual(secondClosed, 0);
  } finally {
    second.unmount();
  }
}

dom.window.close();
console.log("workspacePanel.test: 工作区管理抽屉离线回归通过 ✓");
