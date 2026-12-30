/**
 * DSH 0.4.1-alpha.1 的 workspace/installation-directory 离线回归。
 *
 * 覆盖：
 * 1. DshClient 的 createWorkspace / workspaceUpdateEnvironment 只在明确接受时携带
 *    acceptInstallationDirectory；
 * 2. WorkspaceManager 的新建与更新环境：仅明确错误码且路径属于本次新增目录时才询问，
 *    用户同意后原请求只重试一次；取消 / 断线 / 切换客户端不重试，绝不自动接受；
 * 3. 环境更新新增多个目录时，用 workspace/checkResources 的 insideInstallationDirectory
 *    排除其它安装目录内目录，避免一次确认误授权多个目录；
 * 4. WorkspaceAccess 的原生 VS Code 模态警告接线；Controller 的注册路径只对用户显式
 *    动作询问，后台自动落壳不弹框；
 * 5. 新旧服务端兼容：非该错误不弹框，响应字段缺省时请求体保持旧形状，双语译文存在。
 *
 * 全部离线：假 client / VS Code 桩；不连接真实 DSH。
 */
import assert from "node:assert";
import * as vscode from "vscode";
import { DshApiError, DshClient, type WorkspaceDirectoryResource } from "../src/dsh/client";
import { WorkspaceManager, installationDirectoryErrorPath } from "../src/dsh/workspaceManager";
import { WorkspaceAccess } from "../src/dsh/workspaceAccess";
import { ChatController } from "../src/dsh/controller";
import { workspaceFailureTextKey } from "../src/webview/workspaceEditor";
import type { ManagedWorkspace, WorkspaceOperation, WorkspaceRequest, WorkspaceResult } from "../src/shared/workspaceManagement";
import l10nZh from "../l10n/bundle.l10n.zh-cn.json";
import { chooseWarningItem, resetWarnings, setWarningResponder, warningCalls } from "./vscodeTestStub";

process.on("unhandledRejection", (error) => {
  console.error("[workspaceInstallationDirectory] 未处理的异步拒绝（当作失败）：", error);
  process.exit(1);
});

const T = (minute: number): string => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
const resourcesOf = (paths: readonly string[]): WorkspaceDirectoryResource[] =>
  paths.map((path) => ({ kind: "dir" as const, path }));

function w(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    workspaceId: "w1",
    defaultEnvironmentId: "e1",
    path: "/a",
    title: "Alpha",
    sessionIds: ["s1"],
    createdAt: T(0),
    updatedAt: T(10),
    ...overrides,
  };
}

function e(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    environmentId: "e1",
    resources: resourcesOf(["/a", "/b"]),
    createdAt: T(0),
    updatedAt: T(10),
    ...overrides,
  };
}

function baseline(items: readonly unknown[] = [], environments: readonly unknown[] = []): unknown {
  return { type: "baseline", value: { items, environments, archivedSessionIds: [], pinnedSessionIds: [] } };
}

let requestSeq = 0;
function request(operation: WorkspaceOperation, generation = 1): WorkspaceRequest {
  requestSeq += 1;
  return { type: "workspace/manage", generation, requestId: `r${requestSeq}`, operation };
}

interface FakeHandlers {
  create?: (path: string, options?: { readonly acceptInstallationDirectory?: boolean }) => unknown | Promise<unknown>;
  rename?: (workspaceId: string, title: string) => unknown | Promise<unknown>;
  update?: (
    environmentId: string,
    resources: readonly WorkspaceDirectoryResource[],
    options?: { readonly acceptInstallationDirectory?: boolean },
  ) => unknown | Promise<unknown>;
  check?: (resources: readonly WorkspaceDirectoryResource[]) => unknown | Promise<unknown>;
}

interface FakeCall {
  method: string;
  path?: string;
  workspaceId?: string;
  title?: string;
  environmentId?: string;
  resources?: readonly WorkspaceDirectoryResource[];
  options?: { readonly acceptInstallationDirectory?: boolean };
}

function fake(handlers: FakeHandlers = {}): { calls: FakeCall[]; client: DshClient } {
  const calls: FakeCall[] = [];
  const client = {
    async createWorkspace(
      path: string,
      options?: { readonly acceptInstallationDirectory?: boolean },
    ): Promise<unknown> {
      calls.push({ method: "createWorkspace", path, ...(options === undefined ? {} : { options }) });
      return handlers.create === undefined ? undefined : await handlers.create(path, options);
    },
    async workspaceRename(workspaceId: string, title: string): Promise<unknown> {
      calls.push({ method: "workspaceRename", workspaceId, title });
      return handlers.rename === undefined ? undefined : await handlers.rename(workspaceId, title);
    },
    async workspaceUpdateEnvironment(
      environmentId: string,
      resources: readonly WorkspaceDirectoryResource[],
      options?: { readonly acceptInstallationDirectory?: boolean },
    ): Promise<unknown> {
      calls.push({
        method: "workspaceUpdateEnvironment",
        environmentId,
        resources,
        ...(options === undefined ? {} : { options }),
      });
      return handlers.update === undefined ? undefined : await handlers.update(environmentId, resources, options);
    },
    async workspaceCheckResources(resources: readonly WorkspaceDirectoryResource[]): Promise<unknown> {
      calls.push({ method: "workspaceCheckResources", resources });
      return handlers.check === undefined ? undefined : await handlers.check(resources);
    },
  };
  return { calls, client: client as unknown as DshClient };
}

