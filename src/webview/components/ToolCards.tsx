/**
 * 工具卡：官方 `ToolRow` 的 card 槽位在本扩展的落地。
 *
 * 官方对一类工具**不用通用 IN/OUT 两段**，而是按工具语义画一张卡（`ReadBlock` /
 * `SearchBlock` / `TerminalBlock` / `WebBlock` / `CodeBlock`）。用户 2026-09-16
 * 报的「工具不需要显示 agent 的完整具体输入内容，重在可读性与输出」就是这条：
 * 读取给行号 + 内容、搜索给文件 + 命中行、终端给命令 + 输出 + 退出码、网页给
 * 答案 + 来源；**有卡片时参数 JSON 不再出现在展开区**。
 *
 * 数据形状与判据在 `src/shared/toolCard.ts`（宿主侧折好，见那里的文件头逐条对照）。
 * 这里只负责画，并保持官方的三条交互口径：
 * 1. 卡片横幅：左标签（读：路径；搜索：计数摘要）、右侧「语言 / 计数 / 复制」。
 *    **每张有内容的卡都有复制按钮**（用户 2026-09-17 口径）：读/搜索/终端在横幅
 *    右侧，网页搜索卡原本没有、补在内容右上角；不给的是**工具串**——整轮没有
 *    正文的那种消息，轮尾不给复制按钮（见 `Message.tsx`），单卡内容照常可复制；
 * 2. 正文超长时**只显示头尾两半**（官方 `K6`：头 `ceil(max/2)`、尾 `max - 头`），
 *    中间一枚展开钮（「… 其余 N 行」），点开铺满；
 * 3. 终端卡在会话行里**不截断**（官方 `maxLines: Infinity`），没输出时给「无输出」。
 */
import { useMemo, useRef, useState } from "react";
import type { ToolCardView, WebSourceView } from "../../shared/chat";
import { terminalFailed } from "../../shared/toolMeta";
import { safeWebHref, webImageTileSource, webSourceLabel } from "../../shared/webImagePreviews";
import { useTexts } from "../texts";
import { IconChevronDown, IconChevronRight, IconGlobeOutline } from "../icons";
import { Markdown } from "./Markdown";
import { CopyButton } from "./CopyButton";
import { resolveLanguage, splitSpansByLine } from "../markdown/highlight";
import { renderHighlighted } from "./HighlightedText";
import { useCodeHighlight } from "./useCodeHighlight";
import { ToolSection } from "./ToolLayout";

/** 卡片正文在会话流里最多显示多少行（官方 `CHAT_READ_MAX_LINES` / `CHAT_SEARCH_MAX_LINES`）。 */
const CHAT_CARD_MAX_LINES = 8;

/**
 * 官方 `K6`：把 N 行切成「头 + 尾」两半，中间那 `hidden` 行由展开钮回收。
 * `expanded` 时不截断。头部取 `ceil(max/2)`，尾部取剩下的——两头都露一点，
 * 用户既看到开头也看到结尾。
 */
function capRows<T>(rows: readonly T[], expanded: boolean): { head: T[]; tail: T[]; hidden: number } {
  const hidden = rows.length - CHAT_CARD_MAX_LINES;
  if (hidden <= 0 || expanded) return { head: [...rows], tail: [], hidden: 0 };
  const headCount = Math.ceil(CHAT_CARD_MAX_LINES / 2);
  return {
    head: rows.slice(0, headCount),
    tail: rows.slice(rows.length - (CHAT_CARD_MAX_LINES - headCount)),
    hidden,
  };
}

