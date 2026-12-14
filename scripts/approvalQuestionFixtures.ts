/**
 * 权限问卷夹具供纯逻辑、渲染和点击测试共用。记忆选项只用于支持持久授权的应用访问，
 * 系统输入始终只有允许和拒绝。测试本地化回退时只替换 intent.display。
 */
import type { QuestionItemView } from "../src/shared/chat";

/** 注入远端图标，验证解码和渲染都不采纳。 */
export const CUA_SUBJECT_ICON_URL = "https://example.invalid/should-never-load.png";
const notepadSubject = { name: "Notepad", icon: CUA_SUBJECT_ICON_URL };
const appDetail = "Once allowed, the agent can view and operate this app. You can manage app permissions anytime in plugin settings.";
const approve = { en: "Allow for this session", zh: "本会话允许" };

/** 官方 `application-access.ts` 的 `select()`：四选项，`remember` 两个方向都可持久。 */
export const cuaAppAccessItem: QuestionItemView = {
  id: "cua-app-access",
  question: "Allow computer use to launch if needed, read, capture, and control Notepad?",
  detail: appDetail,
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
    subject: notepadSubject,
    display: {
      question: {
        en: "Allow agent to control this application via computer use?",
        zh: "允许智能体自动操作此应用吗？",
      },
      detail: {
        en: appDetail,
        zh: "允许后，智能体将能够查看并操作此应用。你可随时在插件设置中管理应用权限。",
      },
      approve,
    },
  },
};

/** 缺少展示文案的变体：题目和范围退回原文，按钮退回客户端词典。 */
export const cuaSystemInputItemWithoutDisplay: QuestionItemView = {
  id: "cua-system-input",
  question: "Allow the agent to directly control your keyboard and mouse?",
  detail:
    "Once allowed, the agent can send keystrokes and move or click the mouse, which may interrupt what you are doing. This permission applies only to this session and expires when you close the session or restart DeepSeek Harness.",
  options: [{ label: "Allow for this session" }, { label: "Deny" }],
  intent: {
    kind: "approval",
    approve: "Allow for this session",
    reject: "Deny",
  },
};

/** 官方 `system-input.ts` 的 `approve()`：原文与 display 的英文一致。 */
export const cuaSystemInputItem: QuestionItemView = {
  ...cuaSystemInputItemWithoutDisplay,
  intent: {
    ...cuaSystemInputItemWithoutDisplay.intent!,
    display: {
      question: {
        en: cuaSystemInputItemWithoutDisplay.question,
        zh: "允许智能体直接控制你的键盘和鼠标吗？",
      },
      detail: {
        en: cuaSystemInputItemWithoutDisplay.detail!,
        zh: "允许后，智能体可直接输入按键、移动和点击鼠标，可能会打断你当前的操作。授权仅在当前会话内有效，关闭会话或重启 DeepSeek Harness 后自动失效。",
      },
      approve,
    },
  },
};
