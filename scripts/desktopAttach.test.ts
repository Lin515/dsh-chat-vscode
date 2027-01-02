/**
 * 离线断言：**桌面端内置服务的发现与接入**（`desktopSession.ts` / `processTable.ts` 的解析
 * 与 `desktopAttach.ts` 的编排）。
 *
 * 这一组不查真的进程表、不读真的凭据文件、不发真的 HTTP：系统那三件事都在 `DesktopDeps`
 * 后面，夹具给假实现。于是"没找到进程""密钥读不出来""票被拒""等不到就绪"这些分支都能逐条
 * 钉住——它们在真机上要么很难复现（要装桌面端、要故意弄坏凭据），要么代价很大（要等 30 秒
 * 超时）。真实的联调属需当次批准的探针（见 `docs/design-desktop.md`「验证方式」）。
 *
 * 覆盖五层：
 * 1. **认人**（命令行匹配 + 可执行文件收窄）；
 * 2. **找口**（回环筛选、多端口、四个平台解析器）；
 * 3. **发现与鉴权**（`discoverDesktopEndpoint` / `attachDesktopHost` 的多种结论，含已发现但暂未就绪）；
 * 4. **拉起并等就绪**（`startDesktopAndWait` 的四档收场：就绪 / 超时 / 用户叫停 /
 *    刚起来就退出；暂未就绪时继续轮询），以及给桌面端准备的**干净子进程环境**（`desktopLaunchEnv`）。
 *
 * 运行：npm test（已登记到 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  DesktopExitedError,
  DesktopNotReadyError,
  DesktopStartCancelledError,
  DesktopStartError,
  COOKIE_REUSE_MARGIN_MS,
  attachDesktopHost,
  desktopLaunchEnv,
  discoverDesktopEndpoint,
  productionDesktopDeps,
  startDesktopAndWait,
  waitForDesktopReady,
  type DesktopAttachResult,
  type DesktopCookieCache,
  type DesktopDeps,
} from "../src/dsh/desktopAttach";
import { StateLog } from "../src/dsh/stateLog";
import { SupervisorManager } from "../src/dsh/supervisorManager";
import {
  desktopAuthority,
  desktopBaseUrl,
  desktopHostPids,
  isDesktopHostCommand,
  isLoopbackAddress,
  loopbackPorts,
  loopbackRows,
} from "../src/dsh/desktopSession";
import {
  parseLsofListen,
  fetchListenPorts,
  parseNetstatListen,
  parsePsCommandLines,
  parseSsListen,
  parseWindowsCommandLines,
  parseWindowsListen,
} from "../src/dsh/processTable";

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`   ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** 合成密钥（43 个 base64url 字符 → 32 字节）。 */
const SECRET = "s".repeat(43);

/** 凭据文件的真实形态（值是合成串）。 */
const CREDENTIALS = [
  "records:",
  "  client-connection/browser-session:",
  "    kind: grant",
  "    payload:",
  "      version: 1",
  `      secret: ${SECRET}`,
  "  deepseek-account-platform/default:",
  "    payload:",
  "      token: nope",
  "",
].join("\n");

/** 桌面端可执行文件（中性夹具路径）。 */
const EXE = "C:\\Apps\\DSH Desktop\\dsh-desktop.exe";

/** Electron 传入入口、运行时目录、项目目录与默认运行时占位；监听参数由宿主内部设置。 */
const RUNTIME = "C:\\Apps\\DSH Desktop\\runtime";
const HOST_COMMAND =
  `"${EXE}" --expose-internals "${RUNTIME}\\node_modules\\@deepseek-ai\\dsh-desktop-host\\lib\\index.js" ` +
  `"${RUNTIME}" "C:\\Profiles\\desktop" ""`;

// ---------- 1. 认人 ----------

{
  check("带 dsh-desktop-host 签名的命令行认", isDesktopHostCommand(HOST_COMMAND));
  check("配了可执行文件时，同一条命令行也认（路径收窄通过）", isDesktopHostCommand(HOST_COMMAND, EXE));
  check("别的进程不认（没有签名）", !isDesktopHostCommand("node /usr/lib/dsh/apps/cli/lib/bin.js web"));
  check("配置的是另一份安装 → 不认（收窄的用途就是这个）", !isDesktopHostCommand(HOST_COMMAND, "D:\\Other\\dsh-desktop.exe"));
  check("收窄时大小写与分隔符都不敏感（Windows 口径）", isDesktopHostCommand(HOST_COMMAND, "c:/apps/dsh desktop/DSH-DESKTOP.EXE"));
  check("空白的可执行文件按「不收窄」处理", isDesktopHostCommand(HOST_COMMAND, "   "));

  const commandLines = new Map<number, string>([
    [42, "node /usr/lib/dsh/apps/cli/lib/bin.js web"],
    [7, HOST_COMMAND],
    [13, "electron --other-thing"],
    [3, HOST_COMMAND],
  ]);
  check("按 pid 取出全部候选并升序", JSON.stringify(desktopHostPids(commandLines, EXE)) === "[3,7]", JSON.stringify(desktopHostPids(commandLines, EXE)));
  check("没有候选时给空数组", desktopHostPids(new Map([[1, "node x"]]), EXE).length === 0);
}

// ---------- 2. 找口 ----------

{
  check("127.0.0.1 / 127.x 都是回环", isLoopbackAddress("127.0.0.1") && isLoopbackAddress("127.1.2.3"));
  check("::1 与 [::1] 都是回环", isLoopbackAddress("::1") && isLoopbackAddress("[::1]"));
  check("IPv4-mapped 形态也算回环", isLoopbackAddress("::ffff:127.0.0.1"));
  check("通配地址**不算**回环（那种部署不归这条支路接）", !isLoopbackAddress("0.0.0.0") && !isLoopbackAddress("::"));
  check("局域网地址不算", !isLoopbackAddress("192.168.1.5"));
  check("主机名不算（我们不解析名字）", !isLoopbackAddress("localhost"));

  const rows = loopbackRows([
    { address: "127.0.0.1", port: 5674 },
    { address: "127.0.0.1", port: 5674 },
    { address: "0.0.0.0", port: 3080 },
    { address: "127.0.0.1", port: 9 },
    { address: "192.168.1.5", port: 8080 },
    { address: "::1", port: 5675 },
    { address: "127.0.0.1", port: 0 },
  ]);
  check(
    "只留回环、去重、按端口升序（多端口都要留着逐个确认）",
    JSON.stringify(rows) === JSON.stringify([
      { address: "127.0.0.1", port: 9 },
      { address: "127.0.0.1", port: 5674 },
      { address: "::1", port: 5675 },
    ]),
    JSON.stringify(rows),
  );
  check("端口投影与行一致", JSON.stringify(loopbackPorts(rows)) === "[9,5674,5675]");
}

