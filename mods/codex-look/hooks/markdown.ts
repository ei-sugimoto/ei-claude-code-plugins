// 会話の Markdown を、色を付けて描くためのブロックとインラインに分ける。
// 対応しない記法は raw にして、元の文字列のままエンジンの Markdown に描かせる。

export type Inline =
  | { kind: 'text' | 'code'; text: string }
  | { kind: 'bold' | 'italic' | 'strike'; children: Inline[] }
  | { kind: 'link'; href: string; children: Inline[] }

export type Align = 'left' | 'center' | 'right'

export type ListItem = { depth: number; marker: string; text: string }

export type Block =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'paragraph' | 'raw'; text: string }
  // text は囲みの行を含む元の文字列、source は中身だけ
  | { kind: 'fence'; text: string; source: string }
  | { kind: 'rule' }
  | { kind: 'list'; items: ListItem[] }
  // text は元の文字列、aligns は列ごとの寄せ方
  | { kind: 'table'; text: string; aligns: Align[]; header: string[]; rows: string[][] }

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+(.*)$/
const TABLE_RULE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
// 引用、HTML、参照リンクの定義、字下げのコード
const RAW = /^(?: {0,3}(?:>|<[a-zA-Z!/]|\[[^\]]+\]:)| {4}|\t)/

const isBlank = (line: string | undefined): boolean => line === undefined || line.trim() === ''
const indentOf = (space: string): number => space.replace(/\t/g, '    ').length

const isTableAt = (lines: readonly string[], i: number): boolean => {
  const head = lines[i] ?? ''
  const rule = lines[i + 1] ?? ''

  return (
    head.includes('|') && rule.includes('|') && TABLE_RULE.test(rule) && splitRow(head).length === splitRow(rule).length
  )
}

const startsBlock = (lines: readonly string[], i: number): boolean => {
  const line = lines[i] ?? ''

  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || ITEM.test(line) || /^ {0,3}>/.test(line) || isTableAt(lines, i)
}

// 表の1行をセルに分ける。\| と、コードの中の | では分けない。
export const splitRow = (line: string): string[] => {
  const cells: string[] = []
  let cell = ''
  let inCode = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (c === '\\' && line[i + 1] === '|') {
      cell += '|'
      i++
    } else if (c === '|' && !inCode) {
      cells.push(cell.trim())
      cell = ''
    } else {
      if (c === '`') inCode = !inCode && line.indexOf('`', i + 1) >= 0
      cell += c
    }
  }
  cells.push(cell.trim())
  if (cells[0] === '') cells.shift()
  if (cells.length > 0 && cells[cells.length - 1] === '' && /\|[ \t]*$/.test(line)) cells.pop()

  return cells
}

// i 行目から始まるリストを読む。次の行の番号も返す。
const readList = (lines: readonly string[], start: number): { block: Block; next: number } => {
  const items: ListItem[] = []
  const indents: number[] = []
  let isRaw = false
  let i = start
  for (; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (isBlank(line)) {
      // 空行のあとは、項目か字下げした行が続くときだけ同じリスト
      let j = i
      while (j < lines.length && isBlank(lines[j])) j++
      const after = lines[j] ?? ''
      if (j >= lines.length || !(ITEM.test(after) || /^(?: {2}|\t)/.test(after)) || RULE.test(after)) break
      i = j - 1
      continue
    }
    const found = RULE.test(line) ? null : ITEM.exec(line)
    if (found !== null) {
      const indent = indentOf(found[1] ?? '')
      while (indents.length > 0 && indent < (indents[indents.length - 1] ?? 0)) indents.pop()
      if (indents.length === 0 || indent > (indents[indents.length - 1] ?? 0)) indents.push(indent)
      const body = found[3] ?? ''
      if (FENCE.test(body)) isRaw = true
      const marker = found[2] ?? '-'
      items.push({ depth: indents.length - 1, marker: /\d/.test(marker) ? marker : '•', text: body })
      continue
    }
    const isIndented = /^(?: {2}|\t)/.test(line)
    if (!isIndented && (startsBlock(lines, i) || isBlank(lines[i - 1]))) break
    const inner = line.trim()
    // 項目の中のコードブロック、表、引用は描き分けず、リストごとエンジンに任せる
    if (FENCE.test(inner) || inner.startsWith('>') || inner.startsWith('|')) {
      isRaw = true
      if (FENCE.test(inner)) i = endOfFence(lines, i)
      continue
    }
    const last = items[items.length - 1]
    if (last !== undefined) last.text += '\n' + inner
  }
  if (isRaw) return { block: { kind: 'raw', text: lines.slice(start, i).join('\n').trimEnd() }, next: i }

  return { block: { kind: 'list', items }, next: i }
}

