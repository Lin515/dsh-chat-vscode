/** 会话标题悬停里的目录信息：取值、远端主机、可点 / 不可点标题与中英文。运行：npm test。 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionSummaryView, WorkspaceView } from "../src/shared/chat";
import { MESSAGES } from "../src/webview/messages";
import { dictionaryFor } from "../src/webview/texts";
import {
  sessionDirectoryInfo,
  sessionDirectoryLines,
  sessionTitleTooltip,
} from "../src/webview/sessionDir";

const A = "C:\\work\\alpha";
const B = "D:\\work\\beta";
const alpha = { path: A, name: "alpha" };
const beta = { path: B, name: "beta" };
const noRoots: WorkspaceView = { path: A, locked: false, roots: [] };
const single: WorkspaceView = { path: A, locked: true, roots: [alpha] };
const multi: WorkspaceView = { path: A, locked: true, roots: [alpha, beta] };
const summary = (cwd?: string): SessionSummaryView => ({
  id: "s1", title: "重构 server 启动流程", updatedAt: 0, running: false, cwd,
});
const zh = dictionaryFor("zh");
const en = dictionaryFor("en");

// ---------- 取值与目录身份 ----------
assert.deepEqual(sessionDirectoryInfo({ session: summary(B) }), { directory: B }, "没有工作区帧仍显示会话创建目录");
assert.deepEqual(sessionDirectoryInfo({ workingDirectory: A }), { directory: A }, "没有工作区帧仍显示已知执行目录");
assert.deepEqual(sessionDirectoryInfo({ workingDirectory: A, session: summary(B) }), { directory: A, differentCreationDirectory: B }, "没有工作区帧仍区分执行目录与创建目录");
assert.deepEqual(sessionDirectoryInfo({ session: summary() }), {}, "全部目录来源都未知时不猜");
assert.deepEqual(sessionDirectoryInfo({}), {}, "没有会话与工作区帧时不猜");
assert.deepEqual(sessionDirectoryInfo({ workspace: { ...noRoots, path: "" }, workingDirectory: "  " }), {}, "未知目录不猜测");
assert.deepEqual(sessionDirectoryInfo({ workspace: { ...noRoots, path: "" }, session: summary(A) }), { directory: A }, "重载后仍可回退到会话自己的创建目录");
assert.deepEqual(sessionDirectoryInfo({ workspace: { path: A, locked: true }, session: summary(A) }), { directory: A }, "旧帧沿用锁定判据，悬停仍给执行目录");
assert.deepEqual(sessionDirectoryInfo({ workspace: { ...single, roots: [] } }), { directory: A }, "显式无根不看旧版锁定状态");
assert.deepEqual(sessionDirectoryInfo({ workspace: multi }), { directory: A }, "多根空态回退新会话目标");
assert.deepEqual(sessionDirectoryInfo({ workspace: noRoots, session: summary() }), { directory: A }, "摘要缺 cwd 时回退新会话目标");
assert.deepEqual(sessionDirectoryInfo({ workspace: noRoots, session: summary(B), workingDirectory: "" }), { directory: B }, "投影缺失时优先信会话创建目录");
assert.deepEqual(sessionDirectoryInfo({ workspace: multi, session: summary(), workingDirectory: B }), { directory: B }, "执行目录不依赖子代理摘要带 cwd");
assert.deepEqual(sessionDirectoryInfo({ workspace: single, session: summary(A) }), { directory: A }, "唯一根下的执行目录照常进入悬停");
assert.deepEqual(sessionDirectoryInfo({ workspace: single, session: summary(A), workingDirectory: "c:/WORK/ALPHA/" }), { directory: "c:/WORK/ALPHA/" }, "同一 Windows 路径用目录身份比较，不重复创建目录");
assert.deepEqual(sessionDirectoryInfo({ workspace: { ...single, path: B }, session: summary(A) }), { directory: A }, "外部的新会话目标不是 VS Code 根");
assert.deepEqual(sessionDirectoryInfo({ workspace: single, session: summary(B), workingDirectory: A }), { directory: A, differentCreationDirectory: B }, "悬停区分执行目录与创建目录");
assert.deepEqual(sessionDirectoryInfo({ workspace: single, session: summary(A), workingDirectory: B }), { directory: B, differentCreationDirectory: A }, "执行目录切到外部时悬停完整列出");
assert.deepEqual(sessionDirectoryInfo({ workspace: multi, session: summary(B), workingDirectory: "d:/WORK/beta/" }), { directory: "d:/WORK/beta/" }, "多根同目录照常显示且不重复创建目录");
assert.deepEqual(sessionDirectoryInfo({ workspace: multi, session: summary(A), workingDirectory: "D:\\other\\alpha" }), { directory: "D:\\other\\alpha", differentCreationDirectory: A }, "短名相同不代表路径相同");
assert.equal(sessionDirectoryInfo({ workspace: noRoots, session: summary("/work/Alpha"), workingDirectory: "/work/alpha" }).differentCreationDirectory, "/work/Alpha", "POSIX 保留大小写");
assert.deepEqual(sessionDirectoryInfo({ workspace: { ...single, path: "/" }, workingDirectory: "/" }), { directory: "/" }, "POSIX 根也能进入悬停");
assert.deepEqual(sessionDirectoryInfo({ workspace: { ...noRoots, path: "/work/alpha " }, session: summary("/work/alpha "), workingDirectory: "   " }), { directory: "/work/alpha " }, "空白执行目录回退创建目录时保留原路径");
assert.deepEqual(sessionDirectoryInfo({ workspace: { ...noRoots, path: "/work/alpha " }, session: summary("/work/alpha"), workingDirectory: "/work/alpha " }), { directory: "/work/alpha ", differentCreationDirectory: "/work/alpha" }, "尾空格目录与无空格目录不是同一目录");
assert.deepEqual(sessionDirectoryInfo({ workspace: single, session: summary("   "), workingDirectory: A }), { directory: A }, "纯空白创建目录不进入悬停");

// ---------- 远端执行主机 ----------
const remoteState = {
  workspace: single, session: summary(A),
  workingDirectory: A, workingDirectoryHost: { id: "build", cwd: "/srv/remote/" },
};
assert.deepEqual(sessionDirectoryInfo(remoteState), {
  hostId: "build", directory: "/srv/remote/", differentCreationDirectory: A,
}, "远端主机、完整目录与本地创建目录都保留");
assert.deepEqual(sessionDirectoryInfo({ workspace: single, workingDirectoryHost: { id: "build", cwd: A } }), { hostId: "build", directory: A }, "远端与唯一根同名也保留主机和目录");
assert.deepEqual(sessionDirectoryInfo({ workingDirectoryHost: { id: "build", cwd: "" } }), { hostId: "build" }, "目录为空仍保留主机标识");
assert.deepEqual(sessionDirectoryInfo({ workspace: single, session: summary(A), workingDirectory: A, workingDirectoryHost: { id: "build", cwd: "" } }), { hostId: "build", differentCreationDirectory: A }, "远端空目录不回退本机目录");
assert.deepEqual(sessionDirectoryInfo({ session: summary("/srv/x"), workingDirectoryHost: { id: "build", cwd: "/srv/x" } }), { hostId: "build", directory: "/srv/x", differentCreationDirectory: "/srv/x" }, "远端路径与本地创建目录即使同串也分列");

// ---------- 悬停行与中英文 ----------
assert.deepEqual(sessionDirectoryLines({ hostId: "build", directory: "/srv/remote/", differentCreationDirectory: A }, zh), [
  "执行主机：build", "执行目录：/srv/remote/", `创建目录：${A}`,
]);
assert.deepEqual(sessionDirectoryLines({ hostId: "build", directory: "/srv/remote/", differentCreationDirectory: A }, en), [
  "Execution host: build", "Execution directory: /srv/remote/", `Creation directory: ${A}`,
]);
assert.deepEqual(sessionDirectoryLines({ directory: A }, zh), [`执行目录：${A}`]);
assert.deepEqual(sessionDirectoryLines({}, zh), [], "没有目录信息就没有附加行");
assert.equal(MESSAGES.sessionDir.zh(A), `执行目录：${A}`);
assert.equal(MESSAGES.sessionDir.en(A), `Execution directory: ${A}`);
assert.equal(MESSAGES.sessionCreationDir.zh(B), `创建目录：${B}`);
assert.equal(MESSAGES.sessionCreationDir.en(B), `Creation directory: ${B}`);
assert.equal(MESSAGES.sessionHost.zh("build"), "执行主机：build");
assert.equal(MESSAGES.sessionHost.en("build"), "Execution host: build");

const localState = { workspace: single, session: summary(B), workingDirectory: A };
assert.equal(sessionTitleTooltip("重构", localState, zh, true), `切换会话：重构\n执行目录：${A}\n创建目录：${B}`, "可点标题保留切换提示并追加目录");
assert.equal(sessionTitleTooltip("重构", localState, en, true), `Switch session: 重构\nExecution directory: ${A}\nCreation directory: ${B}`);
assert.equal(sessionTitleTooltip("重构", localState, zh, false), `重构\n执行目录：${A}\n创建目录：${B}`, "不可点标题保留会话名并追加目录");
assert.equal(sessionTitleTooltip("重构", localState, en, false), `重构\nExecution directory: ${A}\nCreation directory: ${B}`);
assert.equal(sessionTitleTooltip("重构", remoteState, zh, true), `切换会话：重构\n执行主机：build\n执行目录：/srv/remote/\n创建目录：${A}`, "可点标题的远端信息");
assert.equal(sessionTitleTooltip("重构", remoteState, en, true), `Switch session: 重构\nExecution host: build\nExecution directory: /srv/remote/\nCreation directory: ${A}`);
assert.equal(sessionTitleTooltip("重构", remoteState, en, false), `重构\nExecution host: build\nExecution directory: /srv/remote/\nCreation directory: ${A}`, "不可点标题的远端信息");
assert.equal(sessionTitleTooltip("重构", { session: summary() }, zh, true), "切换会话：重构", "无目录信息时保持原切换提示");
assert.equal(sessionTitleTooltip("重构", { session: summary() }, zh, false), "重构", "无目录信息时保持原会话名");

// ---------- 源码接线：只删标题目录组件，保留宽度测量与其它入口 ----------
const read = (...parts: string[]): string => readFileSync(join(process.cwd(), ...parts), "utf8");
const app = read("src", "webview", "App.tsx");
const css = read("src", "webview", "styles", "app.css");
const empty = read("src", "webview", "components", "EmptyMeta.tsx");
const entry = read("src", "webview", "workspaceEntry.ts");
const titleAt = app.indexOf("function SessionTitle(");
const title = app.slice(titleAt, app.indexOf("const CONNECT_POST"));
assert.equal((title.match(/title=\{tooltip\}/gu) ?? []).length, 2, "可点与不可点标题都使用带目录的悬停文本");
assert.match(title, /sessionTitleTooltip\(title, state, texts, switchable\)/);
const header = app.slice(app.indexOf("function Header("), titleAt);
assert.doesNotMatch(app, /HeaderDir|WorkspaceDirDetails|sessionDirBadge|header-dir/, "标题目录组件、详情弹层与专属类名已删除");
assert.match(header, /IconGlobeOutline size=\{12\} \/>\s*<span className="header-host-name">\{hostId\}/, "远端主机标识包含轻量图标与主机 ID");
assert.match(header, /className="header-host" data-header-fit="workspace"/, "远端主机标识参与顶栏宽度分档");
assert.match(header, /hostId && shown\.has\("workspace"\)/, "远端主机标识按顶栏宽度显隐");
assert.match(header, /title=\{texts\.sessionHost\(hostId\)\}/, "远端主机标识悬停说明主机");
assert.doesNotMatch(header, /<button[^>]*header-host/, "远端主机标识不是目录按钮");
assert.match(header, /countBody && shown\.has\("subagent-count"\)/, "子代理计数保留");
assert.match(header, /texts\.backToChat/, "轨迹进入后的返回会话入口保留");
assert.match(app, /pickHeaderOptions\(required, optional, available, px\(style\.columnGap\)\)/, "标题栏宽度测量与优先级折叠保留");
assert.doesNotMatch(app, /sessionWorkspaceAttribution|managedSessionDirBadge|managementHasMultipleDirectories/, "目录详情专属逻辑已删除");
assert.match(css, /\.header-host\s*\{[^}]*flex:\s*none[^}]*max-width:[^}]*white-space:\s*nowrap/, "主机标识按有上限的自然宽度整项显隐且不换行");
assert.match(css, /\.header-host-name\s*\{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/, "长主机 ID 单行省略");
assert.match(css, /\.header-fit-measure > :is\(\.header-title, \.header-host, \.header-subagent-count\)/, "测量副本包含主机标识");
assert.doesNotMatch(css, /\.header-dir|\.workspace-dir/, "旧目录标签与详情样式已删除");
assert.doesNotMatch(empty, /WorkspaceDirDetails|workspace-dir-|SessionWorkspaceAttribution/, "空态页不再承载目录详情弹层");
assert.doesNotMatch(entry, /sessionWorkspaceAttribution|managedSessionDirBadge|managementHasMultipleDirectories|directoryShortName/, "工作区入口不再保留目录详情专属逻辑");
assert.equal("workspaceOtherFolders" in MESSAGES, false, "无用的附加目录词典键已删除");
console.log("sessionDir: 标题悬停目录与主机、可点 / 不可点标题、中英文、顶栏主机标识与宽度分档 ✓");
