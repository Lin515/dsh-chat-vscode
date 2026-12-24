import type {
  TodoChanges as TodoChangesModel,
  TodoChangesCaption,
  TodoChangesEmpty,
  TodoChangesItem,
  TodoStatus,
} from "../../shared/todoChanges";
import { IconCheck, IconChevronRight, IconPlay } from "../icons";
import { useTexts, type Texts } from "../texts";

/**
 * `todo_write` 的完整详情卡：官方 `ToolDetails` + `todoDiffModel` 的只读差异视图。
 *
 * 渲染约定：
 * - 本组件是 `.row-body.tool-detail` 里的一个 `.tool-section`：caption 是固定抬头，
 *   正文在 `.todo-detail-body` 里独立滚动；外框与段间分隔由行壳统一布局负责。
 * - 标题、状态、变化标签全部按当前界面语言渲染；模型只带语言中立的枚举。
 * - 未变化项用原生 `<details>` 折叠，默认收起，键盘与鼠标开合都不需要额外状态。
 * - 状态图标的无障碍名取官方 `item.change?.label ?? status.label`：新增/移除/状态
 *   变化/顺序调整各有读法，未变化项读状态名。
 */

function statusLabel(status: TodoStatus, texts: Texts): string {
  switch (status) {
    case "completed":
      return texts.toolTodoDetailCompleted;
    case "in_progress":
      return texts.toolTodoDetailInProgress;
    default:
      return texts.toolTodoDetailPending;
  }
}

function changeLabel(item: TodoChangesItem, texts: Texts): string | undefined {
  switch (item.change) {
    case "added":
      return texts.toolTodoDiffAddedItem;
    case "removed":
      return texts.toolTodoDiffRemovedItem;
    case "updated":
      return item.update === "moved" ? texts.toolTodoDiffMovedItem : texts.toolTodoDiffUpdatedItem;
    default:
      return undefined;
  }
}

function captionLabel(caption: TodoChangesCaption, texts: Texts): string {
  switch (caption) {
    case "initial":
      return texts.toolTodoDiffInitial;
    case "compare":
      return texts.toolTodoDiffCompare;
    default:
      return texts.toolTodoDiffUnavailable;
  }
}

function emptyLabel(empty: TodoChangesEmpty, texts: Texts): string {
  return empty === "empty" ? texts.toolTodoDetailEmpty : texts.toolTodoDiffNoChanges;
}

/**
 * 行尾的差异摘要：新增 / 更新 / 移除三项按当前语言拼，全零时给「清单没有变化」；
 * `counts === null`（旧清单不可用）不给摘要，行里只剩进度与 `+N`。
 */
export function todoChangesSummary(changes: TodoChangesModel, texts: Texts): string | undefined {
  if (changes.counts === null) return undefined;
  const { added, updated, removed } = changes.counts;
  const parts = [
    added > 0 ? texts.toolTodoDiffAdded(added) : null,
    updated > 0 ? texts.toolTodoDiffUpdated(updated) : null,
    removed > 0 ? texts.toolTodoDiffRemoved(removed) : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : texts.toolTodoDiffNoChanges;
}

function StatusGlyph({ item }: { item: TodoChangesItem }) {
  if (item.change === "added") return <>+</>;
  if (item.change === "removed") return <>&minus;</>;
  if (item.status === "completed") return <IconCheck size={14} />;
  if (item.status === "in_progress") return <IconPlay size={14} />;
  return <span className="todo-detail-pending" />;
}

function DetailItem({ item, texts }: { item: TodoChangesItem; texts: Texts }) {
  const status = statusLabel(item.status, texts);
  const change = changeLabel(item, texts);
  const previous = item.previousStatus === undefined ? undefined : statusLabel(item.previousStatus, texts);
  return (
    <li className="todo-detail-item" data-change={item.change}>
      <div className="todo-detail-heading" data-has-status="true">
        <span className="todo-detail-status" role="img" aria-label={change ?? status}>
          <StatusGlyph item={item} />
        </span>
        <span className="todo-detail-text">{item.title}</span>
        <span className="todo-detail-status-text">
          {previous !== undefined ? (
            <>
              <span className="todo-detail-previous">{previous}</span>
              <span> → </span>
            </>
          ) : null}
          <span>{status}</span>
          {item.change === "updated" && previous === undefined && change !== undefined ? (
            <span> · {change}</span>
          ) : null}
        </span>
      </div>
    </li>
  );
}

/**
 * 渲染一条成功 `todo_write` 的历史差异卡。
 *
 * @param props.changes - 适配器投影出的语言中立差异模型。
 */
export function TodoChanges({ changes }: { changes: TodoChangesModel }) {
  const texts = useTexts();
  const caption = captionLabel(changes.caption, texts);
  return (
    <section className="tool-section todo-detail" data-caption="true">
      <div className="tool-section-head todo-detail-caption">{caption}</div>
      <div className="tool-section-body todo-detail-body">
        {changes.items.length === 0 ? (
          <p className="todo-detail-empty">{emptyLabel(changes.empty, texts)}</p>
        ) : (
          <ul className="todo-detail-list">
            {changes.items.map((item, index) => (
              <DetailItem key={`${item.change ?? "same"}:${item.title}:${index}`} item={item} texts={texts} />
            ))}
          </ul>
        )}
        {changes.unchanged.length > 0 ? (
          <details className="todo-detail-unchanged">
            <summary>
              <IconChevronRight size={12} />
              <span>{texts.toolTodoDiffUnchanged(changes.unchanged.length)}</span>
            </summary>
            <ul className="todo-detail-list">
              {changes.unchanged.map((item, index) => (
                <DetailItem key={`same:${item.title}:${index}`} item={item} texts={texts} />
              ))}
            </ul>
          </details>
        ) : null}
      </div>
    </section>
  );
}