function existingWorld(): { m: WorkspaceManager; item: ManagedWorkspace } {
  const m = new WorkspaceManager();
  m.accept(baseline([w()], [e()]));
  const item = m.items?.[0];
  assert.ok(item !== undefined, "existingWorld 应产生一行完整工作区");
  return { m, item };
}

function emptyWorld(): WorkspaceManager {
  const m = new WorkspaceManager();
  m.accept(baseline([], []));
  return m;
}

function installationRejection(path: string): DshApiError {
  return new DshApiError("workspace/installation-directory", "inside installation directory", { path });
}

let passed = 0;
async function test(name: string, body: () => void | Promise<void>): Promise<void> {
  resetWarnings();
  await body();
  passed += 1;
  console.log(`ok ${passed} - ${name}`);
}

// ---------- 1. DshClient 请求体与错误分类 ----------

await test("DshClient：接受标志只在明确为 true 时出现，旧请求体保持原样", async () => {
  const client = new DshClient("http://127.0.0.1:9", undefined, () => undefined);
  const seen: { method: string; args: unknown }[] = [];
  (client as unknown as { request: (method: string, args: Record<string, unknown>) => Promise<unknown> }).request =
    async (method, args) => {
      seen.push({ method, args });
      return { ok: true };
    };
  const resources = resourcesOf(["/a", "/b"]);
  await client.createWorkspace("/a");
  await client.createWorkspace("/a", {});
  await client.createWorkspace("/a", { acceptInstallationDirectory: false });
  await client.createWorkspace("/a", { acceptInstallationDirectory: true });
  await client.workspaceUpdateEnvironment("e1", resources);
  await client.workspaceUpdateEnvironment("e1", resources, { acceptInstallationDirectory: false });
  await client.workspaceUpdateEnvironment("e1", resources, { acceptInstallationDirectory: true });
  assert.deepStrictEqual(seen, [
    { method: "workspace/create", args: { request: { path: "/a" } } },
    { method: "workspace/create", args: { request: { path: "/a" } } },
    { method: "workspace/create", args: { request: { path: "/a" } } },
    { method: "workspace/create", args: { request: { path: "/a", acceptInstallationDirectory: true } } },
    { method: "workspace/updateEnvironment", args: { request: { environmentId: "e1", resources } } },
    { method: "workspace/updateEnvironment", args: { request: { environmentId: "e1", resources } } },
    {
      method: "workspace/updateEnvironment",
      args: { request: { environmentId: "e1", resources, acceptInstallationDirectory: true } },
    },
  ]);
  client.dispose();
});

await test("installationDirectoryErrorPath：只认明确错误码与字符串 details.path", () => {
  assert.strictEqual(installationDirectoryErrorPath(installationRejection("/inst")), "/inst");
  assert.strictEqual(
    installationDirectoryErrorPath(new DshApiError("workspace/invalid-path", "bad", { path: "/inst" })),
    undefined,
  );
  assert.strictEqual(
    installationDirectoryErrorPath(new DshApiError("workspace/installation-directory", "bad", {})),
    undefined,
  );
  assert.strictEqual(
    installationDirectoryErrorPath(new DshApiError("workspace/installation-directory", "bad", { path: 1 })),
    undefined,
  );
  assert.strictEqual(installationDirectoryErrorPath(new Error("workspace/installation-directory")), undefined);
});

// ---------- 2. WorkspaceManager 新建（管理路径） ----------

await test("管理新建：明确错误 + 路径一致才询问；同意后只带接受标志重试一次", async () => {
  let confirmCalls: string[] = [];
  const { calls, client } = fake({
    create: (path, options) => {
      if (options?.acceptInstallationDirectory === true) {
        return {
          workspace: w({ workspaceId: "w2", defaultEnvironmentId: "e2", path, title: "Inside", sessionIds: [], updatedAt: T(20) }),
          created: true,
        };
      }
      throw installationRejection(path);
    },
  });
  const result = await emptyWorld().run(client, request({ kind: "save", title: "Inside", folders: ["/inst"] }), () => true, {
    confirmInstallationDirectory: async (path) => {
      confirmCalls.push(path);
      return true;
    },
  });
  assert.strictEqual(result.error, undefined);
  assert.deepStrictEqual(result.saved?.folders, ["/inst"]);
  assert.deepStrictEqual(confirmCalls, ["/inst"]);
  assert.deepStrictEqual(calls, [
    { method: "createWorkspace", path: "/inst" },
    { method: "createWorkspace", path: "/inst", options: { acceptInstallationDirectory: true } },
  ]);
});

