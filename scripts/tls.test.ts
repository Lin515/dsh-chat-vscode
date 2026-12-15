/**
 * 离线验证 Issue #8 的真实 TLS 链路（不连接真实 DSH、不发模型消息、不读本机会话）。
 *
 * 每个场景都用 `tlsTestCerts.ts` 现场生成的临时 CA / 服务器证书起本地 HTTPS / WSS：
 *  - `DshTransport.probe()`：HTTP 200 / 401 / 403 为 true；连接拒绝为 false；
 *    不受信、主机名不匹配、过期等证书异常抛 `DshTlsError`（缺失 / 损坏 CA 文件为 caFile）。
 *  - `asTlsError()`：从 fetch 包装错误、原始 TLS 错误与嵌套 cause 中取回 DshTlsError，
 *    非 TLS 错误返回 undefined（即使业务 message 含 invalid certificate），已分类的 DshTlsError 原样返回。
 *  - `DshClient` 第 4 个参数 caFile：token 换 cookie、会话列表 RPC、读文件、上传都用同一 CA；
 *    带着换来的 cookie 的新客户端跳过令牌交换；不带 CA 的请求按证书错误失败；
 *    getJson 成功；workspaceFiles/readBytes 的真实 multipart 响应经自定义 CA 的
 *    undici Response.formData() 解出附件并回填字节（binaryRpc 的 Blob 检查兼容）。
 *  - HTTPS 跨源 307 重定向不把 RPC / 上传内容转发到第二个 origin。
 *  - 配 CA 的明文 HTTP：只向同一 origin 发送，默认拒绝重定向，manual 与字节同源 302 保留；
 *    307/308 不跨源转发 RPC / 上传，不读 CA 文件；未配 CA 的 HTTP 保持原路径，HTTPS 不降级。
 *  - WSS：受信 CA 下 `connect()` 能连上并完成 open/item 帧往返；证书失败时
 *    `onDidChangeState("disconnected", DshTlsError)` 且自动停止重连（观察窗口内无新状态、无新连接）。
 *
 * 运行：npm test（登记在 esbuild.scripts.mjs 的 entries）。
 */
import assert from "node:assert";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { Buffer } from "node:buffer";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { DshApiError, DshAuthError, DshClient } from "../src/dsh/client";
import { DshTlsError, DshTransport, asTlsError } from "../src/dsh/transport";
import { createTestPki, issueTestServerCert, type TestPki } from "./tlsTestCerts";

const COOKIE = "dsh-auth-test=sig";
const TOKEN = "launch-token-for-offline-test";

async function waitFor(predicate: () => boolean, timeoutMs: number, label: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await delay(10);
  }
}

function listen(server: HttpServer | HttpsServer): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
}

async function closeServer(server: HttpServer | HttpsServer): Promise<void> {
  if (!server.listening) return;
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

/** 极简 HTTPS 服务器：可以按状态码应答，用于 probe 的分类覆盖。 */
async function statusServer(pki: TestPki, status: number): Promise<{ baseUrl: string; close(): Promise<void> }> {
  const server = createHttpsServer({ cert: pki.serverCertPem, key: pki.serverKeyPem }, (_req, res) => {
    res.writeHead(status, { "content-type": "text/plain" });
    res.end("status");
  });
  server.on("tlsClientError", () => undefined);
  const port = await listen(server);
  return { baseUrl: `https://127.0.0.1:${port}`, close: () => closeServer(server) };
}

/** 用于“服务端证书反例”的 HTTPS 服务器：证书 / 密钥由调用方给定。 */
async function certServer(certPem: string, keyPem: string): Promise<{ baseUrl: string; close(): Promise<void> }> {
  const server = createHttpsServer({ cert: certPem, key: keyPem }, (_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  // 证书被拒时客户端会中止握手，这里吞掉服务端的 tlsClientError 噪声即可。
  server.on("tlsClientError", () => undefined);
  const port = await listen(server);
  return { baseUrl: `https://127.0.0.1:${port}`, close: () => closeServer(server) };
}

/** 等一个 DshTransport TLS 异常并断言 reason。 */
async function expectProbeTlsError(
  label: string,
  baseUrl: string,
  caFile: string | undefined,
  reason: DshTlsError["reason"],
): Promise<void> {
  let transport: DshTransport | undefined;
  try {
    transport = new DshTransport(baseUrl, caFile);
    await assert.rejects(
      () => transport!.probe(),
      (error: unknown) => {
        assert.ok(error instanceof DshTlsError, `${label}：应抛 DshTlsError，得到 ${String(error)}`);
        assert.strictEqual(error.reason, reason, `${label}：reason 应为 ${reason}`);
        assert.strictEqual(asTlsError(error), error, `${label}：asTlsError 应原样识别 DshTlsError`);
        return true;
      },
      `${label}：probe() 应被拒绝`,
    );
  } catch (error) {
    // 构造阶段就发现 CA 文件问题也属于合法接口（caFile 类）。
    if (error instanceof DshTlsError) {
      assert.strictEqual(error.reason, reason, `${label}：构造阶段 reason 应为 ${reason}`);
      return;
    }
    throw error;
  } finally {
    transport?.dispose();
  }
}

/** 等一个客户端请求的 TLS 异常：用 asTlsError 分类，不要求客户端包装成同一异常类型。 */
async function expectClientTlsError(label: string, promise: Promise<unknown>, reason: DshTlsError["reason"]): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    const tlsError = asTlsError(error);
    assert.ok(tlsError, `${label}：asTlsError 应识别该错误，实际 ${String(error)}`);
    assert.strictEqual(tlsError.reason, reason, `${label}：reason 应为 ${reason}`);
    return true;
  }, `${label}：应被拒绝`);
}

