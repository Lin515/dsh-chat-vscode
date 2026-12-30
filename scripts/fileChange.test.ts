/**
 * 文件芯片分类与打开目标：执行世界存在性 + 本机附件 source 的边界。
 *
 * 旧实现靠本机 stat + git 清单；本设计明确不再把本机同名文件 / git 清单当成
 * 执行世界证据。断言钉住新判据，以及 controller 不再走 `git.openChange` /
 * 本机 `Uri.file` 打开模型路径。
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mock } from "node:test";
import {
  fileChangeKind,
  isNotFoundError,
  resolveChipPath,
  sessionCreationCwd,
  splitPathLineSuffix,
} from "../src/dsh/fileChange";
import { HostFileAccess, isExecutionWorldAbsolute, sameExecutionPath } from "../src/dsh/remoteFiles";
import type { SessionControlFrame, SessionFollowFrame } from "../src/dsh/protocol";
import { SessionScope } from "../src/dsh/scope";
import { resolveWorkspacePath } from "../src/shared/workspacePath";
import { executedCommands, workspace } from "./vscodeTestStub";

// ---------- 1. 只有明确 absent 才画删除线 ----------
{
  assert.strictEqual(fileChangeKind("present"), undefined, "present 不标记号：没有已验证的 git 映射");
  assert.strictEqual(fileChangeKind("unknown"), undefined, "unknown 不标记号（权限/离线/失效不是删除）");
  assert.strictEqual(fileChangeKind("absent"), "deleted", "Host 明确 not-found 才 deleted");
}
console.log("fileChange: 执行世界存在性三态分类 ✓");

// ---------- 2. 本机附件 source 的路径解析（与模型路径分开） ----------
{
  const win = process.platform === "win32";
  const cwd = win ? "D:\\dev\\app" : "/srv/dev/app";
  const under = (relative: string) => (win ? `${cwd}\\${relative.replace(/\//g, "\\")}` : `${cwd}/${relative}`);
  assert.strictEqual(resolveChipPath(cwd, "src/a.ts"), under("src/a.ts"));
  assert.strictEqual(resolveChipPath(undefined, "/abs/a.ts"), "/abs/a.ts");
  assert.strictEqual(resolveChipPath(undefined, "src/a.ts"), undefined, "本机 source 相对且无基准时不猜");
  assert.strictEqual(resolveChipPath(cwd, ""), undefined);
}
console.log("fileChange: 本机附件 source 路径解析 ✓");

// ---------- 2b. 创建目录账本优先：被隐藏的子代理也拿得到 ----------
{
  const authority = new Map([["sub", "/work/sub"]]);
  const visible = [{ id: "parent", cwd: "/work/parent" }];
  assert.strictEqual(
    sessionCreationCwd(authority, visible, "sub"),
    "/work/sub",
    "可见列表里没有的子代理，创建目录从权威账本取",
  );
  assert.strictEqual(
    sessionCreationCwd(authority, visible, "parent"),
    "/work/parent",
    "账本与可见列表都有时以账本为准",
  );
  assert.strictEqual(
    sessionCreationCwd(new Map(), visible, "parent"),
    "/work/parent",
    "账本未到时才回退可见列表",
  );
  assert.strictEqual(
    sessionCreationCwd(undefined, visible, "missing"),
    undefined,
    "两处都不知道就不猜（绝不用执行目录 / 窗口 cwd）",
  );
}
console.log("fileChange: 创建目录权威账本优先 ✓");

// ---------- 3. 尾部行号拆分 ----------
{
  assert.deepStrictEqual(splitPathLineSuffix("src/a.ts:12"), { path: "src/a.ts", line: 12 });
  assert.deepStrictEqual(splitPathLineSuffix("src/a.ts:12-40"), { path: "src/a.ts", line: 12 });
  assert.deepStrictEqual(splitPathLineSuffix("src/a.ts:12:5"), { path: "src/a.ts", line: 12 });
  assert.deepStrictEqual(splitPathLineSuffix("D:\\dev\\app\\src\\a.ts:9"), {
    path: "D:\\dev\\app\\src\\a.ts",
    line: 9,
  });
  assert.strictEqual(splitPathLineSuffix("src/a.ts"), undefined);
  assert.strictEqual(splitPathLineSuffix("C:12"), undefined);
  assert.strictEqual(splitPathLineSuffix("src/a.ts:0"), undefined);
}
console.log("fileChange: 行号/盘符拆分 ✓");

// ---------- 4. 本机 FileNotFound 判据只服务附件 source ----------
{
  assert.strictEqual(isNotFoundError({ code: "FileNotFound" }), true);
  assert.strictEqual(isNotFoundError({ code: "NoPermissions" }), false);
  assert.strictEqual(isNotFoundError({ code: "Unavailable" }), false);
  assert.strictEqual(isNotFoundError(new Error("ENOENT")), false);
}
console.log("fileChange: 本机附件 stat 的 not-found 判据 ✓");

// ---------- 5. 接线：模型路径不再走本机 / git ----------
{
  const source = (path: string) => readFileSync(join(process.cwd(), "src", "dsh", path), "utf8");
  const controller = source("controller.ts");
  const remote = source("remoteFiles.ts");
  const provider = source("remoteFileSystem.ts");
  const extension = readFileSync(join(process.cwd(), "src", "extension.ts"), "utf8");

  assert.ok(/workspaceFiles\/stat/u.test(remote), "存在性/绝对路径必须走 workspaceFiles.stat");
  assert.ok(/workspaceFiles\/read/u.test(remote), "文本走 workspaceFiles.read 分页");
  assert.ok(/\/api\/file\?/u.test(remote), "字节走认证 /api/file");
  assert.ok(/workspaceFileScopeId/u.test(remote), "scope 绑定 session");

  assert.ok(/remoteFileUri\(/u.test(controller), "普通文件打开走执行世界资源 URI");
  assert.ok(!/git\.openChange/u.test(controller), "不再有未验证的本机 git 回退");
  assert.ok(!/hasWorkingChange/u.test(controller), "不再按本机 git 清单分类");
  assert.ok(
    /private async openRealFile\([\s\S]*?vscode\.Uri\.file\(stat\.absolutePath\)/u.test(controller),
    "模型路径只有本机原件那一档才 Uri.file，且必须在本机校验链里",
  );
  assert.ok(
    /vscode\.Uri\.file\(resolved\)/u.test(controller),
    "本机附件 source 仍允许 Uri.file（与模型路径分开）",
  );
  assert.ok(/this\.adoptClient\(client\)/u.test(controller), "连接换代统一收口");
  assert.ok(/resolveHostFileConnection/u.test(controller), "provider 只按原连接 id 解析资源");
  assert.ok(/classifyFiles\(sessionId, paths, \{/u.test(controller), "芯片分类带会话 scope 并捕获建域连接");
  assert.ok(/readHostImages\(access, sessionId/u.test(controller), "正文图片按会话执行世界读取");
  assert.ok(/const defaultDir =\s*vscode\.workspace\.workspaceFolders/u.test(controller), "保存对话框默认本机目的地");

  assert.ok(/REMOTE_FILE_SCHEME/u.test(provider) && /isReadonly/u.test(extension), "只读虚拟 FS 在扩展激活期注册");
  assert.ok(/workspaceFiles\/changes/u.test(readFileSync(join(process.cwd(), "src", "dsh", "client.ts"), "utf8")), "打开中的资源订阅 change feed");
}
console.log("fileChange: controller / provider 接线（无本机 stat / git 回退）✓");

// ---------- 6. `@目录` 展开：按**当前有效工作区根**解析（真控制器） ----------
//
// 相对 `@目录/` 是用户**此刻**点开的动作，不是历史轮次的记录目标：基准取
// `scope.workingDirectory` 投影（`executionCwdOf`），缺投影时按原规则回退会话创建
// 目录。动作先问执行世界 `workspaceFiles.stat`，只有目录证据才进入打开分派。

// 动态 import：让 alias（esbuild 打包期）把 controller 依赖的 vscode 换成 stub。
const { ChatController } = await import("../src/dsh/controller");
const { mkdirSync, mkdtempSync, symlinkSync, unlinkSync } = await import("node:fs");
const { tmpdir } = await import("node:os");

const REVEAL_SESSION = "session-reveal-root";
/** A = 会话创建目录；B = 当前执行目录（投影）。 */
const REVEAL_CREATION = mkdtempSync(join(tmpdir(), "reveal-creation-"));
const REVEAL_EXECUTION = mkdtempSync(join(tmpdir(), "reveal-execution-"));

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

