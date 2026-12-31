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
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import { Buffer } from "node:buffer";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import * as tls from "node:tls";
import { WebSocketServer } from "ws";
import { DshApiError, DshAuthError, DshClient } from "../src/dsh/client";
import { DshTlsError, DshTransport, asTlsError, trustedCaCertificates } from "../src/dsh/transport";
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

/** 合法的临时证书 + 仅 PSK 套件的 TLS 1.2 服务器：客户端没有 PSK，会收到握手失败 alert。 */
async function noSharedCipherServer(pki: TestPki): Promise<{ baseUrl: string; close(): Promise<void> }> {
  const server = createHttpsServer(
    {
      cert: pki.serverCertPem,
      key: pki.serverKeyPem,
      maxVersion: "TLSv1.2",
      ciphers: "PSK-AES128-GCM-SHA256",
    },
    (_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    },
  );
  // 服务端同样因 no shared cipher 发出握手失败 alert；这个回调只是吞掉服务端噪声。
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
const pkiCaPem = readFileSync(pki.caFile, "utf8");
/** 只把临时 CA 放进“系统证书库”这一来源，其余类型仍读本机运行时；不修改真实系统库。 */
const systemStoreWithPki = (kind: "default" | "system" | "bundled" | "extra"): readonly string[] =>
  kind === "system" ? [pkiCaPem] : tls.getCACertificates(kind);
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

  // 2.4b 信任列表 = 运行时默认根 + 可选系统证书库 + 额外 CA；关闭开关不再并入系统库。
  {
    const fake = (kind: "default" | "system" | "bundled" | "extra"): readonly string[] =>
      ({ default: ["D"], system: ["S"], bundled: ["B"], extra: ["E"] })[kind];
    assert.deepStrictEqual(
      trustedCaCertificates(["F"], true, fake),
      ["D", "B", "E", "S", "F"],
      "开启时并入 default / bundled / extra-from-env / system 与额外文件 CA",
    );
    assert.deepStrictEqual(
      trustedCaCertificates(["F"], undefined, fake),
      ["D", "B", "E", "S", "F"],
      "未指定开关时默认开启系统证书库",
    );
    assert.deepStrictEqual(
      trustedCaCertificates(["F"], false, fake),
      ["B", "E", "F"],
      "关闭时不取可能含系统根的 default 与 system，只保留内置根、环境额外 CA 与额外文件 CA",
    );
    assert.deepStrictEqual(
      trustedCaCertificates(["B"], true, () => ["B", "B"]),
      ["B"],
      "多个来源中的同一 CA 应去重",
    );

    const s = await statusServer(pki, 200);
    try {
      const systemOn = new DshTransport(s.baseUrl, undefined, { caCertificates: systemStoreWithPki });
      try {
        assert.strictEqual(systemOn.usesHttpsTrust, true, "未配置额外 CA 的 HTTPS 也走带信任列表的传输");
        assert.strictEqual(await systemOn.probe(), true, "默认开启：系统证书库里的临时 CA 应被信任");
      } finally {
        systemOn.dispose();
      }
      const systemOff = new DshTransport(s.baseUrl, undefined, {
        trustSystemCertificates: false,
        caCertificates: systemStoreWithPki,
      });
      try {
        await assert.rejects(
          () => systemOff.probe(),
          (error: unknown) => error instanceof DshTlsError && error.reason === "untrusted",
          "关闭系统证书库后，其中的 CA 不再被默认信任",
        );
      } finally {
        systemOff.dispose();
      }
      const offWithFile = new DshTransport(s.baseUrl, pki.caFile, {
        trustSystemCertificates: false,
        caCertificates: systemStoreWithPki,
      });
      try {
        assert.strictEqual(await offWithFile.probe(), true, "关闭系统证书库不影响显式配置的额外 CA 文件");
      } finally {
        offWithFile.dispose();
      }
      const onWithFile = new DshTransport(s.baseUrl, pki.caFile, { caCertificates: systemStoreWithPki });
      try {
        assert.strictEqual(await onWithFile.probe(), true, "开启系统证书库时额外 CA 文件仍然生效");
      } finally {
        onWithFile.dispose();
      }
    } finally {
      await s.close();
    }
    console.log("tls: 系统证书库开关（默认开启、关闭后拒绝、显式 CA 文件不受影响、信任列表去重）✓");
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

  // 2.8 证书链本身有效、但 TLS 1.2 没有共同套件：服务端发 handshake_failure alert。
  //     Node 24 / OpenSSL 3.5 的原始错误码是 ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE；
  //     probe 必须归类为 TLS 终态（invalid），不能当作网络不可达返回 false。
  {
    const s = await noSharedCipherServer(pki);
    try {
      await expectProbeTlsError("无共同套件（无 CA）", s.baseUrl, undefined, "invalid");
      await expectProbeTlsError("无共同套件（正确 CA）", s.baseUrl, pki.caFile, "invalid");
      const client = new DshClient(s.baseUrl, TOKEN, () => undefined);
      try {
        await expectClientTlsError("无共同套件的 authenticate 无 CA", client.authenticate(), "invalid");
      } finally {
        client.dispose();
      }
      const caClient = new DshClient(s.baseUrl, TOKEN, () => undefined, pki.caFile);
      try {
        await expectClientTlsError("无共同套件的 authenticate 带 CA", caClient.authenticate(), "invalid");
      } finally {
        caClient.dispose();
      }
    } finally {
      await s.close();
    }
  }

  console.log("tls: HTTPS probe（200/401/403、CA 文件、untrusted、hostname、expired、handshake alert）✓");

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
    // https 打到明文 HTTP 端口时，不同 OpenSSL 构建报的是这两个码之一。
    for (const code of ["ERR_SSL_WRONG_VERSION_NUMBER", "ERR_SSL_PACKET_LENGTH_TOO_LONG"]) {
      assert.strictEqual(asTlsError(Object.assign(new Error("protocol mismatch"), { code }))?.reason, "invalid", `${code} 归为 invalid`);
    }
    // Node 24 / OpenSSL 3.5 改用 SSL/TLS_ALERT、TLSV13_ALERT 命名；旧版与旧 OpenSSL 的
    // SSLV3_ALERT、TLSV1_ALERT 仍要兼容。证书过期、未知 CA 保留各自原因，其余严格命中
    // alert 码格式的一律 invalid；普通网络/超时与宽泛 ERR_SSL_* 不得误判。
    const handshakeAlerts = [
      "ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE",
      "ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE",
      "ERR_SSL_TLSV1_ALERT_HANDSHAKE_FAILURE",
      "ERR_SSL_SSL/TLS_ALERT_BAD_CERTIFICATE",
      "ERR_SSL_SSL/TLS_ALERT_CERTIFICATE_REVOKED",
      "ERR_SSL_SSL/TLS_ALERT_UNSUPPORTED_CERTIFICATE",
      "ERR_SSL_SSL/TLS_ALERT_UNRECOGNIZED_NAME",
      "ERR_SSL_TLSV1_ALERT_UNRECOGNIZED_NAME",
      "ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
      "ERR_SSL_TLSV13_ALERT_CERTIFICATE_REQUIRED",
      "ERR_SSL_TLSV13_ALERT_MISSING_EXTENSION",
    ];
    for (const code of handshakeAlerts) {
      assert.strictEqual(
        asTlsError(Object.assign(new Error("tls alert"), { code }))?.reason,
        "invalid",
        `${code} 应归为 invalid`,
      );
    }
    for (const code of [
      "ERR_SSL_SSL/TLS_ALERT_CERTIFICATE_EXPIRED",
      "ERR_SSL_SSLV3_ALERT_CERTIFICATE_EXPIRED",
      "ERR_SSL_TLSV1_ALERT_CERTIFICATE_EXPIRED",
    ]) {
      assert.strictEqual(
        asTlsError(Object.assign(new Error("tls alert"), { code }))?.reason,
        "expired",
        `${code} 应归为 expired`,
      );
    }
    for (const code of [
      "ERR_SSL_SSL/TLS_ALERT_UNKNOWN_CA",
      "ERR_SSL_SSLV3_ALERT_UNKNOWN_CA",
      "ERR_SSL_TLSV1_ALERT_UNKNOWN_CA",
    ]) {
      assert.strictEqual(
        asTlsError(Object.assign(new Error("tls alert"), { code }))?.reason,
        "untrusted",
        `${code} 应归为 untrusted`,
      );
    }
    const weakCa = Object.assign(new Error("CA signature digest algorithm too weak"), {
      code: "ERR_OSSL_X509_V_ERR_CA_MD_TOO_WEAK",
    });
    assert.strictEqual(asTlsError(weakCa)?.reason, "invalid", "未单列的 ERR_OSSL_X509_V_ERR_* 归为 invalid");
    for (const code of [
      "ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "ENOTFOUND", "EPIPE",
      "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT",
      "ERR_SOCKET_TIMEOUT", "ERR_SSL_ALERT_NOT_LISTED", "ERR_SSL_FOO",
    ]) {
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
      }>("workspaceFiles/readBytes", {
        workspaceFileScopeId: "session-1",
        location: { path: "/w/a.bin" },
        options: {},
      });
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

    // 4.3b 系统证书库开关走 DshClient：未配置 CA 文件时 HTTPS 与 WSS 都使用其 CA；关闭则拒绝。
    {
      const states: { state: string; error: DshTlsError | undefined }[] = [];
      const viaSystem = new DshClient(baseUrl, undefined, () => {}, undefined, {
        caCertificates: systemStoreWithPki,
      });
      viaSystem.onDidChangeState((state, error) => states.push({ state, error }));
      try {
        viaSystem.useSessionCookie(COOKIE);
        await viaSystem.listSessions();
        viaSystem.connect();
        await waitFor(() => states.some((entry) => entry.state === "connected"), 8_000, "WSS 系统证书库 connected");
        assert.strictEqual(
          states.find((entry) => entry.state === "connected")?.error,
          undefined,
          "系统证书库 CA 连接 WSS 成功且不带 TLS 错误",
        );
      } finally {
        viaSystem.dispose();
      }
      const systemOff = new DshClient(baseUrl, undefined, () => {}, undefined, {
        trustSystemCertificates: false,
        caCertificates: systemStoreWithPki,
      });
      try {
        systemOff.useSessionCookie(COOKIE);
        await expectClientTlsError("关闭系统证书库后 listSessions", systemOff.listSessions(), "untrusted");
      } finally {
        systemOff.dispose();
      }
      console.log("tls: DshClient 默认开启系统证书库时 HTTPS / WSS 使用其中的 CA，关闭后 untrusted ✓");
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

    // 4.8b 私有 CA 的 HTTPS 认证也透传外部取消：令牌交换挂起时 abort 应断开连接且不写 cookie。
    {
      let exchangeStarted = false;
      let exchangeAborted = false;
      const heldServer = createHttpsServer(
        { cert: pki.serverCertPem, key: pki.serverKeyPem },
        (_req, res) => {
          exchangeStarted = true;
          res.on("close", () => {
            if (!res.writableEnded) exchangeAborted = true;
          });
        },
      );
      heldServer.on("tlsClientError", () => undefined);
      const heldPort = await listen(heldServer);
      const controller = new AbortController();
      const logs: string[] = [];
      const canceled = new DshClient(
        `https://127.0.0.1:${heldPort}`,
        TOKEN,
        (line) => logs.push(line),
        pki.caFile,
      );
      try {
        const auth = canceled.authenticate(controller.signal);
        const authRejected = assert.rejects(
          Promise.race([
            auth,
            delay(3_000, undefined, { ref: false }).then(() => {
              throw new Error("等待超时：HTTPS 取消后 authenticate 未立即拒绝");
            }),
          ]),
          (error: unknown) => {
            assert.strictEqual(error, controller.signal.reason, "HTTPS 取消应沿用 signal.reason");
            return true;
          },
        );
        await waitFor(() => exchangeStarted, 3_000, "HTTPS 令牌交换请求到达本地 stub");
        controller.abort();
        await authRejected;
        await waitFor(() => exchangeAborted, 3_000, "HTTPS 令牌交换连接因外部取消而关闭");
        assert.strictEqual(canceled.sessionCookie, "", "HTTPS 上被取消的认证不得写入会话 cookie");
        assert.ok(
          !logs.some((line) => line.includes("已取得")),
          "HTTPS 上被取消的认证不得记录成功",
        );
      } finally {
        canceled.dispose();
        await closeServer(heldServer);
      }
      console.log("tls: 私有 CA 的 HTTPS 认证透传外部取消且不写入 cookie ✓");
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
      assert.strictEqual(
        transport.usesHttpsTrust,
        false,
        "HTTP 不启用 HTTPS 信任列表传输，usesHttpsTrust 反映其只针对 HTTPS 的语义",
      );
      assert.strictEqual("hasCustomCa" in transport, false, "旧的 hasCustomCa 名称已移除");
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

// =====================================================================
// 六、HTTPS 默认 fetch 的安全同源重定向（未配 CA 的全局 fetch 与配 CA 的 undici 池）
// =====================================================================
{
  const redirectPki = createTestPki();
  const defaultCaBefore = tls.getCACertificates("default");
  const fs = await import("node:fs");
  tls.setDefaultCACertificates([...defaultCaBefore, fs.readFileSync(redirectPki.caFile, "utf8")]);
  type Hit = { method: string; path: string; tag: string | null; v: string | null; step: string | null; cookie: string | null; type: string | null; x: string | null; body: string };
  type Trap = { method: string; url: string; cookie: string | undefined; body: string };
  const hits: Hit[] = [], openClosed: string[] = [], trapHits: Trap[] = [], downgradeHits: Trap[] = [];
  let trapConnections = 0;
  const bodyOf = (req: IncomingMessage): Promise<string> => new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
  const redirectServer = createHttpsServer({ cert: redirectPki.serverCertPem, key: redirectPki.serverKeyPem }, async (req, res) => {
    const url = new URL(req.url ?? "/", "https://redirect.test");
    const body = await bodyOf(req);
    const tag = url.searchParams.get("tag");
    hits.push({ method: req.method ?? "GET", path: url.pathname, tag, v: url.searchParams.get("v"), step: url.searchParams.get("step"), cookie: req.headers.cookie ?? null, type: req.headers["content-type"] ?? null, x: req.headers["x-keep"] ?? null, body });
    if (url.pathname === "/chain") {
      const step = Number(url.searchParams.get("step") ?? "1");
      if (step < 3) res.writeHead(302, { location: `/chain?step=${step + 1}&tag=${encodeURIComponent(tag ?? "")}` }).end("next");
      else res.writeHead(200, { "content-type": "text/plain" }).end("chain-ok");
    } else if (url.pathname === "/loop") {
      res.writeHead(302, { location: `${url.pathname}${url.search}` }).end();
    } else if (url.pathname === "/redirect") {
      const location = url.searchParams.get("to");
      res.writeHead(Number(url.searchParams.get("status")), location === null ? {} : { location }).end("redirect-body");
    } else if (url.pathname === "/redirect-open") {
      res.writeHead(302, { location: `/echo?tag=${encodeURIComponent(tag ?? "")}` }).write("partial");
      res.on("close", () => { if (!res.writableEnded) openClosed.push(tag ?? ""); });
    } else if (url.pathname === "/echo") {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.method === "HEAD") res.end();
      else res.end(JSON.stringify({ method: req.method, body, cookie: req.headers.cookie ?? null }));
    } else if (url.pathname === "/slow") {
      // 保持响应未完成，等待客户端取消。
    } else if (url.pathname === "/api/file") {
      if (url.searchParams.get("v") !== "2") {
        const next = new URL("/api/file", "https://redirect.test");
        next.searchParams.set("path", url.searchParams.get("path") ?? "x");
        next.searchParams.set("v", "2");
        if (tag !== null) next.searchParams.set("tag", tag);
        res.writeHead(302, { location: `${next.pathname}${next.search}` }).end();
      } else if (req.headers.cookie !== COOKIE) res.writeHead(401).end();
      else res.writeHead(200, { "content-type": "application/octet-stream" }).end("https-redirect-bytes");
    } else if (url.pathname === "/api/redirect-cross") {
      res.writeHead(302, { location: url.searchParams.get("to") ?? "/" }).end();
    } else {
      res.writeHead(404).end();
    }
  });
  redirectServer.on("tlsClientError", () => undefined);
  const trapServer = createHttpsServer({ cert: redirectPki.serverCertPem, key: redirectPki.serverKeyPem }, async (req, res) => {
    const body = await bodyOf(req);
    trapHits.push({ method: req.method ?? "GET", url: req.url ?? "/", cookie: req.headers.cookie, body });
    res.writeHead(200, { "content-type": "text/plain" }).end("trap");
  });
  trapServer.on("connection", () => { trapConnections++; });
  trapServer.on("tlsClientError", () => undefined);
  const downgradeServer = createHttpServer(async (req, res) => {
    const body = await bodyOf(req);
    downgradeHits.push({ method: req.method ?? "GET", url: req.url ?? "/", cookie: req.headers.cookie, body });
    res.writeHead(200, { "content-type": "text/plain" }).end("downgrade-trap");
  });
  const port = await listen(redirectServer);
  const baseUrl = `https://127.0.0.1:${port}`;
  const trapBase = `https://127.0.0.1:${await listen(trapServer)}`;
  const downgradeBase = `http://127.0.0.1:${await listen(downgradeServer)}`;
  const redirectUrl = (status: number, to: string, tag: string): string => `${baseUrl}/redirect?tag=${encodeURIComponent(tag)}&status=${status}&to=${encodeURIComponent(to)}`;
  try {
    const variants: { label: string; tag: string; caFile: string | undefined }[] = [
      { label: "HTTPS 未配 CA", tag: "global", caFile: undefined },
      { label: "HTTPS 配自定义 CA", tag: "ca", caFile: redirectPki.caFile },
    ];
    for (const { label, tag, caFile } of variants) {
      const transport = new DshTransport(baseUrl, caFile);
      try {
        // 同源多跳 + URL 对象快照。
        {
          const chainTag = `chain-${tag}`;
          const snapshot = new URL(`${baseUrl}/chain?step=1&tag=${chainTag}`);
          const pending = transport.fetch(snapshot, { headers: { cookie: COOKIE } });
          snapshot.pathname = "/outside";
          snapshot.search = "?tag=mutated";
          const response = await pending;
          assert.strictEqual(response.status, 200, `${label}：同源链应跟到 200`);
          assert.strictEqual(await response.text(), "chain-ok", `${label}：同源链应取到最终响应体`);
          const chainHits = hits.filter((hit) => hit.path === "/chain" && hit.tag === chainTag);
          assert.deepStrictEqual(chainHits.map((hit) => hit.step), ["1", "2", "3"], `${label}：同源链逐跳跟随`);
          assert.ok(chainHits.every((hit) => hit.cookie === COOKIE), `${label}：同源跳转保留 cookie`);
        }
        // follow / manual / error。
        {
          const followTag = `follow-${tag}`;
          const follow = await transport.fetch(redirectUrl(307, `/echo?tag=${followTag}`, `follow-r-${tag}`), { method: "POST", headers: { "content-type": "text/plain", cookie: COOKIE }, body: "follow-body", redirect: "follow" });
          assert.strictEqual(follow.status, 200, `${label}：显式 follow 跟到 200`);
          const info = (await follow.json()) as { method: string; body: string; cookie: string };
          assert.deepStrictEqual({ method: info.method, body: info.body, cookie: info.cookie }, { method: "POST", body: "follow-body", cookie: COOKIE }, `${label}：follow 保留 307 方法与请求体`);
          const manualTag = `manual-${tag}`;
          const manual = await transport.fetch(redirectUrl(302, `/echo?tag=${manualTag}`, `manual-r-${tag}`), { redirect: "manual" });
          assert.strictEqual(manual.status, 302, `${label}：manual 返回 302`);
          assert.strictEqual(manual.headers.get("location"), `/echo?tag=${manualTag}`, `${label}：manual 保留 Location`);
          await manual.body?.cancel();
          assert.ok(!hits.some((hit) => hit.tag === manualTag), `${label}：manual 不跟下一跳`);
          const errorTag = `error-${tag}`;
          await assert.rejects(() => transport.fetch(redirectUrl(302, `/echo?tag=${errorTag}`, `error-r-${tag}`), { redirect: "error" }), Error, `${label}：error 拒绝重定向`);
          assert.ok(!hits.some((hit) => hit.tag === errorTag), `${label}：error 不跟下一跳`);
        }
        // 301/302/303/307/308 方法与请求体。
        const methodCases: [number, string, string, string | undefined, boolean][] = [
          [301, "POST", "GET", "p301", false], [302, "POST", "GET", "p302", false], [303, "POST", "GET", "p303", false],
          [307, "POST", "POST", "p307", true], [308, "POST", "POST", "p308", true],
          [301, "PUT", "PUT", "u301", true], [302, "PUT", "PUT", "u302", true], [303, "PUT", "GET", "u303", false],
          [307, "PUT", "PUT", "u307", true], [308, "PUT", "PUT", "u308", true],
          [303, "HEAD", "HEAD", undefined, false], [303, "GET", "GET", undefined, false],
        ];
        for (const [status, method, expectedMethod, body, keep] of methodCases) {
          const echoTag = `m-${status}-${method}-${tag}`;
          const response = await transport.fetch(redirectUrl(status, `/echo?tag=${echoTag}`, `r-${echoTag}`), { method, headers: { "content-type": "text/plain", cookie: COOKIE, "x-keep": "yes" }, ...(body === undefined ? {} : { body }) });
          assert.strictEqual(response.status, 200, `${label}：${status} ${method} 跟到 200`);
          await response.arrayBuffer();
          const hit = hits.find((entry) => entry.path === "/echo" && entry.tag === echoTag);
          assert.ok(hit, `${label}：${status} ${method} 到达 /echo`);
          assert.strictEqual(hit!.method, expectedMethod, `${label}：${method} ${status} 方法`);
          if (body !== undefined) {
            assert.strictEqual(hit!.body, keep ? body : "", `${label}：${method} ${status} 请求体`);
            assert.strictEqual(hit!.type, keep ? "text/plain" : null, `${label}：${method} ${status} 请求体头`);
          }
          assert.strictEqual(hit!.cookie, COOKIE, `${label}：${status} ${method} 同源保留 cookie`);
          assert.strictEqual(hit!.x, "yes", `${label}：${status} ${method} 保留非请求体头`);
        }
        // 流式体：303 丢弃体可继续；307 需重放而不可重放时明确拒绝，首跳原样发送。
        {
          const dropTag = `stream-drop-${tag}`;
          const dropStream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode("drop-me")); controller.close(); } });
          const drop = await transport.fetch(redirectUrl(303, `/echo?tag=${dropTag}`, `stream-r-${tag}`), { method: "POST", headers: { "content-type": "text/plain" }, body: dropStream as unknown as BodyInit, duplex: "half" } as RequestInit);
          assert.strictEqual(drop.status, 200, `${label}：流式体 303 应跟到 200`);
          await drop.arrayBuffer();
          const dropped = hits.find((hit) => hit.path === "/echo" && hit.tag === dropTag);
          assert.deepStrictEqual({ method: dropped?.method, body: dropped?.body }, { method: "GET", body: "" }, `${label}：303 丢弃流式请求体并改 GET`);
          const replayTag = `stream-replay-${tag}`, replayRequestTag = `stream-r2-${tag}`;
          const replayStream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new TextEncoder().encode("first-hop-only")); controller.close(); } });
          await assert.rejects(() => transport.fetch(redirectUrl(307, `/echo?tag=${replayTag}`, replayRequestTag), { method: "POST", headers: { "content-type": "text/plain" }, body: replayStream as unknown as BodyInit, duplex: "half" } as RequestInit), /cannot replay a streaming request body/, `${label}：307 流式请求体不可重放应明确拒绝`);
          assert.strictEqual(hits.find((hit) => hit.tag === replayRequestTag)?.body, "first-hop-only", `${label}：首跳流式体原样发送`);
          assert.ok(!hits.some((hit) => hit.tag === replayTag), `${label}：不可重放时不得请求下一跳`);
        }
        // 跨源、降级、userinfo、非法 Location。
        for (const status of [301, 302, 303, 307, 308]) {
          await assert.rejects(() => transport.fetch(redirectUrl(status, `${trapBase}/capture?tag=cross-${status}-${tag}`, `cross-r-${tag}`)), /outside the DSH backend origin/, `${label}：${status} 跨源拒绝`);
          await assert.rejects(() => transport.fetch(redirectUrl(status, `${downgradeBase}/downgrade?status=${status}`, `down-r-${tag}`)), /outside the DSH backend origin/, `${label}：${status} 降级拒绝`);
        }
        await assert.rejects(() => transport.fetch(redirectUrl(307, `${trapBase}/capture`, `secret-r-${tag}`), { method: "POST", headers: { cookie: COOKIE }, body: `TOP-SECRET-${tag}` }), /outside the DSH backend origin/, `${label}：307 跨源拒绝`);
        await assert.rejects(() => transport.fetch(redirectUrl(307, `${downgradeBase}/downgrade`, `downgrade-secret-r-${tag}`), { method: "POST", headers: { cookie: COOKIE }, body: `DOWNGRADE-SECRET-${tag}` }), /outside the DSH backend origin/, `${label}：307 降级拒绝`);
        {
          const userTag = `userinfo-${tag}`, target = `https://user:secret@127.0.0.1:${port}/echo?tag=${userTag}`;
          await assert.rejects(() => transport.fetch(redirectUrl(302, target, `userinfo-r-${tag}`)), /URL credentials/, `${label}：userinfo 重定向拒绝`);
          const before = hits.length;
          await assert.rejects(() => transport.fetch(target), /URL credentials/, `${label}：userinfo 初始 URL 拒绝`);
          await assert.rejects(() => transport.fetch(target, { redirect: "manual" }), /URL credentials/, `${label}：manual 的 userinfo 初始 URL 拒绝`);
          assert.strictEqual(hits.length, before, `${label}：userinfo 不发出请求`);
          assert.ok(!hits.some((hit) => hit.tag === userTag), `${label}：userinfo 目标不收到请求`);
          const raw = `raw-secret-location-${tag}`;
          await assert.rejects(() => transport.fetch(redirectUrl(302, `http://[${raw}`, `invalid-r-${tag}`)), (error: unknown) => error instanceof Error && /invalid redirect target/.test(error.message) && !error.message.includes(raw), `${label}：非法 Location 仅抛安全文案`);
        }
        await delay(120);
        assert.deepStrictEqual(trapHits, [], `${label}：跨源目标不收到请求或请求体`);
        assert.strictEqual(trapConnections, 0, `${label}：跨源目标不收到连接`);
        assert.deepStrictEqual(downgradeHits, [], `${label}：降级目标不收到请求或请求体`);
        // 循环上限、释放中间响应、取消。
        {
          const loopTag = `loop-${tag}`, countLoop = (): number => hits.filter((hit) => hit.path === "/loop" && hit.tag === loopTag).length;
          const before = countLoop();
          await assert.rejects(() => transport.fetch(`${baseUrl}/loop?tag=${loopTag}`), /too many HTTPS redirects/, `${label}：循环重定向拒绝`);
          assert.strictEqual(countLoop() - before, 21, `${label}：最多跟随 20 次重定向`);
          const openTag = `open-${tag}`;
          const open = await transport.fetch(`${baseUrl}/redirect-open?tag=${openTag}`);
          assert.strictEqual(open.status, 200, `${label}：挂起中间响应仍跟到最终 200`);
          assert.ok((await open.text()).includes('"method":"GET"'), `${label}：返回最终响应`);
          await waitFor(() => openClosed.includes(openTag), 2_000, `${label} 释放中间重定向响应`);
          const controller = new AbortController(), reason = new Error(`pre-abort-${tag}`);
          controller.abort(reason);
          const cancelBefore = hits.length;
          await assert.rejects(() => transport.fetch(`${baseUrl}/echo?tag=pre-abort-${tag}`, { signal: controller.signal }), (error: unknown) => error === reason, `${label}：预取消保留原因`);
          assert.strictEqual(hits.length, cancelBefore, `${label}：预取消不发出请求`);
          const midController = new AbortController(), midReason = new Error(`mid-abort-${tag}`), slowTag = `slow-${tag}`;
          const outcome = transport.fetch(redirectUrl(302, `/slow?tag=${slowTag}`, `slow-r-${tag}`), { signal: midController.signal }).then(() => ({ ok: true as const }), (error: unknown) => ({ ok: false as const, error }));
          await waitFor(() => hits.some((hit) => hit.tag === slowTag), 3_000, `${label} 到达第二跳 /slow`);
          midController.abort(midReason);
          const result = await outcome;
          assert.strictEqual(result.ok, false, `${label}：中途取消拒绝`);
          assert.strictEqual(result.ok ? undefined : result.error, midReason, `${label}：中途取消原因透传`);
        }
      } finally {
        transport.dispose();
      }
      // 字节读取仍显式 manual（同源仅由 getBytes 跟一次，跨源拒绝）。
      const client = new DshClient(baseUrl, undefined, () => undefined, caFile);
      try {
        client.useSessionCookie(COOKIE);
        const bytesTag = `bytes-${tag}`;
        const bytes = await client.getBytes(`/api/file?path=x&tag=${bytesTag}`);
        assert.strictEqual(Buffer.from(bytes!.bytes).toString("utf8"), "https-redirect-bytes", `${label}：getBytes 字节完整`);
        const byteHits = hits.filter((hit) => hit.path === "/api/file" && hit.tag === bytesTag);
        assert.deepStrictEqual(byteHits.map((hit) => hit.v), [null, "2"], `${label}：getBytes 显式跟同源一次`);
        assert.deepStrictEqual(byteHits.map((hit) => hit.cookie), [COOKIE, COOKIE], `${label}：getBytes 同源保留 cookie`);
        const crossTag = `cross-bytes-${tag}`;
        await assert.rejects(() => client.getBytes(`/api/redirect-cross?tag=${crossTag}&to=${encodeURIComponent(`${trapBase}/capture-bytes?tag=${crossTag}`)}`), (error: unknown) => error instanceof DshApiError, `${label}：getBytes 跨源 302 拒绝`);
        await delay(80);
        assert.deepStrictEqual(trapHits, [], `${label}：getBytes 不向跨源目标发请求`);
      } finally {
        client.dispose();
      }
    }
    console.log("tls: HTTPS 同源重定向（两种传输：链路/manual/error/方法与体/跨源降级userinfo/上限释放取消/字节 manual）✓");
  } finally {
    tls.setDefaultCACertificates(defaultCaBefore);
    await closeServer(redirectServer);
    await closeServer(trapServer);
    await closeServer(downgradeServer);
    redirectPki.dispose();
  }
}

console.log("\ntls: all assertions passed");