// =====================================================================
// 一、纯本地 HTTP 的 probe 基线（非 TLS；确认原来的可达性语义没变）
// =====================================================================
{
  const hits: string[] = [];
  const server = createHttpServer((req, res) => {
    hits.push(req.url ?? "");
    if (req.url === "/redirect") res.writeHead(302, { location: "/after-redirect" }).end();
    else if (req.url === "/forbidden") res.writeHead(403).end();
    else res.writeHead(200).end("ok");
  });
  const port = await listen(server);
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    for (const [path, expected] of [["/", true], ["/forbidden", true]] as const) {
      const transport = new DshTransport(`${baseUrl}${path === "/" ? "" : path}`);
      try {
        assert.strictEqual(await transport.probe(), expected, `HTTP probe ${path} 应为 ${expected}`);
      } finally {
        transport.dispose();
      }
    }
    // 未配 CA 的 HTTP（桌面端）保持全局 fetch 的原有行为：默认重定向仍由它跟随。
    const desktop = new DshTransport(baseUrl);
    try {
      const response = await desktop.fetch(`${baseUrl}/redirect`);
      assert.strictEqual(response.status, 200, "未配 CA 的 HTTP 默认应继续跟随重定向");
      assert.strictEqual(await response.text(), "ok");
    } finally {
      desktop.dispose();
    }
    // 用 https:// 访问明文 HTTP 服务：协议不匹配是 TLS/证书类错误，归 invalid，
    // 不能当作“不可达”返回 false（否则上层会静默回落/重试网络）。
    await expectProbeTlsError("https 访问明文 HTTP 服务（协议不匹配）", `https://127.0.0.1:${port}`, undefined, "invalid");
  } finally {
    await closeServer(server);
  }
  // 关掉的端口：probe 必须把网络错误归为 false（不是抛异常）。
  const closed = new DshTransport(baseUrl);
  try {
    assert.strictEqual(await closed.probe(), false, "已关闭端口 probe 应为 false");
  } finally {
    closed.dispose();
  }
  console.log("tls: HTTP probe 基线（200/403 true、连接拒绝 false）✓");
}