{
  check("IPv4 权威 = host:port", desktopAuthority("127.0.0.1", 5674) === "127.0.0.1:5674");
  check("IPv6 权威带方括号（URL.host 那一形）", desktopAuthority("::1", 5674) === "[::1]:5674");
  check("已经带方括号时不重复加", desktopAuthority("[::1]", 5674) === "[::1]:5674");
  check("权威小写化（官网验签时用 URL.host 重算）", desktopAuthority("LOCALHOST", 1) === "localhost:1");
  check("连接地址 = http:// + 权威", desktopBaseUrl("[::1]:5674") === "http://[::1]:5674");
}

// ---------- 3. 四个解析器 ----------

{
  const single = parseWindowsCommandLines(JSON.stringify({ ProcessId: 7, CommandLine: HOST_COMMAND }));
  check("CIM 单个对象也吃得下", single.get(7) === HOST_COMMAND);
  const many = parseWindowsCommandLines(
    JSON.stringify([
      { ProcessId: 7, CommandLine: HOST_COMMAND },
      { ProcessId: 8, CommandLine: null },
      { ProcessId: "9", CommandLine: "x" },
      { CommandLine: "no pid" },
    ]),
  );
  check("CIM 数组里丢掉形状不合格的行（受保护进程拿不到命令行）", many.size === 1 && many.has(7), JSON.stringify([...many.keys()]));

  const ps = parsePsCommandLines(["  1234 /usr/bin/node /x/dsh-desktop-host/lib/index.js", "  12  ps -A -o pid=,args=", "garbage"].join("\n"));
  check("ps 的 pid 与命令行分开", ps.get(1234)?.endsWith("dsh-desktop-host/lib/index.js") === true && ps.size === 2);

  const parents = new Map<number, number>();
  parseWindowsCommandLines(JSON.stringify({ ProcessId: 8, ParentProcessId: 7, CommandLine: null }), parents);
  const children = parsePsCommandLines("   9  8 node dsh web", parents);
  check("进程树：CIM 与 ps 分离父 PID，不混入命令行", parents.get(8) === 7 && parents.get(9) === 8 && children.get(9) === "node dsh web");
  const netstat = parseNetstatListen([
    "  TCP  [::1]:3080  [::]:0  LISTENING  9",
    "  TCP  127.0.0.1:3080  0.0.0.0:0  LISTENING  19",
    "  TCP  127.0.0.1:50101  127.0.0.1:3080  ESTABLISHED  8",
    "  TCP  127.0.0.1:3080abc  0.0.0.0:0  LISTENING  8",
    "  TCP  127.0.0.1:65536  0.0.0.0:0  LISTENING  8",
    "  TCP  127.0.0.1:0  0.0.0.0:0  LISTENING  8",
    "  TCP  localhost:3080  0.0.0.0:0  LISTENING  8",
  ].join("\n"), new Set([8, 9]));
  check("netstat 只认进程树内的本地监听列", netstat.length === 1 && netstat[0].address === "::1" && netstat[0].port === 3080);

  if (process.platform === "win32") {
    // 保留一个对照端口：PowerShell 回退在没有匹配项时可能查询失败，不能把 undefined 当成空列表。
    const target = createServer();
    const control = createServer();
    const listen = async (server: typeof target) => {
      await once(server.listen(0, "127.0.0.1"), "listening");
      const address = server.address();
      assert.ok(address && typeof address === "object");
      return address.port;
    };
    const query = async () => {
      const rows = await fetchListenPorts(process.pid);
      assert.ok(rows, "Windows 单进程监听端口查询失败");
      return rows.filter((row) => row.address === "127.0.0.1").map((row) => row.port);
    };
    try {
      const port = await listen(target);
      const other = await listen(control);
      const before = await query();
      check("Windows 单进程能同时查到两个监听端口", before.includes(port) && before.includes(other));
      await new Promise<void>((resolve) => target.close(() => resolve()));
      const after = await query();
      check("Windows 关闭目标端口后仍能查到对照端口", !after.includes(port) && after.includes(other));
    } finally {
      if (target.listening) target.close();
      if (control.listening) control.close();
    }
  }

  const win = parseWindowsListen(JSON.stringify({ LocalAddress: "127.0.0.1", LocalPort: 5674 }));
  check("Get-NetTCPConnection 单个对象", win.length === 1 && win[0].port === 5674 && win[0].address === "127.0.0.1");
  check(
    "Get-NetTCPConnection 数组",
    parseWindowsListen(JSON.stringify([{ LocalAddress: "127.0.0.1", LocalPort: 1 }, { LocalAddress: 5, LocalPort: 2 }])).length === 1,
  );

  const lsof = parseLsofListen(["p3812", "n127.0.0.1:5674", "p3812", "n[::1]:5675", "f23", "n*:80"].join("\n"));
  check(
    "lsof -F n 的地址行（IPv4 / IPv6 / 通配）",
    JSON.stringify(lsof) === JSON.stringify([
      { address: "127.0.0.1", port: 5674 },
      { address: "::1", port: 5675 },
      { address: "*", port: 80 },
    ]),
    JSON.stringify(lsof),
  );

  const ss = parseSsListen(
    [
      'LISTEN 0 511 127.0.0.1:5674 0.0.0.0:* users:(("node",pid=3812,fd=23))',
      'LISTEN 0 4096 127.0.0.53:53 0.0.0.0:* users:(("systemd-resolve",pid=700,fd=13))',
      'LISTEN 0 511 [::1]:5675 [::]:* users:(("DSH Chat Helper",pid=3812,fd=24))',
      "LISTEN 0 128 0.0.0.0:22 0.0.0.0:*",
    ].join("\n"),
    3812,
  );
  check(
    "ss 按 pid 过滤（别人的端口不要；进程名里有空格也认）",
    JSON.stringify(ss) === JSON.stringify([
      { address: "127.0.0.1", port: 5674 },
      { address: "::1", port: 5675 },
    ]),
    JSON.stringify(ss),
  );
}

