/**
 * M01：`src/vendor/**` 官方源码副本的**源锁**断言（零 token、不联网、不读用户目录）。
 *
 * 判据本体在 `scripts/vendorSourceLock.ts`，登记在 `scripts/vendorSourceLock.json`，
 * 上游那一侧的凭据是仓库内的离线见证素材
 * （`test/fixtures/vendor-sources/<tag>`，逐字节等于对应固定 tag 上的原文）。
 *
 * 这一份做三件事：①基线（真实磁盘副本 + 真实锁清单 + **全部素材**）必须无漂移；
 * ②**可证伪** —— 逐类构造突变，判据必须红（含「素材缺一份 / 多一份 / 改一个字节」与
 * 「规范化规则被改」）；③**允许的漂移**必须绿（登记的说明符改写、已登记的类型壳 /
 * 本地图片判据差异、以及有意的排版与注释漂移）。
 *
 * 突变全部在**内存**里做（`structuredClone` 一份夹具），不碰 `src/vendor/**` 的实际文件，
 * 也不碰素材目录里的原文。
 *
 * 运行：npm test
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import type { FunctionDeclaration, SourceFile, Statement } from "typescript";
const ts: typeof import("typescript") = createRequire(import.meta.url)("typescript");
import lockJson from "./vendorSourceLock.json";
import {
  collectUpstreamFixtures,
  collectVendorSources,
  normalizeVendorSource,
  vendorSourceDigest,
  vendorSourceProblems,
  type VendorSourceLock,
  type VendorSourceText,
  type VendorUpstreamText,
} from "./vendorSourceLock";

/** 任务固定的上游身份：锁清单必须与它一致，**不许**用 HEAD 或别的 tag 替代。 */
const FIXED_UPSTREAM = {
  tag: "dsh-v0.2.2-rc.1",
  sha: "66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db",
} as const;
const MEDIA_UPSTREAM = {
  tag: "dsh-v0.4.0-rc.1",
  sha: "a27af8b2726eccfcbdbffc1c79b5100248bb81bc",
} as const;
const ALIGNMENT_UPSTREAM = {
  tag: "dsh-v0.4.1-alpha.1",
  sha: "c66d0951286d8351e85186dc50d660ae2703ba4c",
} as const;
const IMAGE_SEARCH_UPSTREAM = {
  tag: "dsh-v0.4.1-alpha.2",
  sha: "361c7c02f1cdfd9afb63042cbbdf7f909d127754",
} as const;
const EXPECTED_UPSTREAMS = [FIXED_UPSTREAM, MEDIA_UPSTREAM, ALIGNMENT_UPSTREAM, IMAGE_SEARCH_UPSTREAM] as const;

/** 夹具是 `structuredClone` 出来的**可变**副本（判据只读它，突变只发生在这里）。 */
type Mutable<T> = T extends readonly (infer U)[]
  ? Mutable<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: Mutable<T[K]> }
    : T;

const ROOT = process.cwd();
// JSON 里的字面量类型会被推导成 `string`（`relation` 之类）；形状由判据自己逐项校验
// （tag / SHA / 摘要 / relation / declaredEdits 都在 `vendorSourceProblems` 里），所以这里
// 的转换是安全的 —— 下面「来源声明被篡改」「登记自洽被破坏」两组断言就是在证明它真的会拦。
const LOCK = lockJson as unknown as VendorSourceLock;
const VENDOR_FILES = collectVendorSources(ROOT);
const VENDOR_README = readFileSync(join(ROOT, "src", "vendor", "README.md"), "utf8");
const ALL_FIXTURES = LOCK.upstreams.flatMap(({ fixtureDir, tag }) => collectUpstreamFixtures(ROOT, fixtureDir, tag));
const FIXTURES = ALL_FIXTURES.filter(({ tag }) => tag === FIXED_UPSTREAM.tag);

const TIMELINE = "src/vendor/ui-trajectory/timeline.ts";
const RECORD = "src/vendor/ui-trajectory/trajectory-record.ts";
const PREVIEW = "src/vendor/ui-trajectory/trajectory-preview.ts";
const LOCAL_IMAGE = "src/vendor/ui-primitives/markdown/local-image-syntax.ts";
const INBOX = "src/vendor/ui-trajectory/inbox-state.ts";
const TURN_MODEL = "src/vendor/ui-trajectory/trajectory-turn-model.ts";
const KATEX = "src/vendor/ui-primitives/markdown/katex.tsx";
const HIGHLIGHT = "src/vendor/ui-primitives/markdown/highlight.ts";
const CODE_LANGUAGE = "src/vendor/code-language/index.ts";
const REASONING_TRANSLATION = "src/vendor/media/reasoning-translation.ts";
const PCM_PLAYER = "src/vendor/media/pcm-player.ts";
const WAVEFORM = "src/vendor/media/voice-waveform.tsx";
const READER = "src/vendor/media/reader.ts";
const GUIDANCE = "src/vendor/media/guidance.ts";

const TIMELINE_UPSTREAM = "packages/client/ui-trajectory/src/client/timeline.ts";
const PREVIEW_UPSTREAM = "packages/client/ui-trajectory/src/client/trajectory-preview.ts";
const KATEX_UPSTREAM = "packages/client/ui-primitives/src/markdown/katex.tsx";
const HIGHLIGHT_UPSTREAM = "packages/client/ui-primitives/src/markdown/highlight.ts";
const CODE_LANGUAGE_UPSTREAM = "packages/util/code-language/src/index.ts";
const READER_UPSTREAM = "packages/experimental/client-ui-read-aloud/src/client/reader.ts";
const GUIDANCE_UPSTREAM = "packages/experimental/client-ui-voice-input/src/client/guidance.ts";

interface Draft {
  lock: Mutable<VendorSourceLock>;
  vendorFiles: Mutable<VendorSourceText>[];
  upstreamFiles: Mutable<VendorUpstreamText>[];
  upstreamCoverage: "partial" | "complete";
}

