/** 授权卡的点击行为（真实 React DOM）：默认不记忆、记忆两方向、重复点击只发一笔。 */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import type { QuestionItemView, QuestionView } from "../src/shared/chat";
import type { WebviewToHost } from "../src/shared/ipc";
import { approvalQuestionOf } from "../src/webview/approvalQuestion";
import { ApprovalQuestionCard } from "../src/webview/components/ApprovalQuestionCard";
import { LocaleContext, TextsContext, dictionaryFor } from "../src/webview/texts";

export function run(): { checks: number; frames: WebviewToHost[] } {
  let checks = 0;
  const check = (value: unknown, message: string): void => {
    checks += 1;
    if (!value) throw new Error(message);
  };
  const frames = (globalThis as typeof globalThis & { __approvalFrames: WebviewToHost[] })
    .__approvalFrames;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const item: QuestionItemView = {
    id: "cua-app-access",
    question: "Allow computer use to control Notepad?",
    detail: "Once allowed, the agent can view and operate this app.",
    options: [
      { label: "Allow for this session" },
      { label: "Deny" },
      { label: "Always allow" },
      { label: "Always deny" },
    ],
    intent: {
      kind: "approval",
      approve: "Allow for this session",
      reject: "Deny",
      remember: { approve: "Always allow", reject: "Always deny" },
      subject: { name: "Notepad" },
      display: {
        question: { en: "Allow agent to control this application via computer use?", zh: "允许智能体自动操作此应用吗？" },
        detail: { en: "Once allowed, the agent can view and operate this app.", zh: "允许后，智能体将能够查看并操作此应用。" },
        approve: { en: "Allow for this session", zh: "本会话允许" },
      },
    },
  };
  const approval = approvalQuestionOf([item]);
  if (!approval) throw new Error("夹具必须能被识别成授权卡");
  const question: QuestionView = { requestId: "ev-cua", state: "waiting", items: [item] };
  const texts = dictionaryFor("zh");
  let epoch = 0;
  const render = (): void => {
    epoch += 1;
    flushSync(() => root.render(
      <LocaleContext.Provider value="zh-cn">
        <TextsContext.Provider value={texts}>
          <ApprovalQuestionCard question={{ ...question, requestId: epoch === 1 ? "ev-cua" : `ev-${epoch}` }} approval={approval} sessionId="s1" />
        </TextsContext.Provider>
      </LocaleContext.Provider>,
    ));
  };
  const byText = (text: string): HTMLButtonElement | undefined =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === text,
    );
  const click = (button: HTMLButtonElement | null | undefined): void => {
    check(button !== null && button !== undefined && !button.disabled, `目标按钮存在且可点击：${host.textContent}`);
    flushSync(() => button!.click());
  };

  // 1) 默认不记忆：点「本会话允许」只回普通 approve label，且答案只有一项、没有 custom。
  render();
  check(host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked === false, "记忆默认不勾选");
  click(byText("本会话允许"));
  const first = frames.at(-1);
  check(
    first?.type === "answerQuestion" && first.requestId === "ev-cua"
      && first.answers.length === 1
      && first.answers[0]?.id === "cua-app-access"
      && first.answers[0]?.selected.length === 1
      && first.answers[0]?.selected[0] === "Allow for this session"
      && first.answers[0]?.custom === undefined,
    "默认允许只回服务端的 approve label，不带 custom",
  );
  check(byText("本会话允许")?.disabled === true, "点下后按钮锁住");
  check(byText("拒绝")?.disabled === true, "另一个方向也锁住");

  // 2) 勾选记忆后点拒绝：回服务端的持久拒绝 label（不是普通 Deny）。
  render();
  const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  flushSync(() => checkbox.click());
  check(checkbox.checked === true, "可以勾选记忆");
  check(byText("始终允许") !== undefined, "选择记忆后明确告知允许的范围");
  click(byText("始终拒绝"));
  const remembered = frames.at(-1);
  check(
    remembered?.type === "answerQuestion"
      && remembered.answers[0]?.selected[0] === "Always deny",
    "勾选记忆后拒绝回服务端的 remember.reject label",
  );

  // 3) 重复点击只发一笔：第二下已经落在 disabled 上，不发帧。
  render();
  check(!host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked, "新请求不继承上一张卡的记忆选择");
  const count = frames.length;
  const allow = byText("本会话允许")!;
  flushSync(() => {
    allow.click();
    allow.click();
  });
  check(frames.length === count + 1, "同一张卡重复点击只发一笔授权帧");

  // 4) 系统输入（无 remember）：没有勾选框，不能推断权限只生效一次。
  const systemItem: QuestionItemView = {
    ...item,
    id: "cua-system-input",
    options: [{ label: "Allow for this session" }, { label: "Deny" }],
    intent: { kind: "approval", approve: "Allow for this session", reject: "Deny" },
  };
  const system = approvalQuestionOf([systemItem]);
  if (!system) throw new Error("系统输入夹具必须能被识别");
  flushSync(() => root.render(
    <LocaleContext.Provider value="zh-cn">
      <TextsContext.Provider value={texts}>
        <ApprovalQuestionCard
          key="system"
          question={{ requestId: "ev-sys", state: "waiting", items: [systemItem] }}
          approval={system}
          sessionId="s1"
        />
      </TextsContext.Provider>
    </LocaleContext.Provider>,
  ));
  check(host.querySelector('input[type="checkbox"]') === null, "系统输入没有记忆方向");
  check(byText("允许") !== undefined, "没有展示文案时不猜测有效期");

  root.unmount();
  host.remove();
  return { checks, frames };
}
