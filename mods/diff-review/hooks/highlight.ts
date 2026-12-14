import type { DiffReviewRow } from '../types'
import { cellWidth } from './diff'
import type { UnifiedLine } from './diff'

export type TokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'constant' | 'type' | 'function' | 'property'

export type Span = { kind: TokenKind; text: string }

// 行をまたいで続いている文字列やコメント。close が出るまで kind として塗る
export type HighlightState = { close: string; kind: 'string' | 'comment' } | null

// 変更前の側と変更後の側は別のファイルなので、続いている字句も別々に持つ
export type HighlightCarry = { old: HighlightState; new: HighlightState }

export const newCarry = (): HighlightCarry => ({ old: null, new: null })

type Block = { open: string; close: string; kind: 'string' | 'comment' }

type Language = {
  keywords: ReadonlySet<string>
  types?: ReadonlySet<string>
  constants?: ReadonlySet<string>
  lineComments: readonly string[]
  // 行をまたげる字句 (ブロックコメント、Go や JS のバッククォート、Python の三重引用符)
  blocks: readonly Block[]
  // 1行で閉じる文字列の引用符
  quotes: readonly string[]
  // 識別子の形。sticky (y) フラグを付ける
  identifier?: RegExp
  // 行頭のキー (YAML の "key:"、HCL や TOML の "key ="): 1 が字下げ、2 がキー
  key?: RegExp
  // 文字列の直後が ":" ならキーとして塗る (JSON、YAML)
  isStringKey?: boolean
  // "$HOME" のような変数。sticky (y) フラグを付ける
  variable?: RegExp
  isCaseInsensitive?: boolean
  hasCalls?: boolean
  // 字句の規則が合わない言語 (Markdown) は行ごとに自前で分ける
  line?: (text: string) => Span[]
}

const words = (list: string): ReadonlySet<string> => new Set(list.split(' '))

const C_COMMENT: Block = { open: '/*', close: '*/', kind: 'comment' }
const BACKTICK: Block = { open: '`', close: '`', kind: 'string' }

const GO: Language = {
  keywords: words(
    'break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var',
  ),
  types: words(
    'any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr',
  ),
  constants: words('true false nil iota'),
  lineComments: ['//'],
  blocks: [C_COMMENT, BACKTICK],
  quotes: ['"', "'"],
  hasCalls: true,
}

const HCL: Language = {
  keywords: words(
    'resource data variable output locals module provider terraform moved import removed check backend required_providers dynamic content lifecycle for in if else endif endfor',
  ),
  types: words('string number bool list map set object tuple any'),
  constants: words('true false null'),
  lineComments: ['#', '//'],
  blocks: [C_COMMENT],
  quotes: ['"'],
  identifier: /[A-Za-z_][\w-]*/y,
  key: /^(\s*)([A-Za-z_][\w-]*)(?=\s*=(?![=>]))/,
  hasCalls: true,
}

const SCRIPT: Language = {
  keywords: words(
    'abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface keyof let namespace new of private protected public readonly return satisfies set static super switch this throw try type typeof var void while yield',
  ),
  types: words('any bigint boolean never number object string symbol unknown'),
  constants: words('true false null undefined NaN Infinity'),
  lineComments: ['//'],
  blocks: [C_COMMENT, BACKTICK],
  quotes: ['"', "'"],
  identifier: /[A-Za-z_$][\w$]*/y,
  hasCalls: true,
}

const JSON_LANG: Language = {
  keywords: words(''),
  constants: words('true false null'),
  lineComments: ['//'],
  blocks: [C_COMMENT],
  quotes: ['"'],
  isStringKey: true,
}

