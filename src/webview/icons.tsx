import type { SVGProps } from "react";
import { dpLength } from "./uiScale";

/**
 * Line icons in the same visual family Continue uses (heroicons outline, MIT):
 * 24×24 viewBox, 1.6 stroke, round caps, no fill, inheriting currentColor.
 * Sizing is left to CSS so icons stay crisp at 12/14/16px.
 *
 * `size` 是**设计像素**：尺寸写成 `calc(N * var(--dp))`，跟着界面倍率走；倍率 1 时
 * 解算回 N px（与原先逐像素一致）。描边随 viewBox 缩放——图标整体等比，不做
 * `non-scaling-stroke`（那会让大字号下的笔画细得发飘）。
 */

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

function Icon({ size = 14, style, children, ...rest }: IconProps) {
  return (
    <svg
      style={{ width: dpLength(size), height: dpLength(size), ...style }}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

export const IconPlus = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);

/** 横向三点：顶栏右侧「更多操作」菜单的常驻入口（窄栏也保留）。 */
export const IconMore = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none" />
    <circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none" />
  </Icon>
);

/** 书签：收藏回答；`filled` = 已收藏。 */
export const IconBookmark = ({ filled = false, ...p }: IconProps & { filled?: boolean }) => (
  <Icon {...p} fill={filled ? "currentColor" : "none"}>
    <path d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.5 48.5 0 0 1 11.186 0z" />
  </Icon>
);

/** 铃铛：更多操作菜单里的「消息通知」（打开已有通知抽屉）。 */
export const IconBell = (p: IconProps) => (
  <Icon {...p}>
    <path d="M14.857 17.082a23.85 23.85 0 0 0 5.454-1.31A8.97 8.97 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.97 8.97 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.26 24.26 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0" />
  </Icon>
);

/** 带横线的文档：更多操作菜单里的「查看日志」。 */
export const IconLogs = (p: IconProps) => (
  <Icon {...p}>
    <rect x="5" y="3" width="14" height="18" rx="2" />
    <path d="M8.5 8h7M8.5 12h7M8.5 16h4" />
  </Icon>
);

/** 信息圆：更多操作菜单里的「诊断信息」。 */
export const IconInfo = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 11v5" />
    <circle cx="12" cy="7.5" r="1.05" fill="currentColor" stroke="none" />
  </Icon>
);

/** 目标条的目标字形（靶心）。 */
export const IconTarget = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="8" />
    <circle cx="12" cy="12" r="3.2" />
  </Icon>
);

/** 暂停目标（两根竖条）。 */
export const IconPause = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9.5 5v14M14.5 5v14" />
  </Icon>
);

/** 恢复目标（播放三角）。 */
export const IconPlay = (p: IconProps) => (
  <Icon {...p}>
    <path d="M8 5.5v13l10-6.5z" />
  </Icon>
);

/**
 * agent 预设（三个节点两两相连）。
 *
 * 形状与官方 `IconAgentPresetOutline16` 同义：预设就是「一个会话组装了哪些插件」，
 * 那三个节点是组装里的角色。本仓库的图标是描边家族，所以按 24 视窗重画，不搬它的
 * 填充路径。
 */
export const IconAgentPreset = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="5.2" r="2.2" />
    <circle cx="6" cy="18" r="2.2" />
    <circle cx="18" cy="18" r="2.2" />
    <path d="M10.8 7.1 7.2 15.8M13.2 7.1l3.6 8.7M8.2 18h7.6" />
  </Icon>
);

/** 代码类工具（`run_code`）。 */
export const IconCode = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9 7.5 4.5 12 9 16.5M15 7.5 19.5 12 15 16.5" />
  </Icon>
);

/**
 * 分支：主线**自上而下**（左侧竖干），支线从主干**向右**分出去、再自上而下
 * 落到自己的端点。
 *
 * 旧版是三个圆点 + 一段没接到主干的弧：弧线悬在半空、也没有明确的「分出方向」，
 * 15px 下看不出哪条是分支（用户 2026-09-14 口径：分支方向应当是自上而下或
 * 从左至右）。现在按 git 分支图的读法画：竖干两端各一个端点圆，支线从竖干
 * 中部向右拐出、再向下接到右边的端点圆。
 */
export const IconBranch = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="7" cy="5" r="2.2" />
    <circle cx="7" cy="19" r="2.2" />
    <circle cx="17.5" cy="19" r="2.2" />
    <path d="M7 7.2v9.6" />
    <path d="M7 12h6.5a4 4 0 0 1 4 4v0.8" />
  </Icon>
);

export const IconHistory = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 12a9 9 0 1 0 3-6.7" />
    <path d="M3 4v5h5" />
    <path d="M12 8v4.5l3 1.8" />
  </Icon>
);

export const IconOpenInEditor = (p: IconProps) => (
  <Icon {...p}>
    <path d="M14 4h6v6" />
    <path d="M20 4l-8.5 8.5" />
    <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </Icon>
);

/**
 * 官方权限图标：取自 DeepSeek Harness（MIT，Copyright (c) 2026 DeepSeek）
 * `packages/client/ui-primitives/src/PermissionIcon.tsx`，
 * 上游 dsh-v0.2.1-alpha.2 / d743267388641bc76f17c45ce8b4c231aed1d32c。
 * 路径与逐路径属性原样保留；Regular 用 16×16 视窗、1px 描边，不继承本地
 * 24×24 图标的圆端点。只将尺寸接到设计像素，补上 focusable 与 SVG props。
 */
function PermissionIcon({ size = 16, style, children, ...rest }: IconProps) {
  return (
    <svg
      style={{ width: dpLength(size), height: dpLength(size), ...style }}
      viewBox="0 0 16 16"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
      strokeWidth={1}
      {...rest}
    >
      {children}
    </svg>
  );
}

export const IconPermissionReadOnly = (p: IconProps) => (
  <PermissionIcon {...p}>
    <path d="M5.08545 8.13775L7.18455 10.2368C7.26636 10.3187 7.4003 10.3142 7.47649 10.2271L11.5148 5.61194" stroke="currentColor" />
    <path d="M6.59624 2.14853C7.50155 1.80917 8.49914 1.80919 9.40444 2.14859L13.9245 3.84317V7.11961C13.9245 11.6089 10.5565 13.5975 8.00035 14.5779C5.44423 13.5975 2.07544 11.6089 2.07544 7.11961V3.84317L6.59624 2.14853Z" stroke="currentColor" strokeLinejoin="round" />
  </PermissionIcon>
);

