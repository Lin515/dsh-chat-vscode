/**
 * 离线断言：历史分页端点的「新名优先 + 记住可用名」。
 *
 * 背景：DSH 0.3.0-rc.4 之后的 master 移除了 `session/page`，历史分页统一走
 * `session/events`（同一请求形状 `{address, throughSeq, beforeSeq, maxMessages}`，
 * 回包仍是 `{records, hasMore}`，另多一个 `cursor`）。官方升级说明明确 HTTP 客户端
 * 改发 `POST /api/session/events`。旧服务端（≤ 0.3.0-rc.4）两条路由都在；更早的
 * 版本只有 `session/page`。协议没有版本协商，新服务端对旧名只会回 HTTP 404 或
 * 网关错误信封——用户现场就是「加载更早的历史失败：session/page 失败：HTTP 404」。
 *
 * 本文件用本机 HTTP 服务模拟两代服务端，钉住以下行为：
 *
 * 1. 新服务端（只有 `session/events`）：只走新名，请求参数与地址形状原样；
 * 2. 旧服务端（只有 `session/page`）：先试新名，缺路由才回退旧名并记住；
 *    404 与 `gateway/invocation-unavailable` 两种表达都算「缺路由」；
 * 3. 传输失败（HTTP 500）不是代际证据：直接报错、不回退、记忆不变；
 * 4. 两端都缺：报错且不改记忆，端点恢复后能重新协商；
 * 5. 记住的旧名被服务端升级移除后：回退新名并记住，后续直接走新名。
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

type Absent = { http404: true } | { gatewayCode: string };
const HTTP_404: Absent = { http404: true };
const unavailable = (code = "gateway/invocation-unavailable"): Absent => ({ gatewayCode: code });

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

const PAGE = { records: [{ type: "event", event: { seq: 29 } }], hasMore: true, cursor: 42 };

// ---------- 1. 新服务端（只有 session/events）：只走新名，参数原样 ----------

await withServer(
  (method) => {
    if (method === "session/events") return PAGE;
    return HTTP_404;
  },
  async (client, calls) => {
    const first = await client.page("s1", 42, 30);
    assert.deepStrictEqual(first.records, PAGE.records);
    assert.strictEqual(first.hasMore, true);
    await client.page("s1", 42, 29, 20);
    await client.page("s1", 42, 28, 50, { parentSessionId: "p1", mode: "continuable" });
    assert.deepStrictEqual(
      calls.map((call) => call.method),
      ["session/events", "session/events", "session/events"],
      "新服务端上只走 session/events，永远不碰已移除的 session/page",
    );
    assert.deepStrictEqual(calls[0].args, {
      request: {
        address: { kind: "session", sessionId: "s1" },
        throughSeq: 42,
        beforeSeq: 30,
        maxMessages: 50,
      },
    });
    assert.deepStrictEqual(calls[1].args, {
      request: {
        address: { kind: "session", sessionId: "s1" },
        throughSeq: 42,
        beforeSeq: 29,
        maxMessages: 20,
      },
    });
    assert.deepStrictEqual(calls[2].args, {
      request: {
        address: { kind: "subagent", parentSessionId: "p1", childSessionId: "s1", mode: "continuable" },
        throughSeq: 42,
        beforeSeq: 28,
        maxMessages: 50,
      },
    }, "子代理地址原样保留，只是换了端点名");
  },
);
console.log("sessionHistory: 新服务端只走 session/events，参数与地址原样 ✓");

// ---------- 2. 旧服务端（只有 session/page）：404 或网关信封都回退并记住 ----------

await withServer(
  (method) => {
    if (method === "session/page") return PAGE;
    return HTTP_404;
  },
  async (client, calls) => {
    const first = await client.page("s1", 42, 30);
    assert.strictEqual(first.hasMore, true);
    await client.page("s1", 42, 29);
    assert.deepStrictEqual(
      calls.map((call) => call.method),
      ["session/events", "session/page", "session/page"],
      "旧服务端上首次先试新名再回退，第二次直接走记住的旧名",
    );
  },
);
console.log("sessionHistory: 旧服务端 404 → 回退 session/page 并记住 ✓");

await withServer(
  (method) => {
    if (method === "session/page") return PAGE;
    return unavailable();
  },
  async (client, calls) => {
    await client.page("s1", 42, 30);
    await client.page("s1", 42, 29);
    assert.deepStrictEqual(
      calls.map((call) => call.method),
      ["session/events", "session/page", "session/page"],
      "网关错误信封同样算缺路由，回退后记住旧名",
    );
  },
);
console.log("sessionHistory: 旧服务端网关信封 → 回退并记住 ✓");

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
    () => client.page("s1", 42, 30),
    /HTTP 500/,
    "HTTP 500 是「这次没拿到」，必须原样抛出而不是判成旧代",
  );
  assert.strictEqual(calls, 1, "传输失败后不该再试另一个端点名");
  client.dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}
console.log("sessionHistory: 传输失败不回退、不改代际记忆 ✓");

// ---------- 4. 两端都缺：报错且不改记忆，恢复后重新协商 ----------

{
  let eventsAvailable = false;
  await withServer(
    (method) => {
      if (eventsAvailable && method === "session/events") return PAGE;
      return HTTP_404;
    },
    async (client, calls) => {
      await assert.rejects(() => client.page("s1", 42, 30), /HTTP 404/);
      assert.deepStrictEqual(calls.map((call) => call.method), ["session/events", "session/page"]);
      eventsAvailable = true;
      await client.page("s1", 42, 29);
      await client.page("s1", 42, 28);
      assert.deepStrictEqual(calls.map((call) => call.method), [
        "session/events", "session/page",
        "session/events", "session/events",
      ], "两端都缺时不改优先级，端点出现后切回新名并记住");
    },
  );
}
console.log("sessionHistory: 两端都缺不改记忆，升级后切回新名 ✓");

// ---------- 5. 记住旧名后服务端升级：旧名被移除时切回新名并记住 ----------

{
  let upgraded = false;
  await withServer(
    (method) => {
      if (upgraded) return method === "session/events" ? PAGE : HTTP_404;
      if (method === "session/page") return PAGE;
      return HTTP_404;
    },
    async (client, calls) => {
      await client.page("s1", 42, 30);
      await client.page("s1", 42, 29);
      upgraded = true;
      await client.page("s1", 42, 28);
      await client.page("s1", 42, 27);
      assert.deepStrictEqual(calls.map((call) => call.method), [
        "session/events", "session/page",
        "session/page",
        "session/page", "session/events",
        "session/events",
      ], "旧名被服务端移除后回退新名并记住，后续直接走新名");
    },
  );
}
console.log("sessionHistory: 记住旧名后服务端升级 → 切回 session/events 并记住 ✓");

console.log("sessionHistoryRoute: all assertions passed");
