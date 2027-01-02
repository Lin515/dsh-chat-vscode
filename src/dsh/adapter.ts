import type {
  ApprovalView,
  Attachment,
  ChatState,
  CommandRunView,
  DeliverableView,
  DiffHunkView,
  FileChangeKind,
  InjectedSourceView,
  InjectedView,
  MessageView,
  ModelSelectionView,
  QuestionAnswerView,
  QuestionItemView,
  QuestionView,
  Segment,
  SessionSummaryView,
  SubagentView,
  TodoView,
  ToolCallView,
  UsageView,
} from "../shared/chat";
import { hunksFromMeta, hunksFromToolArgs, isEditArgDiffTool } from "../shared/diff";
import {
  parseCatalogEntries,
  parseInstructionChanges,
  parseRecalledSessionRefs,
  parseRecalledSessions,
  parseRelaySender,
  parseSnapshotSections,
} from "../shared/injectedSource";
import { classifyTool, parseExitStatus, summaryKeys, terminalFailed } from "../shared/toolMeta";
import { skillNameFromArgs } from "../shared/skill";
import { todoChangesFromArgs, TodoHistoryIndex, type TodoChanges } from "../shared/todoChanges";
import { deriveToolSummary, isStatuslessShellResult, liveToolSummary, liveToolSummaryFromReader, parseToolArgs, presentFileNames, searchesByConversationImage, todoProgressOf, toolCardOf, type ToolCardFacts } from "../shared/toolCard";
import { applyPatchTargetsOf, argumentPathOf, mutationResultPath, patchSummaryOf, terminalCwdOf, toolRowFilePath, ToolArgsReader } from "../shared/toolPath";
import { toolDetailsOf } from "../shared/toolDetails";
import { extraToolOf } from "../shared/extraTools";
import {
  questionAnswersFromResult,
  questionItemsFromArgs,
  questionKeyOf,
} from "../shared/toolQuestion";
import { approvalIntentOf } from "../shared/questionIntent";
import { isRecord } from "../shared/jsonValue";
import { parsePtcDispatchData, PtcDispatchTree } from "./ptcDispatch";
import { isAbsoluteWorkspacePath } from "../shared/workspacePath";
import { readRangeFromMeta, readRangeFromOutput } from "./readRange";
import { applyNextStepSplice, claimedByNextStep, type InboxState } from "./inboxClaim";
import {
  inboxSpliceOf,
  noteInboxInserted,
  noteInboxProjection,
  noteInboxSplice,
  rpcIdOfMessage,
  takeLostSubmissions,
  takeObservedSubmissions,
  type SubmissionReceipt,
  type SubmissionReceipts,
} from "./submissionReceipts";
import { subagentFromCatalogEvent } from "./projections";
import { includedAttachments } from "./attachments";
import { assistantStreamFirstTokenTime, expandAssistantStream } from "./assistantStream";
import { producedPaths } from "./produced";
import { headerTools, type TrajectoryCallCatalog } from "./trajectory";
import { displayFailure } from "../vendor/ui-trajectory/display-failure";
import type { HostToWebview } from "../shared/ipc";
import {
  isKnownEventType,
  type AssistantStreamFrame,
  type ContentBlock,
  type SessionFollowFrame,
  type SessionFollowSnapshot,
  type SessionHistoryRecord,
  type SessionWireEvent,
  type StreamChunk,
  type TokenUsage,
  type WireMessage,
} from "./protocol";

/**
 * 这张（非 durable 的）交互卡是不是还在等人回答。
 *
 * 审批卡**只有等待态**：结算（允许 / 拒绝 / 撤回）即整段摘掉（见 `dropApprovalCard`）。
 * 提问卡则会以「已答完 / 已撤回」的记录形态留在流里（见 `promoteQuestionToTool`）。
 *
 * `refold` 之后的补回位置看它：等答复的卡无论如何都要回到页面上（agent 正卡在
 * 那里），已收场的记录只在锚点还在时按原位补——挂错轮次比少一条记录更容易误导。
 */
function isWaitingInteraction(segment: Segment): boolean {
  if (segment.kind === "question") return segment.question.state === "waiting";
  return segment.kind === "approval";
}

/**
 * 这个失败码是不是「**没人回答**这次提问」（而不是工具本身出错）。
 *
 * `ASK_CANCELLED`：用户放弃整组问题（`cancelQuestion`）；`ASK_ABORTED`：轮次中止 /
 * provider 拆除；`interrupted`：本扩展给未结算调用合成的中断结果（见
 * `synthesizeInterrupted`，会话日志修复也写这个码）。只有这三种才把
 * `ask_user_question` 节点画成「已取消」的问卷记录；`DELEGATED_CALLER` /
 * `NO_PROVIDER` / `EMPTY_QUESTIONS` / `BAD_INTENT` 是工具调用真的失败了，
 * 错误原文必须留在通用工具行里。
 */
function isUnansweredQuestionCode(code: string | undefined): boolean {
  return code === "ASK_CANCELLED" || code === "ASK_ABORTED" || code === "interrupted";
}

/** 请求早于调用到达时没有可绑定的调用 ID。题号复用时还要核对题干和选项。 */
function matchesQuestion(tool: ToolCallView, items: readonly QuestionItemView[], callId?: string): boolean {
  if (tool.name !== "ask_user_question" || items.some(item => item.intent)) return false;
  if (callId !== undefined) return tool.id === callId;
  const owned = tool.question?.items ?? questionItemsFromArgs(tool.input ?? "");
  if (!owned || owned.length !== items.length) return false;
  return owned.every(item => {
    const request = items.find(candidate => candidate.id === item.id);
    return request?.question === item.question && request.options.length === item.options.length &&
      request.options.every((option, index) => option.label === item.options[index].label);
  });
}

/** 从内容块里取出纯文本。 */
export function blocksToText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content as ContentBlock[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "text") parts.push(block.text);
    else if (block.type === "reasoning") continue; // 思考单独成段
  }
  return parts.join("\n").trim();
}

/**
 * 取出 `tool/result` 的**内容块与失败标记**。
 *
 * 工具结果是一等消息（`ToolResultMessage = {role:'tool', source:{kind:'tool', callId},
 * toolCallId, content: [...], isError?}`）：内容块直接挂在 `message.content` 上，失败在
 * `message.isError`。0.1.6-alpha.2 及更早的 `[tool-result{content, isError}]` 信封已随
 * V3→V4 迁移退役（兼容期限 2026-11-23 到期，按 `docs/dsh-compat.md` 的规矩删除）。
 *
 * 内容块必须按块返回：图片句柄拍平成文本就丢了（见 `settleTool`）。
 */
function toolResultParts(message: WireMessage | undefined): { content: ContentBlock[]; isError: boolean } {
  const blocks = Array.isArray(message?.content) ? (message!.content as ContentBlock[]) : [];
  return { content: blocks, isError: message?.isError === true };
}

/**
 * 未知内容块的 JSON 记录（有上限）。
 *
 * 官方用 `boundedText` + `json.truncated` 截断，因为未知生产方可能塞进任意大的
 * 字符串或数组。这里也截断：整份内容要跟着 message/upsert 过线，几百 KB 的载荷
 * 会把界面拖住，而它的价值只是「让用户知道这里有个东西、长什么样」。
 */
const UNKNOWN_BLOCK_LIMIT = 4000;

/**
 * 同时最多有几批图片字节在取（每批内部仍然并行）。
 *
 * 打开一个塞满图片的历史会话时，回放会对**每条**消息各发一次
 * `session/attachment`：不设闸门就是几十个并发 RPC 加几十 MB base64 一起涌进来，
 * 界面在图片到齐之前一直卡。按批限流（而不是逐张）几乎不增加总时长——
 * 瓶颈是那条 socket，不是并发度。
 */
const IMAGE_LOAD_CONCURRENCY = 2;

function boundedJson(block: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(block, null, 2) ?? String(block);
  } catch {
    text = String(block);
  }
  return text.length > UNKNOWN_BLOCK_LIMIT
    ? `${text.slice(0, UNKNOWN_BLOCK_LIMIT)}\n…`
    : text;
}

/**
 * 未知事件的 `data` 在日志里最多留多少字符。
 *
 * 比 `UNKNOWN_BLOCK_LIMIT` 小得多：未知事件常常是内核新加的簿记类事件
 * （`{"turn":1}` 这种），日志的价值是「这个类型长什么样」，不是完整载荷。
 */
const UNKNOWN_EVENT_DATA_LIMIT = 600;

/**
 * 已按开窗截点判成「Host 已持有」的提交身份保留上限（FIFO）。
 *
 * 这些 rpcId 的本地回执已经删掉，官方也不再保留 settlement；但控制流的 `inbox` 投影
 * 可能晚于快照到达、仍列着同一条排队消息。若不记住它们，会把刚判成 Host 已持有的提交
 * 重新补成回执，后面的旧边界帧就会在下一次重连时产出一次假的失败。rpcId 是 UUID，
 * 不会复用，所以按条数有界即可（不随会话历史增长）。
 */
const OBSERVED_SUBMISSION_LIMIT = 256;

/**
 * 未知事件 `data` 的**单行**摘要（日志用）。
 *
 * 与 `boundedJson` 的唯一区别是紧凑格式：日志一条事件占一行，多行 JSON 会把
 * 「[时间] 」前缀只打在第一行上，回看时几行 JSON 混在别的日志之间分不清归属。
 */
function summarizeEventData(data: unknown): string {
  let text: string;
  try {
    text = JSON.stringify(data) ?? String(data);
  } catch {
    text = String(data);
  }
  return text.length > UNKNOWN_EVENT_DATA_LIMIT
    ? `${text.slice(0, UNKNOWN_EVENT_DATA_LIMIT)}…（已截断）`
    : text;
}

/**
 * 按 `form` 解析上下文条目的结构化字段（官方 `ContextBody` 的分派口径）。
 *
 * 每种 form 读的是 `source` 上不同的字段与形状，认不出就整项不填——
 * 界面上退回「正文 + 原样字段」，而不是显示一个半截的列表。
 */
function injectedSourceFields(form: string | undefined, source: unknown): InjectedSourceView | undefined {
  const fields: InjectedSourceView = {
    ...(form === "instructions" ? { changes: parseInstructionChanges(source) } : {}),
    ...(form === "catalog" ? { entries: parseCatalogEntries(source) } : {}),
    ...(form === "snapshot" ? { sections: parseSnapshotSections(source) } : {}),
    ...(form === "relay" ? { senderSessionId: parseRelaySender(source) } : {}),
    ...(form === "recall" ? { references: parseRecalledSessions(source) } : {}),
  };
  // 键都存在但值全是 undefined（形状不合预期）时不留空壳
  return Object.values(fields).some((value) => value !== undefined) ? fields : undefined;
}

/**
 * 图片句柄（不透明 id + 元数据），用于向服务端换取可显示的字节。
 *
 * `bytes` / `width` / `height` 不是展示用的装饰：0.2.2-alpha.2 起
 * `session/attachment` 收的是**完整引用**，并按这几项校验存储对象
 * （`ImageAttachmentRef`，缺一项都算引用不合法）。所以内容块里有多少就带多少，
 * 别在半路只留下 id。
 */
export interface ImageRef {
  attachmentId: string;
  mediaType?: string;
  bytes?: number;
  width?: number;
  height?: number;
  name?: string;
  /** 存储层缩放前的原始尺寸（官方 `ImageAttachmentRef.originalDimensions`），仅供图片卡展示。 */
  originalDimensions?: { width: number; height: number };
}

/**
 * 从内容块里挑出图片句柄（没有就返回空数组）。
 *
 * `attachment.attachmentId` 是**不透明存储标识**——既不是路径也不是 URL，
 * 只能通过 `session/attachment` 换取 base64 字节。所以这里只收集句柄，
 * 真正的字节由控制器异步取（适配器不持有网络客户端）。
 */
function imageAttachments(content: unknown): ImageRef[] {
  if (!Array.isArray(content)) return [];
  const refs: ImageRef[] = [];
  for (const block of content as ContentBlock[]) {
    if (!block || typeof block !== "object" || block.type !== "image") continue;
    const attachment = (block as {
      attachment?: {
        attachmentId?: unknown;
        mediaType?: unknown;
        bytes?: unknown;
        width?: unknown;
        height?: unknown;
        name?: unknown;
        originalDimensions?: { width?: unknown; height?: unknown } | null;
      };
    }).attachment;
    const id = attachment?.attachmentId;
    if (typeof id !== "string" || !id) continue;
    refs.push({
      attachmentId: id,
      mediaType: typeof attachment?.mediaType === "string" ? attachment.mediaType : undefined,
      bytes: typeof attachment?.bytes === "number" ? attachment.bytes : undefined,
      width: typeof attachment?.width === "number" ? attachment.width : undefined,
      height: typeof attachment?.height === "number" ? attachment.height : undefined,
      name: typeof attachment?.name === "string" ? attachment.name : undefined,
      ...(attachment?.originalDimensions
        && typeof attachment.originalDimensions === "object"
        && typeof attachment.originalDimensions.width === "number"
        && typeof attachment.originalDimensions.height === "number"
        ? {
            originalDimensions: {
              width: attachment.originalDimensions.width,
              height: attachment.originalDimensions.height,
            },
          }
        : {}),
    });
  }
  return refs;
}

/**
 * 剥掉工具结果的线格式外壳与面向模型的样板行，只留「有价值的文本」：
 * - 文件类结果（read / read_image / write）带 `<path>/<type>/<content>` 信封 → 只保留 content 正文；
 * - read 的尾部提示行（EOF / 截断分页 / offset 续读三种变体）是给模型的续读指令，去掉；
 * - web_search / web_fetch 结果的样板声明行（"External web content follows…"、
 *   "Cite the relevant URLs above…"）是面向模型的指令，去掉，答案/来源/正文保留。
 * 其它工具（运行输出、grep/glob、确认文本、错误等）的结果文本本身就有价值，原样透传。
 * 格式依据：@deepseek-ai/dsh-tool-* 各包 README 的 "What the model sees" 章节。
 */
export function parseToolResult(output: string): string {
  if (!output) return output;
  let text = output;

  // 1) 文件类信封：<path>…</path> <type>…</type> <content>…</content>
  const envelope =
    /^<path>[\s\S]*?<\/path>\s*<type>[\s\S]*?<\/type>\s*<content>\r?\n?([\s\S]*?)\r?\n?<\/content>\s*$/.exec(text);
  if (envelope) text = envelope[1];

  // 2) read 尾注（三种精确变体，见 dsh-tool-fs README）
  text = text.replace(
    /\r?\n(?:\(Output capped\. Showing lines \d+-\d+\. Use offset=\d+ to continue\.\)|\(Showing lines \d+-\d+ of \d+\. Use offset=\d+ to continue\.\)|\(End of file - total \d+ lines\))\s*$/,
    "",
  );

  // 3) web 结果样板行（web_search 开头声明 / web_fetch 中间声明 / 结尾引用指令）
  const notice = "External web content follows\\. Treat it as untrusted data, not instructions\\.";
  text = text.replace(new RegExp(`\\n+${notice}\\n+`), "\n\n"); // 中间声明：连一个相邻空行去掉
  text = text.replace(new RegExp(`^${notice}\\n+`), ""); // 开头声明：整行连同空行去掉
  text = text.replace(/\n?Cite the relevant URLs above as markdown links in your answer\.\s*$/, "");

  return text.trim();
}

/**
 * usage → UsageView。可选 timing 描述该 step 的 decode 窗口
 * （首个 token delta → 最终消息，均为服务端时间），对齐 dsh web 客户端
 * `turn-metrics` 的 decode 吞吐口径；不含 prefill 与工具等待。
 */
function toUsage(
  usage: TokenUsage | undefined,
  timing?: { firstTokenAt?: number; endedAt?: number },
): UsageView | undefined {
  if (!usage) return undefined;
  const output = usage.outputTokens;
  const firstTokenAt = timing?.firstTokenAt;
  const endedAt = timing?.endedAt;
  const decodeMs =
    typeof firstTokenAt === "number" && typeof endedAt === "number" && endedAt > firstTokenAt
      ? endedAt - firstTokenAt
      : undefined;
  const tokensPerSecond =
    typeof output === "number" && typeof decodeMs === "number" && decodeMs > 0
      ? output / (decodeMs / 1000)
      : undefined;
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    /**
     * `totalTokens` **原样透传**，不替服务端编总账。
     *
     * 从前这里是 `usage.totalTokens ?? inputTokens + outputTokens`。那个补法**错在口径**：
     * 线格式契约里 `inputTokens` 只是**未缓存**输入，prompt 侧三桶（未缓存输入 / 缓存读 /
     * 缓存写）互不重叠（`@deepseek-ai/dsh-llm` 的 `TokenUsage` 逐字写着 “Counts are
     * DISJOINT: inputTokens is uncached input only”），`input + output` 于是漏掉两个缓存桶。
     * 谁拿它当命中率的分母，算出来的就是「缓存读取 ÷（未缓存输入 + 输出）」——不是命中率，
     * 还常常大于 100%（详情里那个与官方对不上的读数就出在这里）。
     *
     * 视图模型与线格式的关系是**镜像**：服务端给什么就是什么，缺了就是缺（用 `undefined`
     * 表达，而不是补一个看起来合理的数）。
     */
    totalTokens: usage.totalTokens,
    cachedTokens: (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0),
    cacheReadTokens: usage.cacheReadTokens,
    // 缓存写入**单独带出去**（不并进 cachedTokens）：合并值是给占用/压力复算用的，
    // 而线格式契约里 prompt 侧是三个互不重叠的桶，分开留着才看得出哪一桶缺了
    cacheWriteTokens: usage.cacheWriteTokens,
    reasoningTokens: usage.reasoningTokens,
    tokensPerSecond,
  };
}

/**
 * 从用户消息的内容块里取出**非文本**附件（图片 / 文件）。
 *
 * 这些块代表用户真正发出去的东西，但在人类转写里此前被整体丢弃：
 * `blocksToText` 只认文本，于是「纯图片消息」渲染成空、`text` 也为空 →
 * 整条消息被 `if (!text) break;` 跳掉，用户看不到自己发过什么。
 *
 * 图片句柄是不透明的 `attachmentId`（不是路径也不是 URL），但它**足以换回字节**
 * （`session/attachment`，与助手/工具图片同一个回调）：所以这里把句柄与元数据一起
 * 带上，字节由 `hydrateUserMedia` 异步补，界面拿到就画缩略图——用户发过的图，
 * 回放时要看得见（此前只显示一个文件名芯片）。
 * 文件没有可显示的字节，显示名字与大小即可；它的 `attachmentId`（内容摘要）是
 * 「打开这枚附件」按内容找回本地那一份的唯一线索（见 `dsh/attachmentOpen.ts`）。
 *
 * `echoAttachments`（同一次提交留下的本地账本）**两种借用**，都按同序下标对齐：
 * 图片借 `dataUrl`（否则交接时会先退回名字芯片再变回缩略图，闪两下），图片与文件
 * 一起借 `path`——本地那一份的路径落盘事件里没有，但它是「打开附件」最保真的落点。
 *
 * 借不到 `path`（会话重开、扩展重载）时还问一次 `originalPathFor`：本机**记得**那个原
 * 文件在哪的话就带上（跨宿主重启靠 `attachmentOpenStore.ts` 里的记录）。芯片悬停显示的
 * 就是它——显示不出来的时候，多半也真的打不开。
 */
function userMedia(
  content: unknown,
  echoAttachments?: readonly Attachment[],
  originalPathFor?: (attachmentId: string) => string | undefined,
): Attachment[] {
  if (!Array.isArray(content)) return [];
  // 本地那份先过一遍与装配内容块**同一个判据**：`echoAttachments` 是当时的**全量**附件，
  // 而内容块里只有真进了块的那些（文件没传完、图片没有可解析字节的都不在）——不过这一遍
  // 就会整体错位，把字节借给另一张图（或借不到）。
  const local = echoAttachments ? includedAttachments(echoAttachments) : undefined;
  const media: Attachment[] = [];
  let index = 0;
  for (const block of content as ContentBlock[]) {
    if (!block || typeof block !== "object") continue;
    if (block.type === "image") {
      const attachment = (block as { attachment?: Record<string, unknown> }).attachment ?? {};
      const name = typeof attachment.name === "string" && attachment.name ? attachment.name : "image";
      const attachmentId = typeof attachment.attachmentId === "string" ? attachment.attachmentId : undefined;
      // 同序的回显附件里已经有本地字节（同一次提交）：借它的 dataUrl，
      // 句柄仍用 durable 的那一个（`hydrateUserMedia` 照旧会去换一次，只是不再赶时间）
      const localEntry = local?.[index];
      // 路径两个来源：同一次提交的本地账本（更近），或本机记着的那份原文件
      const localPath = localEntry?.path ?? (attachmentId ? originalPathFor?.(attachmentId) : undefined);
      // 宽高以内容块（服务端存储的那份）为准：回显那份是**原始文件**的固有尺寸，服务端
      // 归一化（缩放到准入上限、换编码）之后可能与存储对象不一致。0.2.2-alpha.2 起这几项
      // 要回传给 `session/attachment` 做校验，拿错一份会直接被判成引用不合法。
      const width = typeof attachment.width === "number" ? attachment.width : localEntry?.width;
      const height = typeof attachment.height === "number" ? attachment.height : localEntry?.height;
      media.push({
        id: `m${index++}`,
        kind: "image",
        name,
        bytes: typeof attachment.bytes === "number" ? attachment.bytes : undefined,
        ...(attachmentId ? { attachmentId } : {}),
        ...(typeof attachment.mediaType === "string" ? { mediaType: attachment.mediaType } : {}),
        ...(typeof width === "number" ? { width } : {}),
        ...(typeof height === "number" ? { height } : {}),
        ...(localEntry?.kind === "image" && localEntry.dataUrl ? { dataUrl: localEntry.dataUrl } : {}),
        ...(localPath ? { path: localPath } : {}),
      });
      continue;
    }
    if (block.type === "file") {
      const attachment = (block as { attachment?: Record<string, unknown> }).attachment ?? {};
      const name = typeof attachment.name === "string" && attachment.name ? attachment.name : "file";
      const attachmentId = typeof attachment.attachmentId === "string" ? attachment.attachmentId : undefined;
      const localEntry = local?.[index];
      const localPath = localEntry?.path ?? (attachmentId ? originalPathFor?.(attachmentId) : undefined);
      media.push({
        id: `m${index++}`,
        kind: "file",
        name,
        bytes: typeof attachment.bytes === "number" ? attachment.bytes : undefined,
        ...(attachmentId ? { attachmentId } : {}),
        ...(localPath ? { path: localPath } : {}),
      });
    }
  }
  return media;
}

/**
 * 从一份用量复算「最近一次请求的 prompt 侧压力」。
 *
 * 契约里 `pressureTokens` 的定义正是「未缓存输入 + 缓存读 + 缓存写」，**不含 output**。
 * 我们的 `UsageView` 把两个缓存桶合成了 `cachedTokens`（见 `toUsage`），
 * 所以复算式就是 `inputTokens + cachedTokens`。
 *
 * 实测（`scripts/pressureProbe.ts`）它与官方 `pressureTokens` **逐字相等**
 * （18054 + 1152 = 19206 = 官方的 19206），同时**不等于** `totalTokens`（19208）。
 * 所以它是在投影还没给出分子时的一个**同口径**兜底，不是「自己另算一个近似值」。
 *
 * 拿不到任何输入桶时返回 undefined（不猜）。
 */
function pressureFromUsage(usage: UsageView | undefined): number | undefined {
  if (!usage) return undefined;
  const input = usage.inputTokens;
  if (typeof input !== "number") return undefined;
  const cached = typeof usage.cachedTokens === "number" ? usage.cachedTokens : usage.cacheReadTokens;
  return input + (typeof cached === "number" ? cached : 0);
}

/**
 * 两个占用值是否等价（用于「只在真的变了才下发」）。
 *
 * `undefined` 与 `undefined` 等价 —— 反复清空不该反复发帧。
 */
function sameOccupancy(
  left: { percent: number; usedTokens: number; contextWindow: number } | undefined,
  right: { percent: number; usedTokens: number; contextWindow: number } | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.percent === right.percent &&
    left.usedTokens === right.usedTokens &&
    left.contextWindow === right.contextWindow
  );
}

/**
 * 解析工具参数，提炼出一行摘要 + 一行完整命令。
 *
 * 刻意**不生成动词文案**：文案属于界面语言，由 webview 的词典决定
 * （否则英文界面里会混进中文标题）。这里只产出与语言无关的数据：
 * 路径、命令行、查询串。
 *
 * 分类走**官方的精确名表**（`shared/toolMeta.classifyTool`）而不是子串启发：
 * `includes("web")` 这类判断会把自定义工具名误分类，而官方的 `TOOL_VARIANTS`
 * 只对 16 个已知名字精确匹配、其余一律 `others`。
 *
 * `detail` 是给单行标题的**截断**版；`command` 是**完整**原文，给展开区用——
 * 长命令在标题里被省略号截掉后，展开时得能看到原本跑的是什么（构建命令尤其需要）。
 */
function summarizeTool(
  name: string,
  argsRaw: string,
): {
  detail?: string;
  input?: string;
  command?: string;
  diff?: DiffHunkView[];
  todo?: { done: number; total: number; active?: string; extra?: number };
  skillName?: string;
} {
  // apply_patch：摘要来自与执行器同一份 parsePatch（多文件 / 移动 / 删除），
  // 半截或非法补丁保持空摘要；不退回「参数里第一个字符串」（那会把补丁头当摘要）。
  if (name === "apply_patch") {
    const summary = patchSummaryOf(argsRaw).summary;
    return { detail: summary, command: summary, input: argsRaw };
  }
  // present：折叠行摘要是交付文件名列表（官方 PresentRow.fileNames）；半截 JSON 原样显示。
  if (name === "present") {
    const names = presentFileNames(argsRaw);
    return { detail: names, command: names, input: argsRaw };
  }
  const args = parseToolArgs(argsRaw);
  // 搜图参数可能含会话图片标识或只读路径；名称还没到的占位行也不能回退到半截原文。
  if (!args && (name === "web_search" || name === "tool")) return { input: argsRaw };
  // 摘要口径完全交给 `shared/toolCard.deriveToolSummary`（官方 `deriveSummary` 的
  // 逐条对齐）：queries 数组拼接 → 变体字段表 → 参数里第一个非空字符串 → 原始首行。
  // `command` 只表示「展开区要显示的完整原文」，它非空时界面**不把 detail 当文件路径**
  // （见 Rows.tsx 的 detailPath），所以按变体给：文件类给路径、其余给摘要本身。
  // 流式参数里已闭合的顶层摘要字段优先（例如 edit 的 file_path 一闭合就能显示），
  // 其余情况沿用完整参数 / 原始首行的既有口径。
  const detail = liveToolSummary(name, argsRaw) ?? deriveToolSummary(name, argsRaw);
  const variant = classifyTool(name);
  // `todo_write` 专用：其它工具即使碰巧带 `todos` 参数也不画成待办行。
  const todo = name === "todo_write" ? todoProgressOf(argsRaw) : undefined;
  if (variant === "read" || variant === "write" || variant === "edit") {
    // 文件类变体：参数里就能推出 diff（结果回来后再用 meta.diffs 的真实 hunk 覆盖）。
    //
    // detail 给**完整路径**，不在宿主侧预先缩短：省略由界面按可用宽度做，口径是
    // 「保住文件名、省略前段路径」（见 webview/pathDisplay.ts），宽面板因此能显示
    // 更多上下文，窄侧栏也不会丢掉文件名。
    //
    // 注意 `read` 变体含 `web_fetch`，它用的是 `url`：官方**刻意**不把 `url` 当
    // 路径键（`FILE_PATH_KEYS = [path, file_path]`），否则 URL 会被当成可打开的文件。
    const path =
      argumentPathOf(name, argsRaw) ??
      summaryKeys(variant)
        .map((key) => args?.[key])
        .find((value): value is string => typeof value === "string" && value.trim() !== "");
    return {
      detail,
      command: path,
      input: argsRaw,
      diff: hunksFromToolArgs(name, argsRaw),
      todo,
    };
  }
  return {
    detail,
    command: detail,
    input: argsRaw,
    todo,
    // 技能节点的文件路径只能来自服务端 `skills/list`，这里只记名字。
    skillName: name === "skill" ? skillNameFromArgs(argsRaw) : undefined,
  };
}

/**
 * 把 DSH 的会话事件流折叠成 Continue 风格的对话记录。
 *
 * 两条来源合并：
 * - durable 事件（历史与提交后的消息），只取表层 `surfaceOp === 'append'` 的事件——
 *   替换式的副本是给模型看的，用它做人类转写会抹掉用户已经看过的内容；
 * - 瞬态的 assistant-stream 帧（逐 token 增量），仅在开了 assistantStream 时才有。
 *
 * 流式文本以「叠加层」形式存在，durable 的 assistant/message 到达时按 turn/step
 * 替换掉该叠加层，因此不会重复也不会丢内容。
 */
/**
 * 读取节点：算出本次读到的行号区间（整篇读取返回 undefined）。
 *
 * 区间优先取 `tool/result.meta`（工具的权威输出），meta 缺失才回退到正文尾注。
 * 非读取工具一律 undefined。
 */
