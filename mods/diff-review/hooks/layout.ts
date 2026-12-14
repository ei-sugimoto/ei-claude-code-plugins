import type {
  DiffReviewCell,
  DiffReviewComment,
  DiffReviewExpansion,
  DiffReviewFile,
  DiffReviewRow,
  DiffReviewTarget,
  DiffReviewView,
} from '../types'
import { EXPAND_STEP, expansionKey, gapsOf, lineLabel, revealGap, toUnified, wrapWidth } from './diff'
import { highlightRows, highlightUnified, languageOf, newCarry, wrapSpans } from './highlight'
import type { Span } from './highlight'

// 行の下に開くコメント欄の高さ (枠線2行、見出し、入力欄、キャンセル)
export const EDITOR_ROWS = 5

// split の片側。isFirst は折り返した行の1行目で、行番号を出す
export type SplitSide = { cell: DiffReviewCell; spans: readonly Span[]; isFirst: boolean }

// 展開ボタン。押すと、その隙間の上から top 行、下から bottom 行を開いた状態にする
export type ExpandButton = { id: string; label: string; top: number; bottom: number }

// ペインに描く1行。editor だけ EDITOR_ROWS 行で、ほかは画面の1行
export type DiffItem =
  | { kind: 'file'; file: DiffReviewFile }
  | { kind: 'info'; text: string }
  | { kind: 'hunk'; index: number; header: string; buttons: ExpandButton[] }
  | { kind: 'split'; left: SplitSide | null; right: SplitSide | null }
  | { kind: 'unified'; tone: DiffReviewCell['kind']; oldNo: number | null; newNo: number | null; spans: readonly Span[]; isFirst: boolean }
  | { kind: 'comment'; text: string }
  | { kind: 'editor' }
  | { kind: 'blank' }

export type LayoutOptions = {
  shape: DiffReviewView
  // 行頭の記号 (+ / -) を含めた本文の幅
  bodyWidth: number
  commentWidth: number
  expanded: Readonly<Record<string, DiffReviewExpansion>>
  notes: readonly DiffReviewComment[]
  target: DiffReviewTarget | null
  // false なら字句に分けない。行数を数えるだけのときに使う
  isTinted: boolean
}

export const itemRows = (item: DiffItem): number => (item.kind === 'editor' ? EDITOR_ROWS : 1)

const signOf = (kind: DiffReviewCell['kind']) => (kind === 'add' ? '+' : kind === 'del' ? '-' : ' ')

// 記号のあとの本文を幅 width で折り返し、2行目以降は記号の列を空ける。切り詰めると見えないコードが出るので、いつも折り返す
const bodyLines = (sign: string, spans: readonly Span[], width: number): Span[][] =>
  wrapSpans(spans, width - 1).map((chunk, i) => [{ kind: 'plain', text: i === 0 ? sign : ' ' }, ...chunk])

const COMMENT_INDENT = '      '

