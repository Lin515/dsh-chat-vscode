/**
 * 本环境正文图片：Host 的 stat + `/api/file` 字节 → data URL。
 *
 * 这里没有本机 fs：fake transport 可以返回「与扩展宿主同形同名的另一份内容」，
 * 断言读到的始终是 Host 的字节；调用方给的解析器负责把相对路径变成执行世界绝对
 * 路径。没有绝对基准的相对输入由 HostFileAccess 在发 RPC 前拒绝，不回退本机或
 * Host 默认根。绝对根外路径不由客户端按目录拒绝；UNC / 控制字符在客户端就拒绝。
 * 媒体路由只带本环境绝对路径与 stat 版本，不带任何跨执行主机坐标。
 *
 * 张数不截断（全部处理，只限并发），单图大小由 Host 媒体路由裁决：客户端不再有
 * 16 MiB / 24 张这类本地门。
 */
import assert from "node:assert";
import {
  LOCAL_IMAGE_CONCURRENCY,
  readHostImages,
} from "../src/dsh/localImages";
import {
  HostFileAccess,
  resolveExecutionWorldPath,
  type HostFileBytesResponse,
  type HostFileTransport,
} from "../src/dsh/remoteFiles";

class Fake implements HostFileTransport {
  readonly calls: { method: string; args: Record<string, unknown> }[] = [];
  readonly bytesCalls: string[] = [];
  activeBytes = 0;
  maxActiveBytes = 0;
  constructor(
    private readonly files: Record<string, { bytes: Uint8Array; absolutePath?: string; mediaType?: string; size?: number }>,
    private readonly fail?: (path: string) => { code: string } | undefined,
  ) {}

  async request<T>(method: string, args: Record<string, unknown>): Promise<T> {
    this.calls.push({ method, args });
    const path = String((args.location as { path?: unknown } | undefined)?.path);
    const failure = this.fail?.(path);
    if (failure) throw failure;
    const file = this.files[path];
    if (!file) throw { code: "workspace-file/not-found" };
    if (method === "workspaceFiles/readBytes") {
      return {
        absolutePath: file.absolutePath ?? `/world/${path}`,
        version: "v1",
        bytes: file.size ?? file.bytes.byteLength,
        offset: 0,
        data: file.bytes,
        eof: true,
      } as T;
    }
    return {
      absolutePath: file.absolutePath ?? `/world/${path}`,
      version: "v1",
      bytes: file.size ?? file.bytes.byteLength,
    } as T;
  }

  async getBytes(path: string): Promise<HostFileBytesResponse | undefined> {
    this.bytesCalls.push(path);
    this.activeBytes += 1;
    this.maxActiveBytes = Math.max(this.maxActiveBytes, this.activeBytes);
    try {
      // 让出一拍，制造真正交错的机会（并发窗口才有观测意义）。
      await new Promise((resolve) => setImmediate(resolve));
      const absolute = new URLSearchParams(path.split("?")[1]).get("path");
      for (const [reference, file] of Object.entries(this.files)) {
        if ((file.absolutePath ?? `/world/${reference}`) === absolute) {
          return { bytes: file.bytes, ...(file.mediaType ? { mediaType: file.mediaType } : {}) };
        }
      }
      return undefined;
    } finally {
      this.activeBytes -= 1;
    }
  }
}

// ---------- 1. 同名但内容不同：读到的是 Host 字节 ----------
{
  const transport = new Fake({
    "/remote/out/chart.png": { bytes: new Uint8Array([9, 9, 9]), absolutePath: "/remote/out/chart.png", mediaType: "image/png" },
  });
  const access = new HostFileAccess(transport);
  const result = await readHostImages(access, "s1", ["out/chart.png"], (path) =>
    resolveExecutionWorldPath("/remote", path) ?? path,
  );
  assert.ok(result.urls["out/chart.png"]?.startsWith("data:image/png;base64,"));
  assert.deepStrictEqual(result.failures, {});
  assert.deepStrictEqual(transport.calls[0]?.args, {
    workspaceFileScopeId: "s1",
    location: { path: "/remote/out/chart.png" },
  });
  assert.deepStrictEqual(transport.bytesCalls, ["/api/file?path=%2Fremote%2Fout%2Fchart.png&v=v1"],
    "本机媒体复用 stat 版本，不附加会话或远端坐标");
}
console.log("local-images: 执行世界字节（不是本机同名文件）✓");

// ---------- 2. 根外绝对路径保留，相对路径按调用方给的执行目录解析 ----------
{
  const transport = new Fake({
    "/etc/shots/a.png": { bytes: new Uint8Array([1]), absolutePath: "/etc/shots/a.png", mediaType: "image/png" },
    "/project/rel.png": { bytes: new Uint8Array([2]), absolutePath: "/project/rel.png", mediaType: "image/png" },
  });
  const access = new HostFileAccess(transport);
  const result = await readHostImages(access, "s1", ["/etc/shots/a.png", "rel.png"], (path) =>
    resolveExecutionWorldPath("/project", path) ?? path,
  );
  assert.deepStrictEqual(Object.keys(result.urls).sort(), ["/etc/shots/a.png", "rel.png"]);
  assert.strictEqual(
    (transport.calls[0]?.args.location as { path?: unknown } | undefined)?.path,
    "/etc/shots/a.png",
    "绝对路径不重新拼目录",
  );
  assert.strictEqual(
    (transport.calls[1]?.args.location as { path?: unknown } | undefined)?.path,
    "/project/rel.png",
    "相对路径由调用方给的解析器按执行目录解析成执行世界绝对路径后过线",
  );
}
console.log("local-images: 根外绝对保留、相对按执行目录解析后过线 ✓");