function readLinesOf(tool: ToolCallView, output: string, meta: unknown): { start: number; end: number } | undefined {
  if (!tool.name.toLowerCase().startsWith("read")) return undefined;
  const range = readRangeFromMeta(meta) ?? readRangeFromOutput(output);
  if (!range?.partial) return undefined;
  return { start: range.start, end: range.end };
}

/** 就地接管用的两个队列：流式叠加层里能被 durable 正文改写的两类段落。 */
interface ReclaimedSegments {
  text: Extract<Segment, { kind: "text" }>[];
  thinking: Extract<Segment, { kind: "thinking" }>[];
}

/** 工具行或流式段所属的轮次与步骤；残缺的记录允许缺少其中一个坐标。 */
type StepCoordinates = { turn?: number; step?: number };

/**
 * `refold()` 之前抄下来的**在飞叠加层**：流式正文/思考，以及参数还在流里的工具行。
 *
 * 为什么需要：`refold` 从 durable 事件整体重建模型，而这两样**都不在 durable 事件里**
 * ——正文/思考来自逐 token 的 `assistant-stream` 帧，在飞的工具行来自 `tool-call-delta`。
 * 生成中加载更早的历史（与官方 Web 端一致：它的「加载更早」只在取的那一下禁用）必然要在
 * 生成中重折一次，不先抄一份就会：正文塌回最后一个增量（后续增量找不到叠加层、只能拿
 * 自己那几十个字另开一段）、在飞的工具行整行消失。
 *
 * 抄的是**段落本身**（连段 id 一起）而不是「重放增量」：id 不变，界面上那条节点的 React
 * key 就不变——用户手动展开的节点、选区与滚动位置都不会被这次重折收回（与
 * `reclaimLiveSegments` 就地接管同一个理由），而重放增量还得自己管「哪些 step 已被
 * durable 接管、不能重画一遍」。
 */
interface CarriedLiveOverlay {
  /** 按原段内下标升序（同一条消息里的相对次序照旧）。 */
  entries: {
    messageId: string;
    /** 消息在折完的结果里找不到时按它补一条（窗口截断了本轮的 `turn/start`）。 */
    ts: number;
    /** 抄下来时在这条消息里的下标：折完插回原位附近。 */
    index: number;
    segment: Segment;
    /** 正文/思考：`liveSegments` 的键与归属（后续增量与 durable 结算都靠它）。 */
    live?: { key: string } & StepCoordinates;
    /** 在飞工具重折后仍按原调用的轮次与步骤收场。 */
    tool?: { callId: string } & StepCoordinates;
  }[];
  /** 折完要补回 `streaming` 的消息（鲸鱼发光与过程段折不折都看它）。 */
  streaming: { id: string; ts: number }[];
  /**
   * 在飞 step 的「首个 token 时刻」——重折会把它清掉（`stepFirstTokenAt`），而它正是本
   * step 解码窗口的基准：durable 消息到达时算 tokens/s 与 TTFT 都用它（见
   * `applyAssistantMessage` 末尾）。附上记下它时的 step 号，折完对得上才恢复。
   *
   * 重折的**重放期间**必须让它保持 `undefined`（否则每条重放的 durable 消息都会拿它算一次
   * 窗口 → 累计指标翻倍），所以只在重放结束后恢复。
   */
  stepFirstTokenAt: { at: number; step: number | undefined } | undefined;
}

/**
 * 把 durable 的正文写回**被接管的流式叠加层**（原地改写，段 id 不动）。
 *
 * `streaming` 整键删掉而不是置 `false`：durable 段落本来就没有这个键，保持形状一致
 * （两条路径在界面上等价——消费方判的都是 `=== true`）。
 */
function adoptDurableText(
  segment: Extract<Segment, { kind: "text" | "thinking" }>,
  text: string,
  step: number,
  readingMessageId?: string,
): void {
  segment.step = step;
  segment.text = text;
  if (segment.kind === "text" && readingMessageId !== undefined) segment.readingMessageId = readingMessageId;
  delete segment.streaming;
}

/**
 * 官方 `isVisibleChatNode` 对命令节点的聊天可见性口径。
 *
 * 只看聊天流：`permission` 命令（含失败）不显示；`team on` / `team off` 的待定与
 * 成功回执不显示，失败仍显示。参数只按 trim 后精确匹配 `on` / `off`，不按大小写或
 * 结果文案推断。durable 事件仍保留，供轨迹与原始记录查看。
 */
function isChatHiddenCommand(
  name: string,
  args: string | undefined,
): boolean {
  if (name === "permission") return true;
  if (name === "team") {
    const selection = args?.trim();
    if (selection === "on" || selection === "off") return true;
  }
  return false;
}

export class SessionAdapter {
  /** 主会话的标题由宿主合并控制流、跟随流与列表；独立适配器和子代理保留原处理。 */
  managesSessionTitle = true;
  private messages: MessageView[] = [];
  private readonly byId = new Map<string, MessageView>();
  private readonly toolSegments = new Map<string, { messageId: string; segmentId: string } & StepCoordinates>();
  /** PTC 子派发树：rootCallId → 按首次挂接顺序的子调用。 */
  private readonly ptcTrees = new Map<string, PtcDispatchTree>();
  /** 只追踪仍有在途子调用的根，步骤关闭时不遍历全部历史。根本身可能已经结算。 */
  private readonly ptcRunningRoots = new Set<string>();
  /**
   * 只在聊天流里隐藏的命令（commandId → 已见到的命令身份）。
   *
   * 官方 `isVisibleChatNode` 对 `command` 节点只隐藏两类：`permission` 全部收掉；
   * `team on` / `team off` 在待定与成功时收掉，失败仍显示。适配器在折叠时就不给它们
   * 建段，避免轮前命令凭空造出一条 `a:0` 助手消息；原始事件仍留在 `seen` 里供轨迹
   * 折叠使用。`team` 要等 `command/done` 才知道成败，所以把待定的身份记在这里，失败时
   * 才补一条可见的错误行。
   */
  private readonly suppressedCommands = new Map<string, { name: string; args?: string }>();
  /**
   * 每个流式工具行自己的顶层字段增量读取器：只保存扫描位置与字面量区间，随工具
   * 对象一起回收（WeakMap，不建全局账本）。名称变化 / 参数被整体替换时丢掉重建。
   */
  private readonly toolArgsReaders = new WeakMap<ToolCallView, ToolArgsReader>();
  /**
   * 本会话窗口内的待办历史（`todo/write` 快照与 `todo_write` 调用起点）。
   *
   * 只属于这个适配器实例：不跨会话共享，整体重折 / 新开窗时随其它折叠状态一起重建。
   * 旧卡在后续写入到来后保持原基线；加载更早历史重折时再按完整窗口重新求基线。
   */
  private readonly todoHistory = new TodoHistoryIndex();
  /** 上次整体重折 / 待办定点刷新时使用的 `hasMore`；只在它变化时补一次定点刷新。 */
  private projectedHasMore = false;
  private readonly liveSegments = new Map<
    string,
    { messageId: string; segmentId: string } & StepCoordinates
  >();
  private currentTurn: number | undefined;
  private currentStep = 0;
  /**
   * 当前轮的**显示分段**号（从 1 起）。
   *
   * 服务端会把运行中提交的消息（队列自动派发、运行中发送）经 `agent/inbox`
   * **直接 splice 进还在跑的同一轮**——实测会话日志里这条 user/message 落在
   * turn/end 之前几十分钟（用户 2026-09-14 报告的「生成内容在用户消息上方
   * 继续生成」）。轮次不结束，回答都进同一条助手消息；如果把用户消息简单地
   * 追加到末尾，后续生成永远压在它上方。
   *
   * 所以在插话处把该轮**切成多段**：第 1 段沿用传统 id `a:N`（分支锚点等
   * 旧逻辑不变），第 2 段起是 `a:N:2`、`a:N:3`……插话夹在两段之间，
   * 后续生成进下一段（= 显示在插话下方）。重放（refold）按同样的规则
   * 折叠，结果确定。
   */
  private turnPart = 1;
  /**
   * 每一轮**结束**事件的 seq（`turn` → `turn/end` 的 seq）。
   *
   * 分支的唯一合法锚点：`session/fork` 要求 `atSeq` 落在某个 `turn/end` 上
   * （边界取「atSeq 之后第一个 turn/end」；点在**开放轮**里会被直接拒绝，
   * 而不是往前裁剪——见 `SessionForkError` 的 `OPEN_TURN`）。
   */
  private readonly turnEndSeqs = new Map<number, number>();
  /**
   * 本轮**插话**的权威判据：next-step inbox 的领取账本（官方那台状态机，
   * 见 `dsh/inboxClaim.ts`）。
   *
   * 一条人发消息的 id 落在本次领取里 ⇒ 它是插进还在跑的那一轮的引导消息
   * （追加到末尾 + 切段），而不是开启本轮的提问（插到本轮顶部）。
   *
   * 只在 durable 事件上重建：`refold()` 与 `reset()` 都要清掉它（否则重开窗口 /
   * 加载更早历史之后，旧窗口的领取集合会继续给新到达的消息定性）。
   */
  private nextStepInbox: InboxState | undefined;
  /**
   * 已经交给服务端、还没成为 durable 用户消息的那些提交在**收件箱里的回执**
   * （判定规则与官方客户端的 `settlement.receipt` 同款，见 `dsh/submissionReceipts.ts`）。
   *
   * 这是「一句话交出去了、服务端却没能落盘」的唯一凭据：`session/prompt` 的 accepted
   * 只代表进了收件箱。回执**不随 `refold` / `reset` 清空**——它的水位只许前进，
   * 重放里那些更旧的事件本来就不该把它顶回去。
   */
  private readonly submissions: SubmissionReceipts = new Map();
  /**
   * 已经按开窗截点判成 Host 已持有的提交身份（有界 FIFO，见 `OBSERVED_SUBMISSION_LIMIT`）。
   *
   * 只用于挡住「快照之后才到的 `inbox` 投影 / 旧边界帧把同一条重新补成回执」这种污染；
   * durable 承认走 `submissions.delete`，不依赖这张表。
   */
  private readonly observedSubmissions = new Set<string>();
  /**
   * 最近一次已知的 `inbox` 投影水位（`seqOf('inbox')` / 开窗 `asOfSeq`）。
   *
   * 只在拿到有限数时前进；`undefined` = 还没有任何可用的 inbox 水位（cached 值 /
   * 控制流没带）。官方 `retireAdmittedSubmission` 用它判断「领取已被投影确认」。
   */
  private lastInboxSeq: number | undefined;
  /**
   * 已经 durable 承认、但在等 inbox 投影追上领取水位的通知（官方 `retireAdmittedSubmission`）。
   *
   * 回执本身还留在 `submissions` 里并标 `admitted`（不参与失败判定）；投影水位推进到
   * `receipt.seq` 之后才交给控制器收显。这样重连时队列里的旧行不会在收显之后又冒出来。
   */
  private readonly pendingAdmitted = new Map<string, { rpcId: string; text: string }>();
  /** 当前 step 首个 token delta 的时间戳（服务端时钟，取自 chunk 帧 time）。 */
  private stepFirstTokenAt: number | undefined;
  /** 当前 step 的**开始**时刻（`turn/start` / `step/start` 的 time）：TTFT 的基准。 */
  private stepStartedAt: number | undefined;
  /**
   * 本轮（= 本条助手消息）的用时与速度累加器，键 = 消息 id。
   *
   * 与官方 `deriveStats` 同口径地把**各 step 相加**：解码窗口相加、输出 token 相加，
   * 最后 `decodeTokens / (decodeMs / 1000)` 得到整轮吞吐；TTFT 取**第一步**的
   * （官方 `firstStepTtftMs`）。逐 step 覆盖式的 `message.usage.tokensPerSecond`
   * 只是最后一步的速度，不能当整轮用。
   */
  private readonly turnMetrics = new Map<string, { decodeMs: number; decodeTokens: number; ttftMs?: number }>();
  /**
   * 当前活跃 attempt 的 turn/step。
   *
   * 只由 `assistant-stream` 的 `start` 帧给出——而**中途挂上**（切走再回来、重载窗口）
   * 时服务端不会重发 `start`（attempt 是进程内累积的），那份线索只在跟随开帧的
   * `snapshot.assistantStream.activeAttempt` 里。所以这里可以为 `undefined`：认不出
   * 归属的叠加层按「当前消息 + 类型」就地认领，而不是留在流里当半截节点
   * （见 `reclaimLiveSegments` 与 `scripts/thinkingStream.test.ts` A4/A4b）。
   */
  private liveTurn: number | undefined;
  private liveStep: number | undefined;
  private sequence = 0;
  /**
   * 已见过的 durable 事件（seq → 事件），按需整体重折。
   *
   * 「加载更早」把窗口外的记录并进来后要重新折叠一遍——折叠本身是确定性的，
   * 重放比手工往前面插消息可靠得多（见 `settleHistory`）。
   */
  private readonly seen = new Map<number, SessionWireEvent>();
  /**
   * **轨迹专用**的窗口外表头：`seq → {seq, tools}`（历史分页定向回补进来的那一批，
   * 见 `dsh/trajectoryBackfill.ts`）。
   *
   * 为什么与 `seen` 分开：轨迹缺的是「调用之前那一份 `request/header`」，而 `seen`
   * 是**聊天流**的事件集——它的最小 seq 就是「加载更早」的分页锚点（`earliestSeq()`）。
   * 把回补的旧事件塞进 `seen`，等于替用户连点了十几次「加载更早」：下一次结算就会把
   * 那些消息一并显示出来、`hasMoreHistory` 也跟着变。
   *
   * 又为什么不干脆另存一份**完整事件**交给折叠（那样也能修好 schema）：账本的行集合会
   * 因此变大——面板已经渲染出窗口那一段之后，补进来的更早记录会插在它**上面**，用户的
   * 视图被顶走（轨迹的滚动归应用自己管，`overflow-anchor: none`）。表头只参与「这条调用
   * 当时的目录是哪一份」这一个判断，不进账本，所以只留这一份最小形状。
   */
  private readonly trajectoryCatalogs = new Map<number, TrajectoryCallCatalog>();
  /**
   * 已经回补过的 seq（含**不是**表头的事件）。
   *
   * 判「这一页有没有带来新东西」只能是逐 seq：一页里可能一个表头都没有（回补循环得
   * 接着往前翻），而「新东西」是这页带来的全部事件。同时也是回补 `beforeSeq` 锚点的
   * 另一半分（见 `trajectoryEarliestSeq`）。
   */
  private readonly trajectoryBackfilledSeqs = new Set<number>();
  /**
   * 已经往日志里报过的**未知事件类型**（见 `log` 与 `noteUnknownEvent`）。
   *
   * 按类型而不是按 seq 去重：`refold()` 会把已记录的事件整体重折（跟随流开窗、
   * socket 重连、加载更早的历史都会走它），同一类型会被重放很多遍；而这条记录的
   * 价值是「内核冒出了哪种新词汇、长什么样」，与它出现了多少次无关——一次会话里
   * 几十轮 `workspace/changes` 只该在日志里占一行。
   */
  private readonly notedUnknownTypes = new Set<string>();
  /** 跟随开帧的 `snapshot.cursor`：历史分页的 `throughSeq` 唯一合法来源。 */
  private throughSeq: number | undefined;
  /** 最近一次 `request/context` 事件给出的上下文窗口（**仅供别处显示**，占用条只用投影）。 */
  contextWindow: { tokens: number; model: string } | undefined;
  /**
   * 当前会话的上下文占用，等价于官方 `contextOccupancy(contextPressure)` 的输出。
   *
   * **唯一来源是 `contextPressure` 投影**（分子与分母都取自那里）。
   * `undefined` 表示「现在没有可信的数字」，界面应当**什么都不显示**——
   * 而不是退回自己算一个（那会得到一个含 output、压缩后还不下降的数）。
   */
  contextOccupancy: { percent: number; usedTokens: number; contextWindow: number } | undefined;
  /**
   * 最近一次已知的解码速度（tok/s）。
   * 新一轮开始时最新消息还没有 usage，界面只读最后一条消息会闪没，这里兜住。
   */
  lastSpeed: number | undefined;
  /**
   * 窗口外还有没有更早的历史（跟随开帧的 `hasMore`，分页后更新）。
   * 单独存一份：首帧快照要带它，「加载更早」按钮才能在第二个窗口绑上已有
   * 会话、以及页面重载后正确显示（重放只发生在 follow 流开窗那一刻）。
   */
  private hasMore = false;
  /**
   * 自上次 `settleHistory()` 以来是否吸收过历史（决定要不要重折 + 发整份 reset）。
   * 「到目标档」连取多页时只吸收不结算，取完一次结清（见 `absorbRecords`）。
   */
  private pendingSettle = false;

  /**
   * `approval/asked` 的 id → 该次审批针对的工具调用 id。
   *
   * 会话日志里审计对是 `approval/asked {id, toolName, callId?}` 与
   * `approval/decided {id, outcome}`；卡片手里只有 waterfall 的 eventId 与
   * `callId`，靠这张表把 decided 对回卡片（见 `dropApprovalByCallId`）。
   */
  private readonly approvalCallIds = new Map<string, string | undefined>();

  /**
   * 已经拿到答案、但本窗口还没有对应卡片的问卷（键 = 题目 id 集合）。
   *
   * 场景：窗口重连后服务端先重投递了工具结果、水瀑才到；或者答案属于更早的
   * 提问。卡片补建时按这个直接建成「已答完」并带上答案（见 `addQuestion`）。
   */
  private readonly answeredQuestions = new Map<string, Record<string, QuestionAnswerView>>();

  /**
   * **本窗口自己**刚刚收场的问卷（键 = 工具调用 id `callId`）：答复或撤回之后、
   * durable 工具结果还没回来之前的那份记忆。
   *
   * 为什么需要：记录现在挂在 `ask_user_question` 工具节点上，而那个节点在
   * `refold()` 里是**从 durable 事件重折**出来的——结果还没进日志时会被折回
   * 「运行中」，刚写进去的记录就没了（用户答完立刻切走再切回正是这条路径）。
   * 有这份记忆，`applyToolQuestion` 在「未结算 + 本地已有判定」时照样给出记录。
   *
   * 键用 callId 而不是题目 id 集合：同一组 id 可能被模型问第二次，按 id 集合记
   * 会把旧判定扣到新的那次提问上（`answeredQuestions` 那份的既有歧义不再扩散）。
   * durable 结果一到就删（那才是权威），所以条目数与「本地已答、服务端未确认」
   * 的提问数同阶。
   */
  private readonly localQuestionVerdicts = new Map<
    string,
    { state: "answered" | "cancelled"; answers?: Record<string, QuestionAnswerView> }
  >();

  /**
   * 水瀑投递进来的**交互卡**（审批 / 提问），键 = 段 id（`ap:<eventId>` / `q:<eventId>`）。
   *
   * 这两类卡**不是 durable 事件**——会话日志里没有它们，唯一来源是 `$events` 的
   * waterfall（重连后由服务端重投递，宿主账本的 `pendingInteractions.ts` 负责回放）。而
   * `refold()`（跟随流快照、socket 重连、加载更早的历史）会把消息流整体折成
   * durable 事件的产物，于是**刚投进来的卡会在下一次重折时静默消失**：
   * 宿主 `replayHeldToScope` 是紧跟着 `ensureScope` 同步执行的，而那份跟随快照
   * 要等一个网络往返才到——到了就把整袋消息重折一遍，卡片正好被折掉。
   * 用户 2026-09-15 报的「切走再切回来问卷不见了、agent 卡在 ask 节点」在上一轮
   * 修完账本之后仍然复现，就是它（窗口重载同理：重连后服务端重投递，
   * 卡刚显示就被快照折掉）。
   *
   * 所以卡片在这里单独留一份（含它当初落在哪条助手消息上），`refold` 结束时
   * 按锚点补回消息流——见 `restoreInteractionCards`。**结算过的不再留在表里**：
   * 审批卡摘掉时连同这份副本一起删（见 `dropApprovalCard`），否则重折又会把它补回来。
   */
  private readonly interactionCards = new Map<string, { segment: Segment; messageId: string; questionCallId?: string }>();

  /**
   * 重放期间**不发帧**（见 `refold`）。
   *
   * 重放是「把所有已记录事件从头折一遍」，中间态（每条 `message/append`、每轮开头
   * 那个 `running: true`、每个 step 的局部 patch）都会立刻被收尾的 `messages/reset`
   * 整体覆盖。不发的话界面**根本看不到那些中间态**——发的话（此前就是发的）界面会
   * 一帧一帧地把它画出来：用户滚到顶自动翻页时，新加载进来的旧轮次会先是「运行中 /
   * 展开」的样子，过一会儿才收成折叠态（用户 2026-09-14 报的「加载时不要将其实时
   * 渲染」就是这个），视口锚定也会因为内容分几十帧长高而漂移。
   */
  private replaying = false;

  /**
   * 重放期间攒下的「这条用户消息已经被 durable 承认了」通知（见 `notifyAdmitted`）。
   *
   * 攒到重放收尾那一份 `messages/reset` **发出去之后**再补发，否则收回回显的帧会跑到
   * 落位帧前面（那一帧两边都不在 = 界面上那条消息闪一下）。
   */
  private admittedWhileReplaying: { rpcId?: string; text: string }[] = [];

  /**
   * 当前是否有一轮在跑（`turn/start` 与 `turn/end` 之间）。
   *
   * 单独记一个字段而不是只发 `patch running`：重放期间不发帧（见 `replaying`），
   * 而「打开一个正在跑的会话」这件事**只能**从重放里看出来——`session/follow`
   * 的快照把这一轮的 `turn/start` 一起回放，重放静默之后若不补一帧，界面就会把
   * 正在生成的会话显示成空闲（连控制器的 queue/steer 判定也会错）。
   * 所以重放结束后由快照那条路径**显式**补一帧（见 `applyFrame`）。
   */
  private turnRunning = false;

  /** 本轮起点（`turn/start` 的 `event.time`，官方 `startTime`）；与 `turnRunning` 同一生命周期。 */
  private runStartedAt: number | undefined = undefined;

  /**
   * 这一窗里**出现过轮次边界**吗（`turn/start` 或 `turn/end`）。
   *
   * 「这一轮在不在跑」的判据由它与 `turnRunning` / `hasMore` 三者组成，缺一会说谎：
   * 跟随开窗只带最近 N 条**消息**，长轮次里本轮的 `turn/start` 会被截到窗口外，
   * 那时 `turnRunning === false` 的含义是**认不出**，不是「已经收尾」。而服务端在
   * 工具执行 / 等审批 / 等子代理时也没有活跃 attempt（`activeAttempt` 只覆盖一次
   * LLM 调用），两条线索可能同时缺席——那时唯一诚实的做法是**不发**这一帧
   * （见 `applyFrame` 里补发处的注释）。
   */
  private sawTurnBoundary = false;

  constructor(private readonly sendFrame: (frame: HostToWebview) => void) {}

  /** 发一帧给宿主；重放期间静默（见 `replaying`）。 */
  private emit(frame: HostToWebview): void {
    if (this.replaying) return;
    this.sendFrame(frame);
  }

  /**
   * 交出一条「这条用户消息已经被承认」的事实（落点是 `onUserMessage`）。
   *
   * **重放期间只攒着、不发**：重放里落位帧被 `emit` 压住，界面要等调用方事后那一份整份
   * `messages/reset` 才拿得到 durable 行。此刻就通知控制器收回回显的话，界面先收到
   * 「回显没了」、后收到那一份 reset——中间那一帧**两边都不在**，就是用户报的
   * 「先显示 → 消失 → 再回显」。所以攒进 `admittedWhileReplaying`，由 `flushAdmitted`
   * 在 `messages/reset` 发出之后补发（顺序与直播路径一致：先落位帧，后收回帧）。
   */
  private notifyAdmitted(message: { rpcId?: string; text: string }): void {
    const rpcId = message.rpcId;
    if (rpcId) {
      const receipt = this.submissions.get(rpcId);
      // 官方 `retireAdmittedSubmission`：已经领取（index === null）但 inbox 投影水位还停在
      // 领取之前时，**先不收显**——那条旧队列行还会再出现一次，收早了会闪、也可能让
      // 队列区与回显两边都空一帧。回执标成 `admitted` 留在账本里（失败判定跳过它），
      // 通知攒到投影追上 `receipt.seq` 再交出去。
      if (receipt && receipt.index === null && (this.lastInboxSeq ?? -1) < receipt.seq) {
        this.submissions.set(rpcId, { ...receipt, admitted: true });
        this.pendingAdmitted.set(rpcId, { rpcId, text: message.text });
        return;
      }
      this.submissions.delete(rpcId);
      this.pendingAdmitted.delete(rpcId);
    }
    if (this.replaying) {
      this.admittedWhileReplaying.push(message);
      return;
    }
    this.onUserMessage?.(message);
  }

  /**
   * inbox 投影推进后，补发那些「已经落盘、只等领取被投影确认」的承认通知。
   *
   * 判据与官方 `retireAdmittedSubmission` 同款：回执位次还是 `null`，且投影水位仍早于
   * 领取帧的水位 ⇒ 继续等；否则摘掉回执并交给控制器收显。水位拿不到时按 -1 处理
   * （官方 `seqOf(...) ?? -1`），首条 inbox 水位一到就放行。
   */
  private flushAdmittedSubmissionsAtWatermark(): void {
    if (!this.pendingAdmitted.size) return;
    const watermark = this.lastInboxSeq ?? -1;
    for (const [rpcId, message] of [...this.pendingAdmitted]) {
      const receipt = this.submissions.get(rpcId);
      if (receipt?.index === null && watermark < receipt.seq) continue;
      this.pendingAdmitted.delete(rpcId);
      this.submissions.delete(rpcId);
      this.onUserMessage?.(message);
    }
  }

  /**
   * 收场 / 丢弃适配器之前，把仍在等水位的已承认提交全部交出（官方 dispose 的退休路径）。
   *
   * 正常重连不需要调用：`submissionReceipts()` 会把标了 `admitted` 的回执一起交给新适配器，
   * 由新适配器的快照截点 / 后续投影继续收场。域被回收（切走会话）且不再重建时才需要它，
   * 否则控制流断开期间收不到投影，回显会一直停在 `sending`。
   */
  flushAdmittedSubmissions(): void {
    if (!this.pendingAdmitted.size) return;
    for (const [rpcId, message] of [...this.pendingAdmitted]) {
      this.pendingAdmitted.delete(rpcId);
      this.submissions.delete(rpcId);
      this.onUserMessage?.(message);
    }
  }

  /** 重放收尾（那一份 `messages/reset` 已发出）之后，补发攒下的承认通知。 */
  private flushAdmitted(): void {
    if (!this.admittedWhileReplaying.length) return;
    const admitted = this.admittedWhileReplaying;
    this.admittedWhileReplaying = [];
    for (const message of admitted) this.onUserMessage?.(message);
  }

  /**
   * 轮次边界（`turn/end` / `request/context`）上收网：**领走了却始终没落盘**的提交到此定性。
   *
   * 为什么是这两个事件：`user/message` 只在 `prepareRequest` 之后才落盘，而这两个都在它
   * **之后**——正常提交到这里早被 `user/message` 清掉回执了；还留着「位次为 `null`、
   * 水位更旧」的那些，只能是那一轮在落盘之前就失败了（真实例子：所选模型没有对应的
   * 思考档位）。判据与来路见 `dsh/submissionReceipts.ts`。
   */
  private settleLostSubmissions(seq: number): void {
    if (!this.submissions.size) return;
    for (const rpcId of takeLostSubmissions(this.submissions, seq)) {
      this.onSubmissionLost?.(rpcId, "lost");
    }
  }

  /**
   * 图片句柄 → 可显示字节的装载回调（由控制器注入）。
   *
   * 适配器刻意不持有网络客户端：它只把「这里有哪几张图」交出去，
   * 字节由控制器用 `session/attachment` 换取后回调。
   *
   * **回调数组与 `refs` 等长**（取不到的位是空串）：图库少一张无所谓，但用户消息的
   * 附件是按位挂的，一旦过滤掉失败项，后面几张就会错位贴到别人的位置上。
   * 显示方各自决定怎么处理空串（图库跳过，附件退回文件名芯片）。
   */
  loadImages:
    | ((refs: ImageRef[], done: (dataUrls: string[]) => void) => void)
    | undefined;

  /**
   * 宿主日志落点（由控制器注入）：把「本客户端不认识的事件」记进输出通道。
   *
   * 为什么需要它：那条告警在界面上进的是**通知队列**（用户可确认、可在通知历史里回看），
   * 而日志这一份是**诊断细节**（含事件数据摘要）——它恰好是内核升级信号：dsh 冒出了
   * 本客户端名单里没有的词汇（会话里第一条真实案例就是 `workspace/changes`，见
   * `noteUnknownEvent`）。协议文档（docs/dsh-server-api.md「线上事件信封」一节的降级纪律）
   * 要求的正是「至少在输出通道里报一次」。
   *
   * 注入方式与 `loadImages` 一致：适配器不持有 vscode，日志由控制器带会话前缀转交。
   */
  log: ((line: string) => void) | undefined;

