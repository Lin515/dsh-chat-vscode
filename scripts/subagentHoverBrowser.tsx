/**
 * 子代理目录行悬停提示的 DOM 回归（独立 jsdom realm，不连接 DSH）：供
 * `scripts/subagentHover.test.ts` 打包执行，也可在真实 Chromium 里跑同一入口。
 *
 * 钉住的是**确定事实**，不是观感：
 *
 * - 运行中的行，悬停期间原生 `title` **一个属性写都不发生**（提示不会每秒重弹）；
 * - 同一行 DOM 节点不被替换（不是靠 key 重建「看起来没变」）；
 * - 行尾紧凑时长照旧每秒前进，与提示互不牵连；
 * - 运行中 → 停止只改一次提示（换成投影 `through` 的口径），之后不再变；
 * - 移出再移入取最新值；键盘聚焦不冻结；提示仍是「标签 + 详情」两行；
 * - 中英两份文案都走同一条路。
 *
 * 注意 React 18 的 continuous 事件（`pointerover` / `pointerout`）按连续优先级
 * **异步**提交，因此每一步之后都等一个宏任务再看 DOM；`MutationObserver` 的回调
 * 也会在微任务里取走记录，所以这里自己缓存。
 *
 * 原生提示的实际弹出、位置与闪烁属于浏览器 / 系统绘制，jsdom 观察不到，
 * 由 `?timing=1` 预览与安装端人工验收，见 `docs/design-projections.md`。
 */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { SubagentView } from "../src/shared/chat";
import { SubagentCatalogRow } from "../src/webview/App";
import { TextsContext, dictionaryFor } from "../src/webview/texts";

/** 观察一行上的 DOM 变化；回调会取走记录，所以这里自己缓存再交出去。 */
interface Watch {
  records(): MutationRecord[];
  stop(): void;
}

/** 等一个宏任务：连续优先级的状态更新要等调度器跑完才落到 DOM。 */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