await test("管理新建：路径不一致 / 非明确错误 / 拒绝 / 重试再失败都不误重试", async () => {
  // 服务端 details 给的不是本次注册目录：不询问也不重试。
  let confirmCalls: string[] = [];
  let f = fake({ create: () => { throw installationRejection("/elsewhere"); } });
  let result = await emptyWorld().run(f.client, request({ kind: "save", title: "T", folders: ["/inst"] }), () => true, {
    confirmInstallationDirectory: async (path) => { confirmCalls.push(path); return true; },
  });
  assert.strictEqual(result.error, "installationDirectory");
  assert.deepStrictEqual(confirmCalls, []);
  assert.strictEqual(f.calls.length, 1);

  // 其它错误保持原失败枚举，不弹确认。
  f = fake({ create: () => { throw new DshApiError("workspace/invalid-path", "bad", { path: "/inst" }); } });
  result = await emptyWorld().run(f.client, request({ kind: "save", title: "T", folders: ["/inst"] }), () => true, {
    confirmInstallationDirectory: async (path) => { confirmCalls.push(path); return true; },
  });
  assert.strictEqual(result.error, "invalid");
  assert.deepStrictEqual(confirmCalls, []);
  assert.strictEqual(f.calls.length, 1);

  // 用户取消：不重试。
  confirmCalls = [];
  f = fake({ create: () => { throw installationRejection("/inst"); } });
  result = await emptyWorld().run(f.client, request({ kind: "save", title: "T", folders: ["/inst"] }), () => true, {
    confirmInstallationDirectory: async (path) => { confirmCalls.push(path); return false; },
  });
  assert.strictEqual(result.error, "installationDirectory");
  assert.deepStrictEqual(confirmCalls, ["/inst"]);
  assert.strictEqual(f.calls.length, 1);

  // 重试仍以同一错误拒绝：只询问一次、只重试一次。
  confirmCalls = [];
  f = fake({ create: () => { throw installationRejection("/inst"); } });
  result = await emptyWorld().run(f.client, request({ kind: "save", title: "T", folders: ["/inst"] }), () => true, {
    confirmInstallationDirectory: async (path) => { confirmCalls.push(path); return true; },
  });
  assert.strictEqual(result.error, "installationDirectory");
  assert.deepStrictEqual(confirmCalls, ["/inst"]);
  assert.strictEqual(f.calls.length, 2);
  assert.deepStrictEqual(f.calls[1]?.options, { acceptInstallationDirectory: true });

  // 询问期间连接失效：只报 stale，不重试。
  let connected = true;
  confirmCalls = [];
  f = fake({ create: () => { throw installationRejection("/inst"); } });
  result = await emptyWorld().run(f.client, request({ kind: "save", title: "T", folders: ["/inst"] }), () => connected, {
    confirmInstallationDirectory: async (path) => {
      confirmCalls.push(path);
      connected = false;
      return true;
    },
  });
  assert.strictEqual(result.error, "stale");
  assert.deepStrictEqual(confirmCalls, ["/inst"]);
  assert.strictEqual(f.calls.length, 1);
});

// ---------- 3. WorkspaceManager 更新环境 ----------

await test("更新环境：明确错误 + 新增目录一致才询问；同意后只重试更新一次", async () => {
  const { m, item } = existingWorld();
  let confirmCalls: string[] = [];
  const { calls, client } = fake({
    update: (_id, resources, options) => {
      if (options?.acceptInstallationDirectory === true) {
        return { environment: e({ resources, updatedAt: T(11) }) };
      }
      throw installationRejection("/inst");
    },
  });
  const result = await m.run(
    client,
    request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/b", "/inst"] }),
    () => true,
    {
      confirmInstallationDirectory: async (path) => {
        confirmCalls.push(path);
        return true;
      },
    },
  );
  assert.strictEqual(result.error, undefined);
  assert.deepStrictEqual(result.saved?.folders, ["/a", "/b", "/inst"]);
  assert.deepStrictEqual(confirmCalls, ["/inst"]);
  assert.strictEqual(calls.length, 2);
  assert.strictEqual(calls[0]?.method, "workspaceUpdateEnvironment");
  assert.strictEqual(calls[0]?.options, undefined);
  assert.deepStrictEqual(calls[1]?.options, { acceptInstallationDirectory: true });
});

