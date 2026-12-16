import { expect, test } from 'claude-code/testing'

import { columnWidths, parseBlocks, parseInline, plainText, runsOf, splitRow, widthOf, wrapRuns } from '../hooks/markdown'

test('見出し、段落、リスト、表、コードブロックに分ける', () => {
  const text = ['前置き', '続き', '', '## 見出し', '- a', '  - b', '1. c', '', '| x | y |', '|---|---|', '| 1 | 2 |', '', '```ts', '# not heading', '```'].join('\n')
  expect(parseBlocks(text)).toEqual([
    { kind: 'paragraph', text: '前置き\n続き' },
    { kind: 'heading', level: 2, text: '見出し' },
    {
      kind: 'list',
      items: [
        { depth: 0, marker: '•', text: 'a' },
        { depth: 1, marker: '•', text: 'b' },
        { depth: 0, marker: '1.', text: 'c' },
      ],
    },
    { kind: 'table', text: '| x | y |\n|---|---|\n| 1 | 2 |', aligns: ['left', 'left'], header: ['x', 'y'], rows: [['1', '2']] },
    { kind: 'fence', text: '```ts\n# not heading\n```', source: '# not heading' },
  ])
})

test('引用と、コードブロックを含むリストは元の文字列のまま残す', () => {
  const list = '- a\n\n  ```sh\n  ls\n\n  pwd\n  ```\n- b'
  expect(parseBlocks('> 引用\n\n' + list + '\n\n後ろ')).toEqual([
    { kind: 'raw', text: '> 引用' },
    { kind: 'raw', text: list },
    { kind: 'paragraph', text: '後ろ' },
  ])
})

test('太字、コード、リンクを分け、識別子の _ は強調にしない', () => {
  expect(parseInline('**「太字」**です')).toEqual([
    { kind: 'bold', children: [{ kind: 'text', text: '「太字」' }] },
    { kind: 'text', text: 'です' },
  ])
  expect(parseInline('snake_case_name と 2 * 3 * 4')).toEqual([{ kind: 'text', text: 'snake_case_name と 2 * 3 * 4' }])
  expect(parseInline('`**x**`')).toEqual([{ kind: 'code', text: '**x**' }])
  expect(parseInline('***a***')).toEqual([
    { kind: 'bold', children: [{ kind: 'italic', children: [{ kind: 'text', text: 'a' }] }] },
  ])
  expect(parseInline('https://example.com/a。次')[0]).toEqual({
    kind: 'link',
    href: 'https://example.com/a',
    children: [{ kind: 'text', text: 'https://example.com/a' }],
  })
  expect(plainText(parseInline('[a](src/a.ts)'))).toBe('a (src/a.ts)')
})

test('リンクを分けたまま、幅に合わせて折り返す', () => {
  const runs = runsOf(parseInline('**ab** cd [リンク](https://example.com)、次'))
  expect(wrapRuns(runs, 10)).toEqual([
    [{ bold: true, text: 'ab' }, { text: ' cd ' }, { href: 'https://example.com', text: 'リン' }],
    [{ href: 'https://example.com', text: 'ク' }, { text: '、次' }],
  ])
  expect(wrapRuns([{ text: 'あ　い' }], 10)).toEqual([[{ text: 'あ　い' }]])
  expect(wrapRuns([{ text: 'abcdefg hi\nj' }], 4).map(line => line.map(r => r.text).join(''))).toEqual(['abcd', 'efg ', 'hi', 'j'])
})

test('表のセルと列幅', () => {
  expect(splitRow('| a \\| b | `x|y` | |')).toEqual(['a | b', '`x|y`', ''])
  expect(widthOf('パスab')).toBe(6)
  expect(columnWidths([['パス', 'b'], ['a', 'x'.repeat(50)]], 30)).toEqual([4, 26])
})
