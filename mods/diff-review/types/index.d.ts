export type DiffReviewMode = 'branch' | 'uncommitted' | 'pr'

// pr モードで、手元の worktree と GitHub のどちらの差分を見るか
export type DiffReviewPullRequestSource = 'local' | 'github'

export type DiffReviewView = 'split' | 'unified'

export type DiffReviewCell = {
  kind: 'ctx' | 'add' | 'del'
  no: number
  text: string
}

export type DiffReviewRow = {
  left: DiffReviewCell | null
  right: DiffReviewCell | null
}

export type DiffReviewHunk = {
  header: string
  rows: DiffReviewRow[]
}

export type DiffReviewFile = {
  path: string
  oldPath: string
  added: number
  removed: number
  isBinary: boolean
  isUntracked: boolean
  isTruncated: boolean
  isGenerated: boolean
  hunks: DiffReviewHunk[]
  // 差分のない行を展開するための変更後のファイルの中身。読めないファイルは null
  source?: string[] | null
}

export type DiffReviewSnapshot = {
  // 取り直すたびに変わる。行数の数え直しが要るかを見分ける
  id?: string
  baseLabel: string
  // 比較元に選べるブランチ (新しくコミットされた順)
  branches?: string[]
  files: DiffReviewFile[]
  // 差分を取った作業ツリー。GitHub から取った差分では null
  root?: string | null
  error: string | null
}

export type DiffReviewSide = 'L' | 'R'

// start..end の行範囲 (1行なら start === end)
export type DiffReviewRange = {
  path: string
  side: DiffReviewSide
  start: number
  end: number
}

// 行番号を押して選んでいる範囲。1回目のクリックは起点だけで、2回目で範囲が決まり入力欄が開く
export type DiffReviewTarget = DiffReviewRange & {
  isEditing: boolean
}

export type DiffReviewComment = DiffReviewRange & {
  id: string
  body: string
}

// hunk の間に隠れた行のうち、上から開いた行数と下から開いた行数
export type DiffReviewExpansion = {
  top: number
  bottom: number
}

declare module 'claude-code' {
  interface PluginState {
    'diff-review': {
      mode: DiffReviewMode
      snapshot: DiffReviewSnapshot | null
      // pr モードで見る PR の URL (/files などの後ろは落としたもの)
      pullRequestUrl: string | null
      pullRequestSource: DiffReviewPullRequestSource
      // PR のブランチを checkout している手元の worktree。見つからなければ null
      pullRequestWorktree: string | null
      // git を実行するディレクトリ。null ならセッションのディレクトリ
      directory: string | null
      // 窓のいちばん上にあるファイルと、その中で何行目から見せるか
      selected: string | null
      offset: number
      comments: DiffReviewComment[]
      target: DiffReviewTarget | null
      collapsed: string[]
      view: DiffReviewView
      // 変更ファイル一覧のサイドバーを出すか。隠すとファイルはプルダウンで選ぶ
      isSidebarShown: boolean
      showGenerated: boolean
      // expansionKey(path, hunk の番号) ごとの展開状態
      expanded: Record<string, DiffReviewExpansion>
      // branch モードの比較元。null なら origin の既定ブランチ
      baseBranch: string | null
    }
  }
}