function fileController() {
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
  return new ChatController(
    server as never,
    () => undefined,
    emptyMemento() as never,
    emptyMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
}

/** 真控制器 + 假客户端：只记 `openHostPath` 与 RPC，用来证明解析基准与目录证据。 */
function revealHarness(options: {
  workingDirectory?: string;
  creationCwd?: string | null;
  directories?: readonly string[];
}) {
  const opened: { path: string; action?: string }[] = [];
  const requests: { method: string; args?: Record<string, unknown> }[] = [];
  const controller = fileController();
  const client = {
    async canOpenHostPath() {
      return true;
    },
    async openHostPath(path: string, action?: "open" | "reveal") {
      opened.push({ path, ...(action === undefined ? {} : { action }) });
      return { opened: true };
    },
    async request(method: string, args?: Record<string, unknown>) {
      requests.push({ method, ...(args === undefined ? {} : { args }) });
      if (method !== "workspaceFiles/stat") return undefined;
      const path = (args?.location as { path?: unknown } | undefined)?.path;
      assert.strictEqual(typeof path, "string", "workspaceFiles/stat 的目标在 location.path");
      if (options.directories?.includes(path as string)) {
        throw {
          code: "workspace-file/not-regular-file",
          details: { path, kind: "directory" },
        };
      }
      return { absolutePath: path, version: "v1", bytes: 1 };
    },
    async getJson() {
      return undefined;
    },
  };
  const internals = controller as unknown as {
    connection: string;
    client: unknown;
    viewSessions: Map<string, string>;
    scopes: Map<string, unknown>;
    sessionCwds: Map<string, string>;
    hostFiles?: HostFileAccess;
  };
  internals.connection = "connected";
  internals.client = client;
  internals.hostFiles = new HostFileAccess(client as never);
  internals.viewSessions.set("v1", REVEAL_SESSION);
  internals.scopes.set(REVEAL_SESSION, {
    sessionId: REVEAL_SESSION,
    workingDirectory: options.workingDirectory,
  });
  if (options.creationCwd !== null) {
    internals.sessionCwds.set(REVEAL_SESSION, options.creationCwd ?? REVEAL_CREATION);
  }
  const notifications = (
    controller as unknown as {
      notifications: {
        pendingCount(): number;
        visible(sessionId?: string): { text: string; level: string }[];
      };
    }
  ).notifications;
  return { controller, opened, requests, notifications };
}

{
  // 已切到 B：相对目录按当前执行目录拼，不是创建目录
  const resolved = resolveWorkspacePath(REVEAL_EXECUTION, "sub/dir");
  const h = revealHarness({ workingDirectory: REVEAL_EXECUTION, directories: [resolved] });
  await h.controller.handle({ type: "revealPath", path: "sub/dir" } as never, "v1");
  assert.strictEqual(h.opened.length, 1, "要请求一次 Host 原生展开");
  assert.strictEqual(h.opened[0]!.action, "open");
  assert.ok(
    sameExecutionPath(h.opened[0]!.path, resolved),
    `相对目录按当前执行目录解析，实际 ${h.opened[0]!.path}`,
  );
  assert.deepStrictEqual(h.requests.map((entry) => entry.method), ["workspaceFiles/stat"], "展开目录前先问执行世界目录证据");
  assert.strictEqual(
    (h.requests[0]!.args?.location as { path?: string } | undefined)?.path,
    resolved,
    "目录证据按当前执行目录解析后的绝对路径查询",
  );
  assert.strictEqual(h.notifications.pendingCount(), 0, "成功不出提示");

  // 开头的 `./` 是可丢的语法前缀（与官方 resolveWorkspacePath 同口径）
  await h.controller.handle({ type: "revealPath", path: "./sub/dir" } as never, "v1");
  assert.ok(sameExecutionPath(h.opened[1]!.path, resolved));
}

{
  // 还没有执行目录投影：按原规则回退会话创建目录
  const resolved = resolveWorkspacePath(REVEAL_CREATION, "sub/dir");
  const h = revealHarness({ workingDirectory: undefined, directories: [resolved] });
  await h.controller.handle({ type: "revealPath", path: "sub/dir" } as never, "v1");
  assert.ok(
    sameExecutionPath(h.opened[0]!.path, resolved),
    `缺投影时回退创建目录，实际 ${h.opened[0]!.path}`,
  );
}

{
  // 绝对目录不受根影响（原样交给 Host 复核）
  const absolute = join(tmpdir(), "reveal-absolute");
  const h = revealHarness({ workingDirectory: REVEAL_EXECUTION, directories: [absolute] });
  await h.controller.handle({ type: "revealPath", path: absolute } as never, "v1");
  assert.strictEqual(h.opened[0]!.path, absolute, "绝对路径原样交给 Host");
}

{
  // 两个根都没有：明确报不可定位，不猜本机路径
  const h = revealHarness({ workingDirectory: undefined, creationCwd: null });
  await h.controller.handle({ type: "revealPath", path: "sub/dir" } as never, "v1");
  assert.deepStrictEqual(h.opened, [], "没有可信根时不调用原生打开");
  assert.strictEqual(h.requests.length, 0);
  assert.strictEqual(h.notifications.pendingCount(), 1);
  assert.strictEqual(h.notifications.visible(REVEAL_SESSION)[0]?.text, "@chipPathUnresolved");
}
console.log("fileChange: `@目录` 展开按当前执行目录（缺投影回退创建目录），动作时先取执行世界 stat 证据 ✓");

// ---------- 7. 打开文件 / 芯片分类 / 附件回退：发 RPC 前先解析成执行世界绝对路径 ----------
//
// 0.4.0-alpha.2 起 `workspaceFiles/*` 只认 `location.path` 的执行世界绝对路径，Host 不再
// 按会话根解释相对输入。三条消费链都要在发 RPC 前用 `sessionFilePath` 解析：执行目录
// 优先，缺投影时回退创建目录；绝对输入原样转发。芯片分类的结果表键仍是原始芯片路径。
{
  const SESSION = "session-file-path";
  const EXEC = REVEAL_EXECUTION;
  const CREATE = REVEAL_CREATION;
  const CHIP = join("src", "chip.ts");

  interface PathHarness {
    controller: InstanceType<typeof ChatController>;
    requests: { method: string; args: Record<string, unknown> }[];
    opened: { path: string; action?: string }[];
    frames: Array<{ type?: unknown; [key: string]: unknown }>;
    scope: SessionScope;
    notifications: {
      pendingCount(): number;
      visible(sessionId?: string): { text: string; level: string }[];
    };
    openFollow(): void;
    projectHost(seq: number, hostId: string): void;
  }

  function pathHarness(options: {
    workingDirectory?: string;
    creationCwd?: string | null;
    missing?: readonly string[];
    directories?: readonly string[];
    /** 模拟非普通文件的详情，legacy 表示旧 Host 缺 kind。 */
    nonRegular?: "legacy" | "symlink" | "other";
    unavailable?: readonly string[];
    local?: boolean;
    /** 非回环外部连接：连接本机可达但执行世界不在本机。 */
    external?: boolean;
    /** 在 stat 发起与收到结果之间控制时序。 */
    onStat?: (path: string, hostId: string | undefined) => void | Promise<void>;
    followSnapshot?: SessionFollowFrame;
    headless?: boolean;
  }): PathHarness {
    const controller = fileController();
    const requests: { method: string; args: Record<string, unknown> }[] = [];
    const opened: { path: string; action?: string }[] = [];
    const frames: Array<{ type?: unknown; [key: string]: unknown }> = [];
    controller.subscribe((target, frame) => {
      if (target === "v1") frames.push(frame as { type?: unknown; [key: string]: unknown });
    });
    const client = {
      async request(method: string, args: Record<string, unknown>) {
        requests.push({ method, args });
        if (method !== "workspaceFiles/stat") return undefined;
        assert.strictEqual("path" in args, false, "0.4.0-alpha.2 起不再发送平铺 path");
        const { path, hostId } = args.location as { path?: unknown; hostId?: string };
        assert.ok(typeof path === "string", "workspaceFiles/stat 的目标在 location.path");
        await options.onStat?.(path, hostId);
        if (options.missing?.includes(path)) throw { code: "workspace-file/not-found" };
        if (options.directories?.includes(path)) {
          throw {
            code: "workspace-file/not-regular-file",
            details: { path, kind: "directory" },
          };
        }
        if (options.nonRegular) {
          throw {
            code: "workspace-file/not-regular-file",
            details: options.nonRegular === "legacy" ? { path } : { path, kind: options.nonRegular },
          };
        }
        if (options.unavailable?.includes(path)) {
          throw { code: "workspace-file/host-not-authorized" };
        }
        return { absolutePath: path, version: "v1", bytes: 1 };
      },
      async canOpenHostPath() {
        return true;
      },
      async openHostPath(path: string, action?: "open" | "reveal") {
        opened.push({ path, ...(action === undefined ? {} : { action }) });
        return { opened: true };
      },
      async getJson() {
        return undefined;
      },
      followSession(_sessionId: string, handler: { onItem(frame: SessionFollowFrame): void }) {
        if (options.followSnapshot) handler.onItem(options.followSnapshot);
        return { cancel() {} };
      },
      followJobs() {
        return { cancel() {} };
      },
      followControl() {
        return { cancel() {} };
      },
    };
    const internals = controller as unknown as {
      connection: string;
      client: unknown;
      hostFiles?: HostFileAccess;
      viewSessions: Map<string, string>;
      viewBindings: Map<string, number>;
      viewBindingSeq: number;
      scopes: Map<string, SessionScope>;
      sessionCwds: Map<string, string>;
      openScopeFollow(scope: SessionScope): void;
      onControlFrame(frame: SessionControlFrame): void;
    };
    internals.connection = "connected";
    internals.client = client;
    if (options.local === true) {
      (internals as { target?: unknown }).target = { kind: "internal", mayStart: false };
    } else if (options.external === true) {
      (client as { baseUrl?: string }).baseUrl = "https://remote.example.invalid";
      (internals as { target?: unknown }).target = { kind: "external", mayStart: false };
    }
    internals.hostFiles = new HostFileAccess(client as never);
    const scope = new SessionScope(SESSION);
    scope.workingDirectory = options.workingDirectory;
    internals.scopes.set(SESSION, scope);
    if (options.creationCwd !== null) internals.sessionCwds.set(SESSION, options.creationCwd ?? CREATE);
    if (!options.headless) {
      internals.viewSessions.set("v1", SESSION);
      internals.viewBindings.set("v1", 1);
      internals.viewBindingSeq = 1;
    }
    const notifications = (
      controller as unknown as {
        notifications: {
          pendingCount(): number;
          visible(sessionId?: string): { text: string; level: string }[];
        };
      }
    ).notifications;
    return {
      controller,
      requests,
      opened,
      frames,
      scope,
      notifications,
      openFollow: () => internals.openScopeFollow(scope),
      projectHost: (seq, id) => internals.onControlFrame({
        type: "projection", sessionId: SESSION, seq, changes: [{ key: "workingDirectoryHost", val: { id, cwd: EXEC } }],
      }),
    };
  }

  const lastStatPath = (h: PathHarness): string => {
    const stat = h.requests.filter((entry) => entry.method === "workspaceFiles/stat").at(-1);
    assert.ok(stat, "应发出 workspaceFiles/stat");
    return (stat.args.location as { path: string }).path;
  };
  let resolveRequestId = 0;
  const resolveLinks = async (
    h: PathHarness,
    paths: readonly string[],
  ): Promise<Record<string, unknown>> => {
    const access = (h.controller as unknown as { hostFiles?: HostFileAccess }).hostFiles;
    assert.ok(access, "悬停请求需要可用的执行世界文件访问");
    h.frames.length = 0;
    await h.controller.handle({
      type: "resolveFileLinks",
      requestId: ++resolveRequestId,
      connectionId: access.connectionId,
      sessionId: SESSION,
      paths: [...paths],
    } as never, "v1");
    const frame = h.frames.find((entry) => entry.type === "fileLinks/resolved");
    assert.ok(frame, "应回传 fileLinks/resolved");
    return frame.items as Record<string, unknown>;
  };

  // (a) 非链接 openFile（文件芯片路径）：执行目录优先 → 缺投影回退创建目录 → 绝对不改写。
  {
    const h = pathHarness({ workingDirectory: EXEC, creationCwd: CREATE });
    const openedBefore = executedCommands.filter((command) => command === "vscode.open").length;
    await h.controller.handle({ type: "openFile", path: CHIP } as never, "v1");
    assert.strictEqual(lastStatPath(h), join(EXEC, CHIP), "非链接芯片按当前执行目录解析");
    assert.strictEqual(isExecutionWorldAbsolute(lastStatPath(h)), true, "发给 transport 的 location.path 是执行世界绝对路径");
    assert.ok(
      executedCommands.filter((command) => command === "vscode.open").length > openedBefore,
      "非链接芯片仍走普通打开流程",
    );
    assert.strictEqual(h.notifications.pendingCount(), 0, "成功打开不出提示");

    h.scope.workingDirectory = undefined;
    await h.controller.handle({ type: "openFile", path: CHIP } as never, "v1");
    assert.strictEqual(lastStatPath(h), join(CREATE, CHIP), "缺执行目录时回退创建目录");

    const absolute = join(EXEC, "elsewhere", "abs.ts");
    await h.controller.handle({ type: "openFile", path: absolute } as never, "v1");
    assert.strictEqual(lastStatPath(h), absolute, "绝对输入不被改写");
  }

  // (b) classifyFiles：走 openScopeFollow 的真实装配；结果键仍是原始芯片路径。
  {
    const h = pathHarness({
      workingDirectory: EXEC,
      creationCwd: CREATE,
      missing: [join(EXEC, CHIP), join(CREATE, CHIP)],
      headless: true,
    });
    h.openFollow();
    const classify = h.scope.adapter?.classifyFiles;
    assert.ok(classify, "openScopeFollow 应把 classifyFiles 接到适配器");
    assert.deepStrictEqual(await classify([CHIP]), { [CHIP]: "deleted" }, "不依赖视图绑定，结果表的键保持芯片上的原始路径");
    assert.strictEqual(lastStatPath(h), join(EXEC, CHIP), "芯片分类按当前执行目录解析");
    assert.strictEqual(isExecutionWorldAbsolute(lastStatPath(h)), true);

    h.scope.workingDirectory = undefined;
    assert.deepStrictEqual(await classify([CHIP]), { [CHIP]: "deleted" });
    assert.strictEqual(lastStatPath(h), join(CREATE, CHIP), "芯片分类缺执行目录回退创建目录");

    const absolute = join(EXEC, "elsewhere", "chip.ts");
    await classify([absolute]);
    assert.strictEqual(lastStatPath(h), absolute, "芯片分类的绝对输入不被改写");
  }

  // 第一项明确缺失并已完成，第二项仍等待 Host。两项属于同一批，不能跨主机世代提交半张表。
  {
    const first = join(EXEC, "early-missing.ts");
    const second = join(EXEC, "late-missing.ts");
    let release!: () => void;
    const pendingStat = new Promise<void>((done) => { release = done; });
    const missing = [first, second];
    let hold = true;
    const h = pathHarness({
      workingDirectory: EXEC,
      missing,
      headless: true,
      onStat: (path) => hold && path === second ? pendingStat : undefined,
    });
    h.scope.workingDirectoryHost = { id: "build", cwd: EXEC };
    h.openFollow();
    const adapter = h.scope.adapter;
    assert.ok(adapter);
    // 直接控制批次的起止，不等待生产环境的防抖定时器。分类、折叠和发布仍走真实实现。
    adapter.scheduleFileKinds = () => {};
    const deliver = () => (adapter as unknown as { deliverFileKinds(): Promise<void> }).deliverFileKinds();
    adapter.applyEvent({
      type: "deliverables/presented", seq: 1, time: 1, data: { turn: 1, files: [{ path: first }, { path: second }] },
    });
    const result = deliver();
    // 第一项没有闸门；等待本轮微任务串联完成，只有第二项仍在等待。
    await new Promise<void>((done) => setImmediate(done));
    assert.deepStrictEqual(h.requests.filter(({ method }) => method === "workspaceFiles/stat").map(({ args }) => args.location), [
      { hostId: "build", path: first }, { hostId: "build", path: second },
    ]);
    h.scope.workingDirectoryHost = { id: "other", cwd: EXEC };
    h.scope.executionHostGeneration += 1;
    hold = false;
    missing.shift();
    await deliver();
    assert.deepStrictEqual(adapter.fileKindsState(), { [second]: "deleted" }, "新主机已发布当前结果");
    release();
    await result;
    assert.deepStrictEqual(adapter.fileKindsState(), { [second]: "deleted" },
      "整批芯片分类过期，既不发布先完成的旧删除结论，也不以空表擦掉新的结论");
    missing.pop();
    await deliver();
    assert.deepStrictEqual(adapter.fileKindsState(), {}, "有效的空分类表仍清除旧记号");
  }

  // 从跟随开帧到真实控制流投影：同 cwd 换主机不能保留已经发给窗口的旧删除线。
  {
    mock.timers.enable({ apis: ["setTimeout"] });
    const stale = Promise.withResolvers<void>();
    try {
      const path = join(EXEC, "published-missing.ts");
      const otherPath = join(EXEC, "other-host-missing.ts");
      let holdOld = false;
      let missingOnA = true;
      const h = pathHarness({
        followSnapshot: {
          type: "snapshot", cursor: 1, hasMore: false,
          header: { id: SESSION, version: 3, createdAt: 1, cwd: CREATE },
          records: [{ type: "event", event: {
            type: "deliverables/presented", seq: 1, time: 1, data: { turn: 1, files: [{ path }, { path: otherPath }] },
          } }],
          projections: { asOfSeq: 1, values: { workingDirectoryHost: { id: "A", cwd: EXEC } } },
        },
        onStat: async (targetPath, hostId) => {
          if (hostId === "B" && targetPath === otherPath) throw { code: "workspace-file/not-found" };
          if (hostId !== "A" || targetPath !== path) return;
          if (holdOld) {
            await stale.promise;
            throw { code: "workspace-file/not-found" };
          }
          if (missingOnA) throw { code: "workspace-file/not-found" };
        },
      });
      const flush = () => new Promise<void>((done) => setImmediate(done));
      const classifyAfterDebounce = async () => {
        mock.timers.tick(250);
        await flush();
      };
      const classifications = () => h.frames.flatMap((frame) => {
        const patch = frame.patch as { fileKinds?: unknown } | undefined;
        return frame.type === "patch" && patch?.fileKinds !== undefined ? [patch.fileKinds] : [];
      });
      const stats = () => h.requests.filter(({ method }) => method === "workspaceFiles/stat").map(({ args }) => args.location);

      h.openFollow();
      const adapter = h.scope.adapter;
      assert.ok(adapter);
      await classifyAfterDebounce();
      assert.deepStrictEqual(classifications().at(-1), { [path]: "deleted" }, "跟随开帧按 A 发布删除线");
      const statBatch = (hostId: string) => [{ hostId, path }, { hostId, path: otherPath }];
      assert.deepStrictEqual(stats(), statBatch("A"));
      holdOld = true;
      adapter.scheduleFileKinds();
      await classifyAfterDebounce();
      assert.deepStrictEqual(stats(), [...statBatch("A"), ...statBatch("A")], "A 又有一批等待 Host");

      h.projectHost(2, "B");
      assert.equal(h.scope.workingDirectoryHost?.id, "B", "采用了同 cwd 的新主机投影");
      assert.deepStrictEqual(adapter.fileKindsState(), {}, "切换主机立即清空已经发布的旧分类表");
      assert.deepStrictEqual(classifications().at(-1), {}, "切换同步发空表，不等 B 的 stat 或其他事件");
      await classifyAfterDebounce();
      assert.deepStrictEqual(stats().slice(-2), statBatch("B"), "无需新工具事件也会自动按 B 重新分类");
      assert.deepStrictEqual(classifications().at(-1), { [otherPath]: "deleted" }, "B 发布自己的非空分类表");

      holdOld = false;
      missingOnA = false;
      h.projectHost(3, "A");
      h.projectHost(2, "B");
      await classifyAfterDebounce();
      assert.deepStrictEqual(stats().slice(-2), statBatch("A"), "回切仍需重新分类，旧水位不使主机切回 B");
      const published = classifications();
      stale.resolve();
      await flush();
      assert.deepStrictEqual(adapter.fileKindsState(), {}, "同 cwd 同 ID 的旧 A 不得恢复删除线");
      assert.deepStrictEqual(classifications(), published, "A→B→A 后丢弃旧 A 整张表，不发迟到 patch");

      const classify = adapter.classifyFiles;
      assert.ok(classify);
      missingOnA = true;
      adapter.classifyFiles = async (paths) => {
        const kinds = await classify(paths);
        assert.deepStrictEqual(kinds, { [path]: "deleted" }, "A 的结果已经过控制器复核");
        h.projectHost(4, "B");
        adapter.classifyFiles = classify;
        return kinds;
      };
      adapter.scheduleFileKinds();
      await classifyAfterDebounce();
      assert.equal(h.scope.workingDirectoryHost?.id, "B", "在适配器发布前切换了主机");
      assert.deepStrictEqual(classifications(), published, "控制器结算后、适配器发布前切换也拒发旧表");
      await classifyAfterDebounce();
      assert.deepStrictEqual(classifications().at(-1), { [otherPath]: "deleted" });
    } finally {
      stale.resolve();
      mock.timers.reset();
    }
    console.log("fileChange: 真实主机投影切换立即清表、重分与 ABA 丢弃 ✓");
  }

  // (c) openAttachment 的 message.path 回退：同样按会话执行目录解析后再 stat。
  {
    const h = pathHarness({ workingDirectory: EXEC, creationCwd: CREATE });
    const openAttachment = (path: string) =>
      h.controller.handle({ type: "openAttachment", name: "a.ts", kind: "file", path } as never, "v1");
    await openAttachment(join("src", "att.ts"));
    assert.strictEqual(lastStatPath(h), join(EXEC, "src", "att.ts"), "附件执行世界回退按当前执行目录解析");
    assert.strictEqual(isExecutionWorldAbsolute(lastStatPath(h)), true);

    h.scope.workingDirectory = undefined;
    await openAttachment(join("src", "att.ts"));
    assert.strictEqual(lastStatPath(h), join(CREATE, "src", "att.ts"), "附件回退缺执行目录时用创建目录");

    const absolute = join(EXEC, "elsewhere", "att.ts");
    await openAttachment(absolute);
    assert.strictEqual(lastStatPath(h), absolute, "附件回退的绝对输入不被改写");
  }

  // (d) 执行目录与创建目录都缺失：不猜默认根，打开/附件不可用，分类为 unknown（无删除标记）。
  {
    const h = pathHarness({ creationCwd: null });
    const statCount = () => h.requests.filter((entry) => entry.method === "workspaceFiles/stat").length;
    const openedBefore = executedCommands.filter((command) => command === "vscode.open").length;
    const notifiedBefore = h.notifications.pendingCount();
    await h.controller.handle({ type: "openFile", path: CHIP } as never, "v1");
    assert.strictEqual(statCount(), 0, "缺执行目录与创建目录时不发 workspaceFiles/stat 猜默认根");
    assert.strictEqual(
      executedCommands.filter((command) => command === "vscode.open").length,
      openedBefore,
      "无绝对目标的打开不能真的打开同名相对路径",
    );
    assert.strictEqual(h.notifications.pendingCount(), notifiedBefore + 1, "打开不可用给出中性提示");

    h.openFollow();
    const classify = h.scope.adapter?.classifyFiles;
    assert.ok(classify, "openScopeFollow 应把 classifyFiles 接到适配器");
    assert.deepStrictEqual(await classify([CHIP]), {}, "相对目标分类为 unknown，不标删除线");
    assert.strictEqual(statCount(), 0, "分类同样不把相对路径交给 Host");

    await h.controller.handle(
      { type: "openAttachment", name: "a.ts", kind: "file", path: join("src", "att.ts") } as never,
      "v1",
    );
    assert.strictEqual(statCount(), 0, "附件回退也不猜默认根");
    assert.strictEqual(h.notifications.pendingCount(), notifiedBefore + 2, "附件不可用给出中性提示");
    const absolute = join(EXEC, "known.ts");
    await h.controller.handle({ type: "openFile", path: absolute } as never, "v1");
    assert.strictEqual(lastStatPath(h), absolute, "无根时仍接受绝对路径");
  }

  // (e) 最终 stat 为目录的文件链接 / @目录：按 VS Code 工作区内外与修饰键分派。
  //     w 是 VS Code 工作区根；outsideDir 在另一个临时目录，不在工作区内。
  {
    const insideDir = join(EXEC, "docs");
    const outsideDir = join(CREATE, "outside");
    mkdirSync(insideDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    const previousFolders = workspace.workspaceFolders;
    workspace.workspaceFolders = [
      { uri: { fsPath: EXEC, scheme: "file", path: EXEC } } as never,
    ];
    try {
      const folder = { workingDirectory: EXEC, creationCwd: CREATE, local: true } as const;
      const insideStatPath = join(EXEC, "docs");
      const outsideStatPath = outsideDir;

      // 不用 join 折叠末尾的路径段：分类按 Host 的 resolve 结果，发给 Host 的仍是原路径。
      for (const suffix of ["/", "/.", "/Contents/..", "/Contents/.././"]) {
        const path = join(EXEC, "Sample.APP") + suffix;
        const h = pathHarness({ ...folder, directories: [path] });
        assert.deepStrictEqual(await resolveLinks(h, [path]), {
          [path]: { kind: "directory", inWorkspace: true, bundle: true },
        });
        const before = executedCommands.length;
        await h.controller.handle({ type: "openFile", path, link: true, openWith: "choose" }, "v1");
        await h.controller.handle({ type: "revealPath", path }, "v1");
        await h.controller.handle({ type: "revealPath", path, openDirectoryInOS: true }, "v1");
        assert.deepStrictEqual(h.opened, Array(3).fill({ path, action: "reveal" }));
        assert.ok(!executedCommands.slice(before).includes("revealInExplorer"));
        assert.strictEqual(h.notifications.pendingCount(), 0);
      }

      // 工作区内普通文件链接单击：资源管理器定位，不打开文件编辑器，也不请求系统打开。
      {
        const h = pathHarness({ ...folder, directories: [insideStatPath] });
        const before = executedCommands.length;
        await h.controller.handle({ type: "openFile", path: "docs", link: true } as never, "v1");
        assert.deepStrictEqual(h.opened, [], "工作区内目录单击不直接交给系统资源管理器");
        assert.ok(
          executedCommands.slice(before).includes("revealInExplorer"),
          "工作区内目录单击应在 VS Code 资源管理器中定位",
        );
        assert.ok(
          !executedCommands.slice(before).includes("vscode.open"),
          "目录不能当普通文件交给 vscode.open",
        );
        assert.strictEqual(h.notifications.pendingCount(), 0);
      }

      // 工作区内 Ctrl/Cmd 或 Alt：直接以系统资源管理器打开目录。
      {
        const h = pathHarness({ ...folder, directories: [insideStatPath] });
        const before = executedCommands.length;
        await h.controller.handle(
          { type: "openFile", path: "docs", link: true, openDirectoryInOS: true } as never,
          "v1",
        );
        assert.strictEqual(h.opened.length, 1);
        assert.strictEqual(h.opened[0]!.action, "open");
        assert.ok(sameExecutionPath(h.opened[0]!.path, insideStatPath));
        assert.ok(!executedCommands.slice(before).includes("revealInExplorer"));
      }

      // 工作区外普通单击：直接以系统资源管理器打开目录。
      {
        const h = pathHarness({ ...folder, directories: [outsideStatPath] });
        const before = executedCommands.length;
        await h.controller.handle({ type: "openFile", path: outsideDir, link: true } as never, "v1");
        assert.strictEqual(h.opened.length, 1);
        assert.strictEqual(h.opened[0]!.action, "open");
        assert.ok(sameExecutionPath(h.opened[0]!.path, outsideDir));
        assert.ok(!executedCommands.slice(before).includes("revealInExplorer"));
      }

      // 普通文件链接仍走原来的文件打开链路。
      {
        const h = pathHarness(folder);
        const before = executedCommands.length;
        await h.controller.handle({ type: "openFile", path: join(EXEC, "inside.ts"), link: true } as never, "v1");
        assert.deepStrictEqual(h.opened, [], "普通文件不触发目录打开");
        assert.ok(executedCommands.slice(before).includes("vscode.open"), "普通文件仍由 vscode.open 打开");
      }

      // 已知 @目录：普通单击按工作区内外分派，带修饰键时直接系统打开。
      {
        const h = pathHarness({ ...folder, directories: [insideStatPath] });
        const before = executedCommands.length;
        await h.controller.handle({ type: "revealPath", path: "docs" } as never, "v1");
        assert.deepStrictEqual(h.opened, []);
        assert.ok(executedCommands.slice(before).includes("revealInExplorer"), "@目录在内应定位到 VS Code 资源管理器");
        assert.strictEqual(lastStatPath(h), insideStatPath, "@目录先问执行世界 stat 证据");
      }
      {
        const h = pathHarness({ ...folder, directories: [outsideStatPath] });
        await h.controller.handle({ type: "revealPath", path: outsideDir } as never, "v1");
        assert.strictEqual(h.opened.length, 1);
        assert.strictEqual(h.opened[0]!.action, "open", "@目录在外应直接系统打开");
      }
      {
        const h = pathHarness({ ...folder, directories: [insideStatPath] });
        const before = executedCommands.length;
        await h.controller.handle(
          { type: "revealPath", path: "docs", openDirectoryInOS: true } as never,
          "v1",
        );
        assert.strictEqual(h.opened.length, 1);
        assert.strictEqual(h.opened[0]!.action, "open", "@目录带修饰键应直接系统打开");
        assert.ok(!executedCommands.slice(before).includes("revealInExplorer"));
      }

      // 普通文件、缺失、不可用都不能按目录展开：先问 stat，再拒绝并给不可定位提示。
      {
        // 同名目录在本机真实存在，旧实现会直接 isLocalDirectory 放行。
        for (const scenario of [
          { options: {}, label: "普通文件" },
          { options: { missing: [insideStatPath] }, label: "缺失目录" },
          { options: { unavailable: [insideStatPath] }, label: "不可用目录" },
          { options: { nonRegular: "other" }, label: "其他非普通文件" },
        ] as const) {
          const h = pathHarness({ ...folder, ...scenario.options });
          const before = executedCommands.length;
          await h.controller.handle({ type: "revealPath", path: "docs" }, "v1");
          assert.strictEqual(lastStatPath(h), insideStatPath, `${scenario.label}展开前必须取执行世界 stat 证据`);
          assert.deepStrictEqual(h.opened, [], `${scenario.label}不能交给系统打开`);
          assert.ok(
            !executedCommands.slice(before).some((command) => command === "revealInExplorer" || command === "vscode.open"),
            `${scenario.label}不能在 VS Code 中定位或打开`,
          );
          assert.strictEqual(h.notifications.pendingCount(), 1, `${scenario.label}给一次不可定位提示`);
          assert.strictEqual(
            h.notifications.visible(SESSION).at(-1)?.text,
            "@chipPathUnresolved",
            `${scenario.label}提示文案`,
          );
        }
      }

      // 旧 Host 缺 kind 与符号链接：仅本机允许补判，悬停、文件链接与目录引用一致。
      const bundle = join(CREATE, "Example.app");
      const alias = join(EXEC, "alias");
      mkdirSync(bundle);
      symlinkSync(bundle, alias, process.platform === "win32" ? "junction" : "dir");
      try {
        for (const suffix of ["", "/", "/.", "/Contents/.."]) {
          const path = alias + suffix;
          const h = pathHarness({ ...folder, nonRegular: "legacy" });
          await h.controller.handle({ type: "openFile", path, link: true, openDirectoryInOS: true }, "v1");
          await h.controller.handle({ type: "revealPath", path, openDirectoryInOS: true }, "v1");
          assert.deepStrictEqual(h.opened.map(({ action }) => action), ["reveal", "reveal"],
            `旧 Host 缺类型：目录链接只可定位（${path}）`);
        }
      } finally {
        unlinkSync(alias);
      }
      const external = { ...folder, local: false, external: true };
      for (const nonRegular of ["legacy", "symlink"] as const) {
        for (const message of [
          { type: "revealPath", path: "docs" },
          { type: "openFile", path: "docs", link: true },
        ] as const) {
          const local = pathHarness({ ...folder, nonRegular });
          const remote = pathHarness({ ...external, nonRegular });
          assert.deepStrictEqual(await resolveLinks(local, ["docs"]), { docs: { kind: "directory", inWorkspace: true } });
          assert.deepStrictEqual(await resolveLinks(remote, ["docs"]), { docs: { kind: "unavailable" } });
          const before = executedCommands.length;
          await local.controller.handle(message, "v1");
          assert.ok(executedCommands.slice(before).includes("revealInExplorer"));
          assert.deepStrictEqual(local.opened, []);
          await local.controller.handle({ ...message, openDirectoryInOS: true }, "v1");
          assert.deepStrictEqual(local.opened.map(({ action }) => action), [nonRegular === "symlink" ? "reveal" : "open"],
            "明确的目录链接只定位，旧 Host 下的真实普通目录仍可打开");
          assert.strictEqual(local.notifications.pendingCount(), 0);
          const after = executedCommands.length;
          await remote.controller.handle(message, "v1");
          assert.ok(!executedCommands.slice(after).includes("revealInExplorer"));
          assert.deepStrictEqual(remote.opened, []);
          assert.strictEqual(remote.notifications.visible(SESSION).at(-1)?.text,
            message.type === "revealPath" ? "@chipPathUnresolved" : "@fileAccessUnavailable");
        }
      }

      // 非回环外部连接：只凭 Host 的目录证据交 Host 打开，绝不查本机同名目录。
      {
        const h = pathHarness({ ...external, directories: [insideStatPath] });
        assert.deepStrictEqual(await resolveLinks(h, ["docs"]), { docs: { kind: "directory", inWorkspace: false } });
        const before = executedCommands.length;
        await h.controller.handle({ type: "revealPath", path: "docs" } as never, "v1");
        assert.strictEqual(h.opened.length, 1, "有 Host 目录证据时交 Host 打开");
        assert.strictEqual(h.opened[0]!.action, "open");
        assert.ok(sameExecutionPath(h.opened[0]!.path, insideStatPath));
        assert.ok(
          !executedCommands.slice(before).includes("revealInExplorer"),
          "非本机目录不归属本机工作区",
        );
        assert.strictEqual(h.notifications.pendingCount(), 0);
      }

      // 远端执行主机上的目录：stat 详情确认为目录后仍拒绝本机桌面动作，不猜同名路径。
      {
        const h = pathHarness({ workingDirectory: EXEC, directories: [insideStatPath] });
        h.scope.workingDirectoryHost = { id: "remote-host", cwd: EXEC };
        const before = executedCommands.length;
        await h.controller.handle({ type: "openFile", path: "docs", link: true } as never, "v1");
        assert.deepStrictEqual(h.opened, [], "远端目录不交给 Host 桌面的系统资源管理器");
        assert.ok(!executedCommands.slice(before).includes("revealInExplorer"));
        assert.strictEqual(h.notifications.pendingCount(), 1);
        assert.strictEqual(h.notifications.visible(SESSION).at(-1)?.text, "@remoteRevealUnavailable");
        const stat = h.requests.find((entry) => entry.method === "workspaceFiles/stat");
        assert.strictEqual((stat?.args.location as { hostId?: string } | undefined)?.hostId, "remote-host");
      }

      // 显式远端执行主机的 @目录：直接拒绝，不查本机，也不发 stat。
      {
        const h = pathHarness({ ...folder, directories: [insideStatPath] });
        h.scope.workingDirectoryHost = { id: "remote-host", cwd: EXEC };
        const before = executedCommands.length;
        await h.controller.handle({ type: "revealPath", path: "docs" } as never, "v1");
        assert.deepStrictEqual(h.requests, [], "显式远端主机拒绝目录展开且不查本地 / Host stat");
        assert.deepStrictEqual(h.opened, []);
        assert.ok(!executedCommands.slice(before).includes("revealInExplorer"));
        assert.strictEqual(h.notifications.pendingCount(), 1);
        assert.strictEqual(h.notifications.visible(SESSION).at(-1)?.text, "@remoteRevealUnavailable");
      }

      // 悬停目标探测：一次批量 stat 返回文件 / 工作区内外目录 / 缺失，不打开任何目标。
      {
        const missingFile = join(EXEC, "missing.ts");
        const regularFile = join(EXEC, "inside.ts");
        const h = pathHarness({
          ...folder,
          directories: [insideStatPath, outsideStatPath],
          missing: [missingFile],
        });
        const commandsBefore = executedCommands.length;
        const items = await resolveLinks(h, ["docs", outsideDir, regularFile, missingFile]);
        assert.deepStrictEqual(items, {
          docs: { kind: "directory", inWorkspace: true },
          [outsideDir]: { kind: "directory", inWorkspace: false },
          [regularFile]: { kind: "file" },
          [missingFile]: { kind: "missing" },
        });
        assert.deepStrictEqual(h.opened, [], "悬停探测不触发任何打开动作");
        assert.ok(
          !executedCommands.slice(commandsBefore).some((command) => command === "revealInExplorer" || command === "vscode.open"),
          "悬停探测不调用打开命令",
        );
      }
      {
        const h = pathHarness({ workingDirectory: EXEC, directories: [insideStatPath] });
        h.scope.workingDirectoryHost = { id: "remote-host", cwd: EXEC };
        assert.deepStrictEqual(
          await resolveLinks(h, ["docs"]),
          { docs: { kind: "directory", inWorkspace: false } },
        );
      }

      // 目录展开的异步 stat 迟到：期间切走执行主机世代，结果作废，不打开也不提示。
      const lateScenarios: Array<{ path: string; directories?: readonly string[]; label: string }> = [
        { path: insideStatPath, directories: [insideStatPath], label: "目录" },
        { path: join(EXEC, "inside.ts"), label: "普通文件" },
      ];
      for (const scenario of lateScenarios) {
        const h: PathHarness = pathHarness({
          ...folder,
          directories: scenario.directories,
          onStat: () => { h.scope.executionHostGeneration += 1; },
        });
        const before = executedCommands.length;
        await h.controller.handle({ type: "revealPath", path: scenario.path }, "v1");
        assert.strictEqual(lastStatPath(h), scenario.path);
        assert.deepStrictEqual(h.opened, [], `迟到的${scenario.label}结果不打开旧世代`);
        assert.ok(
          !executedCommands.slice(before).some((command) => command === "revealInExplorer" || command === "vscode.open"),
          `迟到的${scenario.label}结果不在旧工作区定位`,
        );
        assert.strictEqual(h.notifications.pendingCount(), 0, `迟到的${scenario.label}结论不提示旧世代`);
      }
    } finally {
      workspace.workspaceFolders = previousFolders;
    }
  }
}
console.log("fileChange: 非链接 openFile / 芯片分类 / 附件回退在 RPC 前解析绝对路径（执行目录优先，缺投影回退创建目录，绝对不改写，无基准不发 RPC）✓");

console.log("\nfileChange: all assertions passed");
