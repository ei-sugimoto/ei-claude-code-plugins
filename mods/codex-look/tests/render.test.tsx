import { expect, mock, test } from 'claude-code/testing'

const SITE = { plugin: 'codex-look', requestId: 'm1' } as const

test('返答の見出し、太字、コード、表に色を付ける', async $ => {
  const ui = await $.ui.mount({
    ...SITE,
    component: 'AssistantMessage',
    surface: 'terminal',
    props: {
      text: '## 見出し\n\n- **太字** と `code` と [link](https://example.com)\n\n| パス | 役割 |\n|---|---|\n| `a/` | 説明 |\n\n> 引用',
      isFirstOfReply: true,
    },
  })
  expect(await ui.find({ type: 'Text', text: '## 見出し' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '太字' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'code' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '──────  ──────' })).toBeDefined()
  expect((await ui.find({ type: 'Markdown' }))?.text).toBe('> 引用')
  await ui.unmount()
})

test('デスクトップと作業レポートではエンジンの描画に任せる', async ($, on) => {
  let passed = 0
  on('ui.render', ($, e) => {
    passed++
    const { Text } = $.ui.resolve(e)

    return <Text>engine</Text>
  })
  for (const [surface, text] of [['desktop', '**a**'], ['terminal', '## 作業レポート\n\na']] as const) {
    const ui = await $.ui.mount({ ...SITE, component: 'AssistantMessage', surface, props: { text, isFirstOfReply: true } })
    expect(await ui.find({ type: 'Text', text: 'engine' })).toBeDefined()
    await ui.unmount()
  }
  expect(passed).toBe(2)
})

test('コードブロックと表にボタンを1つずつ出し、書式ごとコピーする', async ($, on) => {
  const clock = mock.clock(on)
  const toasts: string[] = []
  on('ui.toast', ($, e, next) => {
    toasts.push(e.text ?? '')

    return next(e)
  })
  const written: { plain: string; html: string }[] = []
  const copied: string[] = []
  let exitCode = 0
  let isCopied = true
  on('process.run', ($, e) => {
    written.push(JSON.parse(e.init?.stdin ?? '{}'))

    return { value: { exitCode, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('ui.copy', ($, e) => {
    copied.push(e.text)

    return { value: isCopied ? { isCopied } : { isCopied, reason: 'no-clipboard' } }
  })
  const props = { text: '```ts\nconst a = 1\n```\n\n| a | b |\n|---|---|\n| `1` | 2 |', isFirstOfReply: true }
  const site = { ...SITE, component: 'AssistantMessage', surface: 'terminal', props } as const
  const ui = await $.ui.mount({ ...site, viewport: { columns: 100, rows: 40, isFullscreen: true } })
  expect(await ui.findAll({ type: 'Button' })).toHaveLength(2)
  await ui.press({ key: 'copy:0' })
  expect((await ui.find({ key: 'copy:0' }))?.text).toBe('✓ コピー')
  expect((await ui.find({ key: 'copy:1' }))?.text).toBe('コピー')
  await clock.advance(2000)
  expect((await ui.find({ key: 'copy:0' }))?.text).toBe('コピー')
  await ui.press({ key: 'copy:1' })
  expect(written.map(w => w.html)).toEqual(['<pre>const a = 1</pre>', '<table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2</td></tr></table>'])
  expect(copied).toEqual([])
  exitCode = 1
  await ui.press({ key: 'copy:0' })
  expect(copied).toEqual(['const a = 1'])
  expect((await ui.find({ key: 'copy:0' }))?.text).toBe('✓ 文字だけ')
  isCopied = false
  await ui.press({ key: 'copy:0' })
  expect((await ui.find({ key: 'copy:0' }))?.text).toBe('✗ 失敗')
  expect(toasts).toEqual([])
  await ui.unmount()

  const inline = await $.ui.mount({ ...site, viewport: { columns: 100, rows: 40, isFullscreen: false } })
  expect(await inline.findAll({ type: 'Button' })).toHaveLength(0)
  await inline.unmount()
})

test('段落とリストのリンクは Link で描き、URL をコピーするボタンを付ける', async ($, on) => {
  const clock = mock.clock(on)
  const ran: (readonly string[])[] = []
  on('process.run', ($, e) => {
    ran.push(e.argv)

    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  const copied: string[] = []
  on('ui.copy', ($, e) => {
    copied.push(e.text)

    return { value: { isCopied: true } }
  })
  const text = '[a](https://example.com/a) と **[b](https://example.com/b)** と [a](https://example.com/a)\n\n- なし\n- [c](https://example.com/c)\n- [d](src/d.ts)'
  const props = { text, isFirstOfReply: true }
  const site = { ...SITE, component: 'AssistantMessage', surface: 'terminal', props } as const
  const hrefs = ['a', 'b', 'a', 'c'].map(p => 'https://example.com/' + p)
  const ui = await $.ui.mount({ ...site, viewport: { columns: 100, rows: 40, isFullscreen: true } })
  expect((await ui.findAll({ type: 'Link' })).map(l => l.props.href)).toEqual(hrefs)
  const buttons = await ui.findAll({ type: 'Button' })
  expect(buttons.map(b => b.key)).toEqual(['0:0:0', '0:0:2', '0:0:4', '1:1:0:0'].map(id => 'link:' + id))
  // URL は本体がリンクに重ねて出すので、ボタンには書かない
  expect(buttons.map(b => b.text)).toEqual(hrefs.map(() => 'コピー'))
  await ui.press({ key: 'link:0:0:2' })
  expect(copied).toEqual(['https://example.com/b'])
  // 開くのはターミナルに任せ、mod からは何も実行しない
  expect(ran).toEqual([])
  expect((await ui.find({ key: 'link:0:0:2' }))?.text).toBe('✓ コピー')
  await clock.advance(2000)
  expect((await ui.find({ key: 'link:0:0:2' }))?.text).toBe('コピー')
  await ui.unmount()

  const inline = await $.ui.mount({ ...site, viewport: { columns: 100, rows: 40, isFullscreen: false } })
  expect((await inline.findAll({ type: 'Link' })).map(l => l.props.href)).toEqual(hrefs)
  expect(await inline.findAll({ type: 'Button' })).toHaveLength(0)
  await inline.unmount()
})

test('自分の発言を帯で描く', async $ => {
  const ui = await $.ui.mount({
    ...SITE,
    component: 'UserMessage',
    surface: 'terminal',
    props: { text: 'なにをするものか', origin: { kind: 'composer' }, isExpanded: false },
  })
  expect(await ui.find({ type: 'Text', text: 'なにをするものか' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '›' })).toBeDefined()
  await ui.unmount()
})
