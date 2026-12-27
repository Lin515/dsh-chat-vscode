/**
 * 资源管理器工作区根目录装饰的离线回归。
 *
 * 父子归属只看 DSH 工作区的目录列表：第一项主目录为根工作区，其余目录为子工作区；
 * 不按磁盘目录嵌套判断。覆盖并列目录的同工作区归属、磁盘嵌套但未列入工作区、
 * Windows / POSIX 路径身份、多个工作区角色冲突（被包含的子工作区优先）、环境未到齐
 * 的兜底、来源变化后的刷新、短字符角标与悬停文案，以及中文 l10n 词条存在。
 * 全部离线，不启动 VS Code。
 */
import assert from "node:assert/strict";
import * as vscode from "vscode";
import l10nZh from "../l10n/bundle.l10n.zh-cn.json";
import { fireWorkspaceFoldersChanged } from "./vscodeTestStub";
import {
  WorkspaceFolderDecorations,
  classifyWorkspaceRoots,
  workspaceMembershipFingerprint,
  type WorkspaceFolderLike,
  type WorkspaceMembership,
} from "../src/dsh/workspaceDecorations";

function folder(
  scheme: string,
  authority: string,
  path: string,
  fsPath = path,
): WorkspaceFolderLike & { uri: { toString(): string } } {
  return {
    uri: {
      scheme,
      authority,
      path,
      fsPath,
      toString: () => `${scheme}://${authority}${path}`,
    },
  };
}

const file = (path: string, fsPath = path) => folder("file", "", path, fsPath);
const workspace = (path: string, folders?: string[]): WorkspaceMembership =>
  folders === undefined ? { path } : { path, folders };

// 没有任何 DSH 工作区归属时不装饰。
assert.deepEqual(classifyWorkspaceRoots([file("/work/alpha")], undefined), [undefined]);
assert.deepEqual(classifyWorkspaceRoots([file("/work/alpha")], []), [undefined]);
assert.deepEqual(
  classifyWorkspaceRoots([file("/work/alpha"), file("/work/beta")], [
    workspace("/work/other", ["/work/other"]),
  ]),
  [undefined, undefined],
);

// DSH 工作区包含并列目录（目录结构上没有父子关系）时仍按主目录 / 附加目录给角标。
assert.deepEqual(
  classifyWorkspaceRoots(
    [file("/work/alpha"), file("/work/zeta"), file("/work/other")],
    [workspace("/work/alpha", ["/work/alpha", "/work/zeta"])],
  ),
  ["root", "child", undefined],
);

// 只在磁盘上嵌套、但没有被 DSH 工作区包含的根目录不装饰。
assert.deepEqual(
  classifyWorkspaceRoots(
    [file("/work/alpha"), file("/work/alpha/docs")],
    [workspace("/work/alpha", ["/work/alpha"])],
  ),
  ["root", undefined],
  "子目录不在 DSH 工作区目录列表里，不能按目录结构判为子工作区",
);
assert.deepEqual(
  classifyWorkspaceRoots(
    [file("/work/alpha"), file("/work/alpha/docs"), file("/work/zeta")],
    [workspace("/work/alpha", ["/work/alpha", "/work/zeta"])],
  ),
  ["root", undefined, "child"],
  "角标只看是否列入 DSH 工作区，与磁盘目录是否嵌套无关",
);

// 角色取决于 DSH 工作区目录列表的顺序：第一项是主目录，即便它在磁盘上位于另一项之下。
assert.deepEqual(
  classifyWorkspaceRoots(
    [file("/work"), file("/work/sub")],
    [workspace("/work/sub", ["/work/sub", "/work"])],
  ),
  ["child", "root"],
);
assert.deepEqual(
  classifyWorkspaceRoots(
    [file("/work/alpha"), file("/work/beta"), file("/work/gamma")],
    [workspace("/work/alpha", ["/work/beta", "/work/alpha", "/work/gamma"])],
  ),
  ["child", "root", "child"],
  "完整目录列表的第一项是主目录",
);

// 同一目录同时是某个工作区的主目录、另一个工作区的附加目录：被包含优先，显示子工作区。
assert.deepEqual(
  classifyWorkspaceRoots(
    [file("/work/shared"), file("/work/child"), file("/work/other")],
    [
      workspace("/work/shared", ["/work/shared", "/work/child"]),
      workspace("/work/other", ["/work/other", "/work/shared"]),
    ],
  ),
  ["child", "child", "root"],
);

// 并列根场景：一个多目录 DSH 工作区包含另外两个 VS Code 根，
// 其中被包含的根即使自身也是一个独立 DSH 工作区的主目录，仍按子工作区显示。
assert.deepEqual(
  classifyWorkspaceRoots(
    [
      file("/d:/workspace", "D:\\WorkSpace"),
      file("/f:/xiaoweiworkspace", "F:\\XiaoWeiWorkspace"),
      file("/f:/reims-go", "F:\\reims-go"),
    ],
    [
      workspace("D:\\WorkSpace", ["D:\\WorkSpace", "F:\\XiaoWeiWorkspace", "F:\\reims-go"]),
      workspace("F:\\XiaoWeiWorkspace", ["F:\\XiaoWeiWorkspace"]),
    ],
  ),
  ["root", "child", "child"],
);