// =====================================================================
// 二、真实 HTTPS 的 probe：受信 / 拒绝 / 网络失败 / 证书异常
// =====================================================================
const pki = createTestPki();
try {
  // 2.1 任意 HTTP 响应（200 / 401 / 403 / 404）都算可达（包括带 token 的根路径 401 场景）。
  for (const status of [200, 401, 403, 404]) {
    const s = await statusServer(pki, status);
    try {
      const transport = new DshTransport(s.baseUrl, pki.caFile);
      try {
        assert.strictEqual(await transport.probe(), true, `HTTPS ${status} 的 probe 应为 true`);
      } finally {
        transport.dispose();
      }
    } finally {
      await s.close();
    }
  }

  // 2.2 启用自定义 CA 的 HTTPS 传输不接受同主机明文 URL（不降级）。
  {
    const s = await statusServer(pki, 200);
    const transport = new DshTransport(s.baseUrl, pki.caFile);
    try {
      const plainBase = s.baseUrl.replace(/^https:/, "http:");
      await assert.rejects(
        () => transport.fetch(`${plainBase}/downgrade`),
        /outside the DSH backend origin/,
        "HTTPS 传输不应接受明文 HTTP 请求",
      );
      await assert.rejects(
        () => transport.fetch(new URL(`${plainBase}/downgrade`), { redirect: "manual" }),
        /outside the DSH backend origin/,
        "显式 manual 也不应让 HTTPS 传输降级",
      );
    } finally {
      transport.dispose();
      await s.close();
    }
  }

  // 2.3 缺少 / 损坏 CA 文件、误填不具 CA 属性的叶证书统一是 caFile。
  const fs = await import("node:fs");
  const leafAsCaFile = `${pki.directory}/leaf-as-ca.pem`;
  fs.writeFileSync(leafAsCaFile, issueTestServerCert(pki.authority).certPem, "utf8");
  {
    const missing = `${pki.directory}/missing-ca.pem`;
    const corrupt = `${pki.directory}/corrupt-ca.pem`;
    fs.writeFileSync(corrupt, "not a pem certificate\n", "utf8");
    for (const [label, caFile] of [
      ["CA 文件不存在", missing],
      ["CA 文件内容不是 PEM", corrupt],
      ["CA 文件是 CA:FALSE 的服务器叶证书", leafAsCaFile],
    ] as const) {
      const s = await statusServer(pki, 200);
      try {
        await expectProbeTlsError(label, s.baseUrl, caFile, "caFile");
      } finally {
        await s.close();
      }
    }
  }

  // 2.4 不受信：不传 CA（系统信任库没有临时 CA）与传另一份无关 CA 都是 untrusted。
  {
    const s = await statusServer(pki, 200);
    try {
      await expectProbeTlsError("无 CA", s.baseUrl, undefined, "untrusted");
      await expectProbeTlsError("无关 CA", s.baseUrl, pki.otherCaFile, "untrusted");
      // 对照：同一端口带上正确 CA 必须成功。
      const ok = new DshTransport(s.baseUrl, pki.caFile);
      try {
        assert.strictEqual(await ok.probe(), true, "正确 CA 应成功");
      } finally {
        ok.dispose();
      }
    } finally {
      await s.close();
    }
  }

  // 2.5 主机名不匹配（证书 SAN 只有 wrong.example，连接的是 127.0.0.1）。
  {
    const leaf = issueTestServerCert(pki.authority, { dnsNames: ["wrong.example"] });
    const s = await certServer(leaf.certPem, leaf.keyPem);
    try {
      await expectProbeTlsError("主机名不匹配", s.baseUrl, pki.caFile, "hostname");
    } finally {
      await s.close();
    }
  }

  // 2.6 证书过期（由同一临时 CA 签发，但有效期已过）。
  {
    const leaf = issueTestServerCert(pki.authority, {
      validFrom: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
      validTo: new Date(Date.now() - 24 * 60 * 60 * 1000),
    });
    const s = await certServer(leaf.certPem, leaf.keyPem);
    try {
      await expectProbeTlsError("证书过期", s.baseUrl, pki.caFile, "expired");
    } finally {
      await s.close();
    }
  }

  // 2.7 服务器证书由不受信 CA 签发，但客户端用另一份 CA 时同样是 untrusted。
  //     （两份 CA 的 subject 不同，否则 OpenSSL 会把它归为签名校验失败而不是“找不到受信签发者”。）
  {
    const leaf = issueTestServerCert(pki.otherAuthority);
    const s = await certServer(leaf.certPem, leaf.keyPem);
    try {
      await expectProbeTlsError("无关 CA 签发的服务端证书", s.baseUrl, pki.caFile, "untrusted");
    } finally {
      await s.close();
    }
  }

  console.log("tls: HTTPS probe（200/401/403、CA 文件、untrusted、hostname、expired）✓");

  // ===================================================================
  // 三、asTlsError 的错误形状
  // ===================================================================
  {
    assert.strictEqual(asTlsError(new Error("普通错误")), undefined, "普通 Error 不是 TLS 错误");
    assert.strictEqual(asTlsError("ordinary network failure"), undefined, "普通字符串不是 TLS 错误");
    assert.strictEqual(asTlsError(undefined), undefined, "undefined 不是 TLS 错误");
    assert.strictEqual(asTlsError({ code: "ENOTFOUND" }), undefined, "DNS 错误不是 TLS 错误");

    const own = new DshTlsError("expired");
    assert.strictEqual(asTlsError(own), own, "已分类的 DshTlsError 原样返回");
    assert.strictEqual(own.reason, "expired");
    assert.ok(own instanceof Error, "DshTlsError 应继承 Error");

    const rawExpired = Object.assign(new Error("certificate has expired"), { code: "CERT_HAS_EXPIRED" });
    assert.strictEqual(asTlsError(rawExpired)?.reason, "expired", "原始 CERT_HAS_EXPIRED 归为 expired");

    const rawAltName = Object.assign(new Error("altname mismatch"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" });
    assert.strictEqual(asTlsError(rawAltName)?.reason, "hostname", "ERR_TLS_CERT_ALTNAME_INVALID 归为 hostname");

    const rawUntrusted = Object.assign(new Error("self signed"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
    assert.strictEqual(asTlsError(rawUntrusted)?.reason, "untrusted", "自签不受信归为 untrusted");

    const rawInvalid = Object.assign(new Error("certificate signature failure"), { code: "CERT_SIGNATURE_FAILURE" });
    assert.strictEqual(asTlsError(rawInvalid)?.reason, "invalid", "证书签名校验失败归为 invalid");

    for (const code of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      assert.strictEqual(
        asTlsError(Object.assign(new Error("prototype key"), { code })),
        undefined,
        `Error.code=${code} 是对象原型键，不应被当作 TLS 错误码`,
      );
    }

    // 协议/版本不匹配与未逐条登记的 OpenSSL X509 校验失败都归 invalid；
    // 普通连接重置与超时属于网络错误，不得误判为 TLS。
    const wrongVersion = Object.assign(new Error("wrong version number"), { code: "ERR_SSL_WRONG_VERSION_NUMBER" });
    assert.strictEqual(asTlsError(wrongVersion)?.reason, "invalid", "ERR_SSL_WRONG_VERSION_NUMBER 归为 invalid");
    const weakCa = Object.assign(new Error("CA signature digest algorithm too weak"), {
      code: "ERR_OSSL_X509_V_ERR_CA_MD_TOO_WEAK",
    });
    assert.strictEqual(asTlsError(weakCa)?.reason, "invalid", "未单列的 ERR_OSSL_X509_V_ERR_* 归为 invalid");
    for (const code of ["ECONNRESET", "ETIMEDOUT"]) {
      assert.strictEqual(
        asTlsError(Object.assign(new Error(code), { code })),
        undefined,
        `普通网络错误 ${code} 不应被当作 TLS 错误`,
      );
    }

    const wrapped = new TypeError("fetch failed", {
      cause: Object.assign(new Error("unable to verify the first certificate"), {
        code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      }),
    });
    assert.strictEqual(asTlsError(wrapped)?.reason, "untrusted", "fetch 的 cause 链要能取到 TLS 错误");

    // 普通业务错误的信息里出现 TLS/certificate 字样，不等于 TLS 层证书失败。
    assert.strictEqual(
      asTlsError(new Error("invalid certificate")),
      undefined,
      "普通 Error 的 message 含 invalid certificate 不应被当作 TLS 错误",
    );
    const apiError = new DshApiError("gateway/internal", "invalid certificate", undefined);
    assert.strictEqual(asTlsError(apiError), undefined, "业务 DshApiError 不应被当作 TLS 错误");
    const authError = new DshAuthError("untrusted certificate mentioned in message");
    assert.strictEqual(asTlsError(authError), undefined, "业务 DshAuthError 不应被当作 TLS 错误");

    // 分类函数的返回值应是 DshTlsError；对已知 reason 的枚举完整性做编译期检查。
    const reasons: DshTlsError["reason"][] = ["caFile", "untrusted", "hostname", "expired", "invalid"];
    assert.strictEqual(new Set(reasons).size, 5);
  }
  console.log("tls: asTlsError 错误形状与分类 ✓");

  // ===================================================================
  // 四、真实 HTTPS + WSS 的 DshClient
  // ===================================================================
  interface Hit {
    method: string;
    pathname: string;
    token: string | null;
    cookie: string | undefined;
    body?: Buffer;
  }

  const hits: Hit[] = [];
  const upgrades: { url: string; cookie: string | undefined }[] = [];
  /** 跨源重定向的落点：收到任何请求都算内容被转发出去了。 */
  const trapHits: { method: string; url: string; cookie: string | undefined; body: Buffer }[] = [];
  const REDIRECT_UPLOAD = "redirect-me.bin";
  let trapBase = "";
  const wss = new WebSocketServer({ noServer: true });
  const uploaded = Buffer.from([0, 1, 2, 3, 250, 251, 252, 253, 254, 255]);
  const fileBytes = Buffer.from("file-content-bytes");
  const rpcData = Buffer.from([9, 8, 7, 6, 5, 4, 3]);
  const jsonValue = { status: "ok", nested: { items: [] } };
  const server = createHttpsServer({ cert: pki.serverCertPem, key: pki.serverKeyPem }, (req, res) => {
    const url = new URL(req.url ?? "/", "https://127.0.0.1");
    const cookie = req.headers.cookie;
    const record: Hit = {
      method: req.method ?? "GET",
      pathname: url.pathname,
      token: url.searchParams.get("token"),
      cookie,
    };
    hits.push(record);

    if (req.method === "GET" && url.pathname === "/") {
      if (record.token !== TOKEN) {
        res.writeHead(401, { "content-type": "text/plain" }).end("auth required");
        return;
      }
      res.writeHead(303, {
        "content-type": "text/plain",
        "set-cookie": `${COOKIE}; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict`,
      });
      res.end();
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/file") {
      if (cookie !== COOKIE) {
        res.writeHead(401).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(fileBytes);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/state") {
      if (cookie !== COOKIE) {
        res.writeHead(401).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(jsonValue));
      return;
    }

    // 307 保留方法与请求体：若客户端自动跟随跨源重定向，RPC/上传内容会原样到达 trapBase。
    if (
      req.method === "POST" &&
      (url.pathname === "/api/session/redirect-rpc" ||
        (url.pathname === "/api/session/uploadFileBinary" && url.searchParams.get("name") === REDIRECT_UPLOAD))
    ) {
      req.resume();
      req.on("end", () => {
        res.writeHead(307, {
          "content-type": "text/plain",
          location: `${trapBase}${url.pathname === "/api/session/redirect-rpc" ? "/capture-rpc" : "/capture-upload"}`,
        });
        res.end("redirect");
      });
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/session/uploadFileBinary") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        record.body = Buffer.concat(chunks);
        if (cookie !== COOKIE) {
          res.writeHead(401).end();
          return;
        }
        const name = url.searchParams.get("name") ?? "unnamed";
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            value: {
              receiptId: "receipt-1",
              file: { attachmentId: "att-1", name, bytes: record.body.length },
            },
          }),
        );
      });
      return;
    }

    // 二进制一元 RPC（workspaceFiles/readBytes）：metadata 带 null 占位，字节在 codec=bytes 的附件里。
    // 响应由全局 FormData 编码成真正的 multipart/form-data；解码要经过自定义 CA 的 undici Response.formData()。
    if (req.method === "POST" && url.pathname === "/api/workspaceFiles/readBytes") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        record.body = Buffer.concat(chunks);
        if (cookie !== COOKIE) {
          res.writeHead(401).end();
          return;
        }
        const sent = JSON.parse(record.body.toString("utf8")) as { rpcId?: string };
        const form = new FormData();
        form.append(
          "metadata",
          JSON.stringify({
            type: "server-response",
            rpcId: sent.rpcId,
            result: {
              ok: true,
              value: {
                absolutePath: "/w/a.bin",
                version: "v1",
                bytes: rpcData.length,
                offset: 0,
                data: null,
                eof: true,
              },
            },
            attachments: [{ codec: "bytes", part: "bytes-0", path: ["data"] }],
          }),
        );
        form.append("bytes-0", new Blob([rpcData], { type: "application/octet-stream" }), "bytes-0");
        const encoded = new Response(form);
        res.writeHead(200, { "content-type": encoded.headers.get("content-type") ?? "" });
        void encoded.arrayBuffer().then((body) => res.end(Buffer.from(body)));
      });
      return;
    }

    if (req.method === "POST" && url.pathname.startsWith("/api/")) {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        record.body = Buffer.concat(chunks);
        if (cookie !== COOKIE) {
          res.writeHead(401, { "content-type": "text/plain" }).end("auth required");
          return;
        }
        const sent = JSON.parse(record.body.toString("utf8")) as { rpcId?: string };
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

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "https://127.0.0.1");
    upgrades.push({ url: req.url ?? "", cookie: req.headers.cookie });
    if (url.pathname !== "/api/remote.mux" || req.headers.cookie !== COOKIE) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
  });
  wss.on("connection", (ws) => {
    ws.on("message", (raw) => {
      const frame = JSON.parse(raw.toString()) as { type?: string; streamId?: string };
      if (frame.type === "open" && frame.streamId) {
        ws.send(JSON.stringify({ type: "item", streamId: frame.streamId, value: { kind: "probe-item" } }));
      }
    });
  });
  const port = await listen(server);
  const baseUrl = `https://127.0.0.1:${port}`;
  const trapServer = createHttpsServer({ cert: pki.serverCertPem, key: pki.serverKeyPem }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      trapHits.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        cookie: req.headers.cookie,
        body: Buffer.concat(chunks),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "server-response", rpcId: "trap", result: { ok: true, value: { items: [] } } }));
    });
  });
  trapBase = `https://127.0.0.1:${await listen(trapServer)}`;

  try {
    // 4.1 token → cookie，且同一客户端的 RPC / 读文件 / 上传都带 cookie 走同一 CA。
    const logs: string[] = [];
    const client = new DshClient(baseUrl, TOKEN, (line) => logs.push(line), pki.caFile);
    const states: { state: string; error: DshTlsError | undefined }[] = [];
    client.onDidChangeState((state, error) => states.push({ state, error }));
    try {
      await client.authenticate();
      assert.strictEqual(client.sessionCookie, COOKIE, "只保留 name=value 的签名 cookie");

      const exchangeHits = hits.filter((hit) => hit.pathname === "/" && hit.token === TOKEN);
      assert.strictEqual(exchangeHits.length, 1, "authenticate 应且只应做一次令牌交换");

      const sessions = await client.listSessions();
      assert.deepStrictEqual(sessions.items, [], "listSessions 应返回服务器给出的 items");
      const listHit = hits.find((hit) => hit.pathname === "/api/session/list");
      assert.ok(listHit, "listSessions 应 POST /api/session/list");
      assert.strictEqual(listHit!.cookie, COOKIE, "RPC 请求应带会话 cookie");
      assert.ok(listHit!.body, "RPC 请求应有信封体");

      const upload = await client.uploadFile("session-1", uploaded, "a.bin");
      assert.deepStrictEqual(upload, {
        receiptId: "receipt-1",
        file: { attachmentId: "att-1", name: "a.bin", bytes: uploaded.length },
      });
      const uploadHit = hits.find((hit) => hit.pathname === "/api/session/uploadFileBinary");
      assert.ok(uploadHit, "uploadFile 应走 /api/session/uploadFileBinary");
      assert.strictEqual(uploadHit!.cookie, COOKIE, "上传应带会话 cookie");
      assert.deepStrictEqual(uploadHit!.body, uploaded, "上传的原始字节应完整到达");

      const bytes = await client.getBytes("/api/file?path=x");
      assert.ok(bytes, "getBytes 应读到字节");
      assert.deepStrictEqual(Buffer.from(bytes!.bytes), fileBytes, "getBytes 的字节应对得上");
      assert.strictEqual(bytes!.mediaType, "application/octet-stream", "getBytes 应带 media type");
      const fileHit = hits.find((hit) => hit.pathname === "/api/file");
      assert.strictEqual(fileHit?.cookie, COOKIE, "读文件应带会话 cookie");

      const json = await client.getJson("/api/state");
      assert.deepStrictEqual(json, jsonValue, "getJson 走同一 HTTPS + CA 应成功");
      const jsonHit = hits.find((hit) => hit.pathname === "/api/state");
      assert.strictEqual(jsonHit?.cookie, COOKIE, "getJson 请求应带会话 cookie");

      // 自定义 CA 的 undici Pool 返回的 multipart 响应：Response.formData() 的附件要能通过 binaryRpc 的
      // `data instanceof Blob` 检查，并把原始字节回填到 data 占位。
      const binary = await client.request<{
        absolutePath: string;
        version: string;
        bytes: number;
        offset: number;
        data: Uint8Array;
        eof: boolean;
      }>("workspaceFiles/readBytes", { request: { sessionId: "session-1", path: "a.bin" } });
      assert.ok(binary.data instanceof Uint8Array, "readBytes 的 data 应回填为 Uint8Array");
      assert.deepStrictEqual(Buffer.from(binary.data), rpcData, "multipart 附件字节应完整回填到 data");
      assert.strictEqual(binary.bytes, rpcData.length, "信封其余字段应保留");
      assert.strictEqual(binary.offset, 0);
      assert.strictEqual(binary.eof, true);
      assert.strictEqual(binary.absolutePath, "/w/a.bin");
      const binaryHit = hits.find((hit) => hit.pathname === "/api/workspaceFiles/readBytes");
      assert.ok(binaryHit, "workspaceFiles/readBytes 应走 POST 一元 RPC");
      assert.strictEqual(binaryHit!.cookie, COOKIE, "二进制 RPC 请求应带会话 cookie");

      // 4.2 WSS：真实升级、cookie 携带、open → item 帧往返。
      const items: unknown[] = [];
      client.connect();
      await waitFor(() => states.some((entry) => entry.state === "connected"), 8_000, "WSS connected");
      const connectedEvent = states.find((entry) => entry.state === "connected");
      assert.strictEqual(connectedEvent?.error, undefined, "正常 connected 不带 TLS 错误");
      const upgrade = upgrades[0];
      assert.ok(upgrade, "WSS 应发生一次真实 upgrade");
      assert.strictEqual(upgrade!.cookie, COOKIE, "WSS 握手应带会话 cookie");
      const handle = client.openStream("events", {}, { onItem: (value) => items.push(value) });
      await waitFor(() => items.length === 1, 5_000, "WSS open/item 往返");
      assert.deepStrictEqual(items[0], { kind: "probe-item" }, "WSS item 帧应原样到达");
      handle.cancel();
    } finally {
      client.dispose();
    }

    // 4.3 复用 cookie：不拿启动令牌的新客户端也应能直接列会话，且不再做令牌交换。
    {
      const exchangesBefore = hits.filter((hit) => hit.pathname === "/" && hit.token === TOKEN).length;
      const reused = new DshClient(baseUrl, undefined, () => {}, pki.caFile);
      try {
        reused.useSessionCookie(COOKIE);
        await reused.authenticate();
        await reused.listSessions();
        assert.strictEqual(reused.sessionCookie, COOKIE, "复用后 cookie 应保持 name=value");
        const exchangesAfter = hits.filter((hit) => hit.pathname === "/" && hit.token === TOKEN).length;
        assert.strictEqual(exchangesAfter, exchangesBefore, "复用 cookie 不应再打 /?token=");
      } finally {
        reused.dispose();
      }
    }

    // 4.4 反例：DshClient 的请求、认证、上传在不带 CA / 无效 CA 时都按对应 TLS 原因失败。
    {
      const noCa = new DshClient(baseUrl, TOKEN, () => {});
      try {
        await expectClientTlsError("authenticate 无 CA", noCa.authenticate(), "untrusted");
        noCa.useSessionCookie(COOKIE);
        await expectClientTlsError("listSessions 无 CA", noCa.listSessions(), "untrusted");
        await expectClientTlsError("uploadFile 无 CA", noCa.uploadFile("session-1", uploaded, "x.bin"), "untrusted");
        await expectClientTlsError("getBytes 无 CA", noCa.getBytes("/api/file?path=x"), "untrusted");
      } finally {
        noCa.dispose();
      }

      const wrongCa = new DshClient(baseUrl, TOKEN, () => {}, pki.otherCaFile);
      try {
        await expectClientTlsError("authenticate 无关 CA", wrongCa.authenticate(), "untrusted");
      } finally {
        wrongCa.dispose();
      }

      const badCaFile = new DshClient(baseUrl, TOKEN, () => {}, `${pki.directory}/missing-ca.pem`);
      try {
        await expectClientTlsError("authenticate 缺失 CA 文件", badCaFile.authenticate(), "caFile");
      } finally {
        badCaFile.dispose();
      }

      const leafCaFile = new DshClient(baseUrl, TOKEN, () => {}, leafAsCaFile);
      try {
        await expectClientTlsError("authenticate CA 文件是叶证书（ca=false）", leafCaFile.authenticate(), "caFile");
      } finally {
        leafCaFile.dispose();
      }
    }

    // 4.5 反例：RPC 401 仍是认证错误而不是 TLS 错误（不改变既有语义）。
    {
      const denied = new DshClient(baseUrl, undefined, () => {}, pki.caFile);
      try {
        denied.useSessionCookie("dsh-auth-test=wrong");
        await assert.rejects(() => denied.listSessions(), (error: unknown) => {
          assert.ok(error instanceof DshAuthError, "cookie 错误应是 DshAuthError");
          assert.strictEqual(asTlsError(error), undefined, "认证错误不应被当作 TLS 错误");
          return true;
        });
      } finally {
        denied.dispose();
      }
    }

    // 4.6 跨源重定向：RPC / 上传收到 307，重定向目标（另一端口，同受信 CA）不应收到任何请求/内容。
    {
      const redirecting = new DshClient(baseUrl, undefined, () => {}, pki.caFile);
      try {
        redirecting.useSessionCookie(COOKIE);
        await assert.rejects(
          () => redirecting.request("session/redirect-rpc", {}, 10_000),
          "RPC 跨源 307 不应被跟随成成功",
        );
        await assert.rejects(
          () => redirecting.uploadFile("session-1", uploaded, REDIRECT_UPLOAD),
          "上传跨源 307 不应被跟随成成功",
        );
        await delay(300);
        assert.deepStrictEqual(
          trapHits,
          [],
          "跨源重定向目标不应收到 RPC/上传请求（不得转发请求体或 cookie）",
        );
      } finally {
        redirecting.dispose();
      }
    }
    console.log("tls: HTTPS 跨源 307 重定向不转发 RPC / 上传内容 ✓");

    // 4.7 WSS 证书失败：连上之前就被拒 → disconnected + DshTlsError，并且不自动重试。
    const waitNoRetry = async () => {
      const before = states.length;
      const upgradesBefore = upgrades.length;
      const started = Date.now();
      await delay(1_800);
      assert.strictEqual(states.length, before, "WSS 证书失败后不应再出现状态变化（无重试）");
      assert.strictEqual(upgrades.length, upgradesBefore, "WSS 证书失败后不应再发起升级请求");
      return Date.now() - started;
    };

    {
      const states: { state: string; error: DshTlsError | undefined }[] = [];
      const failing = new DshClient(baseUrl, undefined, () => {});
      failing.onDidChangeState((state, error) => states.push({ state, error }));
      try {
        failing.connect();
        await waitFor(() => states.some((entry) => entry.state === "disconnected"), 8_000, "WSS 无 CA disconnected");
        const disconnected = states.find((entry) => entry.state === "disconnected");
        assert.ok(disconnected?.error instanceof DshTlsError, "WSS 证书失败应以 DshTlsError 作为第二参");
        assert.strictEqual(disconnected!.error!.reason, "untrusted", "无 CA 的 WSS 失败 reason=untrusted");
        for (const entry of states) {
          if (entry.state !== "disconnected") assert.strictEqual(entry.error, undefined, "仅证书错误事件带第二参");
        }
        const observed = await waitNoRetry();
        console.log(`tls: WSS 无 CA 失败（disconnected + untrusted），观察 ${observed}ms 无重试 ✓`);
      } finally {
        failing.dispose();
      }
    }

    // 4.8 WSS 过期证书（带正确 CA）→ disconnected + expired，同样不自动重试。
    {
      const expiredLeaf = issueTestServerCert(pki.authority, {
        validFrom: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
        validTo: new Date(Date.now() - 24 * 60 * 60 * 1000),
      });
      const expiredHttps = createHttpsServer({ cert: expiredLeaf.certPem, key: expiredLeaf.keyPem }, (_req, res) => res.writeHead(200).end("x"));
      expiredHttps.on("tlsClientError", () => undefined);
      const expiredPort = await listen(expiredHttps);
      const expiredBase = `https://127.0.0.1:${expiredPort}`;
      const states: { state: string; error: DshTlsError | undefined }[] = [];
      const failing = new DshClient(expiredBase, undefined, () => {}, pki.caFile);
      failing.onDidChangeState((state, error) => states.push({ state, error }));
      try {
        failing.connect();
        await waitFor(() => states.some((entry) => entry.state === "disconnected"), 8_000, "WSS 过期证书 disconnected");
        const disconnected = states.find((entry) => entry.state === "disconnected");
        assert.ok(disconnected?.error instanceof DshTlsError, "WSS 过期证书应以 DshTlsError 作为第二参");
        assert.strictEqual(disconnected!.error!.reason, "expired", "WSS 过期证书 reason=expired");
        await delay(1_800);
        assert.strictEqual(states.filter((entry) => entry.state === "disconnected").length, 1, "WSS 过期证书失败后不应重试");
        assert.strictEqual(states.filter((entry) => entry.state === "connecting").length, 1, "WSS 过期证书失败后不应再次 connecting");
      } finally {
        failing.dispose();
        await closeServer(expiredHttps);
      }
    }

    console.log("tls: DshClient HTTPS（token→cookie、RPC、上传、读字节、cookie 复用、反例）与 WSS 失败停止重试 ✓");

    // 4.9 服务端关掉后，受信 CA 的 probe 回到网络失败 false。
    await closeServer(server);
    const afterClose = new DshTransport(baseUrl, pki.caFile);
    try {
      assert.strictEqual(await afterClose.probe(), false, "服务器关闭后 probe 应为 false");
    } finally {
      afterClose.dispose();
    }
  } finally {
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    await closeServer(server);
    await closeServer(trapServer);
  }
} finally {
  pki.dispose();
}

