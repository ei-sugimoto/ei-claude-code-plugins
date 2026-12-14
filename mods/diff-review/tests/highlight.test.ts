import { expect, test } from 'claude-code/testing'

import { parseUnifiedDiff, toUnified } from '../hooks/diff'
import { highlightRows, highlightUnified, languageOf, newCarry, tokenize, wrapSpans } from '../hooks/highlight'
import type { Span } from '../hooks/highlight'

// 読みやすいよう、空白だけの区切りを除いて [種類, 文字] の組にする
const kinds = (spans: readonly Span[]) => spans.filter(s => s.text.trim() !== '').map(s => [s.kind, s.text.trim()])

const text = (spans: readonly Span[]) => spans.map(s => s.text).join('')

test('拡張子とファイル名から言語を決める', () => {
  expect(languageOf('cmd/main.go')).not.toBeNull()
  expect(languageOf('infra/main.tf')).toBe(languageOf('env/prod.tfvars'))
  expect(languageOf('docker/Dockerfile')).toBe(languageOf('Dockerfile.dev'))
  expect(languageOf('src/a.TS')).toBe(languageOf('src/a.tsx'))
  expect(languageOf('LICENSE')).toBeNull()
  expect(languageOf('.gitignore')).toBeNull()
  expect(languageOf('data.bin')).toBeNull()
})

test('知らない言語は色を付けず1つの区切りで返す', () => {
  expect(tokenize('func main() {}', null).spans).toEqual([{ kind: 'plain', text: 'func main() {}' }])
})

test('Go の行を字句に分ける', () => {
  const go = languageOf('a.go')
  expect(kinds(tokenize('func Add(a int, b string) error { // 足す', go).spans)).toEqual([
    ['keyword', 'func'],
    ['function', 'Add'],
    ['plain', '(a'],
    ['type', 'int'],
    ['plain', ', b'],
    ['type', 'string'],
    ['plain', ')'],
    ['type', 'error'],
    ['plain', '{'],
    ['comment', '// 足す'],
  ])
  expect(kinds(tokenize('  return fmt.Sprintf("%d // x", 0x1F), nil', go).spans)).toEqual([
    ['keyword', 'return'],
    ['plain', 'fmt.'],
    ['function', 'Sprintf'],
    ['plain', '('],
    ['string', '"%d // x"'],
    ['plain', ','],
    ['number', '0x1F'],
    ['plain', '),'],
    ['constant', 'nil'],
  ])
  // 分けても元の文字は1文字も変わらない
  const line = '\tif err != nil { return "a\\"b", 1.5e3 }'
  expect(text(tokenize(line, go).spans)).toBe(line)
})

test('Terraform の行を字句に分ける', () => {
  const tf = languageOf('main.tf')
  expect(kinds(tokenize('resource "aws_s3_bucket" "logs" {', tf).spans)).toEqual([
    ['keyword', 'resource'],
    // 同じ種類が続くときは、間の空白ごと1つの区切りにまとめる
    ['string', '"aws_s3_bucket" "logs"'],
    ['plain', '{'],
  ])
  expect(kinds(tokenize('  instance-count = length(var.zones) # 数', tf).spans)).toEqual([
    ['property', 'instance-count'],
    ['plain', '='],
    ['function', 'length'],
    ['plain', '(var.zones)'],
    ['comment', '# 数'],
  ])
  // 比較の "==" はキーにしない。色コードの "#" はコメントにしない
  expect(kinds(tokenize('  enabled = a == true', tf).spans)).toEqual([
    ['property', 'enabled'],
    ['plain', '= a =='],
    ['constant', 'true'],
  ])
  expect(kinds(tokenize('  color = "#fff"', tf).spans)).toEqual([
    ['property', 'color'],
    ['plain', '='],
    ['string', '"#fff"'],
  ])
})

test('JSON と YAML はキーと値を塗り分ける', () => {
  expect(kinds(tokenize('  "name": "x", "n": 12, "ok": true', languageOf('a.json')).spans)).toEqual([
    ['property', '"name"'],
    ['plain', ':'],
    ['string', '"x"'],
    ['plain', ','],
    ['property', '"n"'],
    ['plain', ':'],
    ['number', '12'],
    ['plain', ','],
    ['property', '"ok"'],
    ['plain', ':'],
    ['constant', 'true'],
  ])
  expect(kinds(tokenize("  - image: golang:1.22 # don't", languageOf('a.yml')).spans)).toEqual([
    ['plain', '-'],
    ['property', 'image'],
    ['plain', ': golang:'],
    ['number', '1.22'],
    ['comment', "# don't"],
  ])
  // 文中の一重引用符は文字列にしない
  expect(kinds(tokenize("msg: don't stop", languageOf('a.yaml')).spans)).toEqual([
    ['property', 'msg'],
    ['plain', ": don't stop"],
  ])
})

test('Markdown は見出しとインラインコードを塗る', () => {
  const md = languageOf('README.md')
  expect(tokenize('## 使い方', md).spans).toEqual([{ kind: 'keyword', text: '## 使い方' }])
  expect(kinds(tokenize('- `go test` を実行する', md).spans)).toEqual([
    ['keyword', '-'],
    ['string', '`go test`'],
    ['plain', 'を実行する'],
  ])
})

test('ブロックコメントと複数行の文字列を次の行へ引き継ぐ', () => {
  const go = languageOf('a.go')
  const first = tokenize('x := 1 /* 始まり', go)
  expect(first.state).toEqual({ close: '*/', kind: 'comment' })
  const middle = tokenize('func ここはコメント', go, first.state)
  expect(middle.spans).toEqual([{ kind: 'comment', text: 'func ここはコメント' }])
  const last = tokenize('終わり */ return', go, middle.state)
  expect(last.state).toBeNull()
  expect(kinds(last.spans)).toEqual([
    ['comment', '終わり */'],
    ['keyword', 'return'],
  ])
  const raw = tokenize('q := `SELECT', go)
  expect(raw.state).toEqual({ close: '`', kind: 'string' })
})

test('変更前と変更後で別々に状態を引き継ぐ', () => {
  const [file] = parseUnifiedDiff(
    ['diff --git a/a.go b/a.go', '--- a/a.go', '+++ b/a.go', '@@ -1,3 +1,3 @@', '-/* old', '+var a = 1', ' return', ' */'].join('\n'),
  )
  const rows = file?.hunks[0]?.rows ?? []
  const go = languageOf('a.go')
  const split = highlightRows(rows, go, newCarry())
  // 変更前の側はコメントの中、変更後の側はコードとして読む
  expect(split[1]?.left).toEqual([{ kind: 'comment', text: 'return' }])
  expect(split[1]?.right).toEqual([{ kind: 'keyword', text: 'return' }])

  const carry = newCarry()
  const unified = highlightUnified(toUnified({ header: '', rows }), go, carry)
  expect(unified[0]).toEqual([{ kind: 'comment', text: '/* old' }])
  expect(unified[2]).toEqual([{ kind: 'keyword', text: 'return' }])
  expect(carry).toEqual({ old: null, new: null })
})

test('字句の区切りを保ったまま表示幅で折り返す', () => {
  const spans = tokenize('return "あいう"', languageOf('a.go')).spans
  const lines = wrapSpans(spans, 10)
  expect(lines.map(text)).toEqual(['return "あ', 'いう"     '])
  // 行末を埋める空白は前の区切りにつなげる
  expect(lines[1]).toEqual([{ kind: 'string', text: 'いう"     ' }])
  expect(wrapSpans([], 4).map(text)).toEqual(['    '])
  expect(wrapSpans(spans, 0)).toEqual([[]])
})
