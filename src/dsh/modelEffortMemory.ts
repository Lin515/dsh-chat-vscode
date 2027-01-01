/**
 * 每个模型各自记住的思考档位（`ExtensionContext.globalState`）。
 *
 * 只服务于 Claude Code 样式：切到某个模型时恢复它上一次的档位，而不是把当前模型的档位
 * 带过去（默认样式仍是带过去，见 `Composer` 的 `chooseModel`）。
 *
 * - **用户亲手点的档位优先**：点档位就覆盖；离开一个从没点过档位的模型时，只在还没有
 *   记录的情况下补记当时的档位。否则打开一条旧会话再切走，就会把用户定好的档位冲掉。
 * - **一个模型一把键**：多窗口下 Memento 是整份写且不跨窗口实时同步，写整张表会互相
 *   覆盖（同 `unreadStore.ts`）。条目数以用过的模型为界。
 *
 * 模块不 import vscode：`vscode.Memento` 结构上满足 {@link ModelEffortStorage}。
 */

/** 只用到这两个方法。 */
export interface ModelEffortStorage {
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
}

/** 提供商与模型 id 里都可能有 `:` `/`，用 JSON 数组拼键才不会撞。 */
const keyOf = (provider: string, model: string): string => `modelEffort:${JSON.stringify([provider, model])}`;

/** 取回这个模型记着的档位；没记过、或模型已不再提供那一档时缺席。 */
export function recallModelEffort(
  storage: ModelEffortStorage,
  provider: string,
  model: string,
  efforts: readonly { id: string }[] | undefined,
): string | undefined {
  const saved = storage.get(keyOf(provider, model));
  return efforts?.find((effort) => effort.id === saved)?.id;
}

/** 记下这个模型的档位；`onlyIfMissing` 用于离开模型时的补记。没有变化就不写。 */
export async function rememberModelEffort(
  storage: ModelEffortStorage,
  provider: string,
  model: string,
  effort: string | undefined,
  { onlyIfMissing = false }: { onlyIfMissing?: boolean } = {},
): Promise<void> {
  if (!effort) return;
  const key = keyOf(provider, model);
  const saved = storage.get(key);
  if (saved === effort || (onlyIfMissing && typeof saved === "string")) return;
  await storage.update(key, effort);
}
