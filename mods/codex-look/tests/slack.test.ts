import { expect, test } from 'claude-code/testing'

import { webCustomData } from '../hooks/clipboard'
import { parseBlocks } from '../hooks/markdown'
import { copyCode, copyTable } from '../hooks/slack'

const tableOf = (text: string) => {
  const [block] = parseBlocks(text)
  if (block?.kind !== 'table') throw new Error('not a table')

  return block
}
const cell = (...elements: object[]) => ({ type: 'rich_text', elements: [{ type: 'rich_text_section', elements }] })

test('コードは Slack のコードブロックにする', () => {
  const { plain, html, blocks } = copyCode('a <b>\n\n  c')
  expect(plain).toBe('a <b>\n\n  c')
  expect(html).toBe('<pre>a &lt;b&gt;\n\n  c</pre>')
  expect(JSON.parse(blocks)).toEqual([
    { type: 'rich_text', elements: [{ type: 'rich_text_preformatted', elements: [{ type: 'text', text: 'a <b>\n\n  c' }] }] },
  ])
  expect(parseBlocks('```ts\nconst a = 1')).toEqual([{ kind: 'raw', text: '```ts\nconst a = 1' }])
})

test('表は寄せ方と装飾を保った Slack の表にする', () => {
  const text = '| 名前 | 値 | 備考 |\n|---|---:|:---:|\n| **a** | `1` | [x](https://example.com) |\n| [b](src/b.ts) | | 2 |'
  const { plain, html, blocks } = copyTable(tableOf(text))
  expect(plain).toBe(text)
  expect(html).toContain('<tr><th>名前</th><th>値</th><th>備考</th></tr><tr><td>a</td><td>1</td>')
  expect(JSON.parse(blocks)).toEqual([
    {
      type: 'table',
      column_settings: ['left', 'right', 'center'].map(align => ({ align, is_wrapped: true })),
      rows: [
        ['名前', '値', '備考'].map(t => cell({ type: 'text', text: t, style: { bold: true } })),
        [
          cell({ type: 'text', text: 'a', style: { bold: true } }),
          cell({ type: 'text', text: '1', style: { code: true } }),
          cell({ type: 'link', url: 'https://example.com', text: 'x' }),
        ],
        [
          cell({ type: 'text', text: 'b' }, { type: 'text', text: ' (src/b.ts)' }),
          cell({ type: 'text', text: ' ' }),
          cell({ type: 'text', text: '2' }),
        ],
      ],
    },
  ])
})

test('Slack の上限を超える表はコードブロックにする', () => {
  const text = '| a |\n|---|\n' + '| b |\n'.repeat(100).trimEnd()
  expect(JSON.parse(copyTable(tableOf(text)).blocks)[0].elements[0].type).toBe('rich_text_preformatted')
})

test('Chromium の形式に詰める', () => {
  // 長さ20、件数1、'a' と 'bc'
  expect(webCustomData('a', 'bc')).toBe('FAAAAAEAAAABAAAAYQAAAAIAAABiAGMA')
})