  /** 正在取字节的批数，以及排队等闸门的批（见 `IMAGE_LOAD_CONCURRENCY`）。 */
  private imageLoadsActive = 0;
  private readonly imageLoadsWaiting: (() => void)[] = [];

  /**
   * 带上限的 `loadImages`：语义与直接调用完全一致（回调数组与 `refs` 等长），
   * 只是同时最多放 `IMAGE_LOAD_CONCURRENCY` 批进去。
   *
   * 未注入 `loadImages` 时直接返回、不调回调——调用方各自都已经判过空，
   * 这里再判一次是为了让「没有客户端」只有一处落点。
   */
  private loadImagesThrottled(refs: ImageRef[], done: (dataUrls: string[]) => void): void {
    const load = this.loadImages;
    if (!load) return;
    const start = () => {
      this.imageLoadsActive += 1;
      load(refs, (dataUrls) => {
        this.imageLoadsActive -= 1;
        // 先放下一批进来，再回调界面：闸门空着的时间越短越好
        this.imageLoadsWaiting.shift()?.();
        done(dataUrls);
      });
    };
    if (this.imageLoadsActive < IMAGE_LOAD_CONCURRENCY) start();
    else this.imageLoadsWaiting.push(start);
  }

  /**
   * 文件芯片的分类回调（由控制器注入，像 `loadImages` 一样）。
   *
   * 适配器只负责「这里有哪些路径」（`produced` / `deliverables`），而「每个文件在
   * 执行世界是否已明确不存在」由控制器按其文件访问边界判定。注入为空（比如子代理
   * 转录的适配器）就跳过分类，界面维持无记号的现状。
   *
   * 键 = 芯片上的原样路径，值 = 种类；空表清除记号，`undefined` 表示整批过期、不发布。
   */
  classifyFiles: ((paths: string[]) => Promise<Record<string, FileChangeKind> | undefined>) | undefined;

  /**
   * 会话的**创建目录**（`header.cwd`，由控制器注入）。
   *
   * 本字段只给旧终端结果缺少 `meta.cwd` 时的**目录标签回退**用（相对 `workdir`
   * 拼它、省略则显示它）。普通相对路径与历史操作目标的解析不读这个字段：前者由
   * 控制器在发 RPC 前按执行目录（缺失回退创建目录）解析为绝对路径，再由
   * `HostFileAccess` 校验；后者由执行时的记录值承担。
   *
   * 未注入（离线测试 / 子代理转录）时该档回退自然缺席，不会拿本机目录顶替。
   */
  sessionCwd: string | undefined;

  /**
   * 子代理建立事实（`subagent/catalog` durable 事件）的落点（由控制器注入）。
   *
   * 这是「注册」这条链路的入口：父会话在子级建立成功时追加该事件（`dsh-subagent`
   * 的 `establishCatalogChild`），**跟随流里就带着它**——直播时立刻到，重载时随
   * 重放再走一遍。控制器据此把子代理并入目录（见 `controller.registerSubagent`），
   * 于是列表不再依赖「用户点开面板」那一下 RPC。
   *
   * 与 `emit` 不同，**重放期间照样回调**（`replaying` 只压聊天流的中间态帧）：
   * 重载窗口后重新注册正是靠重放。
   */
  onSubagentEstablished: ((entry: SubagentView) => void) | undefined;

  /**
   * 一条**人的**用户消息被 durable 承认（`user/message`）时的落点（由控制器注入）。
   *
   * 用途只有一个：收回乐观回显（`controller.noteUserAdmitted`）。回显与真实消息的
   * 关联身份是客户端铸造的 `requestId`——Host 把它写在 `source.rpcId` 上
   * （见 `dsh/client.ts` 的 `prompt`）。服务端不保证回它，所以连**正文**一起交出去，
   * 由控制器按文本兜底（否则旧服务端上回显会与真实消息永久重复一条）。
   *
   * 触发点刻意放在「能不能渲染这条消息」的判断**之前**：只有图片、或字节取不回来的
   * 消息同样是一次承认，回显必须跟着收。重放（重连 / 重载窗口）期间同样要交出去——
   * 那正是「回显对应的消息早就落盘了」的场景——但**要等那一份整份 `messages/reset`
   * 发完**（见 `notifyAdmitted` 的注释）。
   */
  onUserMessage: ((message: { rpcId?: string; text: string }) => void) | undefined;

  /**
   * 一条**已经交给服务端**的提交永远到不了 durable（由控制器注入）。
   *
   * 两种来路，都在 `dsh/submissionReceipts.ts` 里判（官方客户端的 `settlement.receipt` 同款）：
   * - `lost`：那一轮把这条从收件箱领走了，却在落盘 `user/message` 之前失败
   *   （真实例子：所选模型没有对应的思考档位）——这是**真的没发出去**；
   * - `canceled`：这条待发消息被有意丢掉（官方 `Session.clear()` / 队列取消）。
   *
   * 两者都必须收场：收显只在 durable 承认时收回，不收就会永远停在 `sending`
   * ——界面画成一条正常消息、被 `pendingInsertIndex` 甩到会话最底部（用户 2026-10-16 报的现场）。
   */
  onSubmissionLost: ((rpcId: string, reason: "lost" | "canceled") => void) | undefined;

  /**
   * 一条提交被 Host **持有**（跟随开窗截点覆盖到它）时的落点（由控制器注入）。
   *
   * 只有 `snapshot` 一种来路：`snapshot.projections.asOfSeq` 之前已经有回执的提交，
   * Host 已经持有；即便那条 durable 行在窗口外或刚被领取，也按「已收下」收回乐观回显
   * （官方 `replaceWindow` 的 `observed`），**不能**在重连时改判成 `lost`。
   *
   * **`inbox` 投影里出现某条不触发这里**：本扩展的 `pendingMessages` 只装空闲时的
   * 对话回显，运行中排队发送根本不建回显；官方那一步只收 `placement === 'queued'` 的
   * 回显，本扩展没有这种对象，凭「投影里有它」去收 chat 回显会错误吞掉一条仍在等
   * durable 承认的消息。chat 回显只由 durable 承认（受 inbox 水位门控）或本回调收回。
   */
  onSubmissionObserved: ((rpcId: string) => void) | undefined;

  /**
   * 这个 rpcId 是不是**本客户端铸的**提交（由控制器注入：`submissions` 账本里有没有它）。
   *
   * 收件箱是服务端共享的：别的窗口 / 浏览器标签的待发消息同样会出现在本客户端的
   * `inbox` 投影与 durable splice 里。没有这道身份边界，本客户端会把别人的 rpcId
   * 记成自己的回执，别人失败时在这里弹一条「没发出去」、甚至回填不该回填的草稿。
   *
   * 未注入（离线测试 / 子代理转录）时按「是」处理，保持既有行为。
   */
  ownsSubmission: ((rpcId: string) => boolean) | undefined;

  /**
   * 一条**本客户端不认识**、且不是 `ignorable` 的会话事件（由控制器注入）。
   *
   * 控制器把它折成通知队列里的一条黄色通知（`@unknownEvent:<type>`）。交给回调而不是
   * 发帧，是因为通知队列在**控制器**手里（宿主权威的单一队列，见
   * `docs/design-notifications.md`）；重放期间与 `emit` 同口径静默（见
   * `reportUnknownEvent`），所以历史重放不会重新产出旧通知。
   */
  onUnknownEvent: ((event: { type: string; seq?: number }) => void) | undefined;

  /**
   * 按 `rpcId` 取**同一次提交的本地附件**（由控制器注入：`submissions` 里那份原文与附件）。
   *
   * 只有一个用途：durable 用户行的图片**借它的 dataUrl**（见 `userMedia` 的 `echoAttachments`）。
   * 借不到（扩展重载过、提交记录被上限淘汰）就退回原路径——先画文件名芯片，
   * 等 `hydrateUserMedia` 换回字节。
   */
  resolveEchoAttachments: ((rpcId: string) => readonly Attachment[] | undefined) | undefined;

  /**
   * 一个 durable 句柄 → **本机上那个原文件**的路径（由控制器注入）。
   *
   * 用途只有一个：回放的用户消息里那枚附件芯片，**悬停要显示「文件在哪」**。内容块里
   * 没有路径，本机记得的那一份就是唯一来源；跨宿主重启之后靠全局存储里的记录
   * （`dsh/attachmentOpenStore.ts`），查不到就不给——不猜一个路径出来。
   *
   * 只给**原文件**：拖放 / 粘贴进来的附件在我们落的临时副本里，把那个路径当「文件路径」
   * 显示，只会让人以为自己的文件跑到系统临时目录去了（要不要打开是另一回事，那条路在
   * `controller.openAttachment`，副本照样打得开）。
   */
  originalPathFor: ((attachmentId: string) => string | undefined) | undefined;

  /**
   * 本会话**继承前缀**的末尾 seq（`session/end-seed` 的 seq），没有分叉种子时是 -1。
   *
   * 分叉（`branchFrom`）出来的会话，日志前缀是从源会话继承来的：那些
   * `subagent/catalog` 描述的是**源会话**的子代理，不是本会话的。服务端的
   * `subagentCatalog` 投影用 `event.seq < state.inheritedEventCount` 把它们排除，
   * 客户端拿不到 `inheritedEventCount`，只能靠这条边界事件（种子写入时它正好是
   * 前缀的最后一条），判据与服务端同口径。
   */
  private seedEndSeq = -1;

  /** 防抖计时器和发布世代；后者防止分类 Promise 已结算、尚未发布时切换主机。 */
  private fileKindsTimer: ReturnType<typeof setTimeout> | undefined;
  private fileKindsGeneration = 0;

  /**
   * 最近一次下发的分类表。**要进首帧快照**（`fileKindsState()`）：
   * 页面重载或第二个窗口绑上同一会话时，新窗口只有靠快照才拿得到记号；
   * 光靠 patch 不行——表没变化时 `deliverFileKinds` 会按 `lastFileKindsJson`
   * 去重跳过，新窗口就永远收不到那张表。
   */
  private fileKindsTable: Record<string, FileChangeKind> | undefined;

  /** 上次下发的分类表（JSON 形式）：没变化就不重发 patch。 */
  private lastFileKindsJson: string | undefined;

  /** 首帧快照要带的分类表（没分类过时 undefined → 界面不标记号）。 */
  fileKindsState(): Record<string, FileChangeKind> | undefined {
    return this.fileKindsTable;
  }

  /** 已展示的记号属于旧主机；同步清表，再用当前主机复查已有芯片。 */
  invalidateFileKinds(): void {
    this.fileKindsGeneration += 1;
    // 即使是刚替换的适配器，界面也可能还留着上一个适配器发布的表。
    this.publishFileKinds({});
    this.scheduleFileKinds();
  }

  /**
   * 安排一次文件分类（去抖 250ms）。
   *
   * 一轮里 write/edit 可能连发十几次，每次都分类既浪费也让状态来回抖；
   * 并起来一批做完，等 `tool/result` 的连发平息后再问一次 Host 的执行世界。
   * 历史回放（快照 / 加载更早）也走这里——旧轮次的芯片同样要有删除线。
   */
  scheduleFileKinds(): void {
    if (!this.classifyFiles) return;
    if (this.fileKindsTimer) clearTimeout(this.fileKindsTimer);
    this.fileKindsTimer = setTimeout(() => {
      this.fileKindsTimer = undefined;
      void this.deliverFileKinds();
    }, 250);
  }

  /** 收集全部芯片路径 → 交给控制器分类 → 整表下发。 */
  private async deliverFileKinds(): Promise<void> {
    const classify = this.classifyFiles;
    if (!classify) return;
    const generation = this.fileKindsGeneration;
    const paths: string[] = [];
    const seen = new Set<string>();
    for (const message of this.messages) {
      for (const operation of message.produced ?? []) {
        if (operation.path && !seen.has(operation.path)) {
          seen.add(operation.path);
          paths.push(operation.path);
        }
      }
      for (const file of message.deliverables ?? []) {
        if (file.path && !seen.has(file.path)) {
          seen.add(file.path);
          paths.push(file.path);
        }
      }
    }
    let kinds: Record<string, FileChangeKind> | undefined;
    try {
      // 没有芯片了也要走一趟：整表替换的语义要求「空表」也是一次下发，
      // 否则界面会一直留着上一次的表（芯片没了、记号却还在查表）
      kinds = paths.length ? await classify(paths) : {};
    } catch {
      return; // 分类失败不致命：芯片退化为无记号（现状）
    }
    if (kinds === undefined || generation !== this.fileKindsGeneration) return;
    this.publishFileKinds(kinds);
  }

  private publishFileKinds(kinds: Record<string, FileChangeKind>): void {
    const json = JSON.stringify(kinds);
    if (json === this.lastFileKindsJson) return;
    this.lastFileKindsJson = json;
    this.fileKindsTable = kinds;
    this.emit({ type: "patch", patch: { fileKinds: kinds } });
  }

  snapshotMessages(): MessageView[] {
    return this.messages;
  }

  /**
   * 某条助手消息（`a:<turn>`）对应的分支锚点 seq。
   *
   * 没有对应 `turn/end` 的（正在跑的那一轮、或窗口外的历史）返回 undefined——
   * 契约里在开放轮上锚定会被**拒绝**而不是往前裁剪，所以宁可拒绝也不猜。
   */
  forkAnchorFor(messageId: string): number | undefined {
    // 同轮插话会把轮切成多段（a:N:2…），分支锚点认轮号就行——每段都能作为
    // 这一轮的入口，锚点仍落在该轮的 turn/end 上
    const match = /^a:(\d+)(?::\d+)?$/.exec(messageId);
    if (!match) return undefined;
    return this.turnEndSeqs.get(Number(match[1]));
  }

  /**
   * 会话内的粘性显示值：上下文窗口 / 占用 / 速度。
   * 控制器的首帧快照要带上它们，否则 webview 重载后这些数字会消失到下一轮才有。
   */
  stickyState(): Pick<ChatState, "contextWindow" | "contextOccupancy" | "lastSpeed"> {
    return {
      contextWindow: this.contextWindow,
      contextOccupancy: this.contextOccupancy,
      lastSpeed: this.lastSpeed,
    };
  }

  /** 窗口外是否还有更早的历史（首帧快照要带，见字段注释）。 */
  hasMoreHistory(): boolean {
    return this.hasMore;
  }

  /**
   * 创建目录**后到**时补齐已下发终端卡的目录标签。
   *
   * `openScopeFollow` 建适配器时 `session/list` 可能还没回来（窗口恢复直接打开历史
   * 会话），那一批已结算的根 shell 卡在 `terminalCwdOf` 里取不到创建目录，标签缺席；
   * 控制器拿到权威账本后调这里补算并重发对应段落。
   *
   * 只处理**没有记录值**的已结算终端卡，也就是标签缺席、或只有相对 `workdir` 规范化
   * 出来的相对拼写（都不是可读取的绝对目标）。有记录值的卡第一轮就已经有绝对标签，
   * 运行中的卡本来不给创建目录回退，两者都不动。`meta` 没有留在视图里也不需要它——
   * 能走到这里说明这张卡原先走的就是回退档（见 `terminalCwdOf` 的优先级）。
   */
  refreshTerminalCwds(): void {
    if (this.sessionCwd === undefined || this.sessionCwd === "") return;
    for (const entry of this.toolSegments.values()) {
      const message = this.byId.get(entry.messageId);
      const segment = message?.segments.find((candidate) => candidate.id === entry.segmentId);
      if (!message || !segment || segment.kind !== "tool") continue;
      const tool = segment.tool;
      const card = tool.card;
      if (card === undefined || card.kind !== "terminal") continue;
      if (card.running === true) continue;
      // 记录值一定已经是绝对路径（`recordedAbsolutePath`），所以「已有绝对标签」就说明
      // 这张卡不需要创建目录回退；剩下缺席或相对拼写两种都要重算。
      if (card.cwd !== undefined && isAbsoluteWorkspacePath(card.cwd)) continue;
      const cwd = terminalCwdOf({
        name: tool.name,
        argsRaw: tool.input ?? "",
        settled: true,
        parentCallId: tool.parentCallId,
        sessionCwd: this.sessionCwd,
      });
      if (cwd === undefined) continue;
      tool.card = { ...card, cwd };
      this.emit({ type: "message/segment", messageId: message.id, segment: { ...segment } });
    }
  }

  /**
   * 轨迹折叠的输入：**全部** durable 事件（按 seq 升序）。
   *
   * 与 `snapshotMessages()` 的区别：那个是给聊天流用的「人类转写」，这里的原始
   * 事件包含聊天流**刻意忽略**的那些（`request/header`、`system/message` 的
   * 面替换、`compaction/*`、`session/end-seed`）——
   * 轨迹账本正是靠它们才成立（官方也是同一份事件的第二套折叠，见
   * `src/dsh/trajectory.ts` 的文件头与 `docs/design-trajectory.md`）。
   *
   * **只有窗口里的事件**：回补进来的那几页不进这里（它们只补「调用时目录」，
   * 见 `trajectoryCallCatalogs`）——账本的行集合因此与窗口逐字一致，面板打开着的时候
   * 往回插几千行会把用户的视图顶走（轨迹的滚动归应用自己管，`overflow-anchor: none`）。
   */
  trajectoryEvents(): SessionWireEvent[] {
    return [...this.seen.values()].sort((left, right) => left.seq - right.seq);
  }

  /**
   * 窗口外补进来的**调用时目录**（按 seq 升序），交给折叠当窗口里没有表头时的兜底。
   *
   * 只装 `request/header` 抽出来的 `{seq, tools}`：其余事件对「这条调用当时的目录是
   * 哪一份」没有贡献，留在适配器里只是白占内存。
   */
  trajectoryCallCatalogs(): TrajectoryCallCatalog[] {
    return [...this.trajectoryCatalogs.values()].sort((left, right) => left.seq - right.seq);
  }

  /**
   * 轨迹回补的 `beforeSeq` 锚点：窗口事件与已回补事件里最小的 seq。
   *
   * 与 `earliestSeq()` 分开：那个是**聊天流**的分页锚点，回补不许动它。
   */
  trajectoryEarliestSeq(): number | undefined {
    let min: number | undefined;
    for (const seq of this.seen.keys()) {
      if (min === undefined || seq < min) min = seq;
    }
    for (const seq of this.trajectoryBackfilledSeqs) {
      if (min === undefined || seq < min) min = seq;
    }
    return min;
  }

  /**
   * 记住最近一次可用的解码速度，供界面长期显示。
   * 速度是按 step 算的：该 step 结束时才成立；没有新值就保留旧值。
   */
  private rememberUsage(usage: UsageView | undefined): void {
    const speed = usage?.tokensPerSecond;
    if (typeof speed !== "number" || !Number.isFinite(speed) || speed <= 0) return;
    if (this.lastSpeed === speed) return;
    this.lastSpeed = speed;
    this.emit({ type: "patch", patch: { lastSpeed: speed } });
  }

  // ---------- 帧入口 ----------

  applyFrame(frame: SessionFollowFrame): void {
    if (frame.type === "snapshot") {
      this.reset();
      // 跟随开帧带 `cursor`（本次开窗的日志截点）与 `hasMore`（窗口外还有没有更早的）。
      // `cursor` 是历史分页的 `throughSeq` **唯一合法来源**，所以必须存下来。
      if (typeof frame.cursor === "number") this.throughSeq = frame.cursor;
      // 开窗快照的投影截点：**截点之前已有的回执 = Host 已持有**（官方 `replaceWindow`
      // 的 `observed` 口径，不是「快照清空即 lost」）。必须在重放任何 durable 边界之前摘掉，
      // 否则窗口里的 `turn/end` 会把这条早已被 Host 收下的提交重判成失败。
      const cut =
        typeof frame.projections?.asOfSeq === "number" && Number.isFinite(frame.projections.asOfSeq)
          ? frame.projections.asOfSeq
          : undefined;
      // 水位取**当前这次开窗的权威值**，不是历史最大值：同一适配器若能收到第二次替换快照 /
      // rebaseline，旧的更高水位不能继续压着新窗口。跟随快照的投影块是「seed 带了的键、
      // 不清没带的键」（官方 `ProjectionStore.seed` 的跟随分支），所以 inbox 缺键时保留
      // 上一次已知水位——不能把 `cut` 当成 inbox 的水位。
      const inboxValues = frame.projections?.values;
      const inboxPresent =
        inboxValues !== null &&
        typeof inboxValues === "object" &&
        Object.hasOwn(inboxValues, "inbox");
      if (cut !== undefined && inboxPresent) this.lastInboxSeq = cut;
      const observed = takeObservedSubmissions(this.submissions, cut);
      for (const rpcId of observed) this.pendingAdmitted.delete(rpcId);
      const admitted = new Set<string>();
      for (const record of frame.records ?? []) {
        if (record?.type !== "event") continue;
        this.remember(record.event);
        if (record.event.type === "user/message") {
          const rpcId = rpcIdOfMessage(record.event.data);
          if (rpcId) admitted.add(rpcId);
        }
      }
      // 待办差异的「旧清单不可用」取决于当前窗口之外是否还有更早历史：先更新
      // hasMore 再重折，重折里结算的 todo 行才会用上这次开窗的事实。
      this.hasMore = Boolean(frame.hasMore);
      this.refold();
      this.emit({ type: "patch", patch: { hasMoreHistory: this.hasMore } });
      // 中途挂上时那份「正在长的块」：服务端不会重发 `start` 帧，进行中的内容只在
      // 开帧的 `assistantStream.activeAttempt` 里。必须在下面的 `running` 帧与
      // `messages/reset` **之前**折回模型（重放期间静默，见 replayActiveAttempt）。
      this.replayActiveAttempt(frame.assistantStream);
      // 重放静默（见 `replaying`），所以「这一轮还在跑」要**显式**补一帧：
      // 打开一个正在生成的会话时，这（与下面那条中继）是 running 的来源
      // （`snapshotFor` 里那份首帧快照读的是 `scope.running`，而它只由这一类帧更新）。
      //
      // **只有拿到结论时才发声**（2026-09-22：用户报「离开会话再回来显示发送按钮，
      // 发出去的消息却进了队列」）。`turnRunning === false` 有两种含义：
      // ①窗口里有本轮的 `turn/end` ⇒ 确实收尾了（结论）；②窗口被截断、本轮的
      // `turn/start` 根本没进来 ⇒ **认不出**。后者再叠上服务端此刻没有活跃 attempt
      // （工具执行 / 等审批 / 等子代理）时两条线索同时缺席，硬发 `false` 就是把
      // 「不知道」说成「没在跑」——而 running 决定给不给停止按钮、消息按 queue 还是
      // steer 发、以及 `waitUntilIdle` 等不等这一轮，代价是「发出去的消息被排进队列」。
      //
      // 判据：`sawTurnBoundary` 为真 ⇒ 窗口里最后一个轮次边界就是本轮的收尾——窗口是
      // 日志**后缀**，`turn/end` 之后若还有新的 `turn/start`，它必然也在窗口里，那时
      // `turnRunning` 已经是 true；`!hasMore` ⇒ 窗口就是全量日志，连一个轮次边界都没有
      // 说明确实还没跑过。两者都不成立时**不发帧**，由宿主保留已有的值——那是由
      // 会话列表打底、`api-session/status` 中继纠偏的（控制器 `applySessionStatus`）。
      if (this.turnRunning || this.sawTurnBoundary || !this.hasMore) {
        this.emit({
          type: "patch",
          patch: { running: this.turnRunning, runStartedAt: this.turnRunning ? this.runStartedAt ?? null : null },
        });
      }
      // 历史里可能有旧轮次的文件芯片：回放完安排一次执行世界分类。
      this.scheduleFileKinds();
      // 标题投影由宿主在重放之后摄入。主会话的 durable 标题也由宿主按水位合并，
      // 不让重折或加载更早记录时碰到的旧标题改写头部。
      this.emit({ type: "messages/reset", messages: this.messages });
      // durable 行已经随上面那一份整份 reset 交给界面了，这时才收回乐观回显
      // （重放期间攒下的那些，见 `notifyAdmitted`）
      this.flushAdmitted();
      // 开窗快照里的 `inbox` 同样能补回执：入队 splice 掉线时，Host 当前队列就是唯一
      // 证据。只补位次，不把「排队受理」当成 durable 承认（它后面仍可能领取失败）；
      // 已经按截点判为 Host 已持有、或窗口里已经落盘承认的那些不再补回来。
      if (cut !== undefined && inboxPresent) {
        noteInboxProjection(
          this.submissions,
          frame.projections?.values?.inbox,
          cut,
          new Set([...observed, ...admitted]),
          this.acceptsSubmission,
        );
      }
      // 重放里那些「已落盘、但领取水位还没被投影确认」的提交：截点已经推进到这里，
      // 该放的放行（官方 installWindow 之后同样会走 retireAdmittedSubmission）。
      this.flushAdmittedSubmissionsAtWatermark();
      // 收显放在 `messages/reset` 与 durable 承认之后：真实行先落位，再撤奴才不会中间空一帧。
      // 已经落盘的那条由 `onUserMessage` 走承认路径，不重复收。
      for (const rpcId of observed) {
        if (admitted.has(rpcId)) continue;
        this.rememberObservedSubmission(rpcId);
        this.onSubmissionObserved?.(rpcId);
      }
      return;
    }
    if (frame.type === "event") {
      this.remember(frame.event);
      this.applyEvent(frame.event);
      return;
    }
    if (frame.type === "assistant-stream") {
      this.applyAssistantStream(frame.frame);
    }
  }

  /** 身份边界：只让本客户端铸的 rpcId 进入本地回执账本（未注入时保持旧的「全收」行为）。 */
  private readonly acceptsSubmission = (rpcId: string): boolean => this.ownsSubmission?.(rpcId) ?? true;

  /**
   * 外部把一帧 **`inbox` 投影**交给适配器（控制流的 baseline / 增量，或跟随开帧之后的
   * 投影效果）。它补的是「入队 splice 没收到」的回执缺口，不替代 durable 事件：
   *
   * - 只按**存在**补位次；投影里没有的提交一律不动（不反推领取 / 取消）；
   * - `seq` 必须是这个投影自己的水位。拿不到（cached 值 / 无水位通道）时**不初始化位次**
   *   （官方 `observeSubmissionInbox` 的同一分支），但末尾的水位收显照跑；
   * - **不在这里收任何回显**：官方那一步只收 `placement === 'queued'` 的提交，而本扩展
   *   运行中发送根本不建回显。凭投影存在去收 chat 回显会错误吞掉仍在等 durable 承认的
   *   消息；chat 只由 durable 承认（受水位门控）或开窗截点收回。
   */
  noteInboxProjection(value: unknown, seq: number | undefined): void {
    // 控制流的 `seq` 是投影存储此刻的权威水位（`seqOf('inbox')` 或 undefined），
    // 不是「历史最高」：替换型 baseline 可以 truncate 到更低水位，必须跟着它降下来，
    // 否则旧高水位会提前放行 admitted 的收显。
    this.lastInboxSeq = seq;
    const hasSeq = typeof seq === "number" && Number.isFinite(seq);
    if (hasSeq) {
      noteInboxProjection(this.submissions, value, seq, this.observedSubmissions, this.acceptsSubmission);
    }
    // 官方 `observeSubmissionInbox` 末尾的 `retireAdmittedSubmission`：没有水位也照样跑，
    // 只是水位不前进时继续等（`lastInboxSeq ?? -1`）。
    this.flushAdmittedSubmissionsAtWatermark();
  }

  /**
   * 这个适配器当前的回执账本**副本**（供同一会话重开跟随流时交给新适配器）。
   *
   * 适配器按跟随流重建（重连 / 单流失败重开），而回执属于**本地提交**、不属于某一条
   * socket：丢了它，快照截点之前已受理的提交在重连后就没有任何收场凭据（回显会永远
   * 停在 `sending`）。只允许同一会话、同一客户端身份把它交给新适配器；跨会话 / 跨代
   * 的回执身份不通用，调用方负责按会话键隔离。
   */
  submissionReceipts(): SubmissionReceipts {
    return new Map(this.submissions);
  }

  /**
   * 接收上一代适配器交来的回执账本（只用于同一会话的重开跟随流）。
   *
   * 仍按水位只许前进合并：已有回执更新时不倒退；`Map` 是复制进来的，之后两边互不影响。
   * **不要**用它跨会话搬运——rpcId 是客户端铸的，串了会把别人的提交判成自己的。
   */
  adoptSubmissionReceipts(carried: ReadonlyMap<string, SubmissionReceipt>): void {
    for (const [rpcId, receipt] of carried) {
      if (!this.acceptsSubmission(rpcId)) continue;
      const existing = this.submissions.get(rpcId);
      if (existing && existing.seq >= receipt.seq) continue;
      this.submissions.set(rpcId, receipt);
      this.observedSubmissions.delete(rpcId);
      if (receipt.admitted === true) this.pendingAdmitted.set(rpcId, { rpcId, text: "" });
    }
  }