export const IconPermissionWorkspaceWrite = (p: IconProps) => (
  <PermissionIcon {...p}>
    <path d="M6.4209 1.68067C7.43922 1.299 8.56177 1.29898 9.58008 1.68067L14.0996 3.375C14.2946 3.44811 14.4236 3.63455 14.4238 3.84278V6.89063C14.1115 6.71853 13.7761 6.58312 13.4238 6.48926V4.18946L9.22852 2.61621C8.43657 2.31947 7.56341 2.31939 6.77148 2.61621L2.5752 4.18946V7.11914C2.5752 11.1796 5.52369 13.056 8 14.0391C8.27653 13.9293 8.55827 13.8067 8.8418 13.6729C9.07101 13.9468 9.33228 14.1929 9.62012 14.4053C9.12409 14.6579 8.63578 14.8696 8.17871 15.0449C8.0637 15.0889 7.93628 15.0889 7.82129 15.0449C5.22011 14.0472 1.5752 11.9381 1.5752 7.11914V3.84278C1.57541 3.63469 1.70463 3.44821 1.89941 3.375L6.4209 1.68067Z" fill="currentColor" />
    <path d="M5.26392 6.60339H10.7361" stroke="currentColor" />
    <path d="M5.26392 9.86902H8.32833" stroke="currentColor" />
    <path d="M10.0317 13.2229C10.263 13.3929 10.4943 13.563 10.7256 13.733C10.7932 13.6482 10.8608 13.5634 10.9284 13.4786C12.1455 11.9522 13.3626 10.4258 14.5798 8.89935C14.6474 8.81455 14.715 8.72975 14.7826 8.64495C14.4143 8.37419 14.046 8.10344 13.6777 7.83268C13.6169 7.92252 13.5562 8.01236 13.4954 8.10219C12.4016 9.71926 11.3078 11.3363 10.214 12.9534C10.1532 13.0432 10.0924 13.1331 10.0317 13.2229Z" fill="currentColor" />
    <path d="M12.6516 12.6696C12.6516 12.925 12.6516 13.1804 12.6516 13.4359C12.6952 13.4378 12.7387 13.4398 12.7823 13.4417C13.5663 13.4768 14.3504 13.5118 15.1345 13.5469C15.178 13.5488 15.2216 13.5508 15.2651 13.5527C15.2651 13.2194 15.2651 12.8861 15.2651 12.5527C15.2216 12.5547 15.178 12.5566 15.1345 12.5586C14.3504 12.5936 13.5663 12.6287 12.7823 12.6637C12.7387 12.6657 12.6952 12.6676 12.6516 12.6696Z" fill="currentColor" />
  </PermissionIcon>
);

export const IconPermissionFullAccess = (p: IconProps) => (
  <PermissionIcon {...p}>
    <path d="M6.59624 2.14853C7.50155 1.80917 8.49914 1.80919 9.40444 2.14859L13.9245 3.84317V7.11961C13.9245 11.6089 10.5565 13.5975 8.00035 14.5779C5.44423 13.5975 2.07544 11.6089 2.07544 7.11961V3.84317L6.59624 2.14853Z" stroke="currentColor" strokeLinejoin="round" />
    <path d="M8 4.39209V9.89209" stroke="currentColor" />
    <path d="M8 10.8081V11.8081" stroke="currentColor" />
  </PermissionIcon>
);

export const IconPermissionAutoReview = (p: IconProps) => (
  <PermissionIcon {...p}>
    <path d="M6.59624 2.14853C7.50155 1.80917 8.49914 1.80919 9.40444 2.14859L13.9245 3.84317V7.11961C13.9245 11.6089 10.5565 13.5975 8.00035 14.5779C5.44423 13.5975 2.07544 11.6089 2.07544 7.11961V3.84317L6.59624 2.14853Z" stroke="currentColor" strokeLinejoin="round" />
    <path d="M5.75 10.15L8 4.95L10.25 10.15M6.43 8.59H9.57" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" />
  </PermissionIcon>
);

/** 子代理（一个主节点分出两个分支）。 */
export const IconAgents = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="4.5" r="2" />
    <circle cx="6" cy="19" r="2" />
    <circle cx="18" cy="19" r="2" />
    <path d="M12 6.5v4M6 17v-3.5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2V17" />
  </Icon>
);

/** 后台任务（终端里的清单）。 */
export const IconJobs = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M7 9h6M7 13h10M7 17h4" />
  </Icon>
);

export const IconSlash = (p: IconProps) => (
  <Icon {...p}>
    <path d="M15 4l-6 16" />
  </Icon>
);

export const IconChevronLeft = (p: IconProps) => (
  <Icon {...p}>
    <path d="M15 5l-7 7 7 7" />
  </Icon>
);

export const IconStop = (p: IconProps) => (
  <Icon {...p}>
    <rect x="6" y="6" width="12" height="12" rx="1.5" />
  </Icon>
);

export const IconMicrophone = (p: IconProps) => (
  <Icon {...p}>
    <rect x="9" y="3" width="6" height="12" rx="3" />
    <path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3m-3 0h6" />
  </Icon>
);

export const IconSpeaker = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 9h4l5-4v14l-5-4H3zM15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12" />
  </Icon>
);

export const IconSend = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 12h16" />
    <path d="M13 5l7 7-7 7" />
  </Icon>
);

export const IconCopy = (p: IconProps) => (
  <Icon {...p}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15V6a2 2 0 0 1 2-2h9" />
  </Icon>
);

/**
 * 自动换行（官方 `IconWrapLinesOutlineRegular` 的同一意象：几行文字 + 一条回折箭头）。
 * 官方那枚在 `ui-primitives` 里没有随轨迹 vendor 过来，这里是同族线条重画的一份。
 */
export const IconWrapLines = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 6h16" />
    <path d="M4 12h13a3.5 3.5 0 0 1 0 7h-5" />
    <path d="M15 16l-3 3 3 3" />
    <path d="M4 18h6" />
  </Icon>
);

export const IconChevronRight = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9 5l7 7-7 7" />
  </Icon>
);

export const IconChevronDown = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 9l7 7 7-7" />
  </Icon>
);

/**
 * 扳手（Feather `tool`，MIT）：未知类工具节点（`others` 变体）的兜底图标。
 * 单条闭合路径、规整圆弧，13px 下与齿轮同标准——糊不成团。
 */
export const IconWrench = (p: IconProps) => (
  <Icon {...p}>
    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.92 6.92a2.12 2.12 0 0 1-3-3l6.92-6.92a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
  </Icon>
);

export const IconChat = (p: IconProps) => (
  <Icon {...p}>
    <path d="M20 15a2 2 0 0 1-2 2H8l-4 3.5V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z" />
  </Icon>
);

export const IconFile = (p: IconProps) => (
  <Icon {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
  </Icon>
);

/** 回形针：通用附件入口（图片与普通文件同一个按钮）。 */
export const IconAttach = (p: IconProps) => (
  <Icon {...p}>
    <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
  </Icon>
);

export const IconFolder = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 7a2 2 0 0 1 2-2h3.6a2 2 0 0 1 1.4.6L11.4 7H19a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Icon>
);

export const IconCheck = (p: IconProps) => (
  <Icon {...p}>
    <path d="M5 13l4.5 4.5L19 7" />
  </Icon>
);

export const IconClose = (p: IconProps) => (
  <Icon {...p}>
    <path d="M6 6l12 12M18 6L6 18" />
  </Icon>
);

export const IconAlert = (p: IconProps) => (
  <Icon {...p}>
    <path d="M10.3 4.3L2.6 17a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z" />
    <path d="M12 9v4M12 17h.01" />
  </Icon>
);

export const IconQuestion = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M9.5 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.8-.9 1.4v.3" />
    <path d="M12 17h.01" />
  </Icon>
);

export const IconTerminal = (p: IconProps) => (
  <Icon {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2" />
    <path d="M7 9l3 3-3 3M13 15h4" />
  </Icon>
);

export const IconPencil = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 20h4l11-11a2.8 2.8 0 0 0-4-4L4 16z" />
    <path d="M14 6l4 4" />
  </Icon>
);