export async function run(): Promise<{ checks: number }> {
  let checks = 0;
  const check = (value: unknown, message: string): void => {
    checks += 1;
    if (!value) throw new Error(message);
  };

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const zh = dictionaryFor("zh");
  const en = dictionaryFor("en");
  let texts = zh;

  let entry: SubagentView = {
    id: "child-1",
    label: "调研 MCP 工具清单",
    mode: "continuable",
    createdAt: 1,
    activity: "running",
    timing: { settledMs: 1_000, active: { since: 5_000, through: 6_000 } },
  };
  let now = 8_000;

  const render = async (): Promise<void> => {
    flushSync(() =>
      root.render(
        <TextsContext.Provider value={texts}>
          <SubagentCatalogRow entry={entry} current={false} depth={1} now={now} onOpen={() => undefined} />
        </TextsContext.Provider>,
      ),
    );
    await settle();
  };
  /** 卸载再挂载：`frozenAt` 是组件内状态，换一份文本重来时必须是全新的一行。 */
  const reset = async (): Promise<void> => {
    flushSync(() => root.render(null));
    await render();
  };
  const row = (): HTMLButtonElement => {
    const found = host.querySelector<HTMLButtonElement>("button.subagent-row");
    if (!found) throw new Error("前置：目录行没有渲染出来");
    return found;
  };
  const title = (): string => row().getAttribute("title") ?? "";
  const metrics = (): string => row().querySelector(".subagent-row-metrics")?.textContent ?? "";
  /** 前进一秒（与 `SessionTitle` 里每秒一次的状态更新同形）。 */
  const tick = async (): Promise<void> => {
    now += 1_000;
    await render();
  };
  const watch = (node: Element): Watch => {
    const buffered: MutationRecord[] = [];
    const observer = new MutationObserver((records) => {
      buffered.push(...records);
    });
    observer.observe(node, {
      attributes: true,
      attributeOldValue: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
    return {
      records: () => {
        buffered.push(...observer.takeRecords());
        return buffered.splice(0, buffered.length);
      },
      stop: () => observer.disconnect(),
    };
  };
  /** 把一批记录收窄成「原生 title 被写了几次、每次写成了什么」。 */
  const titleWrites = (records: MutationRecord[]): string[] =>
    records
      .filter((record) => record.type === "attributes" && record.attributeName === "title")
      .map((record) => (record.target as Element).getAttribute("title") ?? "");
  const pointer = async (type: "pointerover" | "pointerout"): Promise<void> => {
    const button = row();
    // React 的 onPointerEnter / onPointerLeave 由 pointerover / pointerout 合成，
    // 判据是 relatedTarget 在不在同一棵子树里。
    button.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body }));
    await settle();
  };

  try {
    // ---------- ① 不在悬停时：提示跟着每秒前进（现状即基线） ----------
    await render();
    check(
      title() === "调研 MCP 工具清单\n本轮已运行 3 秒 · 累计 4 秒",
      `未悬停时提示按当前时刻算本轮与累计：实际 ${JSON.stringify(title())}`,
    );
    check(metrics() === "4 秒", `行尾紧凑时长同步：实际 ${JSON.stringify(metrics())}`);
    await tick();
    check(
      title() === "调研 MCP 工具清单\n本轮已运行 4 秒 · 累计 5 秒",
      `未悬停时每秒更新提示（冻结只属于悬停期间）：实际 ${JSON.stringify(title())}`,
    );

    // ---------- ② 悬停期间：原生 title 一个写都不发生，行尾照旧前进 ----------
    const hovered = row();
    const watcher = watch(hovered);
    // 指针进入：提示停在行尾这一帧正在显示的时刻（now = 9000）
    const frozenTitle = "调研 MCP 工具清单\n本轮已运行 4 秒 · 累计 5 秒";
    await pointer("pointerover");
    check(
      title() === frozenTitle,
      `进入悬停时提示取行尾正在显示的同一时刻（不跳）：实际 ${JSON.stringify(title())}`,
    );
    check(titleWrites(watcher.records()).length === 0, "进入悬停本身不改写 title（值相同就不该写 DOM）");
    const writes: string[] = [];
    const tails: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      await tick();
      writes.push(...titleWrites(watcher.records()));
      tails.push(metrics());
      check(host.querySelectorAll("button.subagent-row").length === 1, "行没有被拆成多个节点");
      check(row() === hovered, "悬停期间行 DOM 节点不被替换（key 稳定不是靠重建）");
    }
    check(
      writes.length === 0,
      `悬停期间每秒一次的重渲染不得改写原生 title（否则提示会每秒重弹）：实际写了 ${JSON.stringify(writes)}`,
    );
    check(
      title() === frozenTitle,
      `悬停期间提示内容冻结在进入那一刻：实际 ${JSON.stringify(title())}`,
    );
    check(
      tails.join(" / ") === "6 秒 / 7 秒 / 8 秒",
      `悬停期间行尾秒数必须继续每秒前进：实际 ${tails.join(" / ")}`,
    );

    // ---------- ③ 运行中 → 停止：只改一次，之后不再变 ----------
    entry = {
      ...entry,
      activity: "inactive",
      timing: { settledMs: 1_000, active: { since: 5_000, through: 7_500 } },
    };
    await tick();
    const stoppedWrites = titleWrites(watcher.records());
    check(stoppedWrites.length === 1, `停止那一刻提示只更新一次：实际 ${JSON.stringify(stoppedWrites)}`);
    check(
      title() === "调研 MCP 工具清单\n计时截至最后一次更新 · 累计 3 秒",
      `停止后的提示必须换成投影 through 的口径（不再说「本轮已运行」）：实际 ${JSON.stringify(title())}`,
    );
    check(metrics() === "3 秒", `停止后的行尾时长冻结在 through：实际 ${JSON.stringify(metrics())}`);
    await tick();
    await tick();
    check(titleWrites(watcher.records()).length === 0, "已停止的行不再改写 title（这一档不读时钟）");
    check(metrics() === "3 秒", `已停止的行尾不再前进：实际 ${JSON.stringify(metrics())}`);
    watcher.stop();

    // ---------- ④ 移出：回到实时；再移入取最新值 ----------
    await pointer("pointerout");
    entry = {
      ...entry,
      activity: "running",
      timing: { settledMs: 1_000, active: { since: 5_000, through: 19_000 } },
    };
    // 移出后 now = 15000：本轮 10 秒、累计 11 秒
    await render();
    check(
      title() === "调研 MCP 工具清单\n本轮已运行 10 秒 · 累计 11 秒",
      `移出悬停后提示回到实时：实际 ${JSON.stringify(title())}`,
    );
    await tick();
    check(
      title() === "调研 MCP 工具清单\n本轮已运行 11 秒 · 累计 12 秒",
      `移出悬停后每秒照旧更新：实际 ${JSON.stringify(title())}`,
    );
    const reentered = watch(row());
    const latest = "调研 MCP 工具清单\n本轮已运行 11 秒 · 累计 12 秒";
    await pointer("pointerover");
    check(title() === latest, `再次移入冻结的是最新值：实际 ${JSON.stringify(title())}`);
    await tick();
    await tick();
    check(titleWrites(reentered.records()).length === 0, "再次悬停后同样不每秒改写 title");
    check(title() === latest, `再次悬停冻结在最新值：实际 ${JSON.stringify(title())}`);
    check(metrics() === "14 秒", `再次悬停行尾继续前进：实际 ${JSON.stringify(metrics())}`);
    reentered.stop();

    // ---------- ⑤ 键盘聚焦：不冻结（原生提示本来就不在聚焦时出现） ----------
    await pointer("pointerout");
    await tick();
    row().focus();
    check(document.activeElement === row(), "前置：键盘能聚焦到目录行");
    await tick();
    check(
      title() === "调研 MCP 工具清单\n本轮已运行 15 秒 · 累计 16 秒",
      `聚焦不冻结提示：读到的必须是最新值：实际 ${JSON.stringify(title())}`,
    );
    check(title().split("\n").length === 2, "提示仍是「标签 + 详情」两行（换行不被吃掉）");
    check(
      title().split("\n")[1] === "本轮已运行 15 秒 · 累计 16 秒" &&
        !title().split("\n")[1]?.includes("\n"),
      "详情自己只有一行",
    );

    // ---------- ⑥ 英文词典走同一条路 ----------
    texts = en;
    entry = { ...entry, activity: "running", timing: { settledMs: 1_000, active: { since: 5_000, through: 6_000 } } };
    now = 10_000;
    await reset();
    check(
      title() === "调研 MCP 工具清单\ncurrent turn 5s · total 6s",
      `英文提示同口径：实际 ${JSON.stringify(title())}`,
    );
    const enWatch = watch(row());
    await pointer("pointerover");
    await tick();
    await tick();
    check(titleWrites(enWatch.records()).length === 0, "英文提示在悬停期间同样不被每秒改写");
    enWatch.stop();

    // ---------- ⑦ 菜单关闭：整棵清单卸载，不留任何行或状态 ----------
    flushSync(() => root.render(null));
    check(host.querySelector("button.subagent-row") === null, "菜单关闭后目录行整行卸载");
    check(host.innerHTML === "", "卸载后没有残留的悬停提示节点");

    return { checks };
  } finally {
    flushSync(() => root.render(null));
    root.unmount();
    host.remove();
  }
}
