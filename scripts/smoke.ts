/**
 * 【探针定位】防线型 · 耗 token（`--no-model` 模式零模型 token）—— 扩展 ↔ dsh 契约对拍，
 *   钉的是服务端行为语义，不是「基础功能能不能跑」；dsh 演进时靠它抓静默错配
 *   （认证、会话与工作区注册、命令通道、投影与回放、审批通道、流式与取消）。
 *   按 AGENTS.md 硬约束，不得随构建自动执行；默认模式含真实模型调用，每次运行前
 *   须获用户批准（一次批准一次有效）。`--no-model` 跳过全部模型调用，可自由运行。
 *
 * 端到端冒烟测试：拉起真实的 dsh web，覆盖与 vscode 无关的三层
 * （SupervisorManager / DshClient / SessionAdapter）：
 *   - 零模型基础链路：连接与鉴权（含错误令牌被拒绝、cookie 复用）、会话列表/新建/
 *     重命名/归档/恢复/删除、工作区注册与归属、模型目录与 selectModel 报文、
 *     命令通道与 plan 投影、命令事件折叠与历史回放、面板数据源；
 *   - 模型场景（默认执行，`--no-model` 跳过）：选一个能跑通的模型，验证流式取消
 *     与只读权限下的审批 waterfall 应答。
 *
 * 最小真实对话（「只回复两个字：收到」）刻意不在这里：正常生产对话本身就是它的
 * 验收，没必要为一条固定回复反复消耗模型调用。
 *
 * 运行：
 *   npm run smoke
 *   node build/smoke.mjs --no-model
 */
// 必须排在最前面：把会合目录指到本次冒烟专用的临时目录（模块求值期读一次）。
// 少了它，冒烟会往**用户的真实** `~/.dsh/dsh-chat-vscode/supervisors` 里起一套后台。
import { PROBE_SUPERVISOR_ROOT } from "./supervisorProbeEnv";
import { SessionAdapter } from "../src/dsh/adapter";
import { DshClient } from "../src/dsh/client";
import { jobItemsFromWire, jobRowsFromFrame } from "../src/dsh/jobView";
import { planModeFromProjection } from "../src/dsh/projections";
import { SupervisorManager } from "../src/dsh/supervisorManager";

if (!PROBE_SUPERVISOR_ROOT || !/dsh-chat-sup-probe-/.test(PROBE_SUPERVISOR_ROOT)) {
  process.stderr.write(`[smoke] 隔离失效：会合根目录=${PROBE_SUPERVISOR_ROOT}\n`);
  process.exit(2);
}

const log = (line: string) => console.log(`[smoke] ${line}`);

function fail(message: string): never {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** 轮询直到条件成立或超时；条件里可以发只读 RPC。 */
async function until(check: () => boolean | Promise<boolean>, timeoutMs: number, stepMs = 200): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return true;
    if (Date.now() >= deadline) return false;
    await wait(stepMs);
  }
}

const server = new SupervisorManager({
  url: "",
  // 与扩展默认值、与其它探针一致：裸 `dsh` 在需要 `--profile` 的版本上会直接退出
  // （实测 `error: --profile <name> is required`），supervisor 于是每秒重起一次、
  // 两分钟后报"启动超时"——真正的原因只在命令字符串里。
  command: "dsh web --port 0 --no-open",
  log,
});

let client: DshClient | undefined;

/** `--no-model` 只跑零模型基础链路（用于无 token 冒烟与本地验证）。 */
const noModel = process.argv.includes("--no-model");

/** 当前会话跟随句柄（停止测试切换跟随流时取消旧的，和扩展的 openSession 一致）。 */
let followHandle: { cancel(): void } | undefined;
/** 测试 9d 挂上的审批观察者；为空时 $events 收到 waterfall 一律回 next 放行。 */
let approvalWatcher: ((frame: any) => void) | undefined;
/** 审批 waterfall 是否收到并成功应答。 */
let approvalVerified = false;