/** 取一个「必须有」的值（`undefined` 时直接失败，顺带把类型收窄）。 */
function required<T>(value: T | undefined, why: string): T {
  if (value === undefined) throw new Error(why);
  return value;
}

function run(mutate: (draft: Draft) => void): string[] {
  const draft: Draft = {
    lock: structuredClone(LOCK) as Mutable<VendorSourceLock>,
    vendorFiles: structuredClone(VENDOR_FILES) as Mutable<VendorSourceText>[],
    upstreamFiles: structuredClone(ALL_FIXTURES) as Mutable<VendorUpstreamText>[],
    upstreamCoverage: "complete",
  };
  mutate(draft);
  return vendorSourceProblems({
    lock: draft.lock,
    vendorFiles: draft.vendorFiles,
    vendorReadme: VENDOR_README,
    upstreamFiles: draft.upstreamFiles,
    upstreamCoverage: draft.upstreamCoverage,
    expectUpstreams: EXPECTED_UPSTREAMS,
  });
}

function expectRed(needle: string, why: string, mutate: (draft: Draft) => void): void {
  const problems = run(mutate);
  assert.ok(
    problems.some((problem) => problem.includes(needle)),
    `应当报「${needle}」（${why}），实际：\n${problems.length === 0 ? "（没有报任何问题——判据漏了）" : problems.join("\n")}`,
  );
}

function expectGreen(why: string, mutate: (draft: Draft) => void): void {
  const problems = run(mutate);
  assert.deepStrictEqual(problems, [], `${why}（不该红，实际：\n${problems.join("\n")}）`);
}

function vendorText(draft: Draft, path: string): string {
  const file = draft.vendorFiles.find((candidate) => candidate.path === path);
  if (file === undefined) throw new Error(`夹具里找不到 ${path}`);
  return file.text;
}

function mutateVendorText(draft: Draft, path: string, from: string, to: string): void {
  const before = vendorText(draft, path);
  assert.ok(before.includes(from), `变异锚点找不到：${path} 里没有 ${JSON.stringify(from)}`);
  const after = before.replace(from, to);
  assert.notStrictEqual(after, before, "变异必须真的改了字节");
  const index = draft.vendorFiles.findIndex((candidate) => candidate.path === path);
  draft.vendorFiles[index] = { path, text: after };
}

function fixtureIndex(draft: Draft, upstreamPath: string): number {
  const index = draft.upstreamFiles.findIndex((candidate) => candidate.path === upstreamPath);
  if (index < 0) throw new Error(`素材里找不到 ${upstreamPath}`);
  return index;
}

function mutateFixture(draft: Draft, upstreamPath: string, from: string, to: string): void {
  const index = fixtureIndex(draft, upstreamPath);
  const before = draft.upstreamFiles[index].text;
  assert.ok(before.includes(from), `素材变异锚点找不到：${upstreamPath} 里没有 ${JSON.stringify(from)}`);
  const after = before.replace(from, to);
  assert.notStrictEqual(after, before, "素材变异必须真的改了字节");
  draft.upstreamFiles[index].text = after;
}

// ---------- 1. 基线：真实磁盘副本 + 真实锁清单 + 各版本的全部素材 ----------
{
  const problems = vendorSourceProblems({
    lock: LOCK,
    vendorFiles: VENDOR_FILES,
    vendorReadme: VENDOR_README,
    upstreamFiles: ALL_FIXTURES,
    upstreamCoverage: "complete",
    expectUpstreams: EXPECTED_UPSTREAMS,
  });
  assert.deepStrictEqual(problems, [], `基线不该有漂移：\n${problems.join("\n")}`);
  console.log(
    `vendor-source-lock: ${VENDOR_FILES.length} 份副本 / ${Object.keys(LOCK.files).length} 条登记 / ` +
      `${ALL_FIXTURES.length} 份上游见证，基线无漂移 ✓`,
  );
}

