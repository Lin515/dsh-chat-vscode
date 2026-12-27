/** 一条已被控制器成员流镜像采纳的工作区行；目录和管理信息不参与会话归属。 */
interface WorkspaceMembers {
  readonly workspaceId: string;
  readonly sessionIds: readonly string[];
}

/**
 * `session/create` 的回执可能先于 `workspace/follow` 的成员帧到达。只在这个间隙为
 * 按工作区 ID 新建的会话补记归属，让绑定、发送和空壳复用看见同一个身份。
 * 真实成员始终优先；只消费控制器已采纳的成员帧，管理器的保存回执不参与。
 */
export class SessionWorkspaceMembership {
  private readonly provisional = new Map<string, string>();
  private revision = 0;

  constructor(
    private readonly currentRows: () => readonly WorkspaceMembers[],
    private readonly isRemoved: (workspaceId: string) => boolean,
  ) {}

  /** 供工作区注册回执检查是否跨过完整快照 / 换流；单个工作区移除不推进。 */
  get snapshotRevision(): number {
    return this.revision;
  }

  workspaceOf(sessionId: string): string | undefined {
    return this.currentRows().find(row => row.sessionIds.includes(sessionId))?.workspaceId ??
      this.provisional.get(sessionId);
  }

  /** 发起 RPC 前捕获快照；调用方确认客户端与流仍有效后，再交入回执中的会话 ID。 */
  beginCreate(workspaceId: string, claimedId: string | undefined): (sessionId: string) => void {
    const revision = this.revision;
    return (sessionId) => {
      // 认领回原 ID 不是新建；服务端拒绝认领后另铸的 ID 才能补记。
      if (sessionId === claimedId || revision !== this.revision || this.isRemoved(workspaceId) ||
          this.workspaceOf(sessionId) !== undefined) return;
      this.provisional.set(sessionId, workspaceId);
    };
  }

  /** 只对真正列出的会话让位（可以是另一组）；同组改名等不含该会话的行不清除。 */
  acceptMembers(sessionIds: readonly string[]): void {
    for (const sessionId of this.provisional.keys()) {
      if (sessionIds.includes(sessionId)) this.provisional.delete(sessionId);
    }
  }

  removeWorkspace(workspaceId: string): void {
    for (const [sessionId, id] of this.provisional) {
      if (id === workspaceId) this.provisional.delete(sessionId);
    }
  }

  /** 完整快照 / 换流：同时作废已记下的归属与尚未回来、仍可补记的回执。 */
  invalidate(): void {
    this.revision += 1;
    this.provisional.clear();
  }
}
