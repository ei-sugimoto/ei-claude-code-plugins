import type { Register, RenderSurface } from 'claude-code'

import { SCRIPT, stdinOf } from './clipboard'
import { columnWidths, isOpenable, linkSuffix, parseBlocks, parseInline, plainText, runsOf, widthOf, wrapRuns } from './markdown'
import type { Block, Inline } from './markdown'
import { copyCode, copyTable } from './slack'
import type { Copied } from './slack'

// 配色。変えたいときはここだけ直す。
const COLORS = {
  heading: '#fab387',
  bold: '#f38ba8',
  code: '#a6e3a1',
  bullet: '#94e2d5',
  tableHeader: '#f9e2af',
  link: '#89b4fa',
  linkHover: '#45475a',
  // 帯の色はテーマの色に合わせる
  userBackground: 'userMessageBackground',
} as const

// 返答と発言に使う幅の、画面に対する割合。残りは右の余白にする。
const CONTENT_RATIO = 0.7
const rightMargin = (columns: number): number => columns - Math.round(columns * CONTENT_RATIO)

// これより長い本文は、描画を軽くするためエンジンに任せる
const MAX_LENGTH = 50000
// work-report mod が会話側で畳む見出し。ここで描くと畳まれなくなるので、エンジン側へ渡す。
const WORK_REPORT = /^## 作業レポート[ \t]*$/m

// ボタンに結果を出しておく時間
const COPIED_MS = 2000
// URL の枠で、コピーのボタンに使う桁数。結果の表示が入る幅にする。
const LINK_BUTTON = 14

