/**
 * 离线断言：端点换代时的「新名优先 + 记住可用名」。
 *
 * 背景（0.2.3-alpha.4 核对）：模型目录与原生桌面打开搬了命名空间——
 * `session/modelCatalog` → `models/catalog`，
 * `session/canOpenWorkspacePath` / `session/openWorkspacePath` →
 * `desktopFiles/canOpen` / `desktopFiles/open`。参数与回包同形，只是端点名变了，
 * 而协议没有版本协商：新服务端对旧名、旧服务端对新名都只会说「这条端点不在」。
 *
 * 未挂载端点最常表现为 HTTP 404，也可能以信封错误出现（`gateway/invocation-unavailable`
 * 等）——所以判据必须同时认这两种形态，不能只认 404。（用户现场：升级后模型列表空白，
 * 因为扩展只调旧名。）本文件用本机 HTTP 服务模拟两代服务端，钉住以下行为：
 *
 * 1. 新服务端上只走新名，不回退；
 * 2. 旧服务端上先试新名、缺路由才回退旧名，并**记住**旧名（第二次不再白试）——
 *    404 与 `gateway/invocation-unavailable` 两种表达都算「缺路由」；
 * 3. 传输失败（HTTP 500）**不是**代际证据：直接报错、不回退，记忆也不改；
 * 4. 桌面打开的两个端点共用一份代际记忆，`open` 的参数形状与 `canOpen` 的布尔结果照旧；
 * 5. 模型与桌面独立协商，两边都失败不改变优先级，服务升级后可切回新名。
 *
 * 运行：npm test（登记在 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DshClient } from "../src/dsh/client";

interface Recorded {
  method: string;
  args: unknown;
}

/**
 * undici（Node 的 fetch）拒绝把请求发到一份固定的「危险端口」名单上，而
 * `listen(0)` 偶尔正好分配到其中一个（实测撞过，报 `TypeError: fetch failed`，
 * cause 是 `bad port`）。这里只在拿到这类端口时重绑，测试本身不依赖固定端口。
 */