export const IconSearch = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="11" cy="11" r="6" />
    <path d="M20 20l-4.5-4.5" />
  </Icon>
);

export const IconRead = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H19v15H6.5A2.5 2.5 0 0 0 4 20.5z" />
    <path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H19v3H6.5" />
  </Icon>
);

export const IconWrite = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 3v12" />
    <path d="M7.5 10.5L12 15l4.5-4.5" />
    <path d="M4 17.5V19a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-1.5" />
  </Icon>
);

/**
 * 地球：「更多操作」菜单中「在浏览器中打开」用的图标（VS Code 自己的 Simple Browser 也是地球）。
 *
 * 这里**必须**与「在编辑器中打开」的 `IconOpenInEditor` 区分开。两者原先都是
 * 「方框 + 右上角箭头」——本图标旁边的 `IconExternal` 就是那个形状（文件链接行在用），
 * 与 `IconOpenInEditor` 只差斜线长短（8.5 vs 8），15px 下完全分不出来（用户 2026-09-15
 * 报的：两颗按钮看起来一模一样）。地球的圆 + 赤道 + 经线在任何尺寸下都不会与
 * 方框类图标混淆。
 */
export const IconGlobe = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18" />
    <path d="M12 3c2.5 2.5 3.8 5.6 3.8 9S14.5 18.5 12 21c-2.5-2.5-3.8-5.6-3.8-9S9.5 5.5 12 3z" />
  </Icon>
);

/**
 * 显示器（heroicons `computer-desktop` outline 的简化画法）：顶部「打开 DSH 桌面端」。
 *
 * 与 `IconGlobe` 是**同一颗按钮的两种形态**（见 `App.tsx` 顶栏那颗「打开」按钮）：
 * 连的是桌面端内置服务时它打开的是桌面端应用窗口，地球会指错东西（浏览器那条路在
 * 那种连接下是关着的，见 `docs/design-desktop.md`「浏览器访问」），所以换成显示器。
 */
export const IconDesktop = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3 5.25A2.25 2.25 0 0 1 5.25 3h13.5A2.25 2.25 0 0 1 21 5.25v9.5A2.25 2.25 0 0 1 18.75 17H5.25A2.25 2.25 0 0 1 3 14.75z" />
    <path d="M9 17.25v1.007a3 3 0 0 1-.879 2.122L7.5 21h9l-.621-.621A3 3 0 0 1 15 18.257V17.25" />
  </Icon>
);

/** 归档盒（heroicons archive-box outline）：从工作区列表移出会话。 */
export const IconArchive = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.75 7.5a3 3 0 0 1 3-3h10.5a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H6.75a3 3 0 0 1-3-3z" />
    <path d="M3.75 7.5h16.5" />
    <path d="M9.5 11.5h5" />
  </Icon>
);

/**
 * 归档盒 + 向上箭头（heroicons archive-box-arrow-up 的同一套简化画法）：
 * 恢复归档会话。盒子轮廓与 `IconArchive` 逐字相同，只把里面那道横杠换成箭头——
 * 两颗图标在同一行里换着出现（归档视图与普通视图），轮廓不一致会看成两个东西。
 */
export const IconUnarchive = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.75 7.5a3 3 0 0 1 3-3h10.5a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H6.75a3 3 0 0 1-3-3z" />
    <path d="M3.75 7.5h16.5" />
    <path d="M12 16.5v-5" />
    <path d="M9.5 13.5 12 11l2.5 2.5" />
  </Icon>
);

/**
 * 多选形态开关：方框里一个勾（heroicons check-square 的同一套简化画法）。
 * 与行首那颗自绘复选框是同一个隐喻——这颗按钮点开，列表才长出那些方框。
 */
export const IconMultiSelect = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4.5 6.75a2.25 2.25 0 0 1 2.25-2.25h10.5a2.25 2.25 0 0 1 2.25 2.25v10.5a2.25 2.25 0 0 1-2.25 2.25H6.75a2.25 2.25 0 0 1-2.25-2.25z" />
    <path d="M8.6 12.1l2.3 2.3 4.5-5" />
  </Icon>
);

export const IconTrash = (p: IconProps) => (
  <Icon {...p}>
    <path d="M4 7h16" />
    <path d="M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
    <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
  </Icon>
);

export const IconPlug = (p: IconProps) => (
  <Icon {...p}>
    <path d="M9 3v5M15 3v5" />
    <path d="M6 8h12v3a6 6 0 0 1-6 6 6 6 0 0 1-6-6z" />
    <path d="M12 17v4" />
  </Icon>
);

export const IconExternal = (p: IconProps) => (
  <Icon {...p}>
    <path d="M14 4h6v6" />
    <path d="M20 4l-8 8" />
    <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
  </Icon>
);

/**
 * 向下箭头落到横线：多文件补丁目标跳到下方对应 diff 的导航图标。
 *
 * 与打开文件的 `IconExternal` 区分：两种普通单击的去向不同，图标不能共用。
 */
export const IconJumpToDiff = (p: IconProps) => (
  <Icon {...p}>
    <path d="M12 3.5v12" />
    <path d="M7.5 11L12 15.5 16.5 11" />
    <path d="M5 19.5h14" />
  </Icon>
);

export const IconRefresh = (p: IconProps) => (
  <Icon {...p}>
    <path d="M20 12a8 8 0 1 1-2.3-5.6" />
    <path d="M20 4v5h-5" />
  </Icon>
);

/** 时钟：轮尾「用时 X」胶囊的图标（官方 `IconClockOutline16` 同义）。 */
export const IconClock = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="8" />
    <path d="M12 8v4.5l3 1.5" />
  </Icon>
);

/** 钥匙：外部服务器的访问令牌入口（heroicons 24/outline `key`）。 */
export const IconKey = (p: IconProps) => (
  <Icon {...p}>
    <path d="M15.75 5.25C17.4069 5.25 18.75 6.59315 18.75 8.25M21.75 8.25C21.75 11.5637 19.0637 14.25 15.75 14.25C15.3993 14.25 15.0555 14.2199 14.7213 14.1622C14.1583 14.0649 13.562 14.188 13.158 14.592L10.5 17.25H8.25V19.5H6V21.75H2.25V18.932C2.25 18.3352 2.48705 17.7629 2.90901 17.341L9.408 10.842C9.81202 10.438 9.93512 9.84172 9.83785 9.2787C9.7801 8.94446 9.75 8.60074 9.75 8.25C9.75 4.93629 12.4363 2.25 15.75 2.25C19.0637 2.25 21.75 4.93629 21.75 8.25Z" />
  </Icon>
);

/**
 * 轨迹：一条从起点绕到终点的路径（两端各一个端点圆，中间一段 S 形折线）。
 *
 * 旧版是三个圆点 + 两小段连线，15px 下只剩三个点、既不像路径也不说明「做过什么」；
 * 现在按「路线」的读法画：起点 → 折过去 → 终点，一眼能读出「这次会话走过的路」，
 * 与相邻的历史（时钟回绕）与分支（git 分叉）也不撞形状。
 */
