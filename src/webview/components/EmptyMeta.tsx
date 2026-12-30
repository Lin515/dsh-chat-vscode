import { useState } from "react";
import type { AgentPresetsView, WorkspaceView } from "../../shared/chat";
import type { WorkspaceManagement } from "../../shared/workspaceManagement";
import { post } from "../bridge";
import { workspaceDirView, type WorkspaceDirView } from "../composerDir";
import { workspaceInScope } from "../workspaceEditor";
import {
  currentManagedWorkspace,
  explicitManagedWorkspace,
  workspaceAdditionalCount,
  workspaceRootChoices,
  workspaceRootSwitch,
  type SessionWorkspaceAttribution,
} from "../workspaceEntry";
import { IconAgentPreset, IconCheck, IconChevronDown, IconFolder, IconWrench } from "../icons";
import { splitPath } from "../pathDisplay";
import { isCurrentPresetOnlyChoice, presetDisplayText, presetLabel } from "../presetDisplay";
import { useTexts } from "../texts";
import { Popover } from "./primitives";

/**
 * 空态页（新会话的初始页面）上的两行元信息：**这个会话落在哪个目录**、
 * **它用哪套 agent 组装**。
 *
 * 已有历史但尚未锁定预设时，输入区复用同一枚预设胶囊。
 *
 * 工作目录行在空会话页才可改：打开着文件夹时把工作区根目录作为预设列出，
 * 并允许（宿主没禁用时）选一个工作区外目录；没有根目录列表的老宿主仍走原来的
 * 系统目录选择器。已有对话不会再渲染这里，标题栏那枚目录只是静态说明——目录是
 * 创建时定下的事实，扩展没有可用的接口改它。
 *
 * `workspace` / `agentPresets` 的可见性判据都在宿主侧定死（`ChatState` 的字段注释）：
 * 拿不到就整个不渲染，而不是渲染一个空壳。这里只做渲染与本地的展开态。
 */
export function EmptyMeta({
  workspace,
  sessionId,
  agentPresets,
  agentPreset,
  onManageWorkspace,
}: {
  sessionId?: string;
  /** 新会话的工作目录；拿不到（旧宿主）就不显示这一行。 */
  workspace?: WorkspaceView;
  /** 部署提供的预设目录；空表 / 不可选择时整个下拉框不出现。 */
  agentPresets?: AgentPresetsView;
  /** 当前会话生效的预设 id；不知道是哪个时同样不渲染（官方 chip 同口径）。 */
  agentPreset?: string;
  /** 打开工作区管理抽屉；不传时目录菜单不渲染管理入口。 */
  onManageWorkspace?: (workspaceId?: string) => void;
}) {
  return (
    <div className="empty-meta">
      <WorkspaceChip workspace={workspace} onManageWorkspace={onManageWorkspace} />
      {agentPresets && <AgentPresetChip key={sessionId} sessionId={sessionId} catalog={agentPresets} current={agentPreset} />}
    </div>
  );
}

/**
 * 目录文字：拆成「目录前缀 + 末段」，末段不参与收缩。
 *
 * 与正文里路径类节点的口径同一套（`pathDisplay.splitPath` + `.row-detail-dir`）：
 * 窄侧栏里先被裁掉的应该是前面的目录层级，而不是用户真正在看的那个目录名。
 * 不认识（不是路径）时原样一段。
 */
function PathText({ path }: { path: string }) {
  const parts = splitPath(path);
  if (!parts) return <span className="meta-name">{path}</span>;
  return (
    <>
      {parts.dir ? <span className="meta-dir">{parts.dir}</span> : null}
      <span className="meta-name">{parts.name}</span>
    </>
  );
}

