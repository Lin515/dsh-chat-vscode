/**
 * supervisor 启动公告解析与本地监听线索的离线断言（零模型 token，不启动 DSH、不杀进程）。
 *
 * 覆盖 `src/supervisor/main.ts` 的 parseAnnouncement / announcementAfterMarker /
 * lastAnnouncedUrl / matchesListenerAddress / portOf：
 * - 官方 `dsh web:` 公告的 http 与 https 两种协议、IPv4 / IPv6、有 token 与无 token、
 *   带部署前缀及带日志前缀的行；
 * - 只认本次启动 marker 之后的公告，跳过 supervisor 自己的诊断与尾部回显；
 * - baseUrl 永远不含 token / 查询串，不接受带 userinfo 的公告；
 * - `portOf` 保持原有语义（只取 URL 里的显式端口）；端口兜底找监听者时，netstat 的本地
 *   地址列必须与公告的 host、port 同时匹配，公网地址不会命中本机恰好同端口的监听者，
 *   实际杀进程仍需 `looksLikeDsh` 的身份证据。
 *
 * 运行：npm test（由 esbuild.scripts.mjs 的 entries 登记）。
 */
import assert from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  announcementAfterMarker,
  lastAnnouncedUrl,
  matchesListenerAddress,
  parseAnnouncement,
  portOf,
} from "../src/supervisor/main";

// ---------- 1. parseAnnouncement：http / https / IPv4 / IPv6 / 无 token ----------
{
  assert.deepStrictEqual(parseAnnouncement("dsh web: http://127.0.0.1:3080/?token=abc_DEF-123"), {
    baseUrl: "http://127.0.0.1:3080",
    token: "abc_DEF-123",
  });
  assert.deepStrictEqual(parseAnnouncement("dsh web: https://100.64.0.1:3080/?token=tok"), {
    baseUrl: "https://100.64.0.1:3080",
    token: "tok",
  });
  assert.deepStrictEqual(parseAnnouncement("dsh web: https://[::1]:3443/?token=token-v6"), {
    baseUrl: "https://[::1]:3443",
    token: "token-v6",
  });
  assert.deepStrictEqual(parseAnnouncement("dsh web: http://[2001:db8::5]:3000/"), {
    baseUrl: "http://[2001:db8::5]:3000",
    token: undefined,
  });
  // 官方 authenticatedUrl 会给根地址加 token；公开地址（无端口/带部署前缀）同样可能出现。
  assert.deepStrictEqual(parseAnnouncement("dsh web: https://web.test/?token=first"), {
    baseUrl: "https://web.test",
    token: "first",
  });
  assert.deepStrictEqual(parseAnnouncement("dsh web: https://public.test/ui/?token=mounted"), {
    baseUrl: "https://public.test/ui",
    token: "mounted",
  });
  // 日志前缀（时间戳、拼接行）不影响识别。
  assert.deepStrictEqual(
    parseAnnouncement("20:30:35 dsh web: https://100.64.0.1:3080/?token=prefixed"),
    { baseUrl: "https://100.64.0.1:3080", token: "prefixed" },
  );
  assert.deepStrictEqual(
    parseAnnouncement("tail | dsh web: https://100.64.0.1:3080/?token=piped | more"),
    { baseUrl: "https://100.64.0.1:3080", token: "piped" },
  );
  // 无 token 与空 token 都不能把查询串混进 baseUrl。
  assert.deepStrictEqual(parseAnnouncement("dsh web: http://127.0.0.1:3080"), {
    baseUrl: "http://127.0.0.1:3080",
    token: undefined,
  });
  assert.deepStrictEqual(parseAnnouncement("dsh web: https://127.0.0.1:3080/?token="), {
    baseUrl: "https://127.0.0.1:3080",
    token: undefined,
  });
  // 其它查询参数与片段不进 baseUrl；token 只从 token 参数取。
  const withExtras = parseAnnouncement("dsh web: https://127.0.0.1:3443/ui/?x=1&token=SECRET&y=2#frag");
  assert.deepStrictEqual(withExtras, { baseUrl: "https://127.0.0.1:3443/ui", token: "SECRET" });
  assert.ok(!withExtras!.baseUrl.includes("SECRET") && !withExtras!.baseUrl.includes("token"));
}
console.log("supervisorAnnouncement: http/https、IPv4/IPv6、无 token 与部署前缀解析 ✓");

