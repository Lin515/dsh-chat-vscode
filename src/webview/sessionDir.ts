import type { SessionSummaryView, WorkingDirectoryHostView, WorkspaceView } from "../shared/chat";
import { directoryPathKey } from "../shared/workspacePath";
import type { Texts } from "./texts";

type DirectoryTexts = Pick<Texts, "sessionDir" | "sessionHost" | "sessionCreationDir">;

interface SessionDirectoryState {
  workspace?: WorkspaceView;
  session?: SessionSummaryView;
  workingDirectory?: string;
  workingDirectoryHost?: WorkingDirectoryHostView;
}

/** 标题悬停里的会话目录信息：只描述当前有效执行目录、执行主机与不同的创建目录。 */
export interface SessionDirectoryInfo {
  /** 完整执行目录原样；远端主机目录缺失时省略。 */
  directory?: string;
  /** 远端执行主机句柄；本机时为 undefined。 */
  hostId?: string;
  /** 与执行目录不同的创建目录（远端与本机即使同名也分列）。 */
  differentCreationDirectory?: string;
}

/**
 * 会话标题悬停的目录来源。远端主机只信 `workingDirectoryHost`，不回退本机目录；
 * 本机依次取执行目录、会话创建目录、新会话目标；缺失工作区帧也不丢弃已知目录，
 * 三者都未知时不猜。
 */
export function sessionDirectoryInfo(state: SessionDirectoryState): SessionDirectoryInfo {
  const creation = state.session?.cwd;
  if (state.workingDirectoryHost) {
    const host = state.workingDirectoryHost;
    return {
      hostId: host.id,
      ...(host.cwd ? { directory: host.cwd } : {}),
      ...(creation?.trim() ? { differentCreationDirectory: creation } : {}),
    };
  }
  const directory = [state.workingDirectory, creation, state.workspace?.path].find((path) => path?.trim());
  if (!directory) return {};
  const differentCreationDirectory =
    creation?.trim() && directoryPathKey(creation) !== directoryPathKey(directory) ? creation : undefined;
  return {
    directory,
    ...(differentCreationDirectory === undefined ? {} : { differentCreationDirectory }),
  };
}

/** 标题悬停的目录行：执行主机、完整执行目录、不同的创建目录；顺序稳定便于阅读。 */
export function sessionDirectoryLines(
  info: SessionDirectoryInfo,
  texts: DirectoryTexts,
): string[] {
  return [
    ...(info.hostId ? [texts.sessionHost(info.hostId)] : []),
    ...(info.directory ? [texts.sessionDir(info.directory)] : []),
    ...(info.differentCreationDirectory
      ? [texts.sessionCreationDir(info.differentCreationDirectory)]
      : []),
  ];
}

/**
 * 会话标题的悬停文本。可点标题保留切换提示，不可点标题保留会话名，两者后面都接
 * 目录信息；没有已知目录时与改动前逐字一致。
 */
export function sessionTitleTooltip(
  title: string,
  state: SessionDirectoryState,
  texts: DirectoryTexts & Pick<Texts, "switchSession">,
  switchable: boolean,
): string {
  return [
    switchable ? texts.switchSession(title) : title,
    ...sessionDirectoryLines(sessionDirectoryInfo(state), texts),
  ].join("\n");
}