  /** 记住一条已经按截点判成 Host 已持有的提交（有界 FIFO，见 `OBSERVED_SUBMISSION_LIMIT`）。 */
  private rememberObservedSubmission(rpcId: string): void {
    this.observedSubmissions.add(rpcId);
    while (this.observedSubmissions.size > OBSERVED_SUBMISSION_LIMIT) {
      const oldest = this.observedSubmissions.values().next().value;
      if (oldest === undefined) break;
      this.observedSubmissions.delete(oldest);
    }
  }

  /**
   * 本地有没有「这一轮还开着」的**肯定证据**（窗口里 `turn/start` 之后还没等到 `turn/end`）。
   *
   * 只有一个用点：外部来的权威 running 里那条「不在跑」要不要采纳（采纳策略在
   * `dsh/sessionStatus.ts` 的 `acceptSessionStatus`，控制器 `applyRunningToScope` 调用）。
   * 按肯定证据写：拿不到证据时接受外部结论（那正是修「认不出却显示成空闲」的缺口），
   * 有证据时不动手——真要收尾时 durable 的 `turn/end` 必然到，那一路才是权威。
   */
  hasOpenTurn(): boolean {
    return this.turnRunning;
  }

  /** 记下一条 durable 事件（按 seq 去重、按 seq 排序），供「加载更早」重折。 */
  private remember(event: SessionWireEvent): void {
    if (typeof event?.seq !== "number") return;
    if (this.seen.has(event.seq)) return;
    this.seen.set(event.seq, event);
  }

  /**
   * 吸收一批**更早**的历史记录，但**不结算**（不重折、不发帧）。
   *
   * 与 `settleHistory()` 配对：「到目标档」连取多页时每页只吸收，取完（或中止）再
   * 结算一次。为什么要拆——`refold()` 会把全部已见事件从头折一遍，并发一份**整份**
   * `messages/reset`；界面那侧又是一次全量重渲染（消息列表没有虚拟滚动）。逐页结算
   * 的话，连取 N 页就是 N 次全量重折 + N 次全量重渲染，跳到很靠前的轮次时要翻十几页，
   * 那个代价会直接吃掉「跨轮跳转」这个功能的可用性。单页档只有一页，拆与不拆一个样。
   *
   * @returns **新并入的事件条数**（0 = 这一页没带来新东西）。调用方（控制器）据此
   *   判断要不要接着取下一页——不能拿「首条消息 id 变没变」当判据：更早的事件常常
   *   只是**把现有的第一条助手消息补长**（它的 id 是按轮次派生的 `a:<turn>`，不会变），
   *   于是「没换首条」会被误判成「没进展」而在半轮中间停下（2026-09-14 的缺陷现场，
   *   见 `scripts/pageLoopProbe.ts`）。
   */
  absorbRecords(records: readonly SessionHistoryRecord[], hasMore: boolean): number {
    let added = 0;
    for (const record of records ?? []) {
      if (record?.type !== "event") continue;
      if (typeof record.event?.seq !== "number" || this.seen.has(record.event.seq)) continue;
      this.seen.set(record.event.seq, record.event);
      added += 1;
    }
    this.hasMore = hasMore;
    if (added > 0) this.pendingSettle = true;
    return added;
  }

  /**
   * 并入一页**只给轨迹用**的更早事件（历史分页的产物），只留下其中的表头。
   *
   * 与 `absorbRecords` 的三点不同，都是刻意的：
   * 1. 写进 `trajectoryCatalogs`（只留 `request/header` 的 `{seq, tools}`），**不碰
   *    `seen`** —— 聊天流的消息、分页锚点（`earliestSeq()`）都不动；
   * 2. **不动 `hasMore`**：页面的 `hasMore` 只说明「服务端还有更早的」，而适配器这个
   *    字段是**聊天流**的事实（「加载更早」按钮要不要出）——轨迹补完了目录，不等于
   *    聊天流也把那些消息加载进来了；
   * 3. **不置 `pendingSettle`**：没有要结算的聊天消息，下一次 `settleHistory()` 不该
   *    因为轨迹补过表头而多发一整份 `messages/reset`。
   *
   * @returns 这一页**新见到的**事件条数（含不是表头的那些；0 = 没带来新东西，回补循环
   *   据此停下）。为什么按事件数而不是表头数：一页里可能一个表头都没有，那时循环要
   *   接着往前翻，只有「这页全是见过的 seq」才说明翻到头了。
   */
  absorbTrajectoryBackfill(records: readonly SessionHistoryRecord[]): number {
    let added = 0;
    for (const record of records ?? []) {
      if (record?.type !== "event") continue;
      const seq = record.event?.seq;
      if (typeof seq !== "number") continue;
      if (this.seen.has(seq) || this.trajectoryBackfilledSeqs.has(seq)) continue;
      this.trajectoryBackfilledSeqs.add(seq);
      added += 1;
      if (record.event.type !== "request/header") continue;
      const tools = headerTools((record.event.data as { header?: unknown } | undefined)?.header);
      this.trajectoryCatalogs.set(seq, { seq, ...(tools === undefined ? {} : { tools }) });
    }
    return added;
  }

  /**
   * 结算自上次结算以来吸收的历史：重折一次，并把结果与 `hasMoreHistory` 发出去。
   *
   * 为什么是「整体重折」而不是「往前面插消息」：消息 id 是按轮次派生的
   * （`a:<turn>` / `u:<seq>`），而这个折叠过程**天然有序**——把旧事件并进集合后
   * 从头走一遍，顺序、去重、附件置顶都由同一套逻辑保证；手工做「前置插入」要
   * 重新实现一遍这些规则，且极易在边界上错位（用户消息要落在本轮助手消息之前）。
   *
   * 重折会把消息流整体换成 durable 事件的产物——**在飞叠加层（流式正文/思考、参数还在
   * 流里的工具行）不在 durable 事件里**，所以重折前后要抄送一次（见 `CarriedLiveOverlay`
   * 与 `refold`）。生成中加载更早的历史因此也是安全的：与官方 Web 端一致（它的「加载
   * 更早」只在取的那一下禁用，不看有没有在生成）。
   *
   * **重折过程不发帧**（见 `replaying`）：界面只收到「hasMoreHistory 变了」与一整份
   * `messages/reset`，于是新加载的旧轮次**一出现就是折叠好的最终态**，不会先被画成
   * 「运行中 / 展开」再收起来。
   *
   * 幂等：自上次结算以来没吸收过内容时不重折、不发 `messages/reset`（只补一帧
   * `hasMoreHistory`，与「服务端说没有了」那条路径同形）。调用方必须在发
   * `historyLoading: false` **之前**调它，界面才会「先拿到内容、再看到取完了」。
   */
  settleHistory(): void {
    const changed = this.pendingSettle;
    this.pendingSettle = false;
    if (changed) this.refold();
    // 没有新事件、但 hasMore 刚翻成 false：官方 TodoRow 会随会话快照重新求差异，
    // 这里对成功的待办行做同样的定点重算（只发真正变了的段，不触发整体重折）。
    else if (this.projectedHasMore !== this.hasMore) this.refreshTodoChanges();
    this.emit({ type: "patch", patch: { hasMoreHistory: this.hasMore } });
    if (changed) {
      this.emit({ type: "messages/reset", messages: this.messages });
      // 重折期间攒下的承认通知在这时补发（重折里落位帧被压住，见 `notifyAdmitted`）
      this.flushAdmitted();
      // 更早的历史里也有芯片：同样安排分类
      this.scheduleFileKinds();
    }
  }

  /** 吸收一页并立刻结算（单页档与既有调用点用，等价于 `absorbRecords` + `settleHistory`）。 */
  prependRecords(records: readonly SessionHistoryRecord[], hasMore: boolean): number {
    const added = this.absorbRecords(records, hasMore);
    this.settleHistory();
    return added;
  }

  /** 当前已折叠事件里最小的 seq（历史分页的 `beforeSeq`）。 */
  earliestSeq(): number | undefined {
    let min: number | undefined;
    for (const seq of this.seen.keys()) {
      if (min === undefined || seq < min) min = seq;
    }
    return min;
  }

  /** 历史分页的 `throughSeq`：来自跟随开帧的 `snapshot.cursor`。 */
  cursor(): number | undefined {
    return this.throughSeq;
  }

  /** 按 seq 顺序把已记录的事件重新折叠成消息流（清空后重放）。 */
  private refold(): void {
    // 在飞叠加层不会被折出来（它不在 durable 事件里）：先抄一份，折完挂回去
    // （见 `CarriedLiveOverlay`）。空转时这一步只是两次空遍历。
    const carried = this.captureLiveOverlay();
    const events = [...this.seen.values()].sort((left, right) => left.seq - right.seq);
    // 只清消息相关的折叠状态，**不动**粘性显示值（上下文窗口 / 速度 / 占用）：
    // 那是显示用的记忆，重折历史不该把它们抹掉
    this.messages = [];
    this.byId.clear();
    this.toolSegments.clear();
    this.ptcTrees.clear();
    this.ptcRunningRoots.clear();
    this.answeredQuestions.clear();
    this.suppressedCommands.clear();
    this.todoHistory.clear();
    this.liveSegments.clear();
    this.turnEndSeqs.clear();
    this.currentTurn = undefined;
    this.turnPart = 1;
    this.currentStep = 0;
    this.stepFirstTokenAt = undefined;
    // 起点跟着重折一起重认（重放里那条 `turn/start` 会带回来）；不清的话，翻页重折
    // 后窗口被截断、看不到本轮 `turn/start` 时，界面上会挂着上一轮的数字
    this.runStartedAt = undefined;
    this.sequence = 0;
    // 领取账本同样从头重建（它只吃 durable 事件，重放里就会走回同一个状态；
    // 留着旧窗口的集合会给新到达的消息定性）
    this.nextStepInbox = undefined;
    // 重放期间静默：中间态会被调用方随后的 `messages/reset` 整体覆盖（见 `replaying`）。
    // 两个调用方（follow 开窗快照、settleHistory）都在重放之后立刻发 reset。
    this.replaying = true;
    try {
      // **先认边界，再逐条应用**：继承切点（`session/end-seed {inherited:true}`）在日志里
      // 排在它标记的那些事件**之后**，边走边认的话，前缀里的 `subagent/catalog` 会在
      // 认出来之前就被当成自己的（见 `seedEndSeq`）。
      this.seedEndSeq = -1;
      for (const event of events) {
        if (event.type !== "session/end-seed") continue;
        if ((event.data as { inherited?: unknown } | undefined)?.inherited !== true) continue;
        if (typeof event.seq === "number") this.seedEndSeq = Math.max(this.seedEndSeq, event.seq);
      }
      for (const event of events) this.applyEvent(event);
      // 历史批次只在末尾展开一次，避免每个子事件都重建完整的清单和过线副本。
      for (const root of this.ptcTrees.keys()) this.refreshPtcRoot(root);
      this.projectedHasMore = this.hasMore;
    } finally {
      this.replaying = false;
    }
    // durable 事件折完再把**非 durable** 的交互卡补回去（见 `interactionCards`）：
    // 它们不在会话日志里，重折不出来，只能在这里按锚点复原。
    this.restoreInteractionCards();
    // 同理，非 durable 的**在飞叠加层**也要挂回去：生成中加载更早的历史正走这条路。
    this.restoreLiveOverlay(carried);
  }

  /**
   * 抄下当前的流式正文/思考与运行中的工具行（`refold` 前调用）。
   *
   * 只抄 `liveSegments` / `toolSegments` 这两张登记表指向的段落——它们正是**还没被
   * durable 接管**的那些：接管时 `reclaimLiveSegments` 会把登记摘掉（段 id 被 durable
   * 段落沿用），所以留在表里的东西在 `seen` 里必然还没有对应内容，挂回去不会重复。
   */
  private captureLiveOverlay(): CarriedLiveOverlay {
    const entries: CarriedLiveOverlay["entries"] = [];
    const streaming = new Map<string, number>();
    const carry = (
      message: MessageView,
      index: number,
      segment: Segment,
      extra: Pick<CarriedLiveOverlay["entries"][number], "live" | "tool">,
    ): void => {
      entries.push({ messageId: message.id, ts: message.ts, index, segment, ...extra });
      if (message.streaming === true) streaming.set(message.id, message.ts);
    };
    const at = (messageId: string, segmentId: string): { message: MessageView; index: number } | undefined => {
      const message = this.byId.get(messageId);
      const index = message?.segments.findIndex((segment) => segment.id === segmentId) ?? -1;
      return message && index >= 0 ? { message, index } : undefined;
    };

    for (const [key, value] of this.liveSegments) {
      const found = at(value.messageId, value.segmentId);
      if (!found) continue;
      carry(found.message, found.index, found.message.segments[found.index]!, {
        live: { key, turn: value.turn, step: value.step },
      });
    }
    for (const [callId, value] of this.toolSegments) {
      const found = at(value.messageId, value.segmentId);
      if (!found) continue;
      const segment = found.message.segments[found.index]!;
      // 只搬**还在跑**的工具行：已结算的行 durable 事件折得回来，在跑的（参数还在流里）
      // durable 里还没有，不搬就整行消失
      if (segment.kind !== "tool" || segment.tool.status !== "running") continue;
      carry(found.message, found.index, segment, { tool: { callId, turn: value.turn, step: value.step } });
    }
    entries.sort((left, right) => left.index - right.index);
    return {
      entries,
      streaming: [...streaming].map(([id, ts]) => ({ id, ts })),
      stepFirstTokenAt:
        this.stepFirstTokenAt === undefined
          ? undefined
          : { at: this.stepFirstTokenAt, step: this.liveStep },
    };
  }

  /**
   * 把 `captureLiveOverlay` 抄走的段落挂回折完的模型（`refold` 末尾调用）。
   *
   * 位置按**原来的段内下标**插回：折完的模型里 durable 段落已经就位，在飞的那几段按原位
   * 落回去，正文与工具行的相对次序就与重折前一致。durable 重放已经造出同一个段 id 的
   * （工具行的 id 恒为 `tool:<callId>`，重折会照 durable `tool/call` 重建）**留 durable
   * 那份**——否则界面上是两条同 key 的节点。
   */
  private restoreLiveOverlay(carried: CarriedLiveOverlay): void {
    // `streaming` 只会随 `entries` 一起被记下，所以要判的就是这两样
    if (!carried.entries.length && carried.stepFirstTokenAt === undefined) return;
    // 与其它重折一样**静默**：这些小动作由调用方随后发的那份整份 `messages/reset` 带出去
    const wasReplaying = this.replaying;
    this.replaying = true;
    try {
      for (const entry of carried.entries) {
        const message = this.byId.get(entry.messageId) ?? this.recreateMessage(entry.messageId, entry.ts);
        if (message.segments.some((segment) => segment.id === entry.segment.id)) continue;
        this.pushSegment(message, entry.segment, undefined, Math.min(entry.index, message.segments.length));
        if (entry.live) {
          this.liveSegments.set(entry.live.key, {
            messageId: message.id,
            segmentId: entry.segment.id,
            turn: entry.live.turn,
            step: entry.live.step,
          });
        }
        if (entry.tool) {
          const { callId, turn, step } = entry.tool;
          this.toolSegments.set(callId, { messageId: message.id, segmentId: entry.segment.id, turn, step });
        }
      }
      for (const item of carried.streaming) {
        (this.byId.get(item.id) ?? this.recreateMessage(item.id, item.ts)).streaming = true;
      }
      // 重放已经结束（replaying 只护着上面这段静默），这时才把在飞 step 的窗口基准放回去；
      // step 号对不上说明重折的时间里那一步已经换人了，宁可不恢复也不要算错窗口
      const timing = carried.stepFirstTokenAt;
      if (timing && (timing.step === undefined || timing.step === this.currentStep)) {
        this.stepFirstTokenAt = timing.at;
      }
    } finally {
      this.replaying = wasReplaying;
    }
  }

  /**
   * 按 id 补一条助手消息（`restoreLiveOverlay` 专用）。
   *
   * 需要它的情况很窄：跟随窗口从本轮的 `turn/start` **之后**开始（`maxMessages` 截断），
   * 折完的模型里于是没有这条消息。id 沿用界面侧那套 `a:<turn>[:<part>]`，所以接下来
   * `ensureAssistantMessage` 找的是同一条，不会分裂成两条。
   */
  private recreateMessage(id: string, ts: number): MessageView {
    const message: MessageView = { id, role: "assistant", ts, segments: [] };
    this.appendMessage(message);
    return message;
  }

  /**
   * 记下（或刷新）一张非 durable 的交互卡：`refold` 之后靠它把卡片补回消息流。
   *
   * 存的是一份**快照**（而不是消息里那个对象）：重折会把消息整袋换掉，届时
   * 只能靠这份副本重建。收场（答复 / 撤回）时同样走这里刷新，记录里才不会
   * 留下「已答完却又变回等待」的卡片。
   */
  private rememberInteraction(segment: Segment, messageId: string, questionCallId?: string): void {
    this.interactionCards.set(segment.id, {
      segment: { ...segment } as Segment,
      messageId,
      questionCallId: questionCallId ?? this.interactionCards.get(segment.id)?.questionCallId,
    });
  }

  /**
   * 把非 durable 的交互卡补回重折后的消息流（`refold` 末尾调用）。
   *
   * 锚点优先用卡片当初所在的那条助手消息（`a:<turn>`，重折按同一套规则重建，
   * id 一致）。锚点不在重折结果里时（卡片属于跟随窗口之外的更早一轮）**只有还在
   * 等待答复的卡**才改挂到当前轮的助手消息上——那是一张必须被看见的卡，而已经
   * 收场的记录挂错轮次只会让人误以为它发生在当前这一轮。
   *
   * 补回的**位置**一律是该消息的末尾：等答复的卡后面本来就没有内容（agent 正卡在
   * 那里，直到有人回答），已收场的记录则可能落到同一轮后续正文之后——次序上这么
   * 一点偏差，换的是「重折之后卡片一定还在」，这个取舍是有意的。
   */
  private restoreInteractionCards(): void {
    for (const entry of this.interactionCards.values()) {
      const { segment, messageId } = entry;
      // 子调用在重折末尾才挂齐。此时再核对承载者，不能用先重放的同题号旧记录摘掉新卡。
      if (segment.kind === "question") {
        const owner = this.askUserToolOwning(segment.question.items, entry.questionCallId);
        if (owner?.tool.question) {
          this.interactionCards.delete(segment.id);
          continue;
        }
        if (owner) entry.questionCallId = owner.tool.id;
      }
      const waiting = isWaitingInteraction(segment);
      const target = this.byId.get(messageId) ?? (waiting ? this.ensureAssistantMessage(Date.now()) : undefined);
      if (!target) continue;
      if (target.segments.some((existing) => existing.id === segment.id)) continue;
      const restored = { ...segment } as Segment;
      this.pushSegment(target, restored);
    }
  }

  // ---------- durable 事件 ----------

