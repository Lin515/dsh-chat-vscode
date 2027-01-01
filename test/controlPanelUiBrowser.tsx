/**
 * 控制面板界面的离线 jsdom 夹具：挂载生产 `App`，用真实宿主生成的 `ControlPanelViewState`
 * 帧驱动，并通过 `controlPanelPost` 事件核对面板发回宿主的请求。
 *
 * 不连接真实 DSH、不访问真实配置或剪贴板；jsdom 不证明真实浏览器布局。
 */
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { App } from "../src/controlPanelUi/App";
import { dictionaryFor } from "../src/webview/texts";
import type {
  ControlPanelHostToWebview,
  ControlPanelViewState,
  ControlPanelWebviewToHost,
} from "../src/shared/controlPanel";
import fixtureJson from "./preview/control-panel-frames.json";

type FrameTable = Record<string, { zh: ControlPanelViewState; en: ControlPanelViewState }>;
const states = (fixtureJson as unknown as { states: FrameTable }).states;
const zh = dictionaryFor("zh");
const en = dictionaryFor("en");

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export async function run(): Promise<{ checks: number }> {
  let checks = 0;
  const check = (value: unknown, message: string): void => {
    checks += 1;
    if (!value) throw new Error(message);
  };
  const stateOf = (name: string, language: "zh" | "en" = "zh"): ControlPanelViewState => {
    const frame = states[name]?.[language];
    if (!frame) throw new Error(`缺少夹具 ${name}/${language}`);
    return clone(frame);
  };

  const posted: ControlPanelWebviewToHost[] = [];
  const onPost = (event: Event): void => {
    posted.push((event as CustomEvent<ControlPanelWebviewToHost>).detail);
  };
  window.addEventListener("controlPanelPost", onPost);
  const htmlProto = window.HTMLElement.prototype as unknown as {
    scrollIntoView?: (arg?: unknown) => void;
  };
  if (typeof htmlProto.scrollIntoView !== "function") htmlProto.scrollIntoView = () => {};
  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: () => ({
        matches: false,
        media: "",
        onchange: null,
        addListener() {},
        removeListener() {},
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() { return false; },
      }),
    });
  }

  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
  const hostMessage = async (message: ControlPanelHostToWebview): Promise<void> => {
    flushSync(() => {
      window.dispatchEvent(new MessageEvent("message", { data: message }));
    });
    await settle();
  };
  const click = async (button: HTMLButtonElement): Promise<void> => {
    check(!button.disabled, `按钮可点击：${button.textContent}`);
    flushSync(() => button.click());
    await settle();
  };
  const buttonIn = (scope: ParentNode, label: string): HTMLButtonElement => {
    const button = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(
      (item) => item.textContent?.trim() === label,
    );
    check(button !== undefined, `应有按钮「${label}」：实际 ${[...scope.querySelectorAll("button")].map((item) => item.textContent?.trim()).join(" | ")}`);
    return button!;
  };
  const buttonsIn = (scope: ParentNode): string[] =>
    [...scope.querySelectorAll<HTMLButtonElement>("button")].map((item) => item.textContent?.trim() ?? "");
  const field = (key: string): HTMLElement => {
    const node = host.querySelector<HTMLElement>(`.cp-field[data-setting="${key}"]`);
    check(node !== null, `应有设置字段 ${key}`);
    return node!;
  };
  const service = (name: string): HTMLElement => {
    const node = host.querySelector<HTMLElement>(`.cp-service[data-service="${name}"]`);
    check(node !== null, `应有${name}服务卡片`);
    return node!;
  };
  const input = (key: string): HTMLInputElement => {
    const node = host.querySelector<HTMLInputElement>(`#cp-setting-${key}`);
    check(node !== null, `应有输入框 ${key}`);
    return node!;
  };
  const setInput = async (node: HTMLInputElement, value: string): Promise<void> => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    check(typeof setter === "function", "可以取得原生 value setter");
    setter!.call(node, value);
    flushSync(() => node.dispatchEvent(new Event("input", { bubbles: true })));
    await settle();
  };

  try {
    flushSync(() => root.render(<App />));
    await settle();
    check(posted.some((frame) => frame.type === "ready"), "挂载后发 ready");
    const loadingText = host.querySelector(".cp-loading")?.textContent;
    check(
      loadingText?.includes(zh.controlPanelLoading) === true || loadingText?.includes(en.controlPanelLoading) === true,
      `首帧前显示加载文案：实际 ${JSON.stringify(loadingText)}`,
    );

    // 聚焦诊断：焦点帧先于首份状态到达，状态落地后仍要聚焦并闪烁。
    await hostMessage({ type: "focus", section: "diagnostics" });
    await hostMessage({ type: "state", state: stateOf("internal-connected") });
    check(document.activeElement?.id === "cp-diagnostics-title", "聚焦诊断落在诊断区标题");
    check(host.querySelector(".cp-diagnostics")?.classList.contains("is-focus-flash") === true, "聚焦诊断带闪烁提示");

    // 待生效新命令：提示下次启动生效，快捷动作只能断开旧连接。
    await hostMessage({ type: "state", state: stateOf("pending-command") });
    const commandField = field("command");
    check(commandField.textContent?.includes(zh.controlPanelPendingCommandHint) === true, "待生效命令显示下次启动生效的提示");
    const pendingRow = commandField.querySelector(".cp-pending-row");
    check(pendingRow !== null, "待生效命令行存在");
    check(buttonsIn(pendingRow!).includes(zh.controlPanelDisconnect), "待生效命令的快捷动作是断开当前连接");
    check(!buttonsIn(pendingRow!).includes(zh.controlPanelRestartInternal), "待生效命令不给重启旧组快捷动作");
    check(!buttonsIn(pendingRow!).includes(zh.controlPanelStopInternal), "待生效命令不给停止共享服务快捷动作");
    posted.length = 0;
    await click(buttonIn(pendingRow!, zh.controlPanelDisconnect));
    check(posted.some((frame) => frame.type === "action" && frame.action === "stopReconnect"), "待生效命令快捷动作只断开本窗口");
    check(!posted.some((frame) => frame.type === "action" && (frame.action === "restartInternal" || frame.action === "stopInternal")), "待生效命令不发重启/停止内部");
    await hostMessage({ type: "state", state: stateOf("pending-command") });

    // 当前连内部、外部可用：主按钮是切换至此服务，并可在可用态设置令牌。
    await hostMessage({ type: "state", state: stateOf("internal-connected-external-available") });
    const externalCard = service("external");
    check(buttonsIn(externalCard).includes(zh.controlPanelSwitchHere), "外部可用且当前连其他服务时按钮是切换至此服务");
    check(!buttonsIn(externalCard).includes(zh.controlPanelConnectExternal), "外部可用且当前连其他服务时不写连接外部 DSH");
    check(buttonsIn(externalCard).includes(zh.controlPanelSetToken), "外部可用时可设置令牌");
    const internalCard = service("internal");
    check(internalCard.textContent?.includes(zh.controlPanelConnected) === true, "内部已连接只由状态胶囊表达");
    check(!internalCard.textContent?.includes(zh.controlPanelCurrentTarget), "内部卡不再重复当前连接徽标");
    check(!buttonsIn(internalCard).includes(zh.controlPanelConnectInternal), "内部已连接时不提供普通连接");

    const checkingConnected = stateOf("external-pending-tls");
    checkingConnected.capabilities.externalChecking = true;
    await hostMessage({ type: "state", state: checkingConnected });
    check(!buttonIn(service("external"), zh.controlPanelDisconnect).disabled, "复核中保留同址断开");
    check(!buttonsIn(service("external")).includes(zh.controlPanelSetToken), "复核中不按旧归属开放令牌输入");
    check(!buttonsIn(field("externalCaFile")).includes(zh.controlPanelReconnectExternal), "复核中不开放外部重连");

    // 外部已连接（证书待生效）：重连按钮与设置令牌并存，证书行给切换提示。
    await hostMessage({ type: "state", state: stateOf("external-pending-tls") });
    check(buttonsIn(service("external")).includes(zh.controlPanelDisconnect), "外部已连接时主按钮是断开此窗口");
    check(!buttonsIn(service("external")).includes(zh.controlPanelConnectExternal), "外部已连接时不给普通连接");
    check(!buttonsIn(service("external")).includes(zh.controlPanelReconnectExternal), "外部已连接时不给普通重连");
    check(buttonsIn(service("external")).includes(zh.controlPanelSetToken), "外部已连接时可设置令牌");
    const externalCaField = field("externalCaFile");
    check(buttonsIn(externalCaField).includes(zh.controlPanelReconnectExternal), "外部证书待生效行提供重连快捷动作");
    check(externalCaField.textContent?.includes(zh.controlPanelPendingSwitchHint) === true, "待生效证书行说明预检/确认/保留原连接");
    check(field("trustSystemCertificates").textContent?.includes(zh.controlPanelPendingSwitchHint) === true, "待生效系统证书行同样有切换提示");
    posted.length = 0;
    await click(buttonIn(service("external"), zh.controlPanelDisconnect));
    check(posted.some((frame) => frame.type === "action" && frame.action === "stopReconnect"), "已连接外部卡的断开只发 stopReconnect");
    await hostMessage({ type: "state", state: stateOf("external-pending-tls") });

    // 外部需要认证：唯一主按钮是设置令牌。
    await hostMessage({ type: "state", state: stateOf("external-needs-auth") });
    check(buttonsIn(service("external")).includes(zh.controlPanelSetToken), "外部需要认证时可设置令牌");
    check(!buttonsIn(service("external")).includes(zh.controlPanelConnectExternal), "需要认证时不显示连接外部");

    // 未启服务用启动并连接；桌面端待生效路径提供重连快捷动作。
    await hostMessage({ type: "state", state: stateOf("unconfigured") });
    check(buttonsIn(service("internal")).includes(zh.controlPanelStartAndConnect), "内部未运行时按钮是启动并连接");
    check(buttonsIn(service("desktop")).includes(zh.controlPanelStartAndConnect), "桌面端未运行时按钮是启动并连接");
    await hostMessage({ type: "state", state: stateOf("desktop-connected") });
    const connectedDesktop = service("desktop");
    check(buttonsIn(connectedDesktop).includes(zh.controlPanelDisconnect), "桌面端已连接时主按钮是断开此窗口");
    check(!buttonsIn(connectedDesktop).includes(zh.controlPanelConnectDesktop), "桌面端已连接时不给普通连接");
    check(!buttonsIn(connectedDesktop).includes(zh.controlPanelReconnectDesktop), "桌面端已连接时不给普通重连");
    await hostMessage({ type: "state", state: stateOf("desktop-pending-exe") });
    const desktopExeField = field("desktopExecutable");
    check(buttonsIn(desktopExeField).includes(zh.controlPanelReconnectDesktop), "桌面端待生效路径可重连桌面端");

    // 远程提示与英文整页。
    await hostMessage({ type: "state", state: stateOf("remote-external") });
    check(host.textContent?.includes(zh.controlPanelSettingsRemoteNote) === true, "远程窗口显示机器设置作用域提示");
    await hostMessage({ type: "state", state: stateOf("pending-command", "en") });
    check(host.querySelector(".cp-root")?.getAttribute("lang") === "en", "英文状态帧把根 lang 切到 en");
    check(host.textContent?.includes(en.controlPanelPendingCommandHint) === true, "英文状态帧显示英文待生效提示");
    check(host.textContent?.includes(en.controlPanelViewLogs) === true, "英文状态帧显示英文查看日志");

    // 页首刷新旁可直接查看日志；诊断区保留复制。
    await hostMessage({ type: "state", state: stateOf("internal-connected") });
    const header = host.querySelector<HTMLElement>(".cp-header");
    check(header !== null, "页首存在");
    check(buttonsIn(header!).includes(zh.controlPanelViewLogs), "查看日志在页首与刷新并列");
    check(buttonsIn(header!).includes(zh.controlPanelRefresh), "刷新仍在页首");
    const diagnostics = host.querySelector<HTMLElement>(".cp-diagnostics");
    check(diagnostics !== null, "诊断区存在");
    check(buttonsIn(diagnostics!).includes(zh.controlPanelCopyDiagnostics), "诊断区保留复制诊断");
    check(!buttonsIn(diagnostics!).includes(zh.controlPanelViewLogs), "诊断区不再重复查看日志");
    posted.length = 0;
    await click(buttonIn(header!, zh.controlPanelViewLogs));
    check(posted.some((frame) => frame.type === "action" && frame.action === "showLogs"), "页首查看日志发 showLogs 动作");
    await hostMessage({ type: "state", state: stateOf("internal-connected") });
    posted.length = 0;
    await click(buttonIn(header!, zh.controlPanelRefresh));
    check(posted.some((frame) => frame.type === "refresh"), "刷新发 refresh");
    check(buttonIn(header!, zh.controlPanelRefreshing).disabled, "刷新等待回帧前按钮禁用");
    await hostMessage({ type: "state", state: stateOf("internal-connected") });
    check(buttonsIn(header!).includes(zh.controlPanelRefresh), "状态回帧后刷新按钮恢复");

    // 复制诊断反馈。
    posted.length = 0;
    await click(buttonIn(diagnostics!, zh.controlPanelCopyDiagnostics));
    check(posted.some((frame) => frame.type === "copyDiagnostics"), "复制诊断发 copyDiagnostics");
    await hostMessage({ type: "copyResult", ok: true });
    check(host.textContent?.includes(zh.controlPanelDiagnosticsCopied) === true, "复制成功显示提示");

    // 保存：原位编辑、宿主推送保留草稿、载入最新、成功与失败、非法数字。
    await hostMessage({ type: "state", state: stateOf("internal-connected") });
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { getData: () => "first\r\nsecond" } });
    flushSync(() => input("command").dispatchEvent(paste));
    await settle();
    check(paste.defaultPrevented && host.textContent?.includes(zh.controlPanelSettingInvalidLine) === true, "拒绝多行粘贴，不自动拼接");
    await setInput(input("command"), "unsaved single line");
    const multiline = stateOf("multiline-command");
    await hostMessage({ type: "state", state: multiline });
    check(input("command").disabled && input("command").value === "", "原生命令变为多行后禁用编辑");
    check(field("command").textContent?.includes(zh.controlPanelSettingCommandMultiline) === true, "引导在原生设置中编辑多行命令");
    check(buttonIn(host, zh.controlPanelSave).disabled, "多行命令不提交旧草稿");
    await setInput(input("supervisorIdleSec"), "47");
    posted.length = 0;
    await click(buttonIn(host, zh.controlPanelSave));
    const otherOnly = posted.filter((frame) => frame.type === "setSetting");
    check(otherOnly.length === 1 && otherOnly[0]?.key === "supervisorIdleSec", "保存其他设置不覆盖原生多行命令");
    await hostMessage({ type: "settingsResult", ok: true, key: "supervisorIdleSec" });
    await hostMessage({ type: "state", state: stateOf("internal-connected") });
    await click(buttonIn(host, zh.controlPanelDiscard));

    const commandInput = input("command");
    await setInput(commandInput, "dsh web --port 0 --from-panel");
    check(field("command").textContent?.includes(zh.controlPanelUnsaved) === true, "修改字段显示未保存");
    check(!buttonIn(host, zh.controlPanelSave).disabled, "有修改时保存按钮可用");
    const hostChanged = stateOf("internal-connected");
    hostChanged.settings.command = "dsh web --port 0 --from-settings";
    await hostMessage({ type: "state", state: hostChanged });
    check(input("command").value === "dsh web --port 0 --from-panel", "宿主整份状态推送后保留未保存草稿");
    check(host.textContent?.includes(zh.controlPanelExternalChanged) === true, "提示设置已在其他位置更新");
    await click(buttonIn(host, zh.controlPanelLoadLatest));
    check(input("command").value === "dsh web --port 0 --from-settings", "载入最新设置丢弃草稿");
    check(host.textContent?.includes(zh.controlPanelExternalChanged) !== true, "载入最新后提示消失");

    await setInput(input("command"), "dsh web --port 0 --saved");
    posted.length = 0;
    await click(buttonIn(host, zh.controlPanelSave));
    const savedFrames = posted.filter((frame) => frame.type === "setSetting");
    check(savedFrames.length === 1, "保存只提交一项修改");
    check(savedFrames[0]?.type === "setSetting" && savedFrames[0].key === "command" && savedFrames[0].value === "dsh web --port 0 --saved", "保存发 command 归一化值");
    check(input("command").disabled, "保存等待回帧时禁用输入");
    check(host.textContent?.includes(zh.controlPanelSaving) === true, "保存中显示正在保存");
    const savedState = stateOf("internal-connected");
    savedState.settings.command = "dsh web --port 0 --saved";
    await hostMessage({ type: "state", state: savedState });
    await hostMessage({ type: "settingsResult", ok: true, key: "command" });
    check(input("command").value === "dsh web --port 0 --saved", "保存成功后显示宿主值");
    check(!input("command").disabled, "保存结束后恢复输入");
    check(host.textContent?.includes(zh.controlPanelSettingsSaved) === true, "保存成功有提示");
    check(field("command").textContent?.includes(zh.controlPanelUnsaved) !== true, "保存成功后不再显示未保存");

    // 含令牌的命令：宿主下发的 state 会脱敏，成功保存后仍要在下一份 state 撤销草稿与接受态。
    const maskedCommand = "dsh web --token <***>";
    const maskedState = stateOf("internal-connected");
    maskedState.settings.command = maskedCommand;
    await hostMessage({ type: "state", state: maskedState });
    const rawCommand = "dsh web --token preview-only-token";
    await setInput(input("command"), rawCommand);
    posted.length = 0;
    await click(buttonIn(host, zh.controlPanelSave));
    check(
      posted.some((frame) => frame.type === "setSetting" && frame.key === "command" && frame.value === rawCommand),
      "面板提交含令牌命令的原文（由宿主脱敏下发）",
    );
    await hostMessage({ type: "settingsResult", ok: true, key: "command" });
    check(input("command").value === rawCommand, "成功回执后等待宿主状态，不提前丢弃编辑");
    await hostMessage({ type: "state", state: maskedState });
    check(input("command").value === maskedCommand, "脱敏 state 到达后显示宿主值并撤销草稿");
    check(field("command").textContent?.includes(zh.controlPanelUnsaved) !== true, "脱敏 state 到达后不再显示未保存");
    check(buttonIn(host, zh.controlPanelSave).disabled, "脱敏保存结算后保存按钮禁用");
    await setInput(input("command"), maskedCommand + " --extra");
    posted.length = 0;
    await click(buttonIn(host, zh.controlPanelSave));
    check(
      posted.some((frame) => frame.type === "setSetting" && frame.key === "command" && frame.value.includes("<***>")),
      "基于脱敏值编辑会提交给宿主拒绝",
    );
    await hostMessage({ type: "settingsResult", ok: false, key: "command", code: "invalid" });
    check(field("command").textContent?.includes(zh.controlPanelSettingInvalid) === true, "宿主拒绝脱敏写回时显示字段错误");
    await click(buttonIn(host, zh.controlPanelDiscard));

    await setInput(input("url"), "http://127.0.0.1:3999");
    posted.length = 0;
    await click(buttonIn(host, zh.controlPanelSave));
    check(posted.some((frame) => frame.type === "setSetting" && frame.key === "url"), "保存地址发 setSetting url");
    await hostMessage({ type: "settingsResult", ok: false, key: "url", code: "failed" });
    check(input("url").value === "http://127.0.0.1:3999", "保存失败保留草稿");
    check(field("url").textContent?.includes(zh.controlPanelSettingSaveFailed) === true, "保存失败显示字段错误");
    check(!buttonIn(host, zh.controlPanelSave).disabled, "失败后可重试保存");

    await setInput(input("supervisorIdleSec"), "4");
    check(field("supervisorIdleSec").textContent?.includes(zh.controlPanelSettingInvalidIdle) === true, "非法空闲秒数显示错误");
    check(buttonIn(host, zh.controlPanelSave).disabled, "非法空闲秒数阻止保存");
    posted.length = 0;
    flushSync(() => buttonIn(host, zh.controlPanelSave).click());
    await settle();
    check(!posted.some((frame) => frame.type === "setSetting"), "非法状态不发设置帧");

    return { checks };
  } finally {
    root.unmount();
    host.remove();
    window.removeEventListener("controlPanelPost", onPost);
  }
}
