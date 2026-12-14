/**
 * 授权意图（`intent.kind === "approval"`）的识别、作答与线格式验形。
 *
 * 这一组钉的是「不会误授权」：
 *
 * 1. **收窄**：只有恰好一道单选、带范围、且选项与服务端点名的动作 label 逐一对应的请求
 *    才能画成固定动作卡（应用访问四个、系统输入两个）；多题、多选、多一个选项、label
 *    缺失或重复一律退回通用问卷（所有选项仍然可达，但没有「两个按钮表达不完」的授权捷径）。
 * 2. **默认不记住**：`approvalAnswer(..., false)` 只回普通 label；勾选记忆后也只回
 *    服务端 `remember` 点名的 label，绝不拼 `custom`。
 * 3. **旧 always 语义**：≤ 0.2.3-alpha.4 只有持久**允许**一侧，拒绝仍回普通 reject；
 *    新 `remember` 同时出现时以新字段为准。
 * 4. **有 wait 不走专卡**：定时问卷可能被只读观察者答复，宿主不把 approval 意图过线。
 *
 * 运行：npm test（已在 esbuild.scripts.mjs 的 entries 里登记）
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { QuestionIntentView, QuestionItemView } from "../src/shared/chat";
import { questionIntentFromWire } from "../src/shared/questionIntent";
import { questionItemsFromWire } from "../src/shared/questionView";
import {
  approvalAnswer,
  approvalQuestionOf,
  RISKY_APPROVAL_QUESTION_IDS,
} from "../src/webview/approvalQuestion";
import { cuaAppAccessItem, cuaSystemInputItem } from "./approvalQuestionFixtures";

// 请求夹具（官方应用访问 / 系统输入的真实形状）在 `approvalQuestionFixtures.ts`，
// 与渲染、真 DOM 点击两份断言共用，避免各抄一份后形状跑偏。

// ---------- 1. 官方应用授权：目标、范围、四个动作 label、展示文案都认出 ----------
{
  const view = approvalQuestionOf([cuaAppAccessItem]);
  assert.ok(view, "官方的 `approval` 意图必须认出来");
  assert.strictEqual(view.id, "cua-app-access");
  assert.strictEqual(view.detail, cuaAppAccessItem.detail, "范围取题目的 detail");
  assert.strictEqual(view.approve.label, "Allow for this session", "允许回服务端 label");
  assert.strictEqual(view.reject.label, "Deny", "拒绝回服务端 label");
  assert.strictEqual(view.remember?.approve.label, "Always allow");
  assert.strictEqual(view.remember?.reject?.label, "Always deny");
  assert.deepStrictEqual(view.subject, { name: "Notepad" }, "subject 只留名字，图标不过线");
  assert.ok(!("icon" in (view.subject ?? {})), "远端图标不得进入视图");
  assert.strictEqual(view.display?.question.zh, "允许智能体自动操作此应用吗？");
  assert.ok(RISKY_APPROVAL_QUESTION_IDS.has(view.id), "应用授权要显示官方风险说明");

  const allow = approvalAnswer(view, "allow");
  assert.deepStrictEqual(allow, { id: "cua-app-access", selected: ["Allow for this session"] });
  assert.ok(!("custom" in allow), "授权答案不能带自由文本");
  const rememberAllow = approvalAnswer(view, "allow", true);
  assert.deepStrictEqual(rememberAllow, { id: "cua-app-access", selected: ["Always allow"] });
  const reject = approvalAnswer(view, "reject");
  assert.deepStrictEqual(reject, { id: "cua-app-access", selected: ["Deny"] });
  const rememberReject = approvalAnswer(view, "reject", true);
  assert.deepStrictEqual(rememberReject, { id: "cua-app-access", selected: ["Always deny"] });
}
console.log("approvalQuestion: 应用授权 → 固定动作 + 两方向记忆 ✓");

// ---------- 2. 系统输入：没有 remember，不画记忆勾选框 ----------
{
  const view = approvalQuestionOf([cuaSystemInputItem]);
  assert.ok(view);
  assert.strictEqual(view.remember, undefined, "系统输入授权仅限本会话，不提供持久记忆");
  assert.strictEqual(view.subject, undefined, "系统输入没有目标应用");
  assert.deepStrictEqual(approvalAnswer(view, "allow", true), {
    id: "cua-system-input",
    selected: ["Allow for this session"],
  }, "没有 remember 时勾选也不会改变答案");
}
console.log("approvalQuestion: 系统输入无记忆方向 ✓");

// ---------- 3. 旧 always 只有持久允许；新 remember 同时出现时新字段权威 ----------
{
  const legacy: QuestionItemView = {
    ...cuaAppAccessItem,
    options: [{ label: "Allow for this session" }, { label: "Deny" }, { label: "Always allow" }],
    intent: {
      kind: "approval",
      approve: "Allow for this session",
      reject: "Deny",
      always: "Always allow",
    },
  };
  const view = approvalQuestionOf([legacy]);
  assert.ok(view, "旧代 `always` 仍能认");
  assert.strictEqual(view.remember?.approve.label, "Always allow");
  assert.strictEqual(view.remember?.reject, undefined, "旧代没有持久拒绝");
  assert.deepStrictEqual(approvalAnswer(view, "allow", true), {
    id: "cua-app-access",
    selected: ["Always allow"],
  });
  assert.deepStrictEqual(approvalAnswer(view, "reject", true), {
    id: "cua-app-access",
    selected: ["Deny"],
  }, "旧代勾选记忆后拒绝仍回普通 reject label");

  // 两代字段同时出现：选项按新 remember 的四个 label，旧 always 不应参与。
  const both: QuestionItemView = {
    ...cuaAppAccessItem,
    intent: {
      kind: "approval",
      approve: "Allow for this session",
      reject: "Deny",
      remember: { approve: "Always allow", reject: "Always deny" },
      always: "Legacy always",
      subject: { name: "Notepad" },
      display: cuaAppAccessItem.intent?.display,
    } as QuestionIntentView,
  };
  const newer = approvalQuestionOf([both]);
  assert.ok(newer, "新 remember 优先");
  assert.strictEqual(newer.remember?.reject?.label, "Always deny");
  assert.deepStrictEqual(approvalAnswer(newer, "allow", true), {
    id: "cua-app-access",
    selected: ["Always allow"],
  }, "有 remember 时不回旧 always");
}
console.log("approvalQuestion: 旧 always 只持久允许、新 remember 权威 ✓");

// ---------- 4. 表达不完 / 形状异常的请求一律退回通用问卷 ----------
{
  const cases: [string, QuestionItemView[]][] = [
    ["多题请求", [cuaAppAccessItem, { ...cuaAppAccessItem, id: "second" }]],
    ["多选", [{ ...cuaAppAccessItem, multiSelect: true }]],
    ["没有范围 detail", [{ ...cuaAppAccessItem, detail: undefined }]],
    ["范围是空串", [{ ...cuaAppAccessItem, detail: "   " }]],
    ["没有 intent", [{ ...cuaAppAccessItem, intent: undefined }]],
    ["intent 不是 approval", [{ ...cuaAppAccessItem, intent: { kind: "plan-review", approve: "Allow for this session" } }]],
    ["意图缺 reject", [{ ...cuaAppAccessItem, intent: { kind: "approval", approve: "Allow for this session" } as QuestionIntentView }]],
    ["意图 approve / reject 相同", [{ ...cuaAppAccessItem, intent: { kind: "approval", approve: "Deny", reject: "Deny" } }]],
    [
      "选项少一个",
      [{ ...cuaAppAccessItem, options: cuaAppAccessItem.options.slice(0, 3) }],
    ],
    [
      "选项多一个",
      [{ ...cuaAppAccessItem, options: [...cuaAppAccessItem.options, { label: "Later" }] }],
    ],
    [
      "选项 label 对不上",
      [{ ...cuaAppAccessItem, options: [{ label: "Allow for this session" }, { label: "Deny" }, { label: "Yes" }, { label: "Always deny" }] }],
    ],
    [
      "remember label 重复",
      [
        {
          ...cuaAppAccessItem,
          intent: {
            kind: "approval",
            approve: "Allow for this session",
            reject: "Deny",
            remember: { approve: "Always allow", reject: "Always allow" },
          },
        },
      ],
    ],
    [
      "remember 形状不对（不回落旧 always）",
      [
        {
          ...cuaAppAccessItem,
          intent: {
            kind: "approval",
            approve: "Allow for this session",
            reject: "Deny",
            remember: { approve: "Always allow" },
            always: "Always allow",
          } as unknown as QuestionIntentView,
        },
      ],
    ],
  ];
  for (const [label, items] of cases) {
    assert.strictEqual(approvalQuestionOf(items), undefined, `${label}：必须退回通用问卷`);
  }
}
console.log("approvalQuestion: 表达不完的授权请求退回通用问卷 ✓");

// ---------- 5. 线格式验形：只留需要的字段，图标不过线 ----------
{
  const sanitized = questionIntentFromWire(cuaAppAccessItem.intent);
  assert.ok(sanitized);
  assert.deepStrictEqual(sanitized.subject, { name: "Notepad" });
  assert.strictEqual(sanitized.remember?.reject, "Always deny");

  assert.strictEqual(questionIntentFromWire(null), undefined);
  assert.strictEqual(questionIntentFromWire({ kind: "" }), undefined);
  assert.strictEqual(questionIntentFromWire({ kind: "approval" }), undefined, "缺 label 的意图作废");
  assert.deepStrictEqual(
    questionIntentFromWire({ kind: "other", approve: "x", subject: { name: "s", icon: "https://x" } }),
    { kind: "other" },
    "未知 kind 只留 kind，不带不可信字段",
  );
  const badDisplay = questionIntentFromWire({
    kind: "approval",
    approve: "A",
    reject: "B",
    display: { question: { zh: "只有中文，没有 en" }, detail: "not-a-record" },
  });
  assert.deepStrictEqual(badDisplay, { kind: "approval", approve: "A", reject: "B" }, "坏展示文案整份丢掉");
}
console.log("approvalQuestion: 线格式逐字段验形、图标不过线 ✓");

// ---------- 6. 有 wait 的请求不保留 approval 意图 ----------
{
  const request = {
    questions: [cuaAppAccessItem],
    wait: { callId: "call_1", timed: true },
  };
  const timed = questionItemsFromWire(request.questions, request.wait !== undefined);
  assert.strictEqual(timed[0]?.intent, undefined, "定时请求的 approval 意图不得过线");
  assert.ok(timed[0]?.options.length === 4, "题目本身仍保留（退回通用问卷）");

  const blocking = questionItemsFromWire(request.questions, false);
  assert.strictEqual(blocking[0]?.intent?.kind, "approval", "阻塞请求保留授权意图");
  assert.strictEqual(questionItemsFromWire([cuaAppAccessItem], false)[0]?.id, "cua-app-access");
  for (const malformed of [[cuaAppAccessItem, null], [{ ...cuaAppAccessItem, multiSelect: "true" }],
    [{ ...cuaAppAccessItem, options: [...cuaAppAccessItem.options, null] }]]) {
    assert.equal(approvalQuestionOf(questionItemsFromWire(malformed)), undefined, "不能把坏请求清洗成授权卡");
  }

  // 未声明 multiSelect 的题不会凭空变成多选；坏选项 / 坏标题被丢掉而不是过线。
  const dirty = questionItemsFromWire([
    { id: "q", question: "Q", header: 7, detail: null, options: [{ label: 1 }, { label: "OK" }] },
    { id: "", question: "no id" },
    "not-an-object",
  ]);
  assert.deepStrictEqual(dirty, [{ id: "q", question: "Q", options: [{ label: "OK" }] }]);
}
console.log("approvalQuestion: 有 wait 不走专卡、坏字段不过线 ✓");

// ---------- 7. 接线：宿主用验形入口，授权答复走同一份 answerQuestion ----------
{
  const controller = readFileSync(join(process.cwd(), "src", "dsh", "controller.ts"), "utf8");
  assert.ok(
    /questionItemsFromWire\(request\.questions, request\.wait !== undefined\)/.test(controller),
    "waterfall 投递必须经过验形入口，并把 wait 一起传进去",
  );
  const adapter = readFileSync(join(process.cwd(), "src", "dsh", "adapter.ts"), "utf8");
  assert.ok(
    /dropApprovalQuestionCard\(requestId\)/.test(adapter),
    "授权意图答复 / 撤回后要像工具审批那样整段摘卡",
  );
}
console.log("approvalQuestion: 宿主验形与摘卡接线 ✓");

console.log("\napprovalQuestion: all assertions passed");
