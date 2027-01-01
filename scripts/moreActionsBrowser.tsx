/**
 * 顶栏「更多操作」菜单的 DOM 回归（独立 jsdom realm，不连接 DSH）：供
 * `scripts/moreActions.test.ts` 打包执行。
 *
 * 钉住的是**确定事实**，不是观感：
 *
 * - 触发按钮常驻、没有 `data-mini="hide"`，带 `aria-haspopup="menu"` / `aria-expanded` /
 *   `aria-controls`，文案取词典的 `moreActions`；
 * - 菜单条目与分组顺序固定：扩展设置 / 特殊配置 / 收藏 / 消息通知 / 查看日志 / 诊断信息 /
 *   在编辑器中打开 / 在浏览器打开（或打开桌面端）；每个条目发的是既有动作帧或既有
 *   `ui/openPanel`；
 * - 「在编辑器中打开」只在侧栏与辅助栏会话显示，编辑区标签组会话隐藏，且始终排在
 *   浏览器 / 桌面端入口上方；
 * - 打开时焦点进第一条，方向键 / Home / End 在条目间循环移动；
 * - ESC 走归属链：只关菜单、焦点归还触发按钮，「停止生成」的兜底一次都不触发；
 *   菜单关着时同一个兜底照常触发（证明是菜单层消费了那一次按键）；
 * - 点外部关闭，点菜单内部不关闭；再点触发按钮关闭；Tab 关闭并归还焦点；
 * - 选中条目后菜单卸载、动作执行、焦点归还触发按钮；
 * - `desktopConnected` 二选一：菜单里只有对应的那一项（标签与动作一起换）；
 * - 中英两份词典都走同一条路。
 */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { MoreActions } from "../src/webview/components/MoreActions";
import { attachEscapeFallback } from "../src/webview/escapeOwner";
import { TextsContext, dictionaryFor, type Texts } from "../src/webview/texts";

interface PostedFrame {
  type: string;
  [key: string]: unknown;
}

interface DispatchedAction {
  type: string;
  panel?: string;
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

export async function run(): Promise<{ checks: number }> {
  let checks = 0;
  const check = (value: unknown, message: string): void => {
    checks += 1;
    if (!value) throw new Error(message);
  };

  const posted = (globalThis as unknown as { __posted: PostedFrame[] }).__posted;
  const dispatched: DispatchedAction[] = [];
  const dispatch = (action: { type: "ui/openPanel"; panel: string }): void => {
    dispatched.push(action);
  };

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let texts: Texts = dictionaryFor("zh");
  let desktopConnected = false;
  let inEditorTab = false;
  let workspaceManageable = false;
  let panel = "none";
  const render = (): void => {
    flushSync(() =>
      root.render(
        <TextsContext.Provider value={texts}>
          <MoreActions
            desktopConnected={desktopConnected}
            inEditorTab={inEditorTab}
            panel={panel}
            workspaceManageable={workspaceManageable}
            dispatch={dispatch}
          />
        </TextsContext.Provider>,
      ),
    );
  };
  const trigger = (): HTMLButtonElement => {
    const found = host.querySelector<HTMLButtonElement>("button.more-actions-trigger");
    if (!found) throw new Error("前置：更多操作触发按钮没有渲染出来");
    return found;
  };
  const menu = (): HTMLDivElement | null => host.querySelector<HTMLDivElement>(".more-actions-menu");
  const items = (): HTMLButtonElement[] => [
    ...(menu()?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
  ];
  const item = (action: string): HTMLButtonElement | null =>
    host.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
  const click = (element: Element): void => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  };
  const press = (target: Element, key: string): void => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  };
  const open = async (): Promise<void> => {
    if (!menu()) click(trigger());
    await settle();
  };
  const close = async (): Promise<void> => {
    if (menu()) {
      press(items()[0] ?? trigger(), "Escape");
      await settle();
    }
  };

  let stopCalls = 0;
  const detach = attachEscapeFallback({
    isConversationForeground: () => true,
    isRunning: () => true,
    stop: () => {
      stopCalls += 1;
    },
  });

