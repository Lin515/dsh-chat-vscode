/**
 * 显式执行主机的跨方法路由契约（离线 fake transport，不启动 DSH）：
 * stat / 分页 read / readBytes 每一跳都带同一 hostId；“字符串简写只代表本机”；
 * 远端永不回退平铺参数、观察流或 Host 本机媒体路由；授权/不可用错误不伪装删除。
 */
import assert from "node:assert";
import { HostFileAccess, HostFileError } from "../src/dsh/remoteFiles";
import { decodeRemoteFileAddress, encodeRemoteFileAddress } from "../src/dsh/remoteFileAddress";

interface Call { method: string; args: Record<string, unknown> }

class Transport {
  readonly calls: Call[] = [];
  readonly bytesCalls: string[] = [];
  readonly watchCalls: string[] = [];
  constructor(private readonly failure?: string) {}

  async request<T>(method: string, args: Record<string, unknown>): Promise<T> {
    this.calls.push({ method, args });
    if (this.failure) throw { code: this.failure, message: "host refused" };
    if (method === "workspaceFiles/stat") {
      return { absolutePath: "/srv/a.ts", version: "v1", bytes: 5 } as T;
    }
    if (method === "workspaceFiles/read") {
      return { absolutePath: "/srv/a.ts", version: "v1", bytes: 5, offset: 1, text: "hello", lines: 1, eof: true } as T;
    }
    if (method === "workspaceFiles/readBytes") {
      return {
        absolutePath: "/srv/a.ts", version: "v1", bytes: 5, offset: 0,
        data: new Uint8Array([1, 2, 3, 4, 5]), eof: true,
      } as T;
    }
    throw new Error(`unexpected ${method}`);
  }

  async getBytes(path: string) {
    this.bytesCalls.push(path);
    return { bytes: new Uint8Array([9]), mediaType: "image/png" };
  }

  watchWorkspaceFile(args: Record<string, unknown>) {
    this.watchCalls.push(JSON.stringify(args));
    return { cancel() {} };
  }
}

const remote = { hostId: "build", path: "/srv/a.ts" };
const expected = (extra: Record<string, unknown> = {}) => ({
  workspaceFileScopeId: "s1",
  location: { hostId: "build", path: "/srv/a.ts" },
  ...extra,
});

{
  const transport = new Transport();
  const access = new HostFileAccess(transport);
  assert.equal((await access.stat("s1", remote)).hostId, "build");
  const text = await access.readText("s1", remote);
  assert.equal(text.text, "hello");
  assert.equal(text.stat.hostId, "build");
  const bytes = await access.readBytes("s1", remote);
  assert.deepStrictEqual([...bytes.data], [1, 2, 3, 4, 5]);
  assert.equal(bytes.stat.hostId, "build");
  assert.equal(await access.classify("s1", remote), "present");
  assert.deepStrictEqual(transport.calls.map((call) => call.method), [
    "workspaceFiles/stat", "workspaceFiles/read", "workspaceFiles/readBytes", "workspaceFiles/stat",
  ]);
  for (const call of transport.calls) {
    if (call.method === "workspaceFiles/readBytes") assert.deepStrictEqual(call.args, expected({ options: {} }));
    else if (call.method === "workspaceFiles/read") assert.deepStrictEqual(call.args, expected({ range: { offset: 1 } }));
    else assert.deepStrictEqual(call.args, expected());
    assert.equal("path" in call.args, false, "远端请求绝不改写旧平铺形状");
  }
  assert.deepStrictEqual(transport.bytesCalls, [], "读远端文件字节不调用只服务本机的 /api/file");
  assert.equal(access.watch("s1", remote, "/srv/a.ts", () => {}), undefined);
  assert.deepStrictEqual(transport.watchCalls, [], "远端不发送必然 watch-unsupported 的流");
  assert.equal(access.watch("s1", "/srv/a.ts", "/srv/a.ts", () => {}) !== undefined, true, "本机仍可观察");
  assert.equal(transport.watchCalls.length, 1);
}

{
  const transport = new Transport();
  const access = new HostFileAccess(transport);
  await access.stat("s1", "/local/a.ts");
  assert.deepStrictEqual(transport.calls[0]!.args, {
    workspaceFileScopeId: "s1",
    location: { path: "/local/a.ts" },
  }, "字符串简写是本机 { path }，不带 hostId 字段");
  const before = transport.calls.length;
  await assert.rejects(
    () => access.stat("s1", { hostId: "", path: "/srv/a.ts" }),
    (error: unknown) => error instanceof HostFileError && error.code === "gateway/bad-request",
  );
  await assert.rejects(
    () => access.readBytes("s1", { hostId: "bad\0host", path: "/srv/a.ts" }),
    (error: unknown) => error instanceof HostFileError && error.code === "gateway/bad-request",
  );
  assert.equal(transport.calls.length, before, "坏 hostId 在发出任何 RPC 前拒绝");
}

for (const code of ["workspace-file/host-not-authorized", "workspace-file/host-unavailable"]) {
  const access = new HostFileAccess(new Transport(code));
  assert.equal(await access.classify("s1", remote), "unknown", `${code} 不产生删除线`);
  await assert.rejects(
    () => access.stat("s1", remote),
    (error: unknown) => error instanceof HostFileError && error.existence === "unknown" && error.code === code,
  );
}

{
  const local = { connectionId: "c1", sessionId: "s1", path: "/srv/a.ts" };
  const hosted = { ...local, hostId: "build" };
  assert.deepStrictEqual(decodeRemoteFileAddress(encodeRemoteFileAddress(hosted)), hosted);
  assert.notStrictEqual(
    encodeRemoteFileAddress(hosted),
    encodeRemoteFileAddress(local),
    "连接/会话/路径相同但主机不同不能共享资源地址",
  );
  assert.notStrictEqual(
    encodeRemoteFileAddress(hosted),
    encodeRemoteFileAddress({ ...hosted, hostId: "other" }),
    "同名路径的另一主机不能共享资源地址",
  );
}

console.log("host-file-routing: hostId 跨 stat/read/readBytes/classify 保真，不回退本机或旧形状，错误不删除 ✓");