/**
 * 工作目录那一行。
 *
 * - **打开着文件夹**：胶囊可点，菜单列出全部根目录（当前那个打勾）与「选择其他
 *   文件夹…」（`canPickOther` 明确为 false 时不显示）；点根目录发 `switchRoot`，
 *   点其他文件夹发 `pickOtherRoot`；
 * - **可改**（没打开文件夹、选过或没选过）：沿用空态页原来的系统目录选择器
 *   （`pickWorkspace`），没选过时显示「未选择工作区」；
 * - **老宿主 / 跟随 VS Code**：静态文字，悬停说明它跟着 VS Code。
 *
 * 判据由宿主下发（`WorkspaceView.roots` / `locked` / `canPickOther`）而不是界面
 * 自己问「有没有打开文件夹」—— webview 读不到 VS Code 的工作区状态。
 */
function WorkspaceChip({
  workspace,
  onManageWorkspace,
}: {
  workspace?: WorkspaceView;
  onManageWorkspace?: (workspaceId?: string) => void;
}) {
  const texts = useTexts();
  const view = workspaceDirView(workspace);
  const [open, setOpen] = useState(false);
  if (!view) return null;
  const chosen = view.path;
  const management = workspace?.management;
  // 胶囊上的 +N 属于当前明确归属的工作区；同路径唯一匹配只用于管理快捷入口，
  // 未分组空壳不能因此显示某个已注册工作区的附加目录数。
  const attributedWorkspace = explicitManagedWorkspace(management, chosen);
  const additionalCount = attributedWorkspace ? workspaceAdditionalCount(attributedWorkspace) : 0;
  const body = (
    <>
      <IconFolder size={13} />
      <span className="meta-label">
        {chosen ? <PathText path={chosen} /> : <span className="meta-name">{texts.workspaceNone}</span>}
      </span>
      {additionalCount > 0 ? (
        <span className="workspace-extra-count" title={texts.workspaceAdditionalCount(additionalCount)}>
          +{additionalCount}
        </span>
      ) : null}
    </>
  );

  if (view.mode === "locked") {
    // 静态行也要能读到**完整路径**：窄侧栏里上面那段目录前缀是被裁掉的
    return (
      <span className="meta-chip is-static" title={`${view.path}\n${texts.workspaceLocked}`}>
        {body}
      </span>
    );
  }

  if (view.mode === "disabled") {
    // 宿主明确禁用外部目录：仍显示当前值，但不给任何选择入口（系统选择器也是外部目录）
    return (
      <span className="meta-chip is-static" title={texts.workspacePickDisabled}>
        {body}
      </span>
    );
  }

  if (view.mode === "pick") {
    // 悬停说明点下去会发生什么；没选过时说「选择工作目录」，选过时说「更改工作目录」。
    // 没选过时不把 title 拼成「（空行）+ 提示」，所以两条分开写。
    const title = chosen ? `${chosen}\n${texts.workspaceChange}` : texts.workspaceChoose;
    return (
      <button className="meta-chip" title={title} onClick={() => post({ type: "pickWorkspace" })}>
        {body}
        <IconChevronDown size={9} />
      </button>
    );
  }

  return (
    <span className="anchor meta-workspace-anchor">
      <button
        className="meta-chip"
        title={chosen ? `${chosen}\n${texts.dirSwitchRoot}` : texts.dirSwitchRoot}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {body}
        <IconChevronDown size={9} />
      </button>
      {/* 定位基准是只包着目录胶囊的锚点容器，不是整块元信息：容器高度等于按钮高度，
          菜单因此紧贴按钮下方展开；容器宽度占满元信息列，菜单沿用原有宽度并相对
          按钮居中，不会像直接挂在按钮窄盒上那样把根目录名和路径挤成省略号。 */}
      <Popover open={open} onClose={() => setOpen(false)} align="center" drop="down">
        <WorkspaceMenu
          view={view}
          onClose={() => setOpen(false)}
          management={management}
          onManage={onManageWorkspace}
        />
      </Popover>
    </span>
  );
}

/**
 * 工作目录菜单：当前值先说清，再列可选项。
 *
 * 根目录用去重短名（`shortDirectoryLabels`），完整路径挂在 `title` 上；当前目录
 * 是工作区外目录时，在根目录上方单独列一条已选中行——用户点过「选择其他文件夹…」
 * 之后要能看出现在落在哪，而不是一列根目录里一个都没勾。
 */