// ---------- 2. parseAnnouncement：不是公告 / 不可信的地址形状一律不认 ----------
{
  for (const line of [
    "dsh web: opening the default browser; pass --no-open to disable",
    "dsh web: listening on 0.0.0.0 over plain HTTP; restrict this port to a trusted proxy or network",
    "dsh web: ws://127.0.0.1:3080/?token=x",
    "dsh web: ftp://127.0.0.1:3080/?token=x",
    "dsh web: http://",
    "dsh web: https://[::1:3443/?token=x",
    "dsh web: https://user:pass@127.0.0.1:3443/?token=SECRET",
    "[supervisor] dsh 就绪：https://127.0.0.1:3443（token=有）",
    "dsh web: https://127.0.0.1:99999/?token=x",
  ]) {
    assert.strictEqual(parseAnnouncement(line), undefined, `不该解析成公告：${line}`);
  }
  // token 不进 baseUrl：对带凭据的合法公告也成立。
  const parsed = parseAnnouncement("dsh web: https://127.0.0.1:3443/?token=SUPER_SECRET");
  assert.ok(parsed);
  assert.strictEqual(parsed.baseUrl, "https://127.0.0.1:3443");
  assert.ok(!parsed.baseUrl.includes("SUPER_SECRET"));
}
console.log("supervisorAnnouncement: 非公告与带 userinfo 的地址不解析、baseUrl 不含凭据 ✓");

// ---------- 3. marker 隔离：只认最后一条 marker 之后的公告 ----------
{
  const marker = "--- dsh attempt abc123-xyz ---";
  const oldLine = "dsh web: http://127.0.0.1:1111/?token=OLD";
  const newLine = "dsh web: https://100.64.0.1:3080/?token=NEW";
  assert.deepStrictEqual(announcementAfterMarker(`${oldLine}\n`, marker), undefined);
  assert.deepStrictEqual(announcementAfterMarker(`${oldLine}\n${marker}\r\n${newLine}\r\n`, marker), {
    baseUrl: "https://100.64.0.1:3080",
    token: "NEW",
  });
  // marker 之后的历史回显（supervisor 诊断行 / 尾部回显）不能被当成新公告。
  const noise = [
    `[supervisor] dsh 就绪：http://127.0.0.1:1111（token=有）`,
    `[supervisor] dsh 日志尾部：${oldLine} | ${newLine}`,
  ].join("\n");
  assert.deepStrictEqual(announcementAfterMarker(`${oldLine}\n${marker}\n${noise}\n${newLine}\n`, marker), {
    baseUrl: "https://100.64.0.1:3080",
    token: "NEW",
  });
  assert.strictEqual(announcementAfterMarker(`${marker}\n${noise}\n`, marker), undefined);
  // 同一段里多次公告时取最后一条。
  const first = "dsh web: https://100.64.0.2:3081/?token=FIRST";
  assert.deepStrictEqual(announcementAfterMarker(`${marker}\n${first}\n${newLine}\n`, marker), {
    baseUrl: "https://100.64.0.1:3080",
    token: "NEW",
  });
}
console.log("supervisorAnnouncement: marker 隔离、跳过 supervisor 诊断与尾部回显 ✓");

