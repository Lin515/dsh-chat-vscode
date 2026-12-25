/**
 * 宿主侧特殊偏好的共用持久化：权威内存值、读取信任与串行写入。
 *
 * `Memento.update` 可能在异步成功前就改了 `get` 的可见值：写入处理中不回读存储；
 * 写失败后存储可能残留未提交值，在下一次成功写入前也不回读（只用内存权威值）。
 * 归一化、广播、回显与失败提示仍由各偏好自己的调用方决定。
 *
 * 这里不 import vscode：`vscode.Memento` 结构上满足 {@link PreferenceStorage}。
 */
import { normalizeToolbarPreference, type ToolbarPreference } from "../shared/toolbarPreference";
import {
  FILE_OPEN_PREFERENCE_KEY,
  normalizeStoredFileOpenPreference,
  sameStoredFileOpenPreference,
  type StoredFileOpenPreference,
} from "./fileOpenPreferences";

/** 工具栏显示偏好的 globalState 键；也是随 VS Code 设置同步的偏好键。 */
export const TOOLBAR_PREFERENCE_KEY = "toolbarPreference";

/** 只用到这两个方法；`vscode.Memento` 结构上满足。 */
export interface PreferenceStorage {
  get(key: string): unknown;
  update(key: string, value: unknown): PromiseLike<void>;
}

interface PreferenceStoreOptions<T> {
  readonly key: string;
  readonly normalize: (value: unknown) => T;
  /** 判断存储里读到的值是否与内存值相同；默认按引用比较。 */
  readonly same?: (left: T, right: T) => boolean;
  /** 存储里还没有这个键时保留内存值（迁移写失败期间不能回退成默认）。 */
  readonly keepWhenMissing?: boolean;
}

export class PreferenceStore<T> {
  private value: T;
  private tail: Promise<void> = Promise.resolve();
  private trusted = true;

  constructor(
    private readonly storage: PreferenceStorage,
    private readonly options: PreferenceStoreOptions<T>,
    initial: T,
    onInitialWriteFailure?: (error: unknown) => void,
  ) {
    this.value = initial;
    if (onInitialWriteFailure) {
      // 构造期迁移：立即发起写入并占住队列，后续动作排在它之后。
      this.tail = this.persist(initial).catch(onInitialWriteFailure);
    }
  }

  /** 最近一次观察 / 成功写入的权威值。 */
  get current(): T {
    return this.value;
  }

  /**
   * 存储可信时重读并归一化；返回是否读到了与内存不同的值。
   * 写入处理中 / 写失败后不回读，避免把未提交或残留的值当成权威。
   */
  refresh(): boolean {
    if (!this.trusted) return false;
    const raw = this.storage.get(this.options.key);
    if (raw === undefined && this.options.keepWhenMissing) return false;
    const next = this.options.normalize(raw);
    const same = this.options.same ?? Object.is;
    const changed = !same(next, this.value);
    this.value = next;
    return changed;
  }

  /** 串行执行一次偏好读写工作；前一条异常不阻断后一条，调用方仍会收到这一条的异常。 */
  enqueue<R>(work: () => Promise<R> | R): Promise<R> {
    const run = this.tail.then(work);
    this.tail = run.then(() => undefined, () => undefined);
    return run;
  }

  /**
   * 写入已算好的权威值：先失去读取信任，成功后才替换内存值并恢复信任；
   * 失败时保留旧值且不再回读存储，直到下一次成功写入。
   */
  async persist(next: T): Promise<void> {
    this.trusted = false;
    await this.storage.update(this.options.key, next);
    this.value = next;
    this.trusted = true;
  }
}

export function createToolbarPreferenceStore(
  storage: PreferenceStorage,
  initial: ToolbarPreference,
): PreferenceStore<ToolbarPreference> {
  return new PreferenceStore(
    storage,
    { key: TOOLBAR_PREFERENCE_KEY, normalize: normalizeToolbarPreference },
    initial,
  );
}

export function createFileOpenPreferenceStore(
  storage: PreferenceStorage,
  initial: StoredFileOpenPreference,
  onInitialWriteFailure?: (error: unknown) => void,
): PreferenceStore<StoredFileOpenPreference> {
  return new PreferenceStore(
    storage,
    {
      key: FILE_OPEN_PREFERENCE_KEY,
      normalize: normalizeStoredFileOpenPreference,
      same: sameStoredFileOpenPreference,
      keepWhenMissing: true,
    },
    initial,
    onInitialWriteFailure,
  );
}