// ---------- 4. 发现与鉴权 ----------

const UNAUTHORIZED = { status: 401, body: "unauthorized" };

/** 一份可用的假依赖（逐例覆盖其中几项）。 */
function depsOf(patch: Partial<DesktopDeps> = {}): DesktopDeps {
  return {
    executable: EXE,
    commandLines: async () => new Map([[7, HOST_COMMAND]]),
    listenPorts: async () => [{ address: "127.0.0.1", port: 5674 }],
    credentialText: () => CREDENTIALS,
    confirmDsh: async () => UNAUTHORIZED,
    verifyCookie: async () => "ok",
    now: () => 1_700_000_000_000,
    log: () => {},
    ...patch,
  };
}

/** 从票头里读回载荷（核对有效期用）。 */
function payloadOf(cookieHeader: string): Record<string, unknown> {
  const value = cookieHeader.slice(cookieHeader.indexOf("=") + 1);
  const body = value.split(".")[1];
  const padding = "=".repeat((4 - (body.length % 4)) % 4);
  return JSON.parse(Buffer.from(body.replaceAll("-", "+").replaceAll("_", "/") + padding, "base64").toString("utf8")) as Record<string, unknown>;
}

{
  const found = await discoverDesktopEndpoint(depsOf());
  check(
    "新版 401 unauthorized 认领成功：权威按实际绑定地址算",
    found?.authority === "127.0.0.1:5674" && found.baseUrl === "http://127.0.0.1:5674" && found.port === 5674,
    JSON.stringify(found),
  );
  check(
    "仍认旧版 DSH 认证提示",
    (await discoverDesktopEndpoint(depsOf({
      confirmDsh: async () => ({ status: 401, body: "dsh web authentication required; reopen the URL printed by dsh web.\n" }),
    })))?.port === 5674,
  );

  check("拿不到进程表 → 找不到（不猜）", (await discoverDesktopEndpoint(depsOf({ commandLines: async () => undefined }))) === undefined);
  let unrelatedProbes = 0;
  const unrelated = await attachDesktopHost(depsOf({
    commandLines: async () => new Map([[1, "node x"]]),
    confirmDsh: async () => { unrelatedProbes++; return UNAUTHORIZED; },
  }));
  check("无关进程即使会返回 401 unauthorized 也不探测", unrelated.kind === "not-running" && unrelatedProbes === 0);
  check("拿不到监听端口 → 找不到", (await discoverDesktopEndpoint(depsOf({ listenPorts: async () => undefined }))) === undefined);
  check("逐个确认：200 的端口不算 DSH", (await discoverDesktopEndpoint(depsOf({ confirmDsh: async () => ({ status: 200, body: "hello" }) }))) === undefined);
  check(
    "已识别宿主的端口仍不能接受任意 401 正文",
    (await discoverDesktopEndpoint(depsOf({ confirmDsh: async () => ({ status: 401, body: "nginx basic auth" }) }))) === undefined,
  );
  check(
    "401 且正文为空也认（正文读不到时不强求）",
    (await discoverDesktopEndpoint(depsOf({ confirmDsh: async () => ({ status: 401, body: "" }) })))?.port === 5674,
  );

  // **不能只取一个端口**：先试的那个不是 DSH，后面那个才是
  const tried: number[] = [];
  const twoPorts = await discoverDesktopEndpoint(
    depsOf({
      listenPorts: async () => [
        { address: "127.0.0.1", port: 9 },
        { address: "127.0.0.1", port: 5674 },
      ],
      confirmDsh: async (baseUrl) => {
        tried.push(Number(new URL(baseUrl).port));
        return new URL(baseUrl).port === "5674" ? { status: 401, body: "dsh web authentication required" } : { status: 200, body: "nope" };
      },
    }),
  );
  check("多端口逐个试，认到第二个", twoPorts?.port === 5674 && JSON.stringify(tried) === "[9,5674]", JSON.stringify(tried));

  // 认人收窄：候选进程不在配置的可执行文件下 → 一个都不认
  check(
    "配置了另一份安装时认不到（收窄生效）",
    (await discoverDesktopEndpoint(depsOf({ executable: "D:\\Other\\dsh-desktop.exe" }))) === undefined,
  );
}

{
  const attached = await attachDesktopHost(depsOf());
  check(
    "可连接：带票、带权威、带端点",
    attached.kind === "attached" &&
      attached.baseUrl === "http://127.0.0.1:5674" &&
      attached.cookie.startsWith("dsh-auth-") &&
      attached.cookie.includes("=v1."),
    JSON.stringify(attached),
  );

  check("没找到进程 → not-running", (await attachDesktopHost(depsOf({ commandLines: async () => undefined }))).kind === "not-running");
  check("读不到凭据文件 → no-credential", (await attachDesktopHost(depsOf({ credentialText: () => undefined }))).kind === "no-credential");
  check(
    "凭据文件里没有那条记录 → no-credential（不发无意义的探测）",
    (await attachDesktopHost(depsOf({ credentialText: () => "records:\n  other: 1", verifyCookie: async () => "ok" }))).kind === "no-credential",
  );
  let rejectedCalls = 0;
  const rejected = await attachDesktopHost(depsOf({
    verifyCookie: async () => {
      rejectedCalls++;
      return "rejected";
    },
  }));
  check("新版 401 只完成发现：验票拒绝两次才报 rejected", rejected.kind === "rejected" && rejectedCalls === 2);
  check(
    "验票时地址不可达 → not-running（不是「票被拒」）",
    (await attachDesktopHost(depsOf({ verifyCookie: async () => "unreachable" }))).kind === "not-running",
  );
  // 已发现端点但服务端一元方法还没就绪（HTTP 200 非 ok）：既不是"没在跑"，也不是"票被拒"。
  let notReadyVerifies = 0;
  const notReady = await attachDesktopHost(depsOf({
    verifyCookie: async () => {
      notReadyVerifies += 1;
      return "not-ready";
    },
  }));
  check(
    "验票暂未就绪 → not-ready（不当成 not-running，也不按被拒重签短票）",
    notReady.kind === "not-ready" && notReadyVerifies === 1,
    `${notReady.kind}/${String(notReadyVerifies)}`,
  );

  // 有效期阶梯：30 天被拒 → 重读密钥、改用 1 天再签（两处都要钉住）
  let reads = 0;
  let calls = 0;
  const retried = await attachDesktopHost(
    depsOf({
      credentialText: () => {
        reads += 1;
        return CREDENTIALS;
      },
      verifyCookie: async () => (++calls === 1 ? "rejected" : "ok"),
    }),
  );
  check("第一次被拒后重签一次就成功", retried.kind === "attached", retried.kind);
  check("被拒后**重读**凭据（服务端可能刚换掉记录）", reads === 2, String(reads));
  if (retried.kind === "attached") {
    const payload = payloadOf(retried.cookie);
    const lifetime = Number(payload.expiresAt) - Number(payload.issuedAt);
    check("重签用的是**短票**（1 天，配置项下限就是它）", lifetime === 86_400_000, String(lifetime));
  }

  const first = await attachDesktopHost(depsOf());
  if (first.kind === "attached") {
    const payload = payloadOf(first.cookie);
    check(
      "首次用的是 30 天（官方默认）",
      Number(payload.expiresAt) - Number(payload.issuedAt) === 30 * 86_400_000,
      String(Number(payload.expiresAt) - Number(payload.issuedAt)),
    );
  }
}

