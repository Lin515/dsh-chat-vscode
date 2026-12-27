/**
 * 「Agent 改动」对比：逐文件对比的形状校验 + 两侧文本的拼法 + 两端接线。
 *
 * 背景：文件芯片默认「看改动」走的是 VS Code git 的工作区对比，**提交之后就什么都
 * 看不到**。DSH 的 Host 在 Session 存活期间另有本轮快照（`/api/changes.diff`），
 * 与官方 web 端复查面板同一份契约；这里钉住把它铺成对比窗口两段文本的规则：
 *
 *  1. 路由回来的是 hunk（不是两整份文件），形状不对就整份丢弃；
 *  2. 整份新建 / 删除 / 粗粒度直接由 hunk 拼整侧；
 *  3. 两边都在时，只有当前文件逐行对得上每个 hunk 的 new 侧才回填整份；
 *  4. 对不上就退化成片段（带省略标记），绝不把另一版内容冒充成本轮上下文；
 *  5. 改动卡片 / 交付行把清单下标带下来，宿主才会去走这条新路。
 *  6. 回填读的是**该轮记录根**下的文件（工作树里跑的那一轮不是创建目录），且只有
 *     有效摘要 + 有效下标才给出可信目标；拿不到时不猜路径打开。
 *
 * 运行：npm test（已在 esbuild.scripts.mjs 的 entries 里登记）
 */
import assert from "node:assert";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as vscode from "vscode";
import { buildAgentDiffTexts, decodeChangesDiff, type AgentDiff } from "../src/dsh/changesDiff";
import { HostFileAccess, sameExecutionPath } from "../src/dsh/remoteFiles";

const SRC = join(process.cwd(), "src");
const omitted = (lines: number) => `GAP ${lines}`;

// ---------- 1. 形状校验：验不过就整份丢弃 ----------

const text = {
  kind: "text",
  path: "src/a.ts",
  display: "src/a.ts",
  before: true,
  after: true,
  coarse: false,
  hunks: [
    { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [" a", "-b", "+B"] },
  ],
};

{
  assert.deepStrictEqual(decodeChangesDiff(text), text, "合规的文本对比应原样解出");
  assert.deepStrictEqual(
    decodeChangesDiff({ kind: "binary", path: "a.png", display: "a.png" }),
    { kind: "binary", path: "a.png", display: "a.png" },
    "二进制对比只带路径",
  );
  assert.deepStrictEqual(
    decodeChangesDiff({ kind: "oversized", path: "big.bin", display: "big.bin" }),
    { kind: "oversized", path: "big.bin", display: "big.bin" },
    "过大对比只带路径",
  );
}
console.log("changesDiff: 合规的文本 / 二进制 / 过大对比原样解出 ✓");

{
  const bad: [string, unknown][] = [
    ["非对象", "nope"],
    ["null", null],
    ["数组", []],
    ["缺 path", { ...text, path: "" }],
    ["缺 display", { ...text, display: undefined }],
    ["未知 kind", { ...text, kind: "patch" }],
    ["before 不是布尔", { ...text, before: "yes" }],
    ["coarse 缺失", { ...text, coarse: undefined }],
    ["hunks 不是数组", { ...text, hunks: {} }],
    ["hunk 坐标是负数", { ...text, hunks: [{ ...text.hunks[0]!, oldStart: -1 }] }],
    ["hunk 行没有标记", { ...text, hunks: [{ ...text.hunks[0]!, lines: ["a"] }] }],
    ["hunk 行不是字符串", { ...text, hunks: [{ ...text.hunks[0]!, lines: [1] }] }],
  ];
  for (const [label, value] of bad) {
    assert.strictEqual(decodeChangesDiff(value), null, `${label} 应整份丢弃`);
  }
}
console.log("changesDiff: 形状不合规的对比整份丢弃（半截对比比没有更误导） ✓");

// ---------- 2. 整份新建 / 删除 / 粗粒度：hunk 覆盖整侧 ----------

function textDiff(overrides: Partial<Extract<AgentDiff, { kind: "text" }>>): Extract<AgentDiff, { kind: "text" }> {
  return {
    kind: "text",
    path: "src/a.ts",
    display: "src/a.ts",
    before: true,
    after: true,
    coarse: false,
    hunks: [],
    ...overrides,
  };
}

{
  const created = textDiff({
    before: false,
    hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 2, lines: ["+a", "+b"] }],
  });
  assert.deepStrictEqual(buildAgentDiffTexts(created, undefined, omitted), {
    before: "",
    after: "a\nb\n",
    excerpt: false,
  });
}
console.log("changesDiff: 整份新建 → 左侧为空、右侧由 hunk 拼全 ✓");

{
  const deleted = textDiff({
    after: false,
    hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 0, lines: ["-a", "-b"] }],
  });
  assert.deepStrictEqual(buildAgentDiffTexts(deleted, undefined, omitted), {
    before: "a\nb\n",
    after: "",
    excerpt: false,
  });
}
console.log("changesDiff: 整份删除 → 右侧为空、左侧由 hunk 拼全 ✓");

{
  const coarse = textDiff({
    coarse: true,
    hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 1, lines: ["-a", "-b", "+x"] }],
  });
  assert.deepStrictEqual(buildAgentDiffTexts(coarse, undefined, omitted), {
    before: "a\nb\n",
    after: "x\n",
    excerpt: false,
  });
}
console.log("changesDiff: 粗粒度（超时降级）→ 全删 + 全增即是整侧 ✓");

