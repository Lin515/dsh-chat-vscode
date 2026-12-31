/** 适配官方调用树的身份判据；视图只消费按挂接顺序平铺的工具，不递归渲染。 */
import type { ToolCallView } from "../shared/chat";
import { isRecord } from "../shared/jsonValue";
import { acceptsEdge } from "../vendor/ui-chat/ptc-edge";

export interface PtcDispatchFields {
  rootCallId: string;
  parentCallId: string;
  subCallId: string;
  name: string;
  argsRaw: string;
  content: unknown[];
  meta: unknown;
  isError: boolean;
  errorName?: string;
  errorCode?: string;
}

function ptcJsonArgs(value: unknown): string | undefined {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? "{}" : text;
  } catch {
    return undefined;
  }
}

/** 逐字段校验一条 PTC 子派发事件；形状不对返回 undefined（调用方安全跳过）。 */
export function parsePtcDispatchData(data: Record<string, unknown>, settled: boolean): PtcDispatchFields | undefined {
  const { rootCallId, parentCallId, subCallId, name } = data;
  if (typeof rootCallId !== "string" || rootCallId === "") return undefined;
  if (typeof parentCallId !== "string" || parentCallId === "") return undefined;
  if (typeof subCallId !== "string" || subCallId === "" || subCallId === rootCallId) return undefined;
  if (typeof name !== "string" || name === "") return undefined;
  const argsRaw = ptcJsonArgs(data.arguments);
  if (argsRaw === undefined) return undefined;
  const error = settled && isRecord(data.error) ? data.error : undefined;
  return {
    rootCallId,
    parentCallId,
    subCallId,
    name,
    argsRaw,
    content: settled && Array.isArray(data.content) ? data.content : [],
    meta: settled ? data.meta : undefined,
    isError: settled && (data.isError === true || error !== undefined),
    ...(error && typeof error.name === "string" ? { errorName: error.name } : {}),
    ...(error && typeof error.code === "string" ? { errorCode: error.code } : {}),
  };
}

type Child = { callId: string; tool: ToolCallView };

/** 按根调用隔离；允许历史窗口从子树中途开始，父节点到达后才可见。 */
export class PtcDispatchTree {
  private readonly children = new Map<string, Map<string, Child>>();
  private readonly parents = new Map<string, string>();
  readonly running = new Set<ToolCallView>();

  get(parent: string, id: string): ToolCallView | undefined {
    return this.children.get(parent)?.get(id)?.tool;
  }

  accepts(parent: string, id: string): boolean {
    return acceptsEdge({ calls: { parents: this.parents, children: this.children } }, parent, id);
  }

  attach(parent: string, tool: ToolCallView): void {
    const siblings = this.children.get(parent) ?? new Map<string, Child>();
    const previous = siblings.get(tool.id);
    if (previous) this.running.delete(previous.tool);
    if (tool.status === "running") this.running.add(tool);
    siblings.set(tool.id, { callId: tool.id, tool });
    this.children.set(parent, siblings);
    this.parents.set(tool.id, parent);
  }

  /** 每条新边已由官方判据限制深度、拒绝环与重复父节点。 */
  list(root: string): ToolCallView[] {
    const result: ToolCallView[] = [];
    const visit = (parent: string) => {
      const children = this.children.get(parent);
      if (!children) return;
      for (const { callId, tool } of children.values()) {
        result.push(tool);
        visit(callId);
      }
    };
    visit(root);
    return result;
  }
}