export function WorkspaceMenu({
  view,
  onClose,
  management,
  onManage,
}: {
  view: WorkspaceDirView;
  onClose: () => void;
  /** 支持多目录管理时才显示附加目录计数与底部「管理当前工作区…」。 */
  management?: WorkspaceManagement;
  onManage?: (workspaceId?: string) => void;
}) {
  const texts = useTexts();
  const choices = workspaceRootChoices(view, management);
  const current = currentManagedWorkspace(management, view.path);
  const canManage = current ? workspaceInScope(current, view.roots) : view.currentInRoots;
  const choose = (choice: (typeof choices)[number]) => {
    onClose();
    const request = workspaceRootSwitch(choice);
    if (request) post(request);
  };
  return (
    <>
      <div className="popover-section">{texts.dirSwitchRoot}</div>
      {view.currentInRoots ? null : (
        <div className="popover-item is-selected" title={view.path}>
          <span className="popover-item-icon">
            <IconCheck size={14} />
          </span>
          <span className="popover-item-main">{view.name}</span>
          <span className="popover-item-sub">{view.path}</span>
        </div>
      )}
      {choices.map((choice) => (
        <button
          key={choice.key}
          className={`popover-item${choice.current ? " is-selected" : ""}`}
          title={`${choice.label}\n${choice.subtitle}`}
          data-workspace-id={choice.workspaceId}
          onClick={() => choose(choice)}
        >
          <span className="popover-item-icon">
            {choice.current ? <IconCheck size={14} /> : <IconFolder size={14} />}
          </span>
          <span className="popover-item-main">{choice.label}</span>
          {choice.additionalCount > 0 ? (
            <span className="workspace-extra-count" title={texts.workspaceAdditionalCount(choice.additionalCount)}>
              +{choice.additionalCount}
            </span>
          ) : null}
          <span className="popover-item-sub">{choice.subtitle}</span>
        </button>
      ))}
      {view.canPickOther ? (
        <button
          className="popover-item"
          onClick={() => {
            onClose();
            post({ type: "pickOtherRoot" });
          }}
        >
          <span className="popover-item-icon">
            <IconFolder size={14} />
          </span>
          <span className="popover-item-main">{texts.dirOtherFolder}</span>
        </button>
      ) : null}
      {management && onManage && canManage ? (
        <>
          <div className="popover-sep" role="separator" />
          <button
            type="button"
            className="popover-item workspace-manage-entry"
            data-action="manage-workspaces"
            title={texts.workspaceManageCurrent}
            onClick={() => {
              onClose();
              onManage(current?.workspaceId);
            }}
          >
            <span className="popover-item-icon">
              <IconWrench size={14} />
            </span>
            <span className="popover-item-main">{texts.workspaceManageCurrent}</span>
          </button>
        </>
      ) : null}
    </>
  );
}

/**
 * 已有会话目录标签的只读详情：工作区标题、会话执行目录、同工作区其他目录，以及
 * 「管理当前工作区…」直达编辑。这里没有目录选择入口——已有会话的创建目录不可改。
 */
export function WorkspaceDirDetails({
  attribution,
  onManage,
}: {
  attribution: SessionWorkspaceAttribution;
  onManage: (workspaceId: string) => void;
}) {
  const texts = useTexts();
  const title = attribution.workspace.title || attribution.workspace.path;
  return (
    <div className="workspace-dir-details">
      <div className="popover-section">{texts.workspaceName}</div>
      <div className="workspace-dir-title" title={title}>
        {title}
      </div>
      <div className="workspace-dir-line" title={attribution.executionDirectory}>
        {texts.sessionDir(attribution.executionDirectory)}
      </div>
      {attribution.otherFolders.length > 0 ? (
        <>
          <div className="popover-section">{texts.workspaceOtherFolders}</div>
          <div className="workspace-dir-folders">
            {attribution.otherFolders.map((folder) => (
              <div key={folder} className="workspace-dir-folder" title={folder}>
                <IconFolder size={12} />
                <span>{folder}</span>
              </div>
            ))}
          </div>
        </>
      ) : null}
      {attribution.canManage ? (
        <>
          <div className="popover-sep" role="separator" />
          <button
            type="button"
            className="popover-item workspace-dir-manage"
            title={texts.workspaceManageCurrent}
            onClick={() => onManage(attribution.workspace.workspaceId)}
          >
            <span className="popover-item-icon">
              <IconWrench size={14} />
            </span>
            <span className="popover-item-main">{texts.workspaceManageCurrent}</span>
          </button>
        </>
      ) : null}
    </div>
  );
}