/** 中间那枚展开钮（官方 `ExpandRow`）：`aria-expanded` + 「… 其余 N 行」/「收起」。 */
function CardExpander({
  expanded,
  expandLabel,
  collapseLabel,
  expandAria,
  collapseAria,
  onToggle,
}: {
  expanded: boolean;
  expandLabel: string;
  collapseLabel: string;
  expandAria: string;
  collapseAria: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="tool-card-expand"
      aria-expanded={expanded}
      aria-label={expanded ? collapseAria : expandAria}
      onClick={onToggle}
    >
      {expanded ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
      <span>{expanded ? collapseLabel : expandLabel}</span>
    </button>
  );
}

/** 读取卡（官方 `ReadBlock`）：行号槽 + 内容，只读一段时横幅给「显示 X / Y 行」。 */
function ReadCard({
  card,
  openedWhileActive,
}: {
  card: Extract<ToolCardView, { kind: "read" }>;
  openedWhileActive?: boolean;
}) {
  const texts = useTexts();
  const [expanded, setExpanded] = useState(false);
  // 一次 tokenize **完整返回窗口**再切行：capRows 只决定显示哪几行，不能拿显示
  // 子集去 tokenize，否则首尾被截断的多行注释会丢掉真实上下文。
  const raw = useMemo(() => card.lines.map((entry) => entry.text).join("\n"), [card.lines]);
  // 行文本按契约不含换行；真出现换行时 join 后的行数与窗口行数对不上，
  // 宁可整卡纯文，也不用错位的行映射。
  const alignable = useMemo(() => card.lines.every((entry) => !entry.text.includes("\n")), [card.lines]);
  /**
   * 语言解析：`meta.lang` 优先（DSH 读卡持久化的是 tsx / ts / json 这类短 id）；
   * 旧记录或未映射扩展名可能没有 `lang`，此时按横幅里的路径回退到扩展名，
   * 否则整张卡静默纯文。显式 `text` / `plaintext` 仍保持纯文（见 `resolveLanguage`）。
   */
  const lang = resolveLanguage(card.lang, card.label);
  const bodyRef = useRef<HTMLDivElement>(null);
  const highlightSpans = useCodeHighlight({
    code: raw,
    lang: alignable ? lang : undefined,
    // read 卡只在结算后出现（running 时 ToolRow 还没有 card），挂载即完成态。
    active: true,
    elementRef: bodyRef,
  });
  const spansByLine = useMemo(() => {
    if (highlightSpans === null) return undefined;
    const lines = splitSpansByLine(raw, highlightSpans);
    // 行号严格递增且不重复（toolCard.readMeta 已校验），用 number 做稳定键。
    return new Map(card.lines.map((entry, index) => [entry.number, lines[index] ?? []] as const));
  }, [card.lines, highlightSpans, raw]);
  const { head, tail, hidden } = capRows(card.lines, expanded);
  const partial = card.lines.length < card.totalLines;
  const copyText = raw;
  const line = (entry: { number: number; text: string }) => {
    const spans = spansByLine?.get(entry.number);
    return (
      <div className="tool-card-line" key={entry.number}>
        <span className="tool-card-gutter" aria-hidden>
          {entry.number}
        </span>
        <span className="tool-card-text">
          {spans === undefined ? entry.text : renderHighlighted(entry.text, spans)}
        </span>
      </div>
    );
  };
  return (
    <ToolSection
      className="tool-card is-read"
      headClassName="tool-card-banner"
      head={
        <>
          <span className="tool-card-heading">
            {card.lang ? <span className="tool-card-lang">{card.lang}</span> : null}
            <span className="tool-card-label" title={card.label}>
              {card.label}
            </span>
          </span>
          <div className="tool-section-actions tool-card-actions">
            {partial ? <span className="tool-card-count">{texts.readWindow(card.lines.length, card.totalLines)}</span> : null}
            {card.lines.length > 0 ? <CopyButton text={copyText} /> : null}
          </div>
        </>
      }
      bodyClassName="tool-card-body mono md-code-surface"
      bodyRef={bodyRef}
      openedWhileActive={openedWhileActive}
    >
      {head.map(line)}
      {hidden > 0 ? (
        <CardExpander
          expanded={expanded}
          expandLabel={texts.readExpandRest(hidden)}
          collapseLabel={texts.toolCollapse}
          expandAria={texts.readExpandAria(hidden)}
          collapseAria={texts.readCollapseAria}
          onToggle={() => setExpanded((value) => !value)}
        />
      ) : null}
      {tail.map(line)}
    </ToolSection>
  );
}

/** 搜索卡（官方 `SearchBlock`）：命中按文件分组（可折叠），或纯路径列表。 */
function SearchCard({
  card,
  openedWhileActive,
}: {
  card: Extract<ToolCardView, { kind: "search" }>;
  openedWhileActive?: boolean;
}) {
  const texts = useTexts();
  const [expanded, setExpanded] = useState(false);
  const [collapsedFiles, setCollapsedFiles] = useState<ReadonlySet<string>>(new Set());

  type Row =
    | { kind: "path"; path: string }
    | { kind: "file"; path: string; count: number }
    | { kind: "match"; lineNumber: number; line: string; file: string };

  const rows: Row[] = [];
  let matchCount = 0;
  if (card.shape === "paths") {
    for (const path of card.paths) rows.push({ kind: "path", path });
  } else {
    for (const file of card.files) {
      rows.push({ kind: "file", path: file.path, count: file.matches.length });
      if (collapsedFiles.has(file.path)) continue;
      for (const match of file.matches) {
        rows.push({ kind: "match", lineNumber: match.lineNumber, line: match.line, file: file.path });
      }
    }
    matchCount = card.files.reduce((total, file) => total + file.matches.length, 0);
  }

  const summary =
    card.shape === "paths"
      ? card.truncated
        ? texts.searchPathsTruncated(card.paths.length, card.total)
        : texts.searchPaths(card.paths.length)
      : card.truncated
        ? texts.searchMatchesTruncated(matchCount, card.total, card.files.length)
        : texts.searchMatches(matchCount, card.files.length);

  const copyText =
    card.shape === "paths"
      ? card.paths.join("\n")
      : card.files.map((file) => [file.path, ...file.matches.map((m) => `${m.lineNumber}: ${m.line}`)].join("\n")).join("\n\n");

  const { head, tail, hidden } = capRows(rows, expanded);
  const render = (row: Row) => {
    if (row.kind === "path") {
      return (
        <div className="tool-card-line" key={`p:${row.path}`}>
          <span className="tool-card-text" title={row.path}>
            {row.path}
          </span>
        </div>
      );
    }
    if (row.kind === "file") {
      const collapsed = collapsedFiles.has(row.path);
      return (
        <button
          type="button"
          className="tool-card-file"
          key={`f:${row.path}`}
          aria-expanded={!collapsed}
          onClick={() =>
            setCollapsedFiles((previous) => {
              const next = new Set(previous);
              if (next.has(row.path)) next.delete(row.path);
              else next.add(row.path);
              return next;
            })
          }
        >
          <span className="tool-card-filepath" title={row.path}>
            {row.path}
          </span>
          <span className="tool-card-filecount">{row.count}</span>
        </button>
      );
    }
    return (
      <div className="tool-card-line" key={`m:${row.file}:${row.lineNumber}`}>
        <span className="tool-card-gutter">{`${row.lineNumber}:`}</span>
        <span className="tool-card-text">{row.line}</span>
      </div>
    );
  };

  return (
    <ToolSection
      className="tool-card is-search"
      headClassName="tool-card-banner"
      head={
        <>
          <span className="tool-card-label">{summary}</span>
          <div className="tool-section-actions tool-card-actions">
            {rows.length > 0 ? <CopyButton text={copyText} /> : null}
          </div>
        </>
      }
      bodyClassName="tool-card-body mono"
      openedWhileActive={openedWhileActive}
    >
      {rows.length === 0 ? (
        <div className="tool-card-empty">{texts.searchNoResults}</div>
      ) : (
        <>
          {head.map(render)}
          {hidden > 0 ? (
            <CardExpander
              expanded={expanded}
              expandLabel={texts.searchExpandRest(hidden)}
              collapseLabel={texts.toolCollapse}
              expandAria={texts.searchExpandAria(hidden)}
              collapseAria={texts.searchCollapseAria}
              onToggle={() => setExpanded((value) => !value)}
            />
          ) : null}
          {tail.map(render)}
        </>
      )}
      {/* 结果被截断时，正文里那条「完整结果在哪」的说明原样给出（官方 recovery） */}
      {card.recovery !== undefined && card.recovery !== "" ? (
        <div className="tool-card-recovery mono">{card.recovery}</div>
      ) : null}
    </ToolSection>
  );
}

/** 工作目录只显示末段（官方 `xm()`：与 home 相同时给 `~`，否则取 basename）。 */
function cwdLabel(cwd: string): string {
  const trimmed = cwd.replace(/[/\\]+$/, "");
  const parts = trimmed.split(/[/\\]/);
  const last = parts[parts.length - 1];
  return last === undefined || last === "" ? cwd : last;
}

/** 终端卡（官方 `TerminalBlock`）：状态 + 提示符行 + 退出码胶囊 + 输出。 */
function TerminalCard({
  card,
  openedWhileActive,
}: {
  card: Extract<ToolCardView, { kind: "terminal" }>;
  openedWhileActive?: boolean;
}) {
  const texts = useTexts();
  const failed = terminalFailed(card);
  const stateLabel = card.running ? texts.terminalRunning : failed ? texts.terminalFailed : texts.terminalDone;
  const status =
    card.signal !== undefined
      ? texts.toolSignal(card.signal)
      : card.exitCode !== undefined && card.exitCode !== 0
        ? card.exitCode === null ? texts.toolNoExitCode : texts.toolExitCode(card.exitCode)
        : undefined;
  const commandLines = (card.command.endsWith("\n") ? card.command.slice(0, -1) : card.command).split("\n");
  const outputLines = card.output === "" ? [] : card.output.replace(/\n$/, "").split("\n");
  // 会话行里的终端卡**不截断**（官方 `maxLines: Infinity`）：命令行输出本来就是要看全的
  const empty = outputLines.length === 0 || outputLines.every((line) => line.trim() === "");
  return (
    <ToolSection
      className={`tool-card is-terminal${card.running ? " is-running" : ""}${failed && !card.running ? " is-failed" : ""}`}
      headClassName="tool-card-banner"
      head={
        <>
          <span className="tool-card-prompt">
            <span className="tool-card-state">{stateLabel}</span>
            <span className="tool-card-commandlines">
              {commandLines.map((line, index) => (
                <span className="tool-card-promptline" key={index}>
                  <span className="tool-card-cwd">{index > 0 || card.cwd === undefined ? "$" : cwdLabel(card.cwd)}</span>
                  <span className="tool-card-command">{line}</span>
                </span>
              ))}
            </span>
          </span>
          <div className="tool-section-actions tool-card-actions">
            {status !== undefined ? <span className="tool-card-pill">{status}</span> : null}
            {!card.running && !empty ? <CopyButton text={card.output} /> : null}
          </div>
        </>
      }
      bodyClassName="tool-card-body mono"
      openedWhileActive={openedWhileActive}
    >
      {!card.running ? (
        empty ? (
          <div className="tool-card-empty">{texts.terminalNoOutput}</div>
        ) : (
          outputLines.map((line, index) => (
            <div className="tool-card-textline" key={index}>
              {line}
            </div>
          ))
        )
      ) : null}
    </ToolSection>
  );
}

/** 网页来源的安全链接：只有 http(s) 成为外链，其余保持纯文本（官方 `SafeLink`）。 */
function WebLink({ url, label, className }: { url: string; label: string; className: string }) {
  const href = safeWebHref(url);
  if (href === undefined) {
    return <span className={className}><span className="tool-card-linktext">{label}</span></span>;
  }
  return (
    <a className={className} href={href} target="_blank" rel="noopener noreferrer" title={url}>
      <IconGlobeOutline size={14} className="tool-card-link-icon" />
      <span className="tool-card-linktext">{label}</span>
    </a>
  );
}

/** 缩略图：只加载 https；加载失败或不安全时回退到不重复标题的替代文本。 */
function WebTileImage({ src, alt, caption }: { src: string | undefined; alt: string; caption: string }) {
  const [failed, setFailed] = useState(false);
  if (src !== undefined && !failed) {
    return (
      <img
        className="tool-card-tile-image"
        src={src}
        alt={alt}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => { setFailed(true); }}
      />
    );
  }
  if (alt === "" || alt === caption) return null;
  return <span className="tool-card-tile-alt">{alt}</span>;
}