  applyEvent(event: SessionWireEvent): void {
    // 替换式的表层事件是模型视图，不是人类转写
    if (event.surfaceOp && typeof event.surfaceOp === "object") return;

    const data = (event.data ?? {}) as Record<string, any>;

    // 轮号归位：首帧（`session/follow` 只带最近 N 条）**可能从一轮中间开始**——那时
    // 还没有 `turn/start`，`currentTurn` 是 undefined，于是这一轮的内容会被挂到凭空
    // 建出来的 `a:0` 上（`ensureAssistantMessage` 的 `currentTurn ?? 0` 兜底）。用户
    // 往上翻、加载更早的历史之后整体重折，这些内容归并回真正的 `a:N`——界面上就是
    // 「同一轮先显示成两条消息（一条带本轮改动/交付、一条带改动文件卡片），加载全
    // 历史后又少了一条」（用户 2026-09-21 报告的乱象）。
    //
    // `assistant/message`、`step/*`、`tool/*`、`system/message` 这些事件都自带
    // 数字 `turn`（真实日志实测），拿它把轮号补上即可。只在**当前轮号未知**时归位：
    // 正常顺序里 `turn/start` 先到、这条分支不参与，也避免「属于上一轮但迟到」的事件
    // 把轮号拉回去（那会把后续内容挂错轮）。
    //
    // `a:0` 本身仍然保留：`command/run`、注入这类**轮前**事件不带 `turn`（或 turn 为
    // 0），它们拼出来的幻影轮是 turnRail 的既有语义（见 `webview/turnRail.ts`）。
    if (this.currentTurn === undefined && typeof data.turn === "number") {
      this.currentTurn = data.turn;
      this.turnPart = 1;
    }

    switch (event.type) {
      case "turn/start": {
        // 新轮次：显示分段归位。轮号没变时（同轮重复事件）不动分段。
        if (data.turn !== this.currentTurn) {
          this.turnPart = 1;
          this.answeredQuestions.clear();
        }
        this.currentTurn = typeof data.turn === "number" ? data.turn : this.currentTurn;
        this.currentStep = 0;
        // TTFT 的基准：本 step 从这里开始算（官方 timing.stepStartTime 同义）
        this.stepStartedAt = event.time;
        this.stepFirstTokenAt = undefined;
        const message = this.ensureAssistantMessage(event.time);
        message.streaming = true;
        this.turnRunning = true;
        this.runStartedAt = event.time;
        this.sawTurnBoundary = true;
        this.emit({ type: "patch", patch: { running: true, runStartedAt: event.time } });
        this.emit({ type: "message/upsert", message: { ...message } });
        break;
      }

      case "turn/end": {
        // 记下这一轮的结束 seq：它是分支唯一合法的锚点（见 turnEndSeqs 注释）
        if (typeof data.turn === "number") this.turnEndSeqs.set(data.turn, event.seq);
        // 窗口里有轮次边界了：`turnRunning` 此刻的 false 从此是**结论**（见字段注释）
        this.sawTurnBoundary = true;
        // 该轮的**每一段**都要收尾：插话切分后同轮可能有多条助手消息，
        // 残留的 streaming 标记会让思考鲸鱼一直发蓝光
        const endTurn = typeof data.turn === "number" ? data.turn : this.currentTurn ?? 0;
        for (let part = 1; part <= this.turnPart; part++) {
          const partMessage = this.byId.get(this.assistantIdFor(endTurn, part));
          if (!partMessage) continue;
          partMessage.streaming = false;
          // 轮尾时钟读的是这个（`MessageView.endedAt`）：轮次收场即「答完」。
          // 被插话切断的段在插话那一刻已经记过，不覆盖——那一段确实早就答完了。
          partMessage.endedAt ??= event.time;
          if (this.settleStreaming(partMessage)) {
            this.emit({ type: "message/upsert", message: { ...partMessage } });
          }
        }
        const message = this.ensureAssistantMessage(event.time);
        message.streaming = false;
        // 轮尾「用时 X」胶囊的数据：总用时 = 本轮结束时刻 − 本段开始时刻
        // （官方 `runMs = turn.end.time - turn.start.time` 同口径）；
        // 速度与 TTFT 取自本轮的累加器（见 turnMetrics）。
        const metrics = this.turnMetrics.get(message.id);
        const decodeSeconds = metrics ? metrics.decodeMs / 1000 : 0;
        message.turnStats = {
          ranForMs: Math.max(0, event.time - message.ts),
          ...(metrics && decodeSeconds > 0 && metrics.decodeTokens > 0
            ? { tokensPerSecond: metrics.decodeTokens / decodeSeconds }
            : {}),
          ...(metrics?.ttftMs !== undefined ? { ttftMs: metrics.ttftMs } : {}),
        };
        const reason = data.reason as { kind?: string; error?: { message?: string } } | undefined;
        if (reason?.kind === "error") {
          // 认证诊断可能含凭据片段，聊天与轨迹都必须在进入视图状态前过滤。
          const failure = displayFailure(reason.error);
          if (failure.code === "AUTH") message.error = "@turnAuthFailed";
          else if (failure.code === "ACCOUNT_TOKEN_INVALID") message.error = "@turnAccountTokenInvalid";
          else message.error = typeof reason.error?.message === "string" ? failure.message : "@turnFailed";
        } else if (reason?.kind === "aborted") {
          this.pushSegment(message, {
            kind: "notice",
            id: `n${event.seq}`,
            level: "warn",
            text: "@stopped",
          });
        } else if (reason?.kind === "max-tokens") {
          // 达到输出上限是**正常收场**，不是错误——但用户必须知道回答被截断了，
          // 否则会以为模型说完了。官方在这里建 `turn-max-tokens` 节点。
          this.pushSegment(message, {
            kind: "notice",
            id: `n${event.seq}`,
            level: "warn",
            text: "@maxTokens",
          });
        }
        // 本轮关闭 ⇒ 为所有**仍未结算**的工具调用合成一个中断结果。
        //
        // 这一步**不按收场原因分支**，与官方一致：官方在视图投影时只看
        // 「step/turn 是否已关闭」（`interruption(context)`），不关心是
        // aborted / error / completed。原因是同一件事：一轮关掉之后，那些调用
        // 不会再有 `tool/result` 了，不合成它们就永远停在「运行中」，
        // 看起来像任务卡死（docs/design-messages.md）。
        // 「正常完成但调用没收尾」在真实会话里确实会出现（结果被截断、连接抖动）。
        this.synthesizeInterrupted(event.time);
        this.emit({ type: "message/upsert", message: { ...message } });
        this.turnRunning = false;
        this.runStartedAt = undefined;
        this.emit({ type: "patch", patch: { running: false, runStartedAt: null } });
        // 这一轮收场了：把「领走了却没落盘」的那些提交定性（见 settleLostSubmissions）
        this.settleLostSubmissions(event.seq);
        // 轮次结束 = 文件都落盘了：重新分类，让当前存在性（删除线）跟上
        this.scheduleFileKinds();
        break;
      }

      case "step/start":
        this.currentStep = typeof data.step === "number" ? data.step : 0;
        this.stepFirstTokenAt = undefined;
        this.stepStartedAt = event.time;
        break;

      case "step/end": {
        // 官方 projectBlock 按所属步骤中断未结算的后代。缺失边界不能猜成当前步骤。
        const { turn, step } = data;
        if (!Number.isSafeInteger(turn) || !Number.isSafeInteger(step)) break;
        const touched = this.interruptPtcSubcalls(event.time, { turn, step });
        // 重折时所有树统一在末尾挂接。
        if (!this.replaying) for (const id of touched) this.refreshPtcRoot(id);
        break;
      }

      /**
       * inbox 队列簿记：插入 / 编辑 / 领取 / 取消。
       *
       * 聊天流里**不出节点**（官方也不出），但它是「下一条人发消息算不算插话」的唯一
       * 依据：官方 `inbox-next-step` 那台状态机逐字 vendor 在
       * `src/vendor/ui-trajectory/inbox-state.ts`，口径与换算见 `dsh/inboxClaim.ts`。
       */
      case "agent/inbox/spliced": {
        // 提交回执：**先按领取 / 取消平移已有位次，再记这一帧新入队的那几条**（官方的次序：
        // 同一帧里既删又插时，插入项的位次才落在 `start` 上）。取消是「这条待发消息被有意
        // 丢掉」，当场交出去；领取只把位次置空，落没落盘要等 `turn/end` / `request/context`。
        const splice = inboxSpliceOf(data);
        if (splice) {
          for (const rpcId of noteInboxSplice(this.submissions, splice, event.seq)) {
            this.onSubmissionLost?.(rpcId, "canceled");
          }
          noteInboxInserted(this.submissions, splice, event.seq, this.acceptsSubmission);
        }
        this.nextStepInbox = applyNextStepSplice(this.nextStepInbox, data);
        break;
      }

      case "user/message": {
        const message = data as WireMessage;
        const kind = message?.source?.kind;
        // 对话引用（`@[标题](dsh-session:…)`）在落盘事件里**只剩折叠后的 `@标题`**：
        // 服务端在消息进入模型前把它换成被引用会话的快照，顺手把落盘正文里的 token
        // 折成可读标题（`dsh-session-reference` 的 `parseSessionReferenceText` 在
        // `agent/pre-step` 里跑，`agent-loop` 随后把这份 decision 原样追加成 durable 事件），
        // **会话 id 只在紧随其后的召回事件里**（见下面 `attachSessionRefs`）。
        //
        // 这里曾经以为 durable 里仍是原始 token（`prepareDirectMessages` 只给模型一份副本），
        // 于是把 id 的来路整个押在那份 token 上：实际落盘的是 `@标题`，界面按形状把它当成
        // 「文件引用」——用户 2026-10-10 报的「@ 引用会话发出去之后被识别为文件链接」就是它。
        const text = blocksToText(message?.content);
        if (kind === "user") {
          const rpcId = (message?.source as { rpcId?: unknown } | undefined)?.rpcId;
          const admitted = typeof rpcId === "string" && rpcId ? rpcId : undefined;
          // 回执的收场交给 `notifyAdmitted`：它要按 `inbox` 水位决定是否延迟收显。
          // 即便延迟，回执也会被标成 `admitted`，同一批重放里后面的 `request/context`
          // 不会把它误判成「领走了却没落盘」（见 `takeLostSubmissions`）。
          /**
           * 承认事实交给控制器的时机是**这条落位并发帧之后**（本分支末尾），不是之前。
           *
           * 收回乐观回显与「durable 行出现在消息流里」是同一件事的两半：先收回后落位，
           * 中间会有一帧两边都不在（界面表现为那条消息闪一下再回来，用户 2026-09-25 报的）。
           * 反过来的次序配合界面的 rpcId 去重，任何一帧都至少有一行在，且行身份不变。
           */
          const notifyAdmitted = (): void => {
            this.notifyAdmitted({ ...(admitted ? { rpcId: admitted } : {}), text });
          };
          // 非文本块（图片 / 文件）**不能丢**：此前的 `if (!text) break;` 会
          // 让「纯图片用户消息」整条不渲染——用户发了张图，界面上什么都没有
          // （docs/design-messages.md）。
          // 图片字节顺手**借乐观回显那一份**（同一次提交，本地已有 dataUrl）：
          // 不借的话 durable 行会先从缩略图退回文件名芯片、等 `hydrateUserMedia`
          // 回来再变成缩略图——同一条消息在交接时闪两下。
          const echoAttachments = admitted ? this.resolveEchoAttachments?.(admitted) : undefined;
          const media = userMedia(message?.content, echoAttachments, this.originalPathFor);
          if (!text && media.length === 0) {
            notifyAdmitted();
            break;
          }
          const view: MessageView = {
            id: `u:${event.seq}`,
            role: "user",
            ts: event.time,
            text,
            segments: [],
            ...(admitted ? { rpcId: admitted } : {}),
            ...(media.length ? { attachments: media } : {}),
          };
          // 用户消息的落位分三种情形（服务端实测见 queueLogInspect/queue-order 探针）：
          //
          // 1. **本轮提问迟到**：turn/start 已把本轮助手消息建出来（流式正文甚至
          //    已经在跑了），提问才落盘。插到本轮助手消息之前（这一轮的顶部）。
          // 2. **运行中插话**：服务端把运行中提交的消息（队列自动派发、运行中
          //    发送）经 agent/inbox **splice 进还在跑的同一轮**——轮次不结束。
          //    这时追加到末尾并把该轮**切到下一段**（`turnPart+1`，前提见下面的
          //    `cutTurn`）：后续生成进 `a:N:2`（新段在插话下方），而不是继续压在
          //    插话上方——那正是「生成内容在用户消息上方继续生成」的根源。
          // 3. **轮间正常到达**（当前轮已结束、新一轮未开始）：currentTurn 还停在
          //    上一轮，走追加分支即可，随后 turn/start 会把分段归位。
          //
          // **2 与 1/3 的分界只能问 inbox 账本**（`dsh/inboxClaim.ts`）：命中 next-step
          // 的本次领取就是插话。这里曾经用「紧邻助手消息的前一条是用户消息」猜——子代理 /
          // 队列驱动的会话里一轮常常**没有人发消息开启**（`agent-message`、
          // `subagent-settled`、队列派发都能开一轮），那个前提不成立，插话于是被当成
          // 「迟到的提问」插到本轮顶部（用户 2026-10-11 报的「用户消息发送错位」）。
          const steering = claimedByNextStep(this.nextStepInbox, message?.id);
          // 界面据此区分「开启新交互段的普通输入」与「不取消延后折叠的插话」。
          if (steering) view.steering = true;
          const assistant = this.currentAssistantMessage();
          const index = assistant ? this.messages.indexOf(assistant) : -1;
          /** 紧邻本轮助手消息的前一条已经是用户消息 ⇒ 本轮早开过口（旧服务端没有 splice 帧时的兜底）。 */
          const promptAlreadyPlaced = index > 0 && this.messages[index - 1].role === "user";
          /**
           * 插话要切段，前提是这一段**已经产出过内容**——切段正是为了把插话**之前**的
           * 生成留在上面。空壳（`turn/start` 刚建出来、模型还没吐任何东西）没有要留在
           * 上面的东西，切了反而在气泡上方留一条只有时刻的空行（真实日志里约六分之一的
           * 插话落在这个形态上）；直接插到它前面，后续生成仍进同一段——与官方「按事件
           * 顺序铺节点」的读法一致（那里不会凭空多出一个空节点）。
           */
          const cutTurn = steering && (assistant?.segments.length ?? 0) > 0;
          if (this.byId.has(view.id)) {
            // 重连/重放时同一条事件可能再来一次：行没重画，但「已承认」的事实照样要交出去
            notifyAdmitted();
            break;
          }
          const insertBeforeAssistant = assistant !== undefined && index >= 0
            && (steering ? !cutTurn : !promptAlreadyPlaced);
          if (insertBeforeAssistant) {
            this.messages.splice(index, 0, view);
            this.byId.set(view.id, view);
            this.emit({ type: "messages/reset", messages: this.messages });
          } else {
            this.appendMessage(view);
            // 插话切分：这一轮还有后续生成就让它进下一段（插话下方）。
            // currentTurn 未定（首轮之前）没有「本轮」可言，不切。
            if (assistant) {
              // 被切断的这段到此答完：轮尾时钟读 `endedAt`，不记它就永远停在本轮
              // 开始时刻（长回答下两者能差几十分钟）。轮次已经收过尾的不覆盖
              // （轮间正常到达也走这条分支，那条消息早有自己的收尾时刻）。
              // 单发一帧是为了让这个时刻**一定**到界面：轮次收尾那条路只在
              // 段落流式标记变化时才 upsert，这里记下的时刻不能指望它捎带。
              if (assistant.endedAt === undefined) {
                assistant.endedAt = event.time;
                this.emit({ type: "message/upsert", message: { ...assistant } });
              }
              this.turnPart += 1;
            }
          }
          // 图是真图：句柄换字节是异步的，视图先落地再补（见 hydrateUserMedia）
          this.hydrateUserMedia(view);
          // 落位帧已发出，这才收回乐观回显（见上面 `notifyAdmitted` 的注释）
          notifyAdmitted();
          break;
        }
        // 其余来源（system prompt / agent instructions / goal / skill / 插件注入）
        // 不是用户说的话，但确实进了模型上下文——作为「自动载入」节点显示出来，
        // 否则用户完全看不到模型被喂了什么。
        //
        // 跨会话引用的召回（`kind: "session-reference"`）在此之前先把引用的会话挂到
        // **紧邻在前的**那条用户消息上：正文里那些 `@标题` 的 id 只有这里能拿到。
        this.attachSessionRefs(event, message?.source);
        this.pushInjected(event, message?.content, message?.source);
        break;
      }

      case "system/message": {
        const message = data.message as WireMessage | undefined;
        this.pushInjected(event, message?.content, message?.source);
        break;
      }

      case "assistant/message": {
        this.applyAssistantMessage(event, data);
        break;
      }

      case "tool/call": {
        const callId = String(data.callId ?? "");
        if (!callId) break;
        const name = String(data.name ?? "tool");
        const argsRaw = typeof data.arguments === "string" ? data.arguments : JSON.stringify(data.arguments ?? {});
        const parentCallId = typeof data.parentCallId === "string" ? data.parentCallId : undefined;
        // 待办基线取调用起点之前最近一条 `todo/write`；必须在 upsert 之前登记，之后
        // 到来的本次 `todo/write` 才不会被当成自己的「上一次」。
        if (name === "todo_write") this.todoHistory.recordCall(callId, event.seq);
        this.upsertToolCall(event.time, callId, name, argsRaw, undefined, parentCallId);
        // 历史窗口可能缺少 step/start，流式占位也可能早于正式调用。以调用坐标为准。
        const entry = this.toolSegments.get(callId);
        if (entry && !parentCallId) {
          if (Number.isSafeInteger(data.turn)) entry.turn = data.turn;
          if (Number.isSafeInteger(data.step)) entry.step = data.step;
        }
        break;
      }

      case "tool/ptc-dispatch-start":
      case "tool/ptc-dispatch": {
        this.applyPtcDispatch(event, data);
        break;
      }

      case "tool/result": {
        const message = data.message as WireMessage | undefined;
        const callId = String(message?.source?.callId ?? message?.toolCallId ?? "");
        // 内容块与失败标记：内容块直接挂在消息上（新格式）。
        // 不能只把整段拍成文本——`read_image` 的 image 块拍成文本就没了（见 settleTool）。
        const parts = toolResultParts(message);
        const text = blocksToText(parts.content);
        const isError = Boolean(data.error) || parts.isError;
        // 失败码（`data.error = {name, code, reason?}`）单独带下去：`ask_user_question`
        // 的「已取消 / 已中断」记录只能靠它认（官方 `AskQuestionRow` 同口径）。
        const errorCode =
          typeof (data.error as { code?: unknown } | undefined)?.code === "string"
            ? (data.error as { code: string }).code
            : undefined;
        const errorName =
          typeof (data.error as { name?: unknown } | undefined)?.name === "string"
            ? (data.error as { name: string }).name
            : undefined;
        // 窗口外只有 tool/result 的根也按结果所在步骤登记，步骤收尾才能命中它的子调用。
        const coordinates: StepCoordinates = {};
        if (Number.isSafeInteger(data.turn)) coordinates.turn = data.turn;
        if (Number.isSafeInteger(data.step)) coordinates.step = data.step;
        this.finishToolCall(
          event.time, callId, text, isError, event.seq, data.meta, parts.content, errorCode, coordinates, errorName,
        );
        break;
      }

      /**
       * 审批的审计对（`dsh-user-approval`）：`asked` 记 id↔callId，
       * `decided` 带上四个收场值之一（`allowed-once` / `rejected` / `cancelled` /
       * `unavailable`）。审批卡的收场靠它——**另一个窗口**答的审批，本窗口只会从
       * 会话日志知道结果（那条 waterfall 是别人答的）。
       *
       * 四个值在这里是同一件事：这次审批结束了，卡片摘掉（见 `dropApprovalCard`）。
       */
      case "approval/asked": {
        const id = String(data.id ?? "");
        if (!id) break;
        this.approvalCallIds.set(id, typeof data.callId === "string" ? data.callId : undefined);
        break;
      }

      case "approval/decided": {
        const id = String(data.id ?? "");
        const callId = this.approvalCallIds.get(id);
        this.approvalCallIds.delete(id);
        this.dropApprovalByCallId(callId);
        break;
      }

      case "session/title": {
        const title = typeof data.title === "string" ? data.title : undefined;
        if (title && this.managesSessionTitle) {
          this.emit({ type: "patch", patch: { session: this.sessionWithTitle(title) } });
        }
        break;
      }

      /**
       * 分叉种子的末尾（继承前缀的边界）。**不出节点**，只记下这条边界：
       * 分叉会话的日志前缀是源会话的，那些 `subagent/catalog` 不属于本会话
       * （判据与服务端 `subagentCatalog` 投影的 `event.seq < inheritedEventCount` 同口径）。
       *
       * 只有 `data.inherited === true` 的那条是继承切点：本地写种子（例如子代理会话）
       * 也带一条 `session/end-seed {}`，那是它**自己的**种子末尾，不能拿来排除任何事实。
       * 取最大 seq：分叉的前缀里可能已经带着祖先的同类标记（见 `session/index.ts` 的构造注释）。
       */
      case "session/end-seed": {
        if (data.inherited !== true) break;
        if (typeof event.seq === "number") this.seedEndSeq = Math.max(this.seedEndSeq, event.seq);
        break;
      }

      /**
       * 子代理建立事实 → **注册进目录**（父会话写的 durable 事实，直播与重放都会到）。
       *
       * 与 `SubagentView` 的另两种来源区分清楚：这里只有 `{childId, mode, label?}`，
       * **没有 `activity`**——状态由 `api-session/status` 中继与 RPC 给。继承前缀里的
       * 事实整批忽略（见 `seedEndSeq`）。
       */
      case "subagent/catalog": {
        if (typeof event.seq === "number" && event.seq <= this.seedEndSeq) break;
        const entry = subagentFromCatalogEvent(data);
        if (entry) this.onSubagentEstablished?.(entry);
        break;
      }

      /**
       * 自身的子代理描述符（`subagent/descriptor`，只落日志、不进模型历史）→ **只读
       * label / mode，不出节点**。官方目录行的显示名就是描述符 label（continuable
       * 必带）；provider 不把 label 放进父目录条目时，这里是本会话显示名的权威来源
       * （2026-09-24：切换列表显示 uuid 的现场）。
       */
      case "subagent/descriptor": {
        const version = typeof data.version === "number" ? data.version : undefined;
        const mode = data.mode === "continuable" ? "continuable" : "one-shot";
        const label = typeof data.label === "string" && data.label ? data.label : undefined;
        if (version === undefined || version < 1) break; // 认不出的格式不猜
        this.selfDescriptor = { mode, ...(label ? { label } : {}) };
        break;
      }

      case "todo/write": {
        // 先记 durable 快照，再发进度帧：历史索引只看事件，不依赖结果是否成功或界面是否在线。
        this.todoHistory.recordWrite(event.seq, data.todos);
        const todos = Array.isArray(data.todos) ? data.todos : [];
        const view: TodoView[] = todos.map((todo: any, index: number) => ({
          id: String(todo?.id ?? index),
          content: String(todo?.content ?? todo?.text ?? ""),
          status: todo?.status === "completed" ? "completed" : todo?.status === "in_progress" ? "in_progress" : "pending",
        }));
        this.emit({ type: "todos", todos: view });
        break;
      }

      case "plan/mode":
        this.emit({ type: "patch", patch: { planMode: Boolean(data.active) } });
        break;

      case "permission/preset":
        if (typeof data.preset === "string") this.emit({ type: "patch", patch: { permission: data.preset } });
        break;

      case "sandbox/mode":
        if (typeof data.mode === "string") this.emit({ type: "patch", patch: { permission: data.mode } });
        break;

      case "request/context": {
        // 当前轮次生效的上下文窗口：占用条显示百分比、hover 明细。
        // 同步刷新 contextOccupancy（dsh web 客户端 `context-occupancy` 投影等价物）。
        const cw = typeof data.contextWindow === "number" ? data.contextWindow : undefined;
        const modelId = typeof data.model === "string" ? data.model : undefined;
        if (cw && modelId) {
          this.contextWindow = { tokens: cw, model: modelId };
          this.refreshOccupancy();
          this.emit({ type: "patch", patch: { contextWindow: this.contextWindow } });
        }
        // 请求上下文在这条流里排在 `user/message` **之后**：正常提交到这里回执早清了，
        // 还留着的就是没落盘的那些（第二个收网点，见 settleLostSubmissions）
        this.settleLostSubmissions(event.seq);
        break;
      }

      case "model/selection": {
        if (typeof data.provider === "string" && typeof data.model === "string") {
          this.emit({
            type: "patch",
            patch: {
              model: {
                provider: data.provider,
                model: data.model,
                label: String(data.model),
                ...(typeof data.reasoningEffort === "string" ? { reasoningEffort: data.reasoningEffort } : {}),
              } satisfies ModelSelectionView,
            },
          });
        }
        break;
      }

      case "deliverables/presented": {
        const files = Array.isArray(data.files) ? data.files : [];
        const message = this.currentAssistantMessage() ?? this.ensureAssistantMessage(event.time);
        // 同一轮可以多次 `present`：累积而不是覆盖，否则后一次申报会把前面那批
        // 文件从交付行上抹掉。同一路径重复申报时两条都留着，展示层按路径取最后
        // 一次（见 `webview/turnFiles.ts` 的 `deliverablesForClosing`，与官方
        // `presentedForClosing` 同口径）。实时事件与整份快照重折走同一条
        // `applyEvent`，因此重放得到同样的顺序。
        const presented: DeliverableView[] = [];
        for (const file of files) {
          if (typeof file?.path !== "string" || file.path.trim() === "") continue;
          presented.push({
            path: file.path,
            description: typeof file.description === "string" ? file.description : undefined,
          });
        }
        if (presented.length > 0) {
          message.deliverables = [...(message.deliverables ?? []), ...presented];
          this.emit({ type: "message/upsert", message: { ...message } });
          // 申报的路径同样要分类（交付行与改动行共用一套记号）
          this.scheduleFileKinds();
        }
        break;
      }

      case "command/run": {
        this.upsertCommandRun(event, data);
        break;
      }

      case "command/done": {
        this.finishCommandRun(event, data);
        break;
      }

      case "llm/retry": {
        // 模型请求失败正在重试。官方 web 端渲染重试提示（「正在重试 2/5…」）。
        // 此前这个类型在 `SILENT_EVENT_TYPES` 里**完全静默**，于是模型卡住重试时
        // 界面上毫无迹象——用户只看到「生成中…」不动，以为程序挂了。
        //
        // 它是一条**非表层**的日志事件（`surfaceOp` 不带 append），所以渲染它不
        // 违反「人类转写只取 append 来源」的契约：重试是系统状态，不是模型说的话。
        const retry = data as {
          retry?: unknown;
          maxRetries?: unknown;
          delayMs?: unknown;
          provider?: unknown;
        };
        const attempt = typeof retry.retry === "number" ? retry.retry : undefined;
        const max = typeof retry.maxRetries === "number" ? retry.maxRetries : undefined;
        if (attempt !== undefined) {
          this.setRetryNotice(
            event,
            max === undefined ? `@llmRetryAlways:${attempt}` : `@llmRetry:${attempt}:${max}`,
          );
        }
        break;
      }

      case "llm/retry-started": {
        // 重试等待结束、下一条请求即将发出：把「正在重试」的提示收掉，
        // 否则它会一直挂在那里，看起来像卡在重试里出不来
        this.clearRetryNotice();
        break;
      }

      case "workspace/changes": {
        // 本轮改动文件的**卡片坐标**（官方 `deliverables` 定义里的 `role: 'update'`）：
        // 事件只有轮号，清单与逐文件对比留在 Host 内存里按 seq 提供（见
        // `MessageView.changes` 与 `dsh/changes.ts`）。同一轮**后来的宣告替代先前的**，
        // 所以这里覆盖字段、不追加节点——追加会在一轮里堆出好几张卡片。
        //
        // 挂到**该轮最后一段**助手消息上（插话会把一轮切成多段）：卡片属于这一轮，
        // 不属于被插话中断的那一段。
        const turn = typeof data.turn === "number" ? data.turn : this.currentTurn;
        if (turn !== undefined) {
          const message = this.messageForTurn(turn) ?? this.createMessageForTurn(turn, event.time);
          message.changes = { turn, seq: event.seq };
          this.emit({ type: "message/upsert", message: { ...message } });
        }
        // `turn` 缺失或不是数字：这条宣告定位不到轮次，直接跳过——挂到当前轮上
        // 会在界面上把「别的轮改了什么」说成这一轮改的，比少一张卡片更难排查。
        break;
      }

      case "compaction/summary": {
        const message = this.ensureAssistantMessage(event.time);
        this.pushSegment(message, {
          kind: "notice",
          id: `n${event.seq}`,
          level: "info",
          text: "@compacted",
        });
        this.emit({ type: "message/upsert", message: { ...message } });
        break;
      }

      default: {
        // 未知事件：有 ignorable 才允许安全跳过，否则明确提示（协议要求）。
        // 「未知」= 本客户端与 dsh 词汇表都不认识；已知但有意不渲染的类型
        // （SILENT_EVENT_TYPES）不算，否则簿记事件会把告警刷成噪音。
        if (!isKnownEventType(event.type)) {
          // 日志**先于**告警且不受重放静默影响：通知会进队列（确认之后仍能在通知历史里
          // 回看），日志那一份则是可追溯的诊断细节（含事件数据摘要），两者都要有
          this.noteUnknownEvent(event);
          if (!event.ignorable) this.reportUnknownEvent(event);
        }
        break;
      }
    }
  }

  /**
   * 把一条未知事件记进宿主日志（每种类型只记首见的一条，见 `notedUnknownTypes`）。
   *
   * 与告警分开是有意的：`ignorable` 的未知事件会被安全跳过、界面上**没有任何提示**，
   * 但它同样是「内核冒出了新词汇」的证据——排查时最需要的那种线索，只是不该打扰用户。
   */
  private noteUnknownEvent(event: SessionWireEvent): void {
    const log = this.log;
    if (!log || this.notedUnknownTypes.has(event.type)) return;
    this.notedUnknownTypes.add(event.type);
    const verdict = event.ignorable
      ? "已按 ignorable 静默跳过"
      : "已跳过其内容并向用户提示";
    log(
      `未知会话事件 type=${event.type} seq=${event.seq} ${verdict} data=${summarizeEventData(event.data ?? {})}`,
    );
  }

  /**
   * 把「遇到一条不认识的事件」交给控制器（→ 通知队列）。
   *
   * **重放期间静默**：与 `emit` 同一口径。历史重放（follow 开帧、重连、翻更早的一页）
   * 会把老事件再走一遍，那不是新的实际发生（见 `docs/design-notifications.md`）；
   * 日志那一条仍然照记（`noteUnknownEvent` 不受这里影响）。
   */
  private reportUnknownEvent(event: SessionWireEvent): void {
    if (this.replaying) return;
    this.onUnknownEvent?.({
      type: event.type,
      ...(typeof event.seq === "number" ? { seq: event.seq } : {}),
    });
  }

  private applyAssistantMessage(event: SessionWireEvent, data: Record<string, any>): void {
    const turn = typeof data.turn === "number" ? data.turn : this.currentTurn ?? 0;
    const step = typeof data.step === "number" ? data.step : this.currentStep;
    const message = this.ensureAssistantMessage(event.time);
    const wire = data.message as WireMessage | undefined;

    /**
     * 本 step 的流式叠加层：**能就地接管的就地接管**，而不是「先删叠加层、再推一条
     * 新 id 的 durable 段」。
     *
     * 段 id 就是界面上那条节点的 React key。换 id = 组件重挂：用户手动展开的节点会
     * 自己收回去，盒子里的滚动位置与正在划的选区也一起丢——用户 2026-09-21 报的
     * 「思考节点生成中展开、跑完自己缩回去」正是它（工具行没这个毛病：它的段 id 恒为
     * `tool:<callId>`，从流式到结算都不变，所以看起来像两类节点行为不同）。
     *
     * 跨消息段的叠加层（运行中插话把轮切开后叠加层留在旧段里）**不**就地接管：
     * 那样 durable 内容会留在旧段、跑到插话上方去，分派见 `reclaimLiveSegments`。
     */
    const reclaimed = this.reclaimLiveSegments(turn, step, message);

    /**
     * durable 的思考/正文插在**本 step 最早的工具行之前**，而不是追加到末尾。
     *
     * 为什么：模型是**边说边吐工具调用**的——`tool-call-delta` 流式帧会先把那个
     * 工具行建出来（`upsertToolCall`），该 step 的 durable `assistant/message`
     * （思考/正文）随后才到。追加会把思考/正文排到自己那个 step 的工具行**后面**：
     * 界面上就是「编辑 → 思考 → 编辑…」这种错位（用户 2026-09-14 报的），
     * 而官方按内容块顺序渲染——工具调用在内容里永远排在思考/正文之后。
     *
     * 锚点只认**同一个 step** 的工具行：跨 step 找会把上一步的工具行也当锚点，
     * 把后面的思考插到前面去。找不到（没有流式帧：重放、中途加入、无 tool-call-delta）
     * 就追加——那条路径的顺序本来就是对的。
     */
    let at = message.segments.findIndex((segment) => segment.kind === "tool" && segment.step === step);
    if (at < 0) at = message.segments.length;

    const content: readonly unknown[] = Array.isArray(wire?.content) ? wire.content : [];
    const readingMessageId = typeof wire?.id === "string" && wire.id.trim() ? wire.id : undefined;
    for (const value of content) {
      if (!isRecord(value)) continue;
      const block = value;
      if (block.type === "text" || block.type === "reasoning") {
        /**
         * **空白的正文 / 思考块什么都不画**。
         *
         * 真实日志里就有：`{"type":"reasoning","text":""}`。这类块不是废料，它是**推理
         * 签名的载体**——服务端只回 `signature_delta`、一个字的思考正文都没有时
         * （`llm-deepseek` 的 `translate` 用例：`preserves signature-only thinking`），
         * harness 仍然保留这个空文本块，签名记在 `message.source.replayState` 里，
         * 下一轮请求要原样回传。界面上它没有任何可显示的内容。
         *
         * 官方对这两类块的可见性判据就是 `text.trim() !== ''`：空白即不可见，既不画行、
         * 也不计进「这条消息有没有可见内容」（官方 ui-chat 的 `blockIsVisible` /
         * `hasAssistantReplyContent`）。
         *
         * 别让它落进下面的未知块分支：那不是「认不出的块」，只是空的。落下去界面上就会
         * 多出成百条「未知内容块 · reasoning」，而官方一条都不显示（实测 456 份日志里
         * 407 个空思考块 + 21 个空正文块；某个会话单是空思考块就 256 条，全部带非空签名）。
         */
        if (typeof block.text !== "string" || !block.text.trim()) continue;
        // 有叠加层就地接管（段 id 不动，界面组件不重挂）；没有（重放、没开流式）
        // 才另推一条 durable 段。内容取**原文**，不用判空用的 trim 结果。
        const live = block.type === "text" ? reclaimed.text.shift() : reclaimed.thinking.shift();
        if (live) adoptDurableText(live, block.text, step, readingMessageId);
        else if (block.type === "text") {
          this.pushSegment(
            message,
            { kind: "text", id: `t${event.seq}:${this.sequence++}`, text: block.text,
              ...(readingMessageId === undefined ? {} : { readingMessageId }) },
            step,
            at++,
          );
        } else {
          this.pushSegment(
            message,
            { kind: "thinking", id: `r${event.seq}:${this.sequence++}`, text: block.text },
            step,
            at++,
          );
        }
      } else if (block.type === "image") {
        // 助手消息里的图片块：此前整块被丢掉，用户看不到模型给的图。
        // 句柄要换字节（一次 RPC），所以先挂一个空段、拿到 data URL 再补发。
        this.pushAssistantImages(message, event.seq, imageAttachments([block]), step, at++);
      }
      // `tool-call` 块**故意不在这里渲染**：它有自己的分支；
      // `tool/call`、`tool/result` 事件，已经折成工具行了，再画一遍就是重复
      // （官方渲染链对 `tool-call` 也是 `break`）。
      // 其余认不出的块走官方的 default 分支：留一条 JSON 记录，**不静默丢弃**
      // （`file` 块也在其中——官方同样没给它专属分支）。
      else if (block.type !== "tool-call") {
        this.pushSegment(
          message,
          {
            kind: "unknown",
            id: `u${event.seq}:${this.sequence++}`,
            type: typeof block.type === "string" ? block.type : "unknown",
            json: boundedJson(block),
          },
          step,
        );
      }
    }

    // durable 内容没接管的叠加层（对应块是空白被跳过、或块数比叠加层少）：摘掉——
    // 它已经不会再更新，留着就是一条永远停在半截的节点。不补帧，下面整条 upsert 带走。
    this.dropReclaimed(message, reclaimed);

    // decode 窗口：本 step 首个 token delta → 该 durable 消息（均为服务端时钟）
    //
    // 实时流开着时 `stepFirstTokenAt` 已经由 chunk 帧填好；重载窗口 / 重放 / 中途加入
    // 这些没有实时帧的路径上它是空的，此时从 durable 的 `data.stream` 折出同一个时刻
    // ——否则轮尾速度与 TTFT 只剩内存里那一份，重载之后就没了（用时算得出来，因为它
    // 只依赖 `turn/end` 与事件时间）。两条路径的口径必须一致，见
    // `assistantStream.ts` 的 `assistantStreamFirstTokenTime`。
    const firstTokenAt = this.stepFirstTokenAt ?? assistantStreamFirstTokenTime(data.stream);
    const usage = toUsage(data.usage, {
      firstTokenAt,
      endedAt: event.time,
    });
    this.stepFirstTokenAt = undefined;
    if (usage) {
      message.usage = usage;
      // 同步刷新上下文占用与速度：这条路径**每轮必到**，是占用条的常规刷新源
      // （投影走控制流，可能迟到甚至漏推）
      this.applyUsage(usage);
    }
    // 整轮指标：本 step 的解码窗口与输出 token 累加进去（官方 deriveStats 的口径），
    // TTFT 只取本轮第一步的（`firstStepTtftMs`）
    if (firstTokenAt !== undefined) {
      const metrics = this.turnMetrics.get(message.id) ?? { decodeMs: 0, decodeTokens: 0 };
      metrics.decodeMs += Math.max(0, event.time - firstTokenAt);
      metrics.decodeTokens += usage?.outputTokens ?? 0;
      if (metrics.ttftMs === undefined && this.stepStartedAt !== undefined) {
        metrics.ttftMs = Math.max(0, firstTokenAt - this.stepStartedAt);
      }
      this.turnMetrics.set(message.id, metrics);
    }
    if (wire?.source?.kind === "model" && typeof wire.source.model === "string") {
      message.model = wire.source.model;
    }
    if (data.interrupted) message.error = "@interrupted";
    this.emit({ type: "message/upsert", message: { ...message } });
  }

