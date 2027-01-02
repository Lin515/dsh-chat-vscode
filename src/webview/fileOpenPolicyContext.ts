/**
 * 文件链接单击策略的 React 接线。
 *
 * 判据、默认值与「要不要提示 Alt」都在 `fileOpenPort.ts` 的入口端口里；这里把宿主
 * 下发的策略放进一棵 React 树，并由 `useFileOpenPorts()` 按当前策略、词典与平台标签
 * 构造一份供所有文件链接、直接打开按钮、改动入口与补丁目标共用的端口对象。
 *
 * 缺省值刻意是「单击只读副本」：没有 Provider 的离线渲染（测试、预览夹具）与
 * 配置关闭时行为一致，不会因为漏挂 Provider 就悄悄改成编辑文件。
 */
import { createContext, useContext, useMemo, useSyncExternalStore } from "react";
import { DEFAULT_FILE_OPEN_PREFERENCE, type FileOpenPreference } from "../shared/fileOpen";
import { fileOpenPorts, type FileOpenPorts } from "./fileOpenPort";
import { altLabel, modifierLabel } from "./modifierLabel";
import {
  fileLinkInfoVersion,
  lookupFileLinkInfo,
  subscribeFileLinkInfo,
} from "./pathInfo";
import { useTexts } from "./texts";

/** 当前树生效的文件链接策略。 */
export const FileOpenPolicyContext = createContext<FileOpenPreference>(DEFAULT_FILE_OPEN_PREFERENCE);

/**
 * 当前树生效的三个文件打开端口：正文（所有按路径打开文件的链接与按钮共用）、改动入口
 * 与多文件补丁目标。
 *
 * 策略、词典与平台标签只在这里读取；策略对象与词典在树上稳定时，重渲染返回同一个
 * 端口对象（不另建 Provider，也不做跨树缓存）。
 */
export function useFileOpenPorts(): FileOpenPorts {
  const policy = useContext(FileOpenPolicyContext);
  const texts = useTexts();
  const alt = altLabel();
  const modifier = modifierLabel();
  const pathInfoVersion = useSyncExternalStore(
    subscribeFileLinkInfo,
    fileLinkInfoVersion,
    fileLinkInfoVersion,
  );
  return useMemo(
    () => fileOpenPorts({ policy, texts, alt, modifier, linkInfo: lookupFileLinkInfo }),
    [policy, texts, alt, modifier, pathInfoVersion],
  );
}
