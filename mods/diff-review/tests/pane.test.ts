import { expect, mock, test } from 'claude-code/testing'

const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,2 +1,2 @@',
  ' const a = 1',
  '-const b = 2',
  '+const b = 3',
  'diff --git a/docs/b.md b/docs/b.md',
  '--- a/docs/b.md',
  '+++ b/docs/b.md',
  '@@ -1 +1 @@',
  '-old note',
  '+new note',
].join('\n')

const PANE = {
  plugin: 'diff-review',
  component: 'Pane',
  requestId: 'diff-review',
  props: {
    title: 'diff review',
    isFocused: true,
    bodyColumns: 100,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false })
const ng = () => ({ exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false })

// テストの hook はエンジン役なので、git の応答をここで返す
const fakeGit = (argv: readonly string[]) => {
  const args = argv.slice(1).join(' ')
  if (args === 'rev-parse --show-toplevel') return ok('/repo\n')
  if (args.startsWith('symbolic-ref')) return ok('origin/main\n')
  if (args === 'rev-parse --verify --quiet origin/main') return ok('abc\n')
  if (args === 'merge-base HEAD origin/main') return ok('abc1234def\n')
  if (args.startsWith('diff ')) return ok(DIFF)
  if (args.startsWith('ls-files')) return ok('')
  return ng()
}

