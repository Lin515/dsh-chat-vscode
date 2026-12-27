/**
 * 离线断言：多目录工作区管理（`src/dsh/workspaceManager.ts`）与 0.4.0-alpha.1 的
 * `workspace/follow` 环境投影。
 *
 * 覆盖：
 * 1. 完整基线 / 旧版基线的就绪判据、环境先于 upsert、主目录取环境第一项、字段校验；
 * 2. `updatedAt` 竞态（严格更旧才拒绝，相等接受）、`order` 只排已有行、移除不复活；
 * 3. `run()` 的请求校验、草稿 base 对照镜像（忽略 `sessionCount`）、只写变化、
 *    先 rename 后 updateEnvironment、同一环境并发保存不覆盖、跨 await 验 `current()`；
 * 4. 新建只按第一目录 create、`created:false` 返回 exists 不覆盖、partial 回传 saved 可重试；
 * 5. `checkResources` 回包与失败枚举；`DshClient` 新封装发出的请求体。
 *
 * 全部离线：假 client / 延迟 Promise；不连接真实 DSH。
 * 运行：登记到 esbuild.scripts.mjs 后由 `npm test` 打包执行。
 */
import assert from "node:assert";
import { WorkspaceManager } from "../src/dsh/workspaceManager";
import { DshApiError, DshAuthError, DshClient, type WorkspaceDirectoryResource } from "../src/dsh/client";
import type {
  ManagedWorkspace,
  WorkspaceOperation,
  WorkspaceRequest,
  WorkspaceResult,
} from "../src/shared/workspaceManagement";