export const IconTrajectory = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="5.5" cy="18.5" r="2.6" />
    <circle cx="18.5" cy="5.5" r="2.6" />
    <path d="M8.1 18.5h8.4a3.25 3.25 0 0 0 0-6.5H7.5a3.25 3.25 0 0 1 0-6.5h8.4" />
  </Icon>
);

/**
 * 扩展签名图标（media/icon.svg，填充涂鸦，50×50 viewBox）：
 * 用作「思考」图标，思考中由 .icon-glow 点亮发光。
 */export const IconDsh = ({ size = 14, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 50 50"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
    <path d="M48.8354 10.0479C48.3232 9.79199 48.1025 10.2798 47.8032 10.5278C47.7007 10.6079 47.6143 10.7119 47.5273 10.8076C46.7793 11.624 45.9048 12.1597 44.7622 12.0957C43.0923 12 41.666 12.5356 40.4058 13.8398C40.1377 12.2319 39.2476 11.272 37.8926 10.6558C37.1836 10.3359 36.4668 10.0156 35.9702 9.31982C35.6235 8.82373 35.5293 8.27197 35.356 7.72754C35.2456 7.3999 35.1353 7.06396 34.7651 7.00781C34.3633 6.94385 34.2056 7.2876 34.0479 7.57568C33.418 8.75195 33.1733 10.0479 33.1973 11.3599C33.2524 14.312 34.4736 16.6641 36.8999 18.3359C37.1758 18.5278 37.2466 18.7197 37.1597 19C36.9946 19.5757 36.7974 20.1357 36.624 20.7119C36.5137 21.0801 36.3486 21.1597 35.9624 21C34.6309 20.4321 33.481 19.5918 32.4644 18.5757C30.7393 16.8721 29.1792 14.9917 27.2334 13.52C26.7764 13.1758 26.3193 12.856 25.8467 12.5518C23.8618 10.584 26.1069 8.96777 26.627 8.77588C27.1704 8.57568 26.8159 7.8877 25.0591 7.896C23.3022 7.90381 21.6953 8.50391 19.647 9.30371C19.3477 9.42383 19.0322 9.51172 18.7095 9.58398C16.8501 9.22363 14.9199 9.14355 12.9033 9.37598C9.10596 9.80762 6.07275 11.6396 3.84326 14.7681C1.16455 18.5278 0.53418 22.7998 1.30664 27.2559C2.11768 31.9521 4.46582 35.8398 8.07373 38.8799C11.8159 42.0322 16.1255 43.5762 21.041 43.2803C24.0269 43.104 27.3516 42.6963 31.1016 39.4561C32.0469 39.936 33.0396 40.1279 34.686 40.272C35.9546 40.3921 37.1758 40.208 38.1211 40.0078C39.6021 39.688 39.4995 38.2881 38.9639 38.0322C34.623 35.9678 35.5762 36.8081 34.71 36.1279C36.9155 33.4639 40.2402 30.6958 41.54 21.728C41.6426 21.0161 41.5557 20.5679 41.54 19.9917C41.5322 19.6396 41.6108 19.5039 42.0049 19.4639C43.0923 19.3359 44.1479 19.0317 45.1167 18.4878C47.9292 16.9199 49.064 14.3438 49.3315 11.2559C49.3711 10.7837 49.3237 10.2959 48.8354 10.0479ZM24.3262 37.8398C20.1196 34.4639 18.0791 33.3521 17.2358 33.3999C16.4482 33.4482 16.5898 34.3682 16.7632 34.9678C16.9443 35.5601 17.1812 35.9683 17.5117 36.4878C17.7402 36.832 17.8979 37.3442 17.2832 37.728C15.9282 38.584 13.5728 37.4399 13.4624 37.3838C10.7207 35.7358 8.42822 33.5601 6.81348 30.584C5.25342 27.7197 4.34766 24.6479 4.19775 21.3677C4.1582 20.5757 4.38672 20.2959 5.15869 20.1519C6.17529 19.96 7.22314 19.9199 8.23926 20.0718C12.5327 20.7119 16.1885 22.6719 19.2529 25.7759C21.002 27.5439 22.3252 29.6558 23.6885 31.7202C25.1377 33.9121 26.6978 36 28.6831 37.7119C29.3843 38.312 29.9434 38.7681 30.479 39.104C28.8643 39.2881 26.1699 39.3281 24.3262 37.8398ZM26.3433 24.6001C26.3433 24.248 26.6191 23.9678 26.9658 23.9678C27.0444 23.9678 27.1152 23.9839 27.1782 24.0078C27.2651 24.04 27.3438 24.0879 27.4067 24.1602C27.5171 24.272 27.5801 24.4321 27.5801 24.6001C27.5801 24.9521 27.3042 25.2319 26.9575 25.2319C26.6108 25.2319 26.3433 24.9521 26.3433 24.6001ZM32.6064 27.8799C32.2046 28.0479 31.8027 28.1919 31.4165 28.208C30.8179 28.2397 30.1641 27.9922 29.8096 27.688C29.2583 27.2158 28.8643 26.9521 28.6987 26.1279C28.6279 25.7759 28.6675 25.2319 28.7305 24.9199C28.8721 24.248 28.7144 23.8159 28.2495 23.4238C27.8716 23.104 27.3911 23.0161 26.8633 23.0161C26.666 23.0161 26.4849 22.9277 26.3511 22.856C26.1304 22.7441 25.9492 22.4639 26.1226 22.1201C26.1777 22.0078 26.4458 21.7358 26.5088 21.688C27.2256 21.272 28.0527 21.4077 28.8169 21.7197C29.5259 22.0161 30.0615 22.5601 30.834 23.3281C31.6216 24.2559 31.7632 24.5117 32.2124 25.208C32.5669 25.752 32.8901 26.312 33.1104 26.9521C33.2446 27.3521 33.0713 27.6802 32.6064 27.8799Z" fillRule="nonzero" />
  </svg>
);

/*
 * 轨迹「种类标签」七枚字形（官方 `TrajectoryTable.tsx` 的 `KIND_ICON`）。
 *
 * 官方在窄容器下把种类标签收成 19px 的**纯图标**（`kindTagIcon` 显形、文字那枚
 * `kindTagLabel` 归零），下面这几枚就是那一档要显示的东西。官方那七枚来自
 * `@deepseek-ai/dsh-client-ui-primitives`（16 viewBox、1px 描边），而本仓库的图标家族是
 * **24 viewBox、1.6 描边、圆头圆角**，所以按家族口径重画、不照搬路径
 * （`IconAgentPreset` 当初也是这么处理的）。
 *
 * 名字带 `Kind` 前缀：与 `IconWrench` / `IconChat` 这些通用图标分开，免得以后有人按名字
 * 猜语义（`IconKindAssistant` 的形状是「星芒」，不是「对话气泡」）。
 * `tool` 与 `subtool` 共用 `IconWrench`——官方也是同一枚（靠色调区分，见
 * `.trajectory-kind.is-subtool`），这里不再复制一份。
 */

/**
 * 种类·系统：齿轮（官方 `IconSettingsOutlineRegular`）。
 *
 * 外圈是**八枚向外的方齿**（内径 6.4 / 外径 9.4 / 齿宽约 ±0.42 弧度，由 24 视窗算出来），
 * 中心一个 r=3.1 的圆。不画真齿轮的曲线齿——12px 下曲线糊成一圈。
 *
 * 第一版用八根辐条（像太阳/星号）当齿，光栅化对拍时墨量只有 0.216，官方是 0.31，
 * 形状明显不是一类；换成方齿后覆盖率与象限分布都对上了。
 */
export const IconKindSystem = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="3.1" />
    <path d="M9.39 6.16 8.17 3.42M15.83 3.42 14.61 6.16M14.29 6.02 15.36 3.22M20.78 8.64 17.98 9.71M17.84 9.39 20.58 8.17M20.58 15.83 17.84 14.61M17.98 14.29 20.78 15.36M15.36 20.78 14.29 17.98M14.61 17.84 15.83 20.58M8.17 20.58 9.39 17.84M9.71 17.98 8.64 20.78M3.22 15.36 6.02 14.29M6.16 14.61 3.42 15.83M3.42 8.17 6.16 9.39M6.02 9.71 3.22 8.64M8.64 3.22 9.71 6.02" />
  </Icon>
);

