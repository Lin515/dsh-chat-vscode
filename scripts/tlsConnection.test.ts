/**
 * 离线验证 HTTPS 目标在 SupervisorManager 上的 TLS 语义（不启动真实 DSH / supervisor）。
 *
 * 用 [tlsTestCerts.ts](<tlsTestCerts.ts>) 现场生成的 CA / 服务器证书起本地 HTTPS，断言：
 *  - 内部与外部各用各自的 CA 配置（`internalCaFile` / `externalCaFile`），互不串用；
 *  - `probeUrl(baseUrl, target)` 显式按 target 选 CA：internal / external / desktop（无自定义 CA）；
 *    同一 URL 在相反 CA 配置下给出相反的隔离结论；
 *  - `probeExternal()` 与 `ensure({ target: "external" })` 的等待只使用外部 CA；
 *  - 不带 CA、无关 CA、缺失 CA 文件各自抛 `DshTlsError` 的 `untrusted` / `caFile`；
 *  - 两个 getter 都会 trim，空白等于未配置，旧 `caFile` 选项 / 属性已删除；
 *  - 明文 HTTP 即使配置了 CA 也照旧允许匿名探活（经理层不创建客户端、不发送凭据）。
 *
 * 运行：npm test（登记在 esbuild.scripts.mjs 的 entries）。
 */
import assert from "node:assert";
import { createServer as createHttpsServer } from "node:https";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import * as tls from "node:tls";
import { DshTlsError, asTlsError } from "../src/dsh/transport";
import { SupervisorManager } from "../src/dsh/supervisorManager";
import { STATE_VERSION, socketPathIn, supervisorDirectory, writeState } from "../src/dsh/supervisorProtocol";
import { createTestPki, issueTestServerCert, type TestPki } from "./tlsTestCerts";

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

async function listenHttps(cert: string, key: string): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createHttpsServer({ cert, key }, (_req, res) => {
    // 401 是真实 DSH 未带会话 cookie 时的根路径响应，同样应被认作“有服务”。
    res.writeHead(401, { "content-type": "text/plain" });
    res.end("auth required");
  });
  server.on("tlsClientError", () => undefined);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    url: `https://127.0.0.1:${port}`,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const pki: TestPki = createTestPki();
const otherServer = issueTestServerCert(pki.otherAuthority);
const serverA = await listenHttps(pki.serverCertPem, pki.serverKeyPem);
const serverB = await listenHttps(otherServer.certPem, otherServer.keyPem);
const baseUrl = serverA.url;
const otherBaseUrl = serverB.url;
const isolatedRoot = mkdtempSync(join(tmpdir(), "dsh-tls-connection-"));
const previousSupervisorDir = process.env.DSH_CHAT_SUPERVISOR_DIR;
process.env.DSH_CHAT_SUPERVISOR_DIR = isolatedRoot;
let serial = 0;

function manager(
  options: {
    internalCaFile?: string;
    externalCaFile?: string;
    trustSystemCertificates?: boolean;
    url?: string;
  } = {},
): SupervisorManager {
  serial++;
  return new SupervisorManager({
    url: options.url ?? baseUrl,
    command: "",
    idleSec: 5,
    group: `tls-connection-${process.pid}-${serial}`,
    internalCaFile: options.internalCaFile,
    externalCaFile: options.externalCaFile,
    trustSystemCertificates: options.trustSystemCertificates,
    log: () => undefined,
  });
}