process.on("unhandledRejection", (error) => {
  console.error("[workspaceManager] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

const T = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

/** 一份新版 `WorkspaceView` 的测试夹具（可覆盖任意字段，含故意做坏的）。 */
function w(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    workspaceId: "w1",
    defaultEnvironmentId: "e1",
    path: "/w1",
    title: "Workspace 1",
    sessionIds: ["s1", "s2"],
    createdAt: T(0),
    updatedAt: T(10),
    ...overrides,
  };
}

/** 一份新版 `EnvironmentView` 的测试夹具。 */
function e(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    environmentId: "e1",
    resources: [{ kind: "dir", path: "/w1" }],
    createdAt: T(0),
    updatedAt: T(10),
    ...overrides,
  };
}

function baseline(items: readonly unknown[] = [], environments: readonly unknown[] = []): unknown {
  return {
    type: "baseline",
    value: { items, environments, archivedSessionIds: [], pinnedSessionIds: [] },
  };
}

function managerWith(items: readonly unknown[], environments: readonly unknown[]): WorkspaceManager {
  const manager = new WorkspaceManager();
  manager.accept(baseline(items, environments));
  return manager;
}

/** 读取当前镜像快照；每次重新取，避免 assert 的字面量收窄污染后续断言。 */
function snapshot(manager: WorkspaceManager): ManagedWorkspace[] | undefined {
  return manager.items;
}

let requestSeq = 0;
function request(operation: WorkspaceOperation, generation = 1): WorkspaceRequest {
  requestSeq += 1;
  return { type: "workspace/manage", generation, requestId: `r${requestSeq}`, operation };
}

function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 让动作在若干轮微任务之后落地（用来卡在内部 await 返回与调用方恢复之间）。 */
function afterMicrotasks(turns: number, action: () => void): void {
  queueMicrotask(() => {
    if (turns <= 1) action();
    else afterMicrotasks(turns - 1, action);
  });
}

interface FakeHandlers {
  create?: (path: string) => unknown | Promise<unknown>;
  rename?: (workspaceId: string, title: string) => unknown | Promise<unknown>;
  update?: (environmentId: string, resources: readonly WorkspaceDirectoryResource[]) => unknown | Promise<unknown>;
  check?: (resources: readonly WorkspaceDirectoryResource[]) => unknown | Promise<unknown>;
}

interface FakeClient {
  calls: { method: string; args: unknown[] }[];
  client: DshClient;
}

function fake(handlers: FakeHandlers = {}): FakeClient {
  const calls: { method: string; args: unknown[] }[] = [];
  const client = {
    async createWorkspace(path: string): Promise<unknown> {
      calls.push({ method: "createWorkspace", args: [path] });
      return handlers.create === undefined ? undefined : await handlers.create(path);
    },
    async workspaceRename(workspaceId: string, title: string): Promise<unknown> {
      calls.push({ method: "workspaceRename", args: [workspaceId, title] });
      return handlers.rename === undefined ? undefined : await handlers.rename(workspaceId, title);
    },
    async workspaceUpdateEnvironment(
      environmentId: string,
      resources: readonly WorkspaceDirectoryResource[],
    ): Promise<unknown> {
      calls.push({ method: "workspaceUpdateEnvironment", args: [environmentId, resources] });
      return handlers.update === undefined ? undefined : await handlers.update(environmentId, resources);
    },
    async workspaceCheckResources(resources: readonly WorkspaceDirectoryResource[]): Promise<unknown> {
      calls.push({ method: "workspaceCheckResources", args: [resources] });
      return handlers.check === undefined ? undefined : await handlers.check(resources);
    },
  };
  return { calls, client: client as unknown as DshClient };
}

/** 已有一个工作区 w1（环境 e1，目录 ["/a", "/b"]，标题 Alpha，3 条会话）的世界。 */
function existingWorld(): { m: WorkspaceManager; item: ManagedWorkspace } {
  const m = managerWith(
    [
      w({
        workspaceId: "w1",
        defaultEnvironmentId: "e1",
        title: "Alpha",
        path: "/a",
        sessionIds: ["s1", "s2", "s3"],
        updatedAt: T(10),
      }),
    ],
    [
      e({
        environmentId: "e1",
        resources: [
          { kind: "dir", path: "/a" },
          { kind: "dir", path: "/b" },
        ],
        updatedAt: T(10),
      }),
    ],
  );
  const item = snapshot(m)?.[0];
  assert.ok(item !== undefined, "existingWorld 的基线应产生一行");
  return { m, item };
}

let passed = 0;
async function test(name: string, body: () => void | Promise<void>): Promise<void> {
  await body();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

// ---------- 镜像：就绪判据、映射、校验 ----------

await test("旧版 / 未完整基线 → items undefined；完整基线（含空表）才就绪", () => {
  const m = new WorkspaceManager();
  assert.strictEqual(snapshot(m), undefined);
  // 旧版基线：有 items，没有 environments。
  m.accept({ type: "baseline", value: { items: [w()], archivedSessionIds: [] } });
  assert.strictEqual(snapshot(m), undefined);
  // 坏形状的 baseline 不保留旧状态。
  m.accept({ type: "baseline", value: { items: "bad", environments: [] } });
  assert.strictEqual(snapshot(m), undefined);
  // 空表是权威的「一个工作区也没有」。
  m.accept(baseline([], []));
  assert.deepStrictEqual(snapshot(m), []);
});

await test("完整基线：主目录取环境第一项，folders 完整，sessionIds 不外发", () => {
  const m = managerWith(
    [
      w({ workspaceId: "w1", path: "/stale-main", defaultEnvironmentId: "e1", sessionIds: ["a", "b", "c"] }),
      w({ workspaceId: "w2", defaultEnvironmentId: "missing", path: "/only-w2", title: "Two" }),
    ],
    [
      e({
        environmentId: "e1",
        resources: [
          { kind: "dir", path: "/main" },
          { kind: "dir", path: "/extra" },
        ],
      }),
    ],
  );
  assert.deepStrictEqual(snapshot(m), [
    {
      workspaceId: "w1",
      title: "Workspace 1",
      path: "/main",
      sessionCount: 3,
      environmentId: "e1",
      folders: ["/main", "/extra"],
    },
    { workspaceId: "w2", title: "Two", path: "/only-w2", sessionCount: 2 },
  ]);
  assert.ok(!("sessionIds" in (snapshot(m)?.[0] ?? {})));
  assert.ok(!("environmentId" in (snapshot(m)?.[1] ?? {})));
  assert.ok(!("folders" in (snapshot(m)?.[1] ?? {})));
});

await test("环境增量可以先于 upsert；updatedAt 只拒绝严格更旧（相等接受）", () => {
  const m = managerWith([], []);
  m.accept({
    type: "environment",
    environment: e({
      environmentId: "e2",
      resources: [
        { kind: "dir", path: "/two-main" },
        { kind: "dir", path: "/two-extra" },
      ],
      updatedAt: T(5),
    }),
  });
  assert.deepStrictEqual(snapshot(m), []);
  m.accept({
    type: "upsert",
    workspace: w({
      workspaceId: "w2",
      defaultEnvironmentId: "e2",
      path: "/stale",
      title: "Two",
      updatedAt: T(6),
    }),
  });
  assert.deepStrictEqual(snapshot(m), [
    {
      workspaceId: "w2",
      title: "Two",
      path: "/two-main",
      sessionCount: 2,
      environmentId: "e2",
      folders: ["/two-main", "/two-extra"],
    },
  ]);
  // 更旧：忽略。
  m.accept({
    type: "environment",
    environment: e({ environmentId: "e2", resources: [{ kind: "dir", path: "/older" }], updatedAt: T(4) }),
  });
  assert.deepStrictEqual(snapshot(m)?.[0]?.folders, ["/two-main", "/two-extra"]);
  // 相等：后到者生效（官方 `Date.parse(new) < Date.parse(installed)` 才拒绝）。
  m.accept({
    type: "environment",
    environment: e({ environmentId: "e2", resources: [{ kind: "dir", path: "/equal" }], updatedAt: T(5) }),
  });
  assert.deepStrictEqual(snapshot(m)?.[0]?.folders, ["/equal"]);
  // 更新：替换环境并重新取第一项为主目录。
  m.accept({
    type: "environment",
    environment: e({ environmentId: "e2", resources: [{ kind: "dir", path: "/newer" }], updatedAt: T(7) }),
  });
  assert.strictEqual(snapshot(m)?.[0]?.path, "/newer");
});

await test("工作区 updatedAt 竞态、新行置顶、order 只重排已有行", () => {
  const m = managerWith(
    [
      w({ workspaceId: "w1", defaultEnvironmentId: "e1", title: "New", updatedAt: T(10) }),
      w({ workspaceId: "w2", defaultEnvironmentId: "e2", title: "Two", updatedAt: T(10) }),
    ],
    [e({ environmentId: "e1", resources: [{ kind: "dir", path: "/a" }] }), e({ environmentId: "e2", resources: [{ kind: "dir", path: "/b" }] })],
  );
  m.accept({ type: "upsert", workspace: w({ workspaceId: "w1", defaultEnvironmentId: "e1", title: "Old", updatedAt: T(9) }) });
  assert.strictEqual(snapshot(m)?.[0]?.title, "New");
  m.accept({ type: "upsert", workspace: w({ workspaceId: "w1", defaultEnvironmentId: "e1", title: "Equal", updatedAt: T(10) }) });
  assert.strictEqual(snapshot(m)?.[0]?.title, "Equal");
  // 新工作区 upsert 置顶。
  m.accept({ type: "upsert", workspace: w({ workspaceId: "w3", defaultEnvironmentId: "e3", title: "Three", updatedAt: T(11) }) });
  assert.deepStrictEqual(snapshot(m)?.map((item) => item.workspaceId), ["w3", "w1", "w2"]);
  // order：帧里的 ghost 不建行；未提到的 w1 留在末尾。
  m.accept({ type: "order", workspaceIds: ["w2", "ghost", "w3"] });
  assert.deepStrictEqual(snapshot(m)?.map((item) => item.workspaceId), ["w2", "w3", "w1"]);
  // 非字符串成员让整帧作废，不改顺序。
  m.accept({ type: "order", workspaceIds: ["w1", 5] });
  assert.deepStrictEqual(snapshot(m)?.map((item) => item.workspaceId), ["w2", "w3", "w1"]);
});

await test("移除不复活：迟到 upsert / order / replace 基线 / 回执都带不回已移除行", () => {
  const m = managerWith(
    [
      w({ workspaceId: "w1", defaultEnvironmentId: "e1", path: "/a", updatedAt: T(10) }),
      w({ workspaceId: "w2", defaultEnvironmentId: "e2", path: "/b", updatedAt: T(10) }),
    ],
    [
      e({ environmentId: "e1", resources: [{ kind: "dir", path: "/a" }], updatedAt: T(10) }),
      e({ environmentId: "e2", resources: [{ kind: "dir", path: "/b" }], updatedAt: T(10) }),
    ],
  );
  m.accept({ type: "remove", workspaceId: "w1" });
  m.accept({ type: "upsert", workspace: w({ workspaceId: "w1", defaultEnvironmentId: "e1", title: "Resurrect", updatedAt: T(99) }) });
  m.accept({ type: "order", workspaceIds: ["w1", "w2"] });
  m.accept({
    type: "replace",
    value: { items: [w({ workspaceId: "w1" }), w({ workspaceId: "w2", defaultEnvironmentId: "e2", path: "/b" })], environments: [e(), e({ environmentId: "e2", resources: [{ kind: "dir", path: "/b" }] })], archivedSessionIds: [], pinnedSessionIds: [] },
  });
  assert.deepStrictEqual(snapshot(m)?.map((item) => item.workspaceId), ["w2"]);

  // 环境移除：行还在但不再带 folders / environmentId；后续环境增量 / replace 都不复活它。
  m.accept({ type: "environmentRemoved", environmentId: "e2" });
  assert.deepStrictEqual(snapshot(m)?.[0], {
    workspaceId: "w2",
    title: "Workspace 1",
    path: "/b",
    sessionCount: 2,
  });
  m.accept({
    type: "environment",
    environment: e({ environmentId: "e2", resources: [{ kind: "dir", path: "/resurrect" }], updatedAt: T(99) }),
  });
  assert.ok(!("folders" in (snapshot(m)?.[0] ?? {})));
  m.accept({
    type: "replace",
    value: { items: [w({ workspaceId: "w2", defaultEnvironmentId: "e2", path: "/b" })], environments: [e({ environmentId: "e2", resources: [{ kind: "dir", path: "/resurrect" }], updatedAt: T(99) })], archivedSessionIds: [], pinnedSessionIds: [] },
  });
  assert.ok(!("folders" in (snapshot(m)?.[0] ?? {})));

  // reset 是换连接：可见状态与移除账本一起清空（新连接可能是另一台机器且同 ID），
  // 增量在基线前仍不生效；下一份完整基线可以把之前移除过的 ID 带回来。
  m.reset();
  assert.strictEqual(snapshot(m), undefined);
  m.accept({ type: "upsert", workspace: w({ workspaceId: "w9", defaultEnvironmentId: "e9" }) });
  assert.strictEqual(snapshot(m), undefined);
  m.accept(
    baseline(
      [
        w({ workspaceId: "w1", defaultEnvironmentId: "e1", path: "/a" }),
        w({ workspaceId: "w2", defaultEnvironmentId: "e2", path: "/b" }),
        w({ workspaceId: "w9", defaultEnvironmentId: "e9", path: "/nine" }),
      ],
      [
        e({ environmentId: "e1", resources: [{ kind: "dir", path: "/a" }] }),
        e({ environmentId: "e2", resources: [{ kind: "dir", path: "/b" }] }),
        e({ environmentId: "e9", resources: [{ kind: "dir", path: "/nine" }] }),
      ],
    ),
  );
  assert.deepStrictEqual(snapshot(m)?.map((item) => item.workspaceId), ["w1", "w2", "w9"]);
  assert.deepStrictEqual(snapshot(m)?.[1]?.folders, ["/b"]);
});

await test("字段校验：坏行 / 坏环境逐条丢弃；无关帧与坏增量不改镜像", () => {
  const m = managerWith(
    [
      w({ workspaceId: "good", defaultEnvironmentId: "e1" }),
      w({ workspaceId: "" }),
      w({ workspaceId: "no-session", sessionIds: "nope" }),
      w({ workspaceId: "bad-time", updatedAt: "not a date" }),
      w({ workspaceId: "no-env", defaultEnvironmentId: undefined }),
      w({ workspaceId: "bad-title", title: 7 }),
      w({ workspaceId: "empty-path", path: "" }),
    ],
    [
      e({ environmentId: "e1" }),
      e({ environmentId: "bad-kind", resources: [{ kind: "file", path: "/x" }] }),
      e({ environmentId: "empty-resources", resources: [] }),
      e({ environmentId: "bad-env-time", updatedAt: "x" }),
    ],
  );
  assert.deepStrictEqual(snapshot(m)?.map((item) => item.workspaceId), ["good"]);
  assert.deepStrictEqual(snapshot(m)?.[0]?.folders, ["/w1"]);

  m.accept({ type: "upsert", workspace: { workspaceId: "good", title: 5 } });
  assert.strictEqual(snapshot(m)?.[0]?.title, "Workspace 1");
  m.accept({ type: "environment", environment: { environmentId: "e1", resources: [{ kind: "dir", path: "" }], updatedAt: T(99) } });
  assert.deepStrictEqual(snapshot(m)?.[0]?.folders, ["/w1"]);
  m.accept({ type: "environmentRemoved", environmentId: 5 });
  assert.deepStrictEqual(snapshot(m)?.[0]?.folders, ["/w1"]);
  // 不完整的 replace 忽略，不抹掉已安装状态。
  m.accept({ type: "replace", value: { items: [] } });
  m.accept({ type: "replace" });
  assert.deepStrictEqual(snapshot(m)?.map((item) => item.workspaceId), ["good"]);
  // 不消费的帧类型与坏形状忽略。
  m.accept({ type: "archived", archivedSessionIds: ["x"] });
  m.accept({ type: "pinned", pinnedSessionIds: ["x"] });
  m.accept({ type: "weird" });
  m.accept(null);
  m.accept("baseline");
  m.accept([]);
  assert.deepStrictEqual(snapshot(m)?.map((item) => item.workspaceId), ["good"]);
});

// ---------- run：请求校验与 check ----------

await test("run：非法请求一律 invalid 且不触达 client；pick / reveal 不在本模块处理", async () => {
  const m = managerWith([w()], [e()]);
  const { client, calls } = fake();
  const bad: unknown[] = [
    null,
    undefined,
    42,
    "x",
    [],
    {},
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "pick" } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "reveal", path: "/a" } },
    { type: "workspace/manage", generation: 1, requestId: "", operation: { kind: "check", folders: [] } },
    { type: "workspace/manage", generation: 1.5, requestId: "r", operation: { kind: "check", folders: [] } },
    { type: "workspace/manage", generation: -1, requestId: "r", operation: { kind: "check", folders: [] } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "check", folders: "/a" } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "check", folders: [""] } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "check", folders: [7] } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "save", title: "  ", folders: ["/a"] } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "save", title: 7, folders: ["/a"] } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "save", title: "A", folders: [] } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "save", title: "A", folders: ["/a", "/a"] } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "save", title: "A", folders: ["/a"], base: { workspaceId: "w1" } } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "save", title: "A", folders: ["/a"], base: { ...existingWorld().item, folders: [] } } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "save", title: "A", folders: ["/a"], vscodeRoots: "/a" } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "save", title: "A", folders: ["/a"], vscodeRoots: [7] } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "save", title: "A", folders: ["/a"], vscodeRoots: ["/b"] } },
    { type: "workspace/manage", generation: 1, requestId: "r", operation: { kind: "save", title: "A", folders: ["/a"], vscodeRoots: ["/a", "/a"] } },
  ];
  for (const value of bad) {
    const result = await m.run(client, value as WorkspaceRequest, () => true);
    assert.strictEqual(result.type, "workspace/result");
    assert.strictEqual(result.error, "invalid", JSON.stringify(value));
    assert.strictEqual(result.saved, undefined);
  }
  assert.strictEqual(calls.length, 0);
  // 非法请求仍尽量带回 requestId。
  const echoed = await m.run(client, { type: "workspace/manage", generation: 1, requestId: "keep", operation: { kind: "pick" } } as unknown as WorkspaceRequest, () => true);
  assert.strictEqual(echoed.requestId, "keep");
});