await test("更新环境：新增多个目录时用 checkResources 核对，排除误授权其它安装目录内目录", async () => {
  // 只有报告的那个新增目录在安装目录内：询问并重试。
  {
    const { m, item } = existingWorld();
    let confirmCalls: string[] = [];
    const { calls, client } = fake({
      update: (_id, resources, options) => {
        if (options?.acceptInstallationDirectory === true) {
          return { environment: e({ resources, updatedAt: T(11) }) };
        }
        throw installationRejection("/inst");
      },
      check: (resources) => {
        assert.deepStrictEqual(resources, resourcesOf(["/inst", "/other"]));
        return { unavailable: [], insideInstallationDirectory: resourcesOf(["/inst"]) };
      },
    });
    const result = await m.run(
      client,
      request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/b", "/inst", "/other"] }),
      () => true,
      { confirmInstallationDirectory: async (path) => { confirmCalls.push(path); return true; } },
    );
    assert.strictEqual(result.error, undefined);
    assert.deepStrictEqual(confirmCalls, ["/inst"]);
    assert.deepStrictEqual(calls.map((call) => call.method), [
      "workspaceUpdateEnvironment",
      "workspaceCheckResources",
      "workspaceUpdateEnvironment",
    ]);
  }
  // 漏报、错报、另有风险目录或核对失败：不询问、不重试。
  for (const handler of [
    () => ({ unavailable: [], insideInstallationDirectory: resourcesOf(["/inst", "/other"]) }),
    () => ({ unavailable: [], insideInstallationDirectory: [] }),
    () => ({ unavailable: [], insideInstallationDirectory: resourcesOf(["/unknown"]) }),
    () => ({ unavailable: [], insideInstallationDirectory: resourcesOf(["/inst", "/unknown"]) }),
    () => ({ unavailable: [] }),
    () => { throw new Error("offline"); },
  ]) {
    const { m, item } = existingWorld();
    let confirmCalls: string[] = [];
    let checkCalls = 0;
    const { calls, client } = fake({
      update: () => { throw installationRejection("/inst"); },
      check: () => { checkCalls += 1; return handler(); },
    });
    const result = await m.run(
      client,
      request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/b", "/inst", "/other"] }),
      () => true,
      { confirmInstallationDirectory: async (path) => { confirmCalls.push(path); return true; } },
    );
    assert.strictEqual(result.error, "installationDirectory");
    assert.deepStrictEqual(confirmCalls, []);
    assert.strictEqual(checkCalls, 1);
    assert.strictEqual(calls.filter((call) => call.method === "workspaceUpdateEnvironment").length, 1);
  }
});

await test("更新环境：核对或确认期间其它窗口修改目录，旧草稿不得覆盖新列表", async () => {
  for (const phase of ["check", "confirm"]) {
    const { m, item } = existingWorld();
    const change = () => m.accept({ type: "environment", environment: e({
      resources: resourcesOf(["/a", "/peer"]), updatedAt: T(11),
    }) });
    let prompts = 0;
    const { calls, client } = fake({
      update: () => { throw installationRejection("/inst"); },
      check: () => {
        if (phase === "check") change();
        return { unavailable: [], insideInstallationDirectory: resourcesOf(["/inst"]) };
      },
    });
    const result = await m.run(
      client,
      request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/b", "/inst", "/other"] }),
      () => true,
      { confirmInstallationDirectory: async () => { prompts++; change(); return true; } },
    );
    assert.strictEqual(result.error, "stale");
    assert.strictEqual(prompts, phase === "check" ? 0 : 1);
    assert.strictEqual(calls.filter(call => call.method === "workspaceUpdateEnvironment").length, 1);
    assert.deepStrictEqual(m.items?.[0]?.folders, ["/a", "/peer"]);
  }
});

await test("更新环境：旧目录被报告 / 路径不一致 / 取消 / 断线 / 重试再失败都不误重试", async () => {
  // 报告的是已有目录（不是本次新增）：不询问也不重试。
  let confirmCalls: string[] = [];
  let { m, item } = existingWorld();
  let f = fake({ update: () => { throw installationRejection("/b"); } });
  let result = await m.run(
    f.client,
    request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/b", "/inst"] }),
    () => true,
    { confirmInstallationDirectory: async (path) => { confirmCalls.push(path); return true; } },
  );
  assert.strictEqual(result.error, "installationDirectory");
  assert.deepStrictEqual(confirmCalls, []);
  assert.strictEqual(f.calls.length, 1);

  // 用户取消：不重试。
  ({ m, item } = existingWorld());
  confirmCalls = [];
  f = fake({ update: () => { throw installationRejection("/inst"); } });
  result = await m.run(
    f.client,
    request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/b", "/inst"] }),
    () => true,
    { confirmInstallationDirectory: async (path) => { confirmCalls.push(path); return false; } },
  );
  assert.strictEqual(result.error, "installationDirectory");
  assert.deepStrictEqual(confirmCalls, ["/inst"]);
  assert.strictEqual(f.calls.length, 1);

  // 询问期间连接失效：stale，不重试。
  ({ m, item } = existingWorld());
  let connected = true;
  confirmCalls = [];
  f = fake({ update: () => { throw installationRejection("/inst"); } });
  result = await m.run(
    f.client,
    request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/b", "/inst"] }),
    () => connected,
    {
      confirmInstallationDirectory: async (path) => {
        confirmCalls.push(path);
        connected = false;
        return true;
      },
    },
  );
  assert.strictEqual(result.error, "stale");
  assert.deepStrictEqual(confirmCalls, ["/inst"]);
  assert.strictEqual(f.calls.length, 1);

  // 重试仍被同一错误拒绝：只询问一次、只重试一次。
  ({ m, item } = existingWorld());
  confirmCalls = [];
  f = fake({ update: () => { throw installationRejection("/inst"); } });
  result = await m.run(
    f.client,
    request({ kind: "save", base: item, title: "Alpha", folders: ["/a", "/b", "/inst"] }),
    () => true,
    { confirmInstallationDirectory: async (path) => { confirmCalls.push(path); return true; } },
  );
  assert.strictEqual(result.error, "installationDirectory");
  assert.deepStrictEqual(confirmCalls, ["/inst"]);
  assert.strictEqual(f.calls.length, 2);
});