/** 种类·用户：单人剪影（官方 `IconUserOutlineRegular`）。 */
export const IconKindUser = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="8.6" r="3.6" />
    <path d="M5 19.5c0-3.31 3.13-6 7-6s7 2.69 7 6" />
  </Icon>
);

/** 种类·上下文：信息圆（官方那个 `InformationIcon`）。 */
export const IconKindContext = (p: IconProps) => (
  <Icon {...p}>
    <circle cx="12" cy="12" r="8.8" />
    <path d="M12 11.2v5.1" />
    <circle cx="12" cy="8.1" r="1.05" fill="currentColor" stroke="none" />
  </Icon>
);

/** 种类·上下文压缩：四角向心的四段箭头（官方那个 `CompactedIcon`）。 */
export const IconKindCompacted = (p: IconProps) => (
  <Icon {...p}>
    <path d="M3.5 3.5 9 9M3.5 3.5h5.2M3.5 3.5v5.2" />
    <path d="M20.5 3.5 15 9M20.5 3.5h-5.2M20.5 3.5v5.2" />
    <path d="M3.5 20.5 9 15M3.5 20.5h5.2M3.5 20.5v-5.2" />
    <path d="M20.5 20.5 15 15M20.5 20.5h-5.2M20.5 20.5v-5.2" />
  </Icon>
);

/**
 * 种类·助手（模型）：一大两小三枚四角星（官方 `IconSparkleRegular`）。
 *
 * 坐标是**官方那三枚星芒的角点等比换算到 24 视窗**（官方 16 视窗，×1.5）：
 * 主星四角 (0.875, 8) / (5.875, 3) / (10.875, 8) / (5.875, 13) → (1.3, 12) /
 * (8.8, 4.5) / (16.3, 12) / (8.8, 19.5)；两枚小星同理。四角星用四次二次曲线
 * 画（控制点在星心），形状与官方那四条三次曲线几乎重合。
 *
 * 第一版是凭手感画的（主星只到 15.3 × 15.3、整体偏右上），光栅化对拍时四象限
 * 墨量是 `[0.33, 0.34, 0.07, 0.26]`，官方是 `[0.22, 0.32, 0.22, 0.24]`
 * ——左下几乎空白，肉眼就是「星芒挤在右上角」。按官方角点换算后对上了。
 */
export const IconKindAssistant = (p: IconProps) => (
  <Icon {...p}>
    <path d="M1.3 12Q8.8 12 8.8 4.5Q8.8 12 16.3 12Q8.8 12 8.8 19.5Q8.8 12 1.3 12Z" />
    <path d="M18.6 2.3Q18.6 6.5 22.7 6.5Q18.6 6.5 18.6 10.6Q18.6 6.5 14.4 6.5Q18.6 6.5 18.6 2.3Z" />
    <path d="M18.6 15.7Q18.6 19.8 22.7 19.8Q18.6 19.8 18.6 23.9Q18.6 19.8 14.4 19.8Q18.6 19.8 18.6 15.7Z" />
  </Icon>
);

