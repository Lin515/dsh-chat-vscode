/**
 * 离线断言：`dshChat.autoConnect` 改动**即时生效**，不提示重载窗口，且**不触发连接**
 * （2026-09-19 / 2026-10-18 用户口径）。
 *
 * 用户收紧后的完整口径：`url` / `command` / `autoConnect` 等共享设置都**就地待生效**，
 * 不再弹出「重载窗口」：命令下次启动、地址下次连接、桌面端下次启动或连接、证书下次连接，
 * 空闲阈值由守护进程热读。配置监听与面板写回共用同一个应用函数，不打断已有连接，
 * 不自动启停或切换。
 *
 * 用户 2026-10-18 再收紧：自动连接一个扩展宿主**只做一次**（扩展启动那一趟，见
 * `docs/design-supervisor.md`「自动连接只做一次」）。所以改开关既不再"马上自动连一次"，
 * 也不收回已建好的连接——它只把许可交给管理器。行为面由
 * `autoConnectOnce.test.ts`（驱真 `ChatController`）覆盖，这里钉的是源码结构。
 *
 * 运行：npm test（记得登记到 esbuild.scripts.mjs 的 entries）
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const extension = readFileSync(join(process.cwd(), "src", "extension.ts"), "utf8");
const controller = readFileSync(join(process.cwd(), "src", "dsh", "controller.ts"), "utf8");
const manager = readFileSync(join(process.cwd(), "src", "dsh", "supervisorManager.ts"), "utf8");
const panelHost = readFileSync(join(process.cwd(), "src", "controlPanel", "host.ts"), "utf8");

/**
 * 取一个方法的**完整函数体**（与 connectionStop.test.ts 同款）。
 */
function bodyOf(name: string, text: string): string {
  const definition = new RegExp(`^  (?:private |public )?(?:async )?${name}\\s*\\(`, "u");
  let offset = 0;
  for (const line of text.split("\n")) {
    if (definition.test(line)) {
      const lineEnd = offset + line.length;
      const open = text.lastIndexOf("{", lineEnd);
      assert.ok(open >= offset, `${name} 的函数体开括号不在定义行`);
      let depth = 0;
      for (let index = open; index < text.length; index += 1) {
        const char = text[index];
        if (char === "{") depth += 1;
        else if (char === "}") {
          depth -= 1;
          if (depth === 0) return text.slice(open, index + 1);
        }
      }
      throw new Error(`${name} 的函数体花括号不配对`);
    }
    offset += line.length + 1;
  }
  throw new Error(`找不到方法 ${name}`);
}