test('差分を左右に描き、コメントを足してプロンプトへ渡す', async ($, on) => {
  mock.store(on)
  on('process.run', (_, e) => ({ value: fakeGit(e.argv) }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const filled: string[] = []
  on('prompt.fill', (_, e) => {
    filled.push(e.text)
    return { isFilled: true }
  })

  await $.command.run({
    command: 'diff-review',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect(await ui.find({ type: 'Text', text: /merge-base abc1234/ })).toBeDefined()
    // 左のサイドバーにディレクトリとファイルが並び、押したファイルの差分が右に出る
    expect(await ui.find({ key: 'dir-docs' })).toBeDefined()
    await ui.press({ key: 'file-docs/b.md' })
    expect(await ui.find({ type: 'Text', text: /new note/ })).toBeDefined()
    await ui.press({ key: 'dir-docs' })
    expect(await ui.find({ key: 'file-docs/b.md' })).toBeUndefined()
    await ui.press({ key: 'dir-docs' })
    await ui.press({ key: 'file-src/a.ts' })
    expect(await ui.find({ type: 'Text', text: /const b = 2/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /const b = 3/ })).toBeDefined()

    // 1回目のクリックは起点だけで入力欄は開かず、選択解除で消せる
    await ui.press({ key: 'ln-R-1:src/a.ts' })
    expect(await ui.find({ key: 'inline-comment' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /src\/a.ts:R1 を起点に選択中/ })).toBeDefined()
    await ui.press({ key: 'anchor-cancel' })
    expect(await ui.find({ type: 'Text', text: /src\/a.ts:R1 を起点に選択中/ })).toBeUndefined()

    // 同じ行を2回押すと、その1行で入力欄が開く
    await ui.press({ key: 'ln-L-2:src/a.ts' })
    await ui.press({ key: 'ln-L-2:src/a.ts' })
    expect(await ui.find({ type: 'Text', text: /src\/a.ts:2 \(変更前\) にコメント/ })).toBeDefined()

    // 入力欄が開いているときに押すと起点を置き直し、別の行を押すと範囲で開く
    await ui.press({ key: 'ln-R-1:src/a.ts' })
    expect(await ui.find({ key: 'inline-comment' })).toBeUndefined()
    await ui.press({ key: 'ln-R-2:src/a.ts' })
    expect(await ui.find({ type: 'Text', text: /src\/a.ts:1-2 \(変更後\) にコメント/ })).toBeDefined()
    // 選択中の2行だけ背景色が付く
    const lit = (await ui.findAll({ type: 'Text' })).filter(t => t.props.backgroundColor === '#302714' && /const/.test(t.text ?? ''))
    expect(lit.map(t => t.text?.trim())).toEqual(['const a = 1', '+const b = 3'])
    await ui.input({ key: 'inline-comment', text: '3 ではなく 2 のはず' })
    expect(await ui.find({ key: 'inline-comment' })).toBeUndefined()
    expect(await ui.find({ type: 'Text', text: /R1-2: 3 ではなく 2 のはず/ })).toBeDefined()

    // 行指定の入力欄からも足せる
    await ui.input({ key: 'comment', text: 'L2 元の値の意図は?' })
    expect(await ui.find({ type: 'Text', text: /L2: 元の値の意図は\?/ })).toBeDefined()
    expect(await ui.find({ key: 'send' })).toEqual(expect.objectContaining({ props: expect.objectContaining({ label: 's: Claude に渡す (2)' }) }))

    // unified に切り替えると左右の列がなくなり、変更前と変更後の行番号が1行に並ぶ
    await ui.press({ key: 'view-unified' })
    expect(await ui.find({ type: 'Text', text: /^変更後$/ })).toBeUndefined()
    expect(await ui.find({ key: 'ln-L-2:src/a.ts' })).toBeDefined()
    expect(await ui.find({ key: 'ln-R-2:src/a.ts' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /R1-2: 3 ではなく 2 のはず/ })).toBeDefined()
    await ui.press({ key: 'view-split' })
    expect(await ui.find({ type: 'Text', text: /^変更後$/ })).toBeDefined()

    await ui.press({ key: 'send' })
    expect(filled.at(-1)).toContain('- src/a.ts:1-2: 3 ではなく 2 のはず')
    expect(filled.at(-1)).toContain('- src/a.ts:2 (変更前): 元の値の意図は?')
    expect(await ui.find({ type: 'Text', text: /R1-2: 3 ではなく/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('狭いペインではプルダウンでファイルを選ぶ', async ($, on) => {
  on('process.run', (_, e) => ({ value: fakeGit(e.argv) }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({
    command: 'diff-review',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, bodyColumns: 70 } })
  expect(await ui.find({ key: 'dir-src' })).toBeUndefined()
  expect(await ui.find({ key: 'file' })).toBeDefined()
  await ui.unmount()
})

test('mobile では案内だけを出す', async $ => {
  const ui = await $.ui.mount({ ...PANE, surface: 'mobile' })
  expect(await ui.find({ type: 'Text', text: /端末かデスクトップ/ })).toBeDefined()
  await ui.unmount()
})

const GENERATED_DIFF = [
  DIFF,
  'diff --git a/go.sum b/go.sum',
  '--- a/go.sum',
  '+++ b/go.sum',
  '@@ -1 +1 @@',
  '-a v1',
  '+a v2',
  'diff --git a/db/query.go b/db/query.go',
  '--- /dev/null',
  '+++ b/db/query.go',
  '@@ -0,0 +1,2 @@',
  '+// Code generated by sqlc. DO NOT EDIT.',
  '+package db',
  'diff --git a/api/schema.ts b/api/schema.ts',
  '--- a/api/schema.ts',
  '+++ b/api/schema.ts',
  '@@ -5 +5 @@',
  '-x',
  '+y',
].join('\n')

test('自動生成ファイルは既定で隠し、g で表示を切り替える', async ($, on) => {
  on('process.run', (_, e) => {
    const args = e.argv.slice(1).join(' ')
    if (args.startsWith('diff ')) return { value: ok(GENERATED_DIFF) }
    if (args.startsWith('check-attr')) {
      return { value: ok(['api/schema.ts', 'linguist-generated', 'true', 'src/a.ts', 'linguist-generated', 'unspecified', ''].join('\u0000')) }
    }
    return { value: fakeGit(e.argv) }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({
    command: 'diff-review',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'file-src/a.ts' })).toBeDefined()
  expect(await ui.find({ key: 'file-go.sum' })).toBeUndefined()
  expect(await ui.find({ key: 'file-db/query.go' })).toBeUndefined()
  expect(await ui.find({ key: 'file-api/schema.ts' })).toBeUndefined()
  expect(await ui.find({ key: 'generated' })).toEqual(expect.objectContaining({ props: expect.objectContaining({ label: 'g: 生成ファイルを表示 (3)' }) }))

  await ui.press({ key: 'generated' })
  expect(await ui.find({ key: 'file-go.sum' })).toBeDefined()
  expect(await ui.find({ key: 'file-db/query.go' })).toBeDefined()
  expect(await ui.find({ key: 'file-api/schema.ts' })).toBeDefined()
  await ui.press({ key: 'file-go.sum' })
  expect(await ui.find({ type: 'Text', text: /a v2/ })).toBeDefined()

  await ui.press({ key: 'generated' })
  expect(await ui.find({ key: 'file-go.sum' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /a v2/ })).toBeUndefined()
  await ui.unmount()
})

// 60行のファイルの 30 行目だけを変えた差分
const LONG_SOURCE = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`)
const LONG_DIFF = [
  'diff --git a/long.txt b/long.txt',
  '--- a/long.txt',
  '+++ b/long.txt',
  '@@ -27,7 +27,7 @@',
  ...LONG_SOURCE.slice(26, 29).map(l => ` ${l}`),
  '-old 30',
  '+line 30',
  ...LONG_SOURCE.slice(30, 33).map(l => ` ${l}`),
].join('\n')

test('差分のない行を展開ボタンで開く', async ($, on) => {
  mock.store(on)
  on('process.run', (_, e) => {
    const args = e.argv.slice(1).join(' ')
    if (args.startsWith('diff ')) return { value: ok(LONG_DIFF) }
    return { value: fakeGit(e.argv) }
  })
  on('fs.stat', () => ({ value: { kind: 'file', size: 1000, mtimeMs: 0, isLink: false } }))
  on('fs.read', (_, e) => (e.path === '/repo/long.txt' ? { value: `${LONG_SOURCE.join('\n')}\n` } : { deny: 'ENOENT' }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({
    command: 'diff-review',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  // 開いた行がすべて窓に入る高さにする
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, scroll: { offset: 0, bodyRows: 120 } } })
  const has = async (text: string) => (await ui.findAll({ type: 'Text' })).some(t => t.text?.trim() === text)

  // 先頭の26行は隠れていて、上へ開くボタンだけが出る (前に hunk がないので下へは出ない)
  expect(await has('line 26')).toBe(false)
  expect(await ui.find({ key: 'expand-0-down:long.txt' })).toBeUndefined()
  await ui.press({ key: 'expand-0-up:long.txt' })
  expect(await has('line 26')).toBe(true)
  expect(await has('line 7')).toBe(true)
  expect(await has('line 6')).toBe(false)
  // 残りが EXPAND_STEP 以下になるとまとめて開くボタンだけになり、開き切るとヘッダ行が消える
  expect(await ui.find({ key: 'expand-0-up:long.txt' })).toBeUndefined()
  await ui.press({ key: 'expand-0-all:long.txt' })
  expect(await has('line 1')).toBe(true)
  expect(await ui.find({ type: 'Text', text: /@@ -27,7 \+27,7 @@/ })).toBeUndefined()

  // 末尾の27行は下へ開く
  expect(await ui.find({ key: 'expand-1-up:long.txt' })).toBeUndefined()
  await ui.press({ key: 'expand-1-down:long.txt' })
  expect(await has('line 53')).toBe(true)
  expect(await has('line 54')).toBe(false)
  await ui.press({ key: 'expand-1-all:long.txt' })
  expect(await has('line 60')).toBe(true)

  // 開いた行にもコメントできる
  await ui.press({ key: 'ln-R-3:long.txt' })
  await ui.press({ key: 'ln-R-3:long.txt' })
  expect(await ui.find({ type: 'Text', text: /long.txt:3 \(変更後\) にコメント/ })).toBeDefined()

  // unified でも同じ行が出る
  await ui.press({ key: 'view-unified' })
  expect(await has('line 60')).toBe(true)
  await ui.unmount()
})

test('branch モードで比較元のブランチを選ぶ', async ($, on) => {
  const diffs: string[] = []
  on('process.run', (_, e) => {
    const args = e.argv.slice(1).join(' ')
    if (args.startsWith('for-each-ref')) {
      return { value: ok(['refs/remotes/origin/HEAD', 'refs/remotes/origin/feature/x', 'refs/heads/main', ''].join('\n')) }
    }
    if (args === 'rev-parse --verify --quiet origin/feature/x') return { value: ok('def\n') }
    if (args === 'merge-base HEAD origin/feature/x') return { value: ok('fea7777000\n') }
    if (args.startsWith('diff ')) diffs.push(args)
    return { value: fakeGit(e.argv) }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({
    command: 'diff-review',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const base = await ui.find({ key: 'base' })
  const options = (base?.props.options ?? []) as { value: string }[]
  expect(options.map(o => o.value)).toEqual([':default', 'origin/feature/x', 'main'])
  expect(await ui.find({ type: 'Text', text: /base: origin\/main/ })).toBeDefined()

  await ui.select({ key: 'base', value: 'origin/feature/x' })
  expect(diffs.at(-1)).toContain('fea7777000')
  expect(await ui.find({ type: 'Text', text: /base: origin\/feature\/x \(merge-base fea7777\)/ })).toBeDefined()

  // 既定に戻す
  await ui.select({ key: 'base', value: ':default' })
  expect(diffs.at(-1)).toContain('abc1234def')

  // コマンドでも指定でき、見つからないブランチなら HEAD と比べる
  await $.command.run({
    command: 'diff-review',
    args: 'base origin/nothing',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  expect(await ui.find({ type: 'Text', text: /HEAD \(origin\/nothing が見つからない\)/ })).toBeDefined()
  // uncommitted では比較元を選ばない
  await ui.press({ key: 'mode-uncommitted' })
  expect(await ui.find({ key: 'base' })).toBeUndefined()
  await ui.unmount()
})

test('ブランチが多くても比較元のプルダウンを描く', async ($, on) => {
  const refs = Array.from({ length: 300 }, (_, i) => `refs/heads/topic-${i}`)
  on('process.run', (_, e) => {
    const args = e.argv.slice(1).join(' ')
    if (args.startsWith('for-each-ref')) return { value: ok([...refs, ''].join('\n')) }
    if (args === 'rev-parse --verify --quiet topic-250') return { value: ok('def\n') }
    if (args === 'merge-base HEAD topic-250') return { value: ok('fea7777000\n') }
    return { value: fakeGit(e.argv) }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({
    command: 'diff-review',
    args: 'base topic-250',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const options = ((await ui.find({ key: 'base' }))?.props.options ?? []) as { value: string }[]
  expect(options).toHaveLength(64)
  expect(options.map(o => o.value)).toContain('topic-250')
  expect(await ui.find({ type: 'Text', text: /base: topic-250/ })).toBeDefined()
  await ui.unmount()
})

test('長い行をペイン幅で折り返し、切り詰めない', async ($, on) => {
  mock.store(on)
  const long = `const x = '${'a'.repeat(60)}${'b'.repeat(60)}'`
  const diff = ['diff --git a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1 @@', '-const x = 1', `+${long}`].join('\n')
  on('process.run', (_, e) => {
    if (e.argv.slice(1).join(' ').startsWith('diff ')) return { value: ok(diff) }
    return { value: fakeGit(e.argv) }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({
    command: 'diff-review',
    args: 'split',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    // 行末の b まで、続きの行に分けて出る
    expect(await ui.find({ type: 'Text', text: /bbbb/ })).toBeDefined()
    expect((await ui.findAll({ type: 'Text', text: /│/ })).length).toBeGreaterThan(1)

    await ui.press({ key: 'view-unified' })
    expect(await ui.find({ type: 'Text', text: /bbbb/ })).toBeDefined()

    // 切り詰めに切り替えるボタンはない
    expect(await ui.find({ key: 'wrap' })).toBeUndefined()
    await ui.press({ key: 'view-split' })
    await ui.unmount()
  }
})

test('f でサイドバーを隠し、ファイルはプルダウンで選ぶ', async ($, on) => {
  mock.store(on)
  on('process.run', (_, e) => ({ value: fakeGit(e.argv) }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({
    command: 'diff-review',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'dir-src' })).toBeDefined()
  expect(await ui.find({ key: 'file' })).toBeUndefined()

  await ui.press({ key: 'sidebar' })
  expect(await ui.find({ key: 'dir-src' })).toBeUndefined()
  expect(await ui.find({ key: 'file' })).toBeDefined()

  await ui.press({ key: 'sidebar' })
  expect(await ui.find({ key: 'dir-src' })).toBeDefined()
  await ui.unmount()

  // 狭いペインではもともとサイドバーがないので、切り替えボタンも出さない
  const narrow = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, bodyColumns: 70 } })
  expect(await narrow.find({ key: 'sidebar' })).toBeUndefined()
  await narrow.unmount()
})

test('いつもウィンドウ全体に開き、q で閉じる', async ($, on) => {
  mock.store(on)
  on('process.run', (_, e) => ({ value: fakeGit(e.argv) }))
  const placements: (string | undefined)[] = []
  on('ui.open', (_, e) => {
    placements.push(e.placement)
    return { value: { isPlaced: true } }
  })
  const closed: string[] = []
  on('ui.close', (_, e) => {
    closed.push(e.id)
    return { value: undefined }
  })

  await $.command.run({
    command: 'diff-review',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  expect(placements).toEqual(['full'])

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, placement: 'full' } })
  // 押せるキーはラベルにも出す
  expect(await ui.find({ key: 'close' })).toEqual(expect.objectContaining({ props: expect.objectContaining({ hotkey: 'q', label: 'q: 閉じる' }) }))
  // ウィンドウ全体に開いている間は、全画面に戻すボタンを出さない
  expect(await ui.find({ key: 'full' })).toBeUndefined()
  await ui.press({ key: 'close' })
  await ui.unmount()
  expect(closed).toEqual(['diff-review'])
})

test('会話の横に戻ったペインは m でウィンドウ全体に戻す', async ($, on) => {
  mock.store(on)
  on('process.run', (_, e) => ({ value: fakeGit(e.argv) }))
  const placements: (string | undefined)[] = []
  on('ui.open', (_, e) => {
    placements.push(e.placement)
    return { value: { isPlaced: true } }
  })

  await $.command.run({
    command: 'diff-review',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'full' })).toEqual(expect.objectContaining({ props: expect.objectContaining({ hotkey: 'm', label: 'm: 全画面' }) }))
  await ui.press({ key: 'full' })
  await ui.unmount()
  expect(placements).toEqual(['full', 'full'])
})

test('PR の URL を渡すと gh から取った差分を出す', async ($, on) => {
  mock.store(on)
  // 手元に clone がないときの動きを見る
  on('session.cwd', () => ({ value: '/repo' }))
  on('fs.stat', () => ({ deny: 'ENOENT' }))
  const calls: string[] = []
  on('process.run', (_, e) => {
    const args = e.argv.join(' ')
    calls.push(args)
    if (args === 'gh pr diff https://github.com/o/r/pull/12 --color never') return { value: ok(DIFF) }
    if (args.startsWith('gh pr view https://github.com/o/r/pull/12 ')) {
      return { value: ok(JSON.stringify({ number: 12, title: 'fix b', baseRefName: 'main', headRefName: 'fix-b' })) }
    }
    return { value: fakeGit(e.argv) }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))
  const run = (args: string) =>
    $.command.run({
      command: 'diff-review',
      args,
      origin: { kind: 'composer' },
      presentation: { isFullscreen: true, columns: 200 },
    })

  // PR の URL でないものは開かずに断る
  expect((await run('pr https://github.com/o/r/issues/12'))?.text).toMatch(/PR の指定を読めませんでした/)
  expect(calls).toEqual([])

  await run('pr https://github.com/o/r/pull/12/files')
  // git は呼ばず、gh だけで差分を取る
  expect(calls.every(c => c.startsWith('gh pr '))).toBe(true)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /PR #12 fix b \(main <- fix-b\) https:\/\/github\.com\/o\/r\/pull\/12/ })).toBeDefined()
  expect(await ui.find({ key: 'dir-docs' })).toBeDefined()
  expect(await ui.find({ key: 'mode-pr' })).toEqual(expect.objectContaining({ props: expect.objectContaining({ variant: 'primary' }) }))

  // branch に切り替えたあとも、PR ボタンで同じ PR に戻れる
  await ui.press({ key: 'mode-branch' })
  expect(await ui.find({ type: 'Text', text: /merge-base abc1234/ })).toBeDefined()
  await ui.press({ key: 'mode-pr' })
  expect(await ui.find({ type: 'Text', text: /PR #12/ })).toBeDefined()
  await ui.unmount()

  // owner/repo#番号 でも、pr を省いても、同じ PR を gh に渡す
  for (const args of ['pr o/r#12', 'o/r#12']) {
    calls.length = 0
    await run(args)
    expect(calls).toContain('gh pr diff https://github.com/o/r/pull/12 --color never')
  }
})

test('拡張子に合わせて本文の字句に色を付ける', async ($, on) => {
  mock.store(on)
  const TINT_DIFF = [
    'diff --git a/cmd/main.go b/cmd/main.go',
    '--- a/cmd/main.go',
    '+++ b/cmd/main.go',
    '@@ -1,2 +1,2 @@',
    ' package main',
    '-var n = 1 // old',
    '+var n = "two"',
    'diff --git a/infra/main.tf b/infra/main.tf',
    '--- a/infra/main.tf',
    '+++ b/infra/main.tf',
    '@@ -1 +1 @@',
    '-  count = 1',
    '+  count = 2',
    'diff --git a/notes.txt b/notes.txt',
    '--- a/notes.txt',
    '+++ b/notes.txt',
    '@@ -1 +1 @@',
    '-let n = 1',
    '+let n = 2',
  ].join('\n')
  on('process.run', (_, e) => ({ value: e.argv.slice(1).join(' ').startsWith('diff ') ? ok(TINT_DIFF) : fakeGit(e.argv) }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.command.run({
    command: 'diff-review',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const colored = async (word: string) =>
      (await ui.findAll({ type: 'Text' })).filter(t => t.text.trim() === word).map(t => t.props.color)

    for (const shape of ['view-split', 'view-unified'] as const) {
      await ui.press({ key: shape })
      // 行の文字はそのまま1つの Text として読め、字句だけが入れ子の Text で色を持つ
      expect(await ui.find({ type: 'Text', text: /^\+var n = "two"\s*$/ })).toBeDefined()
      expect(await colored('var')).toEqual(['#ff7b72', '#ff7b72'])
      expect(await colored('"two"')).toEqual(['#a5d6ff'])
      expect(await colored('// old')).toEqual(['#9198a1'])
      expect(await colored('count')).toEqual(['#7ee787', '#7ee787'])
      // 知らない拡張子は色を付けない
      expect(await ui.find({ type: 'Text', text: /^\+let n = 2\s*$/ })).toBeDefined()
      expect(await colored('let')).toEqual([])
    }
    await ui.press({ key: 'view-split' })
    await ui.unmount()
  }
})

// 20 ファイルに 40 行ずつ足した差分。1ファイルでも窓には入りきらない
const MANY_DIFF = Array.from({ length: 20 }, (_, f) => {
  const name = `pkg/f${String(f).padStart(2, '0')}.go`
  return [
    `diff --git a/${name} b/${name}`,
    `--- a/${name}`,
    `+++ b/${name}`,
    '@@ -0,0 +1,40 @@',
    ...Array.from({ length: 40 }, (_, i) => `+func F${f}x${i}() int { return ${i} }`),
  ]
})
  .flat()
  .join('\n')

test('全ファイルを続けて並べ、見えている分だけ描いてスクロールで次のファイルへ進む', async ($, on) => {
  mock.store(on)
  on('process.run', (_, e) => ({ value: e.argv.slice(1).join(' ').startsWith('diff ') ? ok(MANY_DIFF) : fakeGit(e.argv) }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  // 窓が端にあって動けないときだけ、ペイン自体のスクロール (エンジン) に回ってくる
  let passed = 0
  on('ui.scroll', () => {
    passed++
    return {}
  })
  await $.command.run({
    command: 'diff-review',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, bodyColumns: 160 } })
  const has = async (key: string) => (await ui.find({ key })) !== undefined
  const heading = async () => (await ui.findAll({ type: 'Text' })).find(t => /\(\d+\/20\)/.test(t.text))?.text.trim()
  const scroll = (by: number) =>
    $.ui.scroll({ component: 'Pane', requestId: 'diff-review', offset: 0, by, bodyRows: 40, contentRows: 40, origin: { kind: 'person' } })

  for (const shape of ['view-split', 'view-unified'] as const) {
    passed = 0
    await ui.press({ key: shape })
    await ui.press({ key: 'file-pkg/f00.go' })
    // 先頭のファイルの後ろの行と、次のファイルは窓に入らない。描く要素は窓の分だけ
    expect(await heading()).toBe('pkg/f00.go (1/20)')
    expect(await has('ln-R-1:pkg/f00.go')).toBe(true)
    expect(await has('ln-R-35:pkg/f00.go')).toBe(false)
    expect(await has('ln-R-1:pkg/f01.go')).toBe(false)
    expect((await ui.findAll({})).length).toBeLessThan(1500)

    // 下へ送ると、同じ並びの続きとして次のファイルが出てくる
    await scroll(10)
    expect(await has('ln-R-1:pkg/f00.go')).toBe(false)
    expect(await has('ln-R-35:pkg/f00.go')).toBe(true)
    await scroll(10)
    expect(await has('ln-R-40:pkg/f00.go')).toBe(true)
    expect(await has('ln-R-1:pkg/f01.go')).toBe(true)
    expect(await heading()).toBe('pkg/f00.go (1/20)')
    // ページ送り (ペインの行数ぶん) は窓の行数に読み替える
    await scroll(40)
    expect(await heading()).toBe('pkg/f01.go (2/20)')
    await scroll(-40)
    await scroll(-10)
    await scroll(-10)
    expect(await has('ln-R-1:pkg/f00.go')).toBe(true)
    // 先頭でさらに上へ送ったときだけ、ペイン自体のスクロールに任せる
    expect(passed).toBe(0)
    await scroll(-1)
    expect(passed).toBe(1)

    // j / k とサイドバーは、そのファイルの先頭へ飛ぶ
    await ui.press({ key: 'next-file' })
    expect(await heading()).toBe('pkg/f01.go (2/20)')
    expect(await has('ln-R-1:pkg/f01.go')).toBe(true)
    await ui.press({ key: 'prev-file' })
    expect(await heading()).toBe('pkg/f00.go (1/20)')
    await ui.press({ key: 'file-pkg/f19.go' })
    expect(await heading()).toBe('pkg/f19.go (20/20)')
    expect(await has('ln-R-1:pkg/f19.go')).toBe(true)
    expect(await has('ln-R-40:pkg/f19.go')).toBe(false)
    // 飛んだ先でも色が付く
    const names = (await ui.findAll({ type: 'Text' })).filter(t => t.text === 'F19x0')
    expect(names.map(t => t.props.color)).toEqual(['#d2a8ff'])
    // 下へは最後の行が窓に入るところまでで止まり、上へは戻れる
    await scroll(40)
    expect(await heading()).toBe('pkg/f19.go (20/20)')
    expect(await has('ln-R-40:pkg/f19.go')).toBe(true)
    expect(passed).toBe(1)
    await scroll(1)
    expect(passed).toBe(2)
    await scroll(-40)
    expect(await has('ln-R-40:pkg/f18.go')).toBe(true)
  }
  await ui.unmount()
})

// セッションは git リポジトリでない /w/base で、PR のブランチは /w/github.com/o/r の worktree にある
const WORKTREE = '/w/github.com/o/r/.claude/worktrees/fix-b'
const outside = (argv: readonly string[], cwd: string | undefined, pr: { isFork?: boolean; isBehind?: boolean } = {}) => {
  const args = argv.join(' ')
  if (args.startsWith('gh pr diff ')) return ok(DIFF.replace('+const b = 3', '+const b = "pushed"'))
  if (args.startsWith('gh pr view ')) {
    return ok(
      JSON.stringify({ number: 12, title: 'fix b', baseRefName: 'main', headRefName: 'fix-b', headRefOid: 'feed', isCrossRepository: pr.isFork === true }),
    )
  }
  if (args === 'git worktree list --porcelain -z' && cwd === '/w/github.com/o/r') {
    return ok(`worktree ${WORKTREE}\u{0}HEAD feed\u{0}branch refs/heads/fix-b\u{0}\u{0}`)
  }
  if (cwd !== WORKTREE) return ng()
  if (args === 'git rev-parse --show-toplevel') return ok(`${WORKTREE}\n`)
  if (args === 'git merge-base --is-ancestor feed HEAD') return pr.isBehind === true ? ng() : ok('')
  return fakeGit(argv)
}

const RUN = { command: 'diff-review', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 200 } } as const

test('PR のブランチの worktree が手元にあれば、push 前の差分を出す', async ($, on) => {
  mock.store(on)
  on('session.cwd', () => ({ value: '/w/base' }))
  on('fs.stat', (_, e) => (e.path === '/w/github.com/o/r' ? { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } } : { deny: 'ENOENT' }))
  const calls: string[] = []
  on('process.run', (_, e) => {
    calls.push(e.argv.join(' '))
    return { value: outside(e.argv, e.init?.cwd) }
  })
  on('ui.open', () => ({ value: { isPlaced: true } }))

  await $.command.run({ ...RUN, args: 'o/r#12' })
  expect(calls.some(c => c.startsWith('gh pr diff'))).toBe(false)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /PR #12 .*手元の worktree: \/w\/github\.com\/o\/r\/\.claude\/worktrees\/fix-b/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /const b = 3/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /手元の worktree にないコミット/ })).toBeUndefined()

  // GitHub の差分と行き来できる
  await ui.press({ key: 'pr-source' })
  expect(await ui.find({ type: 'Text', text: /pushed/ })).toBeDefined()
  await ui.press({ key: 'pr-source' })
  expect(await ui.find({ type: 'Text', text: /const b = 3/ })).toBeDefined()

  // セッションが git リポジトリの外でも、uncommitted は PR の worktree で見られる
  await ui.press({ key: 'mode-uncommitted' })
  expect(await ui.find({ type: 'Text', text: /HEAD \(未コミット\) \/ \/w\/github/ })).toBeDefined()
  expect(await ui.find({ key: 'pr-source' })).toBeUndefined()
  await ui.unmount()
})

test('手元の worktree が PR より遅れていれば知らせ、fork の PR は手元を探さない', async ($, on) => {
  mock.store(on)
  on('session.cwd', () => ({ value: '/w/base' }))
  on('fs.stat', (_, e) => (e.path === '/w/github.com/o/r' ? { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } } : { deny: 'ENOENT' }))
  let pr: { isFork?: boolean; isBehind?: boolean } = { isBehind: true }
  on('process.run', (_, e) => ({ value: outside(e.argv, e.init?.cwd, pr) }))
  on('ui.open', () => ({ value: { isPlaced: true } }))

  await $.command.run({ ...RUN, args: 'o/r#12' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /手元の worktree にないコミット/ })).toBeDefined()
  pr = { isFork: true }
  await ui.press({ key: 'refresh' })
  expect(await ui.find({ type: 'Text', text: /pushed/ })).toBeDefined()
  expect(await ui.find({ key: 'pr-source' })).toBeUndefined()
  await ui.unmount()
})

test('dir で指定した worktree の差分を出す', async ($, on) => {
  mock.store(on)
  mock.env(on, { HOME: '/w' })
  on('process.run', (_, e) => ({ value: outside(e.argv, e.init?.cwd) }))
  on('ui.open', () => ({ value: { isPlaced: true } }))

  expect((await $.command.run({ ...RUN, args: 'dir /nowhere' }))?.text).toMatch(/\/nowhere は git リポジトリの中ではありません/)
  await $.command.run({ ...RUN, args: 'dir ~/github.com/o/r/.claude/worktrees/fix-b' })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /merge-base abc1234\) \/ \/w\/github/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /const b = 3/ })).toBeDefined()

  // dir だけで、セッションのディレクトリに戻る
  await $.command.run({ ...RUN, args: 'dir' })
  expect(await ui.find({ type: 'Text', text: /ここ は git リポジトリの中ではありません/ })).toBeDefined()
  await ui.unmount()
})
