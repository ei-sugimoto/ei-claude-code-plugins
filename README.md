# ei-claude-code-plugins

開発ワークフロー支援のためのClaude Codeプラグイン

## 概要

このプラグインは、日常的な開発ワークフローを効率化するための機能を提供します。

## 機能

### エージェント

#### worktree-manager (Worktree管理)
Git worktreeを使った並行開発を支援します。

**トリガー例**:
- 「feature/xxxブランチで開発したい」
- 「緊急のバグ修正をしたい」
- 「別のブランチのコードを確認しながら作業したい」

#### test-runner (テスト実行)
プロジェクトのテストフレームワークを自動検出し、テストを実行します。

**対応フレームワーク**:
- JavaScript/TypeScript: Jest, Vitest, Mocha
- Python: pytest, unittest
- Ruby: RSpec, Minitest
- Go: go test
- Rust: cargo test

**トリガー例**:
- 「実装が完了しました」
- 「テストを実行して」
- 「バグを修正したので確認したい」

#### code-reviewer (コードレビュー)
コード変更のセルフレビューを支援します。

**レビュー観点**:
- コード品質（可読性、DRY、SOLID）
- セキュリティ
- パフォーマンス
- エラーハンドリング
- テスタビリティ

**トリガー例**:
- 「この変更をレビューして」
- 「PRを作成する前に確認したい」

### mod

本体とは別のプラグインとして `mods/` に置いている。Claude Code の mod (function hooks) は early access で、API はリリースごとに変わる。

#### diff-review (ペインで見る差分レビュー)
- `/diff-review` で git の差分をペインに表示。GitHub の Changes に近い操作感
- 変更ファイルの差分はサイドバーと同じ並び順で上から1本につなげて表示する。ホイールや PageUp / PageDown で送ると、ファイルの終わりから次のファイルの差分に続く。サイドバーのファイル名か `j` / `k` (次 / 前のファイル) を押すと、そのファイルの先頭に移る。いちばん上に見えているファイルの名前と何番目かは、差分の上の行に出る
- 描くのは見えている範囲の行だけなので、ファイルや行が多い差分でも表示できる
- 差分の本文には拡張子に合わせて色を付ける (キーワード、文字列、コメント、数値、型、関数の呼び出し、設定のキー)。対応しているのは Go、Terraform / HCL (`.tf`、`.tfvars`、`.hcl`)、TypeScript / JavaScript、JSON、YAML、TOML、Markdown、シェル、Dockerfile、Python、Rust、SQL、Protocol Buffers と、Java、Kotlin、C、C++、C#、Swift、PHP、Dart。ほかの拡張子には色を付けない
- 色は1行ずつ字句に分けて付けている。ブロックコメントのように行をまたぐものは、始まりの行が差分に出ているときだけ、続きの行にも色が付く
- 左のサイドバーに変更ファイルをディレクトリ構造で表示。ディレクトリはクリックで折りたたみ。幅はいちばん長いファイル名に合わせて広がる (広げるのはペイン幅の半分までで、差分側に最低 50 列は残す)
- 表示は split (左右) と unified (1列) を切り替え。選んだ表示は次のセッションにも残る
- 長い行は GitHub と同じく、いつもペイン幅で折り返す。切り詰めないので、行の続きが隠れることはない
- 比較の基準は `branch` (origin の既定ブランチとの merge-base) と `uncommitted` (HEAD)。untracked ファイルも含む
- `/diff-review pr <PR の URL>` か `/diff-review pr <owner>/<repo>#<番号>` (どちらも `pr` は省略可) で、その PR の差分を表示する。PR のブランチを checkout している worktree が手元にあれば、その作業ツリーを PR のマージ先ブランチとの merge-base と比べる。push していないコミット、未コミットの変更、untracked ファイルも差分に入る。worktree がなければ `gh pr diff` で GitHub から取る。`<owner>/<repo>#<番号>` は github.com の PR とみなすので、GitHub Enterprise Server の PR は URL で指定する。手元のリポジトリとは別のリポジトリの PR も見られる。`gh` が入っていて、その PR を読める認証が済んでいることが前提。一度見た PR には「PR」ボタンか `/diff-review pr` で戻れる。GitHub から取った差分では、ターンごとの取り直しと、差分のない行の展開はしない (取り直しは `r`)
- PR の worktree を探すときは、セッションのディレクトリとその上の各階層で `<host>/<owner>/<repo>` (例: `~/works/github.com/<owner>/<repo>`) にある clone を見つけ、その `git worktree list` から PR と同じ名前のブランチを選ぶ。clone 本体でそのブランチを checkout していれば、本体も対象になる。fork からの PR では探さない。見つかったときは `o` で GitHub の差分と切り替えられる。GitHub の PR に手元にないコミットがあれば、赤字で知らせる
- `/diff-review dir <path>` で、セッションの外にあるリポジトリや worktree の差分を branch / uncommitted で見る。PR を作る前の worktree に使う。`~` も使える。`dir` だけでセッションのディレクトリに戻す
- git リポジトリでない場所で起動したセッションでは、PR の worktree が見つかっていれば、`b` と `u` もその worktree の差分を出す
- branch モードでは「比較元」のプルダウンで比べる相手のブランチ (ローカル、`origin/feature-x` などのリモート) を選べる。未指定なら origin の既定ブランチ。どれを選んでもそのブランチとの merge-base と比べる。プルダウンに出るのはコミットの新しい順に 64 件までなので、出てこないブランチは `/diff-review base <branch>` で指定する
- hunk の間やファイルの先頭・末尾の差分のない行は、hunk ヘッダ行のボタンで開く。「上へ20行」「下へ20行」で20行ずつ、「すべて」で残りを一度に開き、開いた行にもコメントできる
- 行番号を2回押すとコメント欄が開く。同じ行を2回で1行、起点のあと同じ側の別の行を押すと範囲。1回目は起点のハイライトだけ
- 「Claude に渡す」で、コメントを `path:行: 本文` の箇条書きにしてプロンプトへ入れる (送信は Enter)
- 開いている間はターンが終わるたびに差分を取り直す
- ペイン幅が 80 列未満のときはサイドバーの代わりにプルダウンでファイルを選ぶ。選ぶとそのファイルの先頭に移る
- ペインはいつもウィンドウ全体に開く。Esc を押すか、プロンプトに文字を打つと会話の横に戻る。全体に戻すには、横に戻っている間だけ出る「全画面」ボタン (`m`) を押すか、ペインをクリックするか、`/diff-review` を実行し直す。`q` で閉じる
- 横に戻ったペインは、Claude Code の仕様でターミナル幅の 45% までしか広がらない。横のまま差分を広く見たいときは、`f` でサイドバーを隠せる。隠すとファイルはプルダウンで選ぶ形になり、差分にペインの全幅を使える。この設定も次のセッションに残る
- lock ファイルやコード生成物などの自動生成ファイルは既定で隠す。パス (`go.sum`、`*.pb.go`、`*.min.js`、`vendor/` 等)、先頭20行の `@generated` / `DO NOT EDIT`、`.gitattributes` の `linguist-generated` で判定し、`g` で表示を切り替える

