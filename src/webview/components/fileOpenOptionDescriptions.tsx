/**
 * 打开方式描述表：选择打开方式对话框与特殊配置「文件打开方式」页签共用。
 *
 * 每项同时登记两套文案：特殊配置下拉的短标签与选择对话框的完整说明，以及对话框图标。
 * 可用方式与展示顺序不在这里决定，仍由宿主下发的 `available` / `prompt.choices` 与
 * 未记住即「每次询问」的规则在原调用点处理。
 */
import type { ReactNode } from "react";
import type { FileOpenChoice } from "../../shared/fileOpen";
import { IconCode, IconDesktop, IconExternal, IconFolder } from "../icons";
import type { Texts } from "../texts";

export interface FileOpenOptionDescription {
  /** 特殊配置「文件打开方式」下拉里的短标签。 */
  readonly short: string;
  /** 选择打开方式对话框里的完整说明。 */
  readonly long: string;
  /** 选择打开方式对话框里的图标。 */
  readonly icon: ReactNode;
}

/** 按打开方式取描述；词典变化时随之重建，不在模块级缓存译文。 */
export function fileOpenOptionDescriptions(
  texts: Texts,
): Record<FileOpenChoice, FileOpenOptionDescription> {
  return {
    vscode: {
      short: texts.fileOpenChoiceVsCode,
      long: texts.fileOpenVsCodeReadonly,
      icon: <IconCode size={16} />,
    },
    vscodeReal: {
      short: texts.fileOpenChoiceVsCodeReal,
      long: texts.fileOpenVsCodeReal,
      icon: <IconCode size={16} />,
    },
    externalDefault: {
      short: texts.fileOpenChoiceExternalDefault,
      long: texts.fileOpenExternalDefault,
      icon: <IconExternal size={15} />,
    },
    externalOther: {
      short: texts.fileOpenChoiceExternalOther,
      long: texts.fileOpenExternalOther,
      icon: <IconDesktop size={16} />,
    },
    revealFolder: {
      short: texts.fileOpenChoiceRevealFolder,
      long: texts.fileOpenRevealFolder,
      icon: <IconFolder size={16} />,
    },
  };
}
