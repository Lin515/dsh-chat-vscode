/**
 * 历史抽屉的视图偏好（普通会话列表 / 归档列表）。
 *
 * 这是跨会话共享的浏览器级界面偏好，与轨迹的「时长」「自动换行」开关一样落在
 * webview 的 `localStorage`。抽屉关闭、切换会话或 webview 重载后再打开历史时，
 * 用户上次选中的列表仍然生效；只有用户主动切换视图才写存储，渲染本身不改偏好。
 */

/** 历史抽屉的两种视图：普通会话列表 / 归档列表。 */
export type HistoryView = "sessions" | "archived";

/** 视图偏好的落盘键。 */
const HISTORY_VIEW_PREFERENCE_KEY = "dsh.history.view";

/** 切换视图：普通与归档互为唯一另一态。 */
export function nextHistoryView(view: HistoryView): HistoryView {
  return view === "archived" ? "sessions" : "archived";
}

/**
 * 读上次选中的视图。没存过、值无法识别，或存储不可用（隐私模式 / 被禁用）时
 * 都回到普通会话列表。
 */
export function readHistoryViewPreference(): HistoryView {
  try {
    return window.localStorage.getItem(HISTORY_VIEW_PREFERENCE_KEY) === "archived"
      ? "archived"
      : "sessions";
  } catch {
    return "sessions";
  }
}

/** 写上次选中的视图（写失败就算了，偏好不是功能）。 */
export function writeHistoryViewPreference(view: HistoryView): void {
  try {
    window.localStorage.setItem(HISTORY_VIEW_PREFERENCE_KEY, view);
  } catch {
    // 存储不可用时只在本次打开期间保留当前视图。
  }
}
