/** 打开方式只属于本机用户。读和写都不能使用合并了工作区设置的有效值。 */
import * as vscode from "vscode";
import { rememberFileOpenChoice, rememberedFileOpenChoice } from "./externalOpen";
import type { FileOpenChoice } from "../shared/fileOpen";

const CONFIG_KEY = "fileOpenChoices";

function userPreferences() {
  const configuration = vscode.workspace.getConfiguration("dshChat");
  return { configuration, value: configuration.inspect<unknown>(CONFIG_KEY)?.globalValue };
}

/** 不支持的程序（如非 Windows 的 externalOther）按未记忆处理。 */
export function readFileOpenPreference(
  path: string,
  choices: readonly FileOpenChoice[],
): FileOpenChoice | undefined {
  const choice = rememberedFileOpenChoice(userPreferences().value, path);
  return choice !== undefined && choices.includes(choice) ? choice : undefined;
}

// 同一宿主的多个视图共享一个设置对象，必须将整段「重读 → 合并 → 写回」串行执行。
let pendingWrite = Promise.resolve();

export function saveFileOpenPreference(
  path: string,
  choice: FileOpenChoice,
): Promise<void> {
  const write = pendingWrite.then(async () => {
    const { configuration, value } = userPreferences();
    const next = rememberFileOpenChoice(value, path, choice);
    if (next !== undefined) await configuration.update(CONFIG_KEY, next, vscode.ConfigurationTarget.Global);
  });
  // 本次错误交给调用者报告，不阻塞下一次保存。
  pendingWrite = write.catch(() => {});
  return write;
}