// 閉じの行の番号。閉じていなければ最後の行
const endOfFence = (lines: readonly string[], start: number): number => {
  const mark = /(`{3,}|~{3,})/.exec(lines[start] ?? '')?.[1] ?? ''
  for (let i = start + 1; i < lines.length; i++) {
    const line = (lines[i] ?? '').trim()
    if (line.length >= mark.length && line === (mark[0] ?? '').repeat(line.length)) return i
  }

  return lines.length - 1
}

export const parseBlocks = (text: string): Block[] => {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (isBlank(line)) {
      i++
      continue
    }
    if (FENCE.test(line)) {
      const end = endOfFence(lines, i)
      const fenced = lines.slice(i, end + 1).join('\n')
      const isClosed = end > i && /^[ \t]*(`{3,}|~{3,})[ \t]*$/.test(lines[end] ?? '')
      blocks.push(
        isClosed
          ? { kind: 'fence', text: fenced, source: lines.slice(i + 1, end).join('\n') }
          : { kind: 'raw', text: fenced },
      )
      i = end + 1
      continue
    }
    const heading = HEADING.exec(line)
    if (heading !== null) {
      blocks.push({ kind: 'heading', level: (heading[1] ?? '#').length, text: heading[2] ?? '' })
      i++
      continue
    }
    if (RULE.test(line)) {
      blocks.push({ kind: 'rule' })
      i++
      continue
    }
    if (RAW.test(line)) {
      const start = i
      while (i < lines.length && !isBlank(lines[i])) i++
      blocks.push({ kind: 'raw', text: lines.slice(start, i).join('\n') })
      continue
    }
    if (isTableAt(lines, i)) {
      const start = i
      const header = splitRow(line)
      const aligns = splitRow(lines[i + 1] ?? '').map(
        (rule): Align => (!rule.endsWith(':') ? 'left' : rule.startsWith(':') ? 'center' : 'right'),
      )
      const rows: string[][] = []
      i += 2
      while (i < lines.length && !isBlank(lines[i]) && (lines[i] ?? '').includes('|')) {
        const cells = splitRow(lines[i] ?? '')
        rows.push(header.map((_, n) => cells[n] ?? ''))
        i++
      }
      blocks.push({ kind: 'table', text: lines.slice(start, i).join('\n'), aligns, header, rows })
      continue
    }
    if (ITEM.test(line)) {
      const { block, next } = readList(lines, i)
      blocks.push(block)
      i = next
      continue
    }
    const start = i
    i++
    while (i < lines.length && !isBlank(lines[i]) && !startsBlock(lines, i)) i++
    blocks.push({ kind: 'paragraph', text: lines.slice(start, i).map(l => l.trim()).join('\n') })
  }

  return blocks
}

const isWord = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_]/.test(c)
const isSpace = (c: string | undefined): boolean => c === undefined || /\s/.test(c)

// 囲み記号の閉じの位置。コードの中は飛ばす。なければ -1
const findClose = (s: string, from: number, mark: string): number => {
  for (let i = from; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === '`') {
      const end = s.indexOf('`', i + 1)
      if (end > 0) i = end
      continue
    }
    if (!s.startsWith(mark, i) || i === from || isSpace(s[i - 1])) continue
    if (mark.length === 1) {
      if (s[i + 1] === mark) {
        i++
        continue
      }
      if (isWord(s[i + 1])) continue

      return i
    }
    // ***a*** は、外側の ** を後ろに寄せて閉じる
    const at = s[i + mark.length] === mark[0] ? i + 1 : i
    if (mark === '__' && isWord(s[at + 2])) continue

    return at
  }

  return -1
}

const MARKS = [
  ['**', 'bold'],
  ['__', 'bold'],
  ['~~', 'strike'],
  ['*', 'italic'],
  ['_', 'italic'],
] as const