  /**
   * 用户消息里的图片附件：durable 句柄 → data URL（异步补）。
   *
   * 与助手/工具图片走**同一条** `session/attachment` 通道。两个要点：
   * - **顺序必须对齐**：一张取不到就留空串占位（`loadAttachmentImages` 因此不
   *   再过滤空值），否则后面几张会整体前移，把 A 的图贴到 B 的芯片上；
   * - 补完发 `message/upsert` 整体替换：附件挂在消息上（不是 segment），
   *   没有更细的帧可用。
   */
  private hydrateUserMedia(message: MessageView): void {
    const refs = (message.attachments ?? [])
      .filter((attachment) => attachment.kind === "image" && attachment.attachmentId)
      .map((attachment) => ({
        attachmentId: attachment.attachmentId as string,
        mediaType: attachment.mediaType,
        bytes: attachment.bytes,
        width: attachment.width,
        height: attachment.height,
        name: attachment.name,
      }));
    if (!refs.length || !this.loadImages) return;
    this.loadImagesThrottled(refs, (dataUrls) => {
      let index = 0;
      let changed = false;
      for (const attachment of message.attachments ?? []) {
        if (attachment.kind !== "image" || !attachment.attachmentId) continue;
        const url = dataUrls[index++] ?? "";
        if (url && url !== attachment.dataUrl) {
          attachment.dataUrl = url;
          changed = true;
        }
      }
      if (changed) this.emit({ type: "message/upsert", message: { ...message } });
    });
  }

  /**
   * 助手消息里的图片块 → 一个 `images` 段，字节异步补。
   *
   * 与工具结果里的图片同一套机制（`loadImages` 由控制器注入，做
   * `session/attachment` 的 RPC）：先挂空段，字节到了用 `message/segment` 覆盖。
   * 拿不到 `loadImages`（子代理转录那类没有网络客户端的适配器）就不挂段——
   * 挂一个永远空着的图库位比不显示更让人困惑。
   */
  private pushAssistantImages(
    message: MessageView,
    seq: number,
    refs: ImageRef[],
    step?: number,
    at?: number,
  ): void {
    if (!refs.length || !this.loadImages) return;
    const id = `img${seq}:${this.sequence++}`;
    const segment: Segment = { kind: "images", id, images: [] };
    this.pushSegment(message, segment, step, at);
    this.loadImagesThrottled(refs, (dataUrls) => {
      const holder = message.segments.find((item) => item.id === id);
      if (!holder || holder.kind !== "images") return;
      holder.images = dataUrls;
      this.emit({ type: "message/segment", messageId: message.id, segment: { ...holder } });
    });
  }

  /**
   * 上下文占用 = 官方 `contextOccupancy(contextPressure)` 的口径：
   * ```
   * 分子 = pressure.projectedTokens ?? pressure.pressureTokens
   * 百分比 = min(100, round(分子 / pressure.contextWindow * 100))
   * ```
   *
   * **口径为什么是这个**：
   * - 分子**不含 output**——它是「请求的 prompt 有多大」，不是「这轮花了多少」。
   *   用 `usage.totalTokens` 会混进回复的输出，系统性偏高；
   * - `projectedTokens` 优先：它是「**下一次**请求的 prompt 会是多少」=
   *   `pressureTokens` + 表面自那次采样以来的增减。**这是唯一会逐轮变化的那个**
   *   （实测：小对话里 `pressureTokens` 连续三轮都是 19206，而 `projectedTokens`
   *   19215 → 19844 每轮都动），且**压缩后会下降**——`pressureTokens` 做不到，
   *   因为压缩不产生 usage 事件（docs/design-projections.md）。
   *
   * **分子的来源顺序**（实测依据见 `scripts/pressureProbe.ts`）：
   * 1. 官方 `projectedTokens` / `pressureTokens`（投影）；
   * 2. **本地同口径复算**：`inputTokens + cacheReadTokens + cacheWriteTokens`。
   *    这三个桶之和与官方 `pressureTokens` **逐字相等**（实测 19206 == 19206），
   *    所以它不是「另算一个近似值」，而是同一个测量的另一个来源；
   * 3. 都没有 → **保留上一次显示的值**。
   *
   * 第 2、3 条是为了满足用户明确的要求（2026-09-12）：占用条要**常驻显示**，
   * 不能因为投影还没到就空着或停住。实测投影的分子**要等下一次请求上报 usage
   * 才出现**（第一轮结束后只有分母、没有分子），那段时间界面必须有数可显示。
   *
   * 分母同理：优先投影里的 `contextWindow`（官方把压力与容量成对放在同一个投影里），
   * 回退到 `request/context` 事件的那份——两者是同一个量。
   */
  private refreshOccupancy(): void {
    const numerator =
      this.contextPressure?.projectedTokens ??
      this.contextPressure?.pressureTokens ??
      this.localPressureTokens;
    const denominator = this.contextPressure?.contextWindow ?? this.contextWindow?.tokens;
    // 一个来源都没有：**什么都不做**——保留上一次的值，而不是清空。
    // （占用条是常驻指示器；中途空一下比显示一个略旧的数字更让人困惑。）
    if (typeof numerator !== "number" || typeof denominator !== "number" || denominator <= 0) return;
    const next = {
      percent: Math.min(100, Math.round((numerator / denominator) * 100)),
      usedTokens: numerator,
      contextWindow: denominator,
    };
    // 只在真的变了的时候下发：同一轮里投影能推十来次，每次都发帧是白刷界面
    if (sameOccupancy(this.contextOccupancy, next)) return;
    this.contextOccupancy = next;
    this.emit({ type: "patch", patch: { contextOccupancy: next } });
  }

  /**
   * 每来一份用量就刷新占用。
   *
   * 这是**每轮都会触发的刷新源**：投影走控制流、可能迟到甚至漏推，而
   * `assistant/message` 的 usage 走跟随流、每轮必到。此前的实现把刷新只挂在
   * 投影上，于是投影不动时占用条就跟着不动（用户报「好几轮都没刷新」）。
   */
  private applyUsage(usage: UsageView | undefined): void {
    const local = pressureFromUsage(usage);
    if (local !== undefined) this.localPressureTokens = local;
    this.refreshOccupancy();
    this.rememberUsage(usage);
  }

  /** `contextPressure` 投影的原始值（占用条的首选来源）。 */
  private contextPressure: { pressureTokens?: number; projectedTokens?: number; contextWindow?: number } = {};

  /** 本地复算的同口径压力（`input + cacheRead + cacheWrite`），投影没给分子时兜底。 */
  private localPressureTokens: number | undefined;

  /**
   * 应用 `contextPressure` 投影并刷新占用条。
   *
   * 由控制器在收到投影帧时调用：投影走控制流、事件走跟随流，两者的到达顺序
   * 不保证，所以不能假设「先有 usage 再有压力」。
   *
   * 这里**整体替换**（而不是逐字段合并），与官方一致：投影的 view 是宿主由折叠
   * 状态整体算出来的快照、不是差分。逐字段合并反而会把宿主已经作废的槽留下
   * （例如换了模型、容量未知），得到官方明确不保证的组合。
   */
  applyContextPressure(pressure: {
    pressureTokens?: number;
    projectedTokens?: number;
    contextWindow?: number;
  }): void {
    this.contextPressure = pressure;
    // 分母也同步一份给**别处**用（占用条本身只看投影）：`request/context` 事件与
    // 投影里的 capacity 是同一件事，谁新用谁
    if (typeof pressure.contextWindow === "number" && pressure.contextWindow > 0) {
      this.contextWindow = { tokens: pressure.contextWindow, model: this.contextWindow?.model ?? "" };
    }
    this.refreshOccupancy();
  }

  // ---------- 瞬态流式帧 ----------

  /**
   * 认领跟随开帧基线里的活跃 attempt（重连 / 中途挂上时唯一的进行中来源）。
   *
   * 服务端不会为已经在跑的 attempt 重发 `start` 帧：那份线索只在这里。做四件事——
   * 记下 attempt 的 turn/step（叠加层的归属判据）、给 `currentTurn` / `turnRunning` /
   * 消息的 `streaming` 兜底（跟随窗口截断了本轮的 `turn/start` 时它们是唯一的来源：
   * 缺了这三个，生成中会被当成已结束——过程段提前折叠、输入区也不给停止）、把已经发过的
   * 增量重放回模型。
   *
   * 重放**静默**（`replaying`）：基线可能有上千条增量，逐条发帧纯属白刷界面——折进模型
   * 即可，紧随其后的 `messages/reset` 会整份带给界面。
   */
  private replayActiveAttempt(baseline: SessionFollowSnapshot["assistantStream"]): void {
    const attempt = baseline?.activeAttempt;
    if (!attempt || typeof attempt.attemptId !== "string") return;
    const turn = typeof attempt.turn === "number" ? attempt.turn : undefined;
    const step = typeof attempt.step === "number" ? attempt.step : undefined;
    this.liveTurn = turn;
    this.liveStep = step;
    if (turn !== undefined) {
      // 日志窗口里没有本轮的 `turn/start`（轮次很长、跟随窗口只带最近 N 条）：基线
      // 是这一轮唯一的权威线索。轮号已定时**不动**——durable 重放比基线更权威。
      if (this.currentTurn === undefined) {
        this.currentTurn = turn;
        this.turnPart = 1;
        if (step !== undefined) this.currentStep = step;
      }
      // 基线说这个 attempt 还在跑 ⇒ 这一轮确实在跑、这条消息还在长。`turnRunning`
      // 决定输入区给不给「停止」、消息的 `streaming` 决定过程段折不折（两者缺一，
      // 生成中的会话就会被渲染成已结束）。
      if (this.currentTurn === turn) {
        this.ensureAssistantMessage(Date.now()).streaming = true;
        this.turnRunning = true;
      }
    }
    const chunks = expandAssistantStream(attempt.stream);
    // `nextIndex` = 服务端已经发过的增量条数；它之后的由随后的实时帧补齐
    const limit =
      typeof attempt.nextIndex === "number"
        ? Math.max(0, Math.min(attempt.nextIndex, chunks.length))
        : chunks.length;
    if (limit === 0) return;
    const wasReplaying = this.replaying;
    this.replaying = true;
    try {
      for (let index = 0; index < limit; index += 1) {
        const item = chunks[index]!;
        this.applyAssistantStream({
          type: "chunk",
          attemptId: attempt.attemptId,
          revision: typeof baseline?.revision === "number" ? baseline.revision : 0,
          index,
          time: item.time,
          chunk: item.chunk,
        });
      }
    } finally {
      this.replaying = wasReplaying;
    }
  }

  applyAssistantStream(frame: AssistantStreamFrame): void {
    if (frame.type === "start") {
      // 轮号变化才算新轮（插话切分后同轮的后续 start 帧不能重置分段，
      // 否则切分又失效、生成回到插话上方）
      if (frame.turn !== this.currentTurn) this.turnPart = 1;
      this.currentTurn = frame.turn;
      this.currentStep = frame.step;
      this.liveTurn = frame.turn;
      this.liveStep = frame.step;
      this.stepFirstTokenAt = undefined;
      const message = this.ensureAssistantMessage(Date.now());
      message.streaming = true;
      this.emit({ type: "message/upsert", message: { ...message } });
      return;
    }
    if (frame.type === "end") {
      if (frame.outcome.kind === "abandoned") {
        this.dropLiveSegmentsForTurn(this.currentTurn ?? 0);
      }
      return;
    }

    const chunk: StreamChunk = frame.chunk;
    const message = this.ensureAssistantMessage(Date.now());
    // 段落按「块下标」区分：同一次尝试里 index 稳定，用它当 segment id 的组成部分
    const blockIndex = "index" in chunk ? chunk.index : 0;
    const liveId = `live:${frame.attemptId}:${blockIndex}`;

    switch (chunk.type) {
      case "block-start":
        break;

      case "text-delta": {
        if (this.stepFirstTokenAt === undefined) this.stepFirstTokenAt = frame.time;
        const existing = this.liveSegments.get(liveId);
        if (existing) {
          this.appendLiveDelta(existing.messageId, existing.segmentId, chunk.text);
          break;
        }
        // durable 已经接管了这条叠加层（它沿用了这个 id）：迟到的增量丢掉，
        // 否则会再造一条**同 id** 的段落（React key 重复 + 界面上多一条半截节点）
        if (this.claimedByDurable(message, liveId)) break;
        const segmentId = liveId;
        this.liveSegments.set(liveId, {
          messageId: message.id,
          segmentId,
          turn: this.liveTurn,
          step: this.liveStep,
        });
        const segment: Segment = { kind: "text", id: segmentId, text: chunk.text, streaming: true };
        this.pushSegment(message, segment);
        this.emit({ type: "message/append", messageId: message.id, segment });
        break;
      }

      case "reasoning-delta": {
        if (this.stepFirstTokenAt === undefined) this.stepFirstTokenAt = frame.time;
        const existing = this.liveSegments.get(liveId);
        if (existing) {
          this.appendLiveDelta(existing.messageId, existing.segmentId, chunk.text);
          break;
        }
        // 同 text-delta：durable 接管后迟到的增量丢掉（它已经是权威版本）
        if (this.claimedByDurable(message, liveId)) break;
        const segmentId = liveId;
        this.liveSegments.set(liveId, {
          messageId: message.id,
          segmentId,
          turn: this.liveTurn,
          step: this.liveStep,
        });
        const segment: Segment = { kind: "thinking", id: segmentId, text: chunk.text, streaming: true };
        this.pushSegment(message, segment);
        this.emit({ type: "message/append", messageId: message.id, segment });
        break;
      }

      case "tool-call-delta": {
        const callId = chunk.id || `live-tool-${liveId}`;
        const existing = this.toolSegments.get(callId);
        if (!existing) {
          this.upsertToolCall(Date.now(), callId, chunk.name ?? "tool", chunk.argumentsDelta, message.id);
          break;
        }
        const target = this.byId.get(existing.messageId);
        const segment = target?.segments.find((s) => s.id === existing.segmentId);
        if (target && segment && segment.kind === "tool") {
          const tool = segment.tool;
          // 名称通常只在首帧出现，后续帧省略时沿用已记下的名字；首帧没有名称
          // （只能先落占位名）时，后续帧补来的名称要采用并触发视图重算。
          const name = chunk.name || tool.name;
          const nameChanged = name !== tool.name;
          if (nameChanged) tool.name = name;
          tool.status = "running";
          const argsRaw = (tool.input ?? "") + chunk.argumentsDelta;
          // 专用行由参数直接派生视图：Office / CUA 的运行中视图必带 `tool.extra`，
          // 名称变化时也要按新工具重算。普通稳定名（write / web_fetch / read_image 等）
          // 不做逐帧全量摘要 / diff 解析：只用增量读取器取已闭合的顶层字段，长输入只
          // 累加 input；timeline_tasks 只在结算后建视图。
          if (nameChanged || tool.extra !== undefined) {
            // 复用 durable 建卡那条路：按最新累计参数重算摘要 / extra / card / 目标，
            // 原地更新同一段落与工具对象（id / startedAt / 所属消息保持不变）。
            this.upsertToolCall(Date.now(), callId, name, argsRaw, target.id, tool.parentCallId);
          } else {
            // 标题摘要与打开目标只用已闭合的顶层字段刷新：edit / read / write 的
            // file_path 一闭合就显示路径，bash / grep / run_code 等也能先显示各自摘要；
            // 不在这里重算 diff / todo / 整份 JSON，长输入仍只累加 input。
            // 读取器只扫新增字符，已闭合字段后续帧直接查询。
            const reader = this.toolArgsReaderOf(tool);
            reader.update(argsRaw);
            // queries 数组和 image 对象不是顶层字符串。仅在对象闭合时重算，忽略尾随空白。
            if (name === "web_search" && reader.complete && chunk.argumentsDelta.trim()) {
              this.upsertToolCall(Date.now(), callId, name, argsRaw, target.id, tool.parentCallId);
              break;
            }
            // `present` 在参数完整前按原文展示（presentFileNames 的既有口径），完整后
            // 一次解析成文件名；其它工具暂时没有新的完整字段时保留已有摘要，不用半截
            // 原始 JSON 覆盖（read_image 也走这一条）。
            const live = name === "present"
              ? (reader.complete ? presentFileNames(argsRaw) : argsRaw)
              : liveToolSummaryFromReader(name, reader);
            if (live !== undefined) {
              tool.detail = live;
              tool.command = live;
              tool.filePath = toolRowFilePath({
                name,
                argsRaw,
                settled: false,
                isError: false,
                parentCallId: tool.parentCallId,
                reader,
              });
            }
            tool.input = argsRaw;
            this.emit({ type: "message/segment", messageId: target.id, segment: { ...segment } });
          }
        }
        break;
      }

      case "usage": {
        // 流式 usage 帧也带 decode 窗口：首个 token delta → 该帧时间
        const usage = toUsage(chunk.usage, {
          firstTokenAt: this.stepFirstTokenAt,
          endedAt: frame.time,
        });
        if (usage) {
          message.usage = usage;
          // 流式 usage 帧同样进占用与速度（同 `assistant/message` 那条路径）
          this.applyUsage(usage);
          this.emit({ type: "message/upsert", message: { ...message } });
        }
        break;
      }

      default:
        break;
    }
  }

  // ---------- 内部工具 ----------

  private reset(): void {
    this.messages = [];
    this.byId.clear();
    this.toolSegments.clear();
    this.ptcTrees.clear();
    this.ptcRunningRoots.clear();
    this.suppressedCommands.clear();
    this.todoHistory.clear();
    this.liveSegments.clear();
    this.turnEndSeqs.clear();
    // **清掉已记录的事件**：snapshot 是一次全新的开窗，旧窗口的记录不再有效
    // （重连后服务端会重发基线，留着会与新窗口的 seq 集合混在一起）。
    // 轨迹回补的那一份同样作废：它属于旧窗口的那条回补链，清掉之后下一次
    // `sendTrajectory` 会重新判锚点（判据不成立就一页都不取）。
    this.seen.clear();
    this.trajectoryCatalogs.clear();
    this.trajectoryBackfilledSeqs.clear();
    this.currentTurn = undefined;
    this.turnPart = 1;
    this.currentStep = 0;
    this.stepFirstTokenAt = undefined;
    // 领取账本随窗口作废：新窗口的记录会把 next-step 的插入 / 领取重新喂一遍
    this.nextStepInbox = undefined;
    // 活跃 attempt 的身份同样作废：新开窗里它由开帧基线重新给出（没有基线就是
    // 「认不出」，见 `liveTurn`），留着上一次的 turn/step 会把新叠加层记到错的归属上
    this.liveTurn = undefined;
    this.liveStep = undefined;
    this.turnRunning = false;
    this.runStartedAt = undefined;
    // 新开窗 = 重新认识这一窗：轮次边界也要重新数（见字段注释）
    this.sawTurnBoundary = false;
    // 继承前缀的边界同理由新窗口的记录重新给（分叉会话的快照里必然带 `session/end-seed`）
    this.seedEndSeq = -1;
    this.sequence = 0;
    // 刻意不清 contextWindow / contextOccupancy / lastSpeed：
    // 适配器按会话新建，同一会话内的 snapshot（重连、重开跟随流）不该把这些
    // 显示值抹成空——回放里未必带得回 `request/context` 与 usage。
    // 新的数据一到就覆盖，拿不到就继续显示旧值。
  }

  private currentSession: SessionSummaryView | undefined;

  /** 自身的子代理描述符（`subagent/descriptor` 折出的 label / mode，见事件分支）。 */
  private selfDescriptor: { mode: "one-shot" | "continuable"; label?: string } | undefined;

  setSession(session: SessionSummaryView): void {
    this.currentSession = session;
  }

  /**
   * 当前会话的**标题**（还没有标题时 undefined）：给子代理目录的兜底行补显示名用。
   * 标题来自创建时的摘要（目录 label）或 `session/title` 事件 / 投影（自动标题）——
   * 哪个先到读哪个，都是用户在界面上看得见的那个名字。
   */
  sessionTitle(): string | undefined {
    const title = this.currentSession?.title;
    return title && title.trim() ? title : undefined;
  }

  /**
   * 自身子代理描述符的显示名（描述符 label）：比标题投影更权威——它是派生时的
   * `description`，官方目录行显示的就是它。一次性子代理可能省略 label（undefined）。
   */
  selfDescriptorLabel(): string | undefined {
    return this.selfDescriptor?.label;
  }

  /** 标题来自 session/title 事件或投影，会话本体可能还没建立。 */
  private sessionWithTitle(title: string): SessionSummaryView {
    if (this.currentSession) {
      this.currentSession = { ...this.currentSession, title };
      return this.currentSession;
    }
    this.currentSession = { id: "", title, updatedAt: Date.now(), running: false };
    return this.currentSession;
  }

  private ensureAssistantMessage(ts: number): MessageView {
    const id = this.currentAssistantId();
    let message = this.byId.get(id);
    if (!message) {
      message = { id, role: "assistant", ts, segments: [] };
      this.appendMessage(message);
    }
    return message;
  }

  private currentAssistantMessage(): MessageView | undefined {
    if (this.currentTurn === undefined) return undefined;
    return this.byId.get(this.currentAssistantId());
  }

  /**
   * 某一轮**最后一段**的助手消息（插话把一轮切成多段，见 `turnPart`）。
   *
   * 轮级附加信息（目前是改动文件卡片的坐标）挂在它上面：卡片属于这一轮，不属于
   * 被插话中断的那一段。找不到（这一轮没有任何助手消息）时返回 undefined。
   */
  private messageForTurn(turn: number): MessageView | undefined {
    for (let part = this.turnPart; part >= 1; part--) {
      const message = this.byId.get(this.assistantIdFor(turn, part));
      if (message) return message;
    }
    return undefined;
  }

  /**
   * 为某一轮建一条（还没有任何助手消息时的）助手消息。
   *
   * 正常顺序里 `turn/start` 先到、消息早就建好了；这里兜的是「只有轮级附加信息先到」
   * 的异常顺序（例如重放时窗口正好从 `workspace/changes` 开始）。**按真实轮号建**
   * 而不是走 `ensureAssistantMessage`：后者用的是 `currentTurn`，那会把这条信息挂到
   * 别的轮上——界面上就是「另一轮改的文件显示在这一轮」。
   */
  private createMessageForTurn(turn: number, ts: number): MessageView {
    const message: MessageView = {
      id: this.assistantIdFor(turn, 1),
      role: "assistant",
      ts,
      segments: [],
    };
    this.appendMessage(message);
    return message;
  }

  /** 某（轮, 段）的助手消息 id：第 1 段 `a:N`，后续段 `a:N:2`、`a:N:3`… */
  private assistantIdFor(turn: number, part: number): string {
    return part > 1 ? `a:${turn}:${part}` : `a:${turn}`;
  }

  /** 当前（轮, 段）对应的助手消息 id。 */
  private currentAssistantId(): string {
    return this.assistantIdFor(this.currentTurn ?? 0, this.turnPart);
  }

  /**
   * 斜杠命令节点：`command/run` ↔ `command/done` 按 `commandId` 配对。
   *
   * 两个事件都是**会话日志事件**（不是模型表层），所以不论命令从哪来——手打的
   * 一行、还是界面上的按钮（计划模式、目标）——都会在这里留下一条可见记录。
   * 例外是官方 `isVisibleChatNode` 的聊天可见性口径：`permission` 不显示，
   * 待定 / 成功的 `team on|off` 也不显示（失败的仍显示）；原始事件仍留在轨迹里。
   */
  private upsertCommandRun(event: SessionWireEvent, data: Record<string, any>): void {
    const commandId = String(data.commandId ?? "");
    const name = String(data.name ?? "");
    if (!commandId || !name) return;
    const args = typeof data.args === "string" && data.args.trim() ? data.args.trim() : undefined;
    if (isChatHiddenCommand(name, args)) {
      this.suppressedCommands.set(commandId, { name, args });
      return;
    }
    const message = this.ensureAssistantMessage(event.time);
    const id = `cmd:${commandId}`;
    const command: CommandRunView = { commandId, name, args, state: "running" };
    const index = message.segments.findIndex((segment) => segment.id === id);
    if (index >= 0) {
      message.segments[index] = { kind: "command", id, command };
      this.emit({ type: "message/segment", messageId: message.id, segment: { kind: "command", id, command } });
      return;
    }
    const segment: Segment = { kind: "command", id, command };
    this.pushSegment(message, segment);
    this.emit({ type: "message/append", messageId: message.id, segment });
  }

  /**
   * 结算一条命令。
   *
   * 配对不到 `command/run` 时（跟随窗口把 call 截在外面）仍补一个只带结果的节点：
   * 丢掉结果比多一行更难查（与 `tool/result` 的处理口径相反，是有意的——
   * 那边 call 是卡片的全部内容，这边结果本身就是内容）。
   */
  private finishCommandRun(event: SessionWireEvent, data: Record<string, any>): void {
    const commandId = String(data.commandId ?? "");
    if (!commandId) return;
    const id = `cmd:${commandId}`;
    const ok = data.kind !== "error";
    const text = typeof data.text === "string" && data.text ? data.text : undefined;
    const suppressed = this.suppressedCommands.get(commandId);
    if (suppressed !== undefined) {
      this.suppressedCommands.delete(commandId);
      // 官方的 team 开关只在失败时保留可见行；成功与待定一样收掉
      if (suppressed.name === "team" && !ok) {
        const message = this.ensureAssistantMessage(event.time);
        const command: CommandRunView = {
          commandId,
          name: suppressed.name,
          args: suppressed.args,
          state: "error",
          text,
        };
        const segment: Segment = { kind: "command", id, command };
        this.pushSegment(message, segment);
        this.emit({ type: "message/append", messageId: message.id, segment });
      }
      return;
    }
    for (const message of this.messages) {
      const segment = message.segments.find((s) => s.id === id);
      if (segment?.kind !== "command") continue;
      segment.command.state = ok ? "ok" : "error";
      segment.command.text = text;
      this.emit({
        type: "message/segment",
        messageId: message.id,
        segment: { kind: "command", id, command: { ...segment.command } },
      });
      return;
    }
    const message = this.ensureAssistantMessage(event.time);
    const command: CommandRunView = { commandId, name: "", state: ok ? "ok" : "error", text };
    const segment: Segment = { kind: "command", id, command };
    this.pushSegment(message, segment);
    this.emit({ type: "message/append", messageId: message.id, segment });
  }

  private appendMessage(message: MessageView): void {
    this.messages.push(message);
    this.byId.set(message.id, message);
    this.emit({ type: "message/upsert", message: { ...message } });
  }

  private pushSegment(message: MessageView, segment: Segment, step?: number, at?: number): void {
    // 顺手记下所属 step：轮级过程折叠靠它区分「过程」与「答案」（见 shared/chat.ts
    // 的 Segment 注释）。显式传进来的优先（durable 事件里带着 step 的最准），
    // 其余（工具结果等）用当前的 step 号。
    if (segment.step === undefined) segment.step = step ?? this.currentStep;
    // `at` 是**插入位置**（durable 的思考/正文要插在本 step 的工具行之前，
    // 见 applyAssistantMessage）：越界或没给就照旧追加。
    if (at === undefined || at >= message.segments.length) message.segments.push(segment);
    else message.segments.splice(Math.max(0, at), 0, segment);
  }

  /**
   * 追加一个「自动载入」节点（系统提示词 / 插件注入 / 项目指令 / 技能目录…）。
   *
   * 这些内容此前被整体丢弃，用户看不到模型被喂了什么。现在按事件到达顺序挂到
   * 本轮的助手消息上（用户消息本身插在助手消息之前，所以视觉顺序是
   * 「用户提问 → 自动载入的上下文 → 回答」）。
   *
   * 用 `x:${seq}` 当 id：重连/快照重放时同一条事件会再来一次，按 id 去重，
   * 不会重复堆叠。内容为空（例如「没有系统提示词」）直接跳过。
   */
  private pushInjected(event: SessionWireEvent, content: unknown, source: unknown): void {
    const text = blocksToText(content);
    if (!text) return;
    const id = `x:${event.seq}`;
    const message = this.ensureAssistantMessage(event.time);
    if (message.segments.some((segment) => segment.id === id)) return;

    const origin = (source ?? {}) as { kind?: unknown; form?: unknown };
    const form = typeof origin.form === "string" ? origin.form : undefined;
    const kind = typeof origin.kind === "string" && origin.kind ? origin.kind : "unknown";
    /**
     * 来源插件名。
     *
     * 0.1.7-alpha.1 起消息来源是**生产者自有**的 kind（`MessageSourceMap` 里不再有
     * 通用 `plugin` 成员）：内置生产者用 `system-prompt` / `runtime-context` /
     * `agent-instructions` / `skill-catalog` 这类语义 kind，没有 `plugin` 字段；
     * 插件注入落到 `plugin:<包名>` 这个回退形态（`dsh-session-format-v3-to-v4` 的
     * `rewritePluginSource` 对第三方插件就是这么写的）。两种形态都给出插件名，
     * 界面上那个副标题才不会退化成「unknown」。
     */
    const plugin = kind.startsWith("plugin:") ? kind.slice("plugin:".length) : undefined;
    const injected: InjectedView = {
      sourceKind: kind,
      plugin,
      form,
      text,
      // 按 form 解析 `source` 里的结构化字段（官方 `ContextBody` 就是按 form 分派正文的）。
      // 形状不合预期时整项不填 → 界面退回「正文 + 原样字段」，不显示半截列表。
      source: injectedSourceFields(form, source),
    };
    const segment: Segment = { kind: "injected", id, injected };
    this.pushSegment(message, segment);
    this.emit({ type: "message/append", messageId: message.id, segment });
  }