export const register: Register = on => {
  // 押したボタンに出している結果。キーは requestId とブロックの番号
  const results = new Map<string, { label: string }>()

  on('ui.render', { component: 'UserMessage' }, ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.origin.kind !== 'composer') return next(e)
    if (e.props.text.trim() === '' || e.props.text.length > MAX_LENGTH) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    const margin = rightMargin(e.viewport?.columns ?? 80)

    return (
      <Box flexDirection="row" width="100%" paddingY={1} paddingRight={margin} backgroundColor={COLORS.userBackground}>
        <Box flexShrink={0} width={2}>
          <Text bold>›</Text>
        </Box>
        <Box flexGrow={1} flexShrink={1}>
          <Text>{e.props.text}</Text>
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'AssistantMessage' }, ($, e, next) => {
    const { text, isSummary, isFirstOfReply } = e.props
    if (e.surface !== 'terminal' || isSummary === true) return next(e)
    if (text.trim() === '' || text.length > MAX_LENGTH || WORK_REPORT.test(text)) return next(e)
    const { Box, Text, Link, Markdown, Button } = $.ui.resolve(e)
    const viewportColumns = e.viewport?.columns ?? 80
    const margin = rightMargin(viewportColumns)
    // 左の印の2桁、右の余白、端の2桁を引く
    const columns = Math.max(20, viewportColumns - margin - 4)

    const inline = (nodes: readonly Inline[]): JSX.Element[] =>
      nodes.map(node => {
        switch (node.kind) {
          case 'text':
            return <Text>{node.text}</Text>
          case 'code':
            return <Text color={COLORS.code}>{node.text}</Text>
          case 'bold':
            return (
              <Text bold color={COLORS.bold}>
                {inline(node.children)}
              </Text>
            )
          case 'italic':
            return <Text italic>{inline(node.children)}</Text>
          case 'strike':
            return <Text strikethrough>{inline(node.children)}</Text>
          case 'link':
            return isOpenable(node.href) ? (
              <Text color={COLORS.link}>
                <Link href={node.href} label={plainText(node.children)} />
              </Text>
            ) : (
              <Text>
                {inline(node.children)}
                <Text dimColor>{linkSuffix(node)}</Text>
              </Text>
            )
        }
      })

    const table = (header: readonly string[], rows: readonly (readonly string[])[]): JSX.Element => {
      const cells = [header, ...rows].map(row => row.map(cell => parseInline(cell)))
      // 列ごとに左右1桁の余白、列の間に2桁
      const widths = columnWidths(
        cells.map(row => row.map(plainText)),
        columns - header.length * 2 - (header.length - 1) * 2,
      )

      return (
        <Box flexDirection="column">
          {cells.flatMap((row, r) => {
            const line = (
              <Box flexDirection="row" columnGap={2}>
                {row.map((cell, n) => (
                  <Box flexShrink={0} width={(widths[n] ?? 1) + 2} paddingX={1}>
                    {r === 0 ? (
                      <Text bold color={COLORS.tableHeader}>
                        {plainText(cell)}
                      </Text>
                    ) : (
                      <Text>{inline(cell)}</Text>
                    )}
                  </Box>
                ))}
              </Box>
            )
            if (r === cells.length - 1) return [line]
            const rule = widths.map(w => '─'.repeat(w + 2)).join('  ')

            return [line, r === 0 ? <Text color="inactive">{rule}</Text> : <Text color="subtle">{rule}</Text>]
          })}
        </Box>
      )
    }

    const copyButton = (key: string, write: (surface: RenderSurface) => Promise<string>): JSX.Element => {
      const id = `${e.requestId}:${key}`
      const label = results.get(id)?.label

      return (
        <Button
          key={key}
          dimColor={label === undefined}
          onPress={async press => {
            const shown = { label: await write(press.surface) }
            results.set(id, shown)
            $.ui.invalidate('ui.render')
            void $.clock.sleep(COPIED_MS).then(
              () => {
                // 続けて押されたときは、後の結果を残す
                if (results.get(id) !== shown) return
                results.delete(id)
                $.ui.invalidate('ui.render')
              },
              // 待つ間に mod が読み直されると sleep は失敗するが、結果も一緒に消えるので何もしなくてよい
              () => undefined,
            )
          }}
        >
          {label ?? 'コピー'}
        </Button>
      )
    }

    // ボタンを押せるのも、マウスを乗せたことが分かるのも全画面表示のときだけなので、それ以外では出さない
    const isFullscreen = e.viewport?.isFullscreen === true

    const withCopy = (body: JSX.Element, n: number, copied: Copied): JSX.Element =>
      !isFullscreen ? (
        body
      ) : (
        <Box flexDirection="column">
          {body}
          <Box flexDirection="row">
            {copyButton(`copy:${n}`, async surface => {
              const ran = await $.process
                .run(['osascript', '-l', 'JavaScript', '-e', SCRIPT], { stdin: stdinOf(copied), timeoutMs: 10000 })
                .catch(() => undefined)
              if (ran?.exitCode === 0) return '✓ コピー'

              // macOS 以外など、書式ごと書き込めないときは文字だけを入れる
              return (await $.ui.copy({ text: copied.plain, surface })).isCopied ? '✓ 文字だけ' : '✗ 失敗'
            })}
          </Box>
        </Box>
      )

    const openUrl = async (url: string): Promise<void> => {
      // macOS は open、Linux は xdg-open。url は isOpenable を通った http(s) だけ
      for (const command of ['open', 'xdg-open']) {
        const ran = await $.process.run([command, url], { timeoutMs: 10000 }).catch(() => undefined)
        if (ran?.exitCode === 0) return
      }
      $.ui.toast('リンクを開けませんでした')
    }

    // リンクのすぐ上に出す枠。リンクの Box の子なので、枠に入っている間も消えない。
    // 下に出すと後ろの行に上書きされるので、上に出す。start はリンクの始まる桁で、枠が右端を越える分は左へずらす。
    const linkCard = (key: string, url: string, start: number, room: number): JSX.Element => {
      const width = Math.min(room, url.length + LINK_BUTTON)
      const height = Math.ceil(url.length / Math.max(1, width - LINK_BUTTON))

      return (
        <Box
          position="absolute"
          top={-height}
          left={Math.min(0, room - start - width)}
          width={width}
          height={height}
          flexDirection="row"
          backgroundColor={COLORS.userBackground}
          display="none"
          hover={{ display: 'flex' }}
        >
          <Box flexShrink={0} width={LINK_BUTTON}>
            {copyButton(`link:${key}`, async surface =>
              (await $.ui.copy({ text: url, surface })).isCopied ? '✓ コピー' : '✗ 失敗',
            )}
          </Box>
          <Box flexGrow={1} flexShrink={1}>
            <Text color={COLORS.link}>{url}</Text>
          </Box>
        </Box>
      )
    }

    // 文の途中の Text はマウスに反応しないので、リンクを含む文は自分で折り返し、リンクを1つずつ Box にする。
    const prose = (id: string, source: string, room: number): JSX.Element => {
      const nodes = parseInline(source)
      const runs = runsOf(nodes)
      if (!isFullscreen || !runs.some(run => run.href !== undefined)) return <Text>{inline(nodes)}</Text>

      return (
        <Box flexDirection="column">
          {wrapRuns(runs, room).map((line, l) => {
            let column = 0

            return (
              <Box flexDirection="row" height={1}>
                {line.map((run, r) => {
                  const start = column
                  column += widthOf(run.text)
                  const { text: shown, href, ...style } = run
                  if (href === undefined) {
                    const color = style.code ? COLORS.code : style.bold ? COLORS.bold : undefined

                    return (
                      <Box flexShrink={0}>
                        <Text
                          bold={style.bold === true}
                          italic={style.italic === true}
                          strikethrough={style.strike === true}
                          dimColor={style.dim === true}
                          {...(color === undefined ? {} : { color })}
                        >
                          {shown}
                        </Text>
                      </Box>
                    )
                  }
                  const key = `${id}:${l}:${r}`

                  // Link を使うと Claude Code 本体も URL を重ねて出すので、押すと開く枠なしのボタンで描く
                  return (
                    <Box key={`hover:${key}`} flexShrink={0}>
                      <Button key={`open:${key}`} plain onPress={() => openUrl(href)}>
                        <Text
                          underline
                          bold={style.bold === true}
                          color={COLORS.link}
                          // 枠に入っている間も、どのリンクの枠かが分かるようにする
                          hover={{ backgroundColor: COLORS.linkHover }}
                        >
                          {shown}
                        </Text>
                      </Button>
                      {linkCard(key, href, start, room)}
                    </Box>
                  )
                })}
              </Box>
            )
          })}
        </Box>
      )
    }

    const block = (b: Block, n: number): JSX.Element => {
      switch (b.kind) {
        case 'heading':
          return (
            <Text bold color={COLORS.heading}>
              {'#'.repeat(b.level) + ' ' + plainText(parseInline(b.text))}
            </Text>
          )
        case 'paragraph':
          return prose(String(n), b.text, columns)
        case 'rule':
          return <Text color="subtle">{'─'.repeat(Math.min(columns, 40))}</Text>
        case 'list':
          return (
            // 段落の間と同じだけ空ける
            <Box flexDirection="column" rowGap={1}>
              {b.items.map((item, i) => (
                <Box flexDirection="row" paddingLeft={item.depth * 2}>
                  <Box flexShrink={0} width={item.marker.length + 1}>
                    <Text color={COLORS.bullet}>{item.marker}</Text>
                  </Box>
                  <Box flexGrow={1} flexShrink={1}>
                    {prose(`${n}:${i}`, item.text, Math.max(1, columns - item.depth * 2 - item.marker.length - 1))}
                  </Box>
                </Box>
              ))}
            </Box>
          )
        case 'table':
          return withCopy(table(b.header, b.rows), n, copyTable(b))
        case 'fence':
          return withCopy(<Markdown text={b.text} />, n, copyCode(b.source))
        case 'raw':
          return <Markdown text={b.text} />
      }
    }

    return (
      <Box flexDirection="row" width="100%" paddingRight={margin}>
        <Box flexShrink={0} width={2}>
          <Text dimColor>{isFirstOfReply ? '•' : ' '}</Text>
        </Box>
        <Box flexDirection="column" flexGrow={1} flexShrink={1} rowGap={1}>
          {parseBlocks(text).map(block)}
        </Box>
      </Box>
    )
  })
}