// 完整时间库逐份对拍：RRULE 唯一额外适配是 default → namespace 的导入绑定，
// 以兼容 esbuild 的 CJS __esModule 与 browser ESM；不放宽任何函数 / 常量 / 校验体。
for (const name of ["rrule", "instant", "recurrence"]) {
  const path = `src/vendor/dsh-util-time/${name}.ts`;
  const local = required(VENDOR_FILES.find(file => file.path === path), path);
  const entry = required(LOCK.files[path], path);
  const original = required(FIXTURES.find(file => file.path === entry.upstream.path), entry.upstream.path);
  let comparable = local.text;
  if (name === "rrule") {
    const binding = /^import\s+\*\s+as\s+rrulePackage\s+from\s+(['"])rrule\1/gm;
    assert.strictEqual([...comparable.matchAll(binding)].length, 1, "只允许且必须适配这一条 rrule 导入绑定");
    assert.strictEqual(entry.declaredEdits.length, 1, "导入绑定形态适配必须单独登记");
    comparable = comparable.replace(binding, "import rrulePackage from 'rrule'");
  } else {
    assert.strictEqual(entry.declaredEdits.length, 0, `${path} 只允许既定模块说明符规范化`);
  }
  assert.strictEqual(
    normalizeVendorSource(comparable, LOCK.normalization, path),
    normalizeVendorSource(original.text, LOCK.normalization, path),
    `${path} 除唯一声明导入适配外必须完整逐字等价，不能重写锁来掩盖函数漂移`,
  );
}

// 新增纯函数摘录还要与独立原文直接对拍，不能仅靠双方登记摘要自洽。
for (const path of ["src/vendor/ui-tool/terminal-status.ts", "src/vendor/ui-tool/sub-call-activity.ts", "src/vendor/ui-chat/ptc-edge.ts", "src/vendor/util-time/cron-fields.ts", "src/vendor/util-time/recurrence-error.ts"]) {
  const local = required(VENDOR_FILES.find(file => file.path === path), path);
  const entry = required(LOCK.files[path], path);
  const original = required(ALL_FIXTURES.find(file => file.tag === entry.upstream.tag && file.path === entry.upstream.path), entry.upstream.path);
  const parse = (text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const nameOf = (node: Statement): string | undefined => {
    if (ts.isVariableStatement(node)) {
      const name = node.declarationList.declarations[0]?.name;
      return name && ts.isIdentifier(name) ? name.text : undefined;
    }
    if (ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node) || ts.isTypeAliasDeclaration(node)) return node.name?.text;
    return undefined;
  };
  const upstream = parse(original.text);
  for (const node of parse(local.text).statements) {
    if (ts.isImportDeclaration(node)) continue;
    const name = nameOf(node);
    // 每份副本仅允许跳过其声明过的本地类型壳。
    if (path.endsWith("/terminal-status.ts") && name === "TerminalCardModel") continue;
    if (path.endsWith("/sub-call-activity.ts") && name === "ToolCallBlock") continue;
    if (path.endsWith("/ptc-edge.ts") && name === "ToolState") continue;
    const peer = required(upstream.statements.find(candidate => nameOf(candidate) === name), `${path}:${name}`);
    const body = (statement: Statement) => statement.getText().replace(/^export\s+/, "");
    assert.strictEqual(body(node), body(peer), `${path}:${name} 必须是官方原文，仅允许补 export`);
  }
}

// 完整时间库直接与固定原文比较，不允许靠同时重写两边摘要把算法漂移变绿。
for (const name of ["rrule", "instant", "recurrence"]) {
  const path = `src/vendor/dsh-util-time/${name}.ts`;
  const local = required(VENDOR_FILES.find(file => file.path === path), path);
  const entry = required(LOCK.files[path], path);
  const original = required(FIXTURES.find(file => file.path === entry.upstream.path), entry.upstream.path);
  let comparable = local.text;
  if (name === "rrule") {
    const binding = "import * as rrulePackage from 'rrule'";
    assert.strictEqual(local.text.split(binding).length - 1, 1, "仅允许一条明确的 rrule 导入绑定适配");
    assert.strictEqual(entry.declaredEdits.length, 1, "rrule 导入形态适配必须单独登记");
    comparable = comparable.replace(binding, "import rrulePackage from 'rrule'");
  } else {
    assert.deepStrictEqual(entry.declaredEdits, [], `${path} 不允许额外算法或声明改写`);
  }
  assert.strictEqual(
    normalizeVendorSource(comparable, LOCK.normalization, path),
    normalizeVendorSource(original.text, LOCK.normalization, entry.upstream.path),
    `${path} 去掉唯一声明适配后必须与固定原文完整等价`,
  );
}

// ---------- 2. 登记与来源：形式、固定身份、分版本覆盖、已登记差异 ----------
{
  assert.strictEqual(
    Object.keys(LOCK.files).length, 41,
    "锁清单固定登记 41 份官方副本（新增或移除必须同步素材、说明和声明）",
  );
  assert.strictEqual(
    Object.values(LOCK.files).filter(({ upstream }) => upstream.tag === FIXED_UPSTREAM.tag).length, 22,
    "原有来源继续固定 22 份，不因接入媒体改变来源",
  );
  assert.strictEqual(
    Object.keys(LOCK.files).length,
    VENDOR_FILES.length,
    "登记条数要与磁盘上的 *.ts / *.tsx 一致（多一份少一份都由双向登记判据报红）",
  );
  // 枚举必须真的把新搬的 .tsx 收进来（否则「集合相等」会双双漏掉它而误绿）
  assert.ok(
    VENDOR_FILES.some((file) => file.path === KATEX),
    `全量枚举必须覆盖 TSX 副本：${KATEX}`,
  );
  assert.ok(
    FIXTURES.some((file) => file.path === KATEX_UPSTREAM),
    `全量枚举必须覆盖 TSX 上游见证：${KATEX_UPSTREAM}`,
  );
  assert.ok(
    VENDOR_FILES.some((file) => file.path.endsWith(".ts")) &&
      VENDOR_FILES.some((file) => file.path.endsWith(".tsx")),
    "枚举要同时覆盖 *.ts 与 *.tsx",
  );
  // 跨包新副本必须真的被枚举到（漏搬或路径写错时，光靠「集合相等」发现不了）
  assert.ok(
    VENDOR_FILES.some((file) => file.path === HIGHLIGHT) &&
      FIXTURES.some((file) => file.path === HIGHLIGHT_UPSTREAM),
    `全量枚举必须覆盖官方高亮器原文：${HIGHLIGHT}`,
  );
  assert.ok(
    VENDOR_FILES.some((file) => file.path === CODE_LANGUAGE) &&
      FIXTURES.some((file) => file.path === CODE_LANGUAGE_UPSTREAM),
    `全量枚举必须覆盖官方路径语言表原文：${CODE_LANGUAGE}`,
  );
  assert.deepStrictEqual(LOCK.upstreams.map(({ tag, sha }) => ({ tag, sha })), EXPECTED_UPSTREAMS);

  // 各 tag 下的上游相对路径都要对上，不允许借用另一份来源的见证。
  for (const { tag } of EXPECTED_UPSTREAMS) {
    const registered = new Set(Object.values(LOCK.files).filter(({ upstream }) => upstream.tag === tag)
      .map(({ upstream }) => upstream.path));
    assert.deepStrictEqual(ALL_FIXTURES.filter((file) => file.tag === tag).map((file) => file.path),
      [...registered].sort(), `${tag} 的上游原文要与对应登记逐条对上`);
  }
  assert.strictEqual(FIXTURES.length, 21, "22 份副本固定覆盖 21 份独立原文，不允许漏掉共享见证");
  assert.strictEqual(ALL_FIXTURES.length, 40, "上游原文含新版认证失败投影、会话模式、PTC 子调用活动、PTC 派发边判定、网页搜索图片来源、行内预览与文件媒体地址");
  for (const local of ["DatePicker.tsx", "ClockPicker.tsx", "PickerPopover.tsx", "useDismissOnOutsidePointer.ts"]) {
    const entry = required(LOCK.files[`src/vendor/ui-schedule/${local}`], local);
    assert.equal(entry.upstream.tag, "dsh-v0.4.0-rc.1", `${local} 固定于自动化界面的基准版本`);
  }
  for (const file of ALL_FIXTURES) {
    assert.ok(
      !file.path.startsWith("src/") && /^packages\/(?:client|util|experimental|preset)\/[^/]+\/src\//.test(file.path),
      `素材路径要保持官方相对路径：${file.path}`,
    );
    assert.ok(!file.path.includes("\\") && !file.path.startsWith("/"), "素材路径不许带本机痕迹");
  }
  // 素材字节与登记值逐份相符；同名路径不得跨 tag 取原文。
  for (const [vendorPath, entry] of Object.entries(LOCK.files)) {
    const file = required(
      ALL_FIXTURES.find((candidate) => candidate.tag === entry.upstream.tag && candidate.path === entry.upstream.path),
      `${vendorPath} 的上游原文缺失`,
    );
    assert.strictEqual(
      Buffer.byteLength(file.text, "utf8"),
      entry.upstream.bytes,
      `${vendorPath} 的上游字节数与登记不一致`,
    );
  }

  // 已登记的本地差异：摘要必须**真的**不同，否则是死登记
  // parse.ts 恢复完整上游后是逐字等价（只加文件头 / 去 .ts 后缀），不再列入「摘要不同」的差异表。
  for (const path of [RECORD, LOCAL_IMAGE, INBOX, TURN_MODEL]) {
    const entry = required(LOCK.files[path], `${path} 要登记`);
    assert.ok(entry.declaredEdits.length > 0, `${path} 的本地差异要逐条登记`);
    assert.notStrictEqual(
      entry.vendorNormalizedSha256,
      entry.upstreamNormalizedSha256,
      `${path} 登记了差异，两侧摘要就该不同`,
    );
  }
  for (const path of [INBOX, TURN_MODEL]) {
    const entry = required(LOCK.files[path], `${path} 要登记`);
    assert.strictEqual(entry.relation, "excerpt", `${path} 是从官方更大的文件里摘的`);
    assert.ok((entry.upstreamExtract ?? "").length > 0, `${path} 要写明摘的是哪一段`);
  }
  for (const path of [TIMELINE, PREVIEW, KATEX, HIGHLIGHT, CODE_LANGUAGE, PCM_PLAYER]) {
    const entry = required(LOCK.files[path], `${path} 要登记`);
    assert.strictEqual(entry.declaredEdits.length, 0, `${path} 与上游逐字等价`);
    assert.strictEqual(entry.vendorNormalizedSha256, entry.upstreamNormalizedSha256);
  }
}

// 媒体原文逐字对拍。仅剔除已明确声明的类型 / 样式接线；算法变更不能靠同步更新摘要掩盖。
for (const [path, localOnly, upstreamOnly] of [
  [REASONING_TRANSLATION,
    "type TranslationRequest = { readonly text: string; readonly targetLanguage: string; readonly provider?: string }\n",
    "import type { TranslationRequest } from '@deepseek-ai/dsh-experimental-translator/types'\n"],
  [WAVEFORM,
    "type Recording = { amplitude(): number }\n",
    "import type { Recording } from './audio.ts'\nimport css from './VoiceInput.module.css'\n"],
] as const) {
  const entry = required(LOCK.files[path], path);
  assert.strictEqual(entry.upstream.tag, MEDIA_UPSTREAM.tag);
  const source = required(VENDOR_FILES.find((file) => file.path === path), path).text;
  const original = required(ALL_FIXTURES.find((file) => file.tag === MEDIA_UPSTREAM.tag && file.path === entry.upstream.path), entry.upstream.path).text;
  const adapted = source.replace(localOnly, upstreamOnly);
  assert.notStrictEqual(adapted, source, "必须包含已登记的类型适配");
  const comparable = path === WAVEFORM ? adapted.replace('className="voice-waveform"', 'className={css.waveform}') : adapted;
  assert.strictEqual(normalizeVendorSource(comparable, LOCK.normalization, path),
    normalizeVendorSource(original, LOCK.normalization, entry.upstream.path), `${path} 的媒体逻辑须与官方原文一致`);
}

// Reader：官方全量状态机逐条对拍；本地文件只允许「兼容前置声明 + 官方全部非 import 声明」。
// 官方声明必须全部出现、保持原顺序，且 AST 文本逐字一致（仅允许补 export）。
{
  const entry = required(LOCK.files[READER], READER);
  assert.strictEqual(entry.upstream.tag, MEDIA_UPSTREAM.tag);
  assert.strictEqual(entry.relation, "verbatim");
  const source = required(VENDOR_FILES.find((file) => file.path === READER), READER).text;
  const original = required(
    ALL_FIXTURES.find((file) => file.tag === MEDIA_UPSTREAM.tag && file.path === READER_UPSTREAM),
    READER_UPSTREAM,
  ).text;
  const parse = (path: string, text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const nameOf = (node: Statement): string | undefined => {
    if (ts.isVariableStatement(node)) {
      const name = node.declarationList.declarations[0]?.name;
      return name && ts.isIdentifier(name) ? name.text : undefined;
    }
    if (ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node) || ts.isTypeAliasDeclaration(node)) return node.name?.text;
    return undefined;
  };
  const localSource = parse(READER, source);
  const upstreamSource = parse(READER_UPSTREAM, original);
  const localOnly = new Set([
    "SessionId", "SynthesisFailureCode", "ReadingTarget", "ReadingSegment", "ReadingPlan",
    "SegmentRequest", "AudioFrame", "SampleRequest", "SnapshotStore", "createSnapshotStore",
    "ReaderRemoteError", "remoteErrorOf",
  ]);
  const declarations = (file: SourceFile) =>
    file.statements.filter((node) => !ts.isImportDeclaration(node));
  const localDeclarations = declarations(localSource);
  const upstreamDeclarations = declarations(upstreamSource);
  const firstOfficial = localDeclarations.findIndex((node) => nameOf(node) === "ReadingNotice");
  assert.ok(firstOfficial >= 0, "Reader 本地文件缺少官方首个声明 ReadingNotice");
  const prelude = localDeclarations.slice(0, firstOfficial);
  const officialTail = localDeclarations.slice(firstOfficial);
  for (const node of prelude) {
    const name = nameOf(node);
    assert.ok(
      name !== undefined && localOnly.has(name),
      `Reader 兼容前置声明只允许已登记的本类型/依赖适配，实际多出：${name ?? node.getText().slice(0, 80)}`,
    );
  }
  assert.deepStrictEqual(
    officialTail.map((node) => nameOf(node)),
    upstreamDeclarations.map((node) => nameOf(node)),
    "Reader 必须包含官方全部非 import 声明，且名称与顺序完全一致（不许漏搬、多搬或调序）",
  );
  const body = (statement: Statement) => statement.getText().replace(/^export\s+/, "");
  for (let index = 0; index < upstreamDeclarations.length; index++) {
    const localNode = required(officialTail[index], `${READER}: 官方声明 #${index}`);
    const upstreamNode = required(upstreamDeclarations[index], `${READER_UPSTREAM}: #${index}`);
    const name = nameOf(upstreamNode) ?? `#${index}`;
    assert.strictEqual(
      body(localNode),
      body(upstreamNode),
      `${READER}:${name} 必须是官方原文，仅允许补 export`,
    );
  }
  for (const name of localOnly) {
    assert.ok(prelude.some((node) => nameOf(node) === name), `Reader 本地适配声明缺失：${name}`);
  }
  const names = officialTail.map((node) => nameOf(node));
  assert.ok(names.includes("Reader") && names.includes("failureOf") && names.includes("PASSING"),
    "Reader 状态机、失败分类与放行集合必须参与逐字对拍");
}

// Guidance：只摘 selectedProvider / canRecord 两个纯函数，函数体必须逐字相同。
{
  const entry = required(LOCK.files[GUIDANCE], GUIDANCE);
  assert.strictEqual(entry.upstream.tag, MEDIA_UPSTREAM.tag);
  assert.strictEqual(entry.relation, "excerpt");
  const source = required(VENDOR_FILES.find((file) => file.path === GUIDANCE), GUIDANCE).text;
  const original = required(
    ALL_FIXTURES.find((file) => file.tag === MEDIA_UPSTREAM.tag && file.path === GUIDANCE_UPSTREAM),
    GUIDANCE_UPSTREAM,
  ).text;
  const parse = (path: string, text: string) => ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const functions = (file: SourceFile) =>
    file.statements.filter(ts.isFunctionDeclaration).map((node) => node.name?.text).filter((name): name is string => name !== undefined).sort();
  const localSource = parse(GUIDANCE, source);
  const upstreamSource = parse(GUIDANCE_UPSTREAM, original);
  assert.deepStrictEqual(functions(localSource), ["canRecord", "selectedProvider"],
    "Guidance 摘录只允许这两个纯函数");
  for (const name of ["canRecord", "selectedProvider"]) {
    const localFn = required(
      localSource.statements.find((node): node is FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name),
      `${GUIDANCE}:${name}`,
    );
    const upstreamFn = required(
      upstreamSource.statements.find((node): node is FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name),
      `${GUIDANCE_UPSTREAM}:${name}`,
    );
    assert.strictEqual(localFn.body?.getText(), upstreamFn.body?.getText(), `${GUIDANCE}:${name} 函数体必须逐字相同`);
  }
}

// ---------- 3. 红：本地逻辑突变（判据不许被排版规范化吞掉） ----------
{
  expectRed("内容漂移：" + TIMELINE, "排序比较子反向", (draft) => {
    mutateVendorText(
      draft,
      TIMELINE,
      "left.start - right.start || left.end - right.end",
      "right.start - left.start || right.end - left.end",
    );
  });
  expectRed("内容漂移：" + INBOX, "`removedCount > 0` 改成 `>= 0`（负值路径没有对拍样本）", (draft) => {
    mutateVendorText(
      draft,
      INBOX,
      "if (removedCount > 0 && splice.outcome !== 'canceled') {",
      "if (removedCount >= 0 && splice.outcome !== 'canceled') {",
    );
  });
  expectRed("内容漂移：" + TIMELINE, "在 vendor 文件里加一段本地分支", (draft) => {
    mutateVendorText(
      draft,
      TIMELINE,
      "export function deriveTrajectoryTimeline(",
      "const LOCAL_ONLY_FLAG = true\n\nexport function deriveTrajectoryTimeline(",
    );
  });
  // TSX 副本的负对照：改选项 / 改 JSX 属性都必须被内容锁抓到。
  expectRed("内容漂移：" + KATEX, "改 KaTeX 渲染选项（`throwOnError: true` → `false`）", (draft) => {
    mutateVendorText(draft, KATEX, "throwOnError: true", "throwOnError: false");
  });
  expectRed("内容漂移：" + KATEX, "改错误 span 的 JSX className", (draft) => {
    mutateVendorText(draft, KATEX, 'className="katex-error"', 'className="katex-errors"');
  });
  // 官方高亮器：别名表与 JS 正则引擎选项都是语义，必须被内容锁抓到。
  expectRed("内容漂移：" + HIGHLIGHT, "把 `ts` 别名改指向另一门 grammar", (draft) => {
    mutateVendorText(draft, HIGHLIGHT, "['ts', 'typescript'],", "['ts', 'javascript'],");
  });
  expectRed("内容漂移：" + HIGHLIGHT, "改 JS 正则引擎的懒编译阈值（引擎选项）", (draft) => {
    mutateVendorText(
      draft,
      HIGHLIGHT,
      "lazyCompileLength: Number.POSITIVE_INFINITY,",
      "lazyCompileLength: 3_000,",
    );
  });
  expectRed("内容漂移：" + HIGHLIGHT, "关掉正则引擎的宽容 arm", (draft) => {
    mutateVendorText(draft, HIGHLIGHT, "forgiving: true,", "forgiving: false,");
  });
  // 官方路径语言表：扩展名映射与 read 卡片短 id 都要逐字锁住。
  expectRed("内容漂移：" + CODE_LANGUAGE, "路径语言映射少一个扩展名（`cts` 被删）", (draft) => {
    mutateVendorText(
      draft,
      CODE_LANGUAGE,
      "typescript: ['ts', 'tsx', 'mts', 'cts'],",
      "typescript: ['ts', 'tsx', 'mts'],",
    );
  });
  expectRed("内容漂移：" + CODE_LANGUAGE, "read 卡片短 id 漂移（`tsx` → `ts`）", (draft) => {
    mutateVendorText(
      draft,
      CODE_LANGUAGE,
      "['tsx', 'tsx'], ['jsx', 'jsx'],",
      "['tsx', 'ts'], ['jsx', 'jsx'],",
    );
  });
}

// ---------- 4. 红：接口多一列宿主字段（S01 的原始污染形态） ----------
{
  expectRed("内容漂移：" + RECORD, "往官方接口里插一列宿主字段", (draft) => {
    mutateVendorText(
      draft,
      RECORD,
      "export interface TrajectoryCellProps {",
      "export interface TrajectoryCellProps {\n  previousPromptTools?: unknown",
    );
  });
  expectRed("内容漂移：" + RECORD, "删掉官方接口里的一列", (draft) => {
    mutateVendorText(draft, RECORD, "  requestOnly?: boolean\n", "");
  });
}

// ---------- 5. 红：登记缺 / 多（双向）与本地摘要被篡改 ----------
{
  expectRed("漏登记：" + TIMELINE, "磁盘有、清单无", (draft) => {
    draft.lock.files = Object.fromEntries(
      Object.entries(draft.lock.files).filter(([path]) => path !== TIMELINE),
    );
  });
  expectRed("多登记：src/vendor/ui-trajectory/ghost.ts", "清单有、磁盘无", (draft) => {
    draft.lock.files["src/vendor/ui-trajectory/ghost.ts"] = structuredClone(
      draft.lock.files[TIMELINE],
    );
  });
  expectRed("内容漂移：" + TIMELINE, "本地摘要登记被篡改", (draft) => {
    draft.lock.files[TIMELINE].vendorNormalizedSha256 = "0".repeat(64);
  });
}

// ---------- 6. 红：来源声明被篡改（tag / SHA / 包集合 / 仓库 / 路径 / 素材目录） ----------
{
  expectRed("来源自洽", "锁定 tag 与固定上游 tag 不一致", (draft) => {
    draft.lock.upstreams[0].tag = "dsh-v0.2.0-rc.3";
  });
  expectRed("来源自洽", "锁定 SHA 与固定上游 SHA 不一致", (draft) => {
    draft.lock.upstreams[0].sha = "0".repeat(40);
  });
  expectRed("来源自洽", "SHA 形状不对", (draft) => {
    draft.lock.upstreams[0].sha = "639ED015";
  });
  expectRed("来源自洽", "包集合少一个（那份文件的头就没人认领了）", (draft) => {
    draft.lock.upstreams[0].packages = draft.lock.upstreams[0].packages.filter(
      (name) => name !== "@deepseek-ai/dsh-client-ui-primitives",
    );
  });
  expectRed("来源自洽", "包集合多一个（没有任何文件提到它）", (draft) => {
    draft.lock.upstreams[0].packages = [
      ...draft.lock.upstreams[0].packages,
      "@deepseek-ai/dsh-client-ui-ghost",
    ];
  });
  expectRed("来源自洽", "上游仓库被改成带本机痕迹的路径", (draft) => {
    draft.lock.upstreams[0].repo = "D:\\somewhere\\deepseek-harness";
  });
  expectRed("来源自洽", "素材根目录被改成绝对路径", (draft) => {
    draft.lock.upstreams[0].fixtureDir = "D:/repo/test/fixtures/vendor-sources";
  });
  expectRed("登记自洽", "登记条目的上游路径写成绝对路径（不许带本机痕迹）", (draft) => {
    draft.lock.files[TIMELINE].upstream.path =
      "D:/repo/packages/client/ui-trajectory/src/client/timeline.ts";
  });
  expectRed("来源自洽", "vendor 文件头与锁定 tag 对不上", (draft) => {
    mutateVendorText(draft, TIMELINE, "dsh-v0.2.2-rc.1", "dsh-v0.2.0-rc.9");
  });
  expectRed("固定上游身份", "媒体 tag 不得换 SHA", (draft) => {
    draft.lock.upstreams[1].sha = FIXED_UPSTREAM.sha;
  });
  expectRed("没有唯一登记包", "媒体包不得由另一版本认领", (draft) => {
    draft.lock.files[WAVEFORM].upstream.tag = FIXED_UPSTREAM.tag;
  });
}

// ---------- 7. 红：登记自洽被破坏（摘要关系与 declaredEdits 对不上） ----------
{
  expectRed("登记自洽", "上游摘要被篡改（verbatim 且无 declaredEdits 就不允许两侧不同）", (draft) => {
    draft.lock.files[TIMELINE].upstreamNormalizedSha256 = "f".repeat(64);
  });
  expectRed("登记自洽", "有差异却不登记 declaredEdits", (draft) => {
    draft.lock.files[RECORD].declaredEdits = [];
  });
  expectRed("登记自洽", "登记了差异但两侧摘要相同（死登记）", (draft) => {
    draft.lock.files[TIMELINE].declaredEdits = ["编一条不存在的差异"];
  });
  expectRed("登记自洽", "摘录型却没有写摘的是哪一段", (draft) => {
    draft.lock.files[INBOX].upstreamExtract = "";
  });
  expectRed("登记自洽", "relation 取值非法", (draft) => {
    draft.lock.files[TIMELINE].relation = "similar" as "verbatim";
  });
  expectRed("登记自洽", "上游字节数被改成 0", (draft) => {
    draft.lock.files[TIMELINE].upstream.bytes = 0;
  });
}

// ---------- 8. 红：上游素材（少一份 / 多一份 / 改一字节 / 改注释） ----------
{
  expectRed("缺上游见证：" + TIMELINE, "素材少一份（覆盖不完整）", (draft) => {
    draft.upstreamFiles = draft.upstreamFiles.filter((file) => file.path !== TIMELINE_UPSTREAM);
  });
  expectRed(
    "无法归属的上游原文：packages/client/ui-trajectory/src/client/ghost.ts",
    "素材多一份（没人引用）",
    (draft) => {
      draft.upstreamFiles.push({
        tag: FIXED_UPSTREAM.tag,
        path: "packages/client/ui-trajectory/src/client/ghost.ts",
        text: "export const ghost = 1\n",
      });
    },
  );
  expectRed("上游内容漂移：" + TIMELINE, "素材里的标识符被改一个字符（同长度）", (draft) => {
    mutateFixture(
      draft,
      TIMELINE_UPSTREAM,
      "left.start - right.start || left.end - right.end",
      "left.start - right.start || left.end - right.enD",
    );
  });
  expectRed("上游原文漂移：" + TIMELINE, "素材里多一行注释（注释不进规范化摘要，但原始字节必须逐字）", (draft) => {
    const index = fixtureIndex(draft, TIMELINE_UPSTREAM);
    draft.upstreamFiles[index].text += "\n/** 素材外被追加的一行注释 */\n";
  });
  expectRed("上游原文漂移：" + PREVIEW, "素材少一行（字节数对不上）", (draft) => {
    const index = fixtureIndex(draft, PREVIEW_UPSTREAM);
    const lines = draft.upstreamFiles[index].text.split("\n");
    lines.splice(0, 1);
    draft.upstreamFiles[index].text = lines.join("\n");
  });
  expectRed("上游原文漂移：" + TIMELINE, "把素材整个换成另一份（路径没变、内容变了）", (draft) => {
    const index = fixtureIndex(draft, TIMELINE_UPSTREAM);
    draft.upstreamFiles[index].text = "export const timeline = 1\n";
  });
  expectRed("缺上游见证：" + WAVEFORM, "同样的路径与字节也不能取自别的 tag", (draft) => {
    const index = fixtureIndex(draft, draft.lock.files[WAVEFORM].upstream.path);
    draft.upstreamFiles[index].tag = FIXED_UPSTREAM.tag;
  });
  expectRed("重复的上游原文", "同 tag 同路径出现两份", (draft) => {
    draft.upstreamFiles.push(draft.upstreamFiles[0]);
  });

  // partial 模式只核对给了的那几份：这是给「同步期增量对拍」留的口子，
  // 正式判据必须用 complete —— 下面这条断言就是在钉这个区别
  expectGreen("partial 模式允许只给一部分（正式判据不用它）", (draft) => {
    draft.upstreamCoverage = "partial";
    draft.upstreamFiles = draft.upstreamFiles.filter((file) => file.path === TIMELINE_UPSTREAM);
  });
}

// ---------- 9. 红：规范化规则被改（normalized 逻辑必须真的参与判据） ----------
{
  expectRed("上游内容漂移：" + TIMELINE, "关掉相对说明符去后缀（上游摘要不再匹配）", (draft) => {
    draft.lock.normalization.stripRelativeTsExtension = false;
  });
  expectRed("上游内容漂移：" + TIMELINE, "说明符改写目标被改掉", (draft) => {
    const rule = draft.lock.normalization.specifierRewrites.find(
      (item) => item.from === "./locales.ts",
    );
    required(rule, "登记里应当有 ./locales.ts 的改写规则").to = "./locales";
  });
  expectRed("内容漂移：" + TIMELINE, "给本地已有的说明符加一条改写（本地摘要随之改变）", (draft) => {
    draft.lock.normalization.specifierRewrites.push({
      from: "./trajectory-record",
      to: "./trajectory-record-renamed",
    });
  });
}

// ---------- 10. 绿：登记的模块说明符调整（允许的漂移） ----------
{
  expectGreen("跨包说明符改回官方包名（登记过的改写）", (draft) => {
    mutateVendorText(
      draft,
      PREVIEW,
      "'../ui-primitives/markdown/plain-text'",
      "'@deepseek-ai/dsh-client-ui-primitives'",
    );
  });
  expectGreen("本地类型壳说明符改回官方 ./layout.ts（登记过的改写）", (draft) => {
    mutateVendorText(draft, TIMELINE, "'./trajectory-turn-model'", "'./layout.ts'");
  });
  expectGreen("相对说明符补回 .ts 后缀（登记过的去后缀规则）", (draft) => {
    mutateVendorText(draft, TIMELINE, "'./trajectory-record'", "'./trajectory-record.ts'");
  });
}

// ---------- 11. 规范化：只改模块说明符，字面量 / 模板串 / 正则 / ASI 一律不许被吞 ----------
{
  const NORM = LOCK.normalization;
  const normalized = (source: string, path = "vendor-source.ts"): string =>
    normalizeVendorSource(source, NORM, path);
  const digest = (source: string, path = "vendor-source.ts"): string =>
    vendorSourceDigest(source, NORM, path);

  // 只有 import / export 的模块说明符会被改写；同名文本出现在字符串里不算
  const literalFixture = `import { a } from './layout.ts'\nconst s = './layout.ts'\n`;
  const printedLiteral = normalized(literalFixture);
  assert.ok(
    /from "\.\/trajectory-turn-model"/.test(printedLiteral),
    `import 说明符要按登记改写，实际：${printedLiteral}`,
  );
  assert.ok(
    /const s = '\.\/layout\.ts'/.test(printedLiteral),
    `字符串字面量里的 ./layout.ts 不许被改写，实际：${printedLiteral}`,
  );
  assert.ok(
    digest(literalFixture) !== digest(`import { a } from './layout.ts'\nconst s = './layout.ts '\n`),
    "字符串字面量末尾多一个空格是语义变化，摘要必须不同",
  );

  // 两个连续空格：在字符串字面量里是**语义**，折叠空白会把它吞掉
  assert.ok(
    digest("const s = 'a  b'\n") !== digest("const s = 'a b'\n"),
    "字符串里的两个空格不能被规范化吞掉",
  );
  assert.ok(normalized("const s = 'a  b'\n").includes("'a  b'"), "字符串原样保留");

  // 模板串：正文与 `${}` 里的两个空格同样不许被吞
  assert.ok(
    digest("const t = `a  b ${x}  c`\n") !== digest("const t = `a b ${x} c`\n"),
    "模板串里的空格不能被规范化吞掉",
  );
  assert.ok(normalized("const t = `a  b ${x}  c`\n").includes("`a  b ${x}  c`"), "模板串原样保留");

  // 正则字面量
  assert.ok(
    digest("const r = /a  b/g\n") !== digest("const r = /a b/g\n"),
    "正则里的空格不能被规范化吞掉",
  );
  assert.ok(normalized("const r = /a  b\\/c/g\n").includes("/a  b\\/c/g"), "正则原样保留");

  // 模板串里的 `./layout.ts` 不是模块说明符
  assert.ok(
    normalized("const t = `./layout.ts`\n").includes("`./layout.ts`"),
    "模板串里的 ./layout.ts 不许被改写",
  );

  // `.tsx` 必须走 TSX（JSX AST）：同一段 JSX 按 `.ts` 解析会被打印成类型断言碎片
  const jsxFixture = 'const el = <span className="katex-error">{value}</span>\n';
  assert.strictEqual(
    normalized(jsxFixture, "snippet.tsx"),
    'const el = <span className="katex-error">{value}</span>;\n',
    "TSX 的 JSX 元素必须原样保留",
  );
  assert.notStrictEqual(
    normalized(jsxFixture, "snippet.ts"),
    normalized(jsxFixture, "snippet.tsx"),
    "扩展名必须决定解析语法（.ts 与 .tsx 对同一段 JSX 不能给出同一份 AST）",
  );
  assert.notStrictEqual(
    digest(jsxFixture, "snippet.ts"),
    digest(jsxFixture, "snippet.tsx"),
    "摘要也要带路径：TSX 副本不能按 TS 语法算",
  );
  const katexSource = required(
    VENDOR_FILES.find((file) => file.path === KATEX),
    "夹具里应当有 katex.tsx",
  ).text;
  const katexNormalized = normalized(katexSource, KATEX);
  assert.ok(
    katexNormalized.includes('className="katex-error"'),
    "katex.tsx 里的错误 span 必须按 JSX 打印，而不是类型断言碎片",
  );
  assert.ok(
    !katexNormalized.includes("【vendor】"),
    "本地来源头是注释，规范化时应当被打印器去掉（否则逐字副本会显得有逻辑差异）",
  );
  assert.strictEqual(
    normalized(katexNormalized, KATEX),
    katexNormalized,
    "TSX 规范化也要幂等",
  );

  // `return` 换行（ASI）：打印器不许把它接成 `return 1`
  const asi = normalized("function f() {\n  return\n  1\n}\n");
  assert.ok(asi.includes("return;"), `return 后换行必须保留分号（实际：${asi}）`);
  assert.ok(
    digest("function f() {\n  return\n  1\n}\n") !== digest("function f() {\n  return 1\n}\n"),
    "`return` 换行与同行的语义不同，摘要必须不同",
  );

  // 幂等：规范化两次与一次相同（同一份源码反复过判据不会漂）
  for (const source of [literalFixture, "const t = `a  b ${x}`\n", "const r = /a  b/g\n", asi]) {
    assert.strictEqual(normalized(normalized(source)), normalized(source), "规范化要幂等");
  }

  // 有意允许的漂移（诚实边界，写成可执行的）：排版与注释不算漂移
  assert.strictEqual(
    digest("import {a}  from   './a.ts'\n\n\nconst   x=1\n"),
    digest("import { a } from './a';\nconst x = 1;\n"),
    "排版漂移是允许的（判据看 AST，不看空白）",
  );
  assert.strictEqual(
    digest("// 本仓库的改动说明\nconst x = 1\n"),
    digest("const x = 1\n"),
    "注释漂移是允许的（上游 JSDoc 与本地头注释本来就不同）",
  );
}

// ---------- 12. 判据自身不许静默失效（对口径的自证） ----------
{
  const NORM = LOCK.normalization;
  const clean = "export const answer = 42\n";
  const mutated = "export const answer = 43\n";
  assert.notStrictEqual(
    vendorSourceDigest(clean, NORM),
    vendorSourceDigest(mutated, NORM),
    "摘要判据必须能区分差一个字符的两份源码",
  );
  assert.strictEqual(
    vendorSourceDigest(clean, NORM),
    vendorSourceDigest(clean, NORM),
    "同一份源码的摘要必须稳定",
  );
  assert.notStrictEqual(
    normalizeVendorSource(clean, NORM),
    normalizeVendorSource(mutated, NORM),
    "规范化不得把两份不同源码映射成同一份（否则内容锁会在语义已变时报绿）",
  );
}

console.log("\nvendor-source-lock: 内容锁 / 双向登记 / 分版本上游见证 / 来源自洽（含突变自证） ✓");