// ---------- 4b. 复用已签的票 ----------
// 桌面端把每张新票记成一条设备绑定（满有效期才清、每条都重写整份凭据文件）：
// 心跳每拍现签会把凭据文件撑到数 MB，所以同端点同密钥必须复用。

{
  const cache: DesktopCookieCache = {};
  let at = 1_700_000_000_000;
  let reads = 0;
  const seen: string[] = [];
  const deps = depsOf({
    cookieCache: cache,
    now: () => at,
    credentialText: () => {
      reads += 1;
      return CREDENTIALS;
    },
    verifyCookie: async (_baseUrl, cookie) => {
      seen.push(cookie);
      return "ok";
    },
  });
  const a = await attachDesktopHost(deps);
  at += 15_000;
  const b = await attachDesktopHost(deps);
  check(
    "同端点同密钥：第二次复用同一张票",
    a.kind === "attached" && b.kind === "attached" && a.cookie === b.cookie && seen.length === 2 && seen[0] === seen[1],
  );
  check("缓存不存密钥原文", !JSON.stringify(cache).includes(SECRET));

  // 临近过期（剩余不足余量）→ 重签
  at = 1_700_000_000_000 + 30 * 86_400_000 - COOKIE_REUSE_MARGIN_MS + 1;
  const c = await attachDesktopHost(deps);
  check("剩余有效期不足余量 → 重签", c.kind === "attached" && a.kind === "attached" && c.cookie !== a.cookie);

  // 换端口（桌面端重启）→ 重签
  const portDeps = { ...deps, listenPorts: async () => [{ address: "127.0.0.1", port: 6000 }] };
  const d = await attachDesktopHost(portDeps);
  check("换端口 → 按新权威重签", d.kind === "attached" && c.kind === "attached" && d.cookie !== c.cookie && cache.current?.authority === "127.0.0.1:6000");

  // 换密钥 → 重签
  const otherSecret = CREDENTIALS.replace(SECRET, "t".repeat(43));
  check("夹具里确实换了密钥", otherSecret !== CREDENTIALS);
  const e = await attachDesktopHost({
    ...portDeps,
    credentialText: () => {
      reads += 1;
      return otherSecret;
    },
  });
  check("换密钥 → 重签", e.kind === "attached" && d.kind === "attached" && e.cookie !== d.cookie);
  check("每次命中或未命中只读一次凭据（端口变化、临期不额外读）", reads === 5, `reads=${reads}`);
}

{
  // 复用的票被拒 → 丢缓存、改签新票（不算作阶梯的一次）
  const cache: DesktopCookieCache = {};
  let reads = 0;
  const base = depsOf({
    cookieCache: cache,
    credentialText: () => {
      reads += 1;
      return CREDENTIALS;
    },
  });
  const first = await attachDesktopHost(base);
  const calls: string[] = [];
  const again = await attachDesktopHost({
    ...base,
    // 时钟要走：同一毫秒现签出来的就是同一张票
    now: () => 1_700_000_000_000 + 60_000,
    verifyCookie: async (_baseUrl, cookie) => {
      calls.push(cookie);
      return first.kind === "attached" && cookie === first.cookie ? "rejected" : "ok";
    },
  });
  check(
    "复用票被拒 → 改签新票并成功",
    again.kind === "attached" &&
      first.kind === "attached" &&
      again.cookie !== first.cookie &&
      calls.length === 2 &&
      reads === 3,
    `calls=${calls.length} reads=${reads}`,
  );
  check("缓存换成新票", again.kind === "attached" && cache.current?.header === again.cookie);

  // 复用时地址不可达 → not-running，缓存保留（下个心跳再试，不白签新票）
  const kept = cache.current?.header;
  const gone = await attachDesktopHost({ ...base, verifyCookie: async () => "unreachable" });
  check("复用时不可达 → not-running 且缓存保留", gone.kind === "not-running" && cache.current?.header === kept);

  // 没给缓存 → 旧行为：每次现签
  const plain = depsOf();
  let t = 1_700_000_000_000;
  const p1 = await attachDesktopHost({ ...plain, now: () => t });
  t += 1;
  const p2 = await attachDesktopHost({ ...plain, now: () => t });
  check("没给缓存时每次现签", p1.kind === "attached" && p2.kind === "attached" && p1.cookie !== p2.cookie);
}

// 启动窗口里新签的票未被拒但**不代表已通过认证**（not-ready 只说明已发现服务且回包非 401/403）：
// 先缓存留待下一轮重验，轮询期间不重复签票制造设备绑定；真正通过仍以重验的 ok 为准。
{
  const cache: DesktopCookieCache = {};
  let verifies = 0;
  const seen: string[] = [];
  const base = depsOf({
    cookieCache: cache,
    verifyCookie: async (_baseUrl, cookie) => {
      seen.push(cookie);
      verifies += 1;
      return verifies === 1 ? "not-ready" : "ok";
    },
  });
  const booting = await attachDesktopHost(base);
  check(
    "首次验票暂未就绪：返回 not-ready，未确认的票先放进缓存留待重验",
    booting.kind === "not-ready" && cache.current?.header === seen[0],
    `${booting.kind}/${String(cache.current?.header === seen[0])}`,
  );
  const ready = await attachDesktopHost({ ...base, now: () => 1_700_000_000_000 + 1_000 });
  check(
    "下一轮重验复用同一张票并接上（不重复签票）",
    ready.kind === "attached" &&
      ready.cookie === seen[0] &&
      seen.length === 2 &&
      new Set(seen).size === 1,
    `kind=${ready.kind} calls=${String(seen.length)} distinct=${String(new Set(seen).size)}`,
  );
  const kept = cache.current?.header;
  const again = await attachDesktopHost({
    ...base,
    now: () => 1_700_000_000_000 + 2_000,
    verifyCookie: async () => "not-ready",
  });
  check("复用票暂未就绪 → not-ready 且缓存保留", again.kind === "not-ready" && cache.current?.header === kept);
}

