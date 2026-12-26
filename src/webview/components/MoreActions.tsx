import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { post, postUserAction } from "../bridge";
import { ESC_LAYER, useEscapeLayer } from "../escapeOwner";
import {
  IconBell,
  IconDesktop,
  IconFolder,
  IconGlobe,
  IconInfo,
  IconLogs,
  IconMore,
  IconOpenInEditor,
  IconPlug,
  IconWrench,
} from "../icons";
import { useTexts } from "../texts";

/**
 * 顶栏右侧的「更多操作」菜单：一颗常驻的省略号按钮，窄栏（迷你模式）也保留。
 *
 * 顶栏原先那颗「在浏览器 / 桌面端打开」二选一按钮收进这里：连桌面端内置服务时
 * 打开桌面端应用窗口（那套服务对浏览器是关着的，只认自己按进程生成的启动令牌，
 * 在浏览器里打开只会得到一页 401），其余情况打开官方 Web UI；按
 * `desktopConnected` 二选一，**不改变连接**。
 *
 * 其余条目复用已有入口：扩展设置（`openExtensionSettings`）、特殊配置
 * （`ui/openPanel` 的 `toolbar-preferences`）、消息通知（`notifications` 抽屉）、
 * 查看日志 / 诊断信息（`showLogs` / `showDiagnostics`）、在编辑器中打开
 * （`openInEditor`）。最后一项按当前窗口是否在编辑区标签组里显隐：侧栏与辅助栏
 * 会话显示，编辑区会话隐藏；它排在浏览器 / 桌面端入口上方。
 *
 * 菜单皮肤复用 `.ctx-menu` / `.ctx-menu-item`，只覆盖定位与层级
 * （`styles/moreActions.css`）。关闭路径与右键菜单一致：选了一条、点了别处、按 ESC。
 * ESC 走归属链登记为浮层，只关菜单（不再落到「停止生成」）；关闭后焦点归还触发
 * 按钮。方向键 / Home / End 在条目间移动，Tab 关菜单后照常走浏览器默认焦点顺序。
 */

export interface MoreActionsProps {
  desktopConnected: boolean;
  /** 当前窗口是编辑区标签组里的会话时，不提供「在编辑器中打开」。 */
  inEditorTab: boolean;
  /** 当前抽屉 / 页面；别的入口打开面板时把菜单收掉（默认 `none`）。 */
  panel?: string;
  /** 宿主提供工作区管理快照时才在消息通知之前显示「工作区管理」。 */
  workspaceManageable?: boolean;
  dispatch: (
    action:
      | { type: "ui/openPanel"; panel: string }
      | { type: "ui/openWorkspaceManage"; workspaceId?: string },
  ) => void;
}

interface MoreActionItem {
  id: string;
  label: string;
  icon: ReactNode;
  run: () => void;
}