await test("run：失效的 current() → stale；未就绪 / 旧版 → unavailable，均不发请求", async () => {
  const { client, calls } = fake();
  const m = managerWith([w()], [e()]);
  const check = request({ kind: "check", folders: ["/a"] });
  assert.deepStrictEqual(await m.run(client, check, () => false), {
    type: "workspace/result",
    requestId: check.requestId,
    error: "stale",
  });
  const fresh = new WorkspaceManager();
  assert.strictEqual((await fresh.run(client, check, () => true)).error, "unavailable");
  const legacy = new WorkspaceManager();
  legacy.accept({ type: "baseline", value: { items: [w()], archivedSessionIds: [] } });
  assert.strictEqual((await legacy.run(client, check, () => true)).error, "unavailable");
  assert.strictEqual(calls.length, 0);
});

await test("run check：走 checkResources，按 DSH 权威回包返回 unavailable（保持顺序）", async () => {
  const m = managerWith([w()], [e()]);
  const seen: unknown[] = [];
  const { client } = fake({
    check: (resources) => {
      seen.push(resources);
      return { unavailable: [{ kind: "dir", path: "/missing" }] };
    },
  });
  const req = request({ kind: "check", folders: ["/main", "/missing"] });
  const result = await m.run(client, req, () => true);
  assert.deepStrictEqual(result, {
    type: "workspace/result",
    requestId: req.requestId,
    unavailable: ["/missing"],
  });
  assert.deepStrictEqual(seen, [[{ kind: "dir", path: "/main" }, { kind: "dir", path: "/missing" }]]);
});

await test("run check：失败映射枚举；坏回包 failed；跨 await 失效 stale 且不报告旧回包", async () => {
  const m = managerWith([w()], [e()]);
  const req = request({ kind: "check", folders: ["/a"] });
  const cases: [unknown, string][] = [
    [new DshApiError("remote-access/denied", "no"), "denied"],
    [new DshAuthError("no"), "denied"],
    [new DshApiError("gateway/bad-request", "bad"), "invalid"],
    [new DshApiError("gateway/invocation-unavailable", "gone"), "unavailable"],
    [new Error("workspace/checkResources 失败：HTTP 404"), "unavailable"],
    [new Error("network down"), "failed"],
  ];
  for (const [thrown, expected] of cases) {
    const { client } = fake({
      check: () => {
        throw thrown;
      },
    });
    assert.strictEqual((await m.run(client, req, () => true)).error, expected);
  }
  for (const value of [{}, { unavailable: "no" }, { unavailable: [{ kind: "file", path: "/a" }] }]) {
    const { client } = fake({ check: () => value });
    assert.strictEqual((await m.run(client, req, () => true)).error, "failed");
  }
  const pending = deferred<unknown>();
  const { client } = fake({ check: () => pending.promise });
  let alive = true;
  const run = m.run(client, req, () => alive);
  alive = false;
  pending.resolve({ unavailable: [{ kind: "dir", path: "/a" }] });
  const result = await run;
  assert.strictEqual(result.error, "stale");
  assert.strictEqual(result.unavailable, undefined);
});

// ---------- run：已有工作区保存 ----------

await test("save 已有：草稿 base 必须与镜像一致（忽略 sessionCount），否则 stale 且不写", async () => {
  const { m, item } = existingWorld();
  const { client, calls } = fake();
  const mutations: Partial<ManagedWorkspace>[] = [
    { title: "Other" },
    { path: "/other" },
    { folders: ["/a"] },
    { folders: ["/a", "/b", "/c"] },
    { environmentId: "e9" },
    { environmentId: undefined, folders: undefined },
  ];
  for (const mutation of mutations) {
    const base = { ...item, ...mutation };
    const result = await m.run(client, request({ kind: "save", base, title: "Alpha", folders: ["/a", "/b"] }), () => true);
    assert.strictEqual(result.error, "stale", JSON.stringify(mutation));
  }
  const ghost = await m.run(
    client,
    request({ kind: "save", base: { ...item, workspaceId: "ghost" }, title: "Alpha", folders: ["/a", "/b"] }),
    () => true,
  );
  assert.strictEqual(ghost.error, "stale");
  assert.strictEqual(calls.length, 0);
});

await test("save 已有：忽略 sessionCount；无变化不写并回传 saved", async () => {
  const { m, item } = existingWorld();
  const { client, calls } = fake();
  const base = { ...item, sessionCount: 99 };
  const result = await m.run(client, request({ kind: "save", base, title: "Alpha", folders: ["/a", "/b"] }), () => true);
  assert.strictEqual(result.error, undefined);
  assert.deepStrictEqual(result.saved, item);
  assert.strictEqual(calls.length, 0);
});

await test("save 已有：仅改名 → 只调 rename（标题 trim 后比较）", async () => {
  const { m, item } = existingWorld();
  const calls: string[] = [];
  const { client } = fake({
    rename: (workspaceId, title) => {
      calls.push("rename");
      assert.strictEqual(workspaceId, "w1");
      assert.strictEqual(title, "Beta");
      return {
        workspace: w({
          workspaceId: "w1",
          defaultEnvironmentId: "e1",
          title: "Beta",
          path: "/a",
          sessionIds: ["s1", "s2", "s3"],
          updatedAt: T(11),
        }),
      };
    },
    update: () => {
      calls.push("update");
      return {};
    },
  });
  const result = await m.run(client, request({ kind: "save", base: item, title: "  Beta  ", folders: ["/a", "/b"] }), () => true);
  assert.strictEqual(result.error, undefined);
  assert.strictEqual(result.saved?.title, "Beta");
  assert.deepStrictEqual(calls, ["rename"]);
  assert.strictEqual(snapshot(m)?.[0]?.title, "Beta");
});