await test("更新环境：先改名成功再遇安装目录拒绝，接受可完成，取消保持 partial", async () => {
  for (const accept of [true, false]) {
    const { m, item } = existingWorld();
    let confirmCalls: string[] = [];
    let envUpdated = false;
    const { calls, client } = fake({
      rename: (_id, title) => ({
        workspace: w({ title, updatedAt: T(11) }),
      }),
      update: (_id, resources, options) => {
        if (options?.acceptInstallationDirectory === true) {
          envUpdated = true;
          return { environment: e({ resources, updatedAt: T(12) }) };
        }
        throw installationRejection("/inst");
      },
    });
    const result = await m.run(
      client,
      request({ kind: "save", base: item, title: "Beta", folders: ["/a", "/b", "/inst"] }),
      () => true,
      {
        confirmInstallationDirectory: async (path) => {
          confirmCalls.push(path);
          return accept;
        },
      },
    );
    assert.deepStrictEqual(confirmCalls, ["/inst"]);
    assert.strictEqual(calls.filter((call) => call.method === "workspaceRename").length, 1);
    assert.strictEqual(calls.filter((call) => call.method === "workspaceUpdateEnvironment").length, accept ? 2 : 1);
    if (accept) {
      assert.strictEqual(result.error, undefined);
      assert.strictEqual(result.saved?.title, "Beta");
      assert.deepStrictEqual(result.saved?.folders, ["/a", "/b", "/inst"]);
      assert.strictEqual(envUpdated, true);
    } else {
      assert.strictEqual(result.error, "partial");
      assert.strictEqual(result.saved?.title, "Beta");
      assert.deepStrictEqual(result.saved?.folders, ["/a", "/b"]);
      assert.strictEqual(envUpdated, false);
    }
  }
});

// ---------- 4. WorkspaceAccess 原生警告接线 ----------

function setLocalRoots(paths: readonly string[]): void {
  vscode.workspace.workspaceFolders = paths.map((path, index) => ({
    uri: vscode.Uri.file(path),
    index,
    name: `root-${index}`,
  }));
  vscode.workspace.isTrusted = true;
}

await test("WorkspaceAccess：原生模态警告点选接受才重试，取消 / 断线不重试", async () => {
  const root = "/work/alpha";
  const inside = "/inst/data";
  setLocalRoots([root, inside]);

  const makeWorld = () => {
    const m = new WorkspaceManager();
    m.accept(baseline(
      [w({ workspaceId: "w1", defaultEnvironmentId: "e1", path: root, title: "Alpha" })],
      [e({ environmentId: "e1", resources: resourcesOf([root]) })],
    ));
    const item = m.items?.[0];
    assert.ok(item !== undefined);
    return { m, item };
  };

  // 接受：警告说明风险，重试带接受标志。
  {
    const { m, item } = makeWorld();
    const access = new WorkspaceAccess();
    const f = fake({
      update: (_id, resources, options) => {
        if (options?.acceptInstallationDirectory === true) {
          return { environment: e({ resources, updatedAt: T(11) }) };
        }
        throw installationRejection(inside);
      },
    });
    setWarningResponder((call) => chooseWarningItem(call, 0));
    const result = await access.run(
      request({ kind: "save", base: item, title: "Alpha", folders: [root, inside] }),
      m,
      f.client,
      true,
      () => true,
    );
    assert.strictEqual(result.error, undefined);
    assert.deepStrictEqual(result.saved?.folders, [root, inside]);
    assert.strictEqual(warningCalls.length, 1);
    assert.strictEqual(warningCalls[0]?.options?.modal, true);
    assert.match(warningCalls[0]?.message ?? "", /inside the DSH installation directory/);
    assert.ok((warningCalls[0]?.message ?? "").includes(inside));
    assert.match(warningCalls[0]?.options?.detail ?? "", /Updating DSH replaces the whole installation directory/);
    assert.strictEqual(warningCalls[0]?.items[0], "Add Anyway");
    assert.strictEqual(f.calls.length, 2);
    assert.deepStrictEqual(f.calls[1]?.options, { acceptInstallationDirectory: true });
  }

  // 取消：警告一次，不重试。
  {
    resetWarnings();
    const { m, item } = makeWorld();
    const access = new WorkspaceAccess();
    const f = fake({ update: () => { throw installationRejection(inside); } });
    const result = await access.run(
      request({ kind: "save", base: item, title: "Alpha", folders: [root, inside] }),
      m,
      f.client,
      true,
      () => true,
    );
    assert.strictEqual(result.error, "installationDirectory");
    assert.strictEqual(warningCalls.length, 1);
    assert.strictEqual(f.calls.length, 1);
  }

  // 询问期间连接 / 权限失效：saved 失效返回 stale，不重试。
  {
    resetWarnings();
    const { m, item } = makeWorld();
    const access = new WorkspaceAccess();
    const f = fake({ update: () => { throw installationRejection(inside); } });
    let current = true;
    setWarningResponder((call) => {
      current = false;
      return chooseWarningItem(call, 0);
    });
    const result = await access.run(
      request({ kind: "save", base: item, title: "Alpha", folders: [root, inside] }),
      m,
      f.client,
      true,
      () => current,
    );
    assert.strictEqual(result.error, "stale");
    assert.strictEqual(warningCalls.length, 1);
    assert.strictEqual(f.calls.length, 1);
  }

  // 管理新建路径同样经原生警告，接受后只重试 create 一次。
  {
    resetWarnings();
    const m = emptyWorld();
    const access = new WorkspaceAccess();
    const f = fake({
      create: (path, options) => {
        if (options?.acceptInstallationDirectory === true) {
          return {
            workspace: w({
              workspaceId: "w-new",
              defaultEnvironmentId: "e-new",
              path,
              title: "New",
              sessionIds: [],
              updatedAt: T(20),
            }),
            created: true,
          };
        }
        throw installationRejection(path);
      },
    });
    setWarningResponder((call) => chooseWarningItem(call, 0));
    const result = await access.run(
      request({ kind: "save", title: "New", folders: [inside] }),
      m,
      f.client,
      true,
      () => true,
    );
    assert.strictEqual(result.error, undefined);
    assert.strictEqual(result.saved?.workspaceId, "w-new");
    assert.deepStrictEqual(result.saved?.folders, [inside]);
    assert.strictEqual(warningCalls.length, 1);
    assert.strictEqual(f.calls.length, 2);
    assert.deepStrictEqual(f.calls[1]?.options, { acceptInstallationDirectory: true });
  }
});