// 1つのファイルを、ヘッダ行から末尾の空行まで、ペインに描く行の並びにする
export const fileItems = (file: DiffReviewFile, options: LayoutOptions): DiffItem[] => {
  const items: DiffItem[] = [{ kind: 'file', file }]
  const info = (text: string) => items.push({ kind: 'info', text })
  if (file.oldPath !== file.path) info(`${file.oldPath} から名前変更`)

  // 本文は範囲の最終行の下に出す
  const byEndLine = new Map<string, DiffReviewComment[]>()
  for (const note of options.notes) {
    if (note.path !== file.path) continue
    const key = `${note.side}${note.end}`
    byEndLine.set(key, [...(byEndLine.get(key) ?? []), note])
  }
  const aimed = options.target !== null && options.target.isEditing && options.target.path === file.path ? options.target : null

  // 行の下に出すもの: その行で終わるコメントと、その行で終わる選択範囲の入力欄
  const under = (oldNo: number | null, newNo: number | null) => {
    const attached = [
      ...(oldNo !== null ? (byEndLine.get(`L${oldNo}`) ?? []) : []),
      ...(newNo !== null ? (byEndLine.get(`R${newNo}`) ?? []) : []),
    ]
    for (const note of attached) {
      const text = `${note.side}${lineLabel(note.start, note.end)}: ${note.body}`
      for (const line of wrapWidth(text, Math.max(1, options.commentWidth - COMMENT_INDENT.length))) {
        items.push({ kind: 'comment', text: `${COMMENT_INDENT}${line}` })
      }
    }
    if (aimed !== null && ((aimed.side === 'L' && oldNo === aimed.end) || (aimed.side === 'R' && newNo === aimed.end))) {
      items.push({ kind: 'editor' })
    }
  }

  const lang = options.isTinted ? languageOf(file.path) : null
  // 行をまたぐコメントや文字列の続き。ファイルの上から順に引き継ぐ
  const carry = newCarry()

  const pushRows = (rows: readonly DiffReviewRow[]) => {
    if (options.shape === 'unified') {
      const lines = toUnified({ header: '', rows: [...rows] })
      const tinted = highlightUnified(lines, lang, carry)
      lines.forEach((line, i) => {
        bodyLines(signOf(line.kind), tinted[i] ?? [], options.bodyWidth).forEach((spans, part) => {
          items.push({ kind: 'unified', tone: line.kind, oldNo: line.oldNo, newNo: line.newNo, spans, isFirst: part === 0 })
        })
        under(line.oldNo, line.newNo)
      })
      return
    }
    const tinted = highlightRows(rows, lang, carry)
    const blank: Span[] = [{ kind: 'plain', text: ' '.repeat(Math.max(0, options.bodyWidth)) }]
    rows.forEach((row, r) => {
      const left = row.left === null ? [] : bodyLines(signOf(row.left.kind), tinted[r]?.left ?? [], options.bodyWidth)
      const right = row.right === null ? [] : bodyLines(signOf(row.right.kind), tinted[r]?.right ?? [], options.bodyWidth)
      // 左右で折り返した行数が違うときは、短い側を空行で埋めて高さを揃える
      for (let part = 0; part < Math.max(1, left.length, right.length); part++) {
        items.push({
          kind: 'split',
          left: row.left === null ? null : { cell: row.left, spans: left[part] ?? blank, isFirst: part === 0 },
          right: row.right === null ? null : { cell: row.right, spans: right[part] ?? blank, isFirst: part === 0 },
        })
      }
      under(row.left?.no ?? null, row.right?.no ?? null)
    })
  }

  // index 番目の hunk の前 (hunks.length なら最後の hunk の後) に隠れた行と、その展開ボタン
  //   隠れた行が残っていれば、上 (前の hunk の続き) と下 (次の hunk の手前) から EXPAND_STEP 行ずつ開ける
  //   すべて開いたら、間のヘッダ行も消して前後をつなげる
  const gaps = gapsOf(file)
  const pushGap = (index: number, header: string | null) => {
    const gap = gaps.find(g => g.index === index)
    if (gap === undefined || file.source == null) {
      if (header !== null) {
        Object.assign(carry, newCarry())
        items.push({ kind: 'hunk', index, header, buttons: [] })
      }
      return
    }
    const state = options.expanded[expansionKey(file.path, index)] ?? { top: 0, bottom: 0 }
    const revealed = revealGap(gap, file.source, state)
    const size = revealed.top.length + revealed.bottom.length + revealed.hidden
    const isFirst = index === 0
    const isLast = index === file.hunks.length
    const all = (label: string): ExpandButton => ({ id: 'all', label, top: size, bottom: 0 })
    const buttons: ExpandButton[] =
      revealed.hidden === 0
        ? []
        : revealed.hidden <= EXPAND_STEP
          ? [all(`${revealed.hidden}行を展開`)]
          : [
              ...(isFirst ? [] : [{ id: 'down', label: `下へ${EXPAND_STEP}行`, top: state.top + EXPAND_STEP, bottom: state.bottom }]),
              ...(isLast ? [] : [{ id: 'up', label: `上へ${EXPAND_STEP}行`, top: state.top, bottom: state.bottom + EXPAND_STEP }]),
              all(`すべて (${revealed.hidden}行)`),
            ]
    const isHeaderShown = header !== null ? size === 0 || revealed.hidden > 0 : revealed.hidden > 0
    pushRows(revealed.top)
    if (isHeaderShown) {
      // ヘッダ行の前後は行がつながっていないので、続きを持ち越さない
      Object.assign(carry, newCarry())
      items.push({ kind: 'hunk', index, header: header ?? '', buttons })
    }
    pushRows(revealed.bottom)
  }

  if (file.isBinary) info('バイナリファイルのため表示しません')
  else if (file.hunks.length === 0) info('表示できる差分がありません (モード変更やリネームのみ)')
  else {
    file.hunks.forEach((hunk, index) => {
      pushGap(index, hunk.header)
      pushRows(hunk.rows)
    })
    pushGap(file.hunks.length, null)
    if (file.isTruncated) info('... 以降は省略しています')
  }
  items.push({ kind: 'blank' })
  return items
}

