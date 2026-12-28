/** 一条已被控制器成员流镜像采纳的工作区行；目录和管理信息不参与会话归属。 */
interface WorkspaceMembers {
  readonly workspaceId: string;
  readonly sessionIds: readonly string[];
}

// 在途会话 ID 未知，不能按 ID 预订记录。超限时只停用已在途回执的临时补记，不猜归属。
const MAX_PENDING_WITHDRAWALS = 1024;

/**
 * `session/create` 的回执可能先于 `workspace/follow` 的成员帧到达。只在这个间隙为
 * 按工作区 ID 新建的会话补记归属，让绑定、发送和空壳复用看见同一个身份。
 * 真实成员始终优先；只消费控制器已采纳的成员帧，管理器的保存回执不参与。
 */
export class SessionWorkspaceMembership {
  private readonly provisional = new Map<string, string>();
  private readonly pendingCreates = new Map<number, string>();
  // 只记已采纳的撤销；仍在成员行里的会话由 workspaceOf 判定，不复制整张注册表。
  private readonly withdrawnDuringCreate = new Map<string, number>();
  private createSequence = 0;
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

  /** 一次批量投影只扫描一次成员行。与 workspaceOf 一样，首个正式归属优先于创建回执。 */
  snapshot(): ReadonlyMap<string, string> {
    const members = new Map<string, string>();
    for (const row of this.currentRows()) {
      for (const id of row.sessionIds) if (!members.has(id)) members.set(id, row.workspaceId);
    }
    for (const [id, workspaceId] of this.provisional) {
      if (!members.has(id)) members.set(id, workspaceId);
    }
    return members;
  }

  /** 发起 RPC 前登记；调用方须结算，失败或取消时不传 ID。 */
  beginCreate(workspaceId: string, claimedId: string | undefined): (sessionId?: string) => void {
    const started = ++this.createSequence;
    this.pendingCreates.set(started, workspaceId);
    return (sessionId) => {
      if (!this.pendingCreates.delete(started)) return;
      const withdrawn = sessionId !== undefined && (this.withdrawnDuringCreate.get(sessionId) ?? 0) >= started;
      if (!this.pendingCreates.size) this.withdrawnDuringCreate.clear();
      // 认领回原 ID 不是新建；服务端拒绝认领后另铸的 ID 才能补记。
      if (sessionId === undefined || sessionId === claimedId || withdrawn || this.isRemoved(workspaceId) ||
          this.workspaceOf(sessionId) !== undefined) return;
      this.provisional.set(sessionId, workspaceId);
    };
  }

  /** 只对真正列出的会话让位（可以是另一组）；同组改名等不含该会话的行不清除。 */
  acceptMembers(sessionIds: readonly string[], previous: readonly string[] | undefined): void {
    if (this.provisional.size) {
      for (const sessionId of sessionIds) this.provisional.delete(sessionId);
    }
    if (this.pendingCreates.size && previous?.length) {
      this.noteWithdrawals(previous, new Set(sessionIds));
    }
  }

  removeWorkspace(workspaceId: string, previous: readonly string[] | undefined): void {
    for (const [sessionId, id] of this.provisional) {
      if (id === workspaceId) this.provisional.delete(sessionId);
    }
    for (const [started, id] of this.pendingCreates) {
      if (id === workspaceId) this.pendingCreates.delete(started);
    }
    if (!this.pendingCreates.size) {
      this.withdrawnDuringCreate.clear();
    } else if (previous?.length) {
      this.noteWithdrawals(previous);
    }
  }

  private noteWithdrawals(previous: readonly string[], remaining?: ReadonlySet<string>): void {
    for (const sessionId of previous) {
      if (remaining?.has(sessionId)) continue;
      if (this.withdrawnDuringCreate.size >= MAX_PENDING_WITHDRAWALS && !this.withdrawnDuringCreate.has(sessionId)) {
        this.pendingCreates.clear();
        this.withdrawnDuringCreate.clear();
        return;
      }
      this.withdrawnDuringCreate.set(sessionId, this.createSequence);
    }
  }

  /** 完整快照 / 换流：同时作废已记下的归属与尚未回来、仍可补记的回执。 */
  invalidate(): void {
    this.revision += 1;
    this.provisional.clear();
    this.pendingCreates.clear();
    this.withdrawnDuringCreate.clear();
  }
}
