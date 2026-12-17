/**
 * 离线断言：**选路**（`connectTarget.chooseTarget`）与归属 / CA 映射。
 *
 * 用 `priority` 表逐档验证外部优先的六档规则（前四档 `start: false`），并对 9 个布尔事实
 * 做 512 种全量组合穷举。`internalReady` 是已配置 + supervisor 存活 + 服务 TCP 可达的合成事实。
 * 运行：npm test（已登记到 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import {
  caFileForTarget,
  chooseTarget,
  describeFacts,
  externalStateOf,
  targetForOwnership,
  type DshTarget,
  type TargetCaFiles,
  type TargetFacts,
  type TargetPlan,
} from "../src/dsh/connectTarget";
import { createConnectionAttempts } from "../src/dsh/connectionAttempts";
import type { DshClient } from "../src/dsh/client";
import type { Ownership } from "../src/dsh/supervisorManager";

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`   ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

/** 一份"什么都没有"的事实，逐例覆盖其中几项。 */
function factsOf(patch: Partial<TargetFacts> = {}): TargetFacts {
  return {
    internalRunning: false,
    internalReady: false,
    internalConfigured: true,
    externalConfigured: false,
    externalReachable: false,
    desktopConfigured: false,
    desktopRunning: false,
    desktopAttachable: false,
    ...patch,
  };
}

const priority: Array<{ when: (f: TargetFacts) => boolean; plan?: TargetPlan }> = [
  { when: (f) => f.externalConfigured && (f.externalReachable || f.externalTlsReason !== undefined), plan: { target: "external", start: false } },
  { when: (f) => f.internalConfigured && f.internalReady, plan: { target: "internal", start: false } },
  { when: (f) => f.desktopConfigured && f.desktopAttachable, plan: { target: "desktop", start: false } },
  { when: (f) => f.internalConfigured && f.internalRunning, plan: { target: "internal", start: false } },
  { when: (f) => f.internalConfigured, plan: { target: "internal", start: true } },
  { when: (f) => f.desktopConfigured, plan: { target: "desktop", start: true } },
];

function planText(plan: TargetPlan | undefined): string {
  return plan ? `${plan.target}${plan.start ? "（启动）" : ""}` : "（没有可选项）";
}

// ---------- 全量组合穷举：9 个布尔事实（512 种）逐一对照优先级表 ----------
{
  const mismatches: string[] = [];
  const hits = priority.map(() => 0);
  let none = 0;
  for (let mask = 0; mask < 1 << 9; mask++) {
    const bit = (index: number): boolean => Boolean(mask & (1 << index));
    const [internalConfigured, supervisorAlive, serverAlive, externalConfigured, externalReachable, tlsError, desktopConfigured, desktopRunning, desktopAttachable] =
      Array.from({ length: 9 }, (_, index) => bit(index));
    const facts: TargetFacts = {
      internalConfigured,
      internalRunning: supervisorAlive,
      internalReady: internalConfigured && supervisorAlive && serverAlive,
      externalConfigured,
      externalReachable,
      ...(tlsError ? { externalTlsReason: "untrusted" as const } : {}),
      desktopConfigured,
      desktopRunning,
      desktopAttachable,
    };
    const hit = priority.findIndex((row) => row.when(facts));
    const expected = hit >= 0 ? priority[hit].plan : undefined;
    const actual = chooseTarget(facts);
    if (actual?.target !== expected?.target || actual?.start !== expected?.start) {
      mismatches.push(`${JSON.stringify(facts)} → ${planText(actual)}，应为 ${planText(expected)}`);
    }
    if (hit >= 0) hits[hit]++;
    else none++;
  }
  check("512 种布尔事实组合全部符合优先级表", mismatches.length === 0, mismatches.slice(0, 2).join(" | "));
  check("六档优先级与无目标在穷举中都被覆盖", hits.every((count) => count > 0) && none > 0, JSON.stringify({ hits, none }));
}