/** 官方 `search-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconSearchOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M6.58727 11.8586C9.55061 11.8586 11.9529 9.45637 11.9529 6.49304C11.9529 3.5297 9.55061 1.12744 6.58727 1.12744C3.62394 1.12744 1.22168 3.5297 1.22168 6.49304C1.22168 9.45637 3.62394 11.8586 6.58727 11.8586Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M10.2991 10.3933L14.7783 14.8725" stroke="currentColor" />
  </svg>
);

/** 官方 `browse-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconBrowseOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M4.9375 5.90295H11.0625" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M4.9375 9.02991H8.27841" stroke="currentColor" />
      <path d="M12.5 1.32617C13.3039 1.32617 14 1.95171 14 2.77637V13.2246C13.9996 14.0489 13.3036 14.6738 12.5 14.6738H3.5C2.69637 14.6738 2.00042 14.0489 2 13.2246V2.77637C2 1.95171 2.69613 1.32617 3.5 1.32617H12.5ZM3.5 2.32617C3.1993 2.32617 3 2.55186 3 2.77637V13.2246C3.00044 13.4489 3.19963 13.6738 3.5 13.6738H12.5C12.8004 13.6738 12.9996 13.4489 13 13.2246V2.77637C13 2.55186 12.8007 2.32617 12.5 2.32617H3.5Z" fill="currentColor" />
  </svg>
);

/** 官方 `edit-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconEditOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M8.85596 2.19971H4.19971C3.09514 2.19971 2.19971 3.09514 2.19971 4.19971V11.8003C2.19971 12.9049 3.09514 13.8003 4.19971 13.8003H11.8003C12.9049 13.8003 13.8003 12.9049 13.8003 11.8003V7.89893" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M7.7849 8.23878L13.888 2.13574" stroke="currentColor" />
  </svg>
);

/** 官方 `api-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconApiOutline = ({ size = 14, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M2 3L7 8L2 13" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M9 13H14" stroke="currentColor" />
  </svg>
);

/** 官方 `code-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconCodeOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M6.27612 1.5L4.52612 14.5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M11.4739 1.5L9.72388 14.5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M2.39868 5.5H14.0681" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M1.93188 10.5H13.6013" stroke="currentColor" />
  </svg>
);

/** 官方 `sparkle` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconSparkleOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M5.875 3C5.875 6.33333 7.54167 8 10.875 8C7.54167 8 5.875 9.66667 5.875 13C5.875 9.66667 4.20833 8 0.875 8C4.20833 8 5.875 6.33333 5.875 3Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M12.375 1.55823C12.375 3.39156 13.2917 4.30823 15.125 4.30823C13.2917 4.30823 12.375 5.22489 12.375 7.05823C12.375 5.22489 11.4583 4.30823 9.625 4.30823C11.4583 4.30823 12.375 3.39156 12.375 1.55823Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M12.375 10.4418C12.375 11.7751 13.0417 12.4418 14.375 12.4418C13.0417 12.4418 12.375 13.1084 12.375 14.4418C12.375 13.1084 11.7083 12.4418 10.375 12.4418C11.7083 12.4418 12.375 11.7751 12.375 10.4418Z" stroke="currentColor" />
  </svg>
);

/** 官方 `globe-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconGlobeOutline = ({ size = 14, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M7.99986 14.0887C11.3626 14.0887 14.0886 11.3627 14.0886 7.99998C14.0886 4.63727 11.3626 1.91125 7.99986 1.91125C4.63715 1.91125 1.91113 4.63727 1.91113 7.99998C1.91113 11.3627 4.63715 14.0887 7.99986 14.0887Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M2.34619 8H13.6538" stroke="currentColor" strokeLinecap="square" />
      <path vectorEffect="non-scaling-stroke" d="M7.99976 14.0889C9.23509 14.0889 10.1743 11.3629 10.1743 8.00006C10.1743 4.63739 9.23509 1.91138 7.99976 1.91138" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M7.99973 14.0889C6.76445 14.0889 5.8252 11.3629 5.8252 8.00006C5.8252 4.63739 6.76445 1.91138 7.99973 1.91138" stroke="currentColor" />
  </svg>
);

/** 官方 `agents-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconAgentsOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <rect vectorEffect="non-scaling-stroke" x="2.6" y="3.35" width="7.6" height="5.4" rx="1.8" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M6.4 3.35V1.85" stroke="currentColor" />
      <circle cx="5.05" cy="6.05" r="0.65" fill="currentColor" />
      <circle cx="7.75" cy="6.05" r="0.65" fill="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M2.15 13.85C2.15 11.45 4 10.45 6.4 10.45C8.8 10.45 10.65 11.45 10.65 13.85" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M11.95 4.45H12.15C12.9 4.45 13.4 4.95 13.4 5.7V7.5C13.4 8.25 12.9 8.75 12.15 8.75H11.95" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M11.9 10.95C13.05 11.3 13.8 12.2 13.85 13.85" stroke="currentColor" />
  </svg>
);

/** 官方 `clock-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconClockOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <circle vectorEffect="non-scaling-stroke" cx="8" cy="8" r="6.5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M8 4V8.5L11 10" stroke="currentColor" />
  </svg>
);

/** 官方 `goal-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconGoalOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M14.5001 8C14.5 9.28552 14.1188 10.5422 13.4045 11.611C12.6903 12.6799 11.6752 13.5129 10.4875 14.0049C9.29982 14.4968 7.99295 14.6255 6.73212 14.3747C5.4713 14.124 4.31314 13.505 3.4041 12.596C2.49514 11.687 1.87614 10.5288 1.62537 9.26798C1.37459 8.00716 1.50331 6.70028 1.99525 5.51261C2.48719 4.32494 3.32025 3.30981 4.3891 2.59557C5.45795 1.88134 6.71458 1.50008 8.0001 1.5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M11.5 8C11.5001 8.69227 11.2948 9.36901 10.9102 9.94463C10.5257 10.5202 9.97901 10.9689 9.33944 11.2338C8.69986 11.4987 7.99609 11.5681 7.31712 11.433C6.63816 11.2979 6.01449 10.9645 5.52501 10.475C5.03548 9.98552 4.70209 9.36185 4.56702 8.68289C4.43195 8.00392 4.50127 7.30015 4.76619 6.66057C5.03112 6.021 5.47976 5.47436 6.05538 5.08978C6.631 4.70519 7.30774 4.49995 8.00001 4.5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M8.00024 7.99976L11.2 4.80005" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M12.4719 5.62245C12.4246 5.66972 12.3569 5.69025 12.2913 5.67715L10.7814 5.37555C10.7022 5.35972 10.6402 5.29781 10.6244 5.2186L10.3228 3.70866C10.3097 3.6431 10.3302 3.57533 10.3775 3.52806L12.1826 1.723C12.2863 1.61929 12.4627 1.65879 12.5122 1.79684L12.9271 2.95225C12.9472 3.00847 12.9915 3.05272 13.0477 3.07291L14.2031 3.48774C14.3412 3.5373 14.3807 3.71368 14.277 3.81739L12.4719 5.62245Z" stroke="currentColor" />
  </svg>
);

/** 官方 `cordis-plugin-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconCordisPluginOutline = ({ size = 14, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="-.5 -.5 17 17"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path d="M3.16143 6.59068L1.75205 8.00006L3.10619 9.35419L2.39908 10.0613L0.832948 8.49517C0.559581 8.2218 0.559582 7.77831 0.832948 7.50494L2.45432 5.88357L3.16143 6.59068ZM8.49511 15.1671C8.22176 15.4405 7.77826 15.4404 7.50489 15.1671L5.93461 13.5968L6.64172 12.8897L8 14.248L9.40938 12.8386L10.1165 13.5457L8.49511 15.1671ZM15.1671 7.50494C15.4403 7.7782 15.4401 8.22179 15.1671 8.49517L13.652 10.0102L12.9449 9.30309L14.248 8.00006L12.8897 6.64178L13.5968 5.93467L15.1671 7.50494ZM9.35414 3.10624L8 1.7521L6.69696 3.05514L5.98986 2.34803L7.50489 0.833003C7.77828 0.559981 8.22186 0.559752 8.49511 0.833003L10.0612 2.39913L9.35414 3.10624Z" fill="currentColor" />
      <circle vectorEffect="non-scaling-stroke" cx="8" cy="8" r="1.76221" stroke="currentColor" />
  </svg>
);

/** 官方 `terminal-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconTerminalOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <rect vectorEffect="non-scaling-stroke" x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M4.5 6L6.75 8L4.5 10" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M8 10H11.25" stroke="currentColor" />
  </svg>
);

/** 官方 `checklist-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconChecklistOutline = ({ size = 14, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M3.75 6.25C4.7165 6.25 5.5 5.4665 5.5 4.5C5.5 3.5335 4.7165 2.75 3.75 2.75C2.7835 2.75 2 3.5335 2 4.5C2 5.4665 2.7835 6.25 3.75 6.25Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M7.5 4.5H13.5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M3.75 13.25C4.7165 13.25 5.5 12.4665 5.5 11.5C5.5 10.5335 4.7165 9.75 3.75 9.75C2.7835 9.75 2 10.5335 2 11.5C2 12.4665 2.7835 13.25 3.75 13.25Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M7.5 11.5H13.5" stroke="currentColor" />
  </svg>
);

/** 官方 `agent-preset-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconAgentPresetOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path d="M6.51867 12.3282C7.29816 12.6011 8.16475 12.6514 9.02269 12.4216C9.57879 12.2726 10.0784 12.0185 10.5087 11.6888C10.7819 12.0555 11.1606 12.3304 11.5913 12.4805C10.9688 13.029 10.2149 13.4478 9.35911 13.6771C8.13946 14.0038 6.90632 13.8971 5.82126 13.4533C6.15821 13.1562 6.4021 12.7652 6.51867 12.3282ZM9.17629 2.89409C11.1101 3.34433 12.739 4.81872 13.2889 6.87043C13.4219 7.3665 13.4811 7.8649 13.4774 8.35466C13.0924 8.13213 12.6422 8.01837 12.1741 8.05276L12.1711 8.05257C12.1539 7.77199 12.109 7.48889 12.0334 7.20684C11.6363 5.72533 10.5048 4.6372 9.13549 4.22844C9.25559 3.87667 9.29214 3.49087 9.22309 3.09892C9.2108 3.02922 9.19451 2.96108 9.17629 2.89409ZM4.7311 3.89107L4.78302 4.11879C4.87648 4.4488 5.04146 4.74263 5.25579 4.98896C3.98078 6.01355 3.35848 7.72904 3.8089 9.41059C3.81828 9.44559 3.82866 9.48025 3.83885 9.51479C3.38217 9.61268 2.98548 9.84137 2.68107 10.1556C2.63414 10.022 2.5897 9.88632 2.55244 9.74726C1.93301 7.43489 2.86717 5.07173 4.71504 3.76697L4.7311 3.89107Z" fill="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M7.99136 5.28105C8.87501 5.28105 9.59136 4.56471 9.59136 3.68105C9.59136 2.7974 8.87501 2.08105 7.99136 2.08105C7.1077 2.08105 6.39136 2.7974 6.39136 3.68105C6.39136 4.56471 7.1077 5.28105 7.99136 5.28105Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M3.94009 12.9417C4.82374 12.9417 5.54009 12.2254 5.54009 11.3417C5.54009 10.458 4.82374 9.7417 3.94009 9.7417C3.05643 9.7417 2.34009 10.458 2.34009 11.3417C2.34009 12.2254 3.05643 12.9417 3.94009 12.9417Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M12.0851 12.9417C12.9688 12.9417 13.6851 12.2254 13.6851 11.3417C13.6851 10.458 12.9688 9.7417 12.0851 9.7417C11.2015 9.7417 10.4851 10.458 10.4851 11.3417C10.4851 12.2254 11.2015 12.9417 12.0851 12.9417Z" stroke="currentColor" />
  </svg>
);

/** 官方 `question-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconQuestionOutline = ({ size = 14, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M5.75 6.69646C5.75 6.29865 5.88196 5.90976 6.12919 5.57899C6.37643 5.24821 6.72783 4.99041 7.13896 4.83817C7.5501 4.68593 8.0025 4.6461 8.43895 4.72371C8.87541 4.80132 9.27632 4.99289 9.59099 5.27419C9.90566 5.55549 10.12 5.91388 10.2068 6.30406C10.2936 6.69423 10.249 7.09866 10.0787 7.4662C9.90843 7.83373 9.62004 8.14787 9.25003 8.36889C9.19476 8.4019 9.13803 8.43262 9.08004 8.46099C8.52566 8.73217 8 9.20817 8 9.82532" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M8 10.7416V11.7416" stroke="currentColor" />
  </svg>
);

/** 官方 `inspect-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconInspectOutline = ({ size = 12, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M4.67398 4.25061L1.36094 7.86484C1.29085 7.9413 1.29085 8.05866 1.36094 8.13513L4.67398 11.7494" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M11.3262 4.25061L14.6392 7.86484C14.7093 7.9413 14.7093 8.05866 14.6392 8.13513L11.3262 11.7494" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M9.56222 3.62573L6.43774 12.3743" stroke="currentColor" />
  </svg>
);

/** 官方 `deliver-doc` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconDeliverDocOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox=".5 .5 15 15"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M6.15479 4.91687H9.84543" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M11.8798 9.55347V2.71525C11.8798 2.37416 11.564 2.09766 11.1744 2.09766H4.82577C4.43618 2.09766 4.12036 2.37416 4.12036 2.71525V9.55347" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M2.28735 13.8022V8.84792C2.28735 8.77514 2.36262 8.72673 2.42884 8.75693L13.2936 13.7112C13.3914 13.7558 13.3596 13.9022 13.2521 13.9022H2.38735C2.33213 13.9022 2.28735 13.8575 2.28735 13.8022Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M7.46929 10.979L13.5783 8.7416C13.6435 8.7177 13.7126 8.76601 13.7126 8.83551L13.7125 13.8022C13.7125 13.8574 13.6678 13.9022 13.6125 13.9022H7.99999" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M6.15479 7.2395H9.05644" stroke="currentColor" />
  </svg>
);

/** 官方 `chevron-down-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconChevronDownOutline = ({ size = 14, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="1 1 14 14"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M4 6L7.29289 9.29289C7.68342 9.68342 8.31658 9.68342 8.70711 9.29289L12 6" stroke="currentColor" />
  </svg>
);

/** 官方 `chevron-up-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconChevronUpOutline = ({ size = 14, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="1 1 14 14"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M12 10L8.70711 6.70711C8.31658 6.31658 7.68342 6.31658 7.29289 6.70711L4 10" stroke="currentColor" />
  </svg>
);

/** 官方 `check-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconCheckOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M2.25 8.5L5.49732 11.7473C5.90519 12.1552 6.57263 12.1344 6.95426 11.7018L13.75 4" stroke="currentColor" />
  </svg>
);

/** 官方 `play-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconPlayOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M8 14.5C11.5899 14.5 14.5 11.5899 14.5 8C14.5 4.41015 11.5899 1.5 8 1.5C4.41015 1.5 1.5 4.41015 1.5 8C1.5 11.5899 4.41015 14.5 8 14.5Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M10.3329 7.91346C10.3996 7.95195 10.3996 8.04818 10.3329 8.08667L6.78304 10.1362C6.71638 10.1747 6.63304 10.1266 6.63304 10.0496L6.63304 5.95055C6.63304 5.87357 6.71638 5.82546 6.78304 5.86395L10.3329 7.91346Z" stroke="currentColor" />
  </svg>
);

/** 官方 `skill-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconSkillOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="-.25 -.25 17 17"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M4.57788 5.77124H10.7029" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M4.57788 8.89819H7.91879" stroke="currentColor" />
      <path d="M12.1404 1.19446C12.9442 1.19446 13.6404 1.81999 13.6404 2.64465V8.89856H12.6404V2.64465C12.6404 2.42015 12.4411 2.19446 12.1404 2.19446H3.14038C2.83968 2.19446 2.64038 2.42015 2.64038 2.64465V13.0929C2.64082 13.3172 2.84001 13.5421 3.14038 13.5421H8.88159V14.5421H3.14038C2.33675 14.5421 1.6408 13.9172 1.64038 13.0929V2.64465C1.64038 1.81999 2.33651 1.19446 3.14038 1.19446H12.1404Z" fill="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M12.0051 15.1056C12.0051 13.6395 10.8166 12.451 9.35059 12.451C10.8166 12.451 12.0051 11.2626 12.0051 9.79651C12.0051 11.2626 13.1936 12.451 14.6597 12.451C13.1936 12.451 12.0051 13.6395 12.0051 15.1056Z" stroke="currentColor" />
  </svg>
);

/** 官方 `right-up-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconRightUpOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path d="M11.7256 2.77441C12.5538 2.77469 13.2256 3.44616 13.2256 4.27441V10.1416H12.2256V4.27441C12.2256 3.99844 12.0015 3.77469 11.7256 3.77441H5.7207V2.77441H11.7256Z" fill="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M2.77441 13.2255L12.3756 3.62427" stroke="currentColor" />
  </svg>
);

/** 官方 `cursor-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconCursorOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M3.385 3.66A0.6 0.6 0 0 1 4.16 2.885L13.344 6.417A0.5 0.5 0 0 1 13.333 7.354L9.7 8.657A0.9 0.9 0 0 0 9.157 9.2L7.854 12.833A0.5 0.5 0 0 1 6.917 12.844Z" stroke="currentColor" />
  </svg>
);

/** 官方 `keyboard-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconKeyboardOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M3 3.5H13C13.8284 3.5 14.5 4.17157 14.5 5V11C14.5 11.8284 13.8284 12.5 13 12.5H3C2.17157 12.5 1.5 11.8284 1.5 11V5C1.5 4.17157 2.17157 3.5 3 3.5Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M4.25 6.5H4.26M6.75 6.5H6.76M9.25 6.5H9.26M11.75 6.5H11.76" stroke="currentColor" strokeLinecap="round" />
      <path vectorEffect="non-scaling-stroke" d="M5.5 9.5H10.5" stroke="currentColor" strokeLinecap="round" />
  </svg>
);

/** 官方 `screenshot-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconScreenshotOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M1.5 5V3.5C1.5 2.39543 2.39543 1.5 3.5 1.5H5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M11 1.5H12.5C13.6046 1.5 14.5 2.39543 14.5 3.5V5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M14.5 11V12.5C14.5 13.6046 13.6046 14.5 12.5 14.5H11" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M5 14.5H3.5C2.39543 14.5 1.5 13.6046 1.5 12.5V11" stroke="currentColor" />
      <circle vectorEffect="non-scaling-stroke" cx="8" cy="8" r="3" stroke="currentColor" />
  </svg>
);

/** 官方 `window-outline` 图形（DSH 0.3.0-rc.4 ui-primitives artwork，原路径与属性）。 */
export const IconWindowOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    strokeWidth="1"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
      <path vectorEffect="non-scaling-stroke" d="M3 2.5H13C13.8284 2.5 14.5 3.17157 14.5 4V12C14.5 12.8284 13.8284 13.5 13 13.5H3C2.17157 13.5 1.5 12.8284 1.5 12V4C1.5 3.17157 2.17157 2.5 3 2.5Z" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M1.5 6.5H14.5" stroke="currentColor" />
      <path vectorEffect="non-scaling-stroke" d="M3.5 4.5H6.5" stroke="currentColor" />
  </svg>
);

