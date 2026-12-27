/**
 * 执行世界文件访问的离线断言：fake transport 扮演 Host，不启动真实 DSH。
 *
 * 钉的是这条边界的**安全/身份判据**：只有 not-found 是 absent、连接关闭后迟到结果
 * 不复活、分页必须自洽、字节只走 `/api/file` 且预算能拦住 stat 未报大小的响应、
 * 路径形态不按扩展宿主平台猜。
 */
import assert from "node:assert";
import {
  HostFileAccess,
  HostFileError,
  isExecutionWorldAbsolute,
  resolveExecutionWorldPath,
  sameExecutionPath,
  unsupportedMediaPath,
  type HostFileBytesResponse,
  type HostFileTransport,
} from "../src/dsh/remoteFiles";
import {
  decodeRemoteFileAddress,
  encodeRemoteFileAddress,
  remoteFileBasename,
} from "../src/dsh/remoteFileAddress";

type Resolver = (method: string, args: Record<string, unknown>) => unknown;

interface WatchCall {
  readonly args: Record<string, unknown>;
  readonly handlers: {
    onFrame: (frame: unknown) => void;
    onEnd?: () => void;
    onError?: (error: unknown) => void;
  };
  cancelled: boolean;
}

class FakeTransport implements HostFileTransport {
  readonly calls: { method: string; args: Record<string, unknown> }[] = [];
  bytesCalls: string[] = [];
  bytes: HostFileBytesResponse | undefined;
  readonly watchCalls: WatchCall[] = [];
  constructor(private readonly resolve: Resolver) {}

  async request<T>(method: string, args: Record<string, unknown>): Promise<T> {
    this.calls.push({ method, args });
    return this.resolve(method, args) as T;
  }

  async getBytes(path: string): Promise<HostFileBytesResponse | undefined> {
    this.bytesCalls.push(path);
    return this.bytes;
  }

  watchWorkspaceFile(
    args: Record<string, unknown>,
    callbacks: {
      onFrame: (frame: unknown) => void;
      onEnd?: () => void;
      onError?: (error: unknown) => void;
    },
  ): { cancel(): void } {
    const call: WatchCall = { args, handlers: callbacks, cancelled: false };
    this.watchCalls.push(call);
    return { cancel: () => { call.cancelled = true; } };
  }
}

const stat = (absolutePath: string, bytes?: number) => ({
  absolutePath,
  version: "v1",
  ...(bytes === undefined ? {} : { bytes }),
});

// ---------- 1. stat 形状与跨平台绝对路径 ----------
{
  for (const path of ["/home/u/a.ts", "C:\\work\\a.ts", "C:/work/a.ts", "\\\\host\\share\\a.ts"]) {
    assert.strictEqual(isExecutionWorldAbsolute(path), true, `${path} 是执行世界绝对路径`);
  }
  assert.strictEqual(isExecutionWorldAbsolute("/"), true, "POSIX 根就是绝对路径（官方 startsWith('/')）");
  assert.strictEqual(isExecutionWorldAbsolute("src/a.ts"), false, "相对路径不由客户端当绝对");
  assert.strictEqual(isExecutionWorldAbsolute("C:foo"), false, "盘符相对不是绝对");
  assert.strictEqual(isExecutionWorldAbsolute(""), false);

  const target = "C:\\work\\src\\a.ts";
  const transport = new FakeTransport(() => stat(target, 12));
  const access = new HostFileAccess(transport);
  const value = await access.stat("s1", target);
  assert.deepStrictEqual(value, { absolutePath: target, version: "v1", bytes: 12 });
  assert.strictEqual(transport.calls[0]?.method, "workspaceFiles/stat");
  assert.deepStrictEqual(transport.calls[0]?.args, {
    workspaceFileScopeId: "s1",
    location: { path: target },
  });

  const bad = new HostFileAccess(new FakeTransport(() => stat("relative/path")));
  await assert.rejects(
    () => bad.stat("s1", "/w/a"),
    (error: unknown) => error instanceof HostFileError && error.reason === "unknown",
    "Host 返回非绝对路径必须整份拒绝，不能拿去拼 /api/file",
  );
}
console.log("remote-files: stat 形状与执行世界绝对路径 ✓");

// ---------- 1b. 会话创建目录的纯字符串拼接（不按本机平台猜） ----------
{
  assert.strictEqual(resolveExecutionWorldPath("/home/u/app", "src/a.ts"), "/home/u/app/src/a.ts");
  assert.strictEqual(resolveExecutionWorldPath("/home/u/app/", "src/a.ts"), "/home/u/app/src/a.ts");
  assert.strictEqual(
    resolveExecutionWorldPath("C:\\work\\app", "src\\a.ts"),
    "C:\\work\\app\\src\\a.ts",
    "Windows 创建目录沿用反斜杠",
  );
  assert.strictEqual(
    resolveExecutionWorldPath("C:/work/app", "src/a.ts"),
    "C:/work/app/src/a.ts",
    "斜杠拼写的 Windows 创建目录沿用正斜杠",
  );
  assert.strictEqual(
    resolveExecutionWorldPath("/home/u/app", "C:\\other\\a.ts"),
    "C:\\other\\a.ts",
    "绝对输入原样返回，不拼目录",
  );
  assert.strictEqual(
    resolveExecutionWorldPath(undefined, "src/a.ts"),
    undefined,
    "缺创建目录时不能声称知道绝对位置",
  );
  assert.strictEqual(resolveExecutionWorldPath(undefined, "/abs/a.ts"), "/abs/a.ts");
  assert.strictEqual(
    resolveExecutionWorldPath("/home/u/app", "../a.ts"),
    "/home/u/app/../a.ts",
    "不消点：规范化由 Host 负责",
  );
}
console.log("remote-files: 相对路径只按创建目录拼接、缺目录不猜 ✓");