await test("save 已有：仅改目录 → 只调 updateEnvironment，用镜像里的 environmentId 与完整列表", async () => {
  const { m, item } = existingWorld();
  const seen: unknown[] = [];
  const { client } = fake({
    rename: () => {
      throw new Error("rename should not be called");
    },
    update: (environmentId, resources) => {
      seen.push([environmentId, resources]);
      return { environment: e({ environmentId: "e1", resources: [...resources], updatedAt: T(12) }) };
    },
  });
  const result = await m.run(client, request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/c"] }), () => true);
  assert.strictEqual(result.error, undefined);
  assert.deepStrictEqual(seen, [["e1", [{ kind: "dir", path: "/a" }, { kind: "dir", path: "/c" }]]]);
  assert.deepStrictEqual(result.saved?.folders, ["/a", "/c"]);
  assert.strictEqual(result.saved?.path, "/a");
  assert.deepStrictEqual(snapshot(m)?.[0]?.folders, ["/a", "/c"]);

  // 只调换顺序也是变化：主目录随环境第一项走。
  const reordered = await m.run(
    client,
    request({ kind: "save", base: result.saved, title: "Alpha", folders: ["/c", "/a"] }),
    () => true,
  );
  assert.strictEqual(reordered.error, undefined);
  assert.strictEqual(reordered.saved?.path, "/c");
  assert.deepStrictEqual(reordered.saved?.folders, ["/c", "/a"]);
});

await test("save 已有：同时改标题与目录 → 先 rename 后 updateEnvironment", async () => {
  const { m, item } = existingWorld();
  const order: string[] = [];
  const { client } = fake({
    rename: (workspaceId, title) => {
      order.push("rename");
      assert.strictEqual(workspaceId, "w1");
      return {
        workspace: w({
          workspaceId: "w1",
          defaultEnvironmentId: "e1",
          title,
          path: "/a",
          sessionIds: ["s1", "s2", "s3"],
          updatedAt: T(11),
        }),
      };
    },
    update: (environmentId, resources) => {
      order.push("update");
      assert.strictEqual(environmentId, "e1");
      return { environment: e({ environmentId: "e1", resources: [...resources], updatedAt: T(12) }) };
    },
  });
  const result = await m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/c"] }), () => true);
  assert.strictEqual(result.error, undefined);
  assert.deepStrictEqual(order, ["rename", "update"]);
  assert.deepStrictEqual(result.saved, {
    workspaceId: "w1",
    title: "Beta",
    path: "/a",
    sessionCount: 3,
    environmentId: "e1",
    folders: ["/a", "/c"],
  });
});

await test("save 已有：rename 成功、update 失败 → partial + saved；带 saved 重试只补 update", async () => {
  const { m, item } = existingWorld();
  let failUpdate = true;
  const calls: string[] = [];
  const { client } = fake({
    rename: (workspaceId, title) => {
      calls.push("rename");
      assert.strictEqual(workspaceId, "w1");
      return {
        workspace: w({
          workspaceId: "w1",
          defaultEnvironmentId: "e1",
          title,
          path: "/a",
          sessionIds: ["s1", "s2", "s3"],
          updatedAt: T(11),
        }),
      };
    },
    update: () => {
      calls.push("update");
      if (failUpdate) throw new DshApiError("workspace/environment-resources-invalid", "missing dir");
      return {
        environment: e({
          environmentId: "e1",
          resources: [
            { kind: "dir", path: "/a" },
            { kind: "dir", path: "/c" },
          ],
          updatedAt: T(12),
        }),
      };
    },
  });
  const first = await m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/c"] }), () => true);
  assert.strictEqual(first.error, "partial");
  assert.deepStrictEqual(first.saved, {
    workspaceId: "w1",
    title: "Beta",
    path: "/a",
    sessionCount: 3,
    environmentId: "e1",
    folders: ["/a", "/b"],
  });
  assert.deepStrictEqual(calls, ["rename", "update"]);

  failUpdate = false;
  calls.length = 0;
  const retry = await m.run(
    client,
    request({ kind: "save", base: first.saved, title: "Beta", folders: ["/a", "/c"] }),
    () => true,
  );
  assert.strictEqual(retry.error, undefined);
  assert.deepStrictEqual(calls, ["update"]);
  assert.deepStrictEqual(retry.saved?.folders, ["/a", "/c"]);
});

await test("save 已有：rename 失败不更新环境；update 单独失败不报 partial；not-found 映射 stale", async () => {
  const { m, item } = existingWorld();
  let updated = false;
  const denied = fake({
    rename: () => {
      throw new DshApiError("remote-access/denied", "no");
    },
    update: () => {
      updated = true;
      return {};
    },
  });
  const r1 = await m.run(denied.client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/c"] }), () => true);
  assert.strictEqual(r1.error, "denied");
  assert.strictEqual(r1.saved, undefined);
  assert.strictEqual(updated, false);

  const invalid = fake({
    rename: () => {
      throw new Error("rename should not be called");
    },
    update: () => {
      throw new DshApiError("workspace/environment-resources-invalid", "missing");
    },
  });
  const r2 = await m.run(invalid.client, request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/missing"] }), () => true);
  assert.strictEqual(r2.error, "invalid");
  assert.strictEqual(r2.saved, undefined);

  const gone = fake({
    rename: () => {
      throw new Error("rename should not be called");
    },
    update: () => {
      throw new DshApiError("workspace/environment-not-found", "gone");
    },
  });
  const r3 = await m.run(gone.client, request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/missing"] }), () => true);
  assert.strictEqual(r3.error, "stale");
});

await test("save 已有：同一环境的并发保存不覆盖；不同环境不互相阻塞；锁结束后可再保存", async () => {
  const m = managerWith(
    [
      w({ workspaceId: "w1", defaultEnvironmentId: "e1", title: "Alpha", path: "/a", updatedAt: T(10) }),
      w({ workspaceId: "w2", defaultEnvironmentId: "e2", title: "Two", path: "/two", updatedAt: T(10) }),
    ],
    [
      e({ environmentId: "e1", resources: [{ kind: "dir", path: "/a" }], updatedAt: T(10) }),
      e({ environmentId: "e2", resources: [{ kind: "dir", path: "/two" }], updatedAt: T(10) }),
    ],
  );
  const item1 = snapshot(m)?.find((item) => item.workspaceId === "w1");
  const item2 = snapshot(m)?.find((item) => item.workspaceId === "w2");
  assert.ok(item1 !== undefined && item2 !== undefined);
  const gate = deferred<unknown>();
  let renames = 0;
  let firstW1Rename = true;
  const { client } = fake({
    rename: async (workspaceId, title) => {
      renames += 1;
      if (workspaceId === "w1") {
        if (firstW1Rename) {
          firstW1Rename = false;
          return await gate.promise;
        }
        return {
          workspace: w({ workspaceId: "w1", defaultEnvironmentId: "e1", title, path: "/a", updatedAt: T(12) }),
        };
      }
      return {
        workspace: w({ workspaceId: "w2", defaultEnvironmentId: "e2", title, path: "/two", updatedAt: T(11) }),
      };
    },
  });
  const first = m.run(client, request({ kind: "save", base: item1, title: "One", folders: ["/a"] }), () => true);
  // 第一笔已同步进入 await；第二笔同环境请求被拒，且不会再发 rename。
  const second = await m.run(client, request({ kind: "save", base: item1, title: "OneAgain", folders: ["/a"] }), () => true);
  assert.strictEqual(second.error, "stale");
  assert.strictEqual(renames, 1);
  // 不同环境不被同一把锁阻塞。
  const other = await m.run(client, request({ kind: "save", base: item2, title: "TwoNew", folders: ["/two"] }), () => true);
  assert.strictEqual(other.error, undefined);
  assert.strictEqual(other.saved?.title, "TwoNew");
  gate.resolve({
    workspace: w({ workspaceId: "w1", defaultEnvironmentId: "e1", title: "One", path: "/a", updatedAt: T(11) }),
  });
  const done = await first;
  assert.strictEqual(done.error, undefined);
  assert.strictEqual(done.saved?.title, "One");
  // 锁已释放：用刚拿到的 saved 作为新基线可继续保存。
  const again = await m.run(client, request({ kind: "save", base: done.saved, title: "OneMore", folders: ["/a"] }), () => true);
  assert.strictEqual(again.error, undefined);
  assert.strictEqual(again.saved?.title, "OneMore");
});

await test("save 已有：跨 await 失效 → stale，不再写、不应用回执（rename / update 两个 await）", async () => {
  const { m, item } = existingWorld();
  const gate = deferred<unknown>();
  let updates = 0;
  const { client } = fake({
    rename: () => gate.promise,
    update: () => {
      updates += 1;
      return {};
    },
  });
  let alive = true;
  const pending = m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/c"] }), () => alive);
  alive = false;
  gate.resolve({
    workspace: w({
      workspaceId: "w1",
      defaultEnvironmentId: "e1",
      title: "Beta",
      path: "/a",
      sessionIds: ["s1", "s2", "s3"],
      updatedAt: T(11),
    }),
  });
  const result = await pending;
  assert.strictEqual(result.error, "stale");
  assert.strictEqual(result.saved, undefined);
  assert.strictEqual(updates, 0);
  assert.strictEqual(snapshot(m)?.[0]?.title, "Alpha");

  const gate2 = deferred<unknown>();
  const second = fake({ update: () => gate2.promise });
  let alive2 = true;
  const pending2 = m.run(second.client, request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/c"] }), () => alive2);
  alive2 = false;
  gate2.resolve({
    environment: e({
      environmentId: "e1",
      resources: [
        { kind: "dir", path: "/a" },
        { kind: "dir", path: "/c" },
      ],
      updatedAt: T(12),
    }),
  });
  const result2 = await pending2;
  assert.strictEqual(result2.error, "stale");
  assert.deepStrictEqual(snapshot(m)?.[0]?.folders, ["/a", "/b"]);
});

await test("save 已有：等待期间工作区被移除 → 回执不复活，结果 stale", async () => {
  const { m, item } = existingWorld();
  const gate = deferred<unknown>();
  const { client } = fake({ rename: () => gate.promise });
  const pending = m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/b"] }), () => true);
  m.accept({ type: "remove", workspaceId: "w1" });
  gate.resolve({
    workspace: w({
      workspaceId: "w1",
      defaultEnvironmentId: "e1",
      title: "Beta",
      path: "/a",
      sessionIds: ["s1", "s2", "s3"],
      updatedAt: T(11),
    }),
  });
  const result = await pending;
  assert.strictEqual(result.error, "stale");
  assert.strictEqual(result.saved, undefined);
  assert.deepStrictEqual(snapshot(m), []);
});

await test("save 已有：update 成功后目标已被移除 → 仅 stale，不复活旧行", async () => {
  const { m, item } = existingWorld();
  const gate = deferred<unknown>();
  const { client } = fake({ update: () => gate.promise });
  const pending = m.run(client, request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/c"] }), () => true);
  m.accept({ type: "remove", workspaceId: "w1" });
  gate.resolve({
    environment: e({
      environmentId: "e1",
      resources: [
        { kind: "dir", path: "/a" },
        { kind: "dir", path: "/c" },
      ],
      updatedAt: T(12),
    }),
  });
  const result = await pending;
  assert.strictEqual(result.error, "stale");
  assert.strictEqual(result.saved, undefined);
  assert.deepStrictEqual(snapshot(m), []);
});

await test("save 已有：更旧的 rename 回执不覆盖镜像，stale 带回镜像最新行（官方 updatedAt 竞态语义）", async () => {
  const { m, item } = existingWorld();
  const gate = deferred<void>();
  const { client, calls } = fake({
    rename: async () => {
      await gate.promise;
      return {
        workspace: w({
          workspaceId: "w1",
          defaultEnvironmentId: "e1",
          title: "Mine",
          path: "/a",
          sessionIds: ["s1", "s2", "s3"],
          updatedAt: T(5),
        }),
      };
    },
  });
  const pending = m.run(client, request({ kind: "save", base: item, title: "Mine", folders: ["/a", "/b"] }), () => true);
  // 等待期间流增量已经带来更新的投影。
  m.accept({
    type: "upsert",
    workspace: w({
      workspaceId: "w1",
      defaultEnvironmentId: "e1",
      title: "Newer",
      path: "/a",
      sessionIds: ["s1", "s2", "s3"],
      updatedAt: T(20),
    }),
  });
  gate.resolve();
  const result = await pending;
  assert.strictEqual(result.error, "stale");
  assert.deepStrictEqual(result.saved, snapshot(m)?.[0]);
  assert.strictEqual(result.saved?.title, "Newer");
  assert.deepStrictEqual(result.saved?.folders, ["/a", "/b"]);
  assert.deepStrictEqual(calls.map((call) => call.method), ["workspaceRename"]);
  assert.strictEqual(snapshot(m)?.[0]?.title, "Newer");
});

await test("改名等待期间环境变更或访问范围缩小：不覆盖目录，不复活工作区", async () => {
  for (const replace of [false, true]) {
    const { m, item } = existingWorld();
    const gate = deferred<unknown>();
    const { client, calls } = fake({ rename: () => gate.promise });
    const pending = m.run(client, request({ kind: "save", base: item, title: "Mine", folders: ["/a", "/c"] }), () => true);
    m.accept(replace ? { type: "replace", value: { items: [], environments: [] } } : {
      type: "environment", environment: e({ environmentId: "e1", resources: [{ kind: "dir", path: "/other" }], updatedAt: T(12) }),
    });
    gate.resolve({ workspace: w({ workspaceId: "w1", title: "Mine", defaultEnvironmentId: "e1", updatedAt: T(13) }) });
    const result = await pending;
    assert.equal(result.error, "stale");
    if (replace) {
      assert.equal(result.saved, undefined, "访问范围缩小只报 stale，不能用回执复活旧行");
    } else {
      // 并发改环境属于另一端的权威状态：改名已成功，saved 是镜像里最新的行，不是旧回执。
      assert.deepEqual(result.saved, m.items?.[0]);
      assert.equal(result.saved?.title, "Mine");
      assert.deepEqual(result.saved?.folders, ["/other"]);
    }
    assert.deepEqual(calls.map(call => call.method), ["workspaceRename"]);
    assert.deepEqual(m.items?.map(row => row.path), replace ? [] : ["/other"]);
  }
});

await test("改名成功返回到外层前落地的环境变更 / 移除：重新取镜像复核，不再 update", async () => {
  for (const removal of [false, true]) {
    const { m, item } = existingWorld();
    const gate = deferred<void>();
    const { client, calls } = fake({
      rename: async (_workspaceId, title) => {
        await gate.promise;
        // 让变更恰好落在 renameSaved 已返回视图、saveExisting 尚未恢复之间。
        afterMicrotasks(3, () => {
          m.accept(removal
            ? { type: "remove", workspaceId: "w1" }
            : {
              type: "environment",
              environment: e({
                environmentId: "e1",
                resources: [
                  { kind: "dir", path: "/a" },
                  { kind: "dir", path: "/other" },
                ],
                updatedAt: T(40),
              }),
            });
        });
        return {
          workspace: w({
            workspaceId: "w1",
            defaultEnvironmentId: "e1",
            title,
            path: "/a",
            sessionIds: ["s1", "s2", "s3"],
            updatedAt: T(11),
          }),
        };
      },
      update: () => {
        throw new Error("update should not be called");
      },
    });
    const pending = m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/c"] }), () => true);
    gate.resolve();
    const result = await pending;
    assert.strictEqual(result.error, "stale");
    if (removal) {
      assert.strictEqual(result.saved, undefined);
      assert.deepStrictEqual(snapshot(m), []);
    } else {
      assert.strictEqual(result.saved?.title, "Beta");
      assert.deepStrictEqual(result.saved?.folders, ["/a", "/other"]);
    }
    assert.deepStrictEqual(calls.map((call) => call.method), ["workspaceRename"]);
  }
});

await test("environmentRemoved / 不完整行不算可信基线：改名、更新、创建成功后的并发移除都只报 stale", async () => {
  // 改名成功期间环境被移除：镜像行不再带 environmentId / folders。
  {
    const { m, item } = existingWorld();
    const gate = deferred<unknown>();
    const { client, calls } = fake({ rename: () => gate.promise });
    const pending = m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/c"] }), () => true);
    m.accept({ type: "environmentRemoved", environmentId: "e1" });
    gate.resolve({ workspace: w({ workspaceId: "w1", title: "Beta", defaultEnvironmentId: "e1", updatedAt: T(11) }) });
    const result = await pending;
    assert.strictEqual(result.error, "stale");
    assert.strictEqual(result.saved, undefined);
    assert.deepStrictEqual(calls.map((call) => call.method), ["workspaceRename"]);
    assert.ok(!("folders" in (snapshot(m)?.[0] ?? {})));
  }
  // 更新成功期间环境被移除：回执不能复活环境。
  {
    const { m, item } = existingWorld();
    const gate = deferred<unknown>();
    const { client } = fake({ update: () => gate.promise });
    const pending = m.run(client, request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/c"] }), () => true);
    m.accept({ type: "environmentRemoved", environmentId: "e1" });
    gate.resolve({
      environment: e({
        environmentId: "e1",
        resources: [
          { kind: "dir", path: "/a" },
          { kind: "dir", path: "/c" },
        ],
        updatedAt: T(12),
      }),
    });
    const result = await pending;
    assert.strictEqual(result.error, "stale");
    assert.strictEqual(result.saved, undefined);
    assert.ok(!("folders" in (snapshot(m)?.[0] ?? {})));
  }
  // 创建成功期间环境被移除：创建回执同样不能补出环境。
  {
    const m = managerWith([], []);
    const gate = deferred<unknown>();
    const { client } = fake({ create: () => gate.promise });
    const pending = m.run(client, request({ kind: "save", title: "Mine", folders: ["/a"] }), () => true);
    m.accept({ type: "environmentRemoved", environmentId: "e9" });
    gate.resolve({
      created: true,
      workspace: w({
        workspaceId: "w9",
        defaultEnvironmentId: "e9",
        title: "Mine",
        path: "/a",
        sessionIds: [],
        updatedAt: T(30),
      }),
    });
    const result = await pending;
    assert.strictEqual(result.error, "stale");
    assert.strictEqual(result.saved, undefined);
    assert.ok(!("folders" in (snapshot(m)?.[0] ?? {})));
  }
});

await test("save 已有：update 成功后另一端再改环境（回执较旧被忽略）→ stale + 镜像最新 saved", async () => {
  const { m, item } = existingWorld();
  const gate = deferred<unknown>();
  const { client, calls } = fake({ update: () => gate.promise });
  const pending = m.run(client, request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/c"] }), () => true);
  // 更新在途时，流增量先带来另一客户端改过的目录（时间比本次回执更新）。
  m.accept({
    type: "environment",
    environment: e({
      environmentId: "e1",
      resources: [
        { kind: "dir", path: "/a" },
        { kind: "dir", path: "/other" },
      ],
      updatedAt: T(20),
    }),
  });
  gate.resolve({
    environment: e({
      environmentId: "e1",
      resources: [
        { kind: "dir", path: "/a" },
        { kind: "dir", path: "/c" },
      ],
      updatedAt: T(12),
    }),
  });
  const result = await pending;
  assert.strictEqual(result.error, "stale");
  assert.deepStrictEqual(result.saved, {
    workspaceId: "w1",
    title: "Alpha",
    path: "/a",
    sessionCount: 3,
    environmentId: "e1",
    folders: ["/a", "/other"],
  });
  assert.deepStrictEqual(calls.map((call) => call.method), ["workspaceUpdateEnvironment"]);
  assert.deepStrictEqual(snapshot(m)?.[0], result.saved);
});

await test("save 已有：update 成功后默认环境被另一端换掉 → stale + 新环境的最新 saved", async () => {
  const m = managerWith(
    [w({ workspaceId: "w1", defaultEnvironmentId: "e1", title: "Alpha", path: "/a", updatedAt: T(10) })],
    [
      e({ environmentId: "e1", resources: [{ kind: "dir", path: "/a" }], updatedAt: T(10) }),
      e({
        environmentId: "e2",
        resources: [
          { kind: "dir", path: "/x" },
          { kind: "dir", path: "/y" },
        ],
        updatedAt: T(10),
      }),
    ],
  );
  const item = snapshot(m)?.[0];
  assert.ok(item !== undefined);
  const gate = deferred<unknown>();
  const { client } = fake({ update: () => gate.promise });
  const pending = m.run(client, request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/b"] }), () => true);
  m.accept({
    type: "upsert",
    workspace: w({ workspaceId: "w1", defaultEnvironmentId: "e2", title: "Alpha", path: "/x", updatedAt: T(20) }),
  });
  gate.resolve({
    environment: e({
      environmentId: "e1",
      resources: [
        { kind: "dir", path: "/a" },
        { kind: "dir", path: "/b" },
      ],
      updatedAt: T(12),
    }),
  });
  const result = await pending;
  assert.strictEqual(result.error, "stale");
  assert.deepStrictEqual(result.saved, {
    workspaceId: "w1",
    title: "Alpha",
    path: "/x",
    sessionCount: 2,
    environmentId: "e2",
    folders: ["/x", "/y"],
  });
  assert.deepStrictEqual(snapshot(m)?.[0], result.saved);
});

await test("save 已有：update 成功后另一端改名 → stale + 改名后的最新 saved，不误报成功", async () => {
  const { m, item } = existingWorld();
  const { client, calls } = fake({
    rename: (_workspaceId, title) => ({
      workspace: w({
        workspaceId: "w1",
        defaultEnvironmentId: "e1",
        title,
        path: "/a",
        sessionIds: ["s1", "s2", "s3"],
        updatedAt: T(11),
      }),
    }),
    update: (_environmentId, resources) => {
      // 更新在途时另一端改了名称。
      m.accept({
        type: "upsert",
        workspace: w({
          workspaceId: "w1",
          defaultEnvironmentId: "e1",
          title: "Other",
          path: "/a",
          sessionIds: ["s1", "s2", "s3"],
          updatedAt: T(20),
        }),
      });
      return { environment: e({ environmentId: "e1", resources: [...resources], updatedAt: T(12) }) };
    },
  });
  const result = await m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/c"] }), () => true);
  assert.strictEqual(result.error, "stale");
  assert.deepStrictEqual(result.saved, {
    workspaceId: "w1",
    title: "Other",
    path: "/a",
    sessionCount: 3,
    environmentId: "e1",
    folders: ["/a", "/c"],
  });
  assert.deepStrictEqual(calls.map((call) => call.method), ["workspaceRename", "workspaceUpdateEnvironment"]);
  assert.deepStrictEqual(snapshot(m)?.[0], result.saved);
});

await test("save 已有：rename 成功后 update 抛错 / 坏回包且另一端改了环境 → stale + 最新 saved，不报 partial", async () => {
  for (const malformed of [false, true]) {
    const { m, item } = existingWorld();
    const { client, calls } = fake({
      rename: (_workspaceId, title) => ({
        workspace: w({
          workspaceId: "w1",
          defaultEnvironmentId: "e1",
          title,
          path: "/a",
          sessionIds: ["s1", "s2", "s3"],
          updatedAt: T(11),
        }),
      }),
      update: () => {
        // 更新在途时另一端先改了环境。
        m.accept({
          type: "environment",
          environment: e({
            environmentId: "e1",
            resources: [
              { kind: "dir", path: "/a" },
              { kind: "dir", path: "/other" },
            ],
            updatedAt: T(40),
          }),
        });
        if (!malformed) throw new DshApiError("gateway/internal", "offline");
        return { environment: { environmentId: "e1", resources: "nope", updatedAt: T(12) } };
      },
    });
    const result = await m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/c"] }), () => true);
    assert.strictEqual(result.error, "stale", malformed ? "坏回包" : "抛错");
    assert.deepStrictEqual(result.saved, {
      workspaceId: "w1",
      title: "Beta",
      path: "/a",
      sessionCount: 3,
      environmentId: "e1",
      folders: ["/a", "/other"],
    });
    assert.deepStrictEqual(calls.map((call) => call.method), ["workspaceRename", "workspaceUpdateEnvironment"]);
    assert.deepStrictEqual(snapshot(m)?.[0], result.saved);
  }
});

await test("save 已有：未写入的一步失败遇并发修改 → 保留原错误码且不捎 saved", async () => {
  // update 是第一步（未改名），失败时镜像已被另一端改过：仍报原错误，不报 stale + saved。
  {
    const { m, item } = existingWorld();
    const { client } = fake({
      update: () => {
        m.accept({
          type: "environment",
          environment: e({
            environmentId: "e1",
            resources: [
              { kind: "dir", path: "/a" },
              { kind: "dir", path: "/other" },
            ],
            updatedAt: T(40),
          }),
        });
        throw new DshApiError("workspace/environment-resources-invalid", "missing dir");
      },
    });
    const result = await m.run(client, request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/c"] }), () => true);
    assert.strictEqual(result.error, "invalid");
    assert.strictEqual(result.saved, undefined);
    assert.deepStrictEqual(snapshot(m)?.[0]?.folders, ["/a", "/other"]);
  }
  // rename 是第一步（目录不变），失败时镜像已被另一端改过：仍报原错误，不捎 saved。
  {
    const { m, item } = existingWorld();
    const { client } = fake({
      rename: () => {
        m.accept({
          type: "environment",
          environment: e({
            environmentId: "e1",
            resources: [
              { kind: "dir", path: "/a" },
              { kind: "dir", path: "/other" },
            ],
            updatedAt: T(40),
          }),
        });
        throw new DshApiError("remote-access/denied", "no");
      },
    });
    const result = await m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/b"] }), () => true);
    assert.strictEqual(result.error, "denied");
    assert.strictEqual(result.saved, undefined);
    assert.deepStrictEqual(snapshot(m)?.[0]?.folders, ["/a", "/other"]);
  }
});

await test("run：内层保存已算出结果后、run 恢复前失效 → 仅 stale，不带 saved", async () => {
  const { m, item } = existingWorld();
  const { client } = fake({
    rename: (_workspaceId, title) => ({
      workspace: w({
        workspaceId: "w1",
        defaultEnvironmentId: "e1",
        title,
        path: "/a",
        sessionIds: ["s1", "s2", "s3"],
        updatedAt: T(11),
      }),
    }),
  });
  const internals = m as unknown as {
    save: (...args: unknown[]) => Promise<WorkspaceResult>;
  };
  const original = internals.save.bind(m);
  let alive = true;
  internals.save = async (...args: unknown[]) => {
    const result = await original(...args);
    alive = false; // 保存已经算出成功，回到 run 恢复之前失效。
    return result;
  };
  const result = await m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/b"] }), () => alive);
  assert.strictEqual(result.error, "stale");
  assert.strictEqual(result.saved, undefined);
  assert.strictEqual(snapshot(m)?.[0]?.title, "Beta");
});

await test("run：内层保存返回后、run 恢复前镜像又变 → saved 重新校验，内容变化报 stale + 最新行", async () => {
  for (const removal of [false, true]) {
    const { m, item } = existingWorld();
    const { client } = fake({
      update: (_environmentId, resources) => ({
        environment: e({ environmentId: "e1", resources: [...resources], updatedAt: T(12) }),
      }),
    });
    const internals = m as unknown as {
      save: (...args: unknown[]) => Promise<WorkspaceResult>;
    };
    const original = internals.save.bind(m);
    internals.save = async (...args: unknown[]) => {
      const result = await original(...args);
      assert.strictEqual(result.error, undefined);
      // 保存已成功算出 saved；回到 run 恢复前又有帧落地。
      m.accept(removal
        ? { type: "remove", workspaceId: "w1" }
        : {
          type: "environment",
          environment: e({
            environmentId: "e1",
            resources: [
              { kind: "dir", path: "/a" },
              { kind: "dir", path: "/other" },
            ],
            updatedAt: T(40),
          }),
        });
      return result;
    };
    const result = await m.run(client, request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/c"] }), () => true);
    assert.strictEqual(result.error, "stale");
    if (removal) {
      assert.strictEqual(result.saved, undefined);
      assert.deepStrictEqual(snapshot(m), []);
    } else {
      assert.deepStrictEqual(result.saved, {
        workspaceId: "w1",
        title: "Alpha",
        path: "/a",
        sessionCount: 3,
        environmentId: "e1",
        folders: ["/a", "/other"],
      });
    }
  }
});

await test("run：partial 返回后、run 恢复前镜像被并发修改 → 升级为 stale + 最新 saved", async () => {
  const { m, item } = existingWorld();
  const { client } = fake({
    rename: (_workspaceId, title) => ({
      workspace: w({
        workspaceId: "w1",
        defaultEnvironmentId: "e1",
        title,
        path: "/a",
        sessionIds: ["s1", "s2", "s3"],
        updatedAt: T(11),
      }),
    }),
    update: () => {
      throw new DshApiError("workspace/environment-resources-invalid", "missing dir");
    },
  });
  const internals = m as unknown as {
    save: (...args: unknown[]) => Promise<WorkspaceResult>;
  };
  const original = internals.save.bind(m);
  internals.save = async (...args: unknown[]) => {
    const result = await original(...args);
    assert.strictEqual(result.error, "partial");
    assert.strictEqual(result.saved?.title, "Beta");
    m.accept({
      type: "environment",
      environment: e({
        environmentId: "e1",
        resources: [
          { kind: "dir", path: "/a" },
          { kind: "dir", path: "/other" },
        ],
        updatedAt: T(40),
      }),
    });
    return result;
  };
  const result = await m.run(client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/c"] }), () => true);
  assert.strictEqual(result.error, "stale");
  assert.strictEqual(result.saved?.title, "Beta");
  assert.deepStrictEqual(result.saved?.folders, ["/a", "/other"]);
  assert.deepStrictEqual(snapshot(m)?.[0], result.saved);
});

await test("save：权威回包形状不对 → failed / partial，不把坏数据写进镜像", async () => {
  const m = managerWith([], []);
  const badCreate = fake({ create: () => ({ created: true }) });
  const r0 = await m.run(badCreate.client, request({ kind: "save", title: "a", folders: ["/a"] }), () => true);
  assert.strictEqual(r0.error, "failed");
  assert.strictEqual(r0.saved, undefined);
  assert.deepStrictEqual(snapshot(m), []);

  const { m: m2, item } = existingWorld();
  const badRename = fake({ rename: () => ({ workspace: { workspaceId: "w1" } }) });
  const r1 = await m2.run(badRename.client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/b"] }), () => true);
  assert.strictEqual(r1.error, "failed");
  assert.strictEqual(snapshot(m2)?.[0]?.title, "Alpha");

  let updateCalls = 0;
  const badUpdate = fake({
    rename: (_workspaceId, title) => ({
      workspace: w({
        workspaceId: "w1",
        defaultEnvironmentId: "e1",
        title,
        path: "/a",
        sessionIds: ["s1", "s2", "s3"],
        updatedAt: T(11),
      }),
    }),
    update: () => {
      updateCalls += 1;
      return { environment: { environmentId: "e1", resources: "nope", updatedAt: T(12) } };
    },
  });
  const r2 = await m2.run(badUpdate.client, request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/c"] }), () => true);
  assert.strictEqual(r2.error, "partial");
  assert.strictEqual(r2.saved?.title, "Beta");
  assert.deepStrictEqual(r2.saved?.folders, ["/a", "/b"]);
  assert.strictEqual(updateCalls, 1);
  assert.deepStrictEqual(snapshot(m2)?.[0]?.folders, ["/a", "/b"]);
});

// ---------- run：新建工作区 ----------

await test("save 新建：仅第一目录 create；created:true 后 saved 带环境与第一项目录", async () => {
  const m = managerWith([], []);
  const calls: string[] = [];
  const { client } = fake({
    create: (path) => {
      calls.push(`create:${path}`);
      return {
        created: true,
        workspace: w({
          workspaceId: "w9",
          defaultEnvironmentId: "e9",
          title: "alpha",
          path: "/a",
          sessionIds: [],
          updatedAt: T(30),
        }),
      };
    },
    rename: () => {
      calls.push("rename");
      return {};
    },
    update: () => {
      calls.push("update");
      return {};
    },
  });
  const result = await m.run(client, request({ kind: "save", title: "alpha", folders: ["/a"] }), () => true);
  assert.strictEqual(result.error, undefined);
  assert.deepStrictEqual(calls, ["create:/a"]);
  assert.deepStrictEqual(result.saved, {
    workspaceId: "w9",
    title: "alpha",
    path: "/a",
    sessionCount: 0,
    environmentId: "e9",
    folders: ["/a"],
  });
  assert.deepStrictEqual(snapshot(m), [result.saved]);
});

await test("save 新建：多目录 + 自定义标题 → create(第一目录) → rename → updateEnvironment(完整列表)", async () => {
  const m = managerWith([], []);
  const order: string[] = [];
  let updateArgs: unknown;
  const { client } = fake({
    create: (path) => {
      order.push(`create:${path}`);
      return {
        created: true,
        workspace: w({
          workspaceId: "w9",
          defaultEnvironmentId: "e9",
          title: "a",
          path: "/a",
          sessionIds: [],
          updatedAt: T(30),
        }),
      };
    },
    rename: (workspaceId, title) => {
      order.push(`rename:${workspaceId}:${title}`);
      return {
        workspace: w({
          workspaceId: "w9",
          defaultEnvironmentId: "e9",
          title,
          path: "/a",
          sessionIds: [],
          updatedAt: T(31),
        }),
      };
    },
    update: (environmentId, resources) => {
      order.push(`update:${environmentId}`);
      updateArgs = resources;
      return { environment: e({ environmentId: "e9", resources: [...resources], updatedAt: T(32) }) };
    },
  });
  const result = await m.run(client, request({ kind: "save", title: " My Workspace ", folders: ["/a", "/b"] }), () => true);
  assert.strictEqual(result.error, undefined);
  assert.deepStrictEqual(order, ["create:/a", "rename:w9:My Workspace", "update:e9"]);
  assert.deepStrictEqual(updateArgs, [{ kind: "dir", path: "/a" }, { kind: "dir", path: "/b" }]);
  assert.deepStrictEqual(result.saved, {
    workspaceId: "w9",
    title: "My Workspace",
    path: "/a",
    sessionCount: 0,
    environmentId: "e9",
    folders: ["/a", "/b"],
  });
});

await test("save 新建：created:false → exists，绝不 rename / update 覆盖已有记录", async () => {
  const m = managerWith(
    [w({ workspaceId: "old", defaultEnvironmentId: "eold", title: "Old", path: "/a", updatedAt: T(10) })],
    [
      e({
        environmentId: "eold",
        resources: [
          { kind: "dir", path: "/a" },
          { kind: "dir", path: "/old-extra" },
        ],
        updatedAt: T(10),
      }),
    ],
  );
  const calls: string[] = [];
  const { client } = fake({
    create: (path) => {
      calls.push(`create:${path}`);
      return {
        created: false,
        workspace: w({ workspaceId: "old", defaultEnvironmentId: "eold", title: "Old", path: "/a", updatedAt: T(10) }),
      };
    },
    rename: () => {
      calls.push("rename");
      return {};
    },
    update: () => {
      calls.push("update");
      return {};
    },
  });
  const result = await m.run(client, request({ kind: "save", title: "New", folders: ["/a", "/new"] }), () => true);
  assert.strictEqual(result.error, "exists");
  assert.strictEqual(result.saved, undefined);
  assert.deepStrictEqual(calls, ["create:/a"]);
  assert.deepStrictEqual(snapshot(m)?.[0]?.folders, ["/a", "/old-extra"]);
});

await test("save 新建：create 失败按枚举返回，不留 saved", async () => {
  const m = managerWith([], []);
  const { client } = fake({
    create: () => {
      throw new DshApiError("workspace/invalid-path", "no");
    },
  });
  const result = await m.run(client, request({ kind: "save", title: "a", folders: ["/a"] }), () => true);
  assert.strictEqual(result.error, "invalid");
  assert.strictEqual(result.saved, undefined);
  assert.deepStrictEqual(snapshot(m), []);
});

await test("save 新建：create 成功、rename 失败 → partial + saved；带 saved 重试只改名", async () => {
  const m = managerWith([], []);
  let failRename = true;
  const calls: string[] = [];
  const { client } = fake({
    create: () => {
      calls.push("create");
      return {
        created: true,
        workspace: w({
          workspaceId: "w9",
          defaultEnvironmentId: "e9",
          title: "a",
          path: "/a",
          sessionIds: [],
          updatedAt: T(30),
        }),
      };
    },
    rename: (_workspaceId, title) => {
      calls.push("rename");
      if (failRename) throw new DshApiError("remote-access/denied", "no");
      return {
        workspace: w({
          workspaceId: "w9",
          defaultEnvironmentId: "e9",
          title,
          path: "/a",
          sessionIds: [],
          updatedAt: T(31),
        }),
      };
    },
    update: () => {
      calls.push("update");
      return {};
    },
  });
  const first = await m.run(client, request({ kind: "save", title: "Mine", folders: ["/a"] }), () => true);
  assert.strictEqual(first.error, "partial");
  assert.deepStrictEqual(first.saved, {
    workspaceId: "w9",
    title: "a",
    path: "/a",
    sessionCount: 0,
    environmentId: "e9",
    folders: ["/a"],
  });
  assert.deepStrictEqual(calls, ["create", "rename"]);

  failRename = false;
  calls.length = 0;
  const retry = await m.run(client, request({ kind: "save", base: first.saved, title: "Mine", folders: ["/a"] }), () => true);
  assert.strictEqual(retry.error, undefined);
  assert.deepStrictEqual(calls, ["rename"]);
  assert.strictEqual(retry.saved?.title, "Mine");
});

await test("save 新建：create 成功、update 失败 → partial + saved；带 saved 重试只更新目录", async () => {
  const m = managerWith([], []);
  let failUpdate = true;
  const calls: string[] = [];
  const { client } = fake({
    create: () => {
      calls.push("create");
      return {
        created: true,
        workspace: w({
          workspaceId: "w9",
          defaultEnvironmentId: "e9",
          title: "a",
          path: "/a",
          sessionIds: [],
          updatedAt: T(30),
        }),
      };
    },
    update: (_environmentId, resources) => {
      calls.push("update");
      if (failUpdate) throw new DshApiError("workspace/environment-resources-invalid", "no");
      return { environment: e({ environmentId: "e9", resources: [...resources], updatedAt: T(32) }) };
    },
  });
  const first = await m.run(client, request({ kind: "save", title: "a", folders: ["/a", "/b"] }), () => true);
  assert.strictEqual(first.error, "partial");
  assert.deepStrictEqual(first.saved?.folders, ["/a"]);
  assert.deepStrictEqual(calls, ["create", "update"]);

  failUpdate = false;
  calls.length = 0;
  const retry = await m.run(client, request({ kind: "save", base: first.saved, title: "a", folders: ["/a", "/b"] }), () => true);
  assert.strictEqual(retry.error, undefined);
  assert.deepStrictEqual(calls, ["update"]);
  assert.deepStrictEqual(retry.saved?.folders, ["/a", "/b"]);
});

await test("save 新建：跨 await 失效 → stale，不再写、不应用 create 回执", async () => {
  const m = managerWith([], []);
  const gate = deferred<unknown>();
  let renames = 0;
  const { client } = fake({
    create: () => gate.promise,
    rename: () => {
      renames += 1;
      return {};
    },
  });
  let alive = true;
  const pending = m.run(client, request({ kind: "save", title: "Mine", folders: ["/a"] }), () => alive);
  alive = false;
  gate.resolve({
    created: true,
    workspace: w({
      workspaceId: "w9",
      defaultEnvironmentId: "e9",
      title: "a",
      path: "/a",
      sessionIds: [],
      updatedAt: T(30),
    }),
  });
  const result = await pending;
  assert.strictEqual(result.error, "stale");
  assert.strictEqual(result.saved, undefined);
  assert.strictEqual(renames, 0);
  assert.deepStrictEqual(snapshot(m), []);
});

await test("save 新建：create 成功后另一端已改该环境 → stale + 镜像最新 saved，不继续 rename / update", async () => {
  const m = managerWith([], []);
  const gate = deferred<unknown>();
  const { client, calls } = fake({
    create: () => gate.promise,
    rename: () => {
      throw new Error("rename should not be called");
    },
    update: () => {
      throw new Error("update should not be called");
    },
  });
  const pending = m.run(client, request({ kind: "save", title: "Mine", folders: ["/a", "/b"] }), () => true);
  // 创建在途时，流增量先带来另一客户端给新环境加的目录（比创建回执更新）。
  m.accept({
    type: "environment",
    environment: e({
      environmentId: "e9",
      resources: [
        { kind: "dir", path: "/a" },
        { kind: "dir", path: "/other" },
      ],
      updatedAt: T(40),
    }),
  });
  gate.resolve({
    created: true,
    workspace: w({
      workspaceId: "w9",
      defaultEnvironmentId: "e9",
      title: "Mine",
      path: "/a",
      sessionIds: [],
      updatedAt: T(30),
    }),
  });
  const result = await pending;
  assert.strictEqual(result.error, "stale");
  assert.deepStrictEqual(result.saved, {
    workspaceId: "w9",
    title: "Mine",
    path: "/a",
    sessionCount: 0,
    environmentId: "e9",
    folders: ["/a", "/other"],
  });
  assert.deepStrictEqual(calls.map((call) => call.method), ["createWorkspace"]);
  assert.deepStrictEqual(snapshot(m), [result.saved]);
});

await test("save 新建：create 已写入后 rename 抛错 / 坏回包且另一端改了环境 → stale + 最新 saved，不报 partial", async () => {
  for (const malformed of [false, true]) {
    const m = managerWith([], []);
    const { client, calls } = fake({
      create: () => ({
        created: true,
        workspace: w({
          workspaceId: "w9",
          defaultEnvironmentId: "e9",
          title: "a",
          path: "/a",
          sessionIds: [],
          updatedAt: T(30),
        }),
      }),
      rename: () => {
        m.accept({
          type: "environment",
          environment: e({
            environmentId: "e9",
            resources: [
              { kind: "dir", path: "/a" },
              { kind: "dir", path: "/other" },
            ],
            updatedAt: T(40),
          }),
        });
        if (!malformed) throw new DshApiError("remote-access/denied", "no");
        return { workspace: { workspaceId: "w9" } };
      },
    });
    const result = await m.run(client, request({ kind: "save", title: "Mine", folders: ["/a"] }), () => true);
    assert.strictEqual(result.error, "stale", malformed ? "坏回包" : "抛错");
    assert.deepStrictEqual(result.saved, {
      workspaceId: "w9",
      title: "a",
      path: "/a",
      sessionCount: 0,
      environmentId: "e9",
      folders: ["/a", "/other"],
    });
    assert.deepStrictEqual(calls.map((call) => call.method), ["createWorkspace", "workspaceRename"]);
    assert.deepStrictEqual(snapshot(m)?.[0], result.saved);
  }
});

await test("save 新建：create 回执被另一端更新的工作区行盖过 → stale + 镜像里的新行", async () => {
  const m = managerWith([], []);
  const gate = deferred<unknown>();
  const { client, calls } = fake({ create: () => gate.promise });
  const pending = m.run(client, request({ kind: "save", title: "Mine", folders: ["/a"] }), () => true);
  m.accept({
    type: "upsert",
    workspace: w({
      workspaceId: "w9",
      defaultEnvironmentId: "e9",
      title: "Other",
      path: "/a",
      sessionIds: [],
      updatedAt: T(40),
    }),
  });
  gate.resolve({
    created: true,
    workspace: w({
      workspaceId: "w9",
      defaultEnvironmentId: "e9",
      title: "Mine",
      path: "/a",
      sessionIds: [],
      updatedAt: T(30),
    }),
  });
  const result = await pending;
  assert.strictEqual(result.error, "stale");
  assert.strictEqual(result.saved?.title, "Other");
  assert.deepStrictEqual(result.saved, snapshot(m)?.[0]);
  assert.deepStrictEqual(calls.map((call) => call.method), ["createWorkspace"]);
});

await test("save 新建：create 成功后目标被移除 → 仅 stale，不用回执复活", async () => {
  const m = managerWith([], []);
  const gate = deferred<unknown>();
  const { client } = fake({ create: () => gate.promise });
  const pending = m.run(client, request({ kind: "save", title: "Mine", folders: ["/a"] }), () => true);
  m.accept({ type: "remove", workspaceId: "w9" });
  gate.resolve({
    created: true,
    workspace: w({
      workspaceId: "w9",
      defaultEnvironmentId: "e9",
      title: "Mine",
      path: "/a",
      sessionIds: [],
      updatedAt: T(30),
    }),
  });
  const result = await pending;
  assert.strictEqual(result.error, "stale");
  assert.strictEqual(result.saved, undefined);
  assert.deepStrictEqual(snapshot(m), []);
});

await test("save 新建：创建已写入但同一环境正被并发保存 → stale + saved，不伪称成功", async () => {
  const m = managerWith(
    [w({ workspaceId: "w1", defaultEnvironmentId: "e1", title: "Same", path: "/new", updatedAt: T(10) })],
    [e({ environmentId: "e1", resources: [{ kind: "dir", path: "/new" }], updatedAt: T(10) })],
  );
  const item = snapshot(m)?.[0];
  assert.ok(item !== undefined);
  const gate = deferred<unknown>();
  let renames = 0;
  const { client } = fake({
    create: () => ({
      created: true,
      workspace: w({
        workspaceId: "w9",
        defaultEnvironmentId: "e1",
        title: "Same",
        path: "/new",
        sessionIds: [],
        updatedAt: T(30),
      }),
    }),
    rename: () => {
      renames += 1;
      return gate.promise;
    },
  });
  // 另一窗口正在保存同一环境（改名在途并持锁）。
  const inFlight = m.run(client, request({ kind: "save", base: item, title: "Other", folders: ["/new"] }), () => true);
  const created = await m.run(client, request({ kind: "save", title: "Same", folders: ["/new"] }), () => true);
  assert.strictEqual(created.error, "stale");
  assert.deepStrictEqual(created.saved, {
    workspaceId: "w9",
    title: "Same",
    path: "/new",
    sessionCount: 0,
    environmentId: "e1",
    folders: ["/new"],
  });
  assert.strictEqual(renames, 1);
  gate.resolve({
    workspace: w({ workspaceId: "w1", defaultEnvironmentId: "e1", title: "Other", path: "/new", updatedAt: T(11) }),
  });
  assert.strictEqual((await inFlight).error, undefined);
});

// ---------- DshClient 新封装的请求体 ----------

await test("DshClient：工作区端点请求体与 0.4.0-alpha.1 契约一致", async () => {
  const client = new DshClient("http://127.0.0.1:9", undefined, () => undefined);
  const seen: { method: string; args: unknown }[] = [];
  (client as unknown as { request: (method: string, args: Record<string, unknown>) => Promise<unknown> }).request = async (method, args) => {
    seen.push({ method, args });
    return { ok: true };
  };
  const resources: WorkspaceDirectoryResource[] = [
    { kind: "dir", path: "/a" },
    { kind: "dir", path: "/b" },
  ];
  await client.createWorkspace("/a");
  await client.workspaceRename("w1", "Beta");
  await client.workspaceUpdateEnvironment("e1", resources);
  await client.workspaceCheckResources(resources);
  assert.deepStrictEqual(seen, [
    { method: "workspace/create", args: { request: { path: "/a" } } },
    { method: "workspace/rename", args: { request: { workspaceId: "w1", title: "Beta" } } },
    { method: "workspace/updateEnvironment", args: { request: { environmentId: "e1", resources } } },
    { method: "workspace/checkResources", args: { request: { resources } } },
  ]);
  client.dispose();
});

console.log(`\n[workspaceManager] ${passed} 组离线断言通过`);