  try {
    render();
    await settle();

    // ---------- ① 常驻触发按钮：可访问性属性、词典文案、窄栏保留 ----------
    check(menu() === null, "初始不渲染菜单");
    check(trigger().getAttribute("aria-haspopup") === "menu", "触发按钮声明 aria-haspopup=menu");
    check(trigger().getAttribute("aria-expanded") === "false", "初始 aria-expanded=false");
    check(trigger().getAttribute("aria-controls") === null, "菜单没开时不指向不存在的节点");
    check(
      trigger().getAttribute("title") === texts.moreActions &&
        trigger().getAttribute("aria-label") === texts.moreActions,
      `触发按钮的 title / aria-label 取词典 moreActions：实际 ${JSON.stringify(trigger().getAttribute("title"))}`,
    );
    check(
      trigger().classList.contains("icon-btn") && trigger().getAttribute("data-mini") === null,
      "更多操作按钮是顶栏图标按钮，且不挂 data-mini=hide（窄栏 / 迷你模式也保留）",
    );
    check(host.querySelectorAll("button").length === 1, "菜单关着时只有触发按钮");

    // ---------- ② 打开：焦点进第一条，aria 同步，条目 / 分组 / 标签齐全 ----------
    click(trigger());
    await settle();
    check(menu() !== null, "点击触发按钮打开菜单");
    check(trigger().getAttribute("aria-expanded") === "true", "打开后 aria-expanded=true");
    check(
      trigger().getAttribute("aria-controls") === menu()?.id && !!menu()?.id,
      "aria-controls 指向打开的菜单节点",
    );
    check(menu()?.getAttribute("role") === "menu", "菜单 role=menu");
    check(menu()?.getAttribute("aria-label") === texts.moreActions, "菜单的 aria-label 取词典 moreActions");
    const order = items().map((node) => node.getAttribute("data-action"));
    check(
      order.join(",") ===
        "extension-settings,toolbar-preferences,bookmarks,notifications,show-logs,diagnostics,open-in-editor,open-in-browser",
      `条目顺序固定：实际 ${order.join(",")}`,
    );
    check(document.activeElement === items()[0], "打开后焦点落在第一条菜单项");
    check(
      menu()?.querySelectorAll('[role="separator"]').length === 2,
      "三组之间有两道分隔线",
    );
    const zhLabels = [
      texts.extensionSettings,
      texts.specialPreferencesTitle,
      texts.bookmarks,
      texts.notifications,
      texts.showLogs,
      texts.moreShowDiagnostics,
      texts.openInEditor,
      texts.openInBrowser,
    ];
    check(
      items().every((node, index) => node.textContent === zhLabels[index]),
      `每个条目的文字都取对应词典键：实际 ${JSON.stringify(items().map((node) => node.textContent))}`,
    );
    check(
      items().every((node, index) => node.getAttribute("title") === zhLabels[index]),
      "每个条目的 title 是完整文案（窄屏省略号裁切时仍可悬停读全）",
    );
    check(
      items().every((node) => node.getAttribute("role") === "menuitem" && node.tabIndex === -1),
      "条目是 role=menuitem 的按钮，tabIndex=-1（焦点由方向键管理）",
    );

    // ---------- ③ 逐条动作：发既有帧 / 既有 ui/openPanel，并先收菜单 ----------
    const act = async (action: string): Promise<void> => {
      await open();
      const target = item(action);
      check(target !== null, `菜单里应当有 ${action}`);
      click(target!);
      await settle();
      check(menu() === null, `选中 ${action} 后菜单关闭`);
      check(document.activeElement === trigger(), `选中 ${action} 后焦点归还触发按钮`);
    };

    posted.length = 0;
    dispatched.length = 0;
    await act("extension-settings");
    check(
      JSON.stringify(posted) === JSON.stringify([{ type: "openExtensionSettings" }]),
      `扩展设置发 openExtensionSettings：实际 ${JSON.stringify(posted)}`,
    );
    check(dispatched.length === 0, "扩展设置不走视图 dispatch");

    posted.length = 0;
    await act("toolbar-preferences");
    check(dispatched.length === 0, "特殊配置不在当前视图直接打开");
    check(
      JSON.stringify(posted) === JSON.stringify([{ type: "panel/open", panel: "toolbar-preferences" }]),
      `特殊配置请求宿主定位：实际 ${JSON.stringify(posted)}`,
    );

    posted.length = 0;
    dispatched.length = 0;
    await act("bookmarks");
    check(
      JSON.stringify(dispatched) === JSON.stringify([{ type: "ui/openPanel", panel: "bookmarks" }]),
      `收藏 dispatch ui/openPanel 的 bookmarks：实际 ${JSON.stringify(dispatched)}`,
    );

    posted.length = 0;
    dispatched.length = 0;
    await act("notifications");
    check(
      JSON.stringify(dispatched) ===
        JSON.stringify([{ type: "ui/openPanel", panel: "notifications" }]),
      `消息通知 dispatch ui/openPanel 的 notifications：实际 ${JSON.stringify(dispatched)}`,
    );
    check(posted.length === 0, "消息通知不发宿主帧");

    posted.length = 0;
    await act("show-logs");
    check(
      JSON.stringify(posted) === JSON.stringify([{ type: "showLogs" }]),
      `查看日志发 showLogs：实际 ${JSON.stringify(posted)}`,
    );

    posted.length = 0;
    await act("diagnostics");
    check(
      JSON.stringify(posted) === JSON.stringify([{ type: "showDiagnostics" }]),
      `诊断信息发 showDiagnostics：实际 ${JSON.stringify(posted)}`,
    );

    posted.length = 0;
    await act("open-in-editor");
    check(
      JSON.stringify(posted) === JSON.stringify([{ type: "openInEditor" }]),
      `「在编辑器中打开」发 openInEditor：实际 ${JSON.stringify(posted)}`,
    );

    posted.length = 0;
    await act("open-in-browser");
    check(
      JSON.stringify(posted) === JSON.stringify([{ type: "openInBrowser" }]),
      `非桌面端连接时发 openInBrowser：实际 ${JSON.stringify(posted)}`,
    );

    // ---------- ③b. 编辑区标签组：隐藏编辑器入口，浏览器入口仍在 ----------
    inEditorTab = true;
    render();
    await open();
    check(item("open-in-editor") === null, "编辑区标签组会话不显示「在编辑器中打开」");
    check(
      items().map((node) => node.getAttribute("data-action")).join(",") ===
        "extension-settings,toolbar-preferences,bookmarks,notifications,show-logs,diagnostics,open-in-browser",
      "编辑区标签组会话隐藏编辑器入口后，其余条目顺序不变",
    );
    await close();
    inEditorTab = false;
    render();
    await settle();

    // ---------- ④ desktopConnected：只有「打开桌面端」这一项 ----------
    desktopConnected = true;
    render();
    await open();
    check(
      items().map((node) => node.getAttribute("data-action")).join(",") ===
        "extension-settings,toolbar-preferences,bookmarks,notifications,show-logs,diagnostics,open-in-editor,open-desktop",
      "连桌面端内置服务时最后一项换成 open-desktop（不再有 open-in-browser），编辑器入口仍在上方",
    );
    check(item("open-in-browser") === null, "桌面端形态下不渲染浏览器那一项");
    check(items()[7]?.textContent === texts.openDesktop, "桌面端项的文字取 openDesktop");
    posted.length = 0;
    click(items()[7]!);
    await settle();
    check(
      JSON.stringify(posted) === JSON.stringify([{ type: "openDesktop" }]),
      `桌面端形态发 openDesktop：实际 ${JSON.stringify(posted)}`,
    );

    inEditorTab = true;
    render();
    await open();
    check(item("open-in-editor") === null, "编辑区标签组连桌面端时也不显示「在编辑器中打开」");
    check(
      items().map((node) => node.getAttribute("data-action")).join(",") ===
        "extension-settings,toolbar-preferences,bookmarks,notifications,show-logs,diagnostics,open-desktop",
      "编辑区标签组隐藏编辑器入口后仍保留桌面端入口",
    );
    await close();
    inEditorTab = false;
    desktopConnected = false;
    render();
    await settle();

    // ---------- ⑤ 键盘：方向键循环、Home / End、Tab 关闭 ----------
    trigger().focus();
    press(trigger(), "ArrowDown");
    await settle();
    check(menu() !== null && document.activeElement === items()[0], "ArrowDown 打开并聚焦第一条");
    press(items()[0]!, "ArrowDown");
    await settle();
    check(document.activeElement === items()[1], "ArrowDown 到第二条");
    press(items()[1]!, "ArrowUp");
    await settle();
    check(document.activeElement === items()[0], "ArrowUp 回第一条");
    press(items()[0]!, "ArrowUp");
    await settle();
    check(document.activeElement === items()[7], "第一条按 ArrowUp 回绕到最后一条");
    press(items()[7]!, "ArrowDown");
    await settle();
    check(document.activeElement === items()[0], "最后一条按 ArrowDown 回绕到第一条");
    press(items()[0]!, "End");
    await settle();
    check(document.activeElement === items()[7], "End 到最后一条");
    press(items()[7]!, "Home");
    await settle();
    check(document.activeElement === items()[0], "Home 到第一条");
    press(items()[0]!, "Tab");
    await settle();
    check(menu() === null, "Tab 关闭菜单");
    check(document.activeElement === trigger(), "Tab 关闭后焦点归还触发按钮");
    press(trigger(), "ArrowUp");
    await settle();
    check(menu() !== null && document.activeElement === items()[7], "ArrowUp 打开并聚焦最后一条");
    await close();
    check(menu() === null, "前置：菜单已关闭");

    // ---------- ⑥ ESC 走归属链：只关菜单，不触发停止生成 ----------
    await open();
    stopCalls = 0;
    press(document.activeElement!, "Escape");
    await settle();
    check(menu() === null, "ESC 关闭菜单");
    check(stopCalls === 0, `菜单开着时 ESC 不触发「停止生成」兜底：实际触发 ${stopCalls} 次`);
    check(document.activeElement === trigger(), "ESC 关闭后焦点归还触发按钮");
    press(trigger(), "Escape");
    await settle();
    check(stopCalls === 1, "菜单关着时同一个兜底照常触发（证明上一键确实由菜单层消费）");

    // ---------- ⑦ 外点关闭 / 内点不关 / 再点触发按钮关闭 ----------
    await open();
    // 只按 pointerdown（不触发 click 选中）：菜单内部不算外部。
    items()[0]?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await settle();
    check(menu() !== null, "点在菜单内部的 pointerdown 不关闭菜单");
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    await settle();
    check(menu() === null, "点外部关闭菜单");
    await open();
    click(trigger());
    await settle();
    check(menu() === null, "再点触发按钮关闭菜单");
    check(trigger().getAttribute("aria-expanded") === "false", "关闭后 aria-expanded=false");

    // 别的入口（命令面板 / 宿主帧）打开抽屉时，菜单跟着收掉，不浮在抽屉遮罩上。
    await open();
    panel = "notifications";
    render();
    await settle();
    check(menu() === null, "面板切到抽屉时菜单自动关闭");
    panel = "none";
    render();
    await settle();

    // ---------- ⑧ 英文词典：同一条路，条目 / 触发按钮取英文文案 ----------
    texts = dictionaryFor("en");
    render();
    await settle();
    check(
      trigger().getAttribute("title") === texts.moreActions &&
        trigger().getAttribute("aria-label") === texts.moreActions,
      "英文触发按钮文案取英文词典",
    );
    await open();
    const enLabels = [
      texts.extensionSettings,
      texts.specialPreferencesTitle,
      texts.bookmarks,
      texts.notifications,
      texts.showLogs,
      texts.moreShowDiagnostics,
      texts.openInEditor,
      texts.openInBrowser,
    ];
    check(
      items().every((node, index) => node.textContent === enLabels[index]),
      `英文条目文字取英文词典：实际 ${JSON.stringify(items().map((node) => node.textContent))}`,
    );
    check(
      items().map((node) => node.getAttribute("data-action")).join(",") ===
        "extension-settings,toolbar-preferences,bookmarks,notifications,show-logs,diagnostics,open-in-editor,open-in-browser",
      "英文界面条目顺序不变",
    );
    await close();

    // ---------- ⑨ 工作区管理入口：仅管理能力存在时显示，排在消息通知之前 ----------
    texts = dictionaryFor("zh");
    workspaceManageable = false;
    render();
    await settle();
    await open();
    check(item("workspace-manage") === null, "没有工作区管理能力时不渲染工作区管理入口");
    check(
      items().map((node) => node.getAttribute("data-action")).join(",") ===
        "extension-settings,toolbar-preferences,bookmarks,notifications,show-logs,diagnostics,open-in-editor,open-in-browser",
      "没有工作区管理能力时原有条目顺序不变",
    );
    await close();

    workspaceManageable = true;
    render();
    await open();
    check(
      items().map((node) => node.getAttribute("data-action")).join(",") ===
        "extension-settings,toolbar-preferences,workspace-manage,bookmarks,notifications,show-logs,diagnostics,open-in-editor,open-in-browser",
      "工作区管理排在消息通知之前，其余条目顺序不变",
    );
    check(
      item("workspace-manage")?.textContent === texts.workspaceManage &&
        item("workspace-manage")?.getAttribute("title") === texts.workspaceManage,
      "工作区管理条目的文字与完整 title 取词典 workspaceManage",
    );
    posted.length = 0;
    dispatched.length = 0;
    await act("workspace-manage");
    check(
      JSON.stringify(posted) === JSON.stringify([{ type: "panel/open", panel: "workspaces" }]),
      `工作区管理请求宿主定位：实际 ${JSON.stringify(posted)}`,
    );
    check(dispatched.length === 0, "工作区管理不在当前视图直接打开");
    workspaceManageable = false;

    return { checks };
  } finally {
    detach();
    flushSync(() => root.render(null));
    root.unmount();
    host.remove();
  }
}