// ---------- 4c. 生产验票判据：启动中的服务端错误不是「票被拒」 ----------
//
// 桌面端刚监听时认证提供者或 /api 方法可能还没挂上：前者让受保护路由回 401，
// 后者让一元调用回 HTTP 200 + result.ok === false（gateway/method-unavailable 等）。
// 只有 HTTP 401/403 才是"票被拒"；HTTP 200 的非 ok 回包（以及其它非 401/403 的 HTTP 应答）
// 是"已发现但还没就绪"，既不能当票被拒，也不能当"没在跑"；真正连不上才是 unreachable。
{
  let reply = {
    status: 200,
    body: JSON.stringify({
      type: "server-response",
      rpcId: "desktop-probe",
      result: { ok: false, error: { code: "gateway/method-unavailable", message: "not ready", details: {} } },
    }),
  };
  const server = createServer((_request, response) => {
    response.writeHead(reply.status, { "content-type": "application/json" });
    response.end(reply.body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${String(address.port)}`;
  const deps = productionDesktopDeps(EXE, () => {});
  try {
    const booting = await deps.verifyCookie(baseUrl, "dsh-auth-x=v1.a.b");
    reply = { status: 503, body: "service unavailable" };
    const unavailable = await deps.verifyCookie(baseUrl, "dsh-auth-x=v1.a.b");
    reply = { status: 401, body: "unauthorized" };
    const denied = await deps.verifyCookie(baseUrl, "dsh-auth-x=v1.a.b");
    reply = {
      status: 200,
      body: JSON.stringify({ type: "server-response", rpcId: "desktop-probe", result: { ok: true } }),
    };
    const ready = await deps.verifyCookie(baseUrl, "dsh-auth-x=v1.a.b");
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const closedAddress = closed.address();
    assert.ok(closedAddress !== null && typeof closedAddress === "object");
    const deadUrl = `http://127.0.0.1:${String(closedAddress.port)}`;
    await new Promise<void>((resolve) => closed.close(() => resolve()));
    const unreachable = await deps.verifyCookie(deadUrl, "dsh-auth-x=v1.a.b");
    check(
      "验票：HTTP 200 的 gateway 错误判为已发现但暂未就绪（不是票被拒，也不是没在跑）",
      booting === "not-ready",
      booting,
    );
    check("验票：服务端其它 HTTP 错误同样按暂未就绪处理", unavailable === "not-ready", unavailable);
    check("验票：HTTP 401 才是票被拒", denied === "rejected", denied);
    check("验票：HTTP 200 且 result.ok === true 才算通过", ready === "ok", ready);
    check("验票：真正连不上才按不可达处理", unreachable === "unreachable", unreachable);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// ---------- 4d. 桌面诊断按有限事件键去重 ----------
//
// 每类诊断只记上一条文案，而不是把完整动态日志累计进 Set：PID / 端点换到别的值才重新写，
// 回到更早的值（A→B→A）仍要重新写；进程表恢复、新一轮等待、探测类别改变、票缓存清理
// 也会让相同诊断重新出现，同时重复探测仍不刷屏。
{
  const lines: string[] = [];
  const state = new StateLog((line) => lines.push(line));
  let pids = [3, 7];
  let port = 5674;
  const deps = depsOf({
    logState: state,
    commandLines: async () => new Map(pids.map((pid) => [pid, HOST_COMMAND])),
    listenPorts: async () => [{ address: "127.0.0.1", port }],
  });
  const candidateLines = () => lines.filter((line) => line.includes("候选进程"));
  const endpointLines = () => lines.filter((line) => line.includes("认领端点"));
  await discoverDesktopEndpoint(deps);
  await discoverDesktopEndpoint(deps);
  check(
    "同一候选与端点重复探测：只写一次",
    candidateLines().length === 1 && endpointLines().length === 1,
    lines.join(" | "),
  );
  pids = [7];
  port = 6000;
  await discoverDesktopEndpoint(deps);
  pids = [3, 7];
  port = 5674;
  await discoverDesktopEndpoint(deps);
  check(
    "动态 PID / 端点变化各写一条，回到旧值（A→B→A）也重新写",
    candidateLines().length === 3 &&
      endpointLines().length === 3 &&
      candidateLines()[0] === candidateLines()[2] &&
      endpointLines()[0] === endpointLines()[2],
    lines.join(" | "),
  );
  pids = [];
  await discoverDesktopEndpoint(deps);
  pids = [3, 7];
  await discoverDesktopEndpoint(deps);
  check(
    "宿主消失后恢复：相同候选与端点再次出现也重新写",
    candidateLines().length === 4 && endpointLines().length === 4,
    lines.join(" | "),
  );
}

{
  const lines: string[] = [];
  const state = new StateLog((line) => lines.push(line));
  let table: Map<number, string> | undefined;
  const deps = depsOf({ logState: state, commandLines: async () => table });
  const tableLines = () => lines.filter((line) => line.includes("拿不到进程表"));
  await discoverDesktopEndpoint(deps);
  await discoverDesktopEndpoint(deps);
  check("拿不到进程表：连续探测只写一次", tableLines().length === 1, lines.join(" | "));
  table = new Map([[7, HOST_COMMAND]]);
  await discoverDesktopEndpoint(deps);
  table = undefined;
  await discoverDesktopEndpoint(deps);
  check("进程表恢复后再次拿不到：要重新写", tableLines().length === 2, lines.join(" | "));
}

{
  const lines: string[] = [];
  const state = new StateLog((line) => lines.push(line));
  const cache: DesktopCookieCache = {};
  let rejectCookie: string | undefined;
  let at = 1_700_000_000_000;
  const deps = depsOf({
    logState: state,
    cookieCache: cache,
    now: () => at,
    verifyCookie: async (_baseUrl, cookie) => (cookie === rejectCookie ? "rejected" : "ok"),
  });
  const first = await attachDesktopHost(deps);
  rejectCookie = cache.current?.header;
  at += 60_000;
  const second = await attachDesktopHost(deps);
  rejectCookie = cache.current?.header;
  at += 60_000;
  const third = await attachDesktopHost(deps);
  check(
    "复用票被拒 → 新票恢复后再次被拒：相同文案重新写",
    first.kind === "attached" &&
      second.kind === "attached" &&
      third.kind === "attached" &&
      first.cookie !== second.cookie &&
      second.cookie !== third.cookie &&
      lines.filter((line) => line.includes("复用的票被拒")).length === 2,
    lines.join(" | "),
  );
}

{
  const lines: string[] = [];
  const state = new StateLog((line) => lines.push(line));
  const deps = depsOf({ logState: state, verifyCookie: async () => "rejected" });
  await attachDesktopHost(deps);
  await attachDesktopHost(deps);
  check(
    "两次签票都被拒：同一轮各写一条，连续同样结论不重复刷屏",
    lines.filter((line) => line.includes("票被拒")).length === 2,
    lines.join(" | "),
  );
}

{
  const lines: string[] = [];
  const state = new StateLog((line) => lines.push(line));
  let probes = 0;
  const options = {
    deps: depsOf({ logState: state }),
    probe: async (): Promise<DesktopAttachResult> => {
      probes += 1;
      return probes % 2 === 1
        ? { kind: "not-ready" }
        : {
            kind: "attached",
            baseUrl: "http://127.0.0.1:5674",
            authority: "127.0.0.1:5674",
            port: 5674,
            cookie: "dsh-auth-x=v1.a.b",
          };
    },
    timeoutMs: 1_000,
    pollMs: 1,
    stopped: () => false,
    sleep: async () => {},
  };
  const launched = { exited: () => ({ code: 0 }) };
  await waitForDesktopReady(options, { launched });
  await waitForDesktopReady(options, { launched });
  check(
    "拉起的进程退出但宿主仍在：同一轮只写一次，下一轮等待仍要写",
    lines.filter((line) => line.includes("拉起的进程已退出")).length === 2,
    lines.join(" | "),
  );
}

{
  const lines: string[] = [];
  let kind: "rejected" | "ok" = "rejected";
  let table: Map<number, string> | undefined = new Map([[7, HOST_COMMAND]]);
  const manager = new SupervisorManager({
    supervisorCommandLines: async () => undefined,
    group: "desktop-log-state-test",
    url: "",
    command: "dsh web --port 0 --no-open",
    autoConnect: false,
    desktopExecutable: EXE,
    desktop: {
      commandLines: async () => table,
      listenPorts: async () => [{ address: "127.0.0.1", port: 5674 }],
      credentialText: () => CREDENTIALS,
      confirmDsh: async () => UNAUTHORIZED,
      verifyCookie: async () => kind,
      now: () => 1_700_000_000_000,
    },
    launcher: { async launch() { return { ok: true as const }; } } as never,
    log: (line) => lines.push(line),
  });
  const rejectedCount = () => lines.filter((line) => line.includes("票被拒（")).length;
  try {
    await manager.probeDesktop(true);
    check("管理器：首次被拒写两条（30 天与 1 天各一次）", rejectedCount() === 2, lines.join(" | "));
    await manager.probeDesktop(true);
    check("管理器：同一结论重复探测不重复写", rejectedCount() === 2, lines.join(" | "));
    table = undefined;
    await manager.probeDesktop(true);
    table = new Map([[7, HOST_COMMAND]]);
    await manager.probeDesktop(true);
    check("管理器：探测类别改变后同样诊断重新写", rejectedCount() === 4, lines.join(" | "));
    manager.dropDesktopProbe();
    await manager.probeDesktop(true);
    check("管理器：票缓存清理后同样诊断重新写", rejectedCount() === 6, lines.join(" | "));
    kind = "ok";
    await manager.probeDesktop(true);
    kind = "rejected";
    await manager.probeDesktop(true);
    check(
      "管理器：从就绪恢复后再被拒，同样诊断重新写",
      rejectedCount() === 8,
      lines.join(" | "),
    );
  } finally {
    manager.dispose();
  }
}

// ---------- 5. 拉起并等就绪 ----------

/** 一个会走的假时钟：`sleep` 推进它，`now` 读它。 */
function clockOf(): { now(): number; sleep(ms: number): Promise<void> } {
  let at = 1_700_000_000_000;
  return { now: () => at, sleep: async (ms: number) => void (at += ms) };
}

{
  const clock = clockOf();
  let launches = 0;
  let calls = 0;
  const late = await startDesktopAndWait({
    deps: depsOf({
      now: clock.now,
      // 第一次还没起来，拉起之后再探才认到
      commandLines: async () => (++calls >= 2 ? new Map([[7, HOST_COMMAND]]) : new Map()),
    }),
    launch: async (executable) => {
      launches += 1;
      assert.strictEqual(executable, EXE, "launch 拿到的是配置的可执行文件");
    },
    timeoutMs: 30_000,
    pollMs: 1_000,
    stopped: () => false,
    sleep: clock.sleep,
  });
  check("拉起后轮询到就绪（不是等固定时长）", late.kind === "attached" && launches === 1 && calls === 2, `${late.kind}/${String(launches)}/${String(calls)}`);
}

// 启动中的桌面端先回 401（认证提供者还没注册）随后就绪：轮询不能在第一轮就以 rejected 收场。
{
  const clock = clockOf();
  let verifies = 0;
  const recovered = await startDesktopAndWait({
    deps: depsOf({
      now: clock.now,
      verifyCookie: async () => (++verifies <= 2 ? "rejected" : "ok"),
    }),
    launch: async () => {},
    timeoutMs: 30_000,
    pollMs: 1_000,
    stopped: () => false,
    sleep: clock.sleep,
  });
  check(
    "早期票被拒后继续轮询：下一轮验票通过即接上",
    recovered.kind === "attached" && verifies === 3,
    `${recovered.kind}/${String(verifies)}`,
  );
}

// 启动后验票暂未就绪（HTTP 200 非 ok）：不是失败早退，继续轮询，并复用刚签的票。
{
  const clock = clockOf();
  const tickets: string[] = [];
  const started = clock.now();
  const result = await startDesktopAndWait({
    deps: depsOf({
      now: clock.now,
      cookieCache: {},
      verifyCookie: async (_baseUrl, cookie) => {
        tickets.push(cookie);
        return tickets.length === 1 ? "not-ready" : "ok";
      },
    }),
    launch: async () => {},
    timeoutMs: 30_000,
    pollMs: 1_000,
    stopped: () => false,
    sleep: clock.sleep,
  });
  check(
    "启动后验票暂未就绪：继续轮询到就绪，并复用同一张票",
    result.kind === "attached" &&
      tickets.length === 2 &&
      new Set(tickets).size === 1 &&
      clock.now() === started + 1_000,
    `${result.kind}/${String(tickets.length)}/${String(new Set(tickets).size)}`,
  );
}

// 持续暂未就绪到等待上限：按启动类失败收场（不是立刻失败，也不是把未就绪当没在跑）。
{
  const clock = clockOf();
  const started = clock.now();
  const tickets: string[] = [];
  let error: unknown;
  try {
    await startDesktopAndWait({
    deps: depsOf({
      now: clock.now,
      cookieCache: {},
      verifyCookie: async (_baseUrl, cookie) => {
        tickets.push(cookie);
        return "not-ready";
        },
      }),
      launch: async () => {},
      timeoutMs: 3_000,
      pollMs: 1_000,
      stopped: () => false,
      sleep: clock.sleep,
    });
  } catch (caught) {
    error = caught;
  }
  check(
    "持续暂未就绪到上限 → DesktopNotReadyError，且每轮复用同一张票",
    error instanceof DesktopNotReadyError &&
      clock.now() === started + 3_000 &&
      tickets.length === 4 &&
      new Set(tickets).size === 1,
    `${String(error)}/${String(tickets.length)}/${String(new Set(tickets).size)}`,
  );
}

// 暂未就绪的轮询途中用户叫停：迟到/后续的成功不能越过取消。
{
  const clock = clockOf();
  const started = clock.now();
  let stopped = false;
  let verifies = 0;
  let error: unknown;
  try {
    await startDesktopAndWait({
      deps: depsOf({
        now: clock.now,
        verifyCookie: async () => {
          verifies += 1;
          stopped = true;
          return "not-ready";
        },
      }),
      launch: async () => {},
      timeoutMs: 30_000,
      pollMs: 1_000,
      stopped: () => stopped,
      sleep: clock.sleep,
    });
  } catch (caught) {
    error = caught;
  }
  check(
    "暂未就绪轮询中用户叫停 → DesktopStartCancelledError（不进入下一轮）",
    error instanceof DesktopStartCancelledError && verifies === 1 && clock.now() === started,
    `${String(error)}/${String(verifies)}`,
  );
}

// 持续被拒到等待上限才定性：保留"票被拒"这份具体原因，不糊成"等不到就绪"；且确实等过。
{
  const clock = clockOf();
  const started = clock.now();
  let verifies = 0;
  const outcome = await startDesktopAndWait({
    deps: depsOf({
      now: clock.now,
      verifyCookie: async () => {
        verifies += 1;
        return "rejected";
      },
    }),
    launch: async () => {},
    timeoutMs: 3_000,
    pollMs: 1_000,
    stopped: () => false,
    sleep: clock.sleep,
  });
  check(
    "持续被拒到上限才定性为 rejected（保留原因）",
    outcome.kind === "rejected" && clock.now() >= started + 3_000 && verifies === 8,
    `${outcome.kind}/${String(clock.now() - started)}/${String(verifies)}`,
  );
}

{
  const clock = clockOf();
  let launched = false;
  let error: unknown;
  try {
    await startDesktopAndWait({
      deps: depsOf({ now: clock.now, commandLines: async () => new Map() }),
      launch: async () => {
        launched = true;
      },
      timeoutMs: 3_000,
      pollMs: 1_000,
      stopped: () => false,
      sleep: clock.sleep,
    });
  } catch (caught) {
    error = caught;
  }
  check("等不到就绪 → DesktopNotReadyError（启动类，不自动重试）", error instanceof DesktopNotReadyError, String(error));
  check("确实拉起过（失败发生在等待阶段，不是没拉）", launched);
}

{
  const clock = clockOf();
  let error: unknown;
  try {
    await startDesktopAndWait({
      deps: depsOf({ now: clock.now, commandLines: async () => new Map() }),
      launch: async () => {},
      timeoutMs: 30_000,
      pollMs: 1_000,
      // 第一轮探测之后用户点了「停止连接」
      stopped: () => true,
      sleep: clock.sleep,
    });
  } catch (caught) {
    error = caught;
  }
  check("用户叫停 → DesktopStartCancelledError（不是失败）", error instanceof DesktopStartCancelledError, String(error));
}

{
  let error: unknown;
  try {
    await startDesktopAndWait({
      deps: depsOf(),
      launch: async () => {
        throw new DesktopStartError("ENOENT");
      },
      timeoutMs: 30_000,
      pollMs: 1_000,
      stopped: () => false,
      sleep: async () => {},
    });
  } catch (caught) {
    error = caught;
  }
  check(
    "拉起失败直接抛（带 @desktopSpawnFailed:ENOENT 标记）",
    error instanceof DesktopStartError && String((error as Error).message).startsWith("@desktopSpawnFailed:"),
    String(error),
  );
  check(
    "DesktopStartError 把 detail 单独带出来（控制器报通知时不必去切字符串）",
    error instanceof DesktopStartError && error.detail === "ENOENT",
    error instanceof DesktopStartError ? error.detail : String(error),
  );
}

// 刚起来就退出：**不能**白等满 30 秒（进程都没了，等下去不会有任何变化）
{
  const clock = clockOf();
  const started = clock.now();
  let error: unknown;
  try {
    await startDesktopAndWait({
      deps: depsOf({ now: clock.now, commandLines: async () => new Map() }),
      launch: async () => ({ exited: () => ({ code: 1 }) }),
      timeoutMs: 30_000,
      pollMs: 1_000,
      stopped: () => false,
      sleep: clock.sleep,
    });
  } catch (caught) {
    error = caught;
  }
  check(
    "进程已退出且没有宿主进程在跑 → DesktopExitedError（带 @desktopExited:<code> 标记）",
    error instanceof DesktopExitedError &&
      error.code === 1 &&
      String((error as Error).message) === "@desktopExited:1",
    String(error),
  );
  check("一轮都没睡就报出来（不是等满上限）", clock.now() === started, String(clock.now() - started));
}

// 被信号杀死（拿不到退出码）：标记不带参数，文案那一档由界面省掉
{
  let error: unknown;
  try {
    await startDesktopAndWait({
      deps: depsOf({ commandLines: async () => new Map() }),
      launch: async () => ({ exited: () => ({ code: null }) }),
      timeoutMs: 30_000,
      pollMs: 1_000,
      stopped: () => false,
      sleep: async () => {},
    });
  } catch (caught) {
    error = caught;
  }
  check(
    "拿不到退出码时标记不带参数（@desktopExited）",
    error instanceof DesktopExitedError && String((error as Error).message) === "@desktopExited",
    String(error),
  );
}

// 单实例：已经在跑的那个桌面端把窗口聚焦走、拉起的进程随即退出——这时**不能**报失败
{
  const clock = clockOf();
  let calls = 0;
  const started = clock.now();
  const result = await startDesktopAndWait({
    deps: depsOf({
      now: clock.now,
      // 第 1 次（本轮发现）：还没有宿主进程；第 2 次（判退出）：已经认到了；第 3 次：就绪
      commandLines: async () => (++calls >= 2 ? new Map([[7, HOST_COMMAND]]) : new Map()),
    }),
    launch: async () => ({ exited: () => ({ code: 0 }) }),
    timeoutMs: 30_000,
    pollMs: 1_000,
    stopped: () => false,
    sleep: clock.sleep,
  });
  check(
    "退出但认到桌面端宿主进程（单实例聚焦已有窗口）→ 继续等，随后接上",
    result.kind === "attached" && calls === 3,
    `${result.kind}/${String(calls)}`,
  );
  check("这种情况才会睡一轮（下一轮就探到了）", clock.now() === started + 1_000, String(clock.now() - started));
}

// 拿不到进程表时保守判为"还有宿主在跑"：宁可多等，也不要把已在跑的那个报成失败
{
  const clock = clockOf();
  let error: unknown;
  try {
    await startDesktopAndWait({
      deps: depsOf({ now: clock.now, commandLines: async () => undefined }),
      launch: async () => ({ exited: () => ({ code: 1 }) }),
      timeoutMs: 3_000,
      pollMs: 1_000,
      stopped: () => false,
      sleep: clock.sleep,
    });
  } catch (caught) {
    error = caught;
  }
  check(
    "拿不到进程表 → 不早报，照旧走超时那一档",
    error instanceof DesktopNotReadyError,
    String(error),
  );
}

// 取消先于一切副作用与迟到成功；不能以「已连上」覆盖用户叫停。
{
  let launches = 0;
  await assert.rejects(startDesktopAndWait({
    deps: depsOf(),
    launch: async () => { launches += 1; },
    timeoutMs: 30_000, pollMs: 1_000, stopped: () => true, sleep: async () => {},
  }), DesktopStartCancelledError);
  check("启动前已取消时不调用 launch", launches === 0, String(launches));

  let stopped = false;
  await assert.rejects(startDesktopAndWait({
    deps: depsOf({ verifyCookie: async () => { stopped = true; return "ok"; } }),
    launch: async () => {},
    timeoutMs: 30_000, pollMs: 1_000, stopped: () => stopped, sleep: async () => {},
  }), DesktopStartCancelledError);
  check("发现与鉴权期间取消，迟到成功不能返回 attached", stopped);
}

// ---------- 6. 拉起桌面端时的子进程环境 ----------
//
// 扩展宿主自己带着 `ELECTRON_RUN_AS_NODE=1`（VS Code 就是这么起扩展宿主的），而 `spawn`
// 默认继承 `process.env`：桌面端可执行文件会因此**以纯 Node 方式启动**——没有窗口、REPL
// 的 stdin 一被 `ignore` 就立刻 EOF 退出，而 `spawn` 事件照旧报"创建成功"。这条断言钉住
// "交给桌面端的环境是洗过的"。
{
  const dirty: NodeJS.ProcessEnv = {
    PATH: "/usr/bin",
    ELECTRON_RUN_AS_NODE: "1",
    ELECTRON_NO_ATTACH_CONSOLE: "1",
    ELECTRON_FORCE_WINDOW_MENU_BAR: "1",
    ELECTRON_ENABLE_LOGGING: "1",
    ELECTRON_ENABLE_STACK_DUMPING: "1",
    NODE_OPTIONS: "--require ./probe.js",
  };
  const clean = desktopLaunchEnv(dirty);
  check(
    "清掉 ELECTRON_RUN_AS_NODE（留着它桌面端就是没有窗口的 Node）",
    !("ELECTRON_RUN_AS_NODE" in clean),
  );
  check(
    "另外四个 ELECTRON_* 变体一并清掉（换角色的变量一个都不留）",
    !["ELECTRON_NO_ATTACH_CONSOLE", "ELECTRON_FORCE_WINDOW_MENU_BAR", "ELECTRON_ENABLE_LOGGING", "ELECTRON_ENABLE_STACK_DUMPING"].some(
      (key) => key in clean,
    ),
  );
  check("NODE_OPTIONS 也清掉（开发期的注入不带进桌面端）", !("NODE_OPTIONS" in clean));
  check("别的变量原样保留（**只删不加**，桌面端要的是它自己的正常形态）", clean.PATH === "/usr/bin");
  check("不动调用方给的那份对象（返回的是副本）", dirty.ELECTRON_RUN_AS_NODE === "1");

  // 默认形参那一支：本进程真的带着那个变量时也必须清掉
  const saved = process.env.ELECTRON_RUN_AS_NODE;
  process.env.ELECTRON_RUN_AS_NODE = "1";
  check("默认取 process.env 时同样清掉", !("ELECTRON_RUN_AS_NODE" in desktopLaunchEnv()));
  if (saved === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
  else process.env.ELECTRON_RUN_AS_NODE = saved;
}

if (failures > 0) {
  console.error(`\n✗ 桌面端发现与接入：${failures} 项未通过`);
  process.exitCode = 1;
} else {
  console.log(
    "\n✓ 桌面端发现与接入（认人 / 找口 / 四个解析器 / 五种结论 / 拉起等就绪四档 / 暂未就绪轮询 / 子进程环境）全通过",
  );
  assert.ok(true);
}