// 环境目录列表尚未到齐时只凭工作区主目录兜底为根工作区，不猜附加目录。
assert.deepEqual(
  classifyWorkspaceRoots(
    [file("/work/alpha"), file("/work/zeta")],
    [workspace("/work/alpha")],
  ),
  ["root", undefined],
);
assert.deepEqual(
  classifyWorkspaceRoots(
    [file("/work/alpha"), file("/work/zeta")],
    [workspace("/work/alpha", [])],
  ),
  ["root", undefined],
);

// Windows 形态忽略大小写与分隔符；POSIX 保留大小写。
assert.deepEqual(
  classifyWorkspaceRoots(
    [file("/c:/work/alpha", "c:\\work\\alpha"), file("/c:/work/beta", "c:\\work\\beta")],
    [workspace("C:\\Work\\Alpha", ["C:\\Work\\Alpha", "C:\\Work\\Beta"])],
  ),
  ["root", "child"],
);
assert.deepEqual(
  classifyWorkspaceRoots(
    [file("/work/alpha"), file("/work/Alpha"), file("/work/Beta")],
    [workspace("/work/Alpha", ["/work/Alpha", "/work/Beta"])],
  ),
  [undefined, "root", "child"],
  "POSIX 路径大小写不同是不同目录",
);

// 目录归属指纹只取决于目录身份键与最终根 / 子角色，不受工作区分组、重复声明
// 与路径拼写影响；目录归属变化时指纹必须变化。
assert.equal(workspaceMembershipFingerprint(undefined), "");
assert.equal(workspaceMembershipFingerprint([]), "");
assert.equal(
  workspaceMembershipFingerprint([workspace("/work/alpha")]),
  workspaceMembershipFingerprint([workspace("/work/alpha", ["/work/alpha"])]),
);
assert.equal(
  workspaceMembershipFingerprint([
    workspace("C:\\Work\\Alpha", ["C:\\Work\\Alpha", "C:\\Work\\Beta"]),
  ]),
  workspaceMembershipFingerprint([
    workspace("c:/work/alpha", ["c:/work/alpha"]),
    workspace("c:/work/alpha", ["c:/work/alpha", "c:/work/beta"]),
  ]),
  "工作区分组与重复声明不改变最终目录归属指纹",
);
assert.notEqual(
  workspaceMembershipFingerprint([workspace("/work/alpha", ["/work/alpha", "/work/zeta"])]),
  workspaceMembershipFingerprint([workspace("/work/alpha", ["/work/alpha"])]),
  "目录从工作区移除必须改变指纹",
);
assert.notEqual(
  workspaceMembershipFingerprint([workspace("/work/alpha", ["/work/alpha", "/work/zeta"])]),
  workspaceMembershipFingerprint([workspace("/work/zeta", ["/work/zeta", "/work/alpha"])]),
  "主目录与附加目录互换必须改变指纹",
);