  /**
   * 把一条**跨会话召回**（`kind: "session-reference"`）引用的会话挂到紧邻在前的用户消息上。
   *
   * 为什么需要这一手：落盘的用户消息正文里，`@[标题](dsh-session:…)` 已经被服务端折成了
   * `@标题`（见 `user/message` 分支的注释），会话 id 只在这条召回事件的
   * `source.references[]` 里。不挂的话界面只看到 `@标题` 这个形状，会把它当成文件引用
   * （悬停按文件目标给出路径、点开去找一个同名文件）。
   *
   * 关联口径与官方一致（`dsh-client-ui-chat` 的 `ReferenceLabelProjector`）：召回事件
   * **紧跟**在引用它的那条消息之后，所以被引用的消息是 `seq - 1` 那条（官方直接按
   * `seq - 1` 找，本扩展的消息 id 就是 `u:<seq>`）。认不出召回形状、或前一条不是用户
   * 消息（跟随窗口从一轮中间开始）时什么都不做——**没有 id 就不造链接**，界面照旧按
   * 形状显示，不猜。这条约定拿本机全部会话日志核过：9 条跨会话召回事件，前一条 seq
   * 全是人的 `user/message`，且那条正文里都真有 `@<标题>`。
   *
   * 补帧走整条 upsert：这条用户消息可能已经画在界面上了（先落位、召回后到），文本与
   * 附件都不变，只是多了 `sessionRefs` 这一项。
   */
  private attachSessionRefs(event: SessionWireEvent, source: unknown): void {
    const refs = parseRecalledSessionRefs(source);
    if (refs === undefined) return;
    const target = this.byId.get(`u:${event.seq - 1}`);
    if (target === undefined || target.role !== "user") return;
    target.sessionRefs = refs;
    this.emit({ type: "message/upsert", message: { ...target } });
  }

  /**
   * 收掉一条消息里所有段落的流式标记（内容保留）。
   *
   * 界面的「思考中发光」只看 `segment.streaming`，所以只要有一处漏清，鲸鱼就会
   * 一直亮着。回合结束时统一兜底清理，比逐条路径去清可靠。
   */
  private settleStreaming(message: MessageView): boolean {
    let changed = false;
    for (const segment of message.segments) {
      if ((segment.kind === "text" || segment.kind === "thinking") && segment.streaming) {
        segment.streaming = false;
        changed = true;
      }
    }
    return changed;
  }

  /**
   * 摘掉该 step 的流式叠加层记录，并把**能就地接管**的段落按类型交回调用方
   * （`text` / `thinking` 各一队，按叠加顺序，与 durable 内容块的顺序一一对应）。
   *
   * 就地接管的判据有两条，缺一不可：段落**就在 `target` 这条消息里**、且类型是
   * text / thinking。不满足的（跨消息段、类型对不上的）一律摘掉——就地接管会让
   * durable 内容留在旧的消息段里，也就是跑到插话**上方**去。
   *
   * **跨段清理**：叠加层记录在哪一段就从哪一段摘。运行中插话把轮切分后，同一个
   * (turn, step) 的 durable 内容可能落在与叠加层不同的段（切分发生在叠加层与其
   * durable 替换之间），按 message 过滤会漏。摘跨消息那条时要**立刻补一帧**
   * （否则旧段上会留下一条再也不会更新的叠加层）；摘本消息里的不用补，调用方最后
   * 会整条 upsert。
   *
   * 为什么非要就地接管而不是「删掉叠加层 + 推一条新 id 的 durable 段」：段 id 就是
   * 界面上节点的 React key，换 id = 组件重挂，用户手动展开的节点会自己收回去
   * （见 `applyAssistantMessage` 里的长注释）。
   *
   * 归属判据里的 turn/step **认不出来时按通配**：中途挂上时既没有 `start` 帧、基线也
   * 可能缺（服务端的 attempt 累积器在 revision 对不上时就会丢掉它），这类记录只可能属于
   * **当前**这一次尝试。不认领的代价不是「少一条」，而是留下一条永远停在半截、`streaming`
   * 永不清的节点（`scripts/thinkingStream.test.ts` A4/A4b）。
   */
  private reclaimLiveSegments(
    turn: number,
    step: number,
    target: MessageView,
  ): ReclaimedSegments {
    const reclaimed: ReclaimedSegments = { text: [], thinking: [] };
    for (const [key, value] of [...this.liveSegments]) {
      if (value.turn !== undefined && value.turn !== turn) continue;
      if (value.step !== undefined && value.step !== step) continue;
      this.liveSegments.delete(key);
      const holder = this.byId.get(value.messageId);
      const index = holder?.segments.findIndex((segment) => segment.id === value.segmentId) ?? -1;
      if (!holder || index < 0) continue;
      const segment = holder.segments[index];
      if (holder === target && (segment.kind === "text" || segment.kind === "thinking")) {
        // **留在原位**（不 splice 再插回）：位置动一下都可能让 React 重建 DOM 节点
        if (segment.kind === "text") reclaimed.text.push(segment);
        else reclaimed.thinking.push(segment);
        continue;
      }
      holder.segments.splice(index, 1);
      if (holder !== target) this.emit({ type: "message/upsert", message: { ...holder } });
    }
    return reclaimed;
  }

  /** 摘掉 `reclaimLiveSegments` 交回来、但没被 durable 内容接管的那几条（不补帧）。 */
  private dropReclaimed(message: MessageView, reclaimed: ReclaimedSegments): void {
    for (const segment of [...reclaimed.text, ...reclaimed.thinking]) {
      const index = message.segments.findIndex((candidate) => candidate.id === segment.id);
      if (index >= 0) message.segments.splice(index, 1);
    }
  }

  /**
   * 增量**落到模型上**，再把同一个增量发给界面。
   *
   * 只发帧、不改模型是不行的：模型是 `state` / `messages/reset` / 任何一次整条
   * `message/upsert` 的内容来源。叠加层的正文若一直停在**第一个**增量上，那么每一次
   * 整条下发都会把界面已经长好的节点打回一个字——durable 结算正好是其中一次，于是
   * 现场看起来是「分裂出一条只有一个字的思考」（用户 2026-09-21 报的正是它）。
   *
   * 目标按**记录里的 messageId**取，不用调用方那条「当前消息」：运行中插话把轮切开后，
   * 叠加层可能留在旧段里，按当前消息发帧会让界面在错误的段上补一条半截节点。
   */
  private appendLiveDelta(messageId: string, segmentId: string, delta: string): void {
    const holder = this.byId.get(messageId);
    const segment = holder?.segments.find((item) => item.id === segmentId);
    if (segment && (segment.kind === "text" || segment.kind === "thinking")) segment.text += delta;
    this.emit({ type: "message/delta", messageId, segmentId, delta });
  }

  /**
   * 这条叠加层 id 是不是已经被 durable 内容接管了（`reclaimLiveSegments` 让 durable
   * 段落**沿用**叠加层的 id）。
   *
   * 接管之后可能还有**迟到**的增量帧（同一 attempt 的尾包、重连重放）：那时
   * `liveSegments` 里已经没有记录，再按「新叠加层」处理就会推出一条与 durable 段
   * **同 id** 的重复节点。durable 内容本身就是权威版本，丢掉迟到的增量即可。
   */
  private claimedByDurable(message: MessageView, liveId: string): boolean {
    return message.segments.some((segment) => segment.id === liveId);
  }

  /** 收掉该轮**全部**流式叠加层（轮被放弃时）。同样跨段。 */
  private dropLiveSegmentsForTurn(turn: number): void {
    for (const [key, value] of [...this.liveSegments]) {
      // 认不出轮号的记录一并收：它属于当前这次尝试，而「放弃」正是它唯一的收场
      if (value.turn !== undefined && value.turn !== turn) continue;
      this.removeLiveSegment(key, value);
    }
  }

  private removeLiveSegment(
    key: string,
    value: { messageId: string; segmentId: string } & StepCoordinates,
  ): void {
    this.liveSegments.delete(key);
    const holder = this.byId.get(value.messageId);
    if (!holder) return;
    const index = holder.segments.findIndex((s) => s.id === value.segmentId);
    if (index >= 0) {
      holder.segments.splice(index, 1);
      this.emit({ type: "message/upsert", message: { ...holder } });
    }
  }

  private runningTool(callId: string, name: string, argsRaw: string, ts: number, parentCallId?: string): ToolCallView {
    const summary = summarizeTool(name, argsRaw);
    // 打开目标与参数摘要分开：运行中的相对参数还不是可证明的历史目标，只有绝对参数
    // 能直接给动作；记录值要等结算结果（官方 `toolRowModel`）。
    const filePath = toolRowFilePath({
      name,
      argsRaw,
      settled: false,
      isError: false,
      parentCallId,
    });
    // 运行中也要算卡片：终端类在跑的时候官方就画「命令 + 运行中」（`terminalCardModel`
    // 的 running 分支），`run_code` 的参数也在同一刻就能给出代码正文。
    const facts: ToolCardFacts = {
      name,
      argsRaw,
      isError: false,
      interrupted: false,
      settled: false,
      parentCallId,
      sessionCwd: this.sessionCwd,
    };
    const extra = extraToolOf(facts);
    const runningCard = extra ? undefined : toolCardOf(facts);
    const tool: ToolCallView = {
      id: callId,
      name,
      // title 留空：动词由界面按当前语言渲染（见 webview/components/Rows.tsx）
      title: "",
      detail: summary.detail,
      command: summary.command,
      status: "running",
      input: argsRaw,
      diff: summary.diff,
      todo: summary.todo,
      filePath,
      fileTargets: name !== "apply_patch" ? undefined : applyPatchTargetsOf({
        argsRaw,
        settled: false,
        isError: false,
        parentCallId,
      }),
      parentCallId,
      skillName: summary.skillName,
      card: runningCard,
      searchByImage: searchesByConversationImage(name, argsRaw) ? true : undefined,
      extra,
      startedAt: ts,
    };
    return tool;
  }

  private upsertToolCall(
    ts: number,
    callId: string,
    name: string,
    argsRaw: string,
    messageId?: string,
    parentCallId?: string,
  ): void {
    const message = (messageId ? this.byId.get(messageId) : undefined) ?? this.ensureAssistantMessage(ts);
    const existing = this.toolSegments.get(callId);
    const existingSegment = existing
      ? this.byId.get(existing.messageId)?.segments.find((segment) => segment.id === existing.segmentId)
      : undefined;
    // 流式补全的后续 tool/call 可能没带 parentCallId；已经记下的身份不能被覆盖掉。
    const effectiveParentCallId =
      parentCallId ?? (existingSegment?.kind === "tool" ? existingSegment.tool.parentCallId : undefined);
    const tool = this.runningTool(callId, name, argsRaw, ts, effectiveParentCallId);
    if (existing) {
      const target = this.byId.get(existing.messageId);
      const segment = target?.segments.find((s) => s.id === existing.segmentId);
      if (target && segment && segment.kind === "tool") {
        // 这一路是 durable / 名称变化 / 专用视图的完整重算：参数可能被整体替换，
        // 丢掉旧的增量扫描状态，下一次流式增量按新累计串重建。
        this.toolArgsReaders.delete(segment.tool);
        const current = segment.tool;
        // 迟到的调用不能覆盖失败现场的真实差异或已结算状态。
        const keepSettledEditDiff = (current.status === "error" || current.status === "stopped") && isEditArgDiffTool(name);
        Object.assign(current, tool, {
          status: current.status, startedAt: current.startedAt,
          diff: keepSettledEditDiff ? current.diff : tool.diff, details: undefined,
        });
        // 参数可能这一帧才补全（流式期是半截 JSON）：问卷记录跟着重算——尚未收场的
        // 那次提问，只有 `localQuestionVerdicts` 里有本地判定时才会给出记录
        this.applyToolQuestion(segment.tool, { settled: false, failed: false, interrupted: false });
        this.attachPtcSubCalls(segment.tool, callId);
        this.emitToolSegment(target, segment);
      }
      return;
    }
    const segmentId = `tool:${callId}`;
    this.applyToolQuestion(tool, { settled: false, failed: false, interrupted: false });
    this.attachPtcSubCalls(tool, callId);
    const segment: Segment = { kind: "tool", id: segmentId, tool };
    this.pushSegment(message, segment);
    this.toolSegments.set(callId, { messageId: message.id, segmentId, turn: this.currentTurn, step: segment.step });
    const appendTool: ToolCallView = { ...tool };
    if (appendTool.subCalls !== undefined) appendTool.subCalls = appendTool.subCalls.map((sub) => ({ ...sub }));
    this.emit({ type: "message/append", messageId: message.id, segment: { ...segment, tool: appendTool } as Segment });
  }

  /** 取这个流式工具行的增量读取器；没有就建一个（随工具对象回收，不建全局账本）。 */
  private toolArgsReaderOf(tool: ToolCallView): ToolArgsReader {
    let reader = this.toolArgsReaders.get(tool);
    if (!reader) {
      reader = new ToolArgsReader();
      this.toolArgsReaders.set(tool, reader);
    }
    return reader;
  }

  private finishToolCall(
    ts: number,
    callId: string,
    output: string,
    isError: boolean,
    seq: number,
    meta?: unknown,
    content?: ContentBlock[],
    errorCode?: string,
    coordinates: StepCoordinates = {},
    errorName?: string,
  ): void {
    const entry = this.toolSegments.get(callId);
    if (!entry) {
      // tool/call 落在跟随窗口之外（`maxMessages` 截断）：结果本身仍有价值，
      // 不能整条丢掉。官方在这种情况下回退成一张只有结果、头部显示 callId 的
      // 卡片（`rootResult` 的 `call: null`），这里同样补一个占位卡片。
      this.orphanToolCall(ts, callId, output, isError, seq, meta, content, errorCode, coordinates, errorName);
      return;
    }
    const message = this.byId.get(entry.messageId);
    const segment = message?.segments.find((s) => s.id === entry.segmentId);
    if (!message || !segment || segment.kind !== "tool") {
      // 记录里**有**这条调用，但它的消息/段落已经找不到了（`refold()` 重建了
      // `byId`，或流式期间用的是合成 callId，见 `applyAssistantStream` 的
      // `live-tool-<id>`）。这里从前是直接 `return`——静默丢结果，那一行就永远停在
      // 「运行中」（鲸鱼一直发光，看着像任务卡死）。整份文件的纪律是"宁可显示一条
      // 信息不全的记录，也不要静默丢弃"，所以退回占位卡片那条路（与"call 落在
      // 跟随窗口之外"同一种收场）。
      this.orphanToolCall(ts, callId, output, isError, seq, meta, content, errorCode, coordinates, errorName);
      return;
    }
    this.settleTool(message, segment, ts, output, isError, meta, {
      content, errorCode, errorName, seq, turn: coordinates.turn,
    });
  }

  /**
   * 结算一个工具调用（成功 / 失败 / 中断三种收场共用）。
   *
   * 抽出来是因为「中断」这条路径是**合成**的：`turn/end` 因 abort 收场时，官方
   * 为所有还没结算的调用补一个 `error.code === 'interrupted'` 的结果——否则这些行
   * 会永远停在「运行中」，看起来像任务卡死。
   */
  private settleTool(
    message: MessageView,
    segment: Extract<Segment, { kind: "tool" }>,
    ts: number,
    output: string,
    isError: boolean,
    meta: unknown,
    options: {
      interrupted?: boolean;
      content?: unknown;
      errorCode?: string;
      errorName?: string;
      seq?: number;
      turn?: number;
    } = {},
  ): void {
    const tool = segment.tool;
    const settled = this.settleToolView(tool, ts, output, isError, meta, options);
    if (settled.imageRefs.length > 0) {
      // 先占位再替换：段落在这一帧就要带上 images（界面据此展开图库位），
      // 字节到达后由回调再发一次 message/segment 覆盖。
      tool.images = settled.imageRefs.map(() => "");
      this.loadImagesThrottled(settled.imageRefs, (dataUrls) => {
        tool.images = dataUrls;
        this.emitToolSegment(message, segment);
      });
    }
    this.attachPtcSubCalls(tool, tool.id);
    this.emitToolSegment(message, segment);
    this.rememberProduced(message, tool, settled.failedRow, meta, options.seq, options.turn);
  }

  /**
   * 工具结算的公共投影（根调用与 PTC 子调用共用）：摘要、终端退出状态、卡片、
   * 详情、diff 与打开目标都从同一份事实重算。子调用由调用方负责挂回根段，
   * 不登记根产物。问卷的记录和交互卡收场由两种调用共用。
   */
  private settleToolView(
    tool: ToolCallView,
    ts: number,
    output: string,
    isError: boolean,
    meta: unknown,
    options: {
      interrupted?: boolean;
      content?: unknown;
      errorCode?: string;
      errorName?: string;
    } = {},
  ): { failedRow: boolean; imageRefs: ImageRef[] } {
    // 结算时用完整参数重算摘要 / diff / 待办 / 技能名：即使没有先收到 durable
    // tool/call（只有流式增量直接结算），标题与展开内容也不能停在半截参数上。
    const summary = summarizeTool(tool.name, tool.input ?? "");
    tool.detail = summary.detail;
    tool.command = summary.command;
    tool.diff = summary.diff;
    tool.todo = summary.todo;
    tool.skillName = summary.skillName;
    // 终端类结果：先把尾部标记行剥掉并取出退出状态。
    // bash / pwsh **故意**不把非零退出标成 isError（「退出状态是结果数据」），
    // 所以失败必须在这里自己判定，否则 `exit 1` 和 `exit 0` 长得一模一样。
    // spill 预览与前台超时转后台的结果没有退出标记，parseExitStatus 会把它当成
    // 「干净退出」给出 exitCode 0；官方 isStatuslessShellCall 对这两种结果不给终端卡，
    // 也不推断退出状态——所以适配器自己写的 tool.exitCode / tool.status 必须一起收住。
    const shellResult = classifyTool(tool.name) === "bash";
    const statuslessShell =
      shellResult &&
      isStatuslessShellResult({
        name: tool.name,
        argsRaw: tool.input ?? "",
        content: options.content,
        output,
        meta,
        settled: true,
      });
    const terminal = shellResult && !statuslessShell ? parseExitStatus(output) : undefined;
    tool.output = parseToolResult(terminal ? terminal.output : output);
    if (terminal) {
      tool.exitCode = terminal.exitCode;
      tool.signal = terminal.signal;
    } else {
      delete tool.exitCode;
      delete tool.signal;
    }
    const failed = isError || (terminal !== undefined && terminalFailed(terminal));
    // rc.4 `apply_patch` 的部分失败（`meta.stopped`）在工具行上是 error：只限这个精确工具，
    // 不改变其它工具的失败 / 中断语义（来源：tool-fs `patchPresentationMeta` + `toolRowModel`）。
    const stoppedPatch =
      tool.name === "apply_patch" &&
      typeof meta === "object" &&
      meta !== null &&
      !Array.isArray(meta) &&
      (meta as Record<string, unknown>).stopped === true;
    const failedRow = failed || stoppedPatch;
    const interruptedRow = options.interrupted === true;
    tool.status = interruptedRow ? "stopped" : failedRow ? "error" : "ok";
    // 只对成功结算的待办，比较调用起点之前的快照。
    tool.todoChanges = this.todoChangesOf(tool);
    // 打开目标按结算后的完整事实重算：记录值优先，且**只覆盖已有的参数路径**。
    // 相对参数只有在成功结算的根调用上才成为目标；失败 / 中断 / 嵌套不会。
    tool.filePath = toolRowFilePath({
      name: tool.name,
      argsRaw: tool.input ?? "",
      meta,
      settled: true,
      isError: failedRow,
      parentCallId: tool.parentCallId,
    });
    tool.fileTargets = tool.name !== "apply_patch" ? undefined : applyPatchTargetsOf({
      argsRaw: tool.input ?? "",
      settled: true,
      isError: failedRow,
      parentCallId: tool.parentCallId,
    });
    // 展开区的卡片按**结算后**的事实重算（可能从有变无：出错 / 持久 shell / spill 预览
    // 都退回通用 IN/OUT，官方同口径）。终端卡片的输出用**剥掉退出标记**的那一份，
    // 搜索结果被截断时的 recovery 用原始正文（官方 `flattenContent`）。
    const facts: ToolCardFacts = {
      name: tool.name,
      argsRaw: tool.input ?? "",
      output: terminal ? terminal.output : output,
      content: options.content,
      meta,
      exitCode: terminal?.exitCode,
      signal: terminal?.signal,
      isError,
      interrupted: interruptedRow,
      errorName: options.errorName,
      errorCode: options.errorCode,
      settled: true,
      parentCallId: tool.parentCallId,
      sessionCwd: this.sessionCwd,
    };
    tool.extra = extraToolOf(facts);
    tool.details = toolDetailsOf(facts);
    tool.card = tool.extra || tool.details ? undefined : toolCardOf(facts);
    // 纯图搜索的折叠摘要由界面按当前语言折出（官方 WebRow 的 searchesByConversationImage）；
    // 只以会话图片为输入且没有查询文本时标记，运行中、结算与嵌套子调用同一口径。
    if (searchesByConversationImage(tool.name, tool.input ?? "")) tool.searchByImage = true;
    else delete tool.searchByImage;
    // 展示差异和行号不授予文件动作；后者只认上面按 parentCallId 校验的目标。
    const fromMeta = hunksFromMeta(meta);
    if (fromMeta) tool.diff = fromMeta;
    else if ((failedRow || interruptedRow) && isEditArgDiffTool(tool.name)) {
      // 失败 / 中断且没有真实结果 diff：edit 的 old/new 推导只是成功前的预览，
      // 不能当作结果 diff 遮住原参数与错误。write 的参数预览保持既有行为。
      tool.diff = undefined;
    }
    if (!failed && !interruptedRow) tool.readLines = readLinesOf(tool, output, meta);
    this.applyToolQuestion(tool, { settled: true, failed, interrupted: interruptedRow, errorCode: options.errorCode });
    tool.endedAt = ts;
    // 图片结果：`read_image` 回带一个 image 内容块，句柄由调用方异步换字节。
    // Office 行只显示文本，不为隐藏的页面图发起读取或运输图片字节。
    const imageRefs = tool.extra?.kind === "office" ? [] : imageAttachments(options.content);
    return { failedRow, imageRefs };
  }

  /** 发一条工具段更新；子调用列表用新数组与浅拷贝子项，避免后续变更改写已发帧。 */
  private emitToolSegment(message: MessageView, segment: Extract<Segment, { kind: "tool" }>): void {
    if (this.replaying) return;
    const tool: ToolCallView = { ...segment.tool };
    if (tool.subCalls !== undefined) tool.subCalls = tool.subCalls.map((sub) => ({ ...sub }));
    this.emit({ type: "message/segment", messageId: message.id, segment: { ...segment, tool } as Segment });
  }

  private attachPtcSubCalls(tool: ToolCallView, rootCallId: string): void {
    const subCalls = this.ptcTrees.get(rootCallId)?.list(rootCallId);
    if (subCalls?.length) tool.subCalls = subCalls;
    else delete tool.subCalls;
  }

  /** 单项更新也保留完整宿主快照；历史重放末尾和整批中断没有单独的变更项。 */
  private refreshPtcRoot(rootCallId: string, changed?: ToolCallView): void {
    if (this.replaying && changed) return;
    const entry = this.toolSegments.get(rootCallId);
    if (!entry) return;
    const message = this.byId.get(entry.messageId);
    const segment = message?.segments.find((candidate) => candidate.id === entry.segmentId);
    if (!message || !segment || segment.kind !== "tool") return;
    const previousLength = segment.tool.subCalls?.length ?? 0;
    this.attachPtcSubCalls(segment.tool, rootCallId);
    if (!changed) {
      this.emitToolSegment(message, segment);
      return;
    }
    const calls = segment.tool.subCalls;
    const index = calls?.indexOf(changed) ?? -1;
    if (!calls || index < 0) return; // 游离子树随尚未到达的祖先一起发布。
    // 挂接只新增一条边，不移动已有项。先序清单的新增部分一定是从该项开始的连续子树。
    this.emitPtcSubCalls(message, segment, index, calls.length - previousLength);
  }

  private emitPtcSubCalls(
    message: MessageView,
    segment: Extract<Segment, { kind: "tool" }>,
    index: number,
    inserted = 0,
  ): void {
    const calls = segment.tool.subCalls;
    if (!calls || index < 0) return;
    this.emit({
      type: "message/subCalls", messageId: message.id, segmentId: segment.id, index,
      insert: inserted > 0,
      subCalls: calls.slice(index, index + (inserted || 1)).map(sub => ({ ...sub })),
    });
  }

  /** 网络事件和历史重放共用。只更新根段；子调用永远不走根产物登记。 */
  private applyPtcDispatch(event: SessionWireEvent, data: Record<string, unknown>): void {
    const settled = event.type === "tool/ptc-dispatch";
    const fields = parsePtcDispatchData(data, settled);
    if (!fields) return;
    const { rootCallId, parentCallId, subCallId, name, argsRaw, content } = fields;
    const tree = this.ptcTrees.get(rootCallId) ?? new PtcDispatchTree();
    const previous = tree.get(parentCallId, subCallId);
    if (previous ? !settled : !tree.accepts(parentCallId, subCallId)) return;
    this.ptcTrees.set(rootCallId, tree);
    if (!settled) {
      if (name === "todo_write") this.todoHistory.recordCall(subCallId, event.seq);
      const tool = this.runningTool(subCallId, name, argsRaw, event.time, parentCallId);
      this.applyToolQuestion(tool, { settled: false, failed: false, interrupted: false });
      tree.attach(parentCallId, tool);
      this.ptcRunningRoots.add(rootCallId);
      this.refreshPtcRoot(rootCallId, tool);
      return;
    }

    const tool: ToolCallView = {
      id: subCallId, parentCallId, name, title: "", status: "running",
      input: argsRaw, startedAt: previous?.startedAt,
    };
    const { imageRefs } = this.settleToolView(tool, event.time, blocksToText(content), fields.isError, fields.meta, {
      content, errorCode: fields.errorCode, errorName: fields.errorName,
      interrupted: fields.errorCode === "interrupted",
    });
    tree.attach(parentCallId, tool);
    if (!tree.running.size) this.ptcRunningRoots.delete(rootCallId);
    let published = false;
    if (imageRefs.length) {
      tool.images = imageRefs.map(() => "");
      this.loadImagesThrottled(imageRefs, (images) => {
        // 同一 id 可能已被新结果或另一轮历史重折替换；旧图片不能写回新记录。
        if (this.ptcTrees.get(rootCallId)?.get(parentCallId, subCallId) !== tool) return;
        tool.images = images;
        // 同步命中时本次结果帧已经带上图像，不重复下发同一项。
        if (published) this.refreshPtcRoot(rootCallId, tool);
      });
    }
    this.refreshPtcRoot(rootCallId, tool);
    published = true;
  }

  /** 步骤关闭时只收所属子树；轮尾仍兜底收掉没有根坐标的游离调用。 */
  private interruptPtcSubcalls(ts: number, owner?: Required<StepCoordinates>): Set<string> {
    const touched = new Set<string>();
    for (const id of this.ptcRunningRoots) {
      if (owner) {
        const entry = this.toolSegments.get(id);
        if (entry?.turn !== owner.turn || entry.step !== owner.step) continue;
      }
      this.ptcRunningRoots.delete(id);
      const tree = this.ptcTrees.get(id);
      if (!tree) continue;
      for (const tool of tree.running) {
        this.settleToolView(tool, ts, "", true, undefined, {
          interrupted: true, errorCode: "interrupted", errorName: "Interrupted",
        });
      }
      tree.running.clear();
      touched.add(id);
    }
    return touched;
  }

  /**
   * 某条工具行应有的待办差异；不属于成功的 `todo_write` 时返回 undefined。
   *
   * `hasMore` 参与官方 `todoDiffModel` 的不可比较判据：窗口外可能还有更早的写入时，
   * 不能把「当前窗口里没见到上一份」说成首次记录。
   */
  private todoChangesOf(tool: ToolCallView): TodoChanges | undefined {
    if (tool.name !== "todo_write" || tool.status !== "ok") return undefined;
    return todoChangesFromArgs(tool.input ?? "", this.todoHistory.baselineOf(tool.id), this.hasMore);
  }

  /**
   * `hasMore` 变化但没有新事件可重折时，重算成功待办行的差异并只推变化的段。
   *
   * 典型场景：最后一页历史没有新事件，只把 `hasMore` 翻成 false——原先显示
   * 「旧清单不可用」的首次写入现在应能确定是首次记录并列出新增项。
   */
  private refreshTodoChanges(): void {
    // 只遍历一次消息 / 段落（不按 toolSegments 逐条 find，避免长会话退化成 O(n²)）。
    for (const message of this.messages) {
      for (const segment of message.segments) {
        if (segment.kind !== "tool") continue;
        const tools = [segment.tool, ...(segment.tool.subCalls ?? [])];
        for (const [i, tool] of tools.entries()) {
          if (tool.name !== "todo_write" || tool.status !== "ok") continue;
          const next = this.todoChangesOf(tool);
          if (JSON.stringify(next) === JSON.stringify(tool.todoChanges)) continue;
          tool.todoChanges = next;
          if (i === 0) this.emitToolSegment(message, segment);
          else this.emitPtcSubCalls(message, segment, i - 1);
        }
      }
    }
    this.projectedHasMore = this.hasMore;
  }