// ---------- 3. 两边都在：当前文件对得上才回填整份 ----------

{
  const diff = textDiff({
    hunks: [
      {
        oldStart: 1,
        oldLines: 4,
        newStart: 1,
        newLines: 4,
        lines: [" a", "-b", "+B", " c", "-d", "+D"],
      },
    ],
  });
  const texts = buildAgentDiffTexts(diff, "a\nB\nc\nD\n", omitted);
  assert.deepStrictEqual(texts, {
    before: "a\nb\nc\nd\n",
    after: "a\nB\nc\nD\n",
    excerpt: false,
  });
}
console.log("changesDiff: 当前文件逐行对得上 → 回填 turn-start 全文 ✓");

{
  // Windows 的 CRLF：hunk 行尾带 \r，当前文件也是 CRLF；比较与输出都按行归一
  const diff = textDiff({
    hunks: [
      {
        oldStart: 1,
        oldLines: 2,
        newStart: 1,
        newLines: 2,
        lines: ["-b\r", "+B\r", " c\r"],
      },
    ],
  });
  const texts = buildAgentDiffTexts(diff, "B\r\nc\r\n", omitted);
  assert.deepStrictEqual(texts, { before: "b\nc\n", after: "B\nc\n", excerpt: false });
}
console.log("changesDiff: CRLF 归一后仍能对齐（Windows 文件不误判成「又改过」） ✓");

{
  // hunk 的 newLines 与段体对不上：载荷坏了，不能按它去改文本
  const diff = textDiff({
    hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 9, lines: [" a", "-b", "+B"] }],
  });
  const texts = buildAgentDiffTexts(diff, "a\nB\n", omitted);
  assert.strictEqual(texts.excerpt, true, "段体行数对不上时不许回填整份");
}
console.log("changesDiff: hunk 自洽性不成立时退回片段 ✓");

// ---------- 4. 对不上就退化成片段：中间夹省略标记 ----------

{
  const diff = textDiff({
    hunks: [
      { oldStart: 3, oldLines: 3, newStart: 3, newLines: 3, lines: [" a", "-b", "+B", " c"] },
    ],
  });
  const texts = buildAgentDiffTexts(diff, "完全不是这一版\n", omitted);
  assert.deepStrictEqual(texts, {
    before: "GAP 2\na\nb\nc\n",
    after: "GAP 2\na\nB\nc\n",
    excerpt: true,
  });
}
console.log("changesDiff: 当前文件对不上 → 只铺 hunk，未展示区间用同一行标记占位 ✓");

{
  // 两侧行完全相同：给一份无差异对比，而不是退回 git（那会显示另一件事）
  const texts = buildAgentDiffTexts(textDiff({ hunks: [] }), "same\nfile\n", omitted);
  assert.deepStrictEqual(texts, { before: "same\nfile\n", after: "same\nfile\n", excerpt: false });
}
console.log("changesDiff: 无 hunk 时显示「没有行差异」，不假装有改动 ✓");

// ---------- 5. 两端接线 ----------