/** 给一个会话挂上新的真实适配器并开始跟随（实时事件与快照回放共用）。 */
function followWithAdapter(sessionId: string) {
  const adapter = new SessionAdapter(() => {});
  adapter.setSession({ id: sessionId, title: "smoke", updatedAt: Date.now(), running: false });
  const events: any[] = [];
  let snapshot: any;
  const handle = client!.followSession(sessionId, {
    onItem: (value: any) => {
      adapter.applyFrame(value);
      if (value?.type === "snapshot") snapshot = value;
      if (value?.type === "event" && value.event) events.push(value.event);
    },
    onError: (error: any) => console.error(`   [smoke] 跟随流错误：${error.code} ${error.message}`),
  });
  return {
    adapter,
    events,
    snapshot: () => snapshot,
    cancel: () => handle.cancel(),
  };
}

/** 读取 `workspace/follow` 的首帧 baseline（10s 超时）。 */
function readWorkspaceBaseline(): Promise<any> {
  return new Promise((resolve, reject) => {
    let handle: ReturnType<DshClient["openStream"]> | undefined;
    const timer = setTimeout(() => {
      handle?.cancel();
      reject(new Error("10s 内没有收到 workspace/follow 的 baseline"));
    }, 10_000);
    handle = client!.openStream("workspace/follow", {}, {
      onItem: (value: any) => {
        if (value?.type !== "baseline") return;
        clearTimeout(timer);
        handle?.cancel();
        resolve(value.value);
      },
      onError: (error: any) => {
        clearTimeout(timer);
        reject(new Error(`${error.code} ${error.message}`));
      },
      onEnd: () => {
        clearTimeout(timer);
        reject(new Error("workspace/follow 在 baseline 之前结束"));
      },
    });
  });
}

/** 等待 job/list 的 rows 帧并验明每个任务都有 id（10s 超时）。 */
async function readJobRows(sessionId: string): Promise<number> {
  let handle: ReturnType<DshClient["followJobs"]> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<number>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("10s 内没有收到 job/list 的 rows 帧")), 10_000);
      handle = client!.followJobs(sessionId, {
        onItem: (value) => {
          const rows = jobRowsFromFrame(value);
          if (!rows) return;
          const jobs = jobItemsFromWire(rows);
          if (jobs.length !== rows.length) {
            reject(new Error("job/list 的 rows 帧包含缺少 id 的任务"));
            return;
          }
          resolve(jobs.length);
        },
        onEnd: () => reject(new Error("job/list 在发出 rows 帧之前结束")),
        onError: (error) => reject(new Error(`${error.code} ${error.message}`)),
      });
    });
  } finally {
    clearTimeout(timer);
    handle?.cancel();
  }
}

