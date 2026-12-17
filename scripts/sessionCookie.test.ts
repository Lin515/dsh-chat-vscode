/**
 * 离线验证 DshClient 的会话 cookie 语义（外部服务器跨重启复用的基础）。
 *
 * 背景（见 scripts/cookieSurvivesRestart.ts 的实测）：
 *  - 启动令牌是 `randomBytes(32)`，每次 `dsh web` 启动都会刷新 → 存它没用；
 *  - cookie 的签名密钥在服务端凭据库里 → cookie 跨重启有效（默认 30 天）。
 *
 * 所以宿主应该存 cookie。这个测试锁定客户端侧的这些事：
 *  1. 带着 cookie 时 `authenticate()` **不做令牌交换**（不该再打 `/?token=`）；
 *  2. `sessionCookie` 只给 `name=value`，不含 `Max-Age/Path/HttpOnly` 等属性；
 *  3. cookie 被服务端拒绝时抛 `DshAuthError`（宿主据此回落到令牌输入）。
 *  4. `authenticate(signal?)` 支持外部取消：请求中取消立即中断且不写入 cookie，
 *     已取消的 signal 不发请求，未取消时正常认证，无 signal 时仍保留原 10 秒超时。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { createServer } from "node:http";
import { DshAuthError, DshClient, DshLoginUnavailableError } from "../src/dsh/client";

/** 记录服务器收到的请求，便于断言「有没有走令牌交换」。 */
interface Hit {
  pathname: string;
  token: string | undefined;
  cookie: string | undefined;
}

interface StubOptions {
  unavailableOnce?: boolean;
  /** 保留令牌交换响应直到客户端取消，用来观察取消是否真正传到传输层。 */
  holdExchange?: boolean;
  /** 根路径的令牌是否有效（决定换 cookie 是否成功）。 */
  acceptToken?: (token: string | undefined) => boolean;
  /** /api 请求是否接受（真实服务端只看 cookie）。 */
  acceptCookie?: (cookie: string | undefined) => boolean;
  /** 换 cookie 时是否真的下发 Set-Cookie。 */
  issueCookie?: boolean;
}

