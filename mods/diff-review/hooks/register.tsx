import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type {
  DiffReviewCell,
  DiffReviewComment,
  DiffReviewFile,
  DiffReviewMode,
  DiffReviewPullRequestSource,
  DiffReviewSide,
  DiffReviewSnapshot,
  DiffReviewTarget,
  DiffReviewView,
} from '../types'
import {
  buildTree,
  displayWidth,
  expansionKey,
  fillWidth,
  findWorktree,
  fitWidth,
  formatComments,
  headerOf,
  HEADER_LINES,
  isGeneratedHeader,
  isGeneratedPath,
  isInRange,
  limitOptions,
  lineLabel,
  nextTarget,
  parseBranches,
  parsePullRequest,
  parseCheckAttr,
  parseCommentInput,
  parseUnifiedDiff,
  repositoryCandidates,
  repositoryPath,
  sanitize,
  sidebarWidth,
  splitLines,
  untrackedFile,
} from './diff'
import type { Span, TokenKind } from './highlight'
import { EDITOR_ROWS, countRows, fileItems, makeLayout, moveBy, positionAt, sliceStart, topOf, windowItems } from './layout'
import type { DiffItem, ExpandButton, Layout, LayoutOptions, SplitSide } from './layout'

const PANE = 'diff-review'
const MAX_UNTRACKED = 30
const MAX_UNTRACKED_BYTES = 200_000
// 差分のない行を展開するために読むファイルの上限
const MAX_SOURCE_BYTES = 500_000
const GUTTER = 5
// 選択中の行の背景。赤や緑の文字が読める暗めの青
const SELECTED_BG = '#302714'
const CURRENT_FILE_BG = '#262c36'
const FILE_HEADER_BG = '#262c36'
const DIFF_BG = {
  add: { line: '#12261e', num: '#1c4428' },
  del: { line: '#25171c', num: '#542426' },
} as const
const HUNK_BG = '#121d2f'
const HUNK_NUM_BG = '#0c2d6b'
const EMPTY_BG = '#151b23'
const CANVAS_BG = '#0d1117'
const FG = '#f0f6fc'
const MUTED = '#9198a1'
// 字句の色。背景と同じく GitHub の暗いテーマに合わせ、追加行と削除行の背景の上でも読める色にする
const TOKEN_COLOR: Record<Exclude<TokenKind, 'plain'>, string> = {
  keyword: '#ff7b72',
  string: '#a5d6ff',
  comment: '#9198a1',
  number: '#79c0ff',
  constant: '#79c0ff',
  type: '#ffa657',
  function: '#d2a8ff',
  property: '#7ee787',
}

const mode = atom({ plugin: 'diff-review', key: 'mode' } as const, 'branch')
const snapshot = atom({ plugin: 'diff-review', key: 'snapshot' } as const, null)
// 窓のいちばん上にあるファイルと、そのファイルの中で何行目から見せるか。全ファイルを縦に並べ、見えている分だけ描く
const selected = atom({ plugin: 'diff-review', key: 'selected' } as const, null)
const offset = atom({ plugin: 'diff-review', key: 'offset' } as const, 0)
// 直前に描いたときの行の並びと窓の行数。スクロールで動ける範囲を決めるのに使う。リロードで消えるが、描き直しで入る
let drawn: { layout: Layout; windowRows: number } | null = null
// ファイルごとの行数。スクロールのたびに全ファイルを数え直さないよう、数えた条件 (sig) が同じ間は使い回す
const rowCounts = new Map<string, { sig: string; count: number }>()
const comments = atom({ plugin: 'diff-review', key: 'comments' } as const, [])
// pr モードで見る PR の URL。/diff-review pr <url か owner/repo#番号> で入れる
const pullRequestUrl = atom({ plugin: 'diff-review', key: 'pullRequestUrl' } as const, null)
// 手元に PR のブランチの worktree があれば、push 前の変更も見えるようそちらを優先する
const pullRequestSource = atom({ plugin: 'diff-review', key: 'pullRequestSource' } as const, 'local')
const pullRequestWorktree = atom({ plugin: 'diff-review', key: 'pullRequestWorktree' } as const, null)
// /diff-review dir <path> で指定した、git を実行するディレクトリ
const directory = atom({ plugin: 'diff-review', key: 'directory' } as const, null)
// GitHub の「+」と同じく、行番号をクリックした行にコメント欄を開く
const target = atom({ plugin: 'diff-review', key: 'target' } as const, null)

const INLINE_INPUT = 'inline-comment'
// split (左右) と unified (1列) のどちらで描くか。セッションをまたいで $.store にも残す
const view = atom({ plugin: 'diff-review', key: 'view' } as const, 'split')
const VIEW_STORE_KEY = 'view'

// 横に置くペインはターミナル幅の 45% までしか広がらないので、サイドバーを隠して差分に全幅を回せるようにする。$.store にも残す
const sidebarShown = atom({ plugin: 'diff-review', key: 'isSidebarShown' } as const, true)
const SIDEBAR_STORE_KEY = 'isSidebarShown'

// 折りたたんだディレクトリのパス
const collapsed = atom({ plugin: 'diff-review', key: 'collapsed' } as const, [])

const showGenerated = atom({ plugin: 'diff-review', key: 'showGenerated' } as const, false)

// branch モードで比べる相手。null なら既定ブランチを探す
const baseBranch = atom({ plugin: 'diff-review', key: 'baseBranch' } as const, null)
const DEFAULT_BASE = ':default'
const MAX_BRANCHES = 200

// hunk の間で展開した行数。行番号がずれるので比べる対象を変えたら捨てる
const expanded = atom({ plugin: 'diff-review', key: 'expanded' } as const, {})

// これより狭いペインではサイドバーをやめ、ファイルをプルダウンで選ぶ
const SIDEBAR_MIN_COLUMNS = 80
// サイドバーと左右の差分が並ぶよう、横に置くペインにはこの幅を求める (手で広げた幅があればそちらが優先)
const WANTED_COLUMNS = 140

type Base = { ref: string; label: string }

// cwd が null ならセッションのディレクトリで実行する
const git = ($: EngineInterface, cwd: string | null, args: string[]) =>
  $.process.run(['git', ...args], cwd === null ? undefined : { cwd })

const firstLine = (text: string): string => text.trim().split('\n')[0] ?? ''