// ---------- 2b. 执行目录与创建目录都缺失：不把相对路径发给 Host 猜默认根 ----------
{
  const transport = new Fake({
    "rel.png": { bytes: new Uint8Array([2]), absolutePath: "/root/rel.png", mediaType: "image/png" },
  });
  const access = new HostFileAccess(transport);
  const result = await readHostImages(access, "s1", ["rel.png"], (path) =>
    resolveExecutionWorldPath(undefined, path) ?? path,
  );
  assert.deepStrictEqual(result.urls, {}, "无基准没有可用的绝对目标，不能落 data URL");
  assert.strictEqual(result.failures["rel.png"], "unknown", "失败原因是未知/不可用，不是不存在");
  assert.strictEqual(transport.calls.length, 0, "相对目标在 HostFileAccess 发 RPC 前被拦下");
  assert.strictEqual(transport.bytesCalls.length, 0, "不能进入媒体路由");
}
console.log("local-images: 缺执行目录与创建目录时相对引用不可用且不发 RPC ✓");

// ---------- 3. UNC / 控制字符客户端拒绝；扩展名不是授权门 ----------
{
  const transport = new Fake({});
  const access = new HostFileAccess(transport);
  const result = await readHostImages(access, "s1", [
    "\\\\host\\share\\a.png",
    "//host/share/b.png",
    "bad\u0000.png",
    "/world/notes.txt",
  ]);
  assert.deepStrictEqual(Object.keys(result.urls), []);
  assert.strictEqual(result.failures["\\\\host\\share\\a.png"], "UNC path");
  assert.strictEqual(result.failures["//host/share/b.png"], "UNC path");
  assert.strictEqual(result.failures["bad\u0000.png"], "control character");
  assert.strictEqual(result.failures["/world/notes.txt"], "absent", "非图片扩展名不被客户端拒绝，交给 Host；Host 没有就是 absent");
  assert.strictEqual(transport.calls.length, 1, "UNC/控制字符在发请求前就拒绝（只有 notes.txt 问了一次）");
}
console.log("local-images: UNC / 控制字符拒绝，扩展名不设白名单 ✓");

// ---------- 4. 权限错误是失败原因，不是「不存在」 ----------
{
  const access = new HostFileAccess(new Fake({}, () => ({ code: "EACCES" })));
  const result = await readHostImages(access, "s1", ["/w/a.png"]);
  assert.deepStrictEqual(result.urls, {});
  assert.strictEqual(result.failures["/w/a.png"], "unknown", "权限/未知错误不伪装成删除或空图");
}
console.log("local-images: 权限未知只记失败，不落 data URL ✓");

// ---------- 5. 不截断张数：30 张全部处理，只限并发 ----------
{
  const refs = Array.from({ length: 30 }, (_, index) => `/shots/${index}.png`);
  const files: Record<string, { bytes: Uint8Array; mediaType: string }> = {};
  refs.forEach((reference, index) => {
    files[reference] = { bytes: new Uint8Array([index + 1]), mediaType: "image/png" };
  });
  const transport = new Fake(files);
  const access = new HostFileAccess(transport);
  const result = await readHostImages(access, "s1", refs);
  assert.strictEqual(Object.keys(result.urls).length, 30, "第 25 张及以后不能被丢弃");
  assert.strictEqual(transport.bytesCalls.length, 30);
  assert.ok(transport.maxActiveBytes <= LOCAL_IMAGE_CONCURRENCY, "并发不得超过窗口");
  assert.ok(transport.maxActiveBytes > 1, "并发窗口应真正并行，而不是串行");
}
console.log("local-images: 全部引用都读，仅限制并发 ✓");

// ---------- 6. 单图大小由 Host 裁决：stat 报大也不预拒绝 ----------
{
  const transport = new Fake({
    "/world/huge.png": {
      // stat 报一个很大的大小，但 /api/file 只回了 1 字节：客户端不再有 16 MiB 门，
      // 真正的限额在 Host 的媒体路由（超限会是 413）。
      bytes: new Uint8Array([1]),
      size: 32 * 1024 * 1024,
      absolutePath: "/world/huge.png",
      mediaType: "image/png",
    },
  });
  const access = new HostFileAccess(transport);
  const result = await readHostImages(access, "s1", ["/world/huge.png"]);
  assert.ok(result.urls["/world/huge.png"]?.startsWith("data:image/png;base64,"));
  assert.deepStrictEqual(result.failures, {});
  assert.strictEqual(transport.bytesCalls.length, 1, "客户端不按 stat.bytes 预先拒绝");
}
console.log("local-images: 单图限额交给 Host 媒体路由 ✓");