export const parseInline = (s: string): Inline[] => {
  const out: Inline[] = []
  let plain = ''
  const push = (node: Inline): void => {
    if (plain !== '') out.push({ kind: 'text', text: plain })
    plain = ''
    out.push(node)
  }
  let i = 0
  scan: while (i < s.length) {
    const c = s[i] ?? ''
    if (c === '\\' && /[!-/:-@[-`{-~]/.test(s[i + 1] ?? '')) {
      plain += s[i + 1]
      i += 2
      continue
    }
    if (c === '`') {
      const ticks = /^`+/.exec(s.slice(i))?.[0] ?? c
      const end = s.indexOf(ticks, i + ticks.length)
      if (end > 0) {
        const code = s.slice(i + ticks.length, end)
        push({ kind: 'code', text: /^ .*[^ ].* $/.test(code) ? code.slice(1, -1) : code })
        i = end + ticks.length
      } else {
        plain += ticks
        i += ticks.length
      }
      continue
    }
    if (c === '[') {
      const link = /^\[((?:[^[\]\\]|\\.)+)\]\(<?([^\s()<>]*(?:\([^\s()]*\)[^\s()<>]*)*)>?(?:\s+"[^"]*")?\)/.exec(s.slice(i))
      if (link !== null) {
        push({ kind: 'link', href: link[2] ?? '', children: parseInline(link[1] ?? '') })
        i += link[0].length
        continue
      }
    }
    if (c === 'h' && !isWord(s[i - 1])) {
      // URL は ASCII の範囲で切る。直後に続く日本語や句読点は含めない。
      const url = /^https?:\/\/[A-Za-z0-9\-._~:/?#@!$&'+,;=%]+/.exec(s.slice(i))?.[0].replace(/[.,;:!?']+$/, '')
      if (url !== undefined) {
        push({ kind: 'link', href: url, children: [{ kind: 'text', text: url }] })
        i += url.length
        continue
      }
    }
    for (const [mark, kind] of MARKS) {
      if (!s.startsWith(mark, i)) continue
      const from = i + mark.length
      if (isSpace(s[from]) || ((mark.length === 1 || mark === '__') && isWord(s[i - 1]))) continue
      const end = findClose(s, from, mark)
      if (end < 0) continue
      push({ kind, children: parseInline(s.slice(from, end)) })
      i = end + mark.length
      continue scan
    }
    plain += c
    i++
  }
  if (plain !== '') out.push({ kind: 'text', text: plain })

  return out
}

export const plainText = (nodes: readonly Inline[]): string =>
  nodes.map(n => ('text' in n ? n.text : plainText(n.children) + (n.kind === 'link' ? linkSuffix(n) : ''))).join('')

// クリックで開けないリンク (相対パスなど) は、行き先を文字で添える
export const isOpenable = (href: string): boolean => /^(?:https?|file):\/\//.test(href)
export const linkSuffix = (link: { href: string; children: readonly Inline[] }): string =>
  isOpenable(link.href) || link.href === '' || plainText(link.children) === link.href ? '' : ' (' + link.href + ')'

// ターミナルで占める桁数。全角と絵文字は2桁、結合文字は0桁
export const widthOf = (s: string): number => {
  let width = 0
  for (const c of s) {
    if (/[\p{Mn}\p{Me}​-‍︎️]/u.test(c)) continue
    width +=
      /[ᄀ-ᅟ⺀-〾ぁ-꓏가-힣豈-﫿︰-﹯＀-｠￠-￦]|[\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u.test(c)
        ? 2
        : 1
  }

  return width
}

// 各列の幅。収まらないときは、いちばん広い列から1桁ずつ縮める (縮めた列は折り返す)
export const columnWidths = (cells: readonly (readonly string[])[], available: number): number[] => {
  const widths = (cells[0] ?? []).map((_, n) => Math.max(1, ...cells.map(row => widthOf(row[n] ?? ''))))
  let over = widths.reduce((a, b) => a + b, 0) - available
  while (over > 0) {
    const widest = widths.indexOf(Math.max(...widths))
    if ((widths[widest] ?? 0) <= 4) break
    widths[widest] = (widths[widest] ?? 0) - 1
    over--
  }

  return widths
}

// 装飾をほどいた、同じ見た目の続く文字列。href は開けるリンクだけに付く。
export type Run = {
  text: string
  href?: string
  bold?: true
  italic?: true
  strike?: true
  code?: true
  dim?: true
}

export const runsOf = (nodes: readonly Inline[], style: Omit<Run, 'text'> = {}): Run[] =>
  nodes.flatMap((node): Run[] => {
    switch (node.kind) {
      case 'text':
        return [{ ...style, text: node.text }]
      case 'code':
        return [{ ...style, code: true, text: node.text }]
      case 'link':
        return isOpenable(node.href)
          ? [{ ...style, href: node.href, text: plainText(node.children) }]
          : [...runsOf(node.children, style), { ...style, dim: true, text: linkSuffix(node) }]
      default:
        return runsOf(node.children, { ...style, [node.kind]: true })
    }
  })

// 幅 room で折り返し、行ごとの文字列に分ける。英単語の途中では、1行に収まらないときだけ切る。
export const wrapRuns = (runs: readonly Run[], room: number): Run[][] => {
  const lines: Run[][] = [[]]
  let used = 0
  const breakLine = (): void => {
    lines.push([])
    used = 0
  }
  // 行に置いた文字列が、どの run の一部か
  const sources = new Map<Run, Run>()
  const put = (run: Run, text: string): void => {
    const line = lines[lines.length - 1] ?? []
    const last = line[line.length - 1]
    // 同じ run の続きは1つにまとめる
    if (last !== undefined && sources.get(last) === run) last.text += text
    else {
      const part = { ...run, text }
      sources.set(part, run)
      line.push(part)
    }
    used += widthOf(text)
  }
  for (const run of runs) {
    // 改行、空白、英単語、それ以外の1文字（後ろに続く句読点を含む）
    for (const unit of run.text.match(/\n|[^\S\n]+|[!-~]+|[^\s!-~][、。，．！？：；）」』】〉》ー々ぁぃぅぇぉっゃゅょァィゥェォッャュョ]*/gu) ?? []) {
      if (unit === '\n') {
        breakLine()
        continue
      }
      const width = widthOf(unit)
      if (used + width <= room) {
        put(run, unit)
        continue
      }
      if (/^\s/.test(unit)) {
        breakLine()
        continue
      }
      if (used > 0) breakLine()
      if (width <= room) {
        put(run, unit)
        continue
      }
      for (const c of unit) {
        if (used > 0 && used + widthOf(c) > room) breakLine()
        put(run, c)
      }
    }
  }

  return lines
}