// ---------- 2. 只有 not-found 是 absent ----------
{
  const notFound = new HostFileAccess(
    new FakeTransport(() => {
      throw { code: "workspace-file/not-found" };
    }),
  );
  assert.strictEqual(await notFound.classify("s1", "/w/gone.ts"), "absent");
  for (const code of [
    "workspace-file/not-regular-file",
    "workspace-file/too-large",
    "workspace-file/not-text",
    "workspace-file/outside-workspace",
    "gateway/service-unavailable",
    "gateway/internal",
    "session/not-found",
  ]) {
    const access = new HostFileAccess(
      new FakeTransport(() => {
        throw { code };
      }),
    );
    assert.notStrictEqual(await access.classify("s1", "/w/a.ts"), "absent", `${code} 不能等于删除`);
  }
  const denied = new HostFileAccess(
    new FakeTransport(() => {
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    }),
  );
  assert.strictEqual(await denied.classify("s1", "/w/a.ts"), "unknown", "本机/传输类权限错误是 unknown");
}
console.log("remote-files: not-found 与权限/未知严格分开 ✓");

// ---------- 3. 分页：版本一致、页自洽、只按行 join 不推测末尾 ----------
{
  const pages: Record<number, unknown> = {
    1: {
      ...stat("/work/a.txt", 9),
      offset: 1,
      text: "a\r\nb",
      lines: 2,
      eof: false,
    },
    3: {
      ...stat("/work/a.txt", 9),
      offset: 3,
      text: "c😀",
      lines: 1,
      eof: true,
    },
  };
  const transport = new FakeTransport((method, args) => {
    assert.strictEqual(method, "workspaceFiles/read");
    const range = args.range as { offset: number };
    return pages[range.offset];
  });
  const access = new HostFileAccess(transport);
  const read = await access.readText("s1", "/work/a.txt");
  assert.deepStrictEqual(read.stat, { absolutePath: "/work/a.txt", version: "v1", bytes: 9 });
  assert.strictEqual(read.text, "a\r\nb\nc😀", "页内 CRLF 保留、页间用 \\n 接；不推测原文件末尾换行");

  // 页的 offset 与请求不一致：拒绝，不把重复/漏行当完整文本
  const badOffset = new HostFileAccess(
    new FakeTransport(() => ({ ...stat("/w/a.txt"), offset: 2, text: "x", lines: 1, eof: true })),
  );
  await assert.rejects(() => badOffset.readText("s1", "/w/a.txt"), /offset/u);

  // lines 与 text 自相矛盾：拒绝
  const badLines = new HostFileAccess(
    new FakeTransport(() => ({ ...stat("/w/a.txt"), offset: 1, text: "x\ny", lines: 1, eof: true })),
  );
  await assert.rejects(() => badLines.readText("s1", "/w/a.txt"), /lines/u);

  // 两页之间 version 变了：拒绝拼接两版
  let page = 0;
  const changed = new HostFileAccess(
    new FakeTransport(() => {
      page += 1;
      return {
        absolutePath: "/w/a.txt",
        version: page === 1 ? "v1" : "v2",
        offset: page === 1 ? 1 : 2,
        text: "a",
        lines: 1,
        eof: page === 2,
      };
    }),
  );
  await assert.rejects(() => changed.readText("s1", "/w/a.txt"), /changed/u);
}
console.log("remote-files: 分页自洽 / 版本一致 / 不推测末尾换行 ✓");

