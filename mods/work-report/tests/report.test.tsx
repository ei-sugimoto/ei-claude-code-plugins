import { expect, mock, test } from 'claude-code/testing'

const PANE = {
  plugin: 'work-report',
  component: 'Pane',
  requestId: 'work-report',
  props: {
    title: 'work report',
    isFocused: false,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const RUN = {
  command: 'work-report',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 200 },
} as const

const REPORT = ['## 作業レポート', '', '### 指示', 'テストの依頼', '', '### 出力要約', '終わりました'].join('\n')

test('実行するとペインを開き、ターンが終わるとレポートをペインに出す', async ($, on) => {
  mock.store(on)
  const opened: string[] = []
  on('ui.open', (_, e) => {
    opened.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('turn.complete', (_, e) => ({ text: e.answer }))

  const ran = await $.command.run({ ...RUN, args: '' })
  expect(ran.text).toBe('作業レポートの出力を依頼しました。')
  expect(opened).toEqual(['work-report'])

  const waiting = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await waiting.find({ type: 'Text', text: /作成しています/ })).toBeDefined()
  await waiting.unmount()

  await $.turn.complete({
    answer: `確認しました。\n\n${REPORT}\n`,
    durationMs: 1,
    isAborted: false,
    turnId: 't1',
    reason: 'answer',
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const drawn = await ui.find({ type: 'Markdown' })
  expect(drawn?.text).toBe(REPORT)
  expect(await ui.find({ type: 'Text', text: /作成しています/ })).toBeUndefined()
  await ui.unmount()
})

test('依頼していないターンのレポートはペインに入れない', async ($, on) => {
  mock.store(on)
  on('turn.complete', (_, e) => ({ text: e.answer }))

  await $.turn.complete({ answer: REPORT, durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /まだ作業レポートがありません/ })).toBeDefined()
  await ui.unmount()
})

test('会話の側ではレポートの本文を案内の1行に畳む', async ($, on) => {
  const texts: string[] = []
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    if (e.component === 'AssistantMessage') texts.push(e.props.text)

    return <Text>engine</Text>
  })

  const MESSAGE = { plugin: 'work-report', component: 'AssistantMessage', surface: 'terminal' } as const

  const folded = await $.ui.mount({
    ...MESSAGE,
    requestId: 'm1',
    props: { text: `前置きです。\n\n${REPORT}`, isFirstOfReply: true },
  })
  await folded.unmount()
  const plain = await $.ui.mount({
    ...MESSAGE,
    requestId: 'm2',
    props: { text: 'ふつうの回答です。', isFirstOfReply: true },
  })
  await plain.unmount()

  expect(texts[0]?.startsWith('前置きです。\n\n*作業レポートは work report ペインに表示しています')).toBe(true)
  expect(texts[0]?.includes('### 指示')).toBe(false)
  expect(texts[1]).toBe('ふつうの回答です。')
})
