/** agent 预设胶囊的点击行为（真实 React DOM）：回帧前改主意，末次点击也必须发出去。 */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { AgentPresetsView } from "../src/shared/chat";
import type { WebviewToHost } from "../src/shared/ipc";
import { AgentPresetChip } from "../src/webview/components/EmptyMeta";
import { LocaleContext, TextsContext, dictionaryFor } from "../src/webview/texts";

export function run(): { checks: number; frames: WebviewToHost[] } {
  let checks = 0;
  const check = (value: unknown, message: string): void => {
    checks += 1;
    if (!value) throw new Error(message);
  };
  const frames = (globalThis as typeof globalThis & { __presetFrames: WebviewToHost[] })
    .__presetFrames;
  const texts = dictionaryFor("zh");
  // 两个内置预设（`name` 缺席即内置，展示名由客户端词典给）
  const catalog: AgentPresetsView = {
    selectable: true,
    options: [{ id: "standard", isDefault: true }, { id: "ptc" }],
    unavailable: { cordis: { id: "standard" } },
  };

  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const render = (current: string, view: AgentPresetsView = catalog): void => {
    flushSync(() =>
      root.render(
        <LocaleContext.Provider value="zh-cn">
          <TextsContext.Provider value={texts}>
            <AgentPresetChip catalog={view} current={current} sessionId="s1" />
          </TextsContext.Provider>
        </LocaleContext.Provider>,
      ),
    );
  };
  const chip = (): HTMLButtonElement => {
    const button = host.querySelector<HTMLButtonElement>("button.meta-chip");
    check(button !== null, "预设胶囊存在");
    return button!;
  };
  const card = (name: string): HTMLButtonElement => {
    const button = [...host.querySelectorAll<HTMLButtonElement>("button.preset-card")].find(
      (item) => item.querySelector(".preset-card-name")?.textContent === name,
    );
    check(button !== undefined, `菜单里有「${name}」这一档：${host.textContent}`);
    return button!;
  };
  const click = (target: HTMLButtonElement): void => {
    check(!target.disabled, "目标按钮可点击");
    flushSync(() => target.click());
  };

  // 报障现场：当前是 standard，选了 ptc，回帧前又改回 standard。
  // 宿主此时还没把 effective 值翻成 ptc，界面上 standard 仍带着选中标记；
  // 用户点它就是明确的一次选择，不能因为「点的是当前这一档」被吞掉。
  render("standard");
  check(chip().textContent?.includes(texts.presetStandardName) === true, "胶囊显示当前生效的预设");
  click(chip());
  check(
    card(texts.presetStandardName).classList.contains("is-selected"),
    "回帧前 standard 仍是选中项（界面还没收到宿主的生效值）",
  );
  click(card(texts.presetAgentName));
  check(frames.length === 1, "选 ptc 发出一笔");
  check(
    frames[0]?.type === "setAgentPreset" && frames[0].id === "ptc" && frames[0].sessionId === "s1",
    "第一笔是 ptc（带上会话 id）",
  );

  // 没有回帧、没有重新渲染：再点回 standard。它此刻仍是界面上的选中项。
  click(chip());
  const selected = card(texts.presetStandardName);
  check(selected.classList.contains("is-selected"), "再次打开菜单时 standard 仍是选中项");
  click(selected);
  check(frames.length === 2, "回帧前改回 standard 也必须发出第二笔（末次选择不许丢）");
  check(
    frames[1]?.type === "setAgentPreset" && frames[1].id === "standard" && frames[1].sessionId === "s1",
    "第二笔是用户最后点的 standard",
  );

  // 再点一次当前生效的那一档：仍是用户的明确动作，照发（宿主按在途 / 生效值去重）。
  click(chip());
  click(card(texts.presetStandardName));
  check(frames.length === 3 && frames[2]?.type === "setAgentPreset" && frames[2].id === "standard",
    "点选中的档位同样照发，界面不替宿主判断重复");

  // 历史记录里已移除的内置 cordis：按 unavailable 指向的声明显示（传统模式），菜单仍只列可选档。
  render("cordis");
  check(chip().textContent?.includes(texts.presetStandardName) === true, "隐藏的已记录预设按 unavailable 显示");
  click(chip());
  check(host.querySelectorAll("button.preset-card").length === 2, "菜单只列可选目录，不列 unavailable 里的声明");
  click(chip());
  // 唯一可选的预设就是当前值时，不渲染选择入口（官方 PresetPicker 同口径）。
  render("ptc", { selectable: true, options: [{ id: "ptc", isDefault: true }] });
  check(host.querySelector("button.meta-chip") === null, "唯一选项已选中时不画选择入口");

  root.unmount();
  host.remove();
  return { checks, frames };
}