// ---------- 1c. args 形状协商：新形状优先，仅 arguments-invalid 才回退 ----------
{
  type Shape = "location" | "flat";
  const shapeOf = (args: Record<string, unknown>): Shape => ("location" in args ? "location" : "flat");
  const assertShape = (args: Record<string, unknown>, shape: Shape): void => {
    if (shape === "location") {
      assert.strictEqual(typeof (args.location as { path?: unknown }).path, "string");
      assert.strictEqual("path" in args, false, "新形状不再带平铺 path");
    } else {
      assert.strictEqual(typeof args.path, "string");
      assert.strictEqual("location" in args, false, "旧形状不发送 location");
    }
  };

  // 新服务端：一次成功后继续优先 location；stat / read / readBytes 都用新形状。
  {
    const transport = new FakeTransport((method, args) => {
      assertShape(args, "location");
      if (method === "workspaceFiles/read") {
        return { ...stat("/w/a.ts"), offset: 1, text: "x", lines: 1, eof: true };
      }
      if (method === "workspaceFiles/readBytes") {
        return { ...stat("/w/a.bin", 1), offset: 0, data: new Uint8Array([1]), eof: true };
      }
      return stat("/w/a.ts");
    });
    const access = new HostFileAccess(transport);
    await access.stat("s1", "/w/a.ts");
    await access.stat("s1", "/w/a.ts");
    await access.readText("s1", "/w/a.ts");
    await access.readBytes("s1", "/w/a.bin");
    assert.deepStrictEqual(transport.calls.map((call) => call.method), [
      "workspaceFiles/stat",
      "workspaceFiles/stat",
      "workspaceFiles/read",
      "workspaceFiles/readBytes",
    ]);
    for (const call of transport.calls) assertShape(call.args, "location");
  }

  // 旧服务端：location → arguments-invalid → 平铺成功并记住；再遇 arguments-invalid 切回 location。
  {
    let accepts: Shape = "flat";
    const transport = new FakeTransport((_method, args) => {
      if (shapeOf(args) !== accepts) throw { code: "gateway/arguments-invalid", message: "unexpected args" };
      return stat("/w/a.ts");
    });
    const access = new HostFileAccess(transport);
    await access.stat("s1", "/w/a.ts");
    assert.deepStrictEqual(transport.calls.map((call) => shapeOf(call.args)), ["location", "flat"]);
    assertShape(transport.calls[1]!.args, "flat");

    await access.stat("s1", "/w/a.ts");
    assert.strictEqual(transport.calls.length, 3, "记住旧形状后直接走 flat，不再试 location");
    assertShape(transport.calls[2]!.args, "flat");

    // 升级恢复：服务端改成只认 location，下一次从 flat 切回 location 并记住。
    accepts = "location";
    await access.stat("s1", "/w/a.ts");
    assert.deepStrictEqual(transport.calls.slice(3).map((call) => shapeOf(call.args)), ["flat", "location"]);
    await access.stat("s1", "/w/a.ts");
    assert.strictEqual(transport.calls.length, 6);
    assertShape(transport.calls[5]!.args, "location");
  }

  // read / readBytes 同样协商；翻页沿用记住的形状。
  {
    let accepts: Shape = "flat";
    const transport = new FakeTransport((method, args) => {
      if (shapeOf(args) !== accepts) throw { code: "gateway/arguments-invalid" };
      if (method === "workspaceFiles/read") {
        const offset = (args.range as { offset: number }).offset;
        return offset === 1
          ? { ...stat("/w/a.ts", 3), offset: 1, text: "a", lines: 1, eof: false }
          : { ...stat("/w/a.ts", 3), offset: 2, text: "b", lines: 1, eof: true };
      }
      return { ...stat("/w/a.bin", 1), offset: 0, data: new Uint8Array([7]), eof: true };
    });
    const access = new HostFileAccess(transport);
    const text = await access.readText("s1", "/w/a.ts");
    assert.strictEqual(text.text, "a\nb");
    assert.deepStrictEqual(
      transport.calls.map((call) => shapeOf(call.args)),
      ["location", "flat", "flat"],
      "第二页直接沿用 flat",
    );
    const bytes = await access.readBytes("s1", "/w/a.bin");
    assert.deepStrictEqual([...bytes.data], [7]);
    assert.strictEqual(shapeOf(transport.calls.at(-1)!.args), "flat");
  }

  // 非 arguments-invalid 错误：不重试、不改记忆。
  {
    let fail: unknown;
    const transport = new FakeTransport((_method, args) => {
      assertShape(args, "location");
      if (fail !== undefined) throw fail;
      return stat("/w/a.ts");
    });
    const access = new HostFileAccess(transport);
    await access.stat("s1", "/w/a.ts");
    for (const error of [
      { code: "workspace-file/not-found" },
      { code: "gateway/bad-request" },
      { code: "gateway/internal" },
      new Error("network down"),
    ]) {
      fail = error;
      const before = transport.calls.length;
      await assert.rejects(
        () => access.stat("s1", "/w/a.ts"),
        (thrown: unknown) =>
          thrown instanceof HostFileError &&
          thrown.reason === (!(error instanceof Error) && error.code === "workspace-file/not-found" ? "absent" : "unknown"),
      );
      assert.strictEqual(transport.calls.length, before + 1, "非 arguments-invalid 不尝试另一形状");
      fail = undefined;
      await access.stat("s1", "/w/a.ts");
      assertShape(transport.calls.at(-1)!.args, "location");
    }
  }

  // 两个形状都被 arguments-invalid 拒绝：只试两种，按 unknown 抛出，绝不等于 absent。
  {
    const transport = new FakeTransport(() => {
      throw { code: "gateway/arguments-invalid" };
    });
    const access = new HostFileAccess(transport);
    await assert.rejects(
      () => access.stat("s1", "/w/a.ts"),
      (error: unknown) =>
        error instanceof HostFileError &&
        error.reason === "unknown" &&
        error.code === "gateway/arguments-invalid",
    );
    assert.deepStrictEqual(transport.calls.map((call) => shapeOf(call.args)), ["location", "flat"]);
    assert.strictEqual(await access.classify("s1", "/w/a.ts"), "unknown");
  }
}
console.log("remote-files: args 形状协商（location 优先 / flat 回退 / 升级回滚 / 非参数错误不重试）✓");

// ---------- 1d. 无绝对基准的相对输入：发 RPC 前统一拒绝，不能交给 Host 猜默认根 ----------
{
  const transport = new FakeTransport(() => stat("/w/a.ts"));
  const access = new HostFileAccess(transport);
  const assertRefused = async (label: string, run: () => Promise<unknown>): Promise<void> => {
    await assert.rejects(
      run,
      (error: unknown) =>
        error instanceof HostFileError &&
        error.reason === "unknown" &&
        error.existence === "unknown",
      `${label}: 必须按 unknown 拒绝，不能当 absent`,
    );
    assert.strictEqual(transport.calls.length, 0, `${label}: 不得发出 workspaceFiles 一元请求`);
    assert.strictEqual(transport.watchCalls.length, 0, `${label}: 不得订阅 changes`);
    assert.strictEqual(transport.bytesCalls.length, 0, `${label}: 不得读取 /api/file`);
  };

  await assertRefused("stat", () => access.stat("s1", "src/a.ts"));
  await assertRefused("readText", () => access.readText("s1", "a.txt"));
  await assertRefused("readBytes", () => access.readBytes("s1", "a.bin"));
  await assertRefused("readBytes 盘符相对", () => access.readBytes("s1", "C:a.bin"));
  // baseFile 是 readBytes 相对目标的唯一合法基准：它自己必须绝对，且目标必须相对。
  await assertRefused("readBytes 空 baseFile", () => access.readBytes("s1", "a.bin", { baseFile: "" }));
  await assertRefused("readBytes 相对 baseFile", () =>
    access.readBytes("s1", "a.bin", { baseFile: "src/a.bin" }),
  );
  await assertRefused("readBytes baseFile + 绝对目标", () =>
    access.readBytes("s1", "/w/a.bin", { baseFile: "/w/base.bin" }),
  );
  await assertRefused("readBytes baseFile + 盘符相对目标", () =>
    access.readBytes("s1", "C:a.bin", { baseFile: "/w/base.bin" }),
  );

  assert.strictEqual(
    access.watch("s1", "src/a.ts", "/w/src/a.ts", () => {}),
    undefined,
    "相对目标不得建立 watch 流",
  );
  assert.strictEqual(transport.watchCalls.length, 0, "watch 必须在发流请求前拒绝相对路径");
  assert.strictEqual(await access.classify("s1", "src/a.ts"), "unknown", "相对目标分类是 unknown，不能等于删除");
  assert.strictEqual(transport.calls.length, 0, "classify 不得绕过守卫发 stat");

  const relativeStat = { absolutePath: "src/a.png", version: "v1" };
  await assert.rejects(
    () => access.readBytesAt(relativeStat, "src/a.png"),
    (error: unknown) => error instanceof HostFileError && error.reason === "unknown",
    "非绝对 stat 坐标不得进入媒体路由",
  );
  assert.strictEqual(transport.bytesCalls.length, 0, "媒体路由只能用 Host 返回的绝对坐标");
}
console.log("remote-files: 无绝对基准的相对输入在发 RPC 前按 unknown 拒绝 ✓");

// ---------- 1e. readBytes 的官方例外：绝对 baseFile + 相对目标 ----------
{
  const transport = new FakeTransport((method, args) => {
    assert.strictEqual(method, "workspaceFiles/readBytes");
    assert.deepStrictEqual(args, {
      workspaceFileScopeId: "s1",
      location: { path: "assets/a.bin" },
      options: { baseFile: "/w/src/index.ts" },
    });
    return { ...stat("/w/src/assets/a.bin", 1), offset: 0, data: new Uint8Array([9]), eof: true };
  });
  const access = new HostFileAccess(transport);
  const bytes = await access.readBytes("s1", "assets/a.bin", { baseFile: "/w/src/index.ts" });
  assert.deepStrictEqual([...bytes.data], [9]);
  assert.strictEqual(transport.calls.length, 1, "绝对 baseFile + 相对目标是官方允许的唯一例外");
}
console.log("remote-files: readBytes 绝对 baseFile + 相对目标按官方契约保留 ✓");

