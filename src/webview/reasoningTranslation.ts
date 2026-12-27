/** 展开的思考按段翻译：正在增长的末段显示原文，已完整的片段串行送给后端。 */
export function reasoningFragments(source: string, running: boolean, limit: number) {
  const fragments: { text: string; separator: string; complete: boolean }[] = [];
  // Host 限制按 UTF-16 单元计；至少能容纳一个代理对。
  const size = Math.max(2, Math.floor(limit));
  const paragraphs = source.split(/(\r?\n(?:[\t ]*\r?\n)+)/);
  for (let index = 0; index < paragraphs.length; index += 2) {
    const paragraph = paragraphs[index];
    let offset = 0;
    while (paragraph.length - offset > size) {
      let cut = offset + size;
      if (/[\uD800-\uDBFF]/.test(paragraph.charAt(cut - 1))) cut -= 1;
      const boundary = paragraph.slice(offset, cut).search(/\s+\S*$/);
      if (boundary > 0) cut = offset + boundary;
      const separator = paragraph.slice(cut).match(/^\s*/)?.[0] ?? "";
      fragments.push({ text: paragraph.slice(offset, cut), separator, complete: true });
      offset = cut + separator.length;
    }
    fragments.push({ text: paragraph.slice(offset), separator: paragraphs[index + 1] ?? "", complete: !running || index + 1 < paragraphs.length });
  }
  return fragments;
}

export type TranslationState = { text: string; pending: boolean; failed: boolean };

/** 与官方展示规则一致；缓存只属于当前展开行，收起立即中止请求。 */
export class ReasoningTranslation {
  private readonly abort = new AbortController();
  private readonly translated = new Map<string, string>();
  private fragments: ReturnType<typeof reasoningFragments> = [];
  private pending = false;
  private failed = false;

  constructor(
    private readonly limit: number,
    private readonly translate: (source: string, signal: AbortSignal) => Promise<string>,
    private readonly publish: (state: TranslationState) => void,
  ) {}

  update(source: string, running: boolean): void {
    this.fragments = reasoningFragments(source, running, this.limit);
    this.emit();
    void this.run();
  }

  retry(): void { this.failed = false; void this.run(); }

  close(): void { this.abort.abort(); }

  private emit(): void {
    if (this.abort.signal.aborted) return;
    const text = this.fragments.map(({ text, complete, separator }) =>
      (complete ? this.translated.get(text) ?? text : text) + separator).join("");
    this.publish({ text, pending: this.pending, failed: this.failed });
  }

  private async run(): Promise<void> {
    if (this.pending || this.failed || this.abort.signal.aborted) return;
    const next = () => this.fragments.find(({ text, complete }) => complete && text.trim() && !this.translated.has(text));
    let fragment = next();
    if (!fragment) return;
    this.pending = true;
    this.emit();
    try {
      while (fragment && !this.abort.signal.aborted) {
        const text = await this.translate(fragment.text, this.abort.signal);
        if (this.abort.signal.aborted) return;
        this.translated.set(fragment.text, text);
        this.emit();
        fragment = next();
      }
    } catch {
      this.failed = true;
    } finally {
      this.pending = false;
      this.emit();
    }
  }
}