キーで押せるボタンは、ラベルの頭に `b: branch` のようにそのキーを出す。

| 操作 | キー / 入力 |
| --- | --- |
| branch / uncommitted | `b` / `u` |
| split / unified | `p` / `n` |
| 差分を送る | ホイール、PageUp / PageDown |
| 次のファイル / 前のファイル | `j` / `k` |
| サイドバーの表示 / 非表示 | `f` |
| 全画面に戻す (会話の横に戻っているときだけ) | `m` |
| 閉じる | `q` |
| 自動生成ファイルの表示 / 非表示 | `g` |
| PR の差分を手元 / GitHub で切り替え (手元に worktree があるときだけ) | `o` |
| 更新 | `r` |
| Claude に渡す | `s` |
| 行指定でコメント | 下の入力欄に `R12 本文`、`L3-5 本文` (L=変更前、R=変更後)。いちばん上に見えているファイルの行に付く |
| 引数 | `/diff-review branch`、`uncommitted`、`pr <url>`、`pr <owner>/<repo>#<番号>`、`dir <path>` (`dir` だけでセッションのディレクトリに戻す)、`base <branch>` (`base` だけで既定に戻す)、`split`、`unified`、`sidebar`、`generated`、`close` |

```bash
/plugin install diff-review@ei-plugins
# 開発中はフォルダを直接読み込む (保存するとホットリロードされる)
claude --plugin-dir ./mods/diff-review
```

開発時の確認:

```bash
claude plugin validate mods/diff-review
claude plugin test mods/diff-review
```