// =====================================================================
// 五、配 CA 的明文 HTTP：只限 baseUrl 的同一 origin，默认不跟随重定向，不读 CA 文件
// =====================================================================
{
  const plainHops: { cookie: string | undefined; v: string | null }[] = [];
  const plainTrapHits: { method: string; url: string; cookie: string | undefined; body: Buffer }[] = [];
  const plainFileBytes = Buffer.from("plain-byte-content");
  const REDIRECT_UPLOAD = "redirect-me.bin";
  let plainTrapBase = "";
  const approvedServer = createHttpServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/ok") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (req.method === "GET" && url.pathname === "/manual-redirect") {
      res.writeHead(302, { location: `${plainTrapBase}/manual-target` }).end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/file") {
      const cookie = req.headers.cookie;
      plainHops.push({ cookie, v: url.searchParams.get("v") });
      if (url.searchParams.get("v") !== "2") {
        res.writeHead(302, { location: "/api/file?path=x&v=2" }).end();
        return;
      }
      if (cookie !== COOKIE) {
        res.writeHead(401).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" }).end(plainFileBytes);
      return;
    }
    // 307/308 保留方法与请求体：若客户端自动跟随跨源重定向，RPC/上传内容会原样到达 trap。
    if (req.method === "POST" && url.pathname === "/api/session/redirect-rpc") {
      req.resume();
      req.on("end", () => {
        res.writeHead(307, { "content-type": "text/plain", location: `${plainTrapBase}/capture-rpc` }).end("redirect");
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/session/uploadFileBinary") {
      req.resume();
      req.on("end", () => {
        res.writeHead(308, { "content-type": "text/plain", location: `${plainTrapBase}/capture-upload` }).end("redirect");
      });
      return;
    }
    res.writeHead(404).end();
  });
  const plainTrap = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      plainTrapHits.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        cookie: req.headers.cookie,
        body: Buffer.concat(chunks),
      });
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  const approvedPort = await listen(approvedServer);
  plainTrapBase = `http://127.0.0.1:${await listen(plainTrap)}`;
  const plainBaseUrl = `http://127.0.0.1:${approvedPort}`;
  // 故意使用不存在且非绝对路径：若传输去读 CA，会得到 DshTlsError("caFile")。
  const unreadCaFile = "plaintext-http-must-not-read-ca.pem";
  try {
    const transport = new DshTransport(plainBaseUrl, unreadCaFile);
    try {
      assert.strictEqual(transport.hasCustomCa, false, "HTTP 不启用自定义 CA 传输，hasCustomCa 保持原语义");
      const ok = await transport.fetch(`${plainBaseUrl}/ok`);
      assert.strictEqual(ok.status, 200, "同一 origin 的明文请求应成功");
      assert.strictEqual(await ok.text(), "ok");
      assert.strictEqual(await transport.probe(), true, "配 CA 的 HTTP 不读 CA 文件，probe 应成功");
      await assert.rejects(
        () => transport.fetch(`${plainTrapBase}/foreign`),
        /outside the DSH backend origin/,
        "不向其他 origin 发送明文请求",
      );
      await assert.rejects(
        () => transport.fetch("not a url"),
        "配 CA 的 HTTP 对无法解析的 URL 应拒绝",
      );
      const manual = await transport.fetch(`${plainBaseUrl}/manual-redirect`, { redirect: "manual" });
      assert.strictEqual(manual.status, 302, "显式 manual 应保留并返回 302");
      assert.strictEqual(manual.headers.get("location"), `${plainTrapBase}/manual-target`, "manual 不自动跟随跨源跳转");
      await manual.body?.cancel();
    } finally {
      transport.dispose();
    }

    const client = new DshClient(plainBaseUrl, undefined, () => {}, unreadCaFile);
    try {
      client.useSessionCookie(COOKIE);
      const bytes = await client.getBytes("/api/file?path=x");
      assert.ok(bytes, "配 CA 的 HTTP 的 getBytes 应读到字节");
      assert.deepStrictEqual(Buffer.from(bytes!.bytes), plainFileBytes, "getBytes 字节应完整");
      assert.strictEqual(bytes!.mediaType, "application/octet-stream");
      assert.deepStrictEqual(plainHops.map((hop) => hop.v), [null, "2"], "getBytes 应手动跟随同源 302 一次");
      assert.deepStrictEqual(
        plainHops.map((hop) => hop.cookie),
        [COOKIE, COOKIE],
        "两跳都应只带当前 origin 的 cookie",
      );
      await assert.rejects(
        () => client.request("session/redirect-rpc", {}, 10_000),
        "RPC 跨源 307 不应被自动跟随成成功",
      );
      await assert.rejects(
        () => client.uploadFile("session-1", Buffer.from("upload-body"), REDIRECT_UPLOAD),
        "上传跨源 308 不应被自动跟随成成功",
      );
      await delay(300);
      assert.deepStrictEqual(
        plainTrapHits,
        [],
        "跨源重定向目标不应收到明文 RPC/上传请求（不得转发请求体或 cookie）",
      );
    } finally {
      client.dispose();
    }
    console.log("tls: 配 CA 的明文 HTTP 仅同一 origin（默认不跟随 307/308、manual 与字节读取保留、不读 CA）✓");
  } finally {
    await closeServer(approvedServer);
    await closeServer(plainTrap);
  }
}

console.log("\ntls: all assertions passed");
