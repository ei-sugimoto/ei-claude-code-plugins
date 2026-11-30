import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Report } from '../types'

const PANE = 'work-report'
const TITLE = 'work report'
// レポートの見出し。この行から後ろをペインに出し、会話の側では畳む。
const HEADING = /^## 作業レポート[ \t]*$/m

const NOTICE =
  '*作業レポートは work report ペインに表示しています。閉じたときは `/work-report show` で開き直せます。*'

const initialReport: Report | null = null
const report = atom({ plugin: 'work-report', key: 'report' } as const, initialReport, { shape: 'report-1' })
// /work-report を実行してから、そのターンが終わるまで true
const pending = atom({ plugin: 'work-report', key: 'pending' } as const, false, { shape: 'pending-1' })

// /work-report を実行したときだけモデルに渡す雛形。常時読み込む CLAUDE.md には置かない。
const TEMPLATE = `## 作業レポート

### 指示
依頼の内容を1-2行でまとめる

> 利用者のプロンプトを全文そのまま引用する（要約や言い換えをしない）
> 複数回の指示で進んだ作業は、関係するプロンプトをすべて順に引用する
> 貼り付けられたログや出力などの添付が10行を超えるときは、最初の5行だけ引用し、続きは「（以下 N 行省略）」と書く

### 出力要約
伝えたい内容（結論、変更や調査の結果）を2-3行の文章でまとめる

### 実施内容
- 変更したファイルと変更の要点
- 調査・確認したこととその結果
- 実施しなかったこと、スキップしたこととその理由

### 検証
- テスト、ビルド、lint、動作確認の結果。実施していなければ「未実施」と理由を書く

### 参照
- 変更箇所へのリンク（GitHub 管理下のファイルはコミットに固定したリンク。push していないコミットはその旨を書く）

### 次に必要なこと
- 利用者の確認や判断が必要なこと（push、PR 作成、レビュー依頼など）
- 残っている課題やフォローアップ`

const buildPrompt = (extra: string): string =>
  [
    'これまでの作業を、次の雛形に沿った作業レポートとしてまとめて出力してください。',
    '',
    '- 対象は、このセッションで前回の作業レポートを出した後の作業です。まだ出していなければセッションの最初からを対象にします。',
    '- ファイルを変更していない調査、確認、レビューも対象です。',
    '- 新しい作業は始めず、レポートだけを出力します。事実の確認に必要な読み取り（git log など）は行ってかまいません。',
    '- 該当しない項目は「なし」と書きます。見出しは変えません。',
    '- 「指示」の引用には、この /work-report の実行自体を含めません。',
    '- レポートは最後の回答に、「## 作業レポート」の行から始めて出力します。この行より前に前置きを書かず、レポートのあとにも何も書きません。レポートはペインに表示されます。',
    '- 出力する前に yomiyasu:yomiyasu スキルで推敲します。「指示」の引用、ファイルパス、コマンド、コマンドの出力は書き換えません。yomiyasu の出力フォーマット（変えたところ、確認の記録など）は付けず、推敲したレポート本文だけを出力します。',
    ...(extra === '' ? [] : ['', `利用者からの追加の指示: ${extra}`]),
    '',
    '```markdown',
    TEMPLATE,
    '```',
  ].join('\n')

// 見出しの行から後ろを取り出す。見出しがなければ null
const extractReport = (answer: string): string | null => {
  const at = answer.search(HEADING)

  return at < 0 ? null : answer.slice(at).trimEnd()
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'work-report',
      description: 'それまでの作業を作業レポートとしてペインに出力する',
      argumentHint: '[追加の指示 | show]',
    })

    return next(e)
  })

  on('command.run', { command: 'work-report' }, async ($, e) => {
    const args = e.args.trim()
    // 利用者のコマンドの中で開くと、ターミナルの幅によらずペインが置かれる
    await $.ui.open({ id: PANE, title: TITLE })
    if (args === 'show') return { text: '作業レポートのペインを開きました。', isTextDisplayOnly: true }

    await update($, pending, () => true)
    const text = buildPrompt(args)
    // command.run の hook の中から送ると、この hook が抱えているターンを待つことになるためエンジンに拒否される。
    // hook が返ったあとにタイマーから送る。
    $.clock.after(200, () => {
      $.prompt.submit({ text }).then(
        r => {
          if (r.drop === undefined) return
          $.ui.toast(`work-report: 送信できませんでした (${r.drop})`, { timeoutMs: 15000 })
          void update($, pending, () => false)
        },
        (err: unknown) => {
          $.ui.toast(`work-report: 送信できませんでした (${String(err)})`, { timeoutMs: 15000 })
          void update($, pending, () => false)
        },
      )
    })

    return { text: '作業レポートの出力を依頼しました。', isTextDisplayOnly: true }
  })

  on('turn.complete', async ($, e, next) => {
    const ran = await next(e)
    // subagent のターンは対象外
    if (e.agentId !== undefined) return ran
    if (!(await read($, pending))) return ran

    const text = extractReport(e.answer)
    if (text !== null) await update($, report, () => ({ text }))
    await update($, pending, () => false)

    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Markdown } = $.ui.resolve(e)
    const latest = await read($, report)
    const isPending = await read($, pending)

    return (
      <Box flexDirection="column">
        {isPending && <Text dimColor>作業レポートを作成しています...</Text>}
        {latest !== null && <Markdown text={latest.text} />}
        {latest === null && !isPending && (
          <Text dimColor>まだ作業レポートがありません。/work-report で作成します。</Text>
        )}
      </Box>
    )
  })

  // 会話の側では、レポートの本文を1行の案内に畳む。保存されたメッセージは変えない。
  on('ui.render', { component: 'AssistantMessage' }, ($, e, next) => {
    if (e.props.isSummary === true) return next(e)
    const at = e.props.text.search(HEADING)
    if (at < 0) return next(e)

    const before = e.props.text.slice(0, at).trimEnd()

    return next({ ...e, props: { ...e.props, text: before === '' ? NOTICE : `${before}\n\n${NOTICE}` } })
  })
}