const YAML: Language = {
  keywords: words(''),
  constants: words('true false null yes no on off'),
  lineComments: ['#'],
  blocks: [],
  quotes: ['"', "'"],
  key: /^(\s*(?:-\s+)*)([^\s#'"&*!|>{[\-][^#]*?)(?=:(?:\s|$))/,
  isStringKey: true,
}

const TOML: Language = {
  keywords: words(''),
  constants: words('true false'),
  lineComments: ['#'],
  blocks: [
    { open: '"""', close: '"""', kind: 'string' },
    { open: "'''", close: "'''", kind: 'string' },
  ],
  quotes: ['"', "'"],
  key: /^(\s*)([\w.-]+)(?=\s*=)/,
}

const SHELL: Language = {
  keywords: words('if then else elif fi for while until do done case esac function in return local export readonly declare unset set source exit'),
  constants: words('true false'),
  lineComments: ['#'],
  blocks: [],
  quotes: ['"', "'"],
  variable: /\$(?:\w+|\{[^}]*\}|[@#?*!$-])/y,
}

const DOCKERFILE: Language = {
  ...SHELL,
  keywords: words(
    'FROM RUN CMD LABEL MAINTAINER EXPOSE ENV ADD COPY ENTRYPOINT VOLUME USER WORKDIR ARG ONBUILD STOPSIGNAL HEALTHCHECK SHELL AS',
  ),
}

const PYTHON: Language = {
  keywords: words(
    'and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield match case',
  ),
  types: words('bool bytes dict float int list object set str tuple'),
  constants: words('True False None self cls'),
  lineComments: ['#'],
  blocks: [
    { open: '"""', close: '"""', kind: 'string' },
    { open: "'''", close: "'''", kind: 'string' },
  ],
  quotes: ['"', "'"],
  hasCalls: true,
}

const RUST: Language = {
  keywords: words(
    'as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while',
  ),
  types: words('bool char f32 f64 i8 i16 i32 i64 i128 isize str u8 u16 u32 u64 u128 usize String Vec Option Result Box'),
  constants: words('true false None Some Ok Err'),
  lineComments: ['//'],
  blocks: [C_COMMENT],
  // ライフタイム ('a) を文字列にしないよう、一重引用符は扱わない
  quotes: ['"'],
  hasCalls: true,
}

const SQL: Language = {
  keywords: words(
    'add all alter and as asc begin between by case check column commit constraint create cross database default delete desc distinct drop else end exists foreign from full group having if in index inner insert into is join key left like limit not on or order outer primary references returning right rollback select set table then union unique update values view when where with',
  ),
  types: words('bigint bool boolean bytes char date datetime decimal float int int64 integer json numeric string text timestamp uuid varchar'),
  constants: words('true false null'),
  lineComments: ['--'],
  blocks: [C_COMMENT],
  quotes: ["'", '"'],
  isCaseInsensitive: true,
  hasCalls: true,
}

const PROTO: Language = {
  keywords: words(
    'syntax package import option message enum service rpc returns repeated optional required oneof map reserved extend extensions stream public weak to',
  ),
  types: words('bool bytes double fixed32 fixed64 float int32 int64 sfixed32 sfixed64 sint32 sint64 string uint32 uint64'),
  constants: words('true false'),
  lineComments: ['//'],
  blocks: [C_COMMENT],
  quotes: ['"', "'"],
}

// Java、Kotlin、C、C++、C#、Swift、PHP などをまとめて扱う
const C_LIKE: Language = {
  keywords: words(
    'abstract break case catch class const continue default do else enum extends final finally for fun func function if implements import in interface internal let namespace new override package private protected public return static struct super switch this throw throws try typedef typeof using val var virtual void when while',
  ),
  types: words('bool boolean byte char double float int long short string unsigned String Int Long Double Float Boolean'),
  constants: words('true false null nil nullptr NULL'),
  lineComments: ['//'],
  blocks: [C_COMMENT],
  quotes: ['"', "'"],
  hasCalls: true,
}

const span = (kind: TokenKind, text: string): Span => ({ kind, text })

// 同じ種類が続くときと、色の付かない空白は、前の区切りにつなげて要素の数を抑える
const append = (spans: Span[], kind: TokenKind, text: string): void => {
  if (text === '') return
  const last = spans.at(-1)
  if (last !== undefined && (last.kind === kind || (kind === 'plain' && text.trim() === ''))) last.text += text
  else spans.push(span(kind, text))
}

// 見出し、引用、箇条書きの記号、インラインコードだけを塗る
const markdownLine = (text: string): Span[] => {
  if (/^\s{0,3}#{1,6}\s/.test(text)) return [span('keyword', text)]
  if (/^\s*>/.test(text)) return [span('comment', text)]
  if (/^\s*(```|~~~)/.test(text)) return [span('comment', text)]
  const spans: Span[] = []
  const bullet = /^(\s*)([-*+]|\d+\.)(?=\s)/.exec(text)
  let rest = text
  if (bullet !== null) {
    append(spans, 'plain', bullet[1] ?? '')
    append(spans, 'keyword', bullet[2] ?? '')
    rest = text.slice(bullet[0].length)
  }
  for (const part of rest.split(/(`[^`]+`)/)) append(spans, part.startsWith('`') && part.length > 1 ? 'string' : 'plain', part)
  return spans
}

const MARKDOWN: Language = { keywords: words(''), lineComments: [], blocks: [], quotes: [], line: markdownLine }

const BY_EXTENSION: Record<string, Language> = {
  go: GO,
  tf: HCL,
  tfvars: HCL,
  hcl: HCL,
  ts: SCRIPT,
  tsx: SCRIPT,
  mts: SCRIPT,
  cts: SCRIPT,
  js: SCRIPT,
  jsx: SCRIPT,
  mjs: SCRIPT,
  cjs: SCRIPT,
  json: JSON_LANG,
  jsonc: JSON_LANG,
  json5: JSON_LANG,
  yaml: YAML,
  yml: YAML,
  toml: TOML,
  md: MARKDOWN,
  markdown: MARKDOWN,
  sh: SHELL,
  bash: SHELL,
  zsh: SHELL,
  py: PYTHON,
  rs: RUST,
  sql: SQL,
  proto: PROTO,
  java: C_LIKE,
  kt: C_LIKE,
  kts: C_LIKE,
  c: C_LIKE,
  h: C_LIKE,
  cc: C_LIKE,
  cpp: C_LIKE,
  hpp: C_LIKE,
  cs: C_LIKE,
  swift: C_LIKE,
  php: C_LIKE,
  dart: C_LIKE,
}

const BY_NAME: Record<string, Language> = {
  Dockerfile: DOCKERFILE,
  'go.mod': GO,
  'go.work': GO,
}

export type HighlightLanguage = Language

// 拡張子かファイル名から言語を決める。知らないファイルは null で、色を付けない
export const languageOf = (path: string): HighlightLanguage | null => {
  const name = path.split('/').at(-1) ?? path
  const named = BY_NAME[name] ?? (name.startsWith('Dockerfile.') ? DOCKERFILE : undefined)
  if (named !== undefined) return named
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? null : (BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null)
}

const NUMBER = /(?:0[xX][\da-fA-F_]+|0[bB][01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)/y
const IDENTIFIER = /[A-Za-z_][\w]*/y

const matchAt = (pattern: RegExp, text: string, index: number): string | null => {
  pattern.lastIndex = index
  return pattern.exec(text)?.[0] ?? null
}

// 引用符 quote で始まる文字列の終わりの位置。閉じていなければ行末まで
const stringEnd = (text: string, start: number, quote: string): number => {
  let i = start + 1
  while (i < text.length && text[i] !== quote) i += text[i] === '\\' ? 2 : 1
  return Math.min(text.length, i + 1)
}

// 1行を字句に分ける。state は前の行から続いている文字列やコメントで、この行で閉じなければそのまま返す
export const tokenize = (text: string, lang: HighlightLanguage | null, state: HighlightState = null): { spans: Span[]; state: HighlightState } => {
  if (lang === null) return { spans: [span('plain', text)], state: null }
  if (lang.line !== undefined) return { spans: lang.line(text), state: null }
  const spans: Span[] = []
  let i = 0

  if (state !== null) {
    const end = text.indexOf(state.close)
    if (end === -1) return { spans: [span(state.kind, text)], state }
    i = end + state.close.length
    append(spans, state.kind, text.slice(0, i))
  } else if (lang.key !== undefined) {
    const key = lang.key.exec(text)
    if (key !== null) {
      append(spans, 'plain', key[1] ?? '')
      append(spans, 'property', key[2] ?? '')
      i = (key[1] ?? '').length + (key[2] ?? '').length
    }
  }

  scan: while (i < text.length) {
    const char = text[i] ?? ''
    const prev = i === 0 ? '' : (text[i - 1] ?? '')

    for (const mark of lang.lineComments) {
      // "#" は URL の断片や色コードにも出るので、行頭か空白の後ろだけコメントにする
      if (text.startsWith(mark, i) && (mark !== '#' || prev === '' || /\s/.test(prev))) {
        append(spans, 'comment', text.slice(i))
        break scan
      }
    }

    for (const block of lang.blocks) {
      if (!text.startsWith(block.open, i)) continue
      const end = text.indexOf(block.close, i + block.open.length)
      if (end === -1) {
        append(spans, block.kind, text.slice(i))
        return { spans, state: { close: block.close, kind: block.kind } }
      }
      append(spans, block.kind, text.slice(i, end + block.close.length))
      i = end + block.close.length
      continue scan
    }

    // 英数字の直後の一重引用符は "don't" のような文中のものとして、文字列にしない
    if (lang.quotes.includes(char) && !(char === "'" && /[A-Za-z0-9]/.test(prev))) {
      const end = stringEnd(text, i, char)
      const isKey = lang.isStringKey === true && /^\s*:/.test(text.slice(end))
      append(spans, isKey ? 'property' : 'string', text.slice(i, end))
      i = end
      continue
    }

    const variable = lang.variable === undefined ? null : matchAt(lang.variable, text, i)
    if (variable !== null) {
      append(spans, 'constant', variable)
      i += variable.length
      continue
    }

    const word = matchAt(lang.identifier ?? IDENTIFIER, text, i)
    if (word !== null) {
      const name = lang.isCaseInsensitive === true ? word.toLowerCase() : word
      const kind: TokenKind = lang.keywords.has(name)
        ? 'keyword'
        : lang.constants?.has(name) === true
          ? 'constant'
          : lang.types?.has(name) === true
            ? 'type'
            : lang.hasCalls === true && text[i + word.length] === '('
              ? 'function'
              : 'plain'
      append(spans, kind, word)
      i += word.length
      continue
    }

    const number = matchAt(NUMBER, text, i)
    if (number !== null) {
      append(spans, 'number', number)
      i += number.length
      continue
    }

    append(spans, 'plain', char)
    i += 1
  }
  return { spans, state: null }
}

export type HighlightedRow = { left: Span[] | null; right: Span[] | null }

// split の各行を左右それぞれ字句に分ける。carry は前の行のまとまりから続く状態で、ここで進める
export const highlightRows = (rows: readonly DiffReviewRow[], lang: HighlightLanguage | null, carry: HighlightCarry): HighlightedRow[] =>
  rows.map(row => {
    const left = row.left === null ? null : tokenize(row.left.text, lang, carry.old)
    const right = row.right === null ? null : tokenize(row.right.text, lang, carry.new)
    if (left !== null) carry.old = left.state
    if (right !== null) carry.new = right.state
    return { left: left?.spans ?? null, right: right?.spans ?? null }
  })

// unified の各行を字句に分ける。削除行は変更前、追加行は変更後の状態で読み、差分のない行は両方の状態を進める
export const highlightUnified = (lines: readonly UnifiedLine[], lang: HighlightLanguage | null, carry: HighlightCarry): Span[][] =>
  lines.map(line => {
    if (line.kind === 'del') {
      const old = tokenize(line.text, lang, carry.old)
      carry.old = old.state
      return old.spans
    }
    const next = tokenize(line.text, lang, carry.new)
    if (line.kind === 'ctx') carry.old = tokenize(line.text, lang, carry.old).state
    carry.new = next.state
    return next.spans
  })

// wrapWidth と同じく表示幅 columns ごとに折り返して空白で埋めるが、字句の区切りと種類を保つ
export const wrapSpans = (spans: readonly Span[], columns: number): Span[][] => {
  if (columns <= 0) return [[]]
  const lines: Span[][] = []
  let line: Span[] = []
  let used = 0
  const close = () => {
    append(line, 'plain', ' '.repeat(Math.max(0, columns - used)))
    lines.push(line)
    line = []
    used = 0
  }
  for (const one of spans) {
    let out = ''
    for (const char of one.text) {
      const width = cellWidth(char)
      if (used + width > columns) {
        append(line, one.kind, out)
        out = ''
        close()
      }
      out += char
      used += width
    }
    append(line, one.kind, out)
  }
  close()
  return lines
}