// ---------- 5. Controller 注册路径 ----------

const fakeServer = () => ({
  externalUrl: undefined,
  commandConfigured: true,
  onHeartbeat() {},
  snapshot() {
    return { status: { info: undefined }, supervisorAlive: false };
  },
});
const fakeMemento = () => {
  const map = new Map<string, unknown>();
  return {
    get: (key: string, fallback?: unknown) => (map.has(key) ? map.get(key) : fallback),
    update: async (key: string, value: unknown) => {
      map.set(key, value);
    },
    keys: () => [...map.keys()],
  };
};

interface ControllerHarness {
  c: any;
  calls: { path: string; options?: { readonly acceptInstallationDirectory?: boolean } }[];
}

function makeController(options: {
  create: (path: string, opts?: { readonly acceptInstallationDirectory?: boolean }) => unknown | Promise<unknown>;
}): ControllerHarness {
  const calls: { path: string; options?: { readonly acceptInstallationDirectory?: boolean } }[] = [];
  const client = {
    async createWorkspace(path: string, opts?: { readonly acceptInstallationDirectory?: boolean }) {
      calls.push({ path, ...(opts === undefined ? {} : { options: opts }) });
      return options.create(path, opts);
    },
    async listSessions() {
      return { items: [] };
    },
    async createSession() {
      return { sessionId: "new-session" };
    },
    async settingsDescribe() {
      return { namespaces: [] };
    },
    async request() {
      return undefined;
    },
    followSession() {
      return { cancel() {} };
    },
    followJobs() {
      return { cancel() {} };
    },
    followControl() {
      return { cancel() {} };
    },
    openStream() {
      return { cancel() {} };
    },
  };
  const controller = new ChatController(
    fakeServer() as never,
    () => undefined,
    fakeMemento() as never,
    fakeMemento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const c = controller as any;
  c.subscribe(() => undefined);
  c.client = client;
  c.connection = "connected";
  c.workspaces = [];
  c.managedWorkspaces = () => [];
  c.log = () => undefined;
  return { c, calls };
}

await test("注册路径：用户显式动作经原生确认后才重试一次；取消 / 换连接 / 换客户端 / 换流不重试", async () => {
  const inside = "/inst/app";
  const target = { path: inside, key: inside.toLowerCase(), registered: true };

  // 接受：原生警告一次，重试带接受标志。
  {
    resetWarnings();
    const h = makeController({
      create: (path, opts) => {
        if (opts?.acceptInstallationDirectory === true) return { workspace: { workspaceId: "ws-inside" } };
        throw installationRejection(path);
      },
    });
    setWarningResponder((call) => chooseWarningItem(call, 0));
    const id = await h.c.ensureWorkspace(target, true);
    assert.strictEqual(id, "ws-inside");
    assert.strictEqual(warningCalls.length, 1);
    assert.strictEqual(warningCalls[0]?.options?.modal, true);
    assert.ok((warningCalls[0]?.message ?? "").includes(inside));
    assert.strictEqual(warningCalls[0]?.items[0], "Add Anyway");
    assert.deepStrictEqual(h.calls, [
      { path: inside },
      { path: inside, options: { acceptInstallationDirectory: true } },
    ]);
  }

  // 取消：不重试。
  {
    resetWarnings();
    const h = makeController({ create: (path) => { throw installationRejection(path); } });
    const id = await h.c.ensureWorkspace(target, true);
    assert.strictEqual(id, undefined);
    assert.strictEqual(warningCalls.length, 1);
    assert.strictEqual(h.calls.length, 1);
  }

  // 路径不一致 / 其它错误：不弹框、不重试。
  for (const error of [
    installationRejection("/elsewhere"),
    new DshApiError("workspace/invalid-path", "bad", { path: inside }),
  ]) {
    resetWarnings();
    setWarningResponder((call) => chooseWarningItem(call, 0));
    const h = makeController({ create: () => { throw error; } });
    const id = await h.c.ensureWorkspace(target, true);
    assert.strictEqual(id, undefined);
    assert.strictEqual(warningCalls.length, 0);
    assert.strictEqual(h.calls.length, 1);
  }

  // 重试再失败：只询问一次、只重试一次。
  {
    resetWarnings();
    setWarningResponder((call) => chooseWarningItem(call, 0));
    const h = makeController({ create: (path) => { throw installationRejection(path); } });
    const id = await h.c.ensureWorkspace(target, true);
    assert.strictEqual(id, undefined);
    assert.strictEqual(warningCalls.length, 1);
    assert.strictEqual(h.calls.length, 2);
    assert.deepStrictEqual(h.calls[1]?.options, { acceptInstallationDirectory: true });
  }

  // 询问期间断线 / 切换客户端 / 工作区流换代：不重试。
  for (const change of ["disconnect", "client", "stream"] as const) {
    resetWarnings();
    const h = makeController({ create: (path) => { throw installationRejection(path); } });
    setWarningResponder((call) => {
      if (change === "disconnect") h.c.connection = "disconnected";
      if (change === "client") h.c.client = {};
      if (change === "stream") h.c.workspaceGeneration += 1;
      return chooseWarningItem(call, 0);
    });
    const id = await h.c.ensureWorkspace(target, true);
    assert.strictEqual(id, undefined, change);
    assert.strictEqual(warningCalls.length, 1, change);
    assert.strictEqual(h.calls.length, 1, change);
  }

  // 后台自动路径（automaticBlank）不弹无关框、不重试，即便警告应答本可接受。
  {
    resetWarnings();
    setWarningResponder((call) => chooseWarningItem(call, 0));
    const h = makeController({ create: (path) => { throw installationRejection(path); } });
    const id = await h.c.ensureWorkspace(target, false);
    assert.strictEqual(id, undefined);
    assert.strictEqual(warningCalls.length, 0);
    assert.strictEqual(h.calls.length, 1);
  }
});

await test("注册路径：reuseOrCreateBlank 对用户动作允许询问、后台自动落壳不弹框", async () => {
  const inside = "/inst/app";
  const target = { path: inside, key: inside.toLowerCase(), registered: true };

  // 用户动作（automaticBlank=false）：即使取消也证明询问发生且只发一次 create。
  {
    resetWarnings();
    const h = makeController({ create: (path) => { throw installationRejection(path); } });
    const scope = await h.c.reuseOrCreateBlank("v1", target, false, undefined, false);
    assert.strictEqual(scope, undefined);
    assert.strictEqual(warningCalls.length, 1);
    assert.strictEqual(h.calls.length, 1);
  }

  // 后台自动落壳（automaticBlank=true）：不询问，即使警告应答可接受也不重试。
  {
    resetWarnings();
    setWarningResponder((call) => chooseWarningItem(call, 0));
    const h = makeController({ create: (path) => { throw installationRejection(path); } });
    const scope = await h.c.reuseOrCreateBlank("v1", target, false, undefined, true);
    assert.strictEqual(scope, undefined);
    assert.strictEqual(warningCalls.length, 0);
    assert.strictEqual(h.calls.length, 1);
  }
});

await test("并发注册：后台在飞时显式动作接管，明确拒绝只确认一次、不重复写入", async () => {
  const inside = "/inst/app";
  const target = { path: inside, key: inside.toLowerCase(), registered: true };
  const pendingRegistration = () => {
    resetWarnings();
    let reject!: (error: unknown) => void;
    const first = new Promise<never>((_, fail) => { reject = fail; });
    const h = makeController({
      create: (_path, opts) => opts?.acceptInstallationDirectory === true
        ? { workspace: { workspaceId: "ws-inside" } } : first,
    });
    return { ...h, refuse: () => reject(installationRejection(inside)) };
  };

  // 自动 + 显式、显式 + 显式都只发一次初始写入、一次确认、一次重试。
  for (const explicitFirst of [false, true]) {
    const h = pendingRegistration();
    setWarningResponder((call) => chooseWarningItem(call, 0));
    const one = h.c.ensureWorkspace(target, explicitFirst);
    const two = h.c.ensureWorkspace(target, true);
    assert.strictEqual(h.calls.length, 1);
    h.refuse();
    assert.deepStrictEqual(await Promise.all([one, two]), ["ws-inside", "ws-inside"]);
    assert.strictEqual(warningCalls.length, 1);
    assert.deepStrictEqual(h.calls, [
      { path: inside },
      { path: inside, options: { acceptInstallationDirectory: true } },
    ]);
  }

  // 后台自动路径单独在飞：明确拒绝也不弹框、不重试。
  {
    const h = pendingRegistration();
    setWarningResponder((call) => chooseWarningItem(call, 0));
    const automatic = h.c.ensureWorkspace(target, false);
    h.refuse();
    assert.strictEqual(await automatic, undefined);
    assert.strictEqual(warningCalls.length, 0);
    assert.strictEqual(h.calls.length, 1);
  }

  // 取消后不重试、不重问；确认期间才加入的显式动作也共用这一次取消结果。
  {
    const h = pendingRegistration();
    let late: Promise<string | undefined> | undefined;
    setWarningResponder(() => {
      late = h.c.ensureWorkspace(target, true);
      return undefined;
    });
    const automatic = h.c.ensureWorkspace(target, false);
    const explicit = h.c.ensureWorkspace(target, true);
    h.refuse();
    assert.strictEqual(await automatic, undefined);
    assert.strictEqual(await explicit, undefined);
    assert.ok(late, "确认期间加入的显式动作应已在飞");
    assert.strictEqual(await late, undefined);
    assert.strictEqual(warningCalls.length, 1, "取消只问一次，不因并发等待者重问");
    assert.strictEqual(h.calls.length, 1, "取消不重试");
  }

  // 新快照到达后，即使另有显式操作加入，也不能用旧确认授权。
  for (const change of ["stream", "client", "disconnect", "action", "snapshot"] as const) {
    const h = pendingRegistration();
    const action = h.c.beginViewAction("v1");
    setWarningResponder((call) => {
      if (change === "stream") h.c.workspaceGeneration += 1;
      if (change === "client") h.c.client = {};
      if (change === "disconnect") h.c.connection = "disconnected";
      if (change === "action") h.c.beginViewAction("v1");
      if (change === "snapshot") {
        h.c.sessionMembership.invalidate();
        void h.c.ensureWorkspace(target, true);
      }
      return chooseWarningItem(call, 0);
    });
    const pending = h.c.ensureWorkspace(target, true, action);
    h.refuse();
    assert.strictEqual(await pending, undefined, change);
    assert.strictEqual(warningCalls.length, 1, change);
    assert.strictEqual(h.calls.length, 1, `${change}：失效后不重试`);
  }
});

await test("并发落壳：后台自动落壳在飞时，用户显式新建不并进自动链，保留安装目录确认机会", async () => {
  const inside = "/inst/app";
  const previousFolders = vscode.workspace.workspaceFolders;
  vscode.workspace.workspaceFolders = [{ uri: vscode.Uri.file(inside), index: 0, name: "app" }];
  try {
    let releaseReject!: (error: unknown) => void;
    const first = new Promise<unknown>((_, reject) => { releaseReject = reject; });
    const h = makeController({
      create: (_path, opts) => {
        if (opts?.acceptInstallationDirectory === true) return { workspace: { workspaceId: "ws-inside" } };
        return first;
      },
    });
    h.c.bindView("v1");
    setWarningResponder(() => undefined);
    const automatic = h.c.ensureSession("v1", { start: false, askDir: false });
    const explicit = h.c.ensureSession("v1", { start: true, askDir: false });
    assert.strictEqual(h.calls.length, 1, "自动与显式共用一次同目录注册写入");
    releaseReject(installationRejection(inside));
    assert.strictEqual(await automatic, undefined);
    assert.strictEqual(await explicit, undefined);
    assert.strictEqual(warningCalls.length, 1, "用户显式新建保留确认机会，只问一次");
    assert.strictEqual(h.calls.length, 1, "取消后不重试");
  } finally {
    vscode.workspace.workspaceFolders = previousFolders;
  }
});

// ---------- 6. 双语与界面失败文案 ----------

await test("安装目录确认与失败提示均有中文译文，旧版失败映射不漂移", () => {
  const bundle = l10nZh as Record<string, string>;
  for (const source of [
    "Add “{0}” inside the DSH installation directory?",
    "Updating DSH replaces the whole installation directory, so files saved in this folder may be lost.",
    "Add Anyway",
  ]) {
    assert.ok(source in bundle, `l10n bundle 缺少：${source}`);
    assert.notStrictEqual(bundle[source], source, `译文不能与英文源串相同：${source}`);
  }
  assert.strictEqual(workspaceFailureTextKey("installationDirectory"), "workspaceErrInstallationDirectory");
  assert.strictEqual(workspaceFailureTextKey("failed"), "workspaceErrFailed");
  assert.strictEqual(workspaceFailureTextKey("partial"), "workspaceErrPartial");
});

console.log(`\n[workspaceInstallationDirectory] ${passed} 组离线断言通过`);