// ---------- 7. Host 报了非图片媒体类型就按非图片失败，不由扩展名翻案 ----------
{
  const transport = new Fake({
    // Host 明确说这不是图片：扩展名 .png 不能把非图片字节包装成 data:image/*。
    "/world/report.png": { bytes: new Uint8Array([1, 2, 3]), mediaType: "application/octet-stream" },
    // Host 没有报媒体类型：这时才用扩展名兜底。
    "/world/fallback.png": { bytes: new Uint8Array([4, 5, 6]) },
  });
  const access = new HostFileAccess(transport);
  const result = await readHostImages(access, "s1", ["/world/report.png", "/world/fallback.png"]);
  assert.deepStrictEqual(Object.keys(result.urls), ["/world/fallback.png"], "只有缺媒体类型的那张进 data URL 表");
  assert.ok(result.urls["/world/fallback.png"]?.startsWith("data:image/png;base64,"));
  assert.strictEqual(result.failures["/world/report.png"], "no image media type", "Host 的非图片结论为权威");
  assert.strictEqual(result.failures["/world/fallback.png"], undefined);
}
console.log("local-images: Host 报非图片媒体类型时不由扩展名翻案 ✓");

// ---------- 8. 媒体路由只带本环境坐标；失败只记原因，不降级到二进制 RPC ----------
{
  const absolutePath = "/空格 +%2F&host=no#?.png";
  const bytes = new Uint8Array([1, 2, 3]);
  const transport = new Fake({
    "/x.png": { bytes, absolutePath, mediaType: "image/webp" },
    "/bad.png": { bytes, absolutePath: "/bad.png", mediaType: "text/plain" },
    "/unc.png": { bytes, absolutePath: "//server/share/p.png" },
  });
  const access = new HostFileAccess(transport);
  const result = await readHostImages(access, "s/+?&", ["/x.png", "/bad.png", "/unc.png"]);
  assert.deepStrictEqual(result.urls, { "/x.png": "data:image/webp;base64,AQID" });
  assert.strictEqual(result.failures["/bad.png"], "no image media type", "Host 报非图片不由扩展名翻案");
  assert.ok(result.failures["/unc.png"], "stat 回的 UNC 绝对路径不能进入媒体路由");
  assert.strictEqual(transport.bytesCalls.length, 2, "只有已 stat 且媒体路径合法的引用进入媒体路由");
  const url = new URL(transport.bytesCalls[0]!, "https://test.invalid/");
  assert.strictEqual(url.pathname, "/api/file");
  assert.deepStrictEqual([...url.searchParams], [["path", absolutePath], ["v", "v1"]], "只编码本环境路径与 stat 版本");
  assert.ok(transport.calls.every(call => call.method === "workspaceFiles/stat"));
  assert.ok(transport.calls.every(call => !("hostId" in ((call.args.location as object) ?? {}))), "请求不带 hostId");
}
{
  const transport = new Fake({
    "/world/a.png": { bytes: new Uint8Array([1]), absolutePath: "/world/a.png", mediaType: "image/png" },
    "/world/b.png": { bytes: new Uint8Array([2]), absolutePath: "/world/b.png", mediaType: "image/png" },
    "/world/c.png": { bytes: new Uint8Array([3]), absolutePath: "/world/c.png", mediaType: "image/png" },
  });
  const realGetBytes = transport.getBytes.bind(transport);
  transport.getBytes = async (path) => {
    const absolute = new URLSearchParams(path.split("?")[1]).get("path") ?? "";
    if (absolute === "/world/a.png") {
      transport.bytesCalls.push(path);
      return undefined; // Host 的 404
    }
    if (absolute === "/world/b.png") {
      transport.bytesCalls.push(path);
      throw Object.assign(new Error("too large"), { code: "host/file-too-large" }); // Host 的 413
    }
    return realGetBytes(path);
  };
  const access = new HostFileAccess(transport);
  const result = await readHostImages(access, "s1", ["/world/a.png", "/world/b.png", "/world/c.png"]);
  assert.deepStrictEqual(Object.keys(result.urls), ["/world/c.png"], "失败的引用不进入 data URL 表");
  assert.strictEqual(result.failures["/world/a.png"], "unknown", "媒体路由 404 不是删除");
  assert.strictEqual(result.failures["/world/b.png"], "unknown", "媒体路由 413 只记失败");
  assert.strictEqual(result.failures["/world/c.png"], undefined);
  assert.deepStrictEqual(
    transport.calls.map(call => call.method),
    ["workspaceFiles/stat", "workspaceFiles/stat", "workspaceFiles/stat"],
    "媒体路由失败不改走 workspaceFiles/readBytes",
  );
  assert.ok(
    transport.bytesCalls.every(path => !path.includes("sessionId") && !path.includes("host=")),
    "媒体路由不携带会话或执行主机坐标",
  );
}
console.log("local-images: 媒体路由只带本环境坐标，服从 MIME，失败不降级 ✓");

console.log("\nlocal-images: all assertions passed");