/**
 * Ctrl + 滚轮缩放聊天界面：滚轮折步数、字号范围、阅读位置，以及宿主侧的推送与保存
 * （驱动真 `ChatController`，vscode 由 `vscodeTestStub.ts` 顶替）。
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { ChatController } from "../src/dsh/controller";
import { MAX_ZOOM_FONT_SIZE_PX, MIN_ZOOM_FONT_SIZE_PX, zoomedFontSize } from "../src/shared/fontZoom";
import {
  ConfigurationTarget,
  configUpdates,
  nativeErrors,
  resetTestConfig,
  setTestConfigValue,
  setTestWorkspaceConfigValue,
  workspace,
} from "./vscodeTestStub";

// `bridge.ts` 求值时就往 window 上挂监听；补桩要早于它，所以动态 import
(globalThis as { window?: unknown }).window ??= { addEventListener() {}, removeEventListener() {} };
const { createWheelSteps, holdPlace, isZoomWheel } = await import("../src/webview/wheelZoom");

// ---------- 1. 字号范围 ----------
assert.strictEqual(zoomedFontSize(undefined, 1), 14, "没配字号从基准 13 起步");
assert.strictEqual(zoomedFontSize(16, -2), 14);
assert.strictEqual(zoomedFontSize(23, 5), MAX_ZOOM_FONT_SIZE_PX, "放大封顶");
assert.strictEqual(zoomedFontSize(9, -5), MIN_ZOOM_FONT_SIZE_PX, "缩小到底");
assert.strictEqual(zoomedFontSize(30, 1), 30, "手填的更大值不会被拽到上限");
assert.strictEqual(zoomedFontSize(30, -1), 29, "手填的更大值从原处往回走");
console.log("wheelZoom: 字号步进与范围 ✓");

// ---------- 2. 滚轮 → 步数 ----------
{
  const wheel = (deltaY: number, timeStamp: number, deltaMode = 0) =>
    ({ deltaY, deltaMode, timeStamp, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false });
  const steps = createWheelSteps();
  assert.strictEqual(steps(wheel(-100, 0)), 1, "鼠标上滚一格 = 放大一步");
  assert.strictEqual(steps(wheel(120, 10)), -1, "下滚一格 = 缩小一步，不按像素数多走");
  assert.strictEqual(steps(wheel(-3, 20, 1)), 1, "行模式一次事件就是一格");
  const fine = [1, 2, 3, 4, 5, 6].map((n) => steps(wheel(-8, 1000 + n * 10)));
  assert.deepStrictEqual(fine, [0, 0, 1, 0, 1, 0], "捏合的小位移攒够才走，零头留到下一次");
  assert.strictEqual(steps(wheel(15, 1070)), 0, "换方向清掉零头");
  assert.strictEqual(steps(wheel(15, 3000)), 0, "停手后零头不带到下一次");

  const held = { ...wheel(-100, 0) };
  assert.ok(isZoomWheel(held) && isZoomWheel({ ...held, ctrlKey: false, metaKey: true }), "Ctrl / Cmd 都认");
  assert.ok(!isZoomWheel({ ...held, ctrlKey: false }), "普通滚动不缩放");
  assert.ok(!isZoomWheel({ ...held, shiftKey: true }) && !isZoomWheel({ ...held, altKey: true }), "组合了别的键不认");
}
console.log("wheelZoom: 滚轮折步数 ✓");

// ---------- 3. 阅读位置 ----------
{
  const box = (top: number, height: number) => ({ top, height, bottom: top + height, left: 0, right: 400, width: 400 });
  const text = { nodeType: 3, length: 5 };
  let line = box(190, 20);
  let caret: unknown = { offsetNode: text, offset: 5 };
  const picked: number[] = [];
  let asked: number[][] = [];
  const picture = { getBoundingClientRect: () => line };
  const scroller = {
    scrollTop: 500,
    clientHeight: 600,
    scrollHeight: 1118,
    contains: (node: unknown) => node === text || node === picture,
    getBoundingClientRect: () => box(50, 600),
    ownerDocument: {
      elementFromPoint: () => picture,
      caretPositionFromPoint: (x: number, y: number) => { asked.push([x, y]); return caret; },
      createRange: () => ({
        setStart: (_node: unknown, offset: number) => picked.push(offset),
        setEnd: (_node: unknown, offset: number) => picked.push(offset),
        getBoundingClientRect: () => line,
      }),
    },
  };
  const grow = (point: { x: number; y: number }, to: ReturnType<typeof box>) => {
    line = box(190, 20);
    asked = [];
    scroller.scrollTop = 500;
    const restore = holdPlace(scroller as never, point);
    line = to;
    restore();
    return scroller.scrollTop;
  };
  assert.strictEqual(grow({ x: 30, y: 200 }, box(330, 20)), 640, "只上翻 18px 也要让指针处的字回到原来的高度");
  assert.deepStrictEqual(picked, [4, 5], "停在文字末尾时认最后一个字");
  scroller.scrollHeight = 1100;
  assert.strictEqual(grow({ x: 30, y: 200 }, box(330, 20)), 500, "贴底时把位置交给自动跟随");
  scroller.scrollHeight = 1600;
  assert.strictEqual(grow({ x: 30, y: 200 }, box(0, 0)), 500, "那段内容被换掉就不动");
  grow({ x: 30, y: 900 }, box(330, 26));
  assert.deepStrictEqual(asked[0], [200, 350], "指针不在对话区时按对话区中点");
  const tall = box(100, 200);
  const far = { ...scroller, ownerDocument: { ...scroller.ownerDocument, elementFromPoint: () => ({ getBoundingClientRect: () => picture200 }) }, contains: () => true };
  let picture200 = tall;
  line = box(900, 20);
  const restore = holdPlace(far as never, { x: 30, y: 200 });
  far.scrollTop = 500;
  picture200 = box(180, 300);
  restore();
  assert.strictEqual(far.scrollTop, 630, "浏览器给的字离指针很远时不认，退回元素按比例对位");
  caret = null;
  assert.strictEqual(grow({ x: 30, y: 200 }, box(330, 20)), 640, "没有文字时认元素");
}
const source = readFileSync("src/webview/App.tsx", "utf8");
assert.ok(
  source.indexOf("useWheelZoom(") > 0 && source.indexOf("useWheelZoom(") < source.indexOf("root.style.setProperty(\"--font-size\""),
  "先量阅读位置再写字号",
);
console.log("wheelZoom: 缩放前后守住阅读位置 ✓");

// ---------- 4. 宿主：即时推送、停手才写、写回哪一层、失败回退 ----------
{
  const memento = () => ({ get: () => undefined, update: async () => undefined, keys: () => [] });
  const controller = new ChatController(
    { externalUrl: undefined, commandConfigured: true, onHeartbeat() {}, onStatus() {}, onDidChange() { return { dispose() {} }; } } as never,
    () => undefined,
    memento() as never,
    memento() as never,
    { delete: async () => undefined, get: async () => undefined, store: async () => undefined } as never,
  );
  const sizes: unknown[] = [];
  (controller as never as { emitAll(frame: { patch?: { fontSizePx?: unknown } }): void }).emitAll = (frame) => {
    if (frame.patch && "fontSizePx" in frame.patch) sizes.push(frame.patch.fontSizePx);
  };
  const zoom = (steps: number) => controller.handle({ type: "zoomFontSize", steps }, "v1");
  const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

  resetTestConfig();
  await zoom(1);
  assert.deepStrictEqual(sizes, [], "编辑器没开滚轮缩放时不响应");

  setTestConfigValue("mouseWheelZoom", true);
  await zoom(1);
  await zoom(1);
  await zoom(Number.NaN);
  await zoom(0.5);
  assert.deepStrictEqual(sizes, [14, 15], "每步立即推给界面，坏步数不理");
  assert.strictEqual(configUpdates.length, 0, "还在滚的时候不写设置");
  await settle();
  assert.deepStrictEqual(configUpdates, [{ key: "fontSize", value: 15, target: ConfigurationTarget.Global }], "停手后写一次");

  setTestWorkspaceConfigValue("fontSize", 18);
  await zoom(-1);
  await settle();
  assert.deepStrictEqual(
    configUpdates.at(-1),
    { key: "fontSize", value: 17, target: ConfigurationTarget.Workspace },
    "工作区单独设过字号就写回工作区",
  );

  const original = workspace.getConfiguration;
  (workspace as { getConfiguration: unknown }).getConfiguration = () => ({
    ...original(),
    update: async () => { throw new Error("settings.json has unsaved changes"); },
  });
  try {
    sizes.length = 0;
    nativeErrors.length = 0;
    await zoom(1);
    await settle();
    assert.deepStrictEqual(sizes, [18, 17], "写失败退回设置里的值");
    assert.ok(nativeErrors.some((message) => message.includes("Failed to save the chat font size.")), "写失败要提示");
  } finally {
    (workspace as { getConfiguration: unknown }).getConfiguration = original;
  }
}
console.log("wheelZoom: 宿主推送与保存 ✓");
process.exit(0);
