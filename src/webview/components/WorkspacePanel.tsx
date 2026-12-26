import { IconClose } from "../icons";
import { useTexts } from "../texts";
import { WorkspaceEditorView } from "./WorkspaceEditorView";
import { WorkspaceListView } from "./WorkspaceListView";
import { useWorkspacePanel, type WorkspacePanelProps } from "./useWorkspacePanel";

/**
 * 工作区管理抽屉（多目录工作区的列表与编辑）。
 *
 * 两个层级共用同一个窄抽屉，范围完全由 VS Code 根目录决定，没有范围切换：
 * - 单根直接编辑该根的工作区（`initialId` / `currentId` 明确时优先，唯一匹配也直达；
 *   同根多个 ID 时只让用户在该根内选择；未注册的本机根直接打开预填的新建草稿）；
 * - 多根只列主目录对应根目录的工作区与本机未注册根，点击进入编辑；
 * - 无根列出全部 DSH 工作区；列表顶部的 ＋ 打开空草稿，目录由管理页的目录选择器确认。
 * 单根编辑保存 / 取消 / 关闭都回聊天，不能返回全局列表；多根与无根从列表进入的编辑
 * 保存 / 取消回列表。顶部的 ＋ 与未注册根目录只打开**本地**新建草稿，用户点保存之前
 * 不发任何写请求。管理本身不切换会话，也不自动注册 VS Code 根目录。
 * `management.local === false` 时仍按 `workspace.roots` 筛选，只禁用本机导入 / 选择 / 定位。
 *
 * 状态机与请求纪律见 {@link useWorkspacePanel}；本组件只负责抽屉外壳与视图切换。
 * 键盘：抽屉的 ESC 走 `useEscapeLayer` 的抽屉层；目录菜单打开时 ESC 只收菜单。
 * 进入编辑聚焦名称输入，返回列表聚焦搜索框；菜单打开聚焦第一项，关闭后回到触发钮。
 */
export function WorkspacePanel(props: WorkspacePanelProps) {
  const texts = useTexts();
  const port = useWorkspacePanel(props);
  const { state, actions } = port;

  if (!state.management) {
    return (
      <>
        <div className="drawer-backdrop" onClick={props.onClose} />
        <div
          className="drawer ws-panel"
          role="dialog"
          aria-modal="true"
          aria-label={texts.workspaceManage}
        >
          <div className="drawer-head ws-head">
            <span className="ws-head-title">{texts.workspaceManage}</span>
            <span className="ws-spacer" />
            <button
              type="button"
              className="icon-btn"
              title={texts.close}
              aria-label={texts.close}
              onClick={props.onClose}
            >
              <IconClose size={14} />
            </button>
          </div>
          <div className="drawer-body ws-body">
            <div className="popover-empty">{texts.workspaceManageUnavailable}</div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="drawer-backdrop" onClick={actions.requestClose} />
      <div
        className="drawer ws-panel"
        role="dialog"
        aria-modal="true"
        aria-label={texts.workspaceManage}
      >
        {state.view === "list" ? (
          <WorkspaceListView port={port} />
        ) : (
          <WorkspaceEditorView port={port} />
        )}
      </div>
    </>
  );
}
