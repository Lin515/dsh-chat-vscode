/**
 * 【探针定位】工具型 · 零 token —— 在隔离 home 里新建空会话，检验面板数据源的线格式，不发消息。
 *   node build/panels-probe.mjs
 *
 * 在仓库根目录运行（`fileReferences/list` 用 `src` 作查询）。空会话足以验证后台任务流的首帧；
 * 只有明确收到 `{type:'rows', jobs:[]}` 才算空名册，不要求启动任务或产生子代理。
 */
// 必须排在最前：会合目录与 DSH_HOME 都指到本次探针专用的临时目录（见 supervisorProbeEnv）。
import { PROBE_SUPERVISOR_ROOT } from "./supervisorProbeEnv";
import { DshClient } from "../src/dsh/client";
import { jobItemsFromWire, jobRowsFromFrame } from "../src/dsh/jobView";
import { SupervisorManager } from "../src/dsh/supervisorManager";

if (!PROBE_SUPERVISOR_ROOT || !/dsh-chat-sup-probe-/.test(PROBE_SUPERVISOR_ROOT)) {
  process.stderr.write(`[panels] 隔离失效：会合根目录=${PROBE_SUPERVISOR_ROOT}\n`);
  process.exit(2);
}

async function probeJobs(client: DshClient, sessionId: string): Promise<string> {
  let handle: ReturnType<DshClient["followJobs"]> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("12s 内没有收到 job/list 的 rows 帧")), 12_000);
      handle = client.followJobs(sessionId, {
        onItem: (value) => {
          const rows = jobRowsFromFrame(value);
          if (!rows) return;
          const jobs = jobItemsFromWire(rows);
          if (jobs.length !== rows.length) {
            reject(new Error("job/list 的 rows 帧包含缺少 id 的任务"));
            return;
          }
          resolve(`名册有 ${jobs.length} 个任务${jobs.length ? ` → ${jobs.map((j) => `${j.kind}:${j.status}`).join(", ")}` : ""}`);
        },
        onEnd: () => reject(new Error("job/list 在发出 rows 帧之前结束")),
        onError: (error) => reject(new Error(`${error.code} ${error.message}`)),
      });
    });
  } finally {
    clearTimeout(timer);
    handle?.cancel();
  }
}

async function verifyPanels(client: DshClient, sessionId: string): Promise<number> {
  let failures = 0;
  const check = async (label: string, run: () => Promise<string>) => {
    try {
      console.log(`✓ ${label}：${await run()}`);
    } catch (error) {
      failures += 1;
      console.log(`✗ ${label}：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  await check("commands/list（斜杠命令菜单）", async () => {
    const rows = await client.request<{ name: string }[]>("commands/list", { agentId: sessionId });
    const names = (rows ?? []).map((r) => `/${r.name}`);
    if (!names.length) throw new Error("返回空列表");
    return `${names.length} 条 → ${names.slice(0, 8).join(" ")}`;
  });

  await check("fileReferences/list（@ 提及）", async () => {
    const rows = await client.request<{ kind: string; path: string }[]>("fileReferences/list", {
      agentId: sessionId,
      query: "src",
    });
    const files = (rows ?? []).filter((r) => r.kind === "file").length;
    const dirs = (rows ?? []).filter((r) => r.kind === "directory").length;
    if (!rows?.length) throw new Error("返回空列表");
    return `${rows.length} 条（文件 ${files} / 目录 ${dirs}）→ ${rows.slice(0, 4).map((r) => r.path).join(", ")}`;
  });

  await check("session/projections 的 subagentCatalog（子代理面板）", async () => {
    const result = await client.sessionProjections(sessionId);
    const children = result?.values?.subagentCatalog;
    if (children === undefined) return "空会话未提供子代理目录，跳过";
    if (!Array.isArray(children)) throw new Error("subagentCatalog 不是数组");
    return `${children.length} 个子代理`;
  });

  // 密钥写入的 ref 属于 CredentialRef 空间（POSIX 环境变量名），
  // 而 schema 里 role=credential-ref 的字段（如 apiKeyEnv）就是那个名字。
  await check("credentials/describe（密钥 ref 格式）", async () => {
    const described = await client.settingsDescribe();
    const ns = (described.namespaces ?? []).find((item: any) => (item.secrets ?? []).length > 0) as any;
    if (!ns) return "本机没有带密钥的命名空间，跳过";

    const refsFromSchema = new Set<string>();
    const collect = (node: any) => {
      for (const child of Object.values<any>(node?.refs ?? {})) {
        if (child?.meta?.role === "credential-ref" && typeof child.meta.default === "string") {
          refsFromSchema.add(child.meta.default);
        }
        if (child?.refs) collect(child);
      }
    };
    collect(ns.schema);
    const candidates = [...refsFromSchema, "DEEPSEEK_API_KEY"];

    for (const ref of candidates) {
      try {
        const result = await client.request<unknown>("credentials/describe", { refs: [ref] });
        console.log(`     ref="${ref}" → ${JSON.stringify(result)}`);
      } catch (error) {
        console.log(`     ref="${ref}" → 失败：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return `试了 ${candidates.length} 个候选 ref`;
  });

  await check("job/list（后台任务面板）", () => probeJobs(client, sessionId));
  return failures;
}

const server = new SupervisorManager({ url: "", command: "dsh web --port 0 --no-open", log: () => {} });
let client: DshClient | undefined;
try {
  const info = await server.ensure();
  client = new DshClient(info.baseUrl, info.token, () => {});
  await client.authenticate();
  client.connect();

  const { sessionId } = await client.createSession(process.cwd());
  console.log(`使用隔离会话 ${sessionId}\n`);
  const failures = await verifyPanels(client, sessionId);
  console.log(failures === 0 ? "\n✓ 已执行的检查全部通过" : `\n✗ ${failures} 项失败`);
  if (failures > 0) process.exitCode = 1;
} finally {
  client?.dispose();
  try {
    await server.stop();
  } finally {
    server.dispose();
  }
}