// branch モードは選んだブランチ (未指定なら origin の既定ブランチ) との merge-base、見つからなければ HEAD と比べる
//   GitHub の PR と同じく、比較元が先に進んでいてもこのブランチで入れた変更だけが出る
const resolveBase = async ($: EngineInterface, root: string, current: DiffReviewMode, chosen: string | null): Promise<Base> => {
  if (current === 'uncommitted') return { ref: 'HEAD', label: 'HEAD (未コミット)' }

  const head = await git($, root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  const candidates =
    chosen !== null ? [chosen] : [firstLine(head.stdout), 'origin/main', 'origin/master', 'main', 'master'].filter(c => c !== '')
  for (const candidate of candidates) {
    const verified = await git($, root, ['rev-parse', '--verify', '--quiet', candidate])
    if (verified.exitCode !== 0) continue
    const mergeBase = await git($, root, ['merge-base', 'HEAD', candidate])
    if (mergeBase.exitCode !== 0) continue
    const sha = firstLine(mergeBase.stdout)
    return { ref: sha, label: `${candidate} (merge-base ${sha.slice(0, 7)})` }
  }
  return { ref: 'HEAD', label: chosen !== null ? `HEAD (${chosen} が見つからない)` : 'HEAD (既定ブランチが見つからない)' }
}

const loadBranches = async ($: EngineInterface, root: string): Promise<string[]> => {
  const listed = await git($, root, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)', 'refs/heads', 'refs/remotes'])
  return listed.exitCode === 0 ? parseBranches(listed.stdout).slice(0, MAX_BRANCHES) : []
}

const loadUntracked = async ($: EngineInterface, root: string): Promise<DiffReviewFile[]> => {
  const listed = await git($, root, ['ls-files', '--others', '--exclude-standard', '--full-name', '-z'])
  if (listed.exitCode !== 0) return []
  const paths = listed.stdout.split('\u0000').filter(p => p !== '').slice(0, MAX_UNTRACKED)
  const files: DiffReviewFile[] = []
  for (const path of paths) {
    try {
      const stat = await $.fs.stat(`${root}/${path}`)
      if (stat.size > MAX_UNTRACKED_BYTES) continue
      const content = await $.fs.read(`${root}/${path}`)
      if (typeof content === 'string' && !content.includes('\u0000')) files.push(untrackedFile(path, content))
    } catch {
      // 読めないファイルは一覧に出さない
    }
  }
  return files
}

const readHeader = async ($: EngineInterface, root: string, path: string): Promise<string[]> => {
  try {
    const stat = await $.fs.stat(`${root}/${path}`)
    if (stat.size > MAX_UNTRACKED_BYTES) return []
    const content = await $.fs.read(`${root}/${path}`)
    return typeof content === 'string' ? content.split('\n', HEADER_LINES) : []
  } catch {
    return []
  }
}

const markGenerated = async ($: EngineInterface, root: string, files: DiffReviewFile[]): Promise<DiffReviewFile[]> => {
  const candidates = files.filter(f => !isGeneratedPath(f.path)).map(f => f.path)
  const attr =
    candidates.length === 0
      ? new Set<string>()
      : parseCheckAttr((await $.process.run(['git', 'check-attr', '-z', 'linguist-generated', '--', ...candidates], { cwd: root })).stdout)
  return Promise.all(
    files.map(async f => {
      if (isGeneratedPath(f.path) || attr.has(f.path)) return { ...f, isGenerated: true }
      const lines = headerOf(f) ?? (f.isBinary ? [] : await readHeader($, root, f.path))
      return { ...f, isGenerated: isGeneratedHeader(f.path, lines) }
    }),
  )
}

// git diff は base と作業ツリーを比べるので、変更後の中身は作業ツリーから読める
const loadSources = ($: EngineInterface, root: string, files: DiffReviewFile[]): Promise<DiffReviewFile[]> =>
  Promise.all(
    files.map(async f => {
      if (f.isBinary || f.isUntracked || f.hunks.length === 0) return f
      try {
        const stat = await $.fs.stat(`${root}/${f.path}`)
        if (stat.size > MAX_SOURCE_BYTES) return f
        const content = await $.fs.read(`${root}/${f.path}`)
        return typeof content === 'string' ? { ...f, source: splitLines(content).map(sanitize) } : f
      } catch {
        // 削除したファイルなどは展開しない
        return f
      }
    }),
  )

// 見せるファイルを、サイドバーの木と同じ順に並べる。上から続けて描くので、一覧と差分の並びを揃える
const visibleFiles = (files: readonly DiffReviewFile[], isShown: boolean): DiffReviewFile[] =>
  buildTree(isShown ? files : files.filter(f => f.isGenerated !== true), []).flatMap(row => (row.kind === 'file' ? [row.file] : []))

const gh = async ($: EngineInterface, args: string[]) => {
  try {
    return await $.process.run(['gh', ...args])
  } catch {
    return null
  }
}

type PullRequest = { label: string; base: string; head: string; headSha: string; isFork: boolean }

// コメントを渡すとき Claude がどの PR か分かるよう、ラベルに URL も入れる
const loadPullRequest = async ($: EngineInterface, url: string): Promise<PullRequest | null> => {
  const viewed = await gh($, ['pr', 'view', url, '--json', 'number,title,baseRefName,headRefName,headRefOid,isCrossRepository'])
  if (viewed === null || viewed.exitCode !== 0) return null
  try {
    const info: unknown = JSON.parse(viewed.stdout)
    if (typeof info !== 'object' || info === null) return null
    const { number, title, baseRefName, headRefName, headRefOid, isCrossRepository } = info as Record<string, unknown>
    const base = String(baseRefName)
    const head = String(headRefName)
    return {
      label: `PR #${String(number)} ${sanitize(String(title))} (${base} <- ${head}) ${url}`,
      base,
      head,
      headSha: String(headRefOid),
      isFork: isCrossRepository === true,
    }
  } catch {
    return null
  }
}

// PR のブランチを checkout している worktree を、セッションのディレクトリから上の階層にある clone の中で探す
const findPullRequestWorktree = async ($: EngineInterface, url: string, info: PullRequest): Promise<string | null> => {
  // fork の PR は、同じ名前の別のブランチを手元で見つけてしまうことがある
  if (info.isFork) return null
  for (const candidate of repositoryCandidates(await $.session.cwd(), repositoryPath(url))) {
    try {
      if ((await $.fs.stat(candidate)).kind !== 'dir') continue
      const listed = await git($, candidate, ['worktree', 'list', '--porcelain', '-z'])
      const found = listed.exitCode === 0 ? findWorktree(listed.stdout, info.head) : null
      if (found !== null) return found
    } catch {
      // ない階層は飛ばす
    }
  }
  return null
}

const TRUNCATED = '差分が大きすぎるため途中までしか表示していません'

// base と作業ツリーを比べる。未コミットの変更と untracked ファイルも入る
const takeWorktreeSnapshot = async ($: EngineInterface, root: string, base: Base): Promise<DiffReviewSnapshot> => {
  const diff = await git($, root, ['diff', '--no-color', '--no-ext-diff', '--find-renames', '-U3', base.ref])
  if (diff.exitCode !== 0) return { baseLabel: base.label, root, files: [], error: firstLine(diff.stderr) || 'git diff が失敗しました' }
  const parsed = await loadSources($, root, parseUnifiedDiff(diff.stdout))
  const files = await markGenerated($, root, [...parsed, ...(await loadUntracked($, root))])
  return { baseLabel: base.label, root, files, error: diff.isStdoutTruncated ? TRUNCATED : null }
}

// GitHub にある差分は gh から取る。手元の作業ツリーは PR の中身と同じとは限らないので、差分のない行の展開はしない
const takeGitHubSnapshot = async ($: EngineInterface, url: string, label: string): Promise<DiffReviewSnapshot> => {
  const diff = await gh($, ['pr', 'diff', url, '--color', 'never'])
  if (diff === null) return { baseLabel: url, files: [], error: 'gh を実行できませんでした' }
  if (diff.exitCode !== 0) return { baseLabel: url, files: [], error: firstLine(diff.stderr) || 'gh pr diff が失敗しました' }
  const files = parseUnifiedDiff(diff.stdout).map(f => ({
    ...f,
    isGenerated: isGeneratedPath(f.path) || isGeneratedHeader(f.path, headerOf(f) ?? []),
  }))
  return { baseLabel: label, files, error: diff.isStdoutTruncated ? TRUNCATED : null }
}

const takePullRequestSnapshot = async ($: EngineInterface, url: string | null): Promise<DiffReviewSnapshot> => {
  if (url === null) return { baseLabel: 'PR', files: [], error: '見る PR が決まっていません。/diff-review pr <url か owner/repo#番号> で指定してください' }
  const info = await loadPullRequest($, url)
  const root = info === null ? null : await findPullRequestWorktree($, url, info)
  await update($, pullRequestWorktree, () => root)
  if (info === null || root === null || (await read($, pullRequestSource)) === 'github') {
    return takeGitHubSnapshot($, url, info?.label ?? url)
  }
  const base = await resolveBase($, root, 'branch', `origin/${info.base}`)
  const taken = await takeWorktreeSnapshot($, root, { ref: base.ref, label: `${info.label} / 手元の worktree: ${root} / ${base.label}` })
  // 別の場所から push されたコミットが手元にないと、PR より古い差分になる
  const contained = await git($, root, ['merge-base', '--is-ancestor', info.headSha, 'HEAD'])
  const behind = contained.exitCode === 0 ? null : 'GitHub の PR に、手元の worktree にないコミットがあります'
  return { ...taken, error: [taken.error, behind].filter(message => message !== null).join('。') || null }
}

const findRoot = async ($: EngineInterface, cwd: string | null): Promise<string | null> => {
  try {
    const top = await git($, cwd, ['rev-parse', '--show-toplevel'])
    return top.exitCode === 0 ? firstLine(top.stdout) : null
  } catch {
    // ないディレクトリでは git を起動できない
    return null
  }
}

const takeSnapshot = async (
  $: EngineInterface,
  current: DiffReviewMode,
  chosen: string | null,
  url: string | null,
): Promise<DiffReviewSnapshot> => {
  if (current === 'pr') return takePullRequestSnapshot($, url)
  const dir = await read($, directory)
  const own = await findRoot($, dir)
  // git リポジトリでない場所で PR を見ていたら、branch と uncommitted もその PR の worktree で見せる
  const worktree = own === null && dir === null ? await read($, pullRequestWorktree) : null
  const root = own ?? (worktree === null ? null : await findRoot($, worktree))
  if (root === null) {
    return {
      baseLabel: '-',
      files: [],
      error: `${dir ?? 'ここ'} は git リポジトリの中ではありません。/diff-review <owner>/<repo>#<番号> か /diff-review dir <worktree のパス> で見る場所を指定してください`,
    }
  }
  const base = await resolveBase($, root, current, chosen)
  const branches = current === 'branch' ? await loadBranches($, root) : []
  // セッションの外を見ているときは、コメントを受け取る Claude にも場所が分かるようにする
  const label = dir !== null || worktree !== null ? `${base.label} / ${root}` : base.label
  return { ...(await takeWorktreeSnapshot($, root, { ref: base.ref, label })), branches }
}

let isRefreshing = false

// 見ていたファイルがなくなったら先頭に戻す。残っていれば、その中の位置もそのままにする
const reselect = async ($: EngineInterface, files: readonly DiffReviewFile[]) => {
  const path = await read($, selected)
  if (path !== null && files.some(f => f.path === path)) return
  await update($, selected, () => files[0]?.path ?? null)
  await update($, offset, () => 0)
}

const moveTo = async ($: EngineInterface, path: string | null, rows: number) => {
  await update($, selected, () => path)
  await update($, offset, () => rows)
}

const refresh = async ($: EngineInterface): Promise<void> => {
  if (isRefreshing) return
  isRefreshing = true
  try {
    const next = await takeSnapshot($, await read($, mode), await read($, baseBranch), await read($, pullRequestUrl))
    await update($, snapshot, () => ({ ...next, id: newId() }))
    await reselect($, visibleFiles(next.files, await read($, showGenerated)))
  } finally {
    isRefreshing = false
  }
}

const toggleGenerated = async ($: EngineInterface) => {
  const isShown = !(await read($, showGenerated))
  await update($, showGenerated, () => isShown)
  await reselect($, visibleFiles((await read($, snapshot))?.files ?? [], isShown))
}

// 比較元を変えると行番号がずれるので、展開した行は捨てる
const setBaseBranch = async ($: EngineInterface, value: string | null) => {
  await update($, baseBranch, () => value)
  await update($, mode, () => 'branch')
  await update($, expanded, () => ({}))
}

// 見るディレクトリを変える。比較元のブランチは前のリポジトリのものなので既定に戻す
const setDirectory = async ($: EngineInterface, value: string | null) => {
  await update($, directory, () => value)
  await setBaseBranch($, null)
}

const setPullRequestSource = async ($: EngineInterface, value: DiffReviewPullRequestSource) => {
  await update($, pullRequestSource, () => value)
  await update($, expanded, () => ({}))
  await refresh($)
}

const isPaneOpen = async ($: EngineInterface): Promise<boolean> =>
  (await $.ui.panes()).some(pane => pane.id === PANE)

const setView = async ($: EngineInterface, value: DiffReviewView) => {
  await update($, view, () => value)
  await $.store.set(VIEW_STORE_KEY, value)
}

const toggleSidebar = async ($: EngineInterface) => {
  const isShown = !(await read($, sidebarShown))
  await update($, sidebarShown, () => isShown)
  await $.store.set(SIDEBAR_STORE_KEY, isShown)
}

// 横に置くペインはターミナル幅の 45% までなので、いつもウィンドウ全体に開く。Esc で横に戻ったときのために幅も求めておく
const openPane = ($: EngineInterface) =>
  $.ui.open({ id: PANE, title: 'diff review', focus: true, columns: WANTED_COLUMNS, placement: 'full' })

// 端末の Button はラベルしか描かないので、押せるキーをラベルの頭に出す。キーとラベルがずれないよう両方をここで作る
const keyed = (hotkey: string, label: string) => ({ hotkey, label: `${hotkey}: ${label}` })

const newId = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'diff-review',
      description: 'git の差分をペインで開き、行コメントを Claude に渡す',
      argumentHint: '[branch|uncommitted|pr <url or owner/repo#number>|dir <path>|base <branch>|split|unified|sidebar|generated|close]',
    })
    const saved = await $.store.get(VIEW_STORE_KEY)
    if (saved === 'split' || saved === 'unified') await update($, view, () => saved)
    const savedSidebar = await $.store.get(SIDEBAR_STORE_KEY)
    if (typeof savedSidebar === 'boolean') await update($, sidebarShown, () => savedSidebar)
    // ホットリロードでも session.start が走る。開いたままのペインを新しいコードで描き直す
    $.ui.invalidate('ui.render')
    return next(e)
  })

  on('command.run', { command: 'diff-review' }, async ($, e) => {
    const arg = e.args.trim()
    if (arg === 'close') {
      await $.ui.close({ id: PANE })
      return { text: 'diff-review を閉じました' }
    }
    if (arg === 'branch' || arg === 'uncommitted') {
      await update($, mode, () => arg)
      await update($, expanded, () => ({}))
    }
    // "pr <url>" か "pr <owner>/<repo>#<番号>" で、その PR の差分を見る ("pr" は省ける)。"pr" だけなら前に見た PR に戻る
    const prArg = /^pr(?:\s+(\S+))?$/.exec(arg)
    const url = parsePullRequest(prArg?.[1] ?? arg) ?? (prArg !== null && prArg[1] === undefined ? await read($, pullRequestUrl) : null)
    if (prArg !== null && url === null) return { text: 'diff-review: PR の指定を読めませんでした。https://github.com/<owner>/<repo>/pull/<番号> か <owner>/<repo>#<番号> の形で指定してください' }
    if (url !== null) {
      await update($, pullRequestUrl, () => url)
      await update($, pullRequestSource, () => 'local')
      await update($, mode, () => 'pr')
      await update($, expanded, () => ({}))
    }
    // "dir <path>" で、セッションの外にある worktree などを見る。"dir" だけならセッションのディレクトリに戻す
    const dirArg = /^dir(?:\s+(.+))?$/.exec(arg)
    if (dirArg !== null) {
      const typed = dirArg[1] ?? null
      const path = typed !== null && /^~(?:\/|$)/.test(typed) ? `${(await $.env.get('HOME')) ?? '~'}${typed.slice(1)}` : typed
      const root = path === null ? null : await findRoot($, path)
      if (path !== null && root === null) return { text: `diff-review: ${path} は git リポジトリの中ではありません` }
      await setDirectory($, root)
    }
    // "base origin/feature" で比較元を選ぶ。"base" だけなら既定ブランチに戻す
    const baseArg = /^base(?:\s+(\S+))?$/.exec(arg)
    if (baseArg !== null) await setBaseBranch($, baseArg[1] ?? null)
    if (arg === 'split' || arg === 'unified') await setView($, arg)
    if (arg === 'sidebar') await toggleSidebar($)
    if (arg === 'generated') await update($, showGenerated, isShown => !isShown)

    const opened = await openPane($)
    await refresh($)
    if (!opened.isPlaced) return { text: 'diff-review: ペインを置けませんでした。ターミナルを広げてください' }
    return { text: `diff-review を開きました (${await read($, mode)})` }
  })

  // 編集が入ったターンの終わりに、開いていれば差分を取り直す
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    // GitHub から取った差分は手元の編集では変わらないので、ターンごとに取り直さない。取り直しは「更新」で行う
    const isLocal = (await read($, mode)) !== 'pr' || (await read($, snapshot))?.root != null
    if (isLocal && (await isPaneOpen($))) await refresh($)
    return result
  })

  // ホイールやページ送りのキーで、ペインではなく自前の窓を動かす。窓が端まで来ていたら、ペイン自体のスクロールに任せる
  on('ui.scroll', { requestId: PANE }, async ($, e, next) => {
    if (drawn === null || e.origin.kind !== 'person') return next(e)
    // ページ送りはペインの行数で届くので、窓の行数に読み替える
    const by = Math.abs(e.by) >= e.bodyRows ? Math.sign(e.by) * Math.max(1, drawn.windowRows - 2) : e.by
    const moved = moveBy(drawn.layout, { path: await read($, selected), offset: await read($, offset) }, by, drawn.windowRows)
    if (moved === null) return next(e)
    await moveTo($, moved.path, moved.offset)
    return {}
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    // mobile には Input と Select がないので、端末かデスクトップで開くよう案内だけ出す
    if (e.surface === 'mobile') {
      const { Text } = $.ui.resolve(e)
      return <Text dimColor>diff-review は端末かデスクトップで開いてください</Text>
    }
    const { Box, Text, Button, Input, Select } = $.ui.resolve(e)
    const current = await read($, mode)
    const snap = await read($, snapshot)
    const position = { path: await read($, selected), offset: await read($, offset) }
    // $.state はリロードをまたいで残るので、行範囲になる前の形で保存されたコメントは捨てる
    const notes = (await read($, comments)).filter(note => typeof note.start === 'number')
    const aimed = await read($, target)
    const closedDirs = await read($, collapsed)
    const shape = await read($, view)
    const opened = await read($, expanded)
    const chosenBase = await read($, baseBranch)
    const hasPullRequest = (await read($, pullRequestUrl)) !== null
    const hasWorktree = current === 'pr' && (await read($, pullRequestWorktree)) !== null
    const isFromGitHub = (await read($, pullRequestSource)) === 'github'
    const sourceLabel = isFromGitHub ? '手元の差分を見る' : 'GitHub の差分を見る'
    const isGeneratedShown = await read($, showGenerated)
    const files = visibleFiles(snap?.files ?? [], isGeneratedShown)
    const generatedCount = (snap?.files ?? []).filter(f => f.isGenerated === true).length
    const columns = Math.max(40, e.props.bodyColumns)
    const isWideEnough = columns >= SIDEBAR_MIN_COLUMNS
    const isSidebarShown = await read($, sidebarShown)
    const hasSidebar = isWideEnough && isSidebarShown
    const noteCount = new Map<string, number>()
    for (const note of notes) noteCount.set(note.path, (noteCount.get(note.path) ?? 0) + 1)
    const sidebarTitle = `変更ファイル (${files.length})`
    const tree = buildTree(files, closedDirs).map(row => {
      const indent = '  '.repeat(row.depth)
      if (row.kind === 'dir') return { row, label: `${indent}${row.isCollapsed ? '+' : '-'} ${row.name}`, suffix: '', added: '', removed: '', mark: '', gen: '' }
      const count = noteCount.get(row.path) ?? 0
      const added = ` +${row.file.added}`
      const removed = row.file.isUntracked ? ' new' : ` -${row.file.removed}`
      const mark = count > 0 ? ` *${count}` : ''
      const gen = row.file.isGenerated === true ? ' gen' : ''
      return { row, label: `${indent}  ${row.name}`, suffix: added + removed + mark + gen, added, removed, mark, gen }
    })
    const sideWidth = hasSidebar ? sidebarWidth([sidebarTitle, ...tree.map(t => t.label + t.suffix)], columns) : 0
    const diffWidth = hasSidebar ? columns - sideWidth - 1 : columns
    const half = Math.floor((diffWidth - 1) / 2)
    const unifiedGutter = (GUTTER - 1) * 2 + 2

    // 差分の窓に使える行数。ペインの行数から、窓の上下にいつも出ている行 (ボタンの行、比較元、base、入力欄、コメントの一覧など) を引く
    const headRows = shape === 'split' ? 3 : 2
    const generatedLabel = isGeneratedShown ? `生成ファイルを隠す (${generatedCount})` : `生成ファイルを表示 (${generatedCount})`
    // いちばん上のボタンの行は、幅が足りないと最後のボタンが2行に折り返す。端末のボタンは "[ ラベル ]" と描かれ、間は1セル空く
    const toolbar = [
      'b: branch',
      'u: uncommitted',
      ...(hasPullRequest ? ['PR'] : []),
      ...(hasWorktree ? [`o: ${sourceLabel}`] : []),
      'r: 更新',
      'p: split',
      'n: unified',
      ...(isWideEnough ? ['f: ファイル一覧'] : []),
      ...(generatedCount > 0 ? [`g: ${generatedLabel}`] : []),
      ...(e.props.placement !== 'full' ? ['m: 全画面'] : []),
      'q: 閉じる',
    ]
    const separators = generatedCount > 0 ? 3 : 2
    const toolbarWidth = toolbar.reduce((sum, label) => sum + displayWidth(label) + 5, 0) + separators * 2 - 1
    const chromeRows =
      (toolbarWidth > columns ? 3 : 2) + (current === 'branch' ? 1 : 0) + (snap?.error != null ? 1 : 0) + (hasSidebar ? 0 : 1) + headRows + 3 + notes.length
    const windowRows = Math.max(5, e.props.scroll.bodyRows - chromeRows)

    const optionsOf = (isTinted: boolean): LayoutOptions => ({
      shape,
      bodyWidth: shape === 'split' ? half - GUTTER : diffWidth - unifiedGutter,
      commentWidth: diffWidth,
      expanded: opened,
      notes,
      target: aimed,
      isTinted,
    })
    // 行数に効くものが変わったら数え直す。取り直した差分は id が変わる
    const sigOf = (one: DiffReviewFile): string =>
      JSON.stringify([
        snap?.id ?? null,
        shape,
        diffWidth,
        notes.filter(note => note.path === one.path),
        aimed !== null && aimed.isEditing && aimed.path === one.path ? aimed : null,
        Object.entries(opened).filter(([key]) => key.startsWith(`${one.path}\u0000`)),
      ])
    const counts = files.map(one => {
      const sig = sigOf(one)
      const cached = rowCounts.get(one.path)
      if (snap?.id !== undefined && cached?.sig === sig) return cached.count
      const count = countRows(fileItems(one, optionsOf(false)))
      rowCounts.set(one.path, { sig, count })
      return count
    })
    for (const known of [...rowCounts.keys()]) if (!files.some(f => f.path === known)) rowCounts.delete(known)
    const layout = makeLayout(files.map(f => f.path), counts)
    drawn = { layout, windowRows }
    const top = topOf(layout, position)
    const path = positionAt(layout, top).path
    const fileIndex = files.findIndex(f => f.path === path)
    const file = files[fileIndex] ?? null
    const shown = windowItems(layout, top, windowRows, index => {
      const one = files[index]
      return one === undefined ? [] : fileItems(one, optionsOf(true))
    })

    const noted = new Set<string>()
    for (const note of notes) {
      for (let line = note.start; line <= note.end; line++) noted.add(`${note.path}\u0000${note.side}${line}`)
    }
    const hasNoteAt = (notePath: string, side: DiffReviewSide, line: number) => noted.has(`${notePath}\u0000${side}${line}`)

    const setMode = (value: DiffReviewMode) => async () => {
      await update($, mode, () => value)
      await update($, expanded, () => ({}))
      await refresh($)
    }

    const aim = async (aimPath: string, side: DiffReviewSide, line: number) => {
      const next = nextTarget(aimed, aimPath, side, line)
      await update($, target, () => next)
      if (!next.isEditing) return
      // フォーカスを移せない場面 (ペインがキーを持っていない等) でも入力欄は開いたままにする
      await $.ui.focus({ requestId: PANE, key: INLINE_INPUT }).catch(() => undefined)
    }

    // 1行ぶんの本文。色の付く字句だけを入れ子の Text にし、ほかは地の文字色で描く
    const body = (line: readonly Span[], bg: string, isTarget: boolean) => (
      <Text color={FG} backgroundColor={bg} bold={isTarget} wrap="truncate-end">
        {line.map(part => (part.kind === 'plain' ? part.text : <Text color={TOKEN_COLOR[part.kind]}>{part.text}</Text>))}
      </Text>
    )

    // 行番号のボタン。ほかのファイルの同じ行番号と区別できるよう、キーにパスを入れる
    const lineButton = (linePath: string, side: DiffReviewSide, no: number, isLit: boolean) => (
      <Button
        key={`ln-${side}-${no}:${linePath}`}
        label={String(no).padStart(GUTTER - 1)}
        plain
        dimColor={!isLit}
        onPress={() => aim(linePath, side, no)}
      />
    )

    const splitSide = (sidePath: string, side: DiffReviewSide, value: SplitSide | null) => {
      if (value === null) return <Text backgroundColor={EMPTY_BG}>{' '.repeat(half)}</Text>
      const { cell } = value
      const isTarget = isInRange(aimed, sidePath, side, cell.no)
      const hasNote = hasNoteAt(sidePath, side, cell.no)
      const tone = cell.kind === 'ctx' ? undefined : DIFF_BG[cell.kind]
      const bg = isTarget ? SELECTED_BG : (tone?.line ?? CANVAS_BG)
      const numBg = isTarget ? SELECTED_BG : (tone?.num ?? CANVAS_BG)
      return (
        <Box width={half} flexDirection="row" backgroundColor={bg}>
          {value.isFirst ? (
            <Box backgroundColor={numBg}>{lineButton(sidePath, side, cell.no, tone !== undefined || isTarget || hasNote)}</Box>
          ) : (
            <Text backgroundColor={numBg}>{' '.repeat(GUTTER - 1)}</Text>
          )}
          <Text color={isTarget ? 'cyan' : 'yellow'} backgroundColor={numBg} bold={isTarget}>
            {value.isFirst && isTarget ? '>' : value.isFirst && hasNote ? '*' : ' '}
          </Text>
          {body(value.spans, bg, isTarget)}
        </Box>
      )
    }

    // unified は変更前と変更後の行番号を2列並べ、どちらを押してもその側の行を選ぶ
    const unifiedLine = (linePath: string, item: Extract<DiffItem, { kind: 'unified' }>) => {
      const isTarget =
        (item.oldNo !== null && isInRange(aimed, linePath, 'L', item.oldNo)) ||
        (item.newNo !== null && isInRange(aimed, linePath, 'R', item.newNo))
      const hasNote =
        (item.oldNo !== null && hasNoteAt(linePath, 'L', item.oldNo)) || (item.newNo !== null && hasNoteAt(linePath, 'R', item.newNo))
      const tone = item.tone === 'ctx' ? undefined : DIFF_BG[item.tone]
      const bg = isTarget ? SELECTED_BG : (tone?.line ?? CANVAS_BG)
      const numBg = isTarget ? SELECTED_BG : (tone?.num ?? CANVAS_BG)
      const isLit = tone !== undefined || isTarget || hasNote
      const number = (side: DiffReviewSide, no: number | null) =>
        no === null ? (
          <Text backgroundColor={numBg}>{' '.repeat(GUTTER - 1)}</Text>
        ) : (
          <Box backgroundColor={numBg}>{lineButton(linePath, side, no, isLit)}</Box>
        )
      return (
        <Box flexDirection="row" backgroundColor={bg}>
          {item.isFirst ? (
            [number('L', item.oldNo), <Text backgroundColor={numBg}> </Text>, number('R', item.newNo)]
          ) : (
            <Text backgroundColor={numBg}>{' '.repeat(unifiedGutter - 1)}</Text>
          )}
          <Text color={isTarget ? 'cyan' : 'yellow'} backgroundColor={numBg} bold={isTarget}>
            {item.isFirst && isTarget ? '>' : item.isFirst && hasNote ? '*' : ' '}
          </Text>
          {body(item.spans, bg, isTarget)}
        </Box>
      )
    }

    const submitInline = async (value: string) => {
      const text = value.trim()
      if (aimed === null || !aimed.isEditing || text === '') return
      const { path: notePath, side, start, end } = aimed
      const note: DiffReviewComment = { id: newId(), path: notePath, side, start, end, body: text }
      await update($, comments, list => [...list, note])
      await update($, target, () => null)
    }

    // 高さは EDITOR_ROWS 行 (枠線2行、見出し、入力欄、キャンセル)
    const inlineEditor = (aimedAt: DiffReviewTarget) => (
      <Box flexDirection="column" height={EDITOR_ROWS} marginLeft={GUTTER + 1} borderStyle="round" borderColor="cyan" paddingX={1}>
        <Text dimColor wrap="truncate-end">
          {aimedAt.path}:{lineLabel(aimedAt.start, aimedAt.end)} ({aimedAt.side === 'L' ? '変更前' : '変更後'}) にコメント
        </Text>
        <Input key={INLINE_INPUT} placeholder="コメントを書いて Enter" submitLabel="追加" autoFocus onSubmit={submitInline} />
        <Box flexDirection="row">
          <Button key="inline-cancel" label="キャンセル" plain dimColor onPress={() => update($, target, () => null)} />
        </Box>
      </Box>
    )

    const expand = (key: string, topRows: number, bottomRows: number) =>
      update($, expanded, all => ({ ...all, [key]: { top: topRows, bottom: bottomRows } }))

    // hunk のヘッダ行。前に隠れた行があれば、GitHub と同じく展開ボタンを並べる
    const hunkHeader = (hunkPath: string, index: number, header: string, buttons: readonly ExpandButton[]) => {
      const used = buttons.reduce((sum, button) => sum + displayWidth(button.label) + 1, 0)
      return (
        <Box flexDirection="row" backgroundColor={HUNK_BG}>
          <Text backgroundColor={HUNK_NUM_BG}>{' '.repeat(GUTTER)}</Text>
          {buttons.flatMap(button => [
            <Text backgroundColor={HUNK_BG}> </Text>,
            <Button
              key={`expand-${index}-${button.id}:${hunkPath}`}
              label={button.label}
              plain
              onPress={() => expand(expansionKey(hunkPath, index), button.top, button.bottom)}
            />,
          ])}
          <Text color={MUTED} backgroundColor={HUNK_BG}>
            {fillWidth(` ${header}`, diffWidth - GUTTER - used)}
          </Text>
        </Box>
      )
    }

    // ファイルの先頭の行。スクロールしていくと、ここから次のファイルの差分が始まる
    const fileHeader = (one: DiffReviewFile) => {
      const added = ` +${one.added}`
      const removed = one.isUntracked ? ' new' : ` -${one.removed}`
      const gen = one.isGenerated === true ? ' gen ' : ' '
      return (
        <Box flexDirection="row" backgroundColor={FILE_HEADER_BG}>
          <Text bold color={FG} backgroundColor={FILE_HEADER_BG}>
            {fillWidth(` ${one.path}`, Math.max(4, diffWidth - displayWidth(added + removed + gen)))}
          </Text>
          <Text color="green" backgroundColor={FILE_HEADER_BG}>
            {added}
          </Text>
          <Text color={one.isUntracked ? 'cyan' : 'red'} backgroundColor={FILE_HEADER_BG}>
            {removed}
          </Text>
          <Text dimColor backgroundColor={FILE_HEADER_BG}>
            {gen}
          </Text>
        </Box>
      )
    }

    const draw = ({ path: itemPath, item }: { path: string; item: DiffItem }) => {
      if (item.kind === 'file') return fileHeader(item.file)
      if (item.kind === 'info') return <Text dimColor wrap="truncate-end">{item.text}</Text>
      if (item.kind === 'hunk') return hunkHeader(itemPath, item.index, item.header, item.buttons)
      if (item.kind === 'unified') return unifiedLine(itemPath, item)
      if (item.kind === 'comment') return <Text color="yellow" wrap="truncate-end">{item.text}</Text>
      if (item.kind === 'editor') return aimed === null ? <Text> </Text> : inlineEditor(aimed)
      if (item.kind === 'blank') return <Text> </Text>
      return (
        <Box flexDirection="row">
          {splitSide(itemPath, 'L', item.left)}
          <Text color={MUTED} backgroundColor={CANVAS_BG}>│</Text>
          {splitSide(itemPath, 'R', item.right)}
        </Box>
      )
    }

    const submitComment = async (value: string) => {
      if (file === null) {
        $.ui.toast('diff-review: ファイルを選んでからコメントしてください')
        return
      }
      const parsed = parseCommentInput(value)
      if (parsed === null) {
        $.ui.toast('diff-review: "R12 本文" の形で入力してください (L=変更前, R=変更後)')
        return
      }
      const note: DiffReviewComment = { id: newId(), path: file.path, ...parsed }
      await update($, comments, list => [...list, note])
    }

    // 選んだファイルの先頭まで窓を動かす
    const selectFile = async (value: string) => {
      await moveTo($, value, 0)
      await update($, target, () => null)
    }

    const stepFile = (by: number) => async () => {
      const next = files[Math.max(0, Math.min(files.length - 1, fileIndex + by))]
      if (next !== undefined) await selectFile(next.path)
    }

    const toggleDir = (dir: string) =>
      update($, collapsed, list => (list.includes(dir) ? list.filter(d => d !== dir) : [...list, dir]))

    const sidebar = () => {
      // 枠線の左右2セルを除いた幅
      const inner = sideWidth - 2
      // 差分の窓と同じ高さに収める。入りきらないときは、いま見ているファイルの前後を出す
      const rows = Math.max(1, headRows + windowRows - 3)
      const start = sliceStart(tree.length, rows, tree.findIndex(t => t.row.kind === 'file' && t.row.path === path))
      return (
        <Box flexDirection="column" width={sideWidth} borderStyle="round" borderDimColor>
          <Text bold>
            {fillWidth(sidebarTitle, inner)}
          </Text>
          {tree.slice(start, start + rows).map(({ row, label, suffix, added, removed, mark, gen }) => {
            if (row.kind === 'dir') {
              return (
                <Button
                  key={`dir-${row.path}`}
                  label={fillWidth(label, inner)}
                  plain
                  dimColor
                  onPress={() => toggleDir(row.path)}
                />
              )
            }
            const isCurrent = row.path === path
            const bg = isCurrent ? CURRENT_FILE_BG : undefined
            const nameWidth = inner - displayWidth(suffix)
            return (
              <Box flexDirection="row" key={`file-row-${row.path}`} backgroundColor={bg}>
                <Button
                  key={`file-${row.path}`}
                  label={fillWidth(label, Math.max(4, nameWidth))}
                  plain
                  dimColor={!isCurrent}
                  onPress={() => selectFile(row.path)}
                />
                <Text color="green" backgroundColor={bg}>
                  {added}
                </Text>
                <Text color={row.file.isUntracked ? 'cyan' : 'red'} backgroundColor={bg}>
                  {removed}
                </Text>
                {mark !== '' && (
                  <Text color="yellow" backgroundColor={bg}>
                    {mark}
                  </Text>
                )}
                {gen !== '' && (
                  <Text dimColor backgroundColor={bg}>
                    {gen}
                  </Text>
                )}
              </Box>
            )
          })}
        </Box>
      )
    }

    const diffColumn = () => (
      <Box flexDirection="column" width={diffWidth}>
        <Box flexDirection="row" gap={1}>
          <Button key="prev-file" {...keyed('k', '前')} onPress={stepFile(-1)} />
          <Button key="next-file" {...keyed('j', '次')} onPress={stepFile(1)} />
          <Text bold wrap="truncate-end">
            {path} ({fileIndex + 1}/{files.length})
          </Text>
        </Box>
        {aimed !== null && !aimed.isEditing ? (
          <Box flexDirection="row" gap={1}>
            <Text color="cyan" wrap="truncate-end">
              {aimed.path}:{aimed.side}
              {aimed.start} を起点に選択中。同じ行をもう一度押すと1行、同じ側の別の行を押すと範囲でコメントできます
            </Text>
            <Button key="anchor-cancel" label="選択解除" plain dimColor onPress={() => update($, target, () => null)} />
          </Box>
        ) : (
          <Text dimColor wrap="truncate-end">スクロールで次のファイルへ続きます。行番号を2回押すとコメントできます (同じ行を2回で1行、別の行で範囲)</Text>
        )}
        {shape === 'split' && (
          <Box flexDirection="row">
            <Box width={half}>
              <Text bold>変更前</Text>
            </Box>
            <Text dimColor>│</Text>
            <Box width={half}>
              <Text bold>変更後</Text>
            </Box>
          </Box>
        )}
        {shown.map(draw)}
      </Box>
    )

    const send = async () => {
      if (notes.length === 0) {
        $.ui.toast('diff-review: コメントがありません')
        return
      }
      await $.prompt.fill({ text: formatComments(notes, snap?.baseLabel ?? '-'), mode: 'replace' })
      await update($, comments, () => [])
      $.ui.toast('diff-review: コメントをプロンプトに入れました。Enter で送信できます')
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Button key="mode-branch" {...keyed('b', 'branch')} variant={current === 'branch' ? 'primary' : undefined} onPress={setMode('branch')} />
          <Button
            key="mode-uncommitted"
            {...keyed('u', 'uncommitted')}
            variant={current === 'uncommitted' ? 'primary' : undefined}
            onPress={setMode('uncommitted')}
          />
          {hasPullRequest && <Button key="mode-pr" label="PR" variant={current === 'pr' ? 'primary' : undefined} onPress={setMode('pr')} />}
          {hasWorktree && (
            <Button key="pr-source" {...keyed('o', sourceLabel)} onPress={() => setPullRequestSource($, isFromGitHub ? 'local' : 'github')} />
          )}
          <Button key="refresh" {...keyed('r', '更新')} onPress={() => refresh($)} />
          <Text dimColor>|</Text>
          <Button key="view-split" {...keyed('p', 'split')} variant={shape === 'split' ? 'primary' : undefined} onPress={() => setView($, 'split')} />
          <Button key="view-unified" {...keyed('n', 'unified')} variant={shape === 'unified' ? 'primary' : undefined} onPress={() => setView($, 'unified')} />
          {isWideEnough && (
            <Button key="sidebar" {...keyed('f', 'ファイル一覧')} variant={isSidebarShown ? 'primary' : undefined} onPress={() => toggleSidebar($)} />
          )}
          {generatedCount > 0 && <Text dimColor>|</Text>}
          {generatedCount > 0 && (
            <Button
              key="generated"
              {...keyed('g', generatedLabel)}
              variant={isGeneratedShown ? 'primary' : undefined}
              onPress={() => toggleGenerated($)}
            />
          )}
          <Text dimColor>|</Text>
          {/* Esc やプロンプトへの入力で会話の横に戻ったときだけ出す。開き直すとウィンドウ全体に戻る */}
          {e.props.placement !== 'full' && <Button key="full" {...keyed('m', '全画面')} onPress={() => openPane($)} />}
          <Button key="close" {...keyed('q', '閉じる')} onPress={() => $.ui.close({ id: PANE })} />
        </Box>
        {current === 'branch' && (
          <Select
            key="base"
            label="比較元"
            value={chosenBase ?? DEFAULT_BASE}
            options={limitOptions(
              [
                { value: DEFAULT_BASE, label: '既定ブランチ (origin/HEAD)' },
                // コマンドで一覧にないものを指定したときも、選んだものが見えるように足す
                ...(chosenBase !== null && !(snap?.branches ?? []).includes(chosenBase) ? [chosenBase] : []).map(b => ({ value: b, label: b })),
                ...(snap?.branches ?? []).map(b => ({ value: b, label: b })),
              ],
              chosenBase ?? DEFAULT_BASE,
            )}
            onSelect={async value => {
              await setBaseBranch($, value === DEFAULT_BASE ? null : value)
              await refresh($)
            }}
          />
        )}
        <Text dimColor wrap="truncate-end">
          base: {snap?.baseLabel ?? '読み込み中...'}
        </Text>
        {snap?.error != null && <Text color="red">{snap.error}</Text>}
        {snap !== null && snap.files.length === 0 && snap.error === null && <Text dimColor>差分はありません</Text>}
        {snap !== null && snap.files.length > 0 && files.length === 0 && (
          <Text dimColor>自動生成ファイルの差分だけです (g で表示)</Text>
        )}
        {files.length > 0 && hasSidebar && (
          <Box flexDirection="row" gap={1}>
            {sidebar()}
            {diffColumn()}
          </Box>
        )}
        {files.length > 0 && !hasSidebar && (
          <Box flexDirection="column">
            <Select
              key="file"
              label="file"
              value={path ?? undefined}
              options={limitOptions(
                files.map(f => ({
                  value: f.path,
                  label: `${f.path}  +${f.added} -${f.removed}${f.isUntracked ? ' (untracked)' : ''}${f.isGenerated === true ? ' (generated)' : ''}`,
                })),
                path,
              )}
              onSelect={selectFile}
            />
            {diffColumn()}
          </Box>
        )}
        <Box marginTop={1} flexDirection="column">
          <Input
            key="comment"
            label="行指定"
            placeholder="R12 本文 / L3-5 本文 (L=変更前の行, R=変更後の行, 省略時 R)"
            submitLabel="追加"
            onSubmit={submitComment}
          />
          {notes.map(note => (
            <Box flexDirection="row" gap={1} key={`note-${note.id}`}>
              <Button key={`del-${note.id}`} label="x" plain dimColor onPress={() => update($, comments, list => list.filter(n => n.id !== note.id))} />
              <Text wrap="truncate-end">
                {note.path}:{note.side}
                {lineLabel(note.start, note.end)} {note.body}
              </Text>
            </Box>
          ))}
          <Box flexDirection="row" gap={1}>
            <Button key="send" {...keyed('s', `Claude に渡す (${notes.length})`)} variant="primary" onPress={send} />
            <Button key="clear" label="コメントを消す" onPress={() => update($, comments, () => [])} />
          </Box>
        </Box>
      </Box>
    )
  })
}