// ---------- 外部轴界面状态与日志诊断串 ----------
check("外部没配 → unconfigured", externalStateOf(factsOf()) === "unconfigured");
check("外部配了且可达 → reachable", externalStateOf(factsOf({ externalConfigured: true, externalReachable: true })) === "reachable");
check("外部配了但不可达 → unreachable", externalStateOf(factsOf({ externalConfigured: true })) === "unreachable");
check("外部 TLS 失败界面仍为 unreachable", externalStateOf(factsOf({ externalConfigured: true, externalTlsReason: "untrusted" })) === "unreachable");
check("未运行、外部不可达", describeFacts(factsOf({ externalConfigured: true })) === "内部=未运行，外部=不可达");
check("未配置与未运行分得开", describeFacts(factsOf()) === "内部=未运行，外部=未配置");
check(
  "未配置内部时不写残留运行态",
  describeFacts(factsOf({ internalConfigured: false, internalRunning: true, internalReady: true })) === "内部=未配置，外部=未配置",
);
check("仅 supervisor 存活单列，不写成运行中", describeFacts(factsOf({ internalRunning: true })) === "内部=仅守护进程存活，外部=未配置");
check("服务 TCP 可达 → 已就绪", describeFacts(factsOf({ internalRunning: true, internalReady: true })) === "内部=已就绪，外部=未配置");
check("外部 TLS 失败", describeFacts(factsOf({ externalConfigured: true, externalTlsReason: "untrusted" })) === "内部=未运行，外部=证书校验失败");
check(
  "配了桌面端才写桌面端状态",
  describeFacts(factsOf({ desktopConfigured: true, desktopRunning: true, desktopAttachable: true })) === "内部=未运行，外部=未配置，桌面端=可连接" &&
    describeFacts(factsOf({ desktopConfigured: true, desktopRunning: true })) === "内部=未运行，外部=未配置，桌面端=在跑但不可连接" &&
    describeFacts(factsOf({ desktopConfigured: true })) === "内部=未运行，外部=未配置，桌面端=未运行" &&
    !describeFacts(factsOf()).includes("桌面端"),
);

// ---------- 选路是纯函数：同一份冻结输入永远给同一份输出 ----------
{
  const facts = Object.freeze(factsOf({ externalConfigured: true, externalReachable: true }));
  const first = chooseTarget(facts);
  const second = chooseTarget({ ...facts });
  check("同样的事实 → 同样的结论", planText(first) === planText(second));
}

// ---------- 归属 / 目标 → CA 与工厂实参：共享表驱动 ----------
{
  const internalCaFile = "/certs/internal-ca.pem";
  const externalCaFile = "/certs/external-ca.pem";
  const both: TargetCaFiles = { internalCaFile, externalCaFile };
  type Row = { ownership: Ownership; target: DshTarget; files: TargetCaFiles | undefined; caFile: string | undefined };
  const rows: Row[] = [
    { ownership: "self", target: "internal", files: both, caFile: internalCaFile },
    { ownership: "peer", target: "internal", files: both, caFile: internalCaFile },
    { ownership: "external", target: "external", files: both, caFile: externalCaFile },
    { ownership: "desktop", target: "desktop", files: both, caFile: undefined },
    { ownership: "self", target: "internal", files: { externalCaFile }, caFile: undefined },
    { ownership: "external", target: "external", files: { internalCaFile }, caFile: undefined },
    { ownership: "peer", target: "internal", files: { internalCaFile: "   " }, caFile: undefined },
    { ownership: "external", target: "external", files: { externalCaFile: "" }, caFile: undefined },
    { ownership: "self", target: "internal", files: undefined, caFile: undefined },
    { ownership: "external", target: "external", files: undefined, caFile: undefined },
    { ownership: "desktop", target: "desktop", files: undefined, caFile: undefined },
  ];
  for (const row of rows) {
    const target = targetForOwnership(row.ownership);
    check(`归属 ${row.ownership} → ${row.target}`, target === row.target, target);
    const caFile = caFileForTarget(target, row.files ?? {});
    check(`CA(${row.target}, ${JSON.stringify(row.files)}) → ${row.caFile ?? "无"}`, caFile === row.caFile, String(caFile));
    const calls: Array<{ baseUrl: string; token: string | undefined; caFile: string | undefined }> = [];
    const attempts = createConnectionAttempts({
      stop: async () => false,
      teardownFollows: () => undefined,
      markStopped: () => undefined,
      clientSlot: { get: () => undefined, set: () => undefined },
      caFiles: row.files,
      createClient: (baseUrl, token, factoryCaFile) => {
        calls.push({ baseUrl, token, caFile: factoryCaFile });
        return {} as unknown as DshClient;
      },
      log: () => undefined,
    });
    const baseUrl = `https://${row.target}.example/`;
    const token = row.target === "internal" ? "start-token" : undefined;
    attempts.newClient(target, baseUrl, token);
    check(
      `newClient(${row.target}) 交给工厂的实参`,
      calls.length === 1 && calls[0].baseUrl === baseUrl && calls[0].token === token && calls[0].caFile === row.caFile,
      JSON.stringify(calls),
    );
  }
}

if (failures > 0) {
  console.error(`\n✗ 选路：${failures} 项未通过`);
  process.exitCode = 1;
} else {
  console.log(
    "\n✓ 选路（外部优先六档，含 512 种组合）与归属 / CA 映射、newClient 传参全通过",
  );
  assert.ok(true);
}