export const countRows = (items: readonly DiffItem[]): number => items.reduce((sum, item) => sum + itemRows(item), 0)

// すべてのファイルを縦に並べたときの、ファイルごとの行数
export type Layout = { paths: readonly string[]; counts: readonly number[]; total: number }

export const makeLayout = (paths: readonly string[], counts: readonly number[]): Layout => ({
  paths,
  counts,
  total: counts.reduce((sum, count) => sum + count, 0),
})

// 窓のいちばん上の行を、ファイルとその中での行数で持つ。差分を取り直して行数が変わっても、同じファイルの近くに留まる
export type Position = { path: string | null; offset: number }

const startOf = (layout: Layout, index: number): number => layout.counts.slice(0, index).reduce((sum, count) => sum + count, 0)

// 位置を、全体の先頭から数えた行にする。知らないファイルは先頭、ファイルの行数を超えた分はそのファイルの最終行
export const topOf = (layout: Layout, position: Position): number => {
  const index = position.path === null ? -1 : layout.paths.indexOf(position.path)
  if (index < 0) return 0
  return startOf(layout, index) + Math.max(0, Math.min(position.offset, (layout.counts[index] ?? 1) - 1))
}

export const positionAt = (layout: Layout, top: number): Position => {
  let left = Math.max(0, top)
  for (let i = 0; i < layout.paths.length; i++) {
    const count = layout.counts[i] ?? 0
    if (left < count || i === layout.paths.length - 1) return { path: layout.paths[i] ?? null, offset: Math.min(left, Math.max(0, count - 1)) }
    left -= count
  }
  return { path: null, offset: 0 }
}

// by 行だけ動かした位置。もう動けないとき (先頭で上へ、最後の行が窓に入っていて下へ) は null
//   下へは最後の行が窓の下端に来るところまで。ファイルを選んでそれより下にいるときは、そこから下へは動かない
export const moveBy = (layout: Layout, position: Position, by: number, windowRows: number): Position | null => {
  const from = topOf(layout, position)
  const last = Math.max(from, layout.total - windowRows, 0)
  const to = Math.max(0, Math.min(last, from + by))
  return to === from ? null : positionAt(layout, to)
}

// top 行目から窓に収まる分の行を、ファイルをまたいで集める。build は必要になったファイルだけに呼ぶ
export const windowItems = (
  layout: Layout,
  top: number,
  windowRows: number,
  build: (index: number) => readonly DiffItem[],
): { path: string; item: DiffItem }[] => {
  const shown: { path: string; item: DiffItem }[] = []
  let skip = top
  let used = 0
  for (let i = 0; i < layout.paths.length && used < windowRows; i++) {
    const count = layout.counts[i] ?? 0
    if (skip >= count) {
      skip -= count
      continue
    }
    for (const item of build(i)) {
      const rows = itemRows(item)
      if (skip > 0) {
        skip -= rows
        continue
      }
      // 窓からはみ出す行は入れない。ただし1行も出せなくなるのは避ける
      if (used + rows > windowRows && shown.length > 0) return shown
      shown.push({ path: layout.paths[i] ?? '', item })
      used += rows
      if (used >= windowRows) return shown
    }
    skip = 0
  }
  return shown
}

// サイドバーの行が rows 行に収まらないとき、current 行目が見える範囲の先頭を返す
export const sliceStart = (length: number, rows: number, current: number): number =>
  Math.max(0, Math.min(length - rows, current - Math.floor(rows / 2)))