{
  const controller = readFileSync(join(SRC, "dsh", "controller.ts"), "utf8");
  // 路由、坐标、是否先 stat 由下方控制器点击用例直接检查请求记录，不猜源码字符距离。
  assert.ok(
    /await vscode\.commands\.executeCommand\("vscode\.diff"/u.test(controller),
    "两侧文本要交给 VS Code 原生对比窗口",
  );
  assert.ok(
    /buildAgentDiffTexts\(diff, current,/u.test(controller),
    "两侧文本必须由共用拼装函数生成（片段 / 整份的判据只有一份）",
  );
  assert.ok(
    /if \(!diff\.before && current !== undefined\) return false;/u.test(controller),
    "新文件仍遵旧口径：执行世界还在就打开文件，不显示「空 → 全文」的 diff",
  );
  assert.ok(
    /private async openAgentChanges\(\s*sessionId: string,\s*root: string \| undefined,\s*coordinates: ChangeCoordinates,\s*stillCurrent: \(\) => boolean,\s*\)/u.test(
      controller,
    ),
    "打开本轮快照收坐标、该轮记录根与发起时的仍当前检查，不再附带点击目标的绝对路径",
  );
  assert.ok(
    /await this\.openAgentChanges\(sessionId, turnRoot, changes, stillCurrent\)/u.test(controller),
    "openFile 要把已有的连接 / 访问器 / 会话 / 绑定世代检查传给本轮快照打开",
  );
  assert.ok(
    !/targetAbsolute/u.test(controller) && !/currentAbsolute/u.test(controller),
    "坐标是历史快照的身份：不要求当前 stat 成功，也不拿绝对路径否掉历史快照",
  );
  assert.ok(
    /if \(diff\.kind !== "text"\)/u.test(controller),
    "二进制 / 过大没有行可铺：打开文件本身",
  );
  assert.ok(!/readTextFile\(/u.test(controller), "当前文本必须从执行世界分页读取，不再本机 readFile");
  assert.ok(!/openChanges\(/u.test(controller), "不再回落未验证的本机 git");
  // 点击延迟：取数缓存 + 悬停预热 + in-flight 合并，三者缺一都会回到「点了才去加载」
  assert.ok(/private loadAgentDiff\(/.test(controller), "对比取数要有独立的缓存入口");
  assert.ok(
    /case "prefetchChanges":/.test(controller) && /private prefetchAgentChanges\(/.test(controller),
    "悬停预热的帧要接到取数缓存（只取数，不打开编辑器）",
  );
  assert.ok(
    /agentDiffRequests/.test(controller) && /agentDiffOwner !== client/.test(controller),
    "同坐标要合并 in-flight 请求，换连接要整体作废（seq 只在同一条连接里有意义）",
  );
  assert.ok(/AGENT_DIFF_CACHE_LIMIT/.test(controller), "缓存要有条数上限，长会话不能无限攒正文");
  assert.ok(
    /耗时 \$\{Date\.now\(\) - started\}ms（取数 \$\{fetchedMs\}ms）/.test(controller),
    "打开日志要能看出这一段花了多久、其中取数占多少（定位延迟用）",
  );

  const ipc = readFileSync(join(SRC, "shared", "ipc.ts"), "utf8");
  assert.ok(/export interface ChangeCoordinates/.test(ipc), "坐标类型要有唯一定义");
  assert.ok(/changes\?: ChangeCoordinates/.test(ipc), "openFile 要接受改动坐标");
  assert.ok(
    /\{ type: "prefetchChanges"; seq: number; index: number \}/.test(ipc),
    "要有独立的预热帧（不打开编辑器）",
  );

  const extension = readFileSync(join(SRC, "extension.ts"), "utf8");
  assert.ok(
    /registerTextDocumentContentProvider\(AGENT_DIFF_SCHEME, agentDiff\)/.test(extension),
    "虚拟文档提供者必须在激活期注册（两侧文本不落盘）",
  );
  assert.ok(/new AgentDiffDocuments\(\)/.test(extension), "提供者实例要随扩展释放");

  const card = readFileSync(join(SRC, "webview", "components", "ChangesCard.tsx"), "utf8");
  assert.ok(
    /const changes = \{ seq, index, turn: summary\.turn \}/.test(card) &&
      /fileOpenFrame\(file\.path, undefined, action\.intent, \{ diff: false, changes \}\)/.test(card),
    "改动卡片每行要把清单下标带下去（折叠不重排下标）",
  );
  assert.ok(
    /visibleChangeFiles\(summary\.files, expanded\)/.test(card) &&
      /shown\.map\(\(file, index\)/.test(card),
    "下标取自 files 里的原始位置（折叠只减少可见行，不重编号）",
  );
  assert.ok(
    /post\(\{ type: "prefetchChanges", seq, index \}\)/.test(card),
    "悬停 / 聚焦要发预热帧（只取数，点击时才打开编辑器）",
  );
  assert.ok(
    /onPointerEnter=\{\(\) => prefetch\(index\)\}/.test(card) &&
      /onFocus=\{\(\) => prefetch\(index\)\}/.test(card),
    "鼠标悬停与键盘聚焦都要能预热（不必等真正按下）",
  );
  assert.ok(
    /const prefetched = useRef\(new Set<number>\(\)\)/.test(card) &&
      /prefetched\.current\.clear\(\)/.test(card),
    "同一行只预热一次；换一份清单（seq）重新记",
  );

  const message = readFileSync(join(SRC, "webview", "components", "Message.tsx"), "utf8");
  assert.ok(
    /files: changesSummary\.files/.test(message),
    "「本轮改动」/交付行也要能按清单下标打开本轮快照对比",
  );

  const rows = readFileSync(join(SRC, "webview", "components", "Rows.tsx"), "utf8");
  assert.ok(/function changeCoordinates\(/.test(rows), "芯片路径要能对上清单下标");
  assert.ok(
    /const action = ports\.changes\.action\(event, listed\?\.path \?\? file\.path\)/.test(rows) &&
      /fileOpenFrame\(file\.path, undefined, action\.intent, \{ diff: false, changes: coordinates \}\)/.test(rows),
    "对上时才带坐标，修饰键档按文件链接分派打开",
  );
}
console.log("changesDiff: 卡片坐标 → 宿主 /api/changes.diff → 原生对比窗口 接线完整 ✓");

// ---------- 6. 真控制器：清单的 `cwd` 决定回填与打开读哪一个文件 ----------
//
// 这一节钉住两条已确认的回归口径（DSH 0.2.3-alpha.1 起 Host 的 `changes.summary`
// 随清单下发 `cwd`：**该轮开始时的目录**；`files[].path` 与 `changes.diff` 的
// `path` 都相对它）：
//
// 1. **工作树轮次的 hunk 补全**：同一会话第 2 轮切进工作树，清单根是工作树而不是
//    创建目录；当前文本必须按该根读，hunk 的 new 侧才对得上、才回填整份。拿创建目录
//    或当前执行目录去读另一目录的同名文件，hunk 对不上就静默退化成片段（甚至读错）。
// 2. **可信目标**：只有「有效摘要 + 有效下标」才给出路径与根。清单不可用、下标越界、
//    摘要 `cwd` 坏掉（decode 整份丢弃）时，不拿创建目录 / webview 拼写 / 本机 cwd 猜
//    一个文件打开；历史对比仍按原坐标可用，但相对 `diff.path` 没有可信根时只铺片段、
//    不读当前文本（绝对 `diff.path` 不依赖根，照旧可读）。
//
// 手法同 `desktopOpen.test.ts`：真 `ChatController` + offline stub（`vscode` 由
// esbuild 的 alias 指到 `scripts/vscodeTestStub.ts`），wire 请求由假客户端记账。

// 动态 import：让 alias（esbuild 打包期）把 controller 依赖的 vscode 换成 stub。
const { ChatController } = await import("../src/dsh/controller");

const SESSION = "session-changes-root";
/** A = 创建目录；第 2 轮切进工作树 B；第 3 轮切回 A。 */
const ROOT_A = mkdtempSync(join(tmpdir(), "changes-root-a-"));
const ROOT_B = mkdtempSync(join(tmpdir(), "changes-root-b-"));
const FILE = "src/a.ts";
/** 一轮真实的文本对比：`a` → `b`，两侧各一行（当前文件正好是 `b`）。 */
const DIFF_TEXT = {
  kind: "text" as const,
  path: FILE,
  display: FILE,
  before: true,
  after: true,
  coarse: false,
  hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-a", "+b"] }],
};
/** `workspaceFiles/read` 的一页合法线格式：当前文件只有一行 `b`，与 DIFF_TEXT 的 new 侧一致。 */
const readPage = (path: string) => ({
  absolutePath: path,
  version: "v1",
  offset: 1,
  text: "b",
  lines: 1,
  eof: true,
});

/** 一份清单线格式（`cwd: undefined` = 旧 Host 缺字段；其余值原样过线，好测坏值）。 */
const summaryWire = (cwd: unknown, path = FILE) => ({
  turn: 2,
  ...(cwd === undefined ? {} : { cwd }),
  files: [{ path, display: path, added: 1, deleted: 1 }],
  total: 1,
  added: 1,
  deleted: 1,
});

const emptyMemento = () => {
  const map = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => (map.has(key) ? map.get(key) : fallback),
    update: async (key: string, value: unknown) => {
      if (value === undefined) map.delete(key);
      else map.set(key, value);
    },
    keys: () => [...map.keys()],
  };
};

interface Rail {
  reads: string[];
  stats: string[];
  json: string[];
  diffTexts: { display: string; before: string; after: string }[];
  /** 延迟解析清单的闸（换线回归用）。 */
  resolveSummary?: (value: unknown) => void;
}

interface RailOptions {
  summary?: unknown;
  /** `/api/changes.diff` 的应答；可传 Promise，由用例控制延迟 / 失败。 */
  diff?: unknown;
  deferSummary?: boolean;
  /** `workspaceFiles/read` 的应答；可传 Promise，由用例控制延迟 / 失败。 */
  read?: unknown;
  missing?: string;
}

/**
 * 一条连接的假客户端 + 记账表。
 *
 * `summary` / `diff` 就是两条路由回给 `client.getJson` 的 JSON（`undefined` = 404，
 * 与真客户端同义）。`read` 回一页合法线格式（`b` 一行），证明回填真的拿到了当前文本。
 */
function rail(options: RailOptions): {
  state: Rail;
  client: {
    getJson(path: string): Promise<unknown>;
    request(method: string, params?: Record<string, unknown>): Promise<unknown>;
  };
} {
  const state: Rail = { reads: [], stats: [], json: [], diffTexts: [] };
  const deferred = options.deferSummary
    ? new Promise<unknown>((resolve) => {
        state.resolveSummary = resolve;
      })
    : undefined;
  return {
    state,
    client: {
      async getJson(path: string) {
        state.json.push(path);
        if (path.startsWith("/api/changes.summary")) {
          return deferred ? await deferred : options.summary;
        }
        if (path.startsWith("/api/changes.diff")) return options.diff;
        return undefined;
      },
      async request(method: string, params?: Record<string, unknown>) {
        const location = params?.location as { path?: unknown } | undefined;
        const path = typeof location?.path === "string" ? location.path : "";
        if (method === "workspaceFiles/read") {
          state.reads.push(path);
          return options.read ?? readPage(path);
        }
        if (method === "workspaceFiles/stat") {
          state.stats.push(path);
          if (path === options.missing) {
            throw Object.assign(new Error("not found"), { code: "workspace-file/not-found" });
          }
          return { absolutePath: path, version: "v1", bytes: 1 };
        }
        return undefined;
      },
    },
  };
}

function makeHarness(
  options: { workingDirectory?: string; creationCwd?: string | null } & RailOptions = {},
) {
  const server = {
    externalUrl: undefined,
    commandConfigured: true,
    desktopConfigured: false,
    activeBaseUrl: undefined,
    onHeartbeat() {},
    freshToken: () => undefined,
    dispose() {},
    snapshot: () => ({ status: { state: "stopped" } }),
  };
  const logs: string[] = [];
  const controller = new ChatController(
    server as never,
    (line) => logs.push(line),
    emptyMemento() as never,
    emptyMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const { state, client } = rail(options);
  const internals = controller as unknown as {
    connection: string;
    client: unknown;
    hostFiles: unknown;
    agentDiff: unknown;
    viewSessions: Map<string, string>;
    scopes: Map<string, unknown>;
    sessionCwds: Map<string, string>;
    viewBindings: Map<string, number>;
    viewBindingSeq: number;
    noteViewBindingChanged(viewId: string): void;
  };
  internals.connection = "connected";
  internals.client = client;
  internals.hostFiles = new HostFileAccess(client as never);
  // 对比窗口的虚拟文档表：只记两侧文本（真实现要注册 `vscode.diff` 的 provider）。
  internals.agentDiff = {
    create: (display: string, before: string, after: string) => {
      state.diffTexts.push({ display, before, after });
      return { before: { fsPath: "agent-diff:before" }, after: { fsPath: "agent-diff:after" } };
    },
  };
  internals.viewSessions.set("v1", SESSION);
  internals.viewBindings.set("v1", 1);
  internals.viewBindingSeq = 1;
  internals.scopes.set(SESSION, { sessionId: SESSION, workingDirectory: options.workingDirectory });
  if (options.creationCwd !== null) internals.sessionCwds.set(SESSION, options.creationCwd ?? ROOT_A);
  const notifications = (
    controller as unknown as {
      notifications: {
        pendingCount(): number;
        visible(sessionId?: string): { text: string; level: string; sessionId?: string }[];
      };
    }
  ).notifications;
  const frames: { target: string; frame: Record<string, unknown> }[] = [];
  controller.subscribe((target, frame) => {
    frames.push({ target, frame: frame as unknown as Record<string, unknown> });
  });
  return { controller, state, client, internals, notifications, frames, logs };
}

/** 一次「卡片行 / 产物行带坐标点击」。 */
const click = (
  controller: InstanceType<typeof ChatController>,
  input: { path?: string; diff?: boolean; index?: number; seq?: number; turn?: number },
) =>
  controller.handle(
    {
      type: "openFile",
      path: input.path ?? FILE,
      diff: input.diff ?? true,
      changes: { seq: input.seq ?? 7, index: input.index ?? 0, turn: input.turn ?? 2 },
    } as never,
    "v1",
  );

// ---------- 6a. A → B（工作树）→ A：回填按该轮的根读当前文本 ----------
{
  const h = makeHarness({ summary: summaryWire(ROOT_B), diff: DIFF_TEXT });
  await click(h.controller, {});
  assert.strictEqual(h.state.reads.length, 1, "两边都在时要读一次当前文本（hunk 回填的 basis）");
  assert.ok(
    sameExecutionPath(h.state.reads[0]!, join(ROOT_B, FILE)),
    `当前文本要按该轮记录根（工作树）读，实际 ${h.state.reads[0]}`,
  );
  assert.ok(
    h.state.json.includes(`/api/changes.diff?sessionId=${SESSION}&seq=7&index=0`),
    "对比仍用原坐标（sessionId + seq + index），路径不参与历史身份",
  );
  assert.deepStrictEqual(
    h.state.diffTexts.map((item) => [item.before, item.after]),
    [["a\n", "b\n"]],
    "hunk 的 new 侧在工作树那份当前文本上逐行对得上 → 整份回填（不是片段）",
  );
  assert.deepStrictEqual(h.state.stats, [], "对比开出来就结束，不再 stat 当前文件");
}

{
  // 第 3 轮切回创建目录：同一个相对 path 必须按创建目录读（A → B → A 不漂移）
  const h = makeHarness({ summary: summaryWire(ROOT_A), diff: DIFF_TEXT });
  await click(h.controller, {});
  assert.ok(sameExecutionPath(h.state.reads[0]!, join(ROOT_A, FILE)), "第 3 轮按创建目录读");
  assert.deepStrictEqual(h.state.diffTexts.map((item) => [item.before, item.after]), [["a\n", "b\n"]]);
}

{
  // 旧 Host（清单缺 cwd）：按原规则回退会话创建目录
  const h = makeHarness({ summary: summaryWire(undefined), diff: DIFF_TEXT });
  await click(h.controller, {});
  assert.ok(sameExecutionPath(h.state.reads[0]!, join(ROOT_A, FILE)), "缺 cwd 的旧摘要回退创建目录");
  assert.strictEqual(h.state.diffTexts.length, 1, "旧 Host 的对比照旧可开");
}

// ---------- 6b. 可信目标：只有有效摘要 + 有效下标才给出路径与根 ----------
{
  // 摘要 cwd 坏掉 → decode 整份丢弃；**不能**当旧 Host 退创建目录
  const h = makeHarness({ summary: summaryWire("relative/dir"), diff: undefined });
  await click(h.controller, {});
  assert.deepStrictEqual(h.state.reads, [], "坏 cwd 的摘要不是旧 Host：不按创建目录读当前文本");
  assert.deepStrictEqual(h.state.stats, [], "没有可信目标：不 stat 猜出来的文件");
  assert.strictEqual(h.notifications.pendingCount(), 1, "给一条中性不可用提示");
  const notice = h.notifications.visible(SESSION)[0];
  assert.strictEqual(notice?.text, "@fileAccessUnavailable");
  assert.strictEqual(notice?.level, "warn");
  assert.notStrictEqual(notice?.text, "@chipFileDeleted", "清单不可用不等于文件被删除");
}

{
  // Host 不再持有清单（404）：没有可信目标，也不拿 webview 的拼写去 stat
  const h = makeHarness({ summary: undefined, diff: undefined });
  await click(h.controller, { path: "src/whatever.ts" });
  assert.deepStrictEqual(h.state.reads, []);
  assert.deepStrictEqual(h.state.stats, [], "清单不可用时不降级打开猜出来的文件");
  assert.strictEqual(h.notifications.pendingCount(), 1);
  assert.strictEqual(h.notifications.visible(SESSION)[0]?.text, "@fileAccessUnavailable");
}

{
  // 下标越界：摘要有效但这一行不存在（折叠 / 重排 / 外部 wire 造出来的坐标）
  const h = makeHarness({ summary: summaryWire(ROOT_B), diff: undefined });
  await click(h.controller, { index: 5 });
  assert.deepStrictEqual(h.state.stats, [], "下标越界不拿 webview 拼写顶替");
  assert.strictEqual(h.notifications.pendingCount(), 1);
}

{
  // 清单不可用，但相对 diff.path 有历史对比：只铺片段、不读当前文本
  // （hunk 从第 5 行起：前 4 行没有被任何 hunk 覆盖，片段里会用省略标记占位）
  const lateHunkDiff = {
    ...DIFF_TEXT,
    hunks: [{ oldStart: 5, oldLines: 1, newStart: 5, newLines: 1, lines: ["-a", "+b"] }],
  };
  const h = makeHarness({ summary: undefined, diff: lateHunkDiff });
  await click(h.controller, {});
  assert.deepStrictEqual(h.state.reads, [], "相对 diff.path 没有可信根：不读当前文本（不按创建根猜）");
  assert.deepStrictEqual(h.state.stats, []);
  assert.strictEqual(h.state.diffTexts.length, 1, "历史对比仍按原坐标可打开");
  assert.ok(
    h.state.diffTexts[0]!.before.includes("unchanged lines omitted"),
    "没有可信根时只给片段，并把「省略了多少行」如实标出",
  );
}

{
  // 绝对 diff.path 不依赖根：清单不可用时照旧读当前文本
  const absolute = join(ROOT_B, "abs.ts");
  const h = makeHarness({
    summary: undefined,
    diff: { ...DIFF_TEXT, path: absolute, display: absolute },
  });
  await click(h.controller, {});
  assert.strictEqual(h.state.reads.length, 1, "绝对 diff.path 照旧可读");
  assert.ok(sameExecutionPath(h.state.reads[0]!, absolute));
  assert.deepStrictEqual(h.state.stats, []);
}

// ---------- 6c. 清单是权威：webview 的拼写不作数（修饰键直接打开 / 降级） ----------
{
  const h = makeHarness({ diff: DIFF_TEXT });
  const path = join(ROOT_A, FILE);
  await h.controller.handle({ type: "openFile", path, diff: true }, "v1");
  assert.deepStrictEqual(h.state.json, [], "没有清单坐标时不请求历史摘要或快照");
  assert.deepStrictEqual(h.state.stats, [path], "没有坐标时直接打开文件本身");
}

{
  // 修饰键直接打开（diff: false）：目标取清单里那一行，按该轮根解析
  const h = makeHarness({ summary: summaryWire(ROOT_B, "src/listed.ts"), diff: undefined });
  await click(h.controller, { path: "src/guessed.ts", diff: false });
  assert.strictEqual(h.state.stats.length, 1, "直接打开要 stat 一次");
  assert.ok(
    sameExecutionPath(h.state.stats[0]!, join(ROOT_B, "src/listed.ts")),
    `目标取 Host 清单那一行（不是 webview 传来的拼写），实际 ${h.state.stats[0]}`,
  );
  assert.deepStrictEqual(h.state.reads, [], "直接打开不读对比");
  assert.ok(
    !h.state.json.some((path) => path.startsWith("/api/changes.diff")),
    "直接打开不该请求本轮对比",
  );
}

{
  // 对比不可用（404）→ 降级打开同一行：仍按该轮根解析
  const h = makeHarness({ summary: summaryWire(ROOT_B), diff: undefined });
  await click(h.controller, {});
  assert.strictEqual(h.state.stats.length, 1, "没有对比时按执行世界普通打开");
  assert.ok(sameExecutionPath(h.state.stats[0]!, join(ROOT_B, FILE)));
  assert.strictEqual(h.notifications.pendingCount(), 0, "降级打开成功时不出提示");
}

// Host 记录的是字面路径。直接打开、对比补上下文与取不到对比后的降级要认同一个文件。
for (const [cwd, path, expected] of [
  ["/repo", "\\notes", "/repo/\\notes"],
  ["/repo", ".\\notes", "/repo/.\\notes"],
  ["/repo", "\\\\notes", "/repo/\\\\notes"],
  ["/repo", "./\\notes", "/repo/\\notes"],
  ["/repo", "/outside/\\notes", "/outside/\\notes"],
  ["/repo\\", "notes", "/repo\\/notes"],
  ["/", "\\notes", "/\\notes"],
  ["C:\\repo", "src/a.ts", "C:\\repo\\src/a.ts"],
  ["\\\\server\\share", "notes", "\\\\server\\share\\notes"],
] as const) {
  const summary = summaryWire(cwd, path);
  const compare = makeHarness({ summary, diff: { ...DIFF_TEXT, path, display: path } });
  await click(compare.controller, {});
  assert.deepStrictEqual(compare.state.reads, [expected], "对比补上下文须保留该轮路径的字面身份");
  for (const diff of [false, true]) {
    const h = makeHarness({ summary });
    await click(h.controller, { diff });
    assert.deepStrictEqual(h.state.stats, [expected], "直接打开与降级打开使用清单里的字面目标");
  }
}

for (const diff of [false, true]) {
  const h = makeHarness({ summary: summaryWire("/repo", "notes:12"), missing: "/repo/notes:12" });
  await click(h.controller, { diff });
  assert.deepStrictEqual(h.state.stats, ["/repo/notes:12"], "删除的清单文件不能改开 notes 的第 12 行");
  assert.strictEqual(h.notifications.visible(SESSION)[0]?.text, "@chipFileDeleted");
}

// 没有清单坐标的普通引用依旧先查字面目标、确认不存在后才拆行号。
for (const missing of [undefined, "/repo/notes:12"]) {
  const h = makeHarness({ missing });
  await h.controller.handle({ type: "openFile", path: "/repo/notes:12", link: true }, "v1");
  assert.deepStrictEqual(h.state.stats, missing ? ["/repo/notes:12", "/repo/notes"] : ["/repo/notes:12"]);
}
{
  const h = makeHarness({ missing: "/repo/notes:12" });
  await h.controller.handle({ type: "openFile", path: "/repo/notes:12", link: true, line: 8 }, "v1");
  assert.deepStrictEqual(h.state.stats, ["/repo/notes:12"], "普通引用已有显式行号时不再拆分字面目标");
}
console.log("changesDiff: 清单字面身份贯穿打开、回填、降级；普通引用仍可重试行号 ✓");

// ---------- 6d. 换连接：迟到的清单不许跨线读出另一套执行世界 ----------
{
  const h = makeHarness({ deferSummary: true });
  const pending = click(h.controller, {});
  const next = rail({ summary: summaryWire(ROOT_A), diff: DIFF_TEXT });
  h.internals.client = next.client;
  h.internals.hostFiles = new HostFileAccess(next.client as never);
  h.state.resolveSummary?.(summaryWire(ROOT_B));
  await pending;
  assert.deepStrictEqual(next.state.reads, [], "换线后旧连接的清单不许读新连接的执行世界");
  assert.deepStrictEqual(next.state.stats, []);
  assert.deepStrictEqual(h.state.reads, [], "旧连接这一趟作废，不继续 stat / 读文本");
  assert.strictEqual(h.notifications.pendingCount(), 0, "换线不是失败：不报不可用");
}

{
  // 清单回帧同理：换线后旧清单不许作为卡片发给界面（owner 还没被下一份缓存改写）
  const h = makeHarness({ deferSummary: true });
  const pending = h.controller.handle(
    { type: "requestChanges", sessionId: SESSION, seq: 3 } as never,
    "v1",
  );
  const next = rail({ summary: null });
  h.internals.client = next.client;
  h.internals.hostFiles = new HostFileAccess(next.client as never);
  h.state.resolveSummary?.(summaryWire(ROOT_B));
  await pending;
  assert.deepStrictEqual(
    h.frames.filter((item) => item.frame.type === "changes/summary"),
    [],
    "换线后旧清单不许回帧（否则界面把另一套 Host 的清单画成这一套的卡片）",
  );
}
console.log("changesDiff: 清单根决定回填读哪个文件；不可信目标不猜、换线不串线 ✓");

// ---------- 6e. 延迟返回：同连接切走再切回 / 关窗重建后的旧对比不得打开或回退 ----------
//
// `openFile` 的 `stillCurrent` 同时看连接、文件访问器、窗口绑定会话与绑定世代。这里让
// `loadAgentDiff` / `access.readText` 延迟到切换之后才返回（成功或失败），确认旧请求不再
// 读文本、不铺对比、不回退普通打开、不提示旧会话，也不把过期失败记成当前视图的错误。

type StaleView = "switchBack" | "closeRebuild";
type Harness = ReturnType<typeof makeHarness>;

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`changesDiff: 等待超时（${label}）`);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function expireView(h: Harness, target: StaleView): void {
  const client = h.internals.client;
  const hostFiles = h.internals.hostFiles;
  if (target === "switchBack") {
    // 同一条连接内切到别的会话再切回：会话 id 回到原值，只有绑定世代能识别这次 A→B→A。
    h.internals.viewSessions.set("v1", "session-changes-other");
    h.internals.noteViewBindingChanged("v1");
    h.internals.viewSessions.set("v1", SESSION);
    h.internals.noteViewBindingChanged("v1");
  } else {
    // 关窗后同一 viewId 重建并绑回同一条会话：新实例拿新世代。
    h.internals.viewBindings.delete("v1");
    h.internals.viewSessions.delete("v1");
    h.internals.viewSessions.set("v1", SESSION);
    h.internals.noteViewBindingChanged("v1");
  }
  assert.strictEqual(h.internals.client, client, "过期场景必须仍是同一条连接");
  assert.strictEqual(h.internals.hostFiles, hostFiles, "过期场景必须仍是同一个文件访问器");
}

const openLogs = (h: Harness): string[] => h.logs.filter((line) => line.startsWith("[open]"));

for (const target of ["switchBack", "closeRebuild"] as const) {
  {
    // 取数迟到：切走再切回 / 关窗重建期间 Host 才回 changes.diff，不许再读当前文本或铺对比。
    const gate = deferred<unknown>();
    const h = makeHarness({ summary: summaryWire(ROOT_B), diff: gate.promise });
    const pending = click(h.controller, {});
    await waitFor(
      () => h.state.json.some((path) => path.startsWith("/api/changes.diff")),
      `${target}: diff 请求已发出`,
    );
    assert.strictEqual(h.state.reads.length, 0, `${target}: 取数期间还没有读当前文本`);
    expireView(h, target);
    gate.resolve(DIFF_TEXT);
    await pending;
    assert.strictEqual(h.state.reads.length, 0, `${target}: 过期后不再读当前文本`);
    assert.strictEqual(h.state.diffTexts.length, 0, `${target}: 过期后不铺旧对比`);
    assert.deepStrictEqual(h.state.stats, [], `${target}: 过期对比不得回退普通打开`);
    assert.strictEqual(h.notifications.pendingCount(), 0, `${target}: 过期不提示旧会话`);
    assert.deepStrictEqual(openLogs(h), [], `${target}: 过期取数不留打开日志`);
  }

  {
    // 取数失败迟到：错误属于旧视图，不记当前失败、不回退。
    const gate = deferred<unknown>();
    const h = makeHarness({ summary: summaryWire(ROOT_B), diff: gate.promise });
    const pending = click(h.controller, {});
    await waitFor(
      () => h.state.json.some((path) => path.startsWith("/api/changes.diff")),
      `${target}: diff 请求已发出（失败闸）`,
    );
    expireView(h, target);
    gate.reject(new Error("fixture: stale changes.diff failed"));
    await pending;
    assert.strictEqual(h.state.reads.length, 0, `${target}: 过期取数失败不读当前文本`);
    assert.strictEqual(h.state.diffTexts.length, 0, `${target}: 过期取数失败不铺旧对比`);
    assert.deepStrictEqual(h.state.stats, [], `${target}: 过期取数失败不回退普通打开`);
    assert.strictEqual(h.notifications.pendingCount(), 0, `${target}: 过期取数失败不提示旧会话`);
    assert.deepStrictEqual(openLogs(h), [], `${target}: 过期取数失败不记打开错误`);
  }

  {
    // 当前文本迟到（成功）：读回也不能铺旧对比，更不能回退打开。
    const gate = deferred<unknown>();
    const h = makeHarness({ summary: summaryWire(ROOT_B), diff: DIFF_TEXT, read: gate.promise });
    const pending = click(h.controller, {});
    await waitFor(() => h.state.reads.length === 1, `${target}: read 请求已发出`);
    assert.strictEqual(h.state.diffTexts.length, 0, `${target}: 文本回来前还未创建对比`);
    expireView(h, target);
    gate.resolve(readPage(h.state.reads[0]!));
    await pending;
    assert.strictEqual(h.state.diffTexts.length, 0, `${target}: 迟到文本不铺旧对比`);
    assert.deepStrictEqual(h.state.stats, [], `${target}: 迟到文本不得回退普通打开`);
    assert.strictEqual(h.notifications.pendingCount(), 0, `${target}: 迟到文本不提示旧会话`);
    assert.deepStrictEqual(openLogs(h), [], `${target}: 迟到文本不留打开日志`);
  }

  {
    // 当前文本迟到（失败）：不记过期错误、不铺片段、不回退、不提示。
    const gate = deferred<unknown>();
    const h = makeHarness({ summary: summaryWire(ROOT_B), diff: DIFF_TEXT, read: gate.promise });
    const pending = click(h.controller, {});
    await waitFor(() => h.state.reads.length === 1, `${target}: read 请求已发出（失败闸）`);
    expireView(h, target);
    gate.reject(new Error("fixture: stale read failed"));
    await pending;
    assert.strictEqual(h.state.diffTexts.length, 0, `${target}: 过期文本失败不铺旧对比`);
    assert.deepStrictEqual(h.state.stats, [], `${target}: 过期文本失败不回退普通打开`);
    assert.strictEqual(h.notifications.pendingCount(), 0, `${target}: 过期文本失败不提示旧会话`);
    assert.deepStrictEqual(openLogs(h), [], `${target}: 过期文本失败不记打开错误`);
  }
}

{
  // `vscode.diff` 的命令等待期间绑定失效：命令的迟到失败不能回退普通打开或记成当前错误。
  const h = makeHarness({ summary: summaryWire(ROOT_B), diff: DIFF_TEXT });
  const commands = vscode.commands as unknown as {
    executeCommand(command: string, ...args: unknown[]): Promise<unknown>;
  };
  const originalExecuteCommand = commands.executeCommand;
  const atDiffCommand = deferred<undefined>();
  const commandResult = deferred<never>();
  commands.executeCommand = async (command: string, ...args: unknown[]) => {
    if (command === "vscode.diff") {
      atDiffCommand.resolve(undefined);
      return await commandResult.promise;
    }
    return originalExecuteCommand(command, ...args);
  };
  try {
    const pending = click(h.controller, {});
    await atDiffCommand.promise;
    expireView(h, "switchBack");
    commandResult.reject(new Error("fixture: stale vscode.diff failed"));
    await pending;
  } finally {
    commands.executeCommand = originalExecuteCommand;
  }
  assert.deepStrictEqual(h.state.stats, [], "打开命令失败且过期不回退普通打开");
  assert.strictEqual(h.notifications.pendingCount(), 0, "打开命令失败且过期不提示旧会话");
  assert.deepStrictEqual(openLogs(h), [], "打开命令失败且过期不记打开错误");
}

console.log("changesDiff: 迟到 diff / 当前文本 / 打开命令（成功与失败）过期不回退、不记旧错误 ✓");

console.log("\nchangesDiff: all assertions passed");
