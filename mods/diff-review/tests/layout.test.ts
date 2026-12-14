import { expect, test } from 'claude-code/testing'

import { parseUnifiedDiff } from '../hooks/diff'
import { EDITOR_ROWS, countRows, fileItems, makeLayout, moveBy, positionAt, sliceStart, topOf, windowItems } from '../hooks/layout'
import type { DiffItem, LayoutOptions } from '../hooks/layout'

const [FILE] = parseUnifiedDiff(
  ['diff --git a/a.go b/a.go', '--- a/a.go', '+++ b/a.go', '@@ -1,3 +1,3 @@', ' package main', '-var a = 1', '+var a = 2', ' // end'].join('\n'),
)

const OPTIONS: LayoutOptions = { shape: 'split', bodyWidth: 40, commentWidth: 80, expanded: {}, notes: [], target: null, isTinted: true }

const kinds = (items: readonly DiffItem[]) => items.map(item => item.kind)

test('ファイルをヘッダ行から末尾の空行までの行に並べる', () => {
  if (FILE === undefined) throw new Error('no file')
  expect(kinds(fileItems(FILE, OPTIONS))).toEqual(['file', 'hunk', 'split', 'split', 'split', 'blank'])
  // unified は変更のある行を削除と追加の2行に分ける
  expect(kinds(fileItems(FILE, { ...OPTIONS, shape: 'unified' }))).toEqual(['file', 'hunk', 'unified', 'unified', 'unified', 'unified', 'blank'])
  // 幅が狭いと折り返した分だけ行が増え、左右は高い側に揃う
  const narrow = fileItems(FILE, { ...OPTIONS, bodyWidth: 8 })
  expect(kinds(narrow).filter(kind => kind === 'split').length).toBeGreaterThan(3)
  expect(narrow.every(item => item.kind !== 'split' || (item.left !== null && item.right !== null))).toBe(true)
})

test('色を付けても付けなくても行数は変わらない', () => {
  if (FILE === undefined) throw new Error('no file')
  for (const bodyWidth of [8, 12, 40]) {
    expect(countRows(fileItems(FILE, { ...OPTIONS, bodyWidth, isTinted: false }))).toBe(countRows(fileItems(FILE, { ...OPTIONS, bodyWidth })))
  }
})

test('コメントと入力欄を、範囲の最終行の下に入れる', () => {
  if (FILE === undefined) throw new Error('no file')
  const items = fileItems(FILE, {
    ...OPTIONS,
    notes: [{ id: 'n', path: 'a.go', side: 'R', start: 1, end: 2, body: '長いコメント'.repeat(20) }],
    target: { path: 'a.go', side: 'L', start: 3, end: 3, isEditing: true },
  })
  const comments = items.filter(item => item.kind === 'comment')
  expect(comments.length).toBeGreaterThan(1)
  expect(kinds(items).slice(0, 4)).toEqual(['file', 'hunk', 'split', 'split'])
  expect(items[4]?.kind).toBe('comment')
  expect(kinds(items).slice(-2)).toEqual(['editor', 'blank'])
  expect(countRows(items)).toBe(items.length - 1 + EDITOR_ROWS)
  // ほかのファイルのコメントと選択は入れない
  const other = fileItems(FILE, {
    ...OPTIONS,
    notes: [{ id: 'n', path: 'b.go', side: 'R', start: 1, end: 2, body: 'x' }],
    target: { path: 'b.go', side: 'L', start: 3, end: 3, isEditing: true },
  })
  expect(kinds(other)).toEqual(['file', 'hunk', 'split', 'split', 'split', 'blank'])
})

test('位置を全体の行に直し、行から位置へ戻す', () => {
  const layout = makeLayout(['a', 'b', 'c'], [5, 3, 4])
  expect(layout.total).toBe(12)
  expect(topOf(layout, { path: 'b', offset: 2 })).toBe(7)
  // 行数が減ったファイルはその最終行、なくなったファイルは先頭
  expect(topOf(layout, { path: 'b', offset: 9 })).toBe(7)
  expect(topOf(layout, { path: 'x', offset: 2 })).toBe(0)
  expect(positionAt(layout, 0)).toEqual({ path: 'a', offset: 0 })
  expect(positionAt(layout, 5)).toEqual({ path: 'b', offset: 0 })
  expect(positionAt(layout, 11)).toEqual({ path: 'c', offset: 3 })
  expect(positionAt(layout, 99)).toEqual({ path: 'c', offset: 3 })
  expect(positionAt(makeLayout([], []), 0)).toEqual({ path: null, offset: 0 })
})

test('窓を動かせる範囲で動かし、端では null を返す', () => {
  const layout = makeLayout(['a', 'b', 'c'], [5, 3, 4])
  expect(moveBy(layout, { path: 'a', offset: 0 }, 6, 4)).toEqual({ path: 'b', offset: 1 })
  expect(moveBy(layout, { path: 'a', offset: 0 }, -1, 4)).toBeNull()
  // 下へは最後の行が窓の下端に来るところまで
  expect(moveBy(layout, { path: 'a', offset: 0 }, 99, 4)).toEqual({ path: 'c', offset: 0 })
  expect(moveBy(layout, { path: 'c', offset: 0 }, 1, 4)).toBeNull()
  // ファイルを選んでそれより下にいるときは、下へは動かず上へは戻れる
  expect(moveBy(layout, { path: 'c', offset: 2 }, 1, 4)).toBeNull()
  expect(moveBy(layout, { path: 'c', offset: 2 }, -3, 4)).toEqual({ path: 'b', offset: 2 })
  // 全体が窓に収まるなら動かない
  expect(moveBy(layout, { path: 'a', offset: 0 }, 1, 20)).toBeNull()
})

test('窓に入る行だけを、要るファイルだけ組み立てて集める', () => {
  const layout = makeLayout(['a', 'b', 'c'], [3, 3, 3])
  const built: number[] = []
  const build = (index: number): DiffItem[] => {
    built.push(index)
    return ['x', 'y', 'z'].map(text => ({ kind: 'info', text: `${layout.paths[index]}${text}` }))
  }
  const texts = (top: number, rows: number) =>
    windowItems(layout, top, rows, build).map(({ path, item }) => (item.kind === 'info' ? `${path}:${item.text}` : ''))
  expect(texts(4, 3)).toEqual(['b:by', 'b:bz', 'c:cx'])
  expect(built).toEqual([1, 2])
  expect(texts(0, 2)).toEqual(['a:ax', 'a:ay'])
  expect(texts(8, 5)).toEqual(['c:cz'])
  // 入力欄は EDITOR_ROWS 行と数え、窓からはみ出すなら入れない
  const tall = makeLayout(['a'], [2 + EDITOR_ROWS])
  const items: DiffItem[] = [{ kind: 'blank' }, { kind: 'editor' }, { kind: 'blank' }]
  expect(windowItems(tall, 0, 1 + EDITOR_ROWS, () => items).map(({ item }) => item.kind)).toEqual(['blank', 'editor'])
  expect(windowItems(tall, 0, 3, () => items).map(({ item }) => item.kind)).toEqual(['blank'])
})

test('サイドバーは見ているファイルの前後を出す', () => {
  expect(sliceStart(5, 10, 3)).toBe(0)
  expect(sliceStart(30, 10, 0)).toBe(0)
  expect(sliceStart(30, 10, 15)).toBe(10)
  expect(sliceStart(30, 10, 29)).toBe(20)
  expect(sliceStart(30, 10, -1)).toBe(0)
})