try {
  // ---- 两个 getter：trim，空白等于未配置；旧 caFile 已删除 ----
  {
    const m = manager({
      internalCaFile: `  ${pki.caFile}  `,
      externalCaFile: `\t${pki.otherCaFile}\n`,
    });
    try {
      assert.strictEqual(m.internalCaFile, pki.caFile, "internalCaFile 应去掉首尾空白");
      assert.strictEqual(m.externalCaFile, pki.otherCaFile, "externalCaFile 应去掉首尾空白");
      assert.strictEqual("caFile" in m, false, "旧的 caFile 属性已删除");
      assert.strictEqual(
        (m as unknown as { caFile?: unknown }).caFile,
        undefined,
        "旧的 caFile getter 不再暴露",
      );
      assert.strictEqual(await m.probeUrl(baseUrl, "internal"), true, "带 internalCaFile 的 internal probeUrl 应可达（401 也算）");
      assert.strictEqual(
        await tlsReason(m.probeUrl(baseUrl, "external")),
        "untrusted",
        "只有 internalCaFile 时 external probeUrl 不共享那份 CA",
      );
    } finally {
      m.dispose();
    }

    const blank = manager({ internalCaFile: "   ", externalCaFile: "\t\n " });
    try {
      assert.strictEqual(blank.internalCaFile, undefined, "空白 internalCaFile 等于未配置");
      assert.strictEqual(blank.externalCaFile, undefined, "空白 externalCaFile 等于未配置");
    } finally {
      blank.dispose();
    }

    const legacy = new SupervisorManager({
      url: baseUrl,
      command: "",
      idleSec: 5,
      group: `tls-connection-legacy-${process.pid}`,
      caFile: pki.caFile,
      log: () => undefined,
    } as never);
    try {
      assert.strictEqual(legacy.internalCaFile, undefined, "旧 caFile 不再映射到 internalCaFile");
      assert.strictEqual(legacy.externalCaFile, undefined, "旧 caFile 不再映射到 externalCaFile");
      assert.strictEqual(
        await tlsReason(legacy.probeUrl(baseUrl, "external")),
        "untrusted",
        "只传旧 caFile 不会获得自定义 CA 信任",
      );
    } finally {
      legacy.dispose();
    }
    console.log("tlsConnection: internalCaFile / externalCaFile getter、trim 与旧 caFile 删除 ✓");
  }

  // ---- 系统证书库开关：默认开启，关闭后 probeUrl 不再取运行时 default / system，额外 CA 文件不受影响 ----
  {
    const defaultBefore = tls.getCACertificates("default");
    const pkiCaPem = readFileSync(pki.caFile, "utf8");
    tls.setDefaultCACertificates([...defaultBefore, pkiCaPem]);
    try {
      const on = manager();
      try {
        assert.strictEqual(on.trustSystemCertificates, true, "未传开关时默认开启系统证书库");
        assert.strictEqual(
          await on.probeUrl(baseUrl, "internal"),
          true,
          "默认开启时 probeUrl 使用含运行时 default CA 的信任列表",
        );
      } finally {
        on.dispose();
      }
      const off = manager({ trustSystemCertificates: false });
      try {
        assert.strictEqual(off.trustSystemCertificates, false, "关闭开关后 getter 返回 false");
        assert.strictEqual(
          await tlsReason(off.probeUrl(baseUrl, "internal")),
          "untrusted",
          "关闭后 probeUrl 不再信任只存在于运行时 default 的 CA",
        );
      } finally {
        off.dispose();
      }
      const offWithFile = manager({ trustSystemCertificates: false, internalCaFile: pki.caFile });
      try {
        assert.strictEqual(
          await offWithFile.probeUrl(baseUrl, "internal"),
          true,
          "关闭系统证书库后对应目标配置的额外 CA 文件仍生效",
        );
      } finally {
        offWithFile.dispose();
      }
    } finally {
      tls.setDefaultCACertificates(defaultBefore);
    }
    console.log("tlsConnection: trustSystemCertificates 默认开启、关闭后 probeUrl 不取 default / system，额外 CA 文件仍生效 ✓");
  }

  // ---- 同一 URL + 不同 CA：internal / external / desktop 三条目标路径互相隔离 ----
  {
    // serverA 的证书由 pki 的 CA 签发；externalCaFile 指向另一份无关 CA。
    const m = manager({
      url: baseUrl,
      internalCaFile: pki.caFile,
      externalCaFile: pki.otherCaFile,
    });
    try {
      assert.strictEqual(await m.probeUrl(baseUrl, "internal"), true, "internal 用 internalCaFile 可达同一 URL");
      assert.strictEqual(
        await tlsReason(m.probeUrl(baseUrl, "external")),
        "untrusted",
        "同一 URL 的 external 目标用 externalCaFile（无关 CA）→ untrusted",
      );
      assert.strictEqual(
        await tlsReason(m.probeUrl(baseUrl, "desktop")),
        "untrusted",
        "desktop 目标不读取任何自定义 CA（即使 internalCaFile 正确）",
      );
      assert.strictEqual(await tlsReason(m.probeExternal()), "untrusted", "probeExternal 固定使用 externalCaFile");
      assert.strictEqual(
        await tlsReason(withTimeout(m.ensure({ target: "external", start: false }), 8_000, "ensure external wrong CA")),
        "untrusted",
        "外部等待用 externalCaFile：无关 CA 立刻报 untrusted，不会一直等",
      );
    } finally {
      m.dispose();
    }

    // 相同 URL、换过来配置：internalCaFile 无关，externalCaFile 正确。
    const swapped = manager({
      url: baseUrl,
      internalCaFile: pki.otherCaFile,
      externalCaFile: pki.caFile,
    });
    try {
      assert.strictEqual(
        await tlsReason(swapped.probeUrl(baseUrl, "internal")),
        "untrusted",
        "internal 目标只能用 internalCaFile（externalCaFile 正确也不串用）",
      );
      assert.strictEqual(await swapped.probeUrl(baseUrl, "external"), true, "external 目标用 externalCaFile 可达同一 URL");
      assert.strictEqual(
        await tlsReason(swapped.probeUrl(baseUrl, "desktop")),
        "untrusted",
        "desktop 仍不共享 externalCaFile",
      );
      assert.strictEqual(await swapped.probeExternal(), true, "probeExternal 在 externalCaFile 正确时可达");
      const info = await withTimeout(
        swapped.ensure({ target: "external", start: false }),
        8_000,
        "ensure external with externalCaFile",
      );
      assert.strictEqual(info.ownership, "external", "external ensure 的 ownership");
      assert.strictEqual(info.baseUrl, baseUrl, "external ensure 的 baseUrl");
    } finally {
      swapped.dispose();
    }
    console.log("tlsConnection: 同一 URL 下 internal / external / desktop 的 CA 隔离与外部等待 ✓");
  }

  // ---- 另一份 CA 签发的服务器：externalCaFile 真正生效，内部配置错误不影响外部 ----------------
  {
    const m = manager({
      url: otherBaseUrl,
      internalCaFile: pki.caFile,
      externalCaFile: pki.otherCaFile,
    });
    try {
      assert.strictEqual(
        await tlsReason(m.probeUrl(otherBaseUrl, "internal")),
        "untrusted",
        "另一 CA 签发的服务端证书不被 internalCaFile 信任",
      );
      assert.strictEqual(await m.probeUrl(otherBaseUrl, "external"), true, "同一 URL 的 external 目标信任 otherCaFile");
      assert.strictEqual(await m.probeExternal(), true, "另一 CA 签发时 probeExternal 也可达");
      const info = await withTimeout(
        m.ensure({ target: "external", start: false }),
        8_000,
        "ensure external with other authority",
      );
      assert.strictEqual(info.baseUrl, otherBaseUrl, "另一 CA 下的 external ensure baseUrl");
    } finally {
      m.dispose();
    }
    console.log("tlsConnection: 不同 CA 签发的服务器在 externalCaFile 下可达 ✓");
  }

  // ---- 无 CA / 无关 CA / 缺失 CA 文件：每个目标只看自己的那份配置 ----
  {
    const none = manager();
    try {
      assert.strictEqual(await tlsReason(none.probeUrl(baseUrl, "internal")), "untrusted", "无 CA 的 internal probe 应 untrusted");
      assert.strictEqual(await tlsReason(none.probeUrl(baseUrl, "external")), "untrusted", "无 CA 的 external probe 应 untrusted");
      assert.strictEqual(await tlsReason(none.probeUrl(baseUrl, "desktop")), "untrusted", "无 CA 的 desktop probe 应 untrusted");
      assert.strictEqual(await tlsReason(none.probeExternal()), "untrusted", "无 CA 的 probeExternal 应 untrusted");
      assert.strictEqual(
        await tlsReason(withTimeout(none.ensure({ target: "external", start: false }), 8_000, "ensure external without CA")),
        "untrusted",
        "ensure(external) 无 CA 应原样拒绝 DshTlsError(untrusted)，而不是等到超时",
      );
    } finally {
      none.dispose();
    }

    const wrong = manager({ internalCaFile: pki.otherCaFile, externalCaFile: pki.otherCaFile });
    try {
      assert.strictEqual(await tlsReason(wrong.probeUrl(baseUrl, "internal")), "untrusted", "internal 无关 CA 应 untrusted");
      assert.strictEqual(await tlsReason(wrong.probeUrl(baseUrl, "external")), "untrusted", "external 无关 CA 应 untrusted");
      assert.strictEqual(await tlsReason(wrong.probeExternal()), "untrusted", "无关 CA 的 probeExternal 应 untrusted");
    } finally {
      wrong.dispose();
    }

    const missingPath = join(isolatedRoot, "does-not-exist.pem");
    const internalMissing = manager({ internalCaFile: missingPath, externalCaFile: pki.caFile });
    try {
      assert.strictEqual(await tlsReason(internalMissing.probeUrl(baseUrl, "internal")), "caFile", "internal 缺失 CA 应为 caFile");
      assert.strictEqual(await internalMissing.probeUrl(baseUrl, "external"), true, "internal 缺失 CA 不影响 external 的 probeUrl");
      assert.strictEqual(await internalMissing.probeExternal(), true, "internal 缺失 CA 不影响 probeExternal");
    } finally {
      internalMissing.dispose();
    }

    const externalMissing = manager({ internalCaFile: pki.caFile, externalCaFile: missingPath });
    try {
      assert.strictEqual(await externalMissing.probeUrl(baseUrl, "internal"), true, "external 缺失 CA 不影响 internal 的 probeUrl");
      assert.strictEqual(await tlsReason(externalMissing.probeUrl(baseUrl, "external")), "caFile", "external 缺失 CA 应为 caFile");
      assert.strictEqual(await tlsReason(externalMissing.probeExternal()), "caFile", "external 缺失 CA 的 probeExternal 应为 caFile");
      assert.strictEqual(
        await tlsReason(withTimeout(externalMissing.ensure({ target: "external", start: false }), 8_000, "ensure external missing CA")),
        "caFile",
        "ensure(external) 外部 CA 缺失应为 caFile",
      );
    } finally {
      externalMissing.dispose();
    }
    console.log("tlsConnection: 无 CA → untrusted、无关 CA → untrusted、缺失 CA 文件按目标报 caFile ✓");
  }

  // ---- 明文 HTTP：即使配置了 CA 也允许匿名探活，不创建客户端也不弹确认 ----
  {
    const plain = await import("node:http");
    const httpServer = plain.createServer((_req, res) => res.writeHead(403).end("forbidden"));
    await new Promise<void>((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(0, "127.0.0.1", () => resolve());
    });
    const httpAddress = httpServer.address();
    const httpUrl = `http://127.0.0.1:${typeof httpAddress === "object" && httpAddress ? httpAddress.port : 0}`;
    const m = manager({ url: httpUrl, internalCaFile: pki.caFile, externalCaFile: pki.otherCaFile });
    try {
      assert.strictEqual(await m.probeUrl(httpUrl, "internal"), true, "明文 HTTP 的 internal 匿名探测应可达（403 也算）");
      assert.strictEqual(await m.probeUrl(httpUrl, "external"), true, "明文 HTTP 的 external 匿名探测应可达");
      assert.strictEqual(await m.probeUrl(httpUrl, "desktop"), true, "明文 HTTP 的 desktop 匿名探测应可达");
      assert.strictEqual(await m.probeExternal(), true, "配置了 CA 也不影响明文 HTTP 的 probeExternal");
      const info = await withTimeout(m.ensure({ target: "external", start: false }), 8_000, "ensure plain external");
      assert.strictEqual(info.baseUrl, httpUrl, "明文 HTTP 的 external ensure 应正常等待并返回");
      await delay(10);
    } finally {
      m.dispose();
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    console.log("tlsConnection: 配置 CA 的明文 HTTP 匿名探活与外部等待照常 ✓");
  }

  // ---- freshToken(expectedBaseUrl)：只把会合同 origin 的启动令牌交给当前要访问的地址 ----
  {
    const group = `tls-fresh-token-${process.pid}-${serial + 1}`;
    const dir = supervisorDirectory(group);
    const stateBase = "http://127.0.0.1:45678/prefix";
    writeState(dir, {
      version: STATE_VERSION,
      supervisorPid: 1,
      startedAt: 1,
      baseUrl: stateBase,
      token: "rendezvous-token",
      command: "dsh web",
      idleSec: 10,
      socket: socketPathIn(dir, group),
      starting: false,
    });
    const m = new SupervisorManager({
      url: "",
      command: "",
      idleSec: 5,
      group,
      log: () => undefined,
    });
    try {
      assert.strictEqual(m.freshToken("http://127.0.0.1:45678/other"), "rendezvous-token", "同 origin（路径不同）返回令牌");
      assert.strictEqual(m.freshToken("http://127.0.0.1:45678/"), "rendezvous-token", "同 origin 的根路径返回令牌");
      assert.strictEqual(m.freshToken("http://127.0.0.1:45679/prefix"), undefined, "端口不同（origin 不同）不返回令牌");
      assert.strictEqual(m.freshToken("https://127.0.0.1:45678/prefix"), undefined, "协议不同（origin 不同）不返回令牌");
      assert.strictEqual(m.freshToken("http://localhost:45678/prefix"), undefined, "主机不同（origin 不同）不返回令牌");
      assert.strictEqual(m.freshToken("not a url"), undefined, "无法解析的期望地址不返回令牌");
    } finally {
      m.dispose();
    }

    writeState(dir, {
      version: STATE_VERSION,
      supervisorPid: 1,
      startedAt: 1,
      baseUrl: stateBase,
      command: "dsh web",
      idleSec: 10,
      socket: socketPathIn(dir, group),
      starting: false,
    });
    const noToken = new SupervisorManager({ url: "", command: "", idleSec: 5, group, log: () => undefined });
    try {
      assert.strictEqual(noToken.freshToken(stateBase), undefined, "会合状态没有令牌时返回 undefined");
    } finally {
      noToken.dispose();
    }
    console.log("tlsConnection: freshToken 只返回同 origin 的会合令牌 ✓");
  }
} finally {
  await serverA.close();
  await serverB.close();
  pki.dispose();
  if (previousSupervisorDir === undefined) delete process.env.DSH_CHAT_SUPERVISOR_DIR;
  else process.env.DSH_CHAT_SUPERVISOR_DIR = previousSupervisorDir;
  rmSync(isolatedRoot, { recursive: true, force: true });
}

console.log("\ntlsConnection: all assertions passed");