export function MoreActions({
  desktopConnected,
  inEditorTab,
  panel = "none",
  workspaceManageable = false,
  dispatch,
}: MoreActionsProps) {
  const texts = useTexts();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const restoreFocusRef = useRef(false);
  const initialFocusRef = useRef<"first" | "last">("first");

  const dismiss = useCallback((restoreFocus: boolean) => {
    restoreFocusRef.current = restoreFocus;
    setOpen(false);
  }, []);

  // ESC 走归属链：本层活跃期间登记，消费一次只关自己；不再落到「停止生成」。
  useEscapeLayer(ESC_LAYER.floating, open, () => dismiss(true));

  // 点外部关闭。监听在 document 捕获阶段，菜单与触发按钮都在 rootRef 里，点它们不算外部。
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) dismiss(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [open, dismiss]);

  // 命令面板 / 宿主帧打开了抽屉时收掉菜单：菜单层级压过抽屉遮罩，留着会浮在抽屉上面。
  useEffect(() => {
    if (panel !== "none") dismiss(false);
  }, [panel, dismiss]);

  // 打开时把焦点交给第一条（ArrowUp 打开则最后一条）；关闭且需要归还时还给触发按钮。
  // 选条目的动作可能紧接着打开模态（特殊配置自己会聚焦），这里先归还、后挂载的模态再接管。
  useLayoutEffect(() => {
    if (open) {
      const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
      const item = initialFocusRef.current === "last" ? items?.[items.length - 1] : items?.[0];
      item?.focus();
      initialFocusRef.current = "first";
    } else if (restoreFocusRef.current) {
      restoreFocusRef.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  const groups: MoreActionItem[][] = [
    [
      {
        id: "extension-settings",
        label: texts.extensionSettings,
        icon: <IconPlug size={14} />,
        run: () => postUserAction({ type: "openExtensionSettings" }),
      },
      {
        id: "toolbar-preferences",
        label: texts.specialPreferencesTitle,
        icon: <IconWrench size={14} />,
        run: () => {
          dispatch({ type: "ui/openPanel", panel: "toolbar-preferences" });
          // 本视图已本地打开面板；请宿主重读 globalState 并补发工具栏 / 文件打开偏好的权威值
          // （多窗口可能各自改过，光靠本视图手里的旧值不够）。
          post({ type: "refreshSpecialPreferences" });
        },
      },
    ],
    [
      ...(workspaceManageable
        ? [
            {
              id: "workspace-manage",
              label: texts.workspaceManage,
              icon: <IconFolder size={14} />,
              run: () => dispatch({ type: "ui/openWorkspaceManage" }),
            },
          ]
        : []),
      {
        id: "notifications",
        label: texts.notifications,
        icon: <IconBell size={14} />,
        run: () => dispatch({ type: "ui/openPanel", panel: "notifications" }),
      },
      {
        id: "show-logs",
        label: texts.showLogs,
        icon: <IconLogs size={14} />,
        run: () => post({ type: "showLogs" }),
      },
      {
        id: "diagnostics",
        label: texts.moreShowDiagnostics,
        icon: <IconInfo size={14} />,
        run: () => post({ type: "showDiagnostics" }),
      },
    ],
    [
      ...(inEditorTab
        ? []
        : [
            {
              id: "open-in-editor",
              label: texts.openInEditor,
              icon: <IconOpenInEditor size={14} />,
              run: () => postUserAction({ type: "openInEditor" }),
            },
          ]),
      desktopConnected
        ? {
            id: "open-desktop",
            label: texts.openDesktop,
            icon: <IconDesktop size={14} />,
            run: () => postUserAction({ type: "openDesktop" }),
          }
        : {
            id: "open-in-browser",
            label: texts.openInBrowser,
            icon: <IconGlobe size={14} />,
            run: () => postUserAction({ type: "openInBrowser" }),
          },
    ],
  ];

  const choose = (item: MoreActionItem) => {
    // 先收菜单再执行（与右键菜单同序）：动作可能打开模态 / 抽屉，菜单留着会挡在上面。
    restoreFocusRef.current = true;
    setOpen(false);
    item.run();
  };

  const focusMenuItem = (key: "ArrowDown" | "ArrowUp") => {
    const items = [
      ...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
    ];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) {
      (key === "ArrowDown" ? items[0] : items[items.length - 1])?.focus();
      return;
    }
    const step = key === "ArrowDown" ? 1 : -1;
    items[(at + step + items.length) % items.length]?.focus();
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      focusMenuItem(event.key);
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
      (event.key === "Home" ? items?.[0] : items?.[items.length - 1])?.focus();
    } else if (event.key === "Tab") {
      // 菜单不困住 Tab：关闭并归还焦点到触发按钮，随后浏览器从它继续默认的焦点顺序。
      dismiss(true);
    }
  };

  return (
    <span ref={rootRef} className="more-actions">
      <button
        ref={triggerRef}
        type="button"
        className="icon-btn more-actions-trigger"
        title={texts.moreActions}
        aria-label={texts.moreActions}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          if (open) dismiss(false);
          else {
            initialFocusRef.current = "first";
            setOpen(true);
          }
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          if (open) focusMenuItem(event.key);
          else {
            initialFocusRef.current = event.key === "ArrowUp" ? "last" : "first";
            setOpen(true);
          }
        }}
      >
        <IconMore size={15} />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          className="ctx-menu more-actions-menu"
          role="menu"
          aria-label={texts.moreActions}
          onKeyDown={onMenuKeyDown}
          // 菜单自己身上的右键不弹系统菜单（窗口级判据看它不在正文区，会放行）。
          onContextMenu={(event) => event.preventDefault()}
        >
          {groups.map((group, index) => (
            <Fragment key={group[0]?.id ?? index}>
              {index > 0 ? <div className="more-actions-separator" role="separator" /> : null}
              {group.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="ctx-menu-item more-actions-item"
                  data-action={item.id}
                  title={item.label}
                  onClick={() => choose(item)}
                >
                  {item.icon}
                  <span className="more-actions-item-text">{item.label}</span>
                </button>
              ))}
            </Fragment>
          ))}
        </div>
      ) : null}
    </span>
  );
}