/** 官方 TimelineIcon 图形（DSH 0.3.0-rc.4 timeline/src/client/TimelineIcon.tsx，原路径与属性）。 */
export const IconTimelineOutline = ({ size = 16, style, ...rest }: IconProps) => (
  <svg
    style={{ width: dpLength(size), height: dpLength(size), ...style }}
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth={1}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
    {...rest}
  >
    <path d="M3.5 4.75v2M3.5 9.25v2" />
    <circle cx="3.5" cy="3.5" r="1.25" />
    <circle cx="3.5" cy="8" r="1.25" />
    <circle cx="3.5" cy="12.5" r="1.25" />
    <path d="M7 3.5h6M7 8h4M7 12.5h6" />
  </svg>
);

/** 官方 `sparkle` 的 Regular 别名（未知工具兜底）。 */
export const IconSparkleRegular = IconSparkleOutline;
/** 官方 `deliver-doc` 的 Regular 别名（present 行）。 */
export const IconDeliverDocRegular = IconDeliverDocOutline;

/** 官方 `details-row` 里按同一枚双人图标归组的委派 / 发现 / 协调工具。 */
const AGENT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "subagent",
  "subagent_fork",
  "list_subagent_models",
  "spawn_teammate",
  "list_agents",
  "send_message",
  "session_send_message",
  "interrupt_agent",
  "wait_agent",
]);

