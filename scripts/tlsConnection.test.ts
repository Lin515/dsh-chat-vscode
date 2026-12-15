/**
 * 离线验证 HTTPS 外部目标在 SupervisorManager 上的 TLS 语义（不启动真实 DSH / supervisor）。
 *
 * 用 [tlsTestCerts.ts](<tlsTestCerts.ts>) 现场生成的 CA / 服务器证书起本地 HTTPS，断言：
 *  - `probeUrl()` / `probeExternal()` 带 caFile 可达（401 也算可达）；不带 CA、带无关 CA
 *    抛 DshTlsError(untrusted)，CA 文件不存在抛 DshTlsError(caFile)；
 *  - `ensure({ target: "external", start: false })` 带 caFile 得到 external 就绪信息；
 *    不带 CA 时把证书错误原样拒绝，不停在“连接中”；
 *  - `caFile` getter 会 trim，空白等于未配置。
 *
 * 运行：npm test（登记在 esbuild.scripts.mjs 的 entries）。
 */
import assert from "node:assert";
import { createServer as createHttpsServer } from "node:https";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DshTlsError, asTlsError } from "../src/dsh/transport";
import { SupervisorManager } from "../src/dsh/supervisorManager";
import { createTestPki, type TestPki } from "./tlsTestCerts";

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timeout after ${ms}ms: ${label}`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function tlsReason(promise: Promise<unknown>): Promise<DshTlsError["reason"] | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    assert.ok(
      error instanceof DshTlsError || asTlsError(error) !== undefined,
      `应抛 DshTlsError，实际 ${String(error)}`,
    );
    return asTlsError(error)?.reason;
  }
}

const pki: TestPki = createTestPki();
const isolatedRoot = mkdtempSync(join(tmpdir(), "dsh-tls-connection-"));
const previousSupervisorDir = process.env.DSH_CHAT_SUPERVISOR_DIR;
process.env.DSH_CHAT_SUPERVISOR_DIR = isolatedRoot;

const https = createHttpsServer({ cert: pki.serverCertPem, key: pki.serverKeyPem }, (_req, res) => {
  // 401 是真实 DSH 未带会话 cookie 时的根路径响应，同样应被认作“有服务”。
  res.writeHead(401, { "content-type": "text/plain" });
  res.end("auth required");
});
https.on("tlsClientError", () => undefined);
await new Promise<void>((resolve, reject) => {
  https.once("error", reject);
  https.listen(0, "127.0.0.1", () => resolve());
});
const address = https.address();
const baseUrl = `https://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
let serial = 0;

function manager(options: { caFile?: string; url?: string } = {}): SupervisorManager {
  serial++;
  return new SupervisorManager({
    url: options.url ?? baseUrl,
    command: "",
    idleSec: 5,
    group: `tls-connection-${process.pid}-${serial}`,
    caFile: options.caFile,
    log: () => undefined,
  });
}

try {
  // ---- caFile getter：trim，空白等于未配置 ----
  {
    const m = manager({ caFile: `  ${pki.caFile}  ` });
    try {
      assert.strictEqual(m.caFile, pki.caFile, "caFile 应去掉首尾空白");
      assert.strictEqual(await m.probeUrl(baseUrl), true, "带 caFile 的 probeUrl 应可达（401 也算）");
      assert.strictEqual(await m.probeExternal(), true, "带 caFile 的 probeExternal 应可达");
    } finally {
      m.dispose();
    }
    const blank = manager({ caFile: "   " });
    try {
      assert.strictEqual(blank.caFile, undefined, "空白 caFile 等于未配置");
    } finally {
      blank.dispose();
    }
  }

  // ---- external ensure 带 caFile：直接就绪，不重试 ----
  {
    const m = manager({ caFile: pki.caFile });
    try {
      const info = await withTimeout(m.ensure({ target: "external", start: false }), 8_000, "ensure external with CA");
      assert.strictEqual(info.ownership, "external", "external ensure 的 ownership");
      assert.strictEqual(info.baseUrl, baseUrl, "external ensure 的 baseUrl");
    } finally {
      m.dispose();
    }
    console.log("tlsConnection: probeUrl / probeExternal / ensure(external) 带 caFile 可达 ✓");
  }

  // ---- 不带 CA：probeUrl / probeExternal / ensure 都报 untrusted（不能一直等） ----
  {
    const m = manager();
    try {
      assert.strictEqual(await tlsReason(m.probeUrl(baseUrl)), "untrusted", "probeUrl 无 CA 应抛 untrusted");
      assert.strictEqual(await tlsReason(m.probeExternal()), "untrusted", "probeExternal 无 CA 应抛 untrusted");
      assert.strictEqual(
        await tlsReason(withTimeout(m.ensure({ target: "external", start: false }), 8_000, "ensure external without CA")),
        "untrusted",
        "ensure(external) 无 CA 应原样拒绝 DshTlsError(untrusted)，而不是等到超时",
      );
    } finally {
      m.dispose();
    }
    console.log("tlsConnection: 无 CA 时 probeUrl / probeExternal / ensure(external) → untrusted ✓");
  }

  // ---- 无关 CA / 缺失 CA 文件 ----
  {
    const wrong = manager({ caFile: pki.otherCaFile });
    try {
      assert.strictEqual(await tlsReason(wrong.probeUrl(baseUrl)), "untrusted", "无关 CA 应为 untrusted");
      assert.strictEqual(await tlsReason(wrong.probeExternal()), "untrusted", "无关 CA 的 probeExternal 应为 untrusted");
    } finally {
      wrong.dispose();
    }

    const missing = manager({ caFile: join(isolatedRoot, "does-not-exist.pem") });
    try {
      assert.strictEqual(await tlsReason(missing.probeUrl(baseUrl)), "caFile", "缺失 CA 文件应为 caFile");
      assert.strictEqual(await tlsReason(missing.probeExternal()), "caFile", "缺失 CA 文件的 probeExternal 应为 caFile");
      assert.strictEqual(
        await tlsReason(withTimeout(missing.ensure({ target: "external", start: false }), 8_000, "ensure external missing CA")),
        "caFile",
        "ensure(external) 缺失 CA 应为 caFile",
      );
    } finally {
      missing.dispose();
    }
    console.log("tlsConnection: 无关 CA → untrusted、缺失 CA 文件 → caFile ✓");
  }

  // ---- 外部目标设为明文 HTTP 时不改原有行为（没有 caFile 也能 probe） ----
  {
    const plain = await import("node:http");
    const httpServer = plain.createServer((_req, res) => res.writeHead(403).end("forbidden"));
    await new Promise<void>((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(0, "127.0.0.1", () => resolve());
    });
    const httpAddress = httpServer.address();
    const httpUrl = `http://127.0.0.1:${typeof httpAddress === "object" && httpAddress ? httpAddress.port : 0}`;
    const m = manager({ url: httpUrl });
    try {
      assert.strictEqual(await m.probeUrl(httpUrl), true, "明文 HTTP 403 应可达");
      assert.strictEqual(await m.probeExternal(), true, "明文 HTTP 的 probeExternal 应可达");
      await delay(10);
    } finally {
      m.dispose();
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  }
} finally {
  https.closeAllConnections?.();
  await new Promise<void>((resolve) => https.close(() => resolve()));
  pki.dispose();
  if (previousSupervisorDir === undefined) delete process.env.DSH_CHAT_SUPERVISOR_DIR;
  else process.env.DSH_CHAT_SUPERVISOR_DIR = previousSupervisorDir;
  rmSync(isolatedRoot, { recursive: true, force: true });
}

console.log("\ntlsConnection: all assertions passed");
