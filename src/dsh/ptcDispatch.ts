/** 适配官方调用树的身份判据；视图只消费按挂接顺序平铺的工具，不递归渲染。 */
import type { ToolCallView } from "../shared/chat";
import { isRecord } from "../shared/jsonValue";
import { IMAGE_MEDIA_TYPES, imagePositiveInteger } from "../shared/toolCard";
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
    return JSON.stringify(value);
  } catch {
    return undefined;
  }
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isDimensions(value: unknown): boolean {
  return isRecord(value) && imagePositiveInteger(value.width) && imagePositiveInteger(value.height);
}

/** 图片句柄可独立加载；若携带展示尺寸和字节数，按图片卡的判据校验。 */
function isImageAttachment(value: unknown): boolean {
  return isRecord(value) && isNonEmptyString(value.attachmentId) &&
    typeof value.mediaType === "string" && IMAGE_MEDIA_TYPES.has(value.mediaType) &&
    (value.bytes === undefined || imagePositiveInteger(value.bytes)) &&
    (value.width === undefined || imagePositiveInteger(value.width)) &&
    (value.height === undefined || imagePositiveInteger(value.height)) &&
    (value.name === undefined || typeof value.name === "string") &&
    (value.originalDimensions === undefined || isDimensions(value.originalDimensions)) &&
    (value.coordinateSpace === undefined || isDimensions(value.coordinateSpace));
}

/** 上游内容块词汇表按 `type` 合并扩展：未知类型合法保留，已知类型校验消费字段。 */
function isContentBlock(value: unknown): boolean {
  if (!isRecord(value) || !isNonEmptyString(value.type)) return false;
  switch (value.type) {
    case "text":
    case "reasoning":
      return typeof value.text === "string";
    case "image":
      return (value.offloaded === undefined || value.offloaded === true) && isImageAttachment(value.attachment);
    case "file": {
      const ref = value.attachment;
      return isRecord(ref) && isNonEmptyString(ref.attachmentId) && isNonEmptyString(ref.name) &&
        typeof ref.bytes === "number" && Number.isSafeInteger(ref.bytes) && ref.bytes >= 0;
    }
    case "tool-call":
      return isNonEmptyString(value.id) && isNonEmptyString(value.name) && typeof value.arguments === "string";
    case "tool-addition":
    case "tool-removal":
      return isNonEmptyString(value.toolName);
    default:
      return true;
  }
}

/** 逐字段校验一条 PTC 子派发事件；形状不对返回 undefined（调用方安全跳过）。 */
export function parsePtcDispatchData(data: Record<string, unknown>, settled: boolean): PtcDispatchFields | undefined {
  const { rootCallId, parentCallId, subCallId, name } = data;
  if (!isNonEmptyString(rootCallId) || !isNonEmptyString(parentCallId) || !isNonEmptyString(name)) return undefined;
  if (!isNonEmptyString(subCallId) || subCallId === rootCallId) return undefined;
  const argsRaw = ptcJsonArgs(data.arguments);
  if (argsRaw === undefined) return undefined;
  const call = { rootCallId, parentCallId, subCallId, name, argsRaw };
  if (!settled) return { ...call, content: [], meta: undefined, isError: false };

  // meta 是工具自有的 JSON，交给各工具的投影逐字段收窄，不在这里重复遍历整份结果。
  const { isError, content, meta, error } = data;
  if (typeof isError !== "boolean" || !Array.isArray(content) || !content.every(isContentBlock)) return undefined;
  if (error === undefined) return { ...call, content, meta, isError };
  // 成功帧不能同时携带错误，尤其不能让矛盾的中断码提前结束在途调用。
  if (!isError || !isRecord(error) || typeof error.name !== "string" || typeof error.code !== "string" ||
      (error.reason !== undefined && typeof error.reason !== "string")) return undefined;
  return { ...call, content, meta, isError, errorName: error.name, errorCode: error.code };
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