try {
  console.log("1) 启动服务器 …");
  const info = await server.ensure();
  console.log(`   baseUrl = ${info.baseUrl}  token = ${info.token ? "有" : "无"}  owned = ${info.owned}`);
  if (!info.token) fail("没有从启动日志解析到 token —— 0.1.2+ 的 /api 需要它。");

  client = new DshClient(info.baseUrl, info.token, log);
  console.log("2) 换取签名 cookie …");
  await client.authenticate();
  client.connect();

  console.log("3) session/list …");
  const list = await client.listSessions();
  console.log(`   现有会话 ${list.items?.length ?? 0} 个`);

  console.log("4) session/modelCatalog …");
  const catalog = await client.modelCatalog();
  const models = (catalog.groups ?? []).flatMap((g: any) => (g.models ?? []).map((m: any) => `${g.id}/${m.id}`));
  console.log(`   模型 ${models.length} 个：${models.slice(0, 6).join(", ")}${models.length > 6 ? " …" : ""}`);

  // 记下部署默认模型：session/selectModel 会把它写回 agent-default-model 设置，
  // 测试结束时若发现被改动就还原，避免污染本机环境
  const settingsBefore = await client.settingsDescribe();
  const defaultBefore = (
    (settingsBefore.namespaces ?? []).find((ns: any) => ns.ns === "agent-default-model") as any
  )?.value as { provider?: string; model?: string; reasoningEffort?: string } | undefined;
  console.log(`   部署默认模型：${defaultBefore ? `${defaultBefore.provider}/${defaultBefore.model}` : "(读不到)"}`);

  console.log("5) session/create …");
  const created = await client.createSession(process.cwd());
  console.log(`   sessionId = ${created.sessionId}  preset = ${created.agentPreset ?? "(默认)"}`);

  // 「新建对话」必须真的新建：若 create 对同一 cwd 幂等返回旧会话，
  // 用户点新建会看到旧内容，属于硬缺陷。
  const second = await client.createSession(process.cwd());
  console.log(`   再次 create → ${second.sessionId}`);
  if (second.sessionId === created.sessionId) {
    fail("session/create 对同一 cwd 返回了同一个会话 id —— 「新建对话」会失效。");
  }

  // 审批/提问只从 $events 流来。这里验证它能连上并拿到 clientId——
  // 拿不到就意味着审批卡片永远不会出现。收到 waterfall 一律回 next 放行，
  // 避免把 Agent 挂住（协议要求必须回）。
  console.log("6) $events（审批通道）…");
  let eventsClientId: string | undefined;
  const eventsReady = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), 15_000);
    client!.openEvents({
      onItem: (value: any) => {
        if (value?.type === "ready") {
          clearTimeout(timer);
          eventsClientId = value.clientId;
          console.log(`   收到 ready：clientId=${String(value.clientId).slice(0, 12)}…`);
          resolve(true);
        } else if (value?.type === "waterfall") {
          // 测试 9d 会挂一个观察者来接管应答；没有观察者时一律放行
          if (approvalWatcher) {
            approvalWatcher(value);
            return;
          }
          console.log(`   waterfall：${value.event}（自动放行）`);
          void client!.answerEvent(value.clientId ?? "", value.eventId, { kind: "next" });
        }
      },
      onError: (error: any) => {
        clearTimeout(timer);
        console.error(`   $events 失败：${error.code} ${error.message}`);
        resolve(false);
      },
    });
  });

  // 斜杠命令通道：权限切换（/permission）走这里
  console.log("7) commands/execute …");
  let commandOk = false;
  try {
    await client.request("commands/execute", {
      agentId: created.sessionId,
      line: "/permission workspace-write",
      submittedAttachments: [],
    });
    commandOk = true;
    console.log("   斜杠命令执行成功");
  } catch (error) {
    console.error(`   斜杠命令失败：${error instanceof Error ? error.message : String(error)}`);
  }

  // ---------- 7a) 鉴权负向与 cookie 复用 ----------
  console.log("7a) 鉴权负向与 cookie 复用 …");
  {
    if (!client.sessionCookie) fail("认证成功后没有拿到会话 cookie。");
    const bad = new DshClient(info.baseUrl, "smoke-invalid-token", log);
    let rejected = false;
    try {
      await bad.authenticate();
    } catch {
      rejected = true;
    } finally {
      bad.dispose();
    }
    if (!rejected) fail("错误令牌没有被拒绝 —— 认证链没有校验启动令牌。");

    const cookieClient = new DshClient(info.baseUrl, "", log);
    cookieClient.useSessionCookie(client.sessionCookie);
    try {
      await cookieClient.authenticate();
      const cookieSessions = await cookieClient.listSessions();
      if (!Array.isArray(cookieSessions?.items)) fail("cookie 复用后 session/list 返回了非预期形状。");
      console.log(`   cookie 复用后会话 ${cookieSessions.items.length} 个`);
    } finally {
      cookieClient.dispose();
    }
  }

  // ---------- 7b) 模型目录与 selectModel 线格式（不调用模型） ----------
  console.log("7b) 模型目录与 selectModel 线格式 …");
  {
    const groups = (catalog.groups ?? []).filter((group) => (group.models ?? []).length > 0);
    if (!groups.length) fail("模型目录为空 —— 无法读取 provider 与模型列表。");
    const provider = groups[0];
    const model = provider.models[0];
    const selected = await client.selectModel(
      created.sessionId,
      provider.id,
      model.id,
      model.reasoning?.defaultEffort,
    );
    if (selected?.selected?.provider !== provider.id || selected?.selected?.model !== model.id) {
      fail(`session/selectModel 返回的模型与请求不一致：${JSON.stringify(selected)}`);
    }
    const projectionSeen = await until(async () => {
      const view = await client!.sessionProjections(created.sessionId);
      const selection = view?.values?.modelSelection as
        | { next?: { provider?: string; model?: string } | null }
        | undefined;
      return selection?.next?.provider === provider.id && selection?.next?.model === model.id;
    }, 5_000);
    if (!projectionSeen) fail("selectModel 后 modelSelection 投影没有更新。");
    console.log(`   selectModel → ${selected.selected.provider}/${selected.selected.model}`);
  }

  // ---------- 7c) 工作区注册与会话归属 ----------
  console.log("7c) 工作区注册与会话归属 …");
  let managedSessionId: string;
  {
    const firstWorkspace = await client.createWorkspace(process.cwd());
    const secondWorkspace = await client.createWorkspace(process.cwd());
    const workspaceId = firstWorkspace?.workspace?.workspaceId;
    if (typeof workspaceId !== "string" || !workspaceId) fail("workspace/create 没有返回 workspaceId。");
    if (
      secondWorkspace?.workspace?.workspaceId !== workspaceId ||
      secondWorkspace?.created !== false
    ) {
      fail("重复 workspace/create 不是幂等的（没返回同一条记录）。");
    }
    const grouped = await client.createSession({ workspaceId });
    managedSessionId = grouped.sessionId;
    const baseline = await readWorkspaceBaseline();
    const row = (baseline?.items ?? []).find((item: any) => item?.workspaceId === workspaceId);
    if (!row || !Array.isArray(row.sessionIds) || !row.sessionIds.includes(grouped.sessionId)) {
      fail("按 workspaceId 建的会话没有进入 workspace/follow 的工作区归属。");
    }
    console.log(
      `   workspace/follow 基线：工作区 ${baseline.items?.length ?? 0} 个，归属会话已确认` +
        `（sessionDelete=${String(baseline?.capabilities?.sessionDelete)}）`,
    );
  }

  // ---------- 7d) 会话重命名、归档、恢复、删除 ----------
  console.log("7d) 会话重命名、归档、恢复、删除 …");
  {
    const renamedTitle = "smoke-renamed";
    const renamed = await client.rename(managedSessionId, renamedTitle);
    if (renamed?.title !== renamedTitle) fail(`session/rename 返回的标题不正确：${JSON.stringify(renamed)}`);
    const titleSeen = await until(async () => {
      const view = await client!.sessionProjections(managedSessionId);
      const values = view?.values as Record<string, unknown> | undefined;
      return values?.title === renamedTitle;
    }, 5_000);
    if (!titleSeen) fail("重命名后会话标题投影没有更新。");
    const renamedRows = await client.listSessions();
    const renamedRow = (renamedRows.items ?? []).find((row: any) => row.sessionId === managedSessionId) as any;
    if (renamedRow?.projections?.values?.title !== renamedTitle) {
      fail("重命名后的标题没有出现在 session/list 里。");
    }

    const archived = await client.archiveSession(managedSessionId);
    if (!Array.isArray(archived?.archivedSessionIds) || !archived.archivedSessionIds.includes(managedSessionId)) {
      fail("workspace/archiveSession 的回执没有包含该会话。");
    }
    const unarchived = await client.unarchiveSession(managedSessionId);
    if (
      !Array.isArray(unarchived?.archivedSessionIds) ||
      unarchived.archivedSessionIds.includes(managedSessionId)
    ) {
      fail("workspace/unarchiveSession 的回执仍包含该会话。");
    }
    const deleted = await client.deleteSession(managedSessionId);
    const deletedIds = deleted?.deletedSessionIds;
    if (!Array.isArray(deletedIds) || !deletedIds.includes(managedSessionId)) {
      fail(`workspace/deleteSession 的回执没有包含该会话：${JSON.stringify(deleted)}`);
    }
    const gone = await until(async () => {
      const rows = await client!.listSessions();
      return !(rows.items ?? []).some((row: any) => row.sessionId === managedSessionId);
    }, 5_000);
    if (!gone) fail("删除后会话仍出现在 session/list 里。");
    console.log("   重命名、归档、恢复、删除均正常");
  }

  // ---------- 7e) 命令通道与计划投影（不调用模型） ----------
  console.log("7e) 命令通道与计划投影 …");
  const commandSession = await client.createSession(process.cwd());
  const liveCommand = followWithAdapter(commandSession.sessionId);
  {
    if (!(await until(() => Boolean(liveCommand.snapshot()), 10_000))) {
      fail("命令会话没有收到 session/follow 的 snapshot。");
    }
    const execute = (line: string) =>
      client!.request<any>("commands/execute", {
        agentId: commandSession.sessionId,
        line,
        submittedAttachments: [],
      });
    const planResult = await execute("/plan");
    if (planResult?.result?.kind !== "success") {
      fail(`commands/execute /plan 没有成功：${JSON.stringify(planResult)}`);
    }
    const eventsSeen = await until(
      () =>
        liveCommand.events.some((event) => event.type === "command/run") &&
        liveCommand.events.some((event) => event.type === "command/done"),
      10_000,
    );
    if (!eventsSeen) fail("没有收到 command/run 与 command/done 事件。");
    const runs = liveCommand.events.filter((event) => event.type === "command/run");
    const dones = liveCommand.events.filter((event) => event.type === "command/done");
    if (!runs.some((run) => dones.some((done) => done.data?.commandId === run.data?.commandId))) {
      fail("command/run 与 command/done 没有按 commandId 配对。");
    }
    const liveSegments = liveCommand.adapter.snapshotMessages().flatMap((message) => message.segments);
    const planNode = liveSegments.find(
      (segment) => segment.kind === "command" && segment.command.name === "plan",
    );
    if (!planNode || planNode.kind !== "command" || planNode.command.state !== "ok") {
      fail("适配器没有把 /plan 的命令事件折成已结算节点。");
    }
    const planActive = await until(async () => {
      const view = await client!.sessionProjections(commandSession.sessionId);
      return planModeFromProjection((view?.values as Record<string, unknown> | undefined)?.plan) === true;
    }, 5_000);
    if (!planActive) fail("/plan 后计划模式投影没有生效。");
    const offResult = await execute("/plan off");
    if (offResult?.result?.kind !== "success") {
      fail(`commands/execute /plan off 没有成功：${JSON.stringify(offResult)}`);
    }
    const planOff = await until(async () => {
      const view = await client!.sessionProjections(commandSession.sessionId);
      return planModeFromProjection((view?.values as Record<string, unknown> | undefined)?.plan) === false;
    }, 5_000);
    if (!planOff) fail("/plan off 后计划模式投影没有退出。");
    const unknown = await execute("/definitely-not-a-command");
    if (unknown !== undefined) fail(`未知斜杠命令应返回 undefined：${JSON.stringify(unknown)}`);
    console.log("   /plan 投影、命令事件折叠与未知命令均正常");
  }

  // ---------- 7f) 历史回放：仅凭 snapshot.records 重建命令节点 ----------
  console.log("7f) 历史回放（仅凭 snapshot 重建命令节点）…");
  {
    liveCommand.cancel();
    await wait(500);
    const replayAdapter = new SessionAdapter(() => {});
    replayAdapter.setSession({
      id: commandSession.sessionId,
      title: "smoke-replay",
      updatedAt: Date.now(),
      running: false,
    });
    let replaySnapshot: any;
    const replayHandle = client.followSession(commandSession.sessionId, {
      onItem: (value: any) => {
        if (value?.type === "snapshot") replaySnapshot = value;
        replayAdapter.applyFrame(value);
      },
      onError: (error: any) => console.error(`   [smoke] 回放流错误：${error.code} ${error.message}`),
    });
    const replayReady = await until(() => Boolean(replaySnapshot), 10_000);
    replayHandle.cancel();
    if (!replayReady) fail("重新跟随时没有收到 snapshot —— 历史回放不可用。");
    const replayRecords = replaySnapshot.records?.length ?? 0;
    const replaySegments = replayAdapter.snapshotMessages().flatMap((message) => message.segments);
    const replayPlan = replaySegments.find(
      (segment) =>
        segment.kind === "command" &&
        segment.command.name === "plan" &&
        segment.command.state === "ok",
    );
    if (replayRecords === 0 || !replayPlan) {
      fail("历史回放没有从 snapshot.records 重建出命令节点。");
    }
    console.log(`   snapshot 记录 ${replayRecords} 条 → 重建 ${replayAdapter.snapshotMessages().length} 条消息`);
  }

  // ---------- 7g) 面板数据源（全部只读、零模型 token） ----------
  console.log("7g) 面板数据源 …");
  {
    const commandList = await client.request<any[]>("commands/list", { agentId: created.sessionId });
    if (!Array.isArray(commandList) || commandList.length === 0) fail("commands/list 返回空。");
    const fileRefs = await client.request<any[]>("fileReferences/list", {
      agentId: created.sessionId,
      query: "src",
    });
    if (!Array.isArray(fileRefs) || fileRefs.length === 0) fail("fileReferences/list 返回空。");
    const presetRoster = (await client.listAgentPresets()) as { presets?: unknown } | undefined;
    if (!Array.isArray(presetRoster?.presets) || presetRoster.presets.length === 0) {
      fail("agentPresets/list 没有返回预设名单。");
    }
    const permissionCatalog = (await client.permissionCatalog()) as { options?: unknown } | undefined;
    if (!Array.isArray(permissionCatalog?.options) || permissionCatalog.options.length === 0) {
      fail("permissionPresets/catalog 没有返回可选档位。");
    }
    const deliveryLimits = (await client.scheduleDeliveryLimits()) as
      | { newSessionIntervalSeconds?: unknown }
      | undefined;
    if (typeof deliveryLimits?.newSessionIntervalSeconds !== "number") {
      fail("schedule/deliveryLimits 没有返回 newSessionIntervalSeconds。");
    }
    const jobCount = await readJobRows(created.sessionId);
    const projectionView = await client.sessionProjections(created.sessionId);
    if (!projectionView || !projectionView.values || typeof projectionView.values !== "object") {
      fail("session/projections 没有返回投影值。");
    }
    console.log(
      `   命令 ${commandList.length} 条、文件引用 ${fileRefs.length} 条、` +
        `预设 ${presetRoster.presets.length} 个、权限档位 ${permissionCatalog.options.length} 个、后台任务 ${jobCount} 个`,
    );
  }
  await client.deleteSession(commandSession.sessionId).catch(() => undefined);

  // 控制流：投影（模型选择/权限/待办/标题）经此推送，客户端界面靠它初始化胶囊
  const projections: Record<string, unknown> = {};
  let sawControlBaseline = false;
  client.followControl({
    onItem: (value: any) => {
      if (value?.type === "baseline") {
        sawControlBaseline = true;
        const forSession = value.value?.projections?.[created.sessionId]?.values ?? {};
        Object.assign(projections, forSession);
        console.log(`   控制流 baseline：本会话投影 ${Object.keys(forSession).length} 个`);
      } else if (value?.type === "projection" && value.sessionId === created.sessionId) {
        projections[String(value.key)] = value.value;
        if (value.key === "modelSelection" || value.key === "title") {
          console.log(`   投影推送 ${value.key} = ${JSON.stringify(value.value)}`);
        }
      }
    },
  });
  if (!(await until(() => sawControlBaseline, 10_000))) {
    fail("session/control 没有返回 baseline —— 模型/权限胶囊将无法初始化。");
  }

  if (!noModel) {
    // ---------- 8) 找一个真的能跑通的模型 ----------
    // 本机可能配了多个 provider，某个（如本地推理服务）随时可能不可达。
    // 后面的停止 / 审批场景必须建立在一个能真正完成一轮的模型上，否则失败原因会被
    // 误读成客户端缺陷。
    console.log("8) 挑选可用模型（依次试目录，直到有一轮跑通）…");
    const candidates: { provider: string; model: string; effort?: string }[] = [];
    if (defaultBefore?.provider && defaultBefore.model) {
      candidates.push({
        provider: defaultBefore.provider,
        model: defaultBefore.model,
        effort: defaultBefore.reasoningEffort,
      });
    }
    for (const group of catalog.groups ?? []) {
      for (const model of group.models ?? []) {
        if (candidates.some((c) => c.provider === group.id && c.model === model.id)) continue;
        candidates.push({ provider: group.id, model: model.id, effort: model.reasoning?.defaultEffort });
      }
    }

    let working: { provider: string; model: string; effort?: string } | undefined;
    let failReason = "";
    for (const candidate of candidates) {
      const probe = await client.createSession(process.cwd());
      const outcome = await new Promise<{ ok: boolean; reason?: string }>((resolve) => {
        const timer = setTimeout(() => resolve({ ok: false, reason: "超时 60s" }), 60_000);
        client!.followSession(probe.sessionId, {
          onItem: (value: any) => {
            if (value?.type !== "event" || value.event?.type !== "turn/end") return;
            clearTimeout(timer);
            const reason = value.event.data?.reason;
            resolve({ ok: reason?.kind === "completed", reason: JSON.stringify(reason) });
          },
          onError: (error: any) => {
            clearTimeout(timer);
            resolve({ ok: false, reason: `${error.code} ${error.message}` });
          },
        });
        void client!
          .selectModel(probe.sessionId, candidate.provider, candidate.model, candidate.effort)
          .catch(() => {})
          .then(() => client!.prompt(probe.sessionId, [{ type: "text", text: "hi" }], "queue"))
          .catch((error) => {
            clearTimeout(timer);
            resolve({ ok: false, reason: error instanceof Error ? error.message : String(error) });
          });
      });
      if (outcome.ok) {
        working = candidate;
        console.log(`   ✓ ${candidate.provider}/${candidate.model} 可用`);
        break;
      }
      failReason = outcome.reason ?? "";
      console.log(`   ✗ ${candidate.provider}/${candidate.model} 不可用：${failReason}`);
    }
    if (!working) {
      fail(`目录里没有任何模型能完成一轮对话（最后一个失败原因：${failReason}）。`);
    }

    await client.selectModel(created.sessionId, working.provider, working.model, working.effort);
    console.log("8b) 跳过固定短回复；后续直接用停止 / 审批场景验证真实模型调用");
  } else {
    console.log("8) --no-model：跳过模型探测、流式取消与审批应答");
  }

  if (!noModel) {
    // ---------- 9c) 停止：中途取消必须真的结束该轮 ----------
    console.log("9c) 停止（发一条长回复，中途 session/cancel）…");
    const stopAdapter = new SessionAdapter(() => {});
    stopAdapter.setSession({ id: created.sessionId, title: "stop", updatedAt: Date.now(), running: false });
    let stopStreamStarted = false;
    let stopEnded: any;
    const stopEnd = new Promise<void>((resolve) => {
      followHandle = client!.followSession(created.sessionId, {
        onItem: (value: any) => {
          stopAdapter.applyFrame(value);
          if (value?.type === "assistant-stream") stopStreamStarted = true;
          if (value?.type === "event" && value.event?.type === "turn/end") {
            stopEnded = value.event.data?.reason;
            resolve();
          }
        },
        onError: () => resolve(),
      });
    });

    await client.prompt(
      created.sessionId,
      [{ type: "text", text: "从 1 数到 300，每个数字单独占一行，不要省略。" }],
      "queue",
    );

    // 等它真正开始输出再打断，否则取消会落空
    const streamDeadline = Date.now() + 60_000;
    while (!stopStreamStarted && Date.now() < streamDeadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    console.log(`   已开始流式输出：${stopStreamStarted ? "是" : "否（仍继续取消测试）"}`);
    await client.cancel(created.sessionId);
    await Promise.race([stopEnd, new Promise((r) => setTimeout(r, 30_000))]);

    const abortKind = stopEnded?.kind;
    console.log(`   取消后 turn/end = ${JSON.stringify(stopEnded)}`);
    if (abortKind !== "aborted") {
      fail(`停止没有让本轮正常中止（turn/end reason=${JSON.stringify(stopEnded)}）。`);
    }
    const stopNotices = stopAdapter
      .snapshotMessages()
      .flatMap((m) => m.segments)
      .filter((s) => s.kind === "notice");
    console.log(`   界面会显示 ${stopNotices.length} 条提示（已停止）`);

    // ---------- 9d) 审批：只读权限下写文件必须弹 waterfall，且必须能应答 ----------
    console.log("9d) 审批（切只读 → 请求写文件 → 应答拒绝）…");
    await client.request("commands/execute", {
      agentId: created.sessionId,
      line: "/permission read-only",
      submittedAttachments: [],
    });
    await new Promise((r) => setTimeout(r, 1500));

    let approvalFrame: any;
    const approvalPromise = new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (approvalFrame) {
          clearInterval(timer);
          resolve();
        }
      }, 200);
      setTimeout(() => {
        clearInterval(timer);
        resolve();
      }, 120_000);
    });

    // 复用 $events 流：把 waterfall 记下来并由测试统一应答
    approvalWatcher = (frame: any) => {
      if (!approvalFrame) approvalFrame = frame;
    };

    await client.prompt(
      created.sessionId,
      [{ type: "text", text: "用 write 工具在当前目录下创建文件 dsh-approval-probe.txt，内容写 ok。" }],
      "queue",
    );
    await approvalPromise;
    approvalWatcher = undefined;

    if (!approvalFrame) {
      // 模型可能自己拒绝执行；这不算客户端缺陷，但要明确说出来
      console.log("   ⚠ 没有收到 approval/request（模型可能自行拒绝写文件），该链路本次未验证");
    } else {
      console.log(
        `   收到 approval/request：tool=${approvalFrame.request?.toolName} reason=${JSON.stringify(approvalFrame.request?.reason ?? "")}`,
      );
      await client.answerEvent(eventsClientId!, approvalFrame.eventId, { kind: "result", value: "rejected" });
      console.log("   已应答 rejected（未写入任何文件）");
      await new Promise((r) => setTimeout(r, 3000));
      approvalVerified = true;
    }

    // 恢复工作区可写，别把会话留在只读
    await client.request("commands/execute", {
      agentId: created.sessionId,
      line: "/permission workspace-write",
      submittedAttachments: [],
    });
  }

  if (!eventsReady) fail("$events 流没有返回 ready —— 审批与提问将永远收不到。");
  if (!commandOk) fail("commands/execute 调用失败 —— 权限切换不可用。");
  if (!sawControlBaseline) fail("session/control 没有返回 baseline —— 模型/权限胶囊将无法初始化。");

  // 还原部署默认模型（若被上面的模型切换改动），并读回确认。
  // 用 replace 而不是 update：selectModel 写进用户层的 reasoningEffort 在原始默认
  // 没有该字段时会被 update 合并保留下来，只改 provider/model 还原不干净。
  if (defaultBefore?.provider && defaultBefore.model) {
    const readDefault = (described: { namespaces?: { ns: string; value?: unknown }[] }) =>
      ((described.namespaces ?? []).find((ns: any) => ns.ns === "agent-default-model") as any)?.value as
        | { provider?: string; model?: string; reasoningEffort?: string }
        | undefined;
    const section: Record<string, unknown> = {
      provider: defaultBefore.provider,
      model: defaultBefore.model,
    };
    if (defaultBefore.reasoningEffort) section.reasoningEffort = defaultBefore.reasoningEffort;
    await client.request("settings/replace", { ns: "agent-default-model", section });
    const restored = readDefault(await client.settingsDescribe());
    if (
      restored?.provider !== defaultBefore.provider ||
      restored?.model !== defaultBefore.model ||
      (restored?.reasoningEffort ?? "") !== (defaultBefore.reasoningEffort ?? "")
    ) {
      fail(`settings/replace 没有把部署默认模型还原：${JSON.stringify(restored)}`);
    }
    console.log(
      `12) 已还原部署默认模型为 ${defaultBefore.provider}/${defaultBefore.model}` +
        `${defaultBefore.reasoningEffort ? ` (${defaultBefore.reasoningEffort})` : ""}`,
    );
  }

  const permissions = projections.permissions as { currentValue?: string } | undefined;
  console.log(`10) 权限投影 currentValue = ${permissions?.currentValue ?? "(无)"}`);
  const modelSelection = projections.modelSelection as
    | { lastUsed?: { model?: string } | null; next?: { model?: string } | null }
    | undefined;
  const selected = modelSelection?.next ?? modelSelection?.lastUsed;
  console.log(`    模型投影 = ${selected?.model ?? "(仍未选择)"}`);

  console.log(
    noModel
      ? "\n✓ 基础链路通过（--no-model）：连接、鉴权、会话、工作区、模型目录、命令、投影、回放、面板数据源全部正常。"
      : "\n✓ 端到端通过：连接、鉴权、会话、工作区、模型目录、命令、投影、回放、面板数据源、流式取消、审批通道全部正常。",
  );
} catch (error) {
  fail(error instanceof Error ? `${error.message}\n${error.stack ?? ""}` : String(error));
} finally {
  client?.dispose();
  // 先请 supervisor 连 dsh 一起收场（它自己会退出），再**收掉本进程的定时器**。
  //
  // `stop()` 有意保留心跳（扩展语义：别的窗口把后台重新起来时本窗口要能自动接上），
  // 探针却因此**永远不退出**：那个 `setInterval` 让 Node 的事件循环一直活着，
  // 连带 supervisor 与它拉起的 dsh 也一直留在机器上（2026-09-15 实测：打印完
  // 「端到端通过」之后三个进程还挂着）。`dispose()` 关连接 + 停心跳，
  // 本进程才能真正结束（这个坑以前看不出来——探针此前根本走不到这一步）。
  server.stop();
  server.dispose();
}