/** 文件类工具（官方 `read-family` / `office-row` / `web_fetch`）：统一的浏览图标。 */
const BROWSE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "read",
  "read_image",
  "web_fetch",
  "document_render",
  "document_convert",
  "document_recalculate",
  "office_render",
  "office_convert",
  "office_recalculate",
]);

/** 搜索类工具（官方 `search-row` 与 Details 的会话检索）：统一的放大镜。 */
const SEARCH_TOOL_NAMES: ReadonlySet<string> = new Set(["grep", "glob", "lsp"]);

/** 写类工具（官方 `file-mutation-row`）：统一的编辑图标。 */
const EDIT_TOOL_NAMES: ReadonlySet<string> = new Set(["write", "edit", "apply_patch"]);

/** 运行程序（官方 `source-code-row`）：统一的代码图标。 */
const CODE_TOOL_NAMES: ReadonlySet<string> = new Set(["run_code", "cua_run_code"]);

/**
 * 工具行行首的官方图标（16px 视窗、1px 描边的原始 SVG 图形）。`size` 为设计像素，
 * 默认 14，PTC 子调用清单按原样式传 13；尺寸经组件参数落到 SVG 内联样式。
 *
 * 口径来自 DSH `0.3.0-rc.4` 的官方工具视图：变体图标取 `GenericToolCard`，
 * 专用行取各自 toolview 的固定图标（read-family / office → browse、file-mutation →
 * edit、source-code → code、web_search → globe、todo_write → checklist、present →
 * deliver-doc、timeline_tasks → timeline），Details 行取 `details-row.tsx` 的
 * `detailIcon()` 分组。`cua` 的动作图标由 CUA 行自己的标题提供（extras 负责），
 * 这里保留官方通用工具行的 sparkle 兜底；未识别的工具同样给 sparkle（官方
 * `GenericToolCard` 的 `others` 变体）。
 */
export function toolRowIcon(name: string, size = 14) {
  if (name === "bash" || name === "pwsh") return <IconApiOutline size={size} />;
  if (BROWSE_TOOL_NAMES.has(name)) return <IconBrowseOutline size={size} />;
  if (SEARCH_TOOL_NAMES.has(name)) return <IconSearchOutline size={size} />;
  if (EDIT_TOOL_NAMES.has(name)) return <IconEditOutline size={size} />;
  if (CODE_TOOL_NAMES.has(name)) return <IconCodeOutline size={size} />;
  if (name === "web_search") return <IconGlobeOutline size={size} />;
  if (name === "skill") return <IconSkillOutline size={size} />;
  if (name === "ask_user_question") return <IconQuestionOutline size={size} />;
  if (name === "todo_write") return <IconChecklistOutline size={size} />;
  if (name === "present") return <IconDeliverDocOutline size={size} />;
  if (name === "timeline_tasks") return <IconTimelineOutline size={size} />;
  if (name === "cordis_inspect" || name.startsWith("cordis_inspect_")) {
    return <IconCordisPluginOutline size={size} />;
  }
  if (name === "cordis_package_inspect" || name === "cordis_runtime_inspect") {
    return <IconBrowseOutline size={size} />;
  }
  if (name.startsWith("schedule_")) return <IconClockOutline size={size} />;
  if (name.endsWith("_goal")) return <IconGoalOutline size={size} />;
  if (name.startsWith("terminal_")) return <IconCodeOutline size={size} />;
  if (name.startsWith("session_")) return <IconSearchOutline size={size} />;
  if (name.startsWith("job_")) return <IconTerminalOutline size={size} />;
  if (name.startsWith("team_task_")) return <IconChecklistOutline size={size} />;
  if (AGENT_TOOL_NAMES.has(name)) return <IconAgentsOutline size={size} />;
  return <IconSparkleOutline size={size} />;
}