// ---------- 4. 媒体字节走 /api/file，预算必须拦住 stat 未报大小的响应 ----------
{
  const transport = new FakeTransport(() => ({ absolutePath: "/w/p.png", version: "v1" }));
  transport.bytes = { bytes: new Uint8Array([1, 2, 3, 4, 5]), mediaType: "image/png; charset=binary" };
  const access = new HostFileAccess(transport);
  const mediaStat = { absolutePath: "/w/p.png", version: "v1" };
  await assert.rejects(
    () => access.readBytesAt(mediaStat, "p.png", { maxBytes: 4 }),
    (error: unknown) => error instanceof HostFileError && error.reason === "too-large",
    "stat 未报 bytes 时也要按响应实际长度执行客户端预算",
  );
  const ok = await access.readBytesAt(mediaStat, "p.png", { maxBytes: 8 });
  assert.deepStrictEqual([...ok.data], [1, 2, 3, 4, 5]);
  assert.strictEqual(ok.mediaType, "image/png", "媒体类型去掉参数");
  assert.strictEqual(transport.calls.length, 0, "媒体读取不该再问 workspaceFiles/readBytes");
  assert.ok(
    transport.bytesCalls[0]?.startsWith("/api/file?path=%2Fw%2Fp.png"),
    `媒体路由必须使用 Host 返回的绝对路径，实际：${transport.bytesCalls[0]}`,
  );
  assert.ok(
    transport.bytesCalls[0]?.includes("v=v1"),
    `媒体路由要带 stat 的版本号，否则 Host 会先 302 一跳，实际：${transport.bytesCalls[0]}`,
  );
}
console.log("remote-files: 媒体字节走 api/file 且预算生效 ✓");

// ---------- 4b. 普通文件走 workspaceFiles/readBytes，窗口逐字段核对 ----------
{
  const rpcCalls: Record<string, unknown>[] = [];
  const transport = new FakeTransport((method, args) => {
    assert.strictEqual(method, "workspaceFiles/readBytes");
    rpcCalls.push(args);
    const range = args.options as { range?: { offset?: number; length?: number } };
    if (range.range) {
      return {
        absolutePath: "/w/a.bin",
        version: "v1",
        bytes: 5,
        offset: 2,
        data: new Uint8Array([3, 4, 5]),
        eof: true,
      };
    }
    return {
      absolutePath: "/w/a.bin",
      version: "v1",
      bytes: 3,
      offset: 0,
      data: new Uint8Array([1, 2, 3]),
      eof: true,
    };
  });
  const access = new HostFileAccess(transport);

  const complete = await access.readBytes("s1", "/w/a.bin");
  assert.deepStrictEqual([...complete.data], [1, 2, 3]);
  assert.strictEqual(complete.offset, 0);
  assert.strictEqual(complete.eof, true);
  assert.deepStrictEqual(rpcCalls[0], {
    workspaceFileScopeId: "s1",
    location: { path: "/w/a.bin" },
    options: {},
  });
  assert.strictEqual(transport.bytesCalls.length, 0, "普通文件不经过 /api/file");

  const window = await access.readBytes("s1", "/w/a.bin", { range: { offset: 2, length: 5 } });
  assert.deepStrictEqual([...window.data], [3, 4, 5]);
  assert.deepStrictEqual(rpcCalls[1], {
    workspaceFileScopeId: "s1",
    location: { path: "/w/a.bin" },
    options: { range: { offset: 2, length: 5 } },
  });

  const rejects = async (
    resolver: (method: string, args: Record<string, unknown>) => unknown,
    options: Record<string, unknown>,
    pattern: RegExp,
    why: string,
  ): Promise<void> => {
    const bad = new HostFileAccess(new FakeTransport(resolver));
    await assert.rejects(
      () => bad.readBytes("s1", "/w/a.bin", options),
      (error: unknown) => error instanceof HostFileError && error.reason === "unknown" && pattern.test(error.message),
      why,
    );
  };
  const base = { absolutePath: "/w/a.bin", version: "v1", bytes: 5 };
  await rejects(
    () => ({ ...base, offset: 1, data: new Uint8Array([1]), eof: true }),
    {},
    /offset/u,
    "无 range 时 offset 必须为 0",
  );
  await rejects(
    () => ({ ...base, offset: 0, data: new Uint8Array([1, 2, 3]), eof: false }),
    {},
    /partial file|EOF/u,
    "无 range 且 eof false 不能冒充完整文件",
  );
  await rejects(
    () => ({ ...base, offset: 0, data: new Uint8Array([1]), eof: true }),
    {},
    /truncated/u,
    "无 range 时字节数必须等于 stat.bytes",
  );
  await rejects(
    () => ({ ...base, offset: 1, data: new Uint8Array([1]), eof: false }),
    { range: { offset: 2 } },
    /offset/u,
    "range 回显的 offset 必须与请求一致",
  );
  await rejects(
    () => ({ ...base, offset: 2, data: new Uint8Array([1, 2, 3, 4]), eof: true }),
    { range: { offset: 2, length: 2 } },
    /more bytes/u,
    "range 返回长度不得超过请求 length",
  );
  await rejects(
    () => ({ ...base, offset: 2, data: new Uint8Array([1]), eof: true }),
    { range: { offset: 2 } },
    /EOF/u,
    "声称 eof 时窗口末尾必须正是文件末尾",
  );
}
console.log("remote-files: 普通文件 RPC 字节、range 与 eof 逐字段核对 ✓");

// ---------- 5. 连接关闭：旧 access 不再产生结果 ----------
{
  const access = new HostFileAccess(new FakeTransport(() => stat("/w/a.ts")));
  access.close();
  await assert.rejects(
    () => access.stat("s1", "/w/a.ts"),
    (error: unknown) => error instanceof HostFileError && error.reason === "closed",
  );
}
console.log("remote-files: 关闭连接后拒绝迟到请求 ✓");

// ---------- 6. 媒体路径的客户端拒绝条件 ----------
{
  assert.strictEqual(unsupportedMediaPath("\\\\host\\share\\a.png"), "UNC path");
  assert.strictEqual(unsupportedMediaPath("//host/share/a.png"), "UNC path");
  assert.strictEqual(unsupportedMediaPath("C:foo/a.png"), "drive-relative path");
  assert.strictEqual(unsupportedMediaPath("out/a\u0000.png"), "control character");
  assert.strictEqual(unsupportedMediaPath("/home/u/.ssh/id_rsa"), undefined, "根外绝对路径不由客户端按目录拒绝");
  assert.strictEqual(
    unsupportedMediaPath("../outside.png"),
    undefined,
    "相对形态不是这个 helper 的拒绝条件；无绝对基准的输入由 HostFileAccess 在发 RPC 前统一拒绝",
  );
  assert.strictEqual(unsupportedMediaPath("notes.txt"), undefined, "扩展名不是媒体授权条件");
}
console.log("remote-files: UNC / 控制字符 / 盘符相对拒绝，扩展名与目录不设白名单 ✓");

// ---------- 7. 路径比较不按扩展宿主平台猜 ----------
{
  assert.strictEqual(sameExecutionPath("/a/b", "/a/b/"), true, "去掉结尾分隔符");
  assert.strictEqual(sameExecutionPath("/a\\b", "/a/b"), false, "POSIX 的反斜杠是文件名，不合并");
  assert.strictEqual(sameExecutionPath("C:\\A\\b.ts", "C:/A/b.ts"), true, "Windows 分隔符归一");
  assert.strictEqual(sameExecutionPath("C:\\A\\b.ts", "c:\\a\\B.ts"), false, "不 lowercase");
  assert.strictEqual(sameExecutionPath("/A/b", "//A/b"), false, "UNC / POSIX 不混同");
}
console.log("remote-files: 路径判据只做形态归一，不猜大小写/不消点 ✓");

// ---------- 8. 观察帧：目标校验与错误不删除 ----------
{
  const transport = new FakeTransport(() => stat("/w/a.ts"));
  const access = new HostFileAccess(transport);
  const events: string[] = [];
  const handle = access.watch("s1", "/w/a.ts", "/w/a.ts", (event) => events.push(event.kind));
  const call = transport.watchCalls[0];
  assert.ok(call, "应建立 changes 订阅");
  assert.deepStrictEqual(call.args, { workspaceFileScopeId: "s1", location: { path: "/w/a.ts" } });
  const handlers = call.handlers;
  handlers.onFrame({ kind: "ready" });
  handlers.onFrame({ kind: "change", change: { absolutePath: "/other/a.ts", version: "v2" } });
  assert.deepStrictEqual(events, ["ready"], "别的绝对路径不能刷新这个资源");
  handlers.onFrame({ kind: "change", change: { absolutePath: "/w/a.ts", version: "v2" } });
  handlers.onError(new Error("watch failed"));
  assert.deepStrictEqual(events, ["ready", "changed", "error"], "观察失败只报 error，绝不报 absent");
  handle?.dispose();
  assert.strictEqual(call.cancelled, true, "dispose 取消流");
}
console.log("remote-files: change feed 目标绑定 / 错误不删除 ✓");

// ---------- 8b. changes 流的 args 形状协商 ----------
{
  // 首帧前 arguments-invalid：取消旧流，换另一形状重开一次；收到首帧后记住该形状。
  const transport = new FakeTransport(() => stat("/w/a.ts"));
  const access = new HostFileAccess(transport);
  const events: string[] = [];
  const handle = access.watch("s1", "/w/a.ts", "/w/a.ts", (event) => events.push(event.kind));
  assert.strictEqual(transport.watchCalls.length, 1);
  assert.deepStrictEqual(transport.watchCalls[0]!.args, {
    workspaceFileScopeId: "s1",
    location: { path: "/w/a.ts" },
  });
  transport.watchCalls[0]!.handlers.onError({ code: "gateway/arguments-invalid", message: "bad args" });
  assert.strictEqual(transport.watchCalls[0]!.cancelled, true, "旧形状的流要取消");
  assert.strictEqual(transport.watchCalls.length, 2, "首帧前 arguments-invalid 才换形状重开一次");
  assert.deepStrictEqual(transport.watchCalls[1]!.args, { workspaceFileScopeId: "s1", path: "/w/a.ts" });
  assert.deepStrictEqual(events, [], "协商中的错误不转发");
  transport.watchCalls[1]!.handlers.onFrame({ kind: "ready" });
  assert.deepStrictEqual(events, ["ready"]);
  handle?.dispose();
  // 记住 flat：下一次 watch 先用 flat，不再试 location。
  access.watch("s1", "/w/a.ts", "/w/a.ts", () => {});
  assert.strictEqual(transport.watchCalls.length, 3);
  assert.deepStrictEqual(transport.watchCalls[2]!.args, { workspaceFileScopeId: "s1", path: "/w/a.ts" });
}
{
  // 收到首帧后的 arguments-invalid：不重试，只转发 error，不改记忆。
  const transport = new FakeTransport(() => stat("/w/a.ts"));
  const access = new HostFileAccess(transport);
  const events: string[] = [];
  access.watch("s1", "/w/a.ts", "/w/a.ts", (event) => events.push(event.kind));
  transport.watchCalls[0]!.handlers.onFrame({ kind: "ready" });
  transport.watchCalls[0]!.handlers.onError({ code: "gateway/arguments-invalid", message: "late" });
  assert.strictEqual(transport.watchCalls.length, 1, "首帧后不换形状");
  assert.deepStrictEqual(events, ["ready", "error"], "只转发 error，绝不发 absent");
  access.watch("s1", "/w/a.ts", "/w/a.ts", () => {});
  assert.deepStrictEqual(transport.watchCalls[1]!.args, {
    workspaceFileScopeId: "s1",
    location: { path: "/w/a.ts" },
  }, "首帧成功后记忆仍是 location");
}
{
  // 首帧前的其他错误：不重试、只转发 error。
  const transport = new FakeTransport(() => stat("/w/a.ts"));
  const access = new HostFileAccess(transport);
  const events: string[] = [];
  access.watch("s1", "/w/a.ts", "/w/a.ts", (event) => events.push(event.kind));
  transport.watchCalls[0]!.handlers.onError({ code: "gateway/service-unavailable", message: "down" });
  assert.strictEqual(transport.watchCalls.length, 1, "非 arguments-invalid 不换形状");
  assert.deepStrictEqual(events, ["error"]);
}
{
  // 换形状后仍 arguments-invalid：只重开一次，随后按 error 转发。
  const transport = new FakeTransport(() => stat("/w/a.ts"));
  const access = new HostFileAccess(transport);
  const events: string[] = [];
  access.watch("s1", "/w/a.ts", "/w/a.ts", (event) => events.push(event.kind));
  transport.watchCalls[0]!.handlers.onError({ code: "gateway/arguments-invalid" });
  transport.watchCalls[1]!.handlers.onError({ code: "gateway/arguments-invalid" });
  assert.strictEqual(transport.watchCalls.length, 2, "只换一次形状，不无限重开");
  assert.deepStrictEqual(events, ["error"]);
}
{
  // dispose 后不再转发帧 / 错误，也不再重开。
  const transport = new FakeTransport(() => stat("/w/a.ts"));
  const access = new HostFileAccess(transport);
  const events: string[] = [];
  const handle = access.watch("s1", "/w/a.ts", "/w/a.ts", (event) => events.push(event.kind));
  const call = transport.watchCalls[0]!;
  handle?.dispose();
  assert.strictEqual(call.cancelled, true);
  call.handlers.onFrame({ kind: "ready" });
  call.handlers.onFrame({ kind: "change", change: { absolutePath: "/w/a.ts", version: "v2" } });
  call.handlers.onError({ code: "gateway/arguments-invalid" });
  call.handlers.onEnd?.();
  assert.deepStrictEqual(events, [], "dispose 后迟到帧 / 错误 / 结束都不转发");
  assert.strictEqual(transport.watchCalls.length, 1, "dispose 后不重开");
}
console.log("remote-files: changes 流首帧前协商、首帧后只报 error、dispose 静默 ✓");

// ---------- 8c. 显式 hostId 路由：不改写形状、不在远端 watch、错误不伪装删除 ----------
{
  const transport = new FakeTransport(() => stat("/srv/a.ts", 3));
  const access = new HostFileAccess(transport);
  const remote = await access.stat("s1", { hostId: "build", path: "/srv/a.ts" });
  assert.equal(remote.hostId, "build", "Host 接受的显式主机进入 stat 结果");
  assert.deepStrictEqual(transport.calls[0], {
    method: "workspaceFiles/stat",
    args: { workspaceFileScopeId: "s1", location: { path: "/srv/a.ts", hostId: "build" } },
  });
  const local = await access.stat("s1", "/local/a.ts");
  assert.equal(local.hostId, undefined);
  assert.deepStrictEqual(transport.calls[1]?.args, {
    workspaceFileScopeId: "s1",
    location: { path: "/local/a.ts" },
  }, "字符串简写只用于本机，不带 hostId 字段");
  const beforeInvalid = transport.calls.length;
  for (const bad of ["", "a\0b"]) {
    await assert.rejects(
      () => access.stat("s1", { hostId: bad, path: "/srv/a.ts" }),
      (error: unknown) => error instanceof HostFileError && error.reason === "unknown" && error.code === "gateway/bad-request",
    );
  }
  assert.equal(transport.calls.length, beforeInvalid, "坏 hostId 在发送前拒绝，绝不落到本机");
  assert.equal(
    access.watch("s1", { hostId: "build", path: "/srv/a.ts" }, "/srv/a.ts", () => {}),
    undefined,
    "远端主机不发送必然 watch-unsupported 的流",
  );
  assert.equal(transport.watchCalls.length, 0);
}
{
  // 先在本机协商成 flat，再调远端：远端仍首选 location，失败也不得重试平铺。
  const transport = new FakeTransport((_method, args) => {
    if ("path" in args) return stat("/local/a.ts");
    throw { code: "gateway/arguments-invalid", message: "bad args" };
  });
  const access = new HostFileAccess(transport);
  await access.stat("s1", "/local/a.ts");
  assert.equal(transport.calls.length, 2, "本机旧 Host 仍可协商平铺形状");
  await assert.rejects(
    () => access.stat("s1", { hostId: "build", path: "/srv/a.ts" }),
    (error: unknown) => error instanceof HostFileError && error.code === "gateway/arguments-invalid",
  );
  assert.equal(transport.calls.length, 3, "远端 arguments-invalid 不再重试旧形状");
  assert.equal("path" in (transport.calls[2]!.args as object), false);
  assert.deepStrictEqual(transport.calls[2]!.args, {
    workspaceFileScopeId: "s1",
    location: { path: "/srv/a.ts", hostId: "build" },
  });
}
{
  const denied = new HostFileAccess(new FakeTransport(() => {
    throw { code: "workspace-file/host-not-authorized", message: "not authorized" };
  }));
  assert.equal(await denied.classify("s1", { hostId: "build", path: "/srv/a.ts" }), "unknown");
  await assert.rejects(
    () => denied.stat("s1", { hostId: "build", path: "/srv/a.ts" }),
    (error: unknown) => error instanceof HostFileError && error.reason === "denied" && error.existence === "unknown",
  );
  const unavailable = new HostFileAccess(new FakeTransport(() => {
    throw { code: "workspace-file/host-unavailable", message: "cannot verify host" };
  }));
  assert.equal(await unavailable.classify("s1", "/local/a.ts"), "unknown", "本机请求的 host-unavailable 也不能判删除");
  assert.equal(await unavailable.classify("s1", { hostId: "build", path: "/srv/a.ts" }), "unknown");
}
{
  const transport = new FakeTransport(() => stat("/srv/a.png", 3));
  transport.bytes = { bytes: new Uint8Array([1]), mediaType: "image/png" };
  const access = new HostFileAccess(transport);
  const remote = await access.stat("s1", { hostId: "build", path: "/srv/a.png" });
  await assert.rejects(
    () => access.readBytesAt(remote, "/srv/a.png"),
    (error: unknown) => error instanceof HostFileError && error.reason === "unsupported" &&
      error.code === "workspace-file/host-media-unsupported",
  );
  assert.deepStrictEqual(transport.bytesCalls, [], "带 hostId 的 stat 绝不改走 Host 本机媒体路由");
}
console.log("remote-files: hostId 显式路由、失败不回退平铺、授权/不可用不等于删除 ✓");

// ---------- 9. URI 身份 ----------
{
  const a = { connectionId: "c1", sessionId: "s1", path: "/w/a.ts" };
  const token = encodeRemoteFileAddress(a);
  assert.deepStrictEqual(decodeRemoteFileAddress(token), a);
  assert.notStrictEqual(
    encodeRemoteFileAddress({ ...a, connectionId: "c2" }),
    token,
    "连接身份必须进入资源地址",
  );
  assert.notStrictEqual(
    encodeRemoteFileAddress({ ...a, sessionId: "s2" }),
    token,
    "会话身份必须进入资源地址",
  );
  assert.strictEqual(decodeRemoteFileAddress("not-base64!?"), undefined);
  const hosted = { ...a, hostId: "build" };
  const hostedToken = encodeRemoteFileAddress(hosted);
  assert.deepStrictEqual(decodeRemoteFileAddress(hostedToken), hosted);
  assert.notStrictEqual(hostedToken, token, "主机身份必须进入资源地址");
  assert.notStrictEqual(
    encodeRemoteFileAddress({ ...hosted, hostId: "other" }),
    hostedToken,
    "同连接同会话同路径的另一主机不能共享资源地址",
  );
  assert.strictEqual(
    decodeRemoteFileAddress(Buffer.from(JSON.stringify({ c: "c1", s: "s1", p: "/w/a.ts", h: "" })).toString("base64url")),
    undefined,
    "空 hostId 的损坏资源地址不能降级成本机",
  );
  assert.strictEqual(remoteFileBasename("C:\\w\\a.ts"), "a.ts");
  assert.strictEqual(remoteFileBasename("/w/a.ts"), "a.ts");
  assert.strictEqual(remoteFileBasename("/"), "file");
}
console.log("remote-files: 资源地址绑定连接+会话+主机+路径 ✓");

assert.throws(
  () => {
    throw new HostFileError("unsupported", "x");
  },
  (error: unknown) => error instanceof HostFileError && error.existence === "unknown",
);
console.log("\nremote-files: all assertions passed");