// 提供者：读取 DSH 工作区来源，只装饰当前窗口的根目录本身；只上报实际变化的根。
{
  const alpha = file("/work/alpha");
  const zeta = file("/work/zeta");
  const other = file("/work/other");
  let snapshot: WorkspaceMembership[] | undefined = [
    workspace("/work/alpha", ["/work/alpha", "/work/zeta"]),
  ];
  let notify: (() => void) | undefined;
  let unsubscribed = false;
  Object.assign(vscode.workspace, { workspaceFolders: [alpha, zeta, other] });
  const provider = new WorkspaceFolderDecorations({
    snapshot: () => snapshot,
    subscribe: (listener) => {
      notify = listener;
      return new vscode.Disposable(() => {
        unsubscribed = true;
        notify = undefined;
      });
    },
  });
  const events: Array<undefined | vscode.Uri | vscode.Uri[]> = [];
  const stopEvents = provider.onDidChangeFileDecorations?.((value) => {
    events.push(value);
  });
  try {
    const rootDeco = provider.provideFileDecoration(alpha.uri as vscode.Uri);
    assert.equal(rootDeco?.badge, vscode.l10n.t("R"));
    assert.ok(
      [...(rootDeco?.badge ?? "")].length <= 2,
      "VS Code FileDecoration 角标最多两个字符，超长会被整条拒绝",
    );
    assert.equal(rootDeco?.tooltip, vscode.l10n.t("Root workspace"));
    const childDeco = provider.provideFileDecoration(zeta.uri as vscode.Uri);
    assert.equal(childDeco?.badge, vscode.l10n.t("C"));
    assert.ok([...(childDeco?.badge ?? "")].length <= 2);
    assert.equal(childDeco?.tooltip, vscode.l10n.t("Child workspace"));
    assert.equal(
      provider.provideFileDecoration(other.uri as vscode.Uri),
      undefined,
      "不属于 DSH 工作区的 VS Code 根不装饰",
    );
    assert.equal(
      provider.provideFileDecoration(file("/work/alpha/README.md").uri as vscode.Uri),
      undefined,
      "只装饰根目录本身，不给普通文件加角标",
    );
    assert.equal(events.length, 0, "初始装饰表不触发变化事件");

    assert.ok(notify, "提供者必须订阅 DSH 工作区来源变化");
    notify();
    assert.equal(events.length, 0, "目录归属未变时不触发 VS Code 刷新");

    snapshot = [
      workspace("/work/alpha", ["/work/alpha", "/work/zeta"]),
      workspace("/work/unrelated", ["/work/unrelated"]),
    ];
    notify();
    assert.equal(events.length, 0, "只有无关工作区变化时当前根的角标未变，不触发刷新");

    snapshot = [workspace("/work/zeta", ["/work/zeta", "/work/other"])];
    notify();
    assert.equal(events.length, 1, "当前根的角标变化只触发一次刷新");
    const changed = events[0];
    assert.ok(Array.isArray(changed), "只上报发生变化的具体根目录 URI");
    assert.deepEqual(
      changed.map((uri) => (uri as vscode.Uri).fsPath).sort(),
      ["/work/alpha", "/work/other", "/work/zeta"],
      "撤下角标的根、改为根角色的根与新增角标的根都要通知，未改的根不出现",
    );
    assert.equal(
      provider.provideFileDecoration(alpha.uri as vscode.Uri),
      undefined,
      "DSH 工作区不再包含该目录时撤下角标",
    );
    assert.equal(
      provider.provideFileDecoration(zeta.uri as vscode.Uri)?.badge,
      vscode.l10n.t("R"),
    );
    assert.equal(
      provider.provideFileDecoration(other.uri as vscode.Uri)?.badge,
      vscode.l10n.t("C"),
    );
    notify();
    assert.equal(events.length, 1, "重复通知但角标未变时不再触发 VS Code 刷新");

    Object.assign(vscode.workspace, { workspaceFolders: [zeta, alpha, other] });
    fireWorkspaceFoldersChanged();
    assert.equal(events.length, 1, "仅调整 VS Code 根目录顺序不改角标，不触发刷新");

    Object.assign(vscode.workspace, { workspaceFolders: [alpha, other] });
    fireWorkspaceFoldersChanged();
    assert.equal(events.length, 2, "撤下带角标的根目录时只触发一次刷新");
    const removed = events[1];
    assert.ok(Array.isArray(removed));
    assert.deepEqual(
      removed.map((uri) => (uri as vscode.Uri).fsPath),
      ["/work/zeta"],
      "根目录移除只上报被撤下角标的那个 URI",
    );

    Object.assign(vscode.workspace, {
      workspaceFolders: [alpha, other, file("/work/unrelated")],
    });
    fireWorkspaceFoldersChanged();
    assert.equal(events.length, 2, "新增不属于 DSH 工作区的根目录不改现有角标，不触发刷新");
  } finally {
    stopEvents?.dispose();
    provider.dispose();
  }
  assert.equal(unsubscribed, true, "销毁提供者时退订 DSH 工作区来源");
  assert.equal(notify, undefined);

  // 无 DSH 工作区 / 数据未到齐时不装饰。
  Object.assign(vscode.workspace, { workspaceFolders: [alpha, zeta] });
  const empty = new WorkspaceFolderDecorations({
    snapshot: () => undefined,
    subscribe: () => new vscode.Disposable(() => {}),
  });
  try {
    assert.equal(empty.provideFileDecoration(alpha.uri as vscode.Uri), undefined);
    assert.equal(empty.provideFileDecoration(zeta.uri as vscode.Uri), undefined);
  } finally {
    empty.dispose();
  }
  Object.assign(vscode.workspace, { workspaceFolders: [] });
}

// 中文原生 UI 译文必须存在，避免 l10n.t 在这些文案上回落成英文。
const zh = l10nZh as Record<string, string>;
for (const source of [
  "R",
  "C",
  "Root workspace",
  "Child workspace",
  "Add to VS Code Workspace",
  "Also add “{0}” to the VS Code workspace?",
  "The folder is appended as a workspace root after you save this DSH workspace.",
  "Could not add to the VS Code workspace: {0}",
]) {
  assert.ok(zh[source] && zh[source] !== source, `缺少中文译文：${source}`);
}
assert.equal(zh.R, "根");
assert.equal(zh.C, "子");
assert.equal(zh["Root workspace"], "根工作区");
assert.equal(zh["Child workspace"], "子工作区");
for (const badge of [zh.R, zh.C]) {
  assert.ok([...badge].length <= 2, "中文角标也必须满足 VS Code 的短字符限制");
}

console.log("workspaceDecorations: 通过");