const BLOCKED_PORTS = new Set([
  2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

async function listenLoopback(server: ReturnType<typeof createServer>): Promise<number> {
  for (;;) {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    if (!BLOCKED_PORTS.has(port)) return port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** 「这条端点不在」的两种真实表达：网关不认端点时的 HTTP 404，与信封里的网关错误。 */
type Absent = { http404: true } | { gatewayCode: string };
const HTTP_404: Absent = { http404: true };
const unavailable = (code = "gateway/invocation-unavailable"): Absent => ({ gatewayCode: code });

/** 一条假服务端：按端点名查表回包；返回 `Absent` 表示「这个端点不在」。 */
type Handler = (method: string, args: unknown) => unknown | Absent;

function isAbsent(value: unknown): value is Absent {
  return typeof value === "object" && value !== null && ("http404" in value || "gatewayCode" in value);
}

async function withServer(
  handler: Handler,
  run: (client: DshClient, calls: Recorded[]) => Promise<void>,
): Promise<void> {
  const calls: Recorded[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const method = (req.url ?? "").replace(/^\/api\//, "");
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        rpcId: string;
        payload?: { args?: unknown };
      };
      const args = body.payload?.args;
      calls.push({ method, args });
      const value = handler(method, args);
      if (isAbsent(value) && "http404" in value) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
        return;
      }
      const envelope = isAbsent(value) && "gatewayCode" in value
        ? { ok: false, error: { code: value.gatewayCode, message: "no such endpoint", details: {} } }
        : { ok: true, value };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "server-response", rpcId: body.rpcId, result: envelope }));
    });
  });
  const port = await listenLoopback(server);
  const client = new DshClient(`http://127.0.0.1:${port}`, undefined, () => undefined);
  try {
    await run(client, calls);
  } finally {
    client.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// 目录补抓不是换代路由：在实际 HTTP 边界校验参数，不能只 mock sessionProjections。
await withServer(
  () => ({ kind: "sequenced", asOfSeq: 3, values: { subagentCatalog: [] } }),
  async (client, calls) => {
    const result = await client.sessionProjections("parent");
    assert.deepStrictEqual(calls, [{ method: "session/projections", args: { request: { sessionId: "parent" } } }]);
    assert.strictEqual(result?.asOfSeq, 3);
  },
);

const CATALOG = {
  default: { provider: "deepseek-official", model: "deepseek-v4.1-flash" },
  routableProviders: ["deepseek-official"],
  groups: [{ id: "deepseek-official", name: "DeepSeek API", models: [{ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash" }] }],
  failures: [],
};

// ---------- 1. 新服务端：只走新名，成功后记住它 ----------

await withServer(
  (method) => {
    if (method === "models/catalog") return CATALOG;
    return HTTP_404;
  },
  async (client, calls) => {
    const first = await client.modelCatalog();
    assert.deepStrictEqual(first.groups[0].id, "deepseek-official");
    await client.modelCatalog();
    assert.deepStrictEqual(
      calls.map((call) => call.method),
      ["models/catalog", "models/catalog"],
      "新服务端上两次都该走 models/catalog，且永远不碰旧名",
    );
    assert.deepStrictEqual(calls[0].args, {}, "模型目录端点零形参也要发空 args 对象");
  },
);
console.log("modelCatalog: 新服务端（models/catalog）直连、不回退 ✓");

// ---------- 2. 旧服务端：新名缺路由 → 回退旧名 → 记住旧名 ----------

await withServer(
  (method) => {
    if (method === "session/modelCatalog") return CATALOG;
    // 旧服务端上先试的新名以 HTTP 404 表达「没有这条端点」（未挂载端点最常见的形态）
    return HTTP_404;
  },
  async (client, calls) => {
    const first = await client.modelCatalog();
    assert.deepStrictEqual(first.groups[0].id, "deepseek-official");
    await client.modelCatalog();
    assert.deepStrictEqual(
      calls.map((call) => call.method),
      ["models/catalog", "session/modelCatalog", "session/modelCatalog"],
      "旧服务端上首次先试新名再回退，第二次直接走记住的旧名",
    );
  },
);
console.log("modelCatalog: 旧服务端（session/modelCatalog）回退并记住 ✓");

// ---------- 3. 传输失败不是代际证据：报错、不回退、记忆不变 ----------

{
  let calls = 0;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    calls++;
    req.on("data", () => undefined);
    req.on("end", () => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("boom");
    });
  });
  const port = await listenLoopback(server);
  const client = new DshClient(`http://127.0.0.1:${port}`, undefined, () => undefined);
  await assert.rejects(
    () => client.modelCatalog(),
    /HTTP 500/,
    "HTTP 500 是「这次没拿到」，必须原样抛出而不是判成旧代",
  );
  assert.strictEqual(calls, 1, "传输失败后不该再试另一个端点名");
  client.dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
console.log("modelCatalog: 传输失败不回退、不改代际记忆 ✓");

// ---------- 4. 桌面打开：两个端点共用代际记忆 ----------

await withServer(
  (method) => {
    if (method === "desktopFiles/canOpen") return true;
    if (method === "desktopFiles/open") return { opened: true };
    return HTTP_404;
  },
  async (client, calls) => {
    assert.strictEqual(await client.canOpenHostPath(), true);
    await client.openHostPath("C:\\work\\alpha\\a.ts");
    await client.openHostPath("C:\\work\\alpha", "reveal");
    assert.deepStrictEqual(
      calls.map((call) => call.method),
      ["desktopFiles/canOpen", "desktopFiles/open", "desktopFiles/open"],
      "新服务端上两个动作都走 desktopFiles",
    );
    assert.deepStrictEqual(calls[1].args, { request: { path: "C:\\work\\alpha\\a.ts" } }, "不带 action 时不加字段");
    assert.deepStrictEqual(calls[2].args, { request: { path: "C:\\work\\alpha", action: "reveal" } });
  },
);
console.log("desktopFiles: 新服务端上 canOpen / open 都走新名 ✓");

await withServer(
  (method) => {
    if (method === "session/canOpenWorkspacePath") return false;
    if (method === "session/openWorkspacePath") return { opened: true };
    // 另一条真实形态：端点未挂载时以网关错误信封表达同一结论
    return unavailable();
  },
  async (client, calls) => {
    // 旧服务端：canOpen 先试新名、回退后记住旧代；随后 open 直接用旧名
    assert.strictEqual(await client.canOpenHostPath(), false);
    await client.openHostPath("C:\\work\\beta", "reveal");
    assert.deepStrictEqual(
      calls.map((call) => call.method),
      ["desktopFiles/canOpen", "session/canOpenWorkspacePath", "session/openWorkspacePath"],
      "回退成功后 open 复用同一份代际记忆，不再先试新名",
    );
    assert.deepStrictEqual(calls[2].args, { request: { path: "C:\\work\\beta", action: "reveal" } });
  },
);
console.log("desktopFiles: 旧服务端回退旧名并共用记忆 ✓");

{
  let models: "legacy" | "missing" | "current" = "legacy";
  await withServer(
    (method) => {
      if (method === "desktopFiles/canOpen") return true;
      if (models === "legacy" && method === "session/modelCatalog") return CATALOG;
      if (models === "current" && method === "models/catalog") return CATALOG;
      return HTTP_404;
    },
    async (client, calls) => {
      await client.modelCatalog();
      assert.strictEqual(await client.canOpenHostPath(), true);
      models = "missing";
      await assert.rejects(() => client.modelCatalog(), /HTTP 404/);
      models = "current";
      await client.modelCatalog();
      await client.modelCatalog();
      assert.deepStrictEqual(calls.map(({ method }) => method), [
        "models/catalog", "session/modelCatalog",
        "desktopFiles/canOpen",
        "session/modelCatalog", "models/catalog",
        "session/modelCatalog", "models/catalog",
        "models/catalog",
      ]);
    },
  );
}
console.log("modelCatalog: 与桌面独立协商，两端缺失不改记忆，升级后切回新名 ✓");

console.log("modelCatalogRoute: all assertions passed");
