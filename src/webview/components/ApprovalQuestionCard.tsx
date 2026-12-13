import { useRef, useState } from "react";
import type { QuestionView } from "../../shared/chat";
import { pickNonBlankLocalizedText } from "../../shared/localizedText";
import {
  approvalAllowLabel,
  approvalAnswer,
  RISKY_APPROVAL_QUESTION_IDS,
  type ApprovalChoice,
  type ApprovalQuestionView,
} from "../approvalQuestion";
import { post } from "../bridge";
import { useLocale, useTexts } from "../texts";
import { CopyButton } from "./CopyButton";
import { pendingQuestionCopyText } from "./Rows";

/**
 * 授权卡（`intent.kind === "approval"`，Computer Use 的应用 / 系统输入）。
 *
 * 与普通问卷、计划审阅的**共同点**：它仍是一次 `user-questions/request`，答案仍是
 * `{answers:[{id, selected:[label]}]}`——按钮发出去的必须是服务端点名的 label。
 * **不同点**：它没有自由文本、没有「跳过」、也没有多选；允许 / 拒绝是两个明确动作，
 * 记忆是可选的第三维（勾选框默认不勾），勾上后按同一对按钮分别回 `remember` 的 label。
 *
 * 三条安全口径：
 *
 * 1. **默认不记住**：`remembered` 初始为 `false`；复选框缺席时连这个维度都没有。
 * 2. **一次只发一笔**：点下任一按钮立刻锁住（`answered`），重复点击与卸载后残留的
 *    事件都不再发帧；卡片随请求结算被宿主摘掉。
 * 3. **只画服务端给的文案**：标题 / 范围 / 「允许」按钮优先用 `intent.display` 的
 *    本地化文案，但空白（空串 / 纯空格）按缺失处理——标题与范围退回原文，允许按钮
 *    退回词典（`approvalAllowLabel`）；拒绝按钮是卡片固定文案（官方 `approval.reject`
 *    同口径），但它发回去的仍是服务端的 `reject` label。展示回退不改变作答语义：按钮
 *    按下去发回去的始终是服务端点名的 label。
 *
 * 图标**不渲染**：`subject.icon` 可能是远端 URL，本卡不引入界面无法控制的图标请求。
 */
interface ApprovalQuestionProps {
  question: QuestionView;
  approval: ApprovalQuestionView;
  sessionId?: string;
}

export function ApprovalQuestionCard(props: ApprovalQuestionProps) {
  // 连续到达的请求可能复用同一输入槽。勾选和提交锁都必须随请求同步重置。
  const key = JSON.stringify([props.sessionId, props.question.requestId]);
  return <ApprovalDecision key={key} {...props} />;
}

function ApprovalDecision({ question, approval, sessionId }: ApprovalQuestionProps) {
  const texts = useTexts();
  const locale = useLocale();
  const [remembered, setRemembered] = useState(false);
  const [answered, setAnswered] = useState(false);
  /** 同步闸：同一 tick 里的第二次点击在 state 更新前就返回，绝不发第二笔。 */
  const submitted = useRef(false);

  const subject = approval.subject?.name;
  const title = pickNonBlankLocalizedText(approval.display?.question, locale) ?? approval.question;
  const scope = pickNonBlankLocalizedText(approval.display?.detail, locale) ?? approval.detail;
  const allowLabel = approvalAllowLabel(approval, remembered, texts, locale);
  const rejectLabel = remembered && approval.remember?.reject ? texts.approvalRejectAlways : texts.reject;
  const risky = RISKY_APPROVAL_QUESTION_IDS.has(question.items[0]?.id ?? "");
  const copyText = pendingQuestionCopyText(question.items, {}, {}, {
    custom: texts.questionCustomTitle,
  });

  const choose = (choice: ApprovalChoice) => {
    if (answered || submitted.current) return;
    submitted.current = true;
    setAnswered(true);
    post({
      type: "answerQuestion",
      requestId: question.requestId,
      answers: [approvalAnswer(approval, choice, remembered)],
    });
  };

  return (
    <section
      className={`approval-question${subject === undefined ? "" : " has-subject"}`}
      aria-label={texts.approvalQuestionAria}
      aria-busy={answered}
      data-request-id={question.requestId}
      data-session-id={sessionId}
    >
      <div className="approval-question-strip">
        <span className="approval-question-dot" aria-hidden />
        <span>{texts.approvalQuestionWaiting}</span>
        {copyText.trim() === "" ? null : (
          <span className="card-copy-actions">
            <CopyButton text={copyText} />
          </span>
        )}
      </div>
      <div className="approval-question-body">
        {subject === undefined ? null : (
          <div className="approval-question-subject">
            <strong>{subject}</strong>
          </div>
        )}
        <div className="approval-question-title">{title}</div>
        <p className="approval-question-scope">{scope}</p>
        {risky ? (
          <div className="approval-question-risk" role="note">
            <span className="approval-question-risk-label">{texts.approvalRiskLabel}</span>
            <strong className="approval-question-risk-title">
              {texts.approvalRiskTitle}
            </strong>
            {texts.approvalRiskNotice.split("\n\n").map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
        ) : null}
      </div>
      <div className="approval-question-actions">
        {approval.remember === undefined ? null : (
          <label className="approval-question-remember">
            <input
              type="checkbox"
              checked={remembered}
              disabled={answered}
              onChange={(event) => setRemembered(event.target.checked)}
            />
            <span>{!approval.remember.reject ? texts.approvalRememberAllowOnly
              : subject === undefined ? texts.approvalRemember : texts.approvalRememberForApp}</span>
          </label>
        )}
        <div className="approval-question-buttons">
          <button type="button" className="btn" disabled={answered} onClick={() => choose("reject")}>
            {rejectLabel}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={answered}
            onClick={() => choose("allow")}
          >
            {allowLabel}
          </button>
        </div>
      </div>
    </section>
  );
}