#### work-report (好きなタイミングで出す作業レポート)
- `/work-report` で、それまでの作業を雛形 (指示 / 出力要約 / 実施内容 / 検証 / 参照 / 次に必要なこと) に沿ったレポートとして Claude に出力させる
- 対象はそのセッションで前回のレポートを出した後の作業。まだ出していなければセッションの最初から
- レポートは「work report」ペインに出す。ペインに出るのは最新の1件で、`/work-report show` で開き直せる
- 会話の側ではレポートの本文を案内の1行に畳んで表示する。保存されるメッセージは変えないので、Claude の文脈にはレポートが残る
- `/work-report <追加の指示>` で、「検証を詳しく」などの指示を足せる
- 雛形はコマンドを実行したときだけ渡すので、CLAUDE.md に雛形を置いて毎回読み込ませる必要がない
- レポートは出力の前に yomiyasu:yomiyasu スキルで推敲させる。このスキルが入っていない環境では `hooks/register.tsx` の該当行を外す

```bash
/plugin install work-report@ei-plugins
claude plugin validate mods/work-report
claude plugin test mods/work-report
```

#### codex-look (会話の表示を Codex CLI 風にする)
- Claude の返答は見出しをオレンジ、太字をピンク、インラインコードを緑で表示する。表は縦線をなくし、行の間に横線を引く
- 自分の発言は上下に余白のある帯で表示する。帯の色はテーマの `userMessageBackground` に従う
- 配色は返答が届き終わってから付く。届く途中は Claude Code の標準の色で表示する
- 段落や表などの間と、リストの項目の間を、どれも1行ずつ空ける
- 返答と自分の発言は画面の幅の7割で折り返し、残りを右の余白にする。割合は `hooks/register.tsx` の `CONTENT_RATIO` で変える
- コードブロックと表の下に `[コピー]` のボタンを出す。押せるのは全画面表示 (`"tui": "fullscreen"`) のときで、それ以外では出さない
  - 押すと、ボタンの表示が2秒間 `✓ コピー` に変わる。書式を付けられなかったときは `✓ 文字だけ`、コピーできなかったときは `✗ 失敗` になる
  - Slack に貼ると、コードはコードブロックになる。表は太字、リンク、列の寄せ方を保った Slack の表になり、100行、20列、1万文字のどれかを超えるときはコードブロックになる
  - エディタなどに貼ると、コードは中身だけ、表は Markdown になる
  - Slack の書式には、Slack が公開していない形式 (`slack/block-kit`) を使う。書式を付けられるのは macOS だけで、ほかの環境では文字だけをコピーする
- リストの中のコードブロックにはボタンを出さない
- 段落やリストのリンクにマウスを乗せると、そのリンクのすぐ上に `[コピー]` のボタンを出す。押すと URL をコピーし、ボタンの表示が2秒間 `✓ コピー` に変わる。ボタンに入っている間は消えない。ボタンは全画面表示のときだけ出て、表と見出しのリンクには出さない
- リンクの URL を表示するのは Claude Code 本体で、開くのはターミナルに任せる。cmux では cmd+click でブラウザが開く
- 変わるのは表示だけで、保存される会話の本文は変わらない
- コードブロック、引用、HTML と、コードブロックや引用を含むリストは、Claude Code の標準の表示のまま出す
- 配色は `hooks/register.tsx` の `COLORS` で変える。初期値は暗い背景に合わせてある

```bash
/plugin install codex-look@ei-plugins
claude plugin validate mods/codex-look
claude plugin test mods/codex-look
```

## インストール

### 方法1: GitHubマーケットプレイスとして登録（推奨）

このリポジトリは `.claude-plugin/marketplace.json` を持つため、GitHubリポジトリを直接マーケットプレイスとして追加できる。

```bash
# GitHubリポジトリをマーケットプレイスとして追加
/plugin marketplace add ei-sugimoto/ei-claude-code-plugins

# プラグインをインストール
/plugin install ei-claude-code-plugins@ei-plugins

# インストール確認
/plugin list
```

または、`.claude/settings.json`（グローバル）か `.claude/settings.local.json`（プロジェクト）に直接記述：

```json
{
  "extraKnownMarketplaces": {
    "ei-plugins": {
      "source": {
        "source": "github",
        "repo": "ei-sugimoto/ei-claude-code-plugins"
      }
    }
  },
  "enabledPlugins": {
    "ei-claude-code-plugins@ei-plugins": true
  }
}
```

### 方法2: ローカルディレクトリをマーケットプレイスに追加（開発向け）

```bash
/plugin marketplace add /Users/ei.sugimoto/works/github.com/ei-sugimoto/ei-claude-code-plugins
/plugin install ei-claude-code-plugins@ei-plugins
```

### 方法3: --plugin-dir オプション（その場限りの読み込み）

```bash
claude --plugin-dir /Users/ei.sugimoto/works/github.com/ei-sugimoto/ei-claude-code-plugins
```

## 前提条件

- Claude Code CLI
- Git

## ライセンス

MIT
