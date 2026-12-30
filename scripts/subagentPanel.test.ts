/**
 * 子代理切换（用户 2026-10-20 口径）：入口在标题上，不再是标题右侧的导航。
 *
 * 1. **有子代理时标题可点**，点击展开「顶层会话 + 多层子代理树」；没有子代理时
 *    标题保持纯文本；标题后的计数提示保留；
 * 2. **进入子代理 = 会话级切换**（`openSession` 带子代理地址）：消息流、输入框、
 *    生成状态全来自子代理会话本身——可继续子代理**可以接着对话**，不再只读；
 * 3. 正在看子代理时，清单里出现顶层会话行（回顶层的入口）；当前是顶层会话时
 *    不重复列它。第 1 层子代理与顶层会话行同级对齐，深层缩进；
 * 4. 一次性子代理的对话是**只读**记录（输入区换成说明）；
 * 5. 发送与停止按地址路由（`subagents/prompt` / `subagents/interruptByParent`）。
 *
 * 运行：npm test（登记在 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONSUMED_EVENT_TYPES } from "../src/dsh/protocol";
import { MESSAGES } from "../src/webview/messages";

const read = (...parts: string[]): string => readFileSync(join(process.cwd(), ...parts), "utf8");

const app = read("src", "webview", "App.tsx");
const composer = read("src", "webview", "components", "Composer.tsx");
const state = read("src", "webview", "state.ts");
const client = read("src", "dsh", "client.ts");
const controller = read("src", "dsh", "controller.ts");
const messages = read("src", "webview", "messages.ts");
const css = read("src", "webview", "styles", "app.css");

// ---------- 1. 入口：标题本身，没有独立按钮，无子代理时不占位 ----------
{
  assert.ok(
    !/panel === "subagents"/.test(app),
    "子代理不再有独立的抽屉面板：头部那颗按钮已随入口一起删掉",
  );
  assert.ok(
    !/SubagentsPanel|SubagentTranscriptPanel/.test(app),
    "两个子代理面板组件不再被 App 使用（入口换成标题上的切换）",
  );
  const panels = read("src", "webview", "components", "Panels.tsx");
  assert.ok(
    !/SubagentsPanel|SubagentTranscriptPanel/.test(panels),
    "Panels.tsx 里不应再有两个子代理面板的实现（历史 / 后台任务仍在）",
  );
  // 标题与展开清单不随计数收起，仍然在弹性空隙之前。
  const titleAt = app.indexOf("<SessionTitle state={state} tree={tree} />");
  const spacerAt = app.indexOf('<span className="header-spacer" />');
  assert.ok(titleAt > 0 && spacerAt > titleAt, "标题切换入口要挂在标题栏原位、弹性空隙之前");
  assert.doesNotMatch(css, /\.app\.is-mini \.header-title-group/, "极窄时仍保留标题与切换入口");
  assert.ok(
    !/<SubagentNav/.test(app),
    "标题右侧的旧导航已删除：切换入口只在标题上",
  );
  // 标题后的计数提示保留（用户 2026-10-20 口径）
  assert.ok(
    /className="header-subagent-count"/.test(app) &&
      /texts\.subagentCount\(count\)/.test(app) && /countBody && shown\.has\("subagent-count"\)/.test(app),
    "标题后的计数提示独立按宽度显隐",
  );
  // 有子代理时标题才可点：树为空且不是子代理页时保持纯文本
  assert.ok(
    /const switchable = !!tree && \(tree\.nodes\.length > 0 \|\| !!state\.subagent\);/.test(app),
    "没有子代理时标题保持纯文本（不占位、不可点）",
  );
  // 点击标题发一次按需刷新（清单要拿最新的血缘 / 状态）
  assert.ok(
    /post\(\{ type: "listSubagents" \}\)/.test(app),
    "打开标题清单要发 listSubagents 刷新",
  );
  // 清单以 `subagentTree` 为主，宿主帧还没到时才退回浅树
  assert.ok(
    /const tree = state\.subagentTree \?\? fallbackSubagentTree\(state\);/.test(app),
    "清单画的是宿主下发的整棵 subagentTree（缺失时才用浅树兜底）",
  );
}
console.log("subagentPanel: 入口在标题上、计数保留、空树不可点 ✓");

// ---------- 2. 标题清单：顶层会话 + 子代理树（多层、分组对齐） ----------
{
  // 标题按钮的悬停提示与可点形态
  assert.ok(
    /className=\{`header-title is-switcher\$\{open \? " is-open" : ""\}`\}/.test(app) &&
      /title=\{tooltip\}/.test(app) &&
      /sessionTitleTooltip\(title, state, texts, switchable\)/.test(app),
    "标题要变成带开合态的可点按钮（悬停走带目录的 tooltip，可点标题含 switchSession）",
  );
  // 两组标题：顶层会话 / 子代理会话
  assert.ok(
    /texts\.subagentTopLevel/.test(app) && /texts\.subagentSessions/.test(app),
    "清单必须分成「顶层会话」与「子代理会话」两组",
  );
  // 顶层会话组只在「当前不是顶层会话」时出现（用户 2026-10-20 口径：顶层会话
  // 不用把上层会话再列一遍）；正在看子代理时点它回顶层
  assert.ok(
    /\{tree\.root\.id === sessionId \? null : \(\s*<div className="subagent-menu-group">\s*<div className="subagent-menu-head">\{texts\.subagentTopLevel\}/.test(
      app,
    ),
    "本会话已经是顶层会话时不渲染「顶层会话」组；看子代理时才列顶层会话",
  );
  assert.ok(
    /<SessionCatalogRow\s+title=\{tree\.root\.title\}\s+running=\{tree\.root\.running\}/.test(app),
    "顶层会话行是回顶层的入口（当前行由子代理树自己标出）",
  );
  assert.ok(
    /onOpen=\{\(\) => openRoot\(tree\.root\.id\)\}/.test(app) &&
      /post\(\{ type: "openSession", sessionId: rootId \}\)/.test(app),
    "点顶层会话行要回到顶层会话（openSession，不带子代理地址）",
  );
  // 子代理树：先序节点带 depth，点任何一层都发 openSubagent
  assert.ok(
    /tree\.nodes\.map\(\(node\) =>/.test(app) &&
      /depth=\{node\.depth\}/.test(app) &&
      /post\(\{ type: "openSubagent", id \}\)/.test(app),
    "子代理会话按树形节点渲染，点任意一层都走 openSubagent",
  );
  // 第 1 层（顶层会话直接调用的子代理）不加缩进，与顶层会话行同级；第 2 层起缩进
  assert.ok(
    /style=\{depth > 1 \? \{ paddingLeft: dpLength\(6 \+ \(depth - 1\) \* 14\) \} : undefined\}/.test(app),
    "第 1 层与顶层会话同级对齐，深层按 depth 缩进",
  );
  // 当前行加粗、不可再点
  assert.ok(
    /current=\{node\.id === sessionId\}/.test(app) &&
      /disabled=\{current \|\| undefined\}/.test(app),
    "当前所在行要标出来且不可再点",
  );
  // 计数 = 当前会话下面的**全部后代**（多层），不是只数直接下级
  assert.ok(
    /const descendants = subagentDescendants\(state\.session\?\.id, tree\?\.nodes \?\? \[\]\);/.test(app) &&
      /const count = descendants\.length;/.test(app),
    "标题后的计数必须是当前会话的多层后代总数",
  );
  // 词典：两组标题 / 切换提示都要中英两套
  assert.ok(
    /subagentTopLevel:\s*\{ zh: "顶层会话"/.test(messages) &&
      /subagentSessions:\s*\{ zh: "子代理会话"/.test(messages) &&
      /switchSession:\s*\{\s*zh: \(title: string\)/.test(messages),
    "顶层会话 / 子代理会话 / 切换提示在消息表里（中英两套）",
  );
  // 样式：可点标题 / 分组 / 计数都在
  assert.ok(
    /button\.header-title\.is-switcher \{/.test(css) &&
      /\.header-title-group \{/.test(css) &&
      /\.header-subagent-count \{/.test(css) &&
      /\.subagent-menu-group \+ \.subagent-menu-group \{/.test(css),
    "app.css 要有标题切换入口、计数与分组样式",
  );
  // 标题与计数之间要留得下计数点的常驻光晕（用户 2026-10-20 口径）：
  // 4dp 时悬停底色会压到圆点左缘，看着像标题的可点区域盖住了圆点
  {
    const count = /\.header-subagent-count\s*\{([\s\S]*?)\}/u.exec(css)?.[1] ?? "";
    const margin = Number(/margin-inline-start:\s*calc\((\d+) \* var\(--dp\)\)/u.exec(count)?.[1]);
    assert.ok(margin >= 7, "计数外间距加上顶栏至少 1dp 的 gap，为运行圆点留出光晕空间");
  }
  // 光晕是圆点的 box-shadow：计数容器一裁就会在圆点左侧切出直边（用户报「像被切割」）。
  // 计数整项显隐，不靠裁切文字或光晕释放空间。
  assert.ok(
    !/\.header-subagent-count\s*\{[^}]*overflow:\s*hidden/.test(css),
    "子代理计数容器不能 overflow: hidden（会裁掉运行圆点左侧的光晕，切出直边）",
  );
  assert.ok(
    /\.header-subagent-count\s*\{[^}]*flex:\s*none/.test(css) &&
      /className="header-subagent-count-text">\{countLabel\}/.test(app),
    "计数使用完整文字宽度，空间不足时整项收起",
  );
  // 列表是「点了展开」的固定宽度菜单，不是每次渲染都挂着的浮层
  assert.ok(
    /\{open && tree \? \(\s*<div className="subagent-menu"/.test(app),
    "目录列表随 open 条件渲染（点击展开，点外部 / Esc 收起）",
  );
  // 开合**只认点击**（用户 2026-09-24 口径：不要悬停自动展开）；再点一次关闭
  assert.ok(
    !/onMouseEnter|onMouseLeave/.test(app.slice(app.indexOf("function SessionTitle"), app.indexOf("const CONNECT_POST"))),
    "标题切换不许带悬停展开 / 移开收起（用户口径：只认点击）",
  );
  assert.ok(
    /setOpen\(\(value\) => !value\)/.test(app),
    "标题点击是 toggle：展开后再点一次关闭",
  );
}

// ---------- 3. 会话级切换：宿主按目录行的真实模式开子代理 ----------
{
  assert.ok(
    /await this\.openSession\(viewId, childSessionId, \{\s*parentSessionId: hit\.parentId,\s*mode: hit\.entry\.mode,\s*\},\s*hit\.catalog\);/.test(
      controller,
    ),
    "openSubagent 走 openSession 的子代理地址（会话级切换，与官方 openSession(address) 同构），父目录随行作种子",
  );
  // 地址的 mode 必须来自目录行：硬编码 continuable 打开 one-shot 子代理会被
  // `subagent/unauthorized` 拒绝（address 是鉴权的一部分，不是提示）
  const open = controller.slice(controller.indexOf("private async openSubagent"));
  const openBody = open.slice(0, open.indexOf("// ---------- 斜杠命令"));
  const requestLines = openBody
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  assert.ok(
    !/mode: "continuable"/.test(requestLines),
    "openSubagent 里不许出现硬编码的 mode（一次性子代理会被鉴权整条拒绝）",
  );
  // follow 流按域上的地址打开（子代理地址是宿主鉴权的一部分）
  assert.ok(
    /\}, scope\.subagentAddress\);/.test(controller),
    "openScopeFollow 要把域上的子代理地址传给 followSession（普通会话地址打不开子代理）",
  );
  assert.ok(
    /subagent\?: \{ parentSessionId: string; mode: "one-shot" \| "continuable" \},\s*\): StreamHandle/.test(
      client.replace(/\n/g, "\n"),
    ) || /subagent\?: \{ parentSessionId: string; mode: "one-shot" \| "continuable" \},\s*\n\s*\): StreamHandle/.test(client),
    "followSession 要能带子代理地址（地址拼装在 client 一处）",
  );
  // 分页同样按地址（往前翻历史用 session/page，地址错了一页都取不到）
  assert.ok(
    /this\.client!\.page\(scope\.sessionId, throughSeq, beforeSeq, 50, scope\.subagentAddress\)/.test(controller),
    "分页要带上子代理地址",
  );
  // 一次性子代理点不进去的保护：目录里没有的 id 不切窗口
  assert.ok(
    /text: "@subagentNotFound"/.test(controller),
    "目录里查不到的子代理要如实提示，不把窗口切到开不出来的会话上",
  );
  // 用户 2026-10-20 口径：标题清单是整棵多层树，**点哪一层都算切换**——
  // 目标的父会话与真实模式都来自跨域血缘索引，不再按「只能切兄弟」限制查找空间
  const resolveBlock = requestLines.slice(
    requestLines.indexOf("const resolve = ()"),
    requestLines.indexOf("let hit = resolve()"),
  );
  assert.ok(
    /const indexed = this\.subagentIndex\.get\(childSessionId\)/.test(resolveBlock) &&
      /const parentId = indexed\.parentSessionId;/.test(resolveBlock),
    "openSubagent 要从血缘索引读目标的真实父会话（多层树里点任意一层都能开）",
  );
  assert.ok(
    /await this\.refreshSubagentTitles\(\);/.test(requestLines),
    "索引缺目标时先补一份 session/list（跨进程 / 跨层级血缘的权威来路）",
  );
  assert.ok(
    !/层级不能因为切换而变深/.test(openBody),
    "旧的「只能切兄弟、层级不能变深」限制必须去掉（整套交互已改成多层树切换）",
  );
  // 打开菜单 / 切换前仍要刷新当前视图所属的那级目录：label / activity 才是最新的
  const refresh = controller.slice(
    controller.indexOf("private async refreshSubagents"),
    controller.indexOf("private async openSubagent"),
  );
  assert.ok(
    /void this\.refreshSubagentTitles\(\);/.test(refresh),
    "打开标题清单要补一次 session/list（整棵树的血缘与标题）",
  );
  // 子代理页开菜单时实际请求哪个父目录、已有目录是否复用，见 subagentSwitch.test.ts。
}
console.log("subagentPanel: 会话级切换（真实模式 + 地址化 follow/page）✓");

// ---------- 3b. 状态打底：进入前就能亮出「生成中」 ----------
//
// 子代理不在会话列表里（列表是过滤过的），running 的打底来自父目录行的 activity；
// 父域不在（恢复路径）时用 session/list 原始行的 running。
{
  const ensure = controller.slice(
    controller.indexOf("private ensureScope("),
    controller.indexOf("private openScopeFollow("),
  );
  assert.ok(
    /scope\.running =/.test(ensure) && /entry\.activity === "running"|subagentRunning\.get\(/.test(ensure),
    "ensureScope 要给子代理域一个 running 打底（正在跑的子代理开进来必须立刻是「生成中」）",
  );
  assert.ok(
    /this\.subagentRunning\.set\(item\.sessionId, item\.running\)/.test(controller),
    "refreshSessions 要把子代理行的 running 记下来（恢复路径的打底来源）",
  );
}
console.log("subagentPanel: 子代理域的 running 打底 ✓");

// ---------- 4. 发送与停止按地址路由 ----------
{
  assert.ok(
    /await this\.client\.promptSubagent\(address\.parentSessionId, scope\.sessionId, content, mode, requestId\);/.test(
      controller,
    ),
    "子代理地址的发送走 subagents/prompt（session/prompt 对子代理会话不成立）",
  );
  assert.ok(
    /delivery,\s*content,/.test(client) || /delivery,/.test(client),
    "prompt 的 mode 在 subagents/prompt 上叫 delivery（契约字段名）",
  );
  // 文件附件：官方硬规则（subagent/attachment-invalid）——有文件芯片就不发。
  // 子代理会话**不回显**（官方 sendSession 的 subagent 分支同样绕过 beginSubmission），
  // 所以这里没有能承载失败的那一行，沿用老口径：提示 + 正文回输入框。
  assert.ok(
    /address && content\.some\(\(part\) => part\.type === "file"\)/.test(controller) &&
      /text: "@subagentFilesUnsupported"/.test(controller),
    "子代理会话有文件附件时直接不发并提示（服务端会整轮拒绝）",
  );
  assert.ok(
    /await this\.client\.interruptSubagent\(scope\.sessionId, address\.parentSessionId\)/.test(
      controller,
    ),
    "子代理的停止由客户端协商用户端点与旧代父地址端点",
  );
  // 客户端方法与线格式对齐，见 docs/dsh-server-api.md「端点位置参数名总表」。
  // prompt 的严格线格式与代际协商由 subagentContract.test.ts 的 HTTP stub 验证。
  assert.ok(
    /"subagents\/interruptByParent",\s*\{\s*childSessionId,\s*parentSessionId,\s*mode: "continuable",\s*\}/.test(
      client,
    ),
    "interruptByParent 是三个平铺位置参数（不是 request 包裹）",
  );
}
console.log("subagentPanel: 发送与停止按地址路由 ✓");

// ---------- 5. 一次性子代理 = 只读记录 ----------
{
  assert.ok(
    /state\.subagent\?\.mode === "one-shot" \? \(\s*<div className="composer-readonly" role="status">/.test(
      composer(),
    ),
    "一次性子代理的输入区整个换成只读说明（官方 SubagentReadOnlyComposer 的选举）",
  );
  assert.strictEqual(MESSAGES.subagentReadonlyTitle.zh, "一次性子代理记录");
  assert.ok(MESSAGES.subagentReadonlyBody.zh.includes("一次性任务不支持后续消息"));
  assert.ok(MESSAGES.subagentReadonlyTitle.en && MESSAGES.subagentReadonlyBody.en, "只读说明也须提供英文");
  assert.ok(
    /\.composer-readonly \{/.test(css),
    "只读说明要有样式（替代整个输入区，不是往输入框里塞 disabled）",
  );
  function composer(): string {
    return read("src", "webview", "components", "Composer.tsx");
  }
}
console.log("subagentPanel: 一次性子代理只读 ✓");

// ---------- 6. 上下文随绑定走：切回普通会话时清掉 ----------
{
  // `subagent` 是会话状态片段的一个键：快照全字段下发，切回普通会话时折成 null 清掉
  const sessionView = read("src", "dsh", "sessionView.ts");
  assert.ok(
    /"subagentEntries",\s*"subagent",\s*"subagentTree",\s*"jobs",/.test(sessionViewKeys(sessionViewText())),
    "SessionView 的键清单里要有 subagent 与 subagentTree（切换会话时随快照整体换掉）",
  );
  assert.ok(
    /subagent: \{\s*read: \(source\) => source\.subagent\?\.\(\) as SessionView\["subagent"\],\s*\}/.test(
      sessionViewText(),
    ) && /subagentTree: \{\s*read: \(source\) => source\.subagentTree\?\.\(\) as SessionView\["subagentTree"\],\s*\}/.test(
      sessionViewText(),
    ),
    "字段表里要有 subagent / subagentTree 的取值与折返条目（三处生产者共用一张表）",
  );
  function sessionViewText(): string {
    return read("src", "dsh", "sessionView.ts");
  }
  function sessionViewKeys(text: string): string {
    return text.slice(text.indexOf("export const SESSION_VIEW_KEYS"), text.indexOf("] as const"));
  }
}

// ---------- 7. 注册与打底（2026-09-23 口径，继续有效）：列表不依赖「点开面板」 ----------
//
// unknownEvent.test.ts 覆盖事件注册和继承边界，subagentRowState.test.ts 覆盖状态中继及父子页同步，
// subagentSwitch.test.ts 直接检查开域、重连、菜单补抓的请求次数、目录水位与实际下发帧。
{
  assert.ok(
    CONSUMED_EVENT_TYPES.has("subagent/catalog"),
    "subagent/catalog 要在 CONSUMED_EVENT_TYPES 里（消费但不渲染）",
  );
  assert.ok(
    /adapter\.onSubagentEstablished = \(entry\) => this\.registerSubagent\(scope, entry\);/.test(controller),
    "openScopeFollow 要把 onSubagentEstablished 接到 registerSubagent",
  );
  assert.ok(
    !client.includes('"subagents/list"'),
    "旧代的 subagents/list 端点已按兼容期限删除，不许复活",
  );
  assert.ok(
    /this\.syncSubagentActivity\(status\.sessionId, status\.running\);/.test(controller),
    "api-session/status 中继要同步子代理的 activity（官方 updateCatalogActivity 同款）",
  );
}

console.log("\nsubagentPanel: all assertions passed");