/** 给离线断言加一道超时闸，避免取消未生效时把整个测试进程一直挂着。 */
function within<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等待超时：${label}`)), timeoutMs);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function stub(options: StubOptions = {}) {
  const hits: Hit[] = [];
  const acceptToken = options.acceptToken ?? ((token) => token === "good");
  const acceptCookie = options.acceptCookie ?? ((cookie) => Boolean(cookie?.startsWith("dsh-auth-")));
  const issueCookie = options.issueCookie ?? true;
  let markStarted = () => {};
  let markAborted = () => {};
  const exchangeStarted = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const exchangeAborted = new Promise<void>((resolve) => {
    markAborted = resolve;
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const token = url.searchParams.get("token") ?? undefined;
    const cookie = req.headers.cookie as string | undefined;
    hits.push({ pathname: url.pathname, token, cookie });

    // 令牌交换：GET /?token=... → 303 + Set-Cookie
    if (url.pathname === "/") {
      if (options.holdExchange) {
        markStarted();
        res.on("close", () => {
          if (!res.writableEnded) markAborted();
        });
        return;
      }
      if (options.unavailableOnce && hits.length === 1) {
        res.writeHead(503, { "set-cookie": "dsh-auth-invalid=ignored" }).end();
        return;
      }
      if (!acceptToken(token)) {
        res.writeHead(401, { "content-type": "text/plain" });
        res.end("auth required");
        return;
      }
      const headers: Record<string, string> = { "content-type": "text/plain" };
      if (issueCookie) {
        headers["set-cookie"] =
          "dsh-auth-ABC123=sig.payload.value; Max-Age=2592000; Path=/; Expires=Wed, 01 Jan 2026 00:00:00 GMT; HttpOnly; SameSite=Strict";
      }
      res.writeHead(303, headers);
      res.end();
      return;
    }

    // /api/*：只认 cookie
    if (url.pathname.startsWith("/api/")) {
      if (!acceptCookie(cookie)) {
        res.writeHead(401, { "content-type": "text/plain" });
        res.end("auth required");
        return;
      }
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const sent = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { rpcId?: string };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            type: "server-response",
            rpcId: sent.rpcId,
            result: { ok: true, value: { items: [] } },
          }),
        );
      });
      return;
    }

    res.writeHead(404).end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    hits,
    exchangeStarted,
    exchangeAborted,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

// ---------- 1. 令牌交换：cookie 只留 name=value ----------
{
  const s = await stub();
  const client = new DshClient(s.baseUrl, "good", () => {});
  await client.authenticate();
  assert.strictEqual(
    client.sessionCookie,
    "dsh-auth-ABC123=sig.payload.value",
    "只能留 name=value，不能带 Max-Age/Path/HttpOnly（否则放进 Cookie 头会不合规）",
  );
  await client.listSessions();
  client.dispose();
  await s.close();
  console.log("sessionCookie: 令牌交换后只留 name=value ✓");
}

// ---------- 1b. 传入未取消的 signal：认证仍正常完成 ----------
{
  const s = await stub();
  const client = new DshClient(s.baseUrl, "good", () => {});
  const controller = new AbortController();
  try {
    await client.authenticate(controller.signal);
    assert.strictEqual(
      client.sessionCookie,
      "dsh-auth-ABC123=sig.payload.value",
      "未取消的外部 signal 不应改变正常令牌交换",
    );
  } finally {
    client.dispose();
    await s.close();
  }
  console.log("sessionCookie: 带未取消 signal 正常完成令牌交换 ✓");
}

// ---------- 2. 带 cookie 时不做令牌交换 ----------
{
  const s = await stub({ acceptToken: () => false }); // 令牌一律拒绝
  const client = new DshClient(s.baseUrl, undefined, () => {});
  client.useSessionCookie("dsh-auth-ABC123=reused");
  await client.authenticate();
  await client.listSessions();
  client.dispose();

  const exchanged = s.hits.some((hit) => hit.pathname === "/");
  assert.strictEqual(exchanged, false, "已有 cookie 时不该再打 /?token= 做交换");
  const apiHit = s.hits.find((hit) => hit.pathname.startsWith("/api/"));
  assert.strictEqual(apiHit?.cookie, "dsh-auth-ABC123=reused", "/api 请求要带上复用的 cookie");
  await s.close();
  console.log("sessionCookie: 复用 cookie 时跳过令牌交换 ✓");
}

// ---------- 3. cookie 被拒 → DshAuthError（宿主据此回落） ----------
{
  const s = await stub({ acceptCookie: () => false });
  const client = new DshClient(s.baseUrl, undefined, () => {});
  client.useSessionCookie("dsh-auth-ABC123=stale");
  await assert.rejects(() => client.listSessions(), (error: unknown) => error instanceof DshAuthError);
  client.dispose();
  await s.close();
  console.log("sessionCookie: cookie 失效 → DshAuthError ✓");
}

// ---------- 4. 令牌被拒 → DshAuthError ----------
{
  const s = await stub({ acceptToken: () => false });
  const client = new DshClient(s.baseUrl, "bad", () => {});
  await assert.rejects(() => client.authenticate(), (error: unknown) => error instanceof DshAuthError);
  client.dispose();
  await s.close();
  console.log("sessionCookie: 令牌被拒 → DshAuthError ✓");
}

// ---------- 5. 无认证服务器：不带令牌也放行，且不产生 cookie ----------
{
  const s = await stub({ acceptCookie: () => true, issueCookie: false });
  const client = new DshClient(s.baseUrl, undefined, () => {});
  await client.authenticate();
  assert.strictEqual(client.sessionCookie, "", "无认证服务器不该产生 cookie（宿主也就不会存）");
  await client.listSessions();
  client.dispose();
  await s.close();
  console.log("sessionCookie: 无认证服务器不产生 cookie ✓");
}

// 登录账本暂不可用：不接受错误页 cookie，也不把令牌当作无效。
{
  const s = await stub({ unavailableOnce: true });
  const logs: string[] = [];
  const client = new DshClient(s.baseUrl, "good", (line) => logs.push(line));
  try {
    await assert.rejects(client.authenticate(), DshLoginUnavailableError);
    assert.strictEqual(client.sessionCookie, "");
    assert.ok(!logs.some((line) => line.includes("已取得")));
    await client.authenticate();
    await client.listSessions();
    assert.deepStrictEqual(s.hits.slice(0, 2).map((hit) => hit.token), ["good", "good"]);
  } finally {
    client.dispose();
    await s.close();
  }
}

// ---------- 6. 认证请求中外部取消：立即中断、不写 cookie、不误报成功 ----------
{
  const s = await stub({ holdExchange: true });
  const logs: string[] = [];
  const client = new DshClient(s.baseUrl, "good", (line) => logs.push(line));
  const controller = new AbortController();
  try {
    const auth = client.authenticate(controller.signal);
    const authRejected = assert.rejects(auth, (error: unknown) => {
      assert.strictEqual(error, controller.signal.reason, "取消应沿用 signal.reason");
      assert.strictEqual((error as { name?: unknown }).name, "AbortError");
      return true;
    });
    await within(s.exchangeStarted, 2_000, "令牌交换请求到达本地 stub");
    controller.abort();
    await within(authRejected, 2_000, "请求中取消后 authenticate 立即拒绝");
    await within(s.exchangeAborted, 2_000, "服务端观察到取消关闭了令牌交换连接");
    assert.strictEqual(client.sessionCookie, "", "被取消的交换不得写入会话 cookie");
    assert.ok(
      !logs.some((line) => line.includes("已取得")),
      "被取消的交换不得记录认证成功",
    );
  } finally {
    client.dispose();
    await s.close();
  }
  console.log("sessionCookie: 请求中取消立即中断且不写入 cookie ✓");
}

// ---------- 7. 已取消的 signal：不发起令牌交换 ----------
{
  const s = await stub();
  const logs: string[] = [];
  const client = new DshClient(s.baseUrl, "good", (line) => logs.push(line));
  const controller = new AbortController();
  const reason = new Error("重启时已取消旧认证");
  controller.abort(reason);
  try {
    await within(
      assert.rejects(client.authenticate(controller.signal), (error: unknown) => error === reason),
      2_000,
      "已取消的 signal 使 authenticate 直接拒绝",
    );
    assert.strictEqual(s.hits.length, 0, "已取消的认证不得发出令牌交换请求");
    assert.strictEqual(client.sessionCookie, "", "已取消的认证不得写入会话 cookie");
    assert.ok(
      !logs.some((line) => line.includes("已取得")),
      "已取消的认证不得记录认证成功",
    );
  } finally {
    client.dispose();
    await s.close();
  }
  console.log("sessionCookie: 已取消的 signal 不发起请求 ✓");
}

// ---------- 8. 无 signal 与带 signal 两种调用都保留原 10 秒超时 ----------
// 离线测试桩接管 AbortSignal.timeout 的触发时机：记录传入的 10_000 毫秒，并验证
// deadline 到期会经传输层取消 fetch；无需在每次离线测试里等待真实的 10 秒墙钟。
for (const withExternalSignal of [false, true]) {
  const s = await stub({ holdExchange: true });
  const timeoutApi = AbortSignal as unknown as { timeout: (delay: number) => AbortSignal };
  const originalTimeout = timeoutApi.timeout;
  const deadline = new AbortController();
  const external = new AbortController();
  let timeoutDelay: number | undefined;
  const logs: string[] = [];
  const client = new DshClient(s.baseUrl, "good", (line) => logs.push(line));
  try {
    timeoutApi.timeout = (delay) => {
      timeoutDelay = delay;
      return deadline.signal;
    };
    const auth = client.authenticate(withExternalSignal ? external.signal : undefined);
    const authRejected = assert.rejects(auth, (error: unknown) => {
      assert.strictEqual(error, deadline.signal.reason, "超时应沿用 deadline signal 的原因");
      assert.strictEqual((error as { name?: unknown }).name, "TimeoutError");
      return true;
    });
    await within(s.exchangeStarted, 2_000, "令牌交换请求到达本地 stub");
    assert.strictEqual(timeoutDelay, 10_000, "认证请求必须仍带 10 秒超时");
    deadline.abort(new DOMException("认证超时（离线替换了 deadline 触发时刻）", "TimeoutError"));
    await within(authRejected, 2_000, "deadline 到期后 authenticate 立即拒绝");
    await within(s.exchangeAborted, 2_000, "服务端观察到超时关闭了令牌交换连接");
    assert.strictEqual(client.sessionCookie, "", "超时的交换不得写入会话 cookie");
    assert.ok(
      !logs.some((line) => line.includes("已取得")),
      "超时的交换不得记录认证成功",
    );
  } finally {
    timeoutApi.timeout = originalTimeout;
    client.dispose();
    await s.close();
  }
}
console.log("sessionCookie: 无 signal 与带 signal 均保留 10 秒超时 ✓");

console.log("\nsessionCookie: all assertions passed");