/**
 * agent 预设下拉框。
 *
 * 渲染条件**一条不许少**：宿主允许选择预设（`selectable`，见 `agentPresetsFromList`）、
 * 目录非空、且知道当前生效的是哪一个。少任何一条都整个不出现——一个点开只有
 * 「当前这一个」或点不动的控件比没有更糟。
 *
 * 菜单里是**卡片**（名字 + 最多三行描述 + 选中对勾），不是输入区那种单行候选：
 * 描述是选择的依据，挤成一行省略号等于没有（用户 2026-09-22 口径，与官方菜单一致）。
 *
 * 选择只影响当前会话：新会话从配置项（`dshChat.agentPreset`，没配就是
 * 服务端的默认预设）重新开始，与官方 chip 的「暂存值用掉就忘」同一口径。
 */
export function AgentPresetChip({
  catalog,
  current,
  sessionId,
  history,
}: {
  catalog?: AgentPresetsView;
  current?: string;
  sessionId?: string;
  history?: boolean;
}) {
  const texts = useTexts();
  const [open, setOpen] = useState(false);
  if (!catalog || !catalog.selectable || catalog.options.length === 0 || !current ||
      isCurrentPresetOnlyChoice(catalog, current)) return null;
  // 已记录但不在可选目录里的预设（隐藏 / legacy 关闭）由 unavailable 给展示元数据，
  // 仍没有时按内置词典或 id 回退；与官方 currentPreset 同口径。
  const label = presetLabel(catalog, current, texts);
  return (
    <>
      <button
        className="meta-chip"
        title={history ? texts.agentPresetHistory : texts.agentPresetSeat}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <IconAgentPreset size={13} />
        <span className="meta-label">{label}</span>
        <IconChevronDown size={9} />
      </button>
      {/* 相对整块居中，避免窄栏裁切；输入区向上展开。 */}
      <Popover open={open} onClose={() => setOpen(false)} align="center" drop={history ? "up" : "down"}>
        <div className="popover-section">{texts.agentPresetLabel}</div>
        {catalog.options.map((option) => {
          // 展示名与描述只有这一份折叠（随产品交付的走词典、用户写的用原文）
          const text = presetDisplayText(option, texts, catalog.legacy === true);
          const selected = option.id === current;
          return (
            <button
              key={option.id}
              className={`preset-card${selected ? " is-selected" : ""}`}
              // 简述在界面上最多三行，悬停要能读到全文（`.preset-card-desc` 的 clamp）
              title={text.description}
              onClick={() => {
                setOpen(false);
                // 每一档都照发，包括界面上正带着对勾的那一档：`current` 是宿主回来的
                // 生效值，回帧之前它还是上一档，用户这时改点回旧档（或连点两档）不能被
                // 界面的旧值吞掉。在途 / 生效值去重由宿主负责。
                post({ type: "setAgentPreset", id: option.id, sessionId: sessionId ?? null });
              }}
            >
              <span className="preset-card-head">
                <span className="preset-card-name">{text.name}</span>
                {selected ? (
                  <span className="preset-card-check">
                    <IconCheck size={13} />
                  </span>
                ) : null}
              </span>
              <span className="preset-card-desc">
                {text.description ?? texts.agentPresetNoDescription}
              </span>
            </button>
          );
        })}
      </Popover>
    </>
  );
}
