import type { Register } from 'claude-code'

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
    '- 出力する前に yomiyasu:yomiyasu スキルで推敲します。「指示」の引用、ファイルパス、コマンド、コマンドの出力は書き換えません。yomiyasu の出力フォーマット（変えたところ、確認の記録など）は付けず、推敲したレポート本文だけを出力します。',
    ...(extra === '' ? [] : ['', `利用者からの追加の指示: ${extra}`]),
    '',
    '```markdown',
    TEMPLATE,
    '```',
  ].join('\n')

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'work-report',
      description: 'それまでの作業を作業レポートとして出力する',
      argumentHint: '[追加の指示]',
    })

    return next(e)
  })

  on('command.run', { command: 'work-report' }, ($, e) => {
    const text = buildPrompt(e.args.trim())
    // command.run の hook の中から送ると、この hook が抱えているターンを待つことになるためエンジンに拒否される。
    // hook が返ったあとにタイマーから送る。
    $.clock.after(200, () => {
      $.prompt.submit({ text }).then(
        r => {
          if (r.drop !== undefined) $.ui.toast(`work-report: 送信できませんでした (${r.drop})`, { timeoutMs: 15000 })
        },
        (err: unknown) => {
          $.ui.toast(`work-report: 送信できませんでした (${String(err)})`, { timeoutMs: 15000 })
        },
      )
    })

    return { text: '作業レポートの出力を依頼しました。', isTextDisplayOnly: true }
  })
}