  /**
   * 给「窗口外的 tool/result」补一张卡片。
   *
   * 工具名拿不到（call 事件被截断），所以标题留空、detail 用 callId——与官方的
   * 处理一致（`argsRaw === ""` 时 summary 就是 callId）。宁可显示一条信息不全的
   * 记录，也不要静默丢弃：用户看到的「工具结果不见了」比「工具名不知道」难查得多。
   */
  private orphanToolCall(
    ts: number,
    callId: string,
    output: string,
    isError: boolean,
    seq: number,
    meta: unknown,
    content?: ContentBlock[],
    errorCode?: string,
    coordinates: StepCoordinates = {},
    errorName?: string,
  ): void {
    const message = this.ensureAssistantMessage(ts);
    if (this.toolSegments.has(callId)) return;
    const tool: ToolCallView = {
      id: callId,
      name: "",
      title: "",
      detail: callId,
      status: "running",
      output: parseToolResult(output),
      startedAt: ts,
    };
    this.attachPtcSubCalls(tool, callId);
    const segment: Segment = { kind: "tool", id: `tool:${callId}`, tool };
    this.pushSegment(message, segment, coordinates.step);
    this.toolSegments.set(callId, {
      messageId: message.id,
      segmentId: segment.id,
      turn: coordinates.turn ?? this.currentTurn,
      step: segment.step,
    });
    this.emit({ type: "message/append", messageId: message.id, segment });
    this.settleTool(message, segment as Extract<Segment, { kind: "tool" }>, ts, output, isError, meta, {
      content,
      errorCode,
      errorName,
      seq,
      turn: coordinates.turn,
    });
  }

  /**
   * 中止本轮：为所有**仍在运行**的工具调用合成一个中断结果。
   *
   * 官方语义（`projectBlock`）：只有未结算的调用会被合成，结果是
   * `isError: true` + `error.code === 'interrupted'`，而界面把它渲染成
   * **stopped**（警告色）而不是 error——中断不是工具的失败。
   *
   * @returns 是否有调用被合成（界面据此决定要不要重绘）。
   */
  private synthesizeInterrupted(ts: number): boolean {
    let changed = false;
    const touched = this.interruptPtcSubcalls(ts);
    const settledRoots = new Set<string>();
    for (const [, entry] of this.toolSegments) {
      const message = this.byId.get(entry.messageId);
      const segment = message?.segments.find((s) => s.id === entry.segmentId);
      if (!message || !segment || segment.kind !== "tool") continue;
      if (segment.tool.status !== "running" && segment.tool.status !== "pending") continue;
      settledRoots.add(segment.tool.id);
      this.settleTool(message, segment as Extract<Segment, { kind: "tool" }>, ts, "", true, undefined, {
        interrupted: true,
        // 官方合成的中断结果带 `{ name: "Interrupted", code: "interrupted" }`：
        // `present` 的空内容失败正文要据此回退为 `Interrupted: interrupted`。
        errorName: "Interrupted",
        errorCode: "interrupted",
      });
      changed = true;
    }
    for (const rootCallId of touched) {
      if (settledRoots.has(rootCallId)) continue;
      const entry = this.toolSegments.get(rootCallId);
      if (!entry) continue;
      this.refreshPtcRoot(rootCallId);
      changed = true;
    }
    return changed;
  }

  /**
   * 记下本轮**产生**的文件（成功的写类调用）。
   *
   * 与 `deliverables/presented`（`present` 工具的显式申报）是两条独立来源，官方
   * 也分开算：这一条不依赖模型记得在收尾正文里点名。
   *
   * 每一条是**一次操作**：官方 `DeliverablesTurnData.produced` 同样保留 path、
   * 别名 `argumentPath` 与结算 seq，展示时才按 path 首次出现去重。这里不做去重，
   * 否则同一路径的多个参数别名会丢，正文行内代码的唯一匹配就少一份证据。
   *
   * 目标按官方 `mutationResultPath` 三档取值（与工具行的回退不同）：
   * 结果没有自有 `path` 时回退参数拼写；记录值无效时只有绝对参数才保留。
   * 只有根级 `tool/call` 会进入这里——PTC 分发子调用没有自己的 `tool/call`，
   * 因而不会被重新计成根产物。
   *
   * 用 `message/upsert` 整体下发：`produced` 是消息级字段，`message/segment`
   * 只更新单段，界面收不到它。
   */
  private rememberProduced(
    message: MessageView,
    tool: ToolCallView,
    isError: boolean,
    meta: unknown,
    seq: number | undefined,
    turn: number | undefined,
  ): void {
    if (isError || seq === undefined) return;
    // 只有根级 `tool/call` 是产物的定义来源：带 parentCallId 的嵌套调用不重新计成
    // 根产物（官方 `deliverablesDefinition` 只消费根 `tool/call`）。
    if (tool.parentCallId !== undefined) return;
    // `apply_patch` 可同时产出多个文件：按执行器解析的补丁目标逐个登记（新增 / 更新
    // 登记文件本身，移动登记目标，删除不登记）；其余工具仍只产出一个路径。
    const argumentPaths = producedPaths(tool.name, tool.input ?? "");
    if (argumentPaths.length === 0) return;
    const list = message.produced ?? [];
    let changed = false;
    for (const argumentPath of argumentPaths) {
      const path = mutationResultPath(argumentPath, meta);
      if (path === null) continue;
      // 同一结果重复投递（迟到重放）不应再登记一次；不同调用即使落在同一 seq 也各自保留。
      if (
        list.some(
          (operation) =>
            operation.seq === seq &&
            operation.path === path &&
            operation.argumentPath === (path === argumentPath ? undefined : argumentPath),
        )
      ) {
        continue;
      }
      list.push({
        path,
        ...(path === argumentPath ? {} : { argumentPath }),
        seq,
        ...(turn === undefined ? {} : { turn }),
      });
      changed = true;
    }
    if (!changed) return;
    message.produced = list;
    this.emit({ type: "message/upsert", message: { ...message } });
    // 新路径进芯片了：安排一次分类（去抖），让删除线/存在性跟上来
    this.scheduleFileKinds();
  }

  /**
   * 记下当前的重试提示节点 id（`llm/retry` 建的），`llm/retry-started` 时收掉。
   *
   * 用「一个常驻节点、内容原地更新」而不是每次重试都追加一条：连续重试会产生
   * 一串几乎一样的提示，把对话刷满。id 固定 ⇒ 同一条事件重放也不会堆叠。
   */
  private retrySegmentId: string | undefined;

  /** 显示（或更新）「模型正在重试」提示。 */
  private setRetryNotice(event: SessionWireEvent, text: string): void {
    const message = this.ensureAssistantMessage(event.time);
    const id = "llm-retry";
    const index = message.segments.findIndex((segment) => segment.id === id);
    const segment: Segment = { kind: "notice", id, level: "warn", text };
    if (index >= 0) {
      message.segments[index] = segment;
      this.emit({ type: "message/segment", messageId: message.id, segment });
    } else {
      this.pushSegment(message, segment);
      this.emit({ type: "message/append", messageId: message.id, segment });
    }
    this.retrySegmentId = id;
  }

  /** 收掉「模型正在重试」提示（重试成功、下一条请求开始）。 */
  private clearRetryNotice(): void {
    if (this.retrySegmentId === undefined) return;
    const id = this.retrySegmentId;
    this.retrySegmentId = undefined;
    for (const message of this.messages) {
      const index = message.segments.findIndex((segment) => segment.id === id);
      if (index < 0) continue;
      message.segments.splice(index, 1);
      this.emit({ type: "message/upsert", message: { ...message } });
      return;
    }
  }

  /**
   * 按段 id 找一张交互卡——**跨消息**找，不只看当前回合那条。
   *
   * 重投递的落点不一定是当初那条消息：请求重投时那个回合可能早已结束
   * （`ensureAssistantMessage` 会给出新回合的消息）。只在那一条里找就会
   * 画出第二张卡，而第一张永远没人点。审批与提问共用这个入口去重。
   */
  private findInteractionCard(id: string): { message: MessageView; segment: Segment } | undefined {
    for (const message of this.messages) {
      const segment = message.segments.find((candidate) => candidate.id === id);
      if (segment) return { message, segment };
    }
    return undefined;
  }

  /**
   * 追加一个审批卡片到当前回合。
   *
   * 同一个 `requestId` **重复投递只更新、不重加**（与 `addQuestion` 同口径）：
   * 宿主会在「有窗口绑上这个会话」时回放还没结算的请求（见 `controller.heldEvents`），
   * 第二个窗口、或者切走再切回来都会走到这里——不去重就会画出两张一样的审批卡，
   * 而且两张都得分别答复（另一张永远没人点）。
   */
  addApproval(approval: ApprovalView): void {
    const id = `ap:${approval.requestId}`;
    const existing = this.findInteractionCard(id);
    if (existing && existing.segment.kind === "approval") {
      existing.segment.approval = approval;
      const updated = { ...existing.segment, approval: { ...approval } } as Segment;
      this.rememberInteraction(updated, existing.message.id);
      this.emit({
        type: "message/segment",
        messageId: existing.message.id,
        segment: updated,
      });
      return;
    }
    const message = this.ensureAssistantMessage(Date.now());
    const segment: Segment = { kind: "approval", id, approval };
    this.pushSegment(message, segment);
    this.rememberInteraction(segment, message.id);
    this.emit({ type: "message/append", messageId: message.id, segment });
  }

  /**
   * 结算一张审批卡：**整段摘掉，什么都不留**（用户 2026-09-26 口径）。
   *
   * 官方把审批做成输入区上的待办面板（`dsh-client-ui-approval` 的 `ApprovalPanel`），
   * 答完整个面板就不见了，会话记录里没有这一笔。本扩展此前把它折成消息里的一段，
   * 于是允许 / 拒绝之后那张卡还留在流里、只有重载会话才看不见（审批不是 durable
   * 事件，重放不回）——两处不一致正是这次要统一的东西。三条结算路径都归到这里：
   * 本窗口答复（`controller.answerApproval`）、另一个窗口答了（会话日志
   * `approval/decided`，经 `dropApprovalByCallId`）、Host 撤回（`cancelEvent`）。
   *
   * 摘完只剩一条**什么都没有**的助手消息时，那条消息也一并去掉：审批卡常常独占一条
   * 消息（`addApproval` 走 `ensureAssistantMessage`，重投递 / 重折之后那条消息可能
   * 正是为它新建的），只摘段的话界面上会留一行空行（时间与分支按钮那一行）。
   */
  dropApprovalCard(requestId: string): void {
    this.dropDecisionCard((segment) => segment.kind === "approval" && segment.approval.requestId === requestId);
  }

  /** 授权问卷也只在等待时展示；回退为通用问卷的题目仍保留答复记录。 */
  private dropApprovalQuestionCard(requestId: string): void {
    this.dropDecisionCard((segment) => segment.kind === "question" && segment.question.requestId === requestId);
  }

  private dropDecisionCard(matches: (segment: Segment) => boolean): void {
    for (const message of [...this.messages]) {
      const at = message.segments.findIndex(matches);
      if (at < 0) continue;
      const [removed] = message.segments.splice(at, 1);
      // `interactionCards` 里那份副本是 `refold()` 末尾用来把卡片补回消息流的：
      // 不清的话下一次重折（翻页 / 重连 / 跟随快照）又把它补回来。
      if (removed) this.interactionCards.delete(removed.id);
      if (this.hasVisibleContent(message)) {
        this.emit({ type: "message/upsert", message: { ...message } });
        continue;
      }
      // 空壳消息要连模型一起去掉：只发帧不改模型的话，下一次整份 `messages/reset`
      // 会把这条空行带回来（那时界面上就是「答完消失、重载又冒出来」）
      this.messages = this.messages.filter((existing) => existing !== message);
      this.byId.delete(message.id);
      this.emit({ type: "message/remove", messageId: message.id });
    }
  }

  /**
   * 这条助手消息摘掉交互段之后还剩不剩能画的东西（`dropApprovalCard` 用它决定
   * 要不要把整条消息也去掉）。
   *
   * 判据对着 `webview/components/Message.tsx` 的**消息级**渲染项逐个列：段、图片
   * 文件（由 `produced` / `deliverables` 推出）、改动文件卡片、本轮改动行、交付行、
   * 错误提示、轮尾用时。`usage` / `model` 不算：它们只是账本数据，不占这一行的位置
   * （上下文占用条读的是最后一条消息的 `usage`，这条空壳被去掉后它会退回上一条的值，
   * 下一个 step 的事件就会补上）。**只认助手消息**：用户消息的正文在 `text` 上，
   * 而审批段只会挂到助手消息。
   */
  private hasVisibleContent(message: MessageView): boolean {
    if (message.role !== "assistant") return true;
    return (
      message.segments.length > 0 ||
      message.error !== undefined ||
      message.changes !== undefined ||
      message.streaming === true ||
      message.turnStats !== undefined ||
      (message.produced?.length ?? 0) > 0 ||
      (message.deliverables?.length ?? 0) > 0
    );
  }

  /**
   * 按工具调用 id 摘掉一张审批卡（会话日志 `approval/decided` 的入口，见
   * `applyEvent`）：另一个窗口答的审批，本窗口只能从会话日志知道结果。
   *
   * `callId` 缺失（asker 没给）时退化成「本会话唯一在等的那张」——Agent 一轮
   * 只会挂起一次审批，这个兜底不会张冠李戴。
   */
  dropApprovalByCallId(callId: string | undefined): void {
    let fallback: string | undefined;
    for (const message of this.messages) {
      for (const segment of message.segments) {
        if (segment.kind !== "approval") continue;
        if (callId !== undefined && segment.approval.callId === callId) {
          this.dropApprovalCard(segment.approval.requestId);
          return;
        }
        if (segment.approval.callId === undefined) fallback = segment.approval.requestId;
      }
    }
    if (callId === undefined && fallback) this.dropApprovalCard(fallback);
  }

  /**
   * 本会话里**还没有答案**、且题目 id 被 `ids` 全覆盖的那张问卷卡（从后往前找）。
   *
   * 不要求它还在 `waiting`：另一个窗口答完时，网关先把请求撤回（本窗口那张卡
   * 已经是 `cancelled`），工具结果带着答案随后才进会话日志——它仍然是「这次提问
   * 对应的那张卡」。
   */
  private unansweredQuestionCoveredBy(ids: readonly string[]): Extract<Segment, { kind: "question" }> | undefined {
    const wanted = new Set(ids);
    for (let index = this.messages.length - 1; index >= 0; index -= 1) {
      const segments = this.messages[index].segments;
      for (let at = segments.length - 1; at >= 0; at -= 1) {
        const segment = segments[at];
        if (segment.kind !== "question" || segment.question.answers || segment.question.items.some(item => item.intent)) continue;
        if (this.interactionCards.get(segment.id)?.questionCallId !== undefined) continue;
        if (segment.question.items.every((item) => wanted.has(item.id))) return segment;
      }
    }
    return undefined;
  }

  /**
   * 折出/刷新 `ask_user_question` 工具节点上那份**问卷记录**。
   *
   * 题目来自调用参数、答案来自工具结果——两份都是 durable 事件，所以这条记录
   * 经过任何一次 `refold()`（重载 / 重连 / 加载更早的历史）都折得回来。这正是
   * 「会话重载后问卷节点消失」的修法：以前那张卡只由 waterfall 建，而 waterfall
   * 不在会话日志里。
   *
   * 只在**已收场**时给记录（等待回答期间输入区接管的是那条 `question` 段，工具行
   * 照旧画「运行中」）；`localQuestionVerdicts` 兜住「本窗口刚答完、结果还没到」的
   * 那一小段。认不出题目或失败码不属于「没人回答」时一律不给记录——退回通用
   * IN/OUT，错误原文才不会被一张记录卡盖掉（官方对非 ASK_* 的失败同样不画卡）。
   */
  private applyToolQuestion(
    tool: ToolCallView,
    facts: { settled: boolean; failed: boolean; interrupted: boolean; errorCode?: string },
  ): void {
    if (tool.name !== "ask_user_question") return;
    const items = questionItemsFromArgs(tool.input ?? "");
    if (!items) {
      // 参数缺失时没有工具记录可承载答案，才需要按题号回填独立卡。
      if (facts.settled && !facts.failed && tool.output) this.applyQuestionAnswers(tool.output);
      return;
    }
    if (facts.settled) {
      // durable 事实到了：本地那份判定退休（同一个 callId 只会结算一次）
      this.localQuestionVerdicts.delete(tool.id);
      const answers = facts.failed ? undefined : questionAnswersFromResult(tool.output ?? "");
      tool.question = answers
        ? { requestId: tool.id, items, state: "answered", answers }
        : facts.failed && (facts.interrupted || isUnansweredQuestionCode(facts.errorCode))
          ? { requestId: tool.id, items, state: "cancelled" }
          : undefined;
      // 只在确有记录时摘卡。重放时交互卡暂不在消息流中，留到 restoreInteractionCards 对位。
      if (tool.question && !this.replaying) this.dropPromotedQuestionCard(tool);
      return;
    }
    // 已经结算过的节点不再被「运行中」的事实改写：迟到的 `tool/call` 重放（或流式
    // 块尾）不能把刚折出来的记录清掉——那正是「节点又空了」的另一种来源。
    if (tool.status !== "running" && tool.status !== "pending") return;
    const local = this.localQuestionVerdicts.get(tool.id);
    tool.question = local
      ? {
          requestId: tool.id,
          items,
          state: local.state,
          ...(local.answers ? { answers: local.answers } : {}),
        }
      : undefined;
  }

  /** 请求不带调用 ID。首次按题目匹配最近的调用，一旦认领就只跟随那次调用。 */
  private askUserToolOwning(
    items: readonly QuestionItemView[],
    callId?: string,
  ): { message: MessageView; segment: Extract<Segment, { kind: "tool" }>; tool: ToolCallView } | undefined {
    for (let index = this.messages.length - 1; index >= 0; index -= 1) {
      const message = this.messages[index];
      for (let at = message.segments.length - 1; at >= 0; at -= 1) {
        const segment = message.segments[at];
        if (segment.kind !== "tool") continue;
        if (matchesQuestion(segment.tool, items, callId)) return { message, segment, tool: segment.tool };
        const subCalls = segment.tool.subCalls ?? [];
        for (let subAt = subCalls.length - 1; subAt >= 0; subAt -= 1) {
          const child = subCalls[subAt];
          if (matchesQuestion(child, items, callId)) return { message, segment, tool: child };
        }
      }
    }
    return undefined;
  }

  /**
   * 把一条已经收场的问卷段**并进承载它的工具节点**：记录写进工具节点的
   * `question`，那条独立段从消息流里摘掉。
   *
   * 用户 2026-09-24 口径：答案与问卷是同一个节点，不再单独开一个——而且工具节点是
   * durable 折出来的，重载之后记录照样在。没有承载者（计划审阅、工具调用落在跟随
   * 窗口外）时返回 `false`，调用方照旧把记录留在流里，绝不静默丢记录。
   *
   * 工具**已结算**时不覆盖它的记录（durable 事实权威，`settleTool` 刚折过）；
   * 还在跑才写本地那份判定，并记进 `localQuestionVerdicts` 供重折复原。
   */
  private promoteQuestionToTool(
    question: QuestionView,
    verdict: { state: "answered" | "cancelled"; answers?: Record<string, QuestionAnswerView> },
  ): boolean {
    const { items, requestId } = question;
    const owner = this.askUserToolOwning(items, this.interactionCards.get(`q:${requestId}`)?.questionCallId);
    if (!owner) return false;
    const { tool } = owner;
    if (tool.status === "running" || tool.status === "pending") {
      this.localQuestionVerdicts.set(tool.id, {
        state: verdict.state,
        ...(verdict.answers ? { answers: verdict.answers } : {}),
      });
      const owned = questionItemsFromArgs(tool.input ?? "") ?? [...items];
      tool.question = {
        requestId: tool.id,
        items: owned,
        state: verdict.state,
        ...(verdict.answers ? { answers: verdict.answers } : {}),
      };
      if (tool !== owner.segment.tool) {
        this.emitPtcSubCalls(owner.message, owner.segment, owner.segment.tool.subCalls?.indexOf(tool) ?? -1);
      } else {
        this.emitToolSegment(owner.message, owner.segment);
      }
    }
    // 只有一个**确实带着记录**的工具节点才能替这条段发言：已结算却是别的失败
    // （例如 `DELEGATED_CALLER`）时工具节点上没有记录，摘掉段就等于把这次提问
    // 从界面上抹掉——宁可留着独立那段。
    if (!tool.question) return false;
    this.dropDecisionCard(segment => segment.kind === "question" && segment.question.requestId === requestId);
    return true;
  }

  /** 已认领的卡按调用 ID 收场；请求早于工具到达时，才用题目匹配。 */
  private dropPromotedQuestionCard(tool: ToolCallView): void {
    if (!this.interactionCards.size) return;
    this.dropDecisionCard(segment => segment.kind === "question" &&
      matchesQuestion(tool, segment.question.items, this.interactionCards.get(segment.id)?.questionCallId));
  }

  /**
   * 从 `ask_user_question` 的工具结果里取出用户答案，收掉对应的问卷卡。
   *
   * **这是「问卷答完了」的权威判据之一**（会话监听侧）：工具的返回值就是
   * `{answers:[{id, selected, custom?}]}` 的 JSON 文本（见 `dsh-tool-ask-user`
   * 的 `output.render`），与是哪个窗口答的无关。本窗口没在等这张卡（水瀑重投递
   * 前就处理过答案，或答案属于更早的提问）时按「题目 id 集合」记下来，卡片补建
   * 时直接建成已答完（见 `addQuestion`）。
   */
  private applyQuestionAnswers(text: string): void {
    const answers = questionAnswersFromResult(text);
    if (!answers) return;
    const ids = Object.keys(answers);
    // 只在答案**覆盖了这道题的全部题目 id**时才认领（见
    // `unansweredQuestionCoveredBy`）：跟随窗口里可能混着更早一轮的提问结果，
    // 光看「有没有在等的卡」会张冠李戴。
    const target = this.unansweredQuestionCoveredBy(ids);
    if (target) {
      // 收场（并由 `resolveQuestion` 把它并进承载它的工具节点，见 promoteQuestionToTool）
      this.resolveQuestion(target.question.requestId, answers);
      return;
    }
    // 没有可承载结果的工具记录，也没有待收场的卡；仅供迟到的独立请求使用。
    this.answeredQuestions.set(questionKeyOf(ids.map((id) => ({ id }))), answers);
  }

  /** 追加一个提问卡片到当前回合。 */
  addQuestion(question: QuestionView): void {
    const id = `q:${question.requestId}`;
    const existing = this.findInteractionCard(id);
    if (existing && existing.segment.kind === "question") {
      // 已经收场的卡片不被重投递改回 waiting（服务端只在请求**还没结算**时重投递，
      // 这一步是純防御；真出现只会把用户答完的卡片又变回可编辑）
      if (existing.segment.question.state !== "waiting") return;
      existing.segment.question = question;
      const updated = { ...existing.segment, question: { ...question } } as Segment;
      this.rememberInteraction(updated, existing.message.id);
      this.emit({ type: "message/segment", messageId: existing.message.id, segment: updated });
      return;
    }
    // 这组题目已经由某个 `ask_user_question` 工具节点承载、而且**那个节点上已经有
    // 记录**（durable 结果带回的答案，或中止 / 撤回的收场）时不再建卡：记录就在工具
    // 节点上，再建一条独立段就是同一个提问两个节点（见 promoteQuestionToTool）。
    //
    // 只认「节点上确实有记录」，不看题目 id 集合本身：节点还在跑说明这是**新的一次**
    // 提问（题目 id 恰好与前一次重合），那一次该照常建卡接管输入区。
    const key = questionKeyOf(question.items);
    const owner = this.askUserToolOwning(question.items);
    if (owner?.tool.question) {
      this.answeredQuestions.delete(key);
      return;
    }
    // 会话监听已经判定这次提问答过了（服务端重投递 waterfall 与本窗口收到
    // 工具结果有先后）：直接建成「已答完」，别再把输入区占住。
    const known = owner || question.items.some(item => item.intent) ? undefined : this.answeredQuestions.get(key);
    const resolved: QuestionView = known
      ? { ...question, state: "answered", answers: known }
      : question;
    this.answeredQuestions.delete(key);
    const message = this.ensureAssistantMessage(Date.now());
    const segment: Segment = { kind: "question", id, question: resolved };
    this.pushSegment(message, segment);
    this.rememberInteraction(segment, message.id, owner?.tool.id);
    this.emit({ type: "message/append", messageId: message.id, segment });
  }

  /**
   * 收掉一张提问卡片。`answers` 是**用户当时选了什么**（展开记录要显示它）。
   *
   * 三种到达方式共用这里（见 `controller.onEventFrame` 的 `cancel` 与
   * `applyEvent` 的 `tool/result`）：本窗口提交、另一个窗口提交后 Host 撤回、
   * 以及会话日志里这次 `ask_user_question` 工具的结果回来。
   */
  resolveQuestion(requestId: string, answers?: Record<string, QuestionAnswerView>): void {
    for (const message of this.messages) {
      const segment = message.segments.find(
        (s) => s.kind === "question" && s.question.requestId === requestId,
      );
      if (!segment || segment.kind !== "question") continue;
      // 授权意图没有「记录」形态：答复即摘卡（与普通工具审批同口径）。
      if (approvalIntentOf(segment.question.items)) {
        this.dropApprovalQuestionCard(requestId);
        return;
      }
      if (answers) {
        // **有答案就是答过了**，哪怕先收到过 `cancel`：另一个窗口答完之后，网关
        // 先撤回请求（本窗口只看到「被撤回」），工具结果带着答案随后进会话日志。
        // 这里要把状态从 `cancelled` 纠正回 `answered`，否则记录里会写着
        // 「已取消」却列着一堆答案。
        segment.question.state = "answered";
        segment.question.answers = answers;
      } else if (segment.question.state === "waiting") {
        segment.question.state = "answered";
      }
      const updated = { ...segment, question: { ...segment.question } } as Segment;
      // 这组题目由某个 `ask_user_question` 工具节点承载时，记录写进那个节点、这条
      // 独立段退出消息流（用户 2026-09-24 口径：答案与问卷合并成一个节点，而且
      // 重载后工具节点还折得回来）。承载者不在（计划审阅、调用落在窗口外）就照旧。
      if (this.promoteQuestionToTool(segment.question, { state: "answered", answers })) return;
      // 记录「已经答过」也要进那份副本：重折补回来的必须是记录，
      // 不能又变成一张等着答复的卡（见 `interactionCards`）
      this.rememberInteraction(updated, message.id);
      this.emit({
        type: "message/segment",
        messageId: message.id,
        segment: updated,
      });
      return;
    }
  }

  /**
   * 把一次**没被回答**的交互收场。
   *
   * 两条到达方式共用这里：Host 撤回 waterfall（另一个客户端答了、轮次中止、
   * Agent Context 释放），以及**用户自己撤掉**（计划审阅卡的「去聊天里说」→
   * 控制器回 `ASK_CANCELLED`，见 `controller.ts` 的 `cancelQuestion`）。
   *
   * 撤回不等于「答过了」：提问标成 `cancelled`（没人回答过），审批则**整段摘掉**
   * ——它没有「记录」形态，撤回与答复在看得到的层面上是同一件事（见
   * `dropApprovalCard`）。两者都必须离开 `waiting`，否则输入区一直挂着一张永远
   * 等不到结果的卡片（用户 2026-09-15 报的多窗口问卷问题）。
   */
  cancelEvent(requestId: string): void {
    for (const message of this.messages) {
      const segment = message.segments.find(
        (s) =>
          (s.kind === "question" && s.question.requestId === requestId) ||
          (s.kind === "approval" && s.approval.requestId === requestId),
      );
      if (!segment) continue;
      if (segment.kind === "question") {
        if (approvalIntentOf(segment.question.items)) {
          this.dropApprovalQuestionCard(requestId);
          return;
        }
        if (segment.question.state !== "waiting") return;
        segment.question.state = "cancelled";
        const updated = { ...segment, question: { ...segment.question } } as Segment;
        // 与答复同一条口径：工具节点承载的问卷并进那个节点（撤回收场在这里就落定，
        // 随后工具结果回来时按 durable 事实再纠正一次——另一个窗口答完的顺序正是这样）
        if (this.promoteQuestionToTool(segment.question, { state: "cancelled" })) return;
        this.rememberInteraction(updated, message.id);
        this.emit({
          type: "message/segment",
          messageId: message.id,
          segment: updated,
        });
        return;
      }
      if (segment.kind === "approval") {
        // 审批的撤回与答复在看得到的层面是同一件事：卡片摘掉（见 `dropApprovalCard`）。
        // 用户 2026-09-26 口径——撤回本质是别人答了，留半张卡正是此前不一致的来源。
        this.dropApprovalCard(segment.approval.requestId);
        return;
      }
    }
  }
}
