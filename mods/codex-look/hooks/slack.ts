// Slack の入力欄に、書式の付いた状態で貼れる内容を作る。
// Slack は貼り付けのとき slack/block-kit を最優先で読み、Block Kit のブロックとしてそのまま入れる。
import { isOpenable, linkSuffix, parseInline, plainText } from './markdown'
import type { Align, Inline } from './markdown'

export type Copied = {
  // 書式を持てない貼り付け先（エディタなど）に入る文字列
  plain: string
  // Slack 以外の、書式を持てる貼り付け先に入る HTML
  html: string
  // slack/block-kit の中身。ブロックの配列を JSON にしたもの
  blocks: string
}

export type Table = {
  text: string
  aligns: readonly Align[]
  header: readonly string[]
  rows: readonly (readonly string[])[]
}

type Style = { bold?: true; italic?: true; strike?: true; code?: true }

// Block Kit の table の上限 (行数はヘッダーを含む)
const MAX_ROWS = 100
const MAX_COLUMNS = 20
const MAX_CHARS = 10000

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const copyCode = (source: string): Copied => ({
  plain: source,
  html: '<pre>' + escapeHtml(source) + '</pre>',
  blocks: JSON.stringify([
    {
      type: 'rich_text',
      // 空の文字列は Slack が受け付けない
      elements: [{ type: 'rich_text_preformatted', elements: [{ type: 'text', text: source === '' ? ' ' : source }] }],
    },
  ]),
})

const elements = (nodes: readonly Inline[], style: Style): object[] =>
  nodes.flatMap((node): object[] => {
    const styled = Object.keys(style).length > 0 ? { style } : {}
    switch (node.kind) {
      case 'text':
        return [{ type: 'text', text: node.text, ...styled }]
      case 'code':
        return [{ type: 'text', text: node.text, style: { ...style, code: true } }]
      case 'link':
        return isOpenable(node.href)
          ? [{ type: 'link', url: node.href, text: plainText(node.children), ...styled }]
          : [...elements(node.children, style), { type: 'text', text: linkSuffix(node), ...styled }]
      default:
        return elements(node.children, { ...style, [node.kind]: true })
    }
  })

const cellOf = (cell: string, style: Style): object => {
  const found = elements(parseInline(cell), style).filter(el => !('text' in el) || el.text !== '')

  return {
    type: 'rich_text',
    elements: [{ type: 'rich_text_section', elements: found.length > 0 ? found : [{ type: 'text', text: ' ' }] }],
  }
}

export const copyTable = ({ text, aligns, header, rows }: Table): Copied => {
  const cells = [header, ...rows]
  const chars = cells.flat().reduce((sum, cell) => sum + cell.length, 0)
  // 上限を超える表は Slack に送れないので、元の Markdown をコードブロックで渡す
  if (cells.length > MAX_ROWS || header.length > MAX_COLUMNS || chars > MAX_CHARS) return copyCode(text)
  const htmlRow = (row: readonly string[], tag: string): string =>
    '<tr>' + row.map(cell => `<${tag}>${escapeHtml(plainText(parseInline(cell)))}</${tag}>`).join('') + '</tr>'

  return {
    plain: text,
    html: '<table>' + cells.map((row, n) => htmlRow(row, n === 0 ? 'th' : 'td')).join('') + '</table>',
    blocks: JSON.stringify([
      {
        type: 'table',
        column_settings: header.map((_, n) => ({ align: aligns[n] ?? 'left', is_wrapped: true })),
        rows: cells.map((row, n) => row.map(cell => cellOf(cell, n === 0 ? { bold: true } : {}))),
      },
    ]),
  }
}
