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
 * - 悬停期间这一行开始新一轮：旧锚点作废，提示改写一次到那一刻，然后在新一轮里继续稳定；
 * - 真实双帧序（status 帧 + 投影帧，正反两种先后）最终都收敛到 `through` 口径，累计不倒退；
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

/** 观察一行上的原生 `title` 写入；回调会取走记录，所以这里按发生顺序缓存写成的值。 */
interface Watch {
  /** 自上次取走以来每一次原生 `title` 写入的值（按发生顺序）。 */
  titleWrites(): string[];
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
  const tick = async (next = now + 1_000): Promise<void> => {
    now = next;
    await render();
  };
  const watch = (node: Element): Watch => {
    const writes: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes" && record.attributeName === "title") {
          writes.push((record.target as Element).getAttribute("title") ?? "");
        }
      }
    });
    observer.observe(node, {
      attributes: true,
      attributeOldValue: true,
      childList: true,
      characterData: true,
      subtree: true,
    });
    return {
      titleWrites: () => {
        for (const record of observer.takeRecords()) {
          if (record.type === "attributes" && record.attributeName === "title") {
            writes.push((record.target as Element).getAttribute("title") ?? "");
          }
        }
        return writes.splice(0, writes.length);
      },
      stop: () => observer.disconnect(),
    };
  };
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
    check(watcher.titleWrites().length === 0, "进入悬停本身不改写 title（值相同就不该写 DOM）");
    const writes: string[] = [];
    const tails: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      await tick();
      writes.push(...watcher.titleWrites());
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
    const stoppedWrites = watcher.titleWrites();
    check(stoppedWrites.length === 1, `停止那一刻提示只更新一次：实际 ${JSON.stringify(stoppedWrites)}`);
    check(
      title() === "调研 MCP 工具清单\n计时截至最后一次更新 · 累计 3 秒",
      `停止后的提示必须换成投影 through 的口径（不再说「本轮已运行」）：实际 ${JSON.stringify(title())}`,
    );
    check(metrics() === "3 秒", `停止后的行尾时长冻结在 through：实际 ${JSON.stringify(metrics())}`);
    await tick();
    await tick();
    check(watcher.titleWrites().length === 0, "已停止的行不再改写 title（这一档不读时钟）");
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
    check(reentered.titleWrites().length === 0, "再次悬停后同样不每秒改写 title");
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
    check(enWatch.titleWrites().length === 0, "英文提示在悬停期间同样不被每秒改写");
    enWatch.stop();

    // ---------- ⑦ 悬停期间这一行开始新一轮：冻结推进一次，之后在新一轮里稳定 ----------
    //
    // `frozenAt` 只在指针进出时更新；若悬停期间这一行收尾后又开了新一轮，旧锚点
    // （上一轮的进入时刻）已经早于新一轮的 `active.since`。继续拿它算「本轮」会得到
    // 负数再截成 0，并与仍在前进的行尾矛盾，而且会一直停在那个错值。判据是
    // 「冻结时刻仍属于当前这一轮」：新一轮开始时把锚点推进到当前时刻（只改写一次），
    // 不退回每秒实时读数（那等于恢复每秒改写 `title`）。
    texts = zh;
    entry = {
      id: "child-1",
      label: "调研 MCP 工具清单",
      mode: "continuable",
      createdAt: 1,
      activity: "running",
      timing: { settledMs: 1_000, active: { since: 5_000, through: 7_000 } },
    };
    now = 9_000;
    await reset();
    await pointer("pointerover");
    check(
      title() === "调研 MCP 工具清单\n本轮已运行 4 秒 · 累计 5 秒",
      `前置：新一轮开始前提示冻结在进入那一刻：实际 ${JSON.stringify(title())}`,
    );
    await tick(now + 1_000);
    const newTurnWatch = watch(row());
    // 新一轮的投影帧比轮次起点晚到 2 秒（真实帧序里常见）。
    entry = {
      ...entry,
      timing: { settledMs: 5_000, active: { since: 12_000, through: 12_000 } },
    };
    now = 14_000;
    await render();
    const newTurnWrites = newTurnWatch.titleWrites();
    check(
      newTurnWrites.join(" | ") === "调研 MCP 工具清单\n本轮已运行 2 秒 · 累计 7 秒",
      `新一轮开始时提示只改写一次，且改写的是这一轮的真实读数（不是旧锚点算出的 0 秒）：实际 ${JSON.stringify(newTurnWrites)}`,
    );
    const newTurnTail = metrics();
    check(
      title() === "调研 MCP 工具清单\n本轮已运行 2 秒 · 累计 7 秒",
      `重新冻结那一刻详情与行尾同一时刻：实际 ${JSON.stringify(title())}`,
    );
    check(newTurnTail === "7 秒", `重新冻结那一刻行尾读同一个时刻：实际 ${JSON.stringify(newTurnTail)}`);
    await tick(now + 1_000);
    await tick(now + 1_000);
    const newTurnLaterWrites = newTurnWatch.titleWrites();
    check(
      newTurnLaterWrites.length === 0,
      `重新冻结后新一轮里不再每秒改写 title（不退回实时读数）：实际 ${JSON.stringify(newTurnLaterWrites)}`,
    );
    check(
      title() === "调研 MCP 工具清单\n本轮已运行 2 秒 · 累计 7 秒",
      `详情停在新一轮那一刻，不再停在旧轮锚点算出的 0 秒：实际 ${JSON.stringify(title())}`,
    );
    check(metrics() === "9 秒", `重新冻结不影响行尾每秒前进：实际 ${metrics()}`);
    newTurnWatch.stop();

    // ---------- ⑧ 真实双帧序 A：先 status（目录重推）、后 subagentTiming 投影帧 ----------
    //
    // 停止时 `api-session/status` false 的目录重推与随后带新 `through` 的投影帧各触发
    // 一次；两次读数都必须落在 `through` 口径上，且累计只能前进（先 3 秒后 4 秒），
    // 不能出现「先显示累计 X 再退回更小值」。
    entry = {
      ...entry,
      activity: "running",
      timing: { settledMs: 1_000, active: { since: 5_000, through: 7_000 } },
    };
    now = 9_000;
    await reset();
    await pointer("pointerover");
    const forwardWatch = watch(row());
    const stoppedTitle = (total: string): string => `调研 MCP 工具清单\n计时截至最后一次更新 · 累计 ${total}`;
    // 第一帧：状态转到不在跑，目录带着账本里当时的 `through`（7_000）重推。
    entry = { ...entry, activity: "inactive" };
    await render();
    const statusFrameWrites = forwardWatch.titleWrites();
    check(
      statusFrameWrites.join(" | ") === stoppedTitle("3 秒"),
      `status 帧先把提示换到 through 口径（累计 3 秒）：实际 ${JSON.stringify(statusFrameWrites)}`,
    );
    // 第二帧：子代理自己的 `subagentTiming` 投影帧把 `through` 推到 8_000。
    entry = { ...entry, timing: { settledMs: 1_000, active: { since: 5_000, through: 8_000 } } };
    await render();
    const projectionFrameWrites = forwardWatch.titleWrites();
    check(
      projectionFrameWrites.join(" | ") === stoppedTitle("4 秒"),
      `投影帧只把累计往前推到新的 through（4 秒），不退回更小值：实际 ${JSON.stringify(projectionFrameWrites)}`,
    );
    check(
      title() === stoppedTitle("4 秒") && metrics() === "4 秒",
      `双帧序最终收敛到 through 口径（详情与行尾一致）：实际 ${JSON.stringify(title())} / ${JSON.stringify(metrics())}`,
    );
    await tick(now + 1_000);
    await tick(now + 1_000);
    check(forwardWatch.titleWrites().length === 0, "双帧序落定后不再随时钟改写 title");
    check(title() === stoppedTitle("4 秒"), `双帧序落定后文案不变：实际 ${JSON.stringify(title())}`);
    forwardWatch.stop();

    // ---------- ⑨ 真实双帧序 B：先投影帧（仍运行）、后 status 帧 ----------
    //
    // 反序时投影帧到得早：运行中那一档读当前时刻，`through` 前进本身不改写提示；
    // 随后的状态帧一次落到账本里已经推进过的 `through`，所以仍然只改写一次。
    entry = {
      ...entry,
      activity: "running",
      timing: { settledMs: 1_000, active: { since: 5_000, through: 7_000 } },
    };
    now = 9_000;
    await reset();
    await pointer("pointerover");
    const reverseWatch = watch(row());
    // 第一帧：投影帧先到（状态仍说运行中），`through` 前进到 8_000。
    entry = { ...entry, timing: { settledMs: 1_000, active: { since: 5_000, through: 8_000 } } };
    await render();
    const runningProjectionWrites = reverseWatch.titleWrites();
    check(
      runningProjectionWrites.length === 0,
      `运行中的投影帧不改写悬停提示（运行那一档读当前时刻）：实际 ${JSON.stringify(runningProjectionWrites)}`,
    );
    check(
      title() === "调研 MCP 工具清单\n本轮已运行 4 秒 · 累计 5 秒",
      `投影帧到达后提示仍冻结在进入那一刻：实际 ${JSON.stringify(title())}`,
    );
    await tick(now + 1_000);
    // 第二帧：状态转到不在跑，目录带着账本里已经推进过的 `through`（8_000）重推。
    entry = { ...entry, activity: "inactive" };
    await render();
    const reverseStatusWrites = reverseWatch.titleWrites();
    check(
      reverseStatusWrites.join(" | ") === stoppedTitle("4 秒"),
      `反序时状态帧一次落到最新 through（累计 4 秒）：实际 ${JSON.stringify(reverseStatusWrites)}`,
    );
    check(
      title() === stoppedTitle("4 秒") && metrics() === "4 秒",
      `反序最终同样收敛到 through 口径（详情与行尾一致）：实际 ${JSON.stringify(title())} / ${JSON.stringify(metrics())}`,
    );
    await tick(now + 1_000);
    check(reverseWatch.titleWrites().length === 0, "反序落定后不再随时钟改写 title");
    reverseWatch.stop();

    // ---------- ⑩ 菜单关闭：整棵清单卸载，不留任何行或状态 ----------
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
