import type { Register } from 'claude-code'

import { SCRIPT, stdinOf } from './clipboard'
import { columnWidths, isOpenable, linkSuffix, parseBlocks, parseInline, plainText } from './markdown'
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

export const register: Register = on => {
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

    // 押せるのは全画面表示のときだけなので、それ以外では出さない
    const withCopy = (body: JSX.Element, n: number, copied: Copied): JSX.Element => {
      if (e.viewport?.isFullscreen !== true) return body

      return (
        <Box flexDirection="column">
          {body}
          <Box flexDirection="row">
            <Button
              key={`copy:${n}`}
              dimColor
              onPress={async press => {
                const ran = await $.process
                  .run(['osascript', '-l', 'JavaScript', '-e', SCRIPT], { stdin: stdinOf(copied), timeoutMs: 10000 })
                  .catch(() => undefined)
                // macOS 以外など、書式ごと書き込めないときは文字だけを入れる
                const isCopied =
                  ran?.exitCode === 0 || (await $.ui.copy({ text: copied.plain, surface: press.surface })).isCopied
                $.ui.toast(
                  !isCopied ? 'コピーできませんでした' : ran?.exitCode === 0 ? 'コピーしました' : '文字だけをコピーしました',
                )
              }}
            >
              コピー
            </Button>
          </Box>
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
          return <Text>{inline(parseInline(b.text))}</Text>
        case 'rule':
          return <Text color="subtle">{'─'.repeat(Math.min(columns, 40))}</Text>
        case 'list':
          return (
            <Box flexDirection="column">
              {b.items.map(item => (
                <Box flexDirection="row" paddingLeft={item.depth * 2}>
                  <Box flexShrink={0} width={item.marker.length + 1}>
                    <Text color={COLORS.bullet}>{item.marker}</Text>
                  </Box>
                  <Box flexGrow={1} flexShrink={1}>
                    <Text>{inline(parseInline(item.text))}</Text>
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