// ---------- 4. lastAnnouncedUrl：取最后一条真实 dsh 公告的 baseUrl，不含 token ----------
{
  const dir = mkdtempSync(join(tmpdir(), "dsh-chat-announcement-"));
  try {
    const log = join(dir, "supervisor.log");
    writeFileSync(
      log,
      [
        "[supervisor] 启动自检（pid=1）",
        "dsh web: http://127.0.0.1:1111/?token=OLD",
        "[supervisor] dsh 日志尾部：dsh web: http://127.0.0.1:9999/?token=ECHO",
        "dsh web: https://100.64.0.1:3080/?token=NEW_SECRET",
        "[supervisor] dsh 日志尾部：dsh web: http://127.0.0.1:9999/?token=ECHO_AGAIN",
      ].join("\r\n") + "\r\n",
      "utf8",
    );
    const found = lastAnnouncedUrl(log);
    assert.strictEqual(found, "https://100.64.0.1:3080");
    assert.ok(!found!.includes("NEW_SECRET"));
    // 只有 supervisor 自己的回显、没有真实公告时找不到。
    const onlyEcho = join(dir, "echo.log");
    writeFileSync(onlyEcho, "[supervisor] dsh 日志尾部：dsh web: http://127.0.0.1:9999/?token=ECHO\n", "utf8");
    assert.strictEqual(lastAnnouncedUrl(onlyEcho), undefined);
    assert.strictEqual(lastAnnouncedUrl(join(dir, "missing.log")), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
console.log("supervisorAnnouncement: 日志里最后一条真实公告可恢复且不含 token ✓");

// ---------- 5. 端口兜底：netstat 本地地址列必须与公告 host、port 同时匹配 ----------
{
  // portOf 保持原语义：只从 URL 取显式端口，不按主机类型过滤（脚本/探针兼容）。
  assert.strictEqual(portOf("http://127.0.0.1:3080"), 3080);
  assert.strictEqual(portOf("https://[::1]:3443"), 3443);
  assert.strictEqual(portOf("https://dsh.example.com:8443/ui"), 8443);
  assert.strictEqual(portOf("https://127.0.0.1/"), undefined);
  assert.strictEqual(portOf(undefined), undefined);
  // 匹配：地址与端口都对上才算；[::1] 这种带方括号的 IPv6 本地地址同样可匹配。
  assert.strictEqual(matchesListenerAddress("127.0.0.1:3080", 3080, "127.0.0.1"), true);
  assert.strictEqual(matchesListenerAddress("100.64.0.1:3080", 3080, "100.64.0.1"), true);
  assert.strictEqual(matchesListenerAddress("[::1]:3443", 3443, "[::1]"), true);
  assert.strictEqual(matchesListenerAddress("0.0.0.0:3080", 3080, "0.0.0.0"), true);
  // 远程/公网公告不会命中本机同端口的监听者（地址不同、主机名对不上数字地址）。
  assert.strictEqual(matchesListenerAddress("127.0.0.1:3080", 3080, "100.64.0.2"), false);
  assert.strictEqual(matchesListenerAddress("127.0.0.1:3080", 3080, "100.64.0.1"), false);
  assert.strictEqual(matchesListenerAddress("127.0.0.1:443", 443, "dsh.example.com"), false);
  assert.strictEqual(matchesListenerAddress("127.0.0.1:3080", 3080, "dsh.example.com"), false);
  assert.strictEqual(matchesListenerAddress("[::1]:3443", 3443, "[::2]"), false);
  // 端口不同、只看其它列都不算；不传 host 时保留旧口径只比端口（只读探针用）。
  assert.strictEqual(matchesListenerAddress("127.0.0.1:3081", 3080, "127.0.0.1"), false);
  assert.strictEqual(matchesListenerAddress("127.0.0.1:3080", 3080), true);
  assert.strictEqual(matchesListenerAddress("127.0.0.1:3081", 3080), false);
}
console.log("supervisorAnnouncement: 端口兜底只匹配 netstat 本地地址列与公告 host、port，portOf 语义不变 ✓");

console.log("\nsupervisorAnnouncement: all assertions passed");