/** 图片搜索的一条来源：缩略图在上、标题在下，整块链接到可安全打开的来源页。 */
function WebTile({ source }: { source: WebSourceView }) {
  const src = source.image && webImageTileSource(source.image);
  const caption = webSourceLabel(source.url, source.title);
  // 链接只由来源页决定：图片没有可加载的 https 地址时，标题仍链接到来源页（官方 WebBlock）。
  const href = safeWebHref(source.url);
  const image = (
    <>
      <span className="tool-card-tile-frame">
        {/* 换地址后重新尝试加载。 */}
        <WebTileImage key={src} src={src} alt={source.image?.alt ?? ""} caption={caption} />
      </span>
      <span className="tool-card-tile-caption" title={caption}>{caption}</span>
    </>
  );
  return (
    <li className="tool-card-tile">
      {href === undefined ? (
        <span className="tool-card-tile-link">{image}</span>
      ) : (
        <a className="tool-card-tile-link" href={href} target="_blank" rel="noopener noreferrer">{image}</a>
      )}
    </li>
  );
}

/** 网页卡（官方 `WebBlock`）：搜索给答案 + 来源列表，获取给链接 + HTTP 状态。 */
function WebCard({
  card,
  openedWhileActive,
}: {
  card: Extract<ToolCardView, { kind: "web_search" | "web_fetch" }>;
  openedWhileActive?: boolean;
}) {
  const texts = useTexts();
  if (card.kind === "web_fetch") {
    return (
      <ToolSection
        className="tool-card is-web is-web-fetch"
        bodyClassName="tool-card-body"
        openedWhileActive={openedWhileActive}
      >
        <WebLink url={card.url} label={card.url} className="tool-card-link tool-card-fetch-link" />
        <div className="tool-card-fetchmeta">
          <span className="tool-card-status">
            {texts.webHttp} {card.statusCode}
          </span>
          {card.truncated ? <span className="tool-card-status">{texts.webContentTruncated}</span> : null}
        </div>
      </ToolSection>
    );
  }
  const empty = (card.answer === undefined || card.answer === "") && card.sources.length === 0;
  const tiles = card.sources.flatMap((source, index) =>
    source.image === undefined ? [] : [{ source, ordinal: index + 1 }]);
  const rows = card.sources.flatMap((source, index) =>
    source.image === undefined ? [{ source, ordinal: index + 1 }] : []);
  // 复制内容 = 答案 + 编号的来源（标题 + 链接）；摘要片段与发布时间是展示细节，不进剪贴板
  const webCopyText = [
    ...(card.answer !== undefined && card.answer !== "" ? [card.answer] : []),
    ...card.sources.map((source, index) => `${index + 1}. ${webSourceLabel(source.url, source.title)} ${source.url}`),
  ].join("\n\n");
  return (
    <ToolSection
      className="tool-card is-web is-web-search"
      headClassName="tool-card-banner"
      head={
        <div className="tool-section-actions tool-card-actions">
          {!empty ? <CopyButton text={webCopyText} /> : null}
        </div>
      }
      bodyClassName="tool-card-body"
      openedWhileActive={openedWhileActive}
    >
      {card.answer !== undefined && card.answer !== "" ? (
        <div className="tool-card-answer">
          <Markdown text={card.answer} />
        </div>
      ) : null}
      {empty ? (
        <div className="tool-card-empty">{texts.webNoResults}</div>
      ) : (
        <>
          {tiles.length > 0 ? (
            <ul className="tool-card-tiles">
              {tiles.map(({ source, ordinal }) => (
                <WebTile key={ordinal} source={source} />
              ))}
            </ul>
          ) : null}
          {/* 纯图片结果只画网格；混有普通来源时在网格下继续画编号列表（官方 WebBlock）。 */}
          {tiles.length === 0 || rows.length > 0 ? (
            <ol className="tool-card-sources">
              {rows.map(({ source, ordinal }) => (
                <li className="tool-card-source" key={`${source.url}:${ordinal}`} value={ordinal}>
                  <WebLink
                    url={source.url}
                    label={webSourceLabel(source.url, source.title)}
                    className="tool-card-link"
                  />
                  {source.snippet !== undefined && source.snippet !== "" ? (
                    <div className="tool-card-snippet">{source.snippet}</div>
                  ) : null}
                  {source.publishedAt !== undefined && source.publishedAt !== "" ? (
                    <div className="tool-card-published">{source.publishedAt}</div>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : null}
        </>
      )}
      {card.truncated ? <div className="tool-card-empty">{texts.webSourcesTruncated}</div> : null}
    </ToolSection>
  );
}

/** 卡片正文：按种类分派（`code` 由调用方直接渲染代码块，见 Rows.tsx）。 */
export function ToolCardBody({
  card,
  openedWhileActive = false,
}: {
  card: ToolCardView;
  openedWhileActive?: boolean;
}) {
  switch (card.kind) {
    case "read":
      return <ReadCard card={card} openedWhileActive={openedWhileActive} />;
    case "search":
      return <SearchCard card={card} openedWhileActive={openedWhileActive} />;
    case "terminal":
      return <TerminalCard card={card} openedWhileActive={openedWhileActive} />;
    case "web_search":
    case "web_fetch":
      return <WebCard card={card} openedWhileActive={openedWhileActive} />;
    default:
      return null;
  }
}