let failures = 0;
function check(label: string, ok: boolean, detail = ""): void {
  console.log(`   ${ok ? "✓" : "✗"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

// ---------- 1. 配置监听：共享设置热更新（不重载、不打断）；autoConnect 走既有许可入口 ----------
{
  // 旧契约：url/command 弹「重载窗口」。新契约：七项共享设置就地待生效，同一份应用函数
  // 由配置监听与面板写回共用，并按设置快照去重；不得自动启停、切换或连接。
  const helperAt = extension.indexOf("const applyServiceSettings = (): void => {");
  const helperEnd = extension.indexOf("  };", helperAt);
  const helper = extension.slice(helperAt, helperEnd);
  check(
    "不再提示重载窗口（旧 promptServerReload 已移除）",
    !/promptServerReload/.test(extension) && !/Reload Window/.test(extension),
    "命令下次启动、地址下次连接、桌面端下次启动或连接、证书下次连接生效，不重载窗口",
  );
  check(
    "共享设置应用先以当前完整设置（含只读分组键）热更新管理器，再通知控制器只读复核",
    helperAt > 0 &&
      /readServiceSettings\(config\(\), leaseGroupKey\(config\)\)/.test(helper) &&
      helper.indexOf("server.updateServiceSettings(snapshot)") > helper.indexOf("readServiceSettings(") &&
      helper.indexOf("controller.serviceSettingsChanged()") > helper.indexOf("server.updateServiceSettings(snapshot)"),
    "顺序反了会先让控制器读到旧配置，读只读归属时又对不上新命令",
  );
  const serviceStart = extension.indexOf("if (SERVICE_SETTING_KEYS.some(");
  const serviceEnd = extension.indexOf('event.affectsConfiguration("dshChat.autoConnect")', serviceStart);
  const serviceBlock = extension.slice(serviceStart, serviceEnd);
  check(
    "七项共享设置的配置事件只走 applyServiceSettings，不自动启停/切换/连接",
    serviceStart > 0 &&
      serviceEnd > serviceStart &&
      /applyServiceSettings\(\);/.test(serviceBlock) &&
      !/(connectInternal|startInternal|connectExternal|startDesktop|\.restart\(|stopServer|applyAutoConnect|reconnect)/.test(serviceBlock),
    "共享设置只改变后续启动/连接使用的值，当前连接与任务不许被打断",
  );
  check(
    "共享设置基线在激活期初始化，且面板只对 service 设置触发热更新",
    extension.indexOf("let appliedServiceSettings: string | undefined = JSON.stringify(") > 0 &&
      extension.indexOf("let appliedServiceSettings: string | undefined = JSON.stringify(") < helperAt &&
      panelHost.includes("if (isServiceSettingKey(key))") &&
      panelHost.indexOf("if (isServiceSettingKey(key))") < panelHost.indexOf("this.options.applySettings?.()"),
    "基线未初始化或 autoConnect 也调用 applySettings，会让首次只改开关就强复核服务三轴",
  );
  check(
    "面板写回与配置监听共用同一份应用函数，并按设置快照去重",
    extension.includes("applySettings: applyServiceSettings") &&
      extension.includes("applyServiceSettings();") &&
      extension.includes("if (key === appliedServiceSettings) return;"),
    "两边都写同一份原生设置：事件与写后应用不能把热更新和只读复核各跑两遍",
  );
  check(
    "autoConnect 改动改走 applyAutoConnect 即时应用",
    /event\.affectsConfiguration\("dshChat\.autoConnect"\)[\s\S]{0,200}?controller\.applyAutoConnect\(/.test(extension),
    "少了它：autoConnect 改动没有任何生效路径，等于白改",
  );
}

// ---------- 2. ChatController.applyAutoConnect：只更新许可，不触发连接 ----------
//
// 自动连接只在扩展启动时做一趟（`startup()` 那一趟，行为面见 autoConnectOnce.test.ts）。
// 改开关不再是"马上连一次"的落点——那正是"停掉后台之后又被自动拉起来"的另一条来路；
// 改关也不收回已经建好的连接（要立即断开照旧用「停止连接」）。
{
  const body = bodyOf("applyAutoConnect", controller);
  check(
    "更新管理器的自动路径许可（server.setAutoConnect）",
    /this\.server\.setAutoConnect\(value\)/.test(body),
    "少了它：canStart() 还是旧值，省略 start 的 ensure() 按旧许可走",
  );
  check(
    "不发起任何连接（既没有 ensureConnected，也不去调 autoConnect）",
    !/ensureConnected\(/.test(body) && !/this\.autoConnect\(/.test(body),
    "改开关触发连接 = 用户改配置的动作被当成「我要起一套后台」",
  );
  check(
    "不按连接状态分叉（改开关不该看界面停在哪个档）",
    !/this\.connection\s*===/.test(body),
    "改开打断正在跑的会话、或改关把它收掉，都不是这个开关该做的事",
  );
  check(
    "粘性目标也不参与（不重选路）",
    !/this\.target/.test(body),
    "选路只在激活期那一趟发生，改开关不许替他换服务器",
  );
  check(
    "控制器自己不再读 dshChat.autoConnect 配置（许可只在扩展启动时读一次）",
    !/get(?:<[^>]*>)?\(\s*"autoConnect"\s*\)/.test(controller),
    "控制器里再读一次 = 心跳/恢复/补空壳又有了按开关自动拉起的来路",
  );
}

// ---------- 3. SupervisorManager.setAutoConnect：写的就是 canStart 读的那个字段 ----------
{
  const body = bodyOf("setAutoConnect", manager);
  check(
    "setAutoConnect 更新 autoConnectValue",
    /this\.autoConnectValue\s*=\s*value/.test(body),
    "canStart() 读的是 this.autoConnectValue，不写它等于没生效",
  );
  check(
    "canStart 仍读 autoConnectValue",
    /return\s*this\.autoConnectValue/.test(bodyOf("canStart", manager)),
    "两处读的是同一个字段，改动才不会各说各话",
  );
}

// ---------- 4. 用户点按钮永远不受 autoConnect 约束；两个内部按钮同一套逻辑 ----------
//
// 用户 2026-09-19 口径：「`autoConnect` 只是决定 VSCode 启动后是否自动连接，不影响任何用户
// 主动点击按钮的逻辑」；并且「启动内部 DSH」与「连接内部 DSH」是**同一套逻辑**（有就接上、
// 没有就起一套）——界面显示哪个按钮是按两轴探测给的措辞，与后台真实状态会有偏差，语义相同
// 才不会出现「点对了按钮却什么都没发生」。
//
// 这一条在这里钉的是**许可这个值**（某条入口传了 true 还是 false），而不是实现形状：
// 两个内部入口都必须传 true，外部入口必须传 false。行为面另有 autoConnectOnce.test.ts
// （驱真 ChatController）覆盖"显式动作不受开关影响、迟到的自动选路让位"。
{
  // 显式动作统一走 explicitSwitch(kind, mayStart, ...)，由它把许可一路传到 beginConnect /
  // ensureConnected；中途不许被 autoConnect 改写。
  check(
    "「启动内部 DSH」允许拉起（mayStart=true）",
    /explicitSwitch\("internal",\s*true/.test(bodyOf("startInternal", controller)),
    "内部不存在时这个按钮就是主动作",
  );
  check(
    "「连接内部 DSH」同样允许拉起（mayStart=true）",
    /explicitSwitch\("internal",\s*true/.test(bodyOf("connectInternal", controller)),
    "与「启动内部 DSH」同一套逻辑：显示「连接」时后台也可能还没起",
  );
  check(
    "「连接外部 DSH」不拉起任何东西（mayStart=false）",
    /explicitSwitch\("external",\s*false/.test(bodyOf("connectExternal", controller)),
    "外部目标从来不由扩展拉起",
  );
  const switchBody = bodyOf("explicitSwitch", controller);
  for (const name of ["startInternal", "connectInternal"]) {
    check(
      `「${name === "startInternal" ? "启动" : "连接"}内部 DSH」经由 explicitSwitch 把许可传给 beginConnect 与 ensureConnected`,
      /explicitSwitch\("internal",\s*true/.test(bodyOf(name, controller)) &&
        /this\.beginConnect\(kind,\s*mayStart,\s*phase\)/.test(switchBody) &&
        /await this\.ensureConnected\(\{\s*start:\s*mayStart,\s*target:\s*kind\s*\}\)/.test(switchBody),
      "中途把 mayStart 写死或丢掉，显式动作就会被 autoConnect 许可挡成回按钮态",
    );
  }
}

console.log(failures === 0 ? "\nautoConnectConfig: 全部通过 ✓" : `\nautoConnectConfig: ${failures} 项未通过 ✗`);
process.exit(failures === 0 ? 0 : 1);
