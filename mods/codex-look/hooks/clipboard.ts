// macOS のクリップボードに、文字列、HTML、Slack の形式をまとめて書き込む。
import type { Copied } from './slack'

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const base64 = (bytes: readonly number[]): string => {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const [a = 0, b, c] = bytes.slice(i, i + 3)
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0)
    out += BASE64.charAt(n >> 18) + BASE64.charAt((n >> 12) & 63)
    out += (b === undefined ? '=' : BASE64.charAt((n >> 6) & 63)) + (c === undefined ? '=' : BASE64.charAt(n & 63))
  }

  return out
}

const u32 = (n: number): number[] => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255]

// 文字数、UTF-16LE の本体、4バイト境界までの詰め物
const pickleString = (s: string): number[] => {
  const out = u32(s.length)
  for (let i = 0; i < s.length; i++) out.push(s.charCodeAt(i) & 255, s.charCodeAt(i) >> 8)
  while (out.length % 4 !== 0) out.push(0)

  return out
}

// Chromium が独自の MIME 型をまとめて入れる形式 (Pickle)。Slack はここから slack/block-kit を読む。
export const webCustomData = (type: string, value: string): string => {
  const payload = [...u32(1), ...pickleString(type), ...pickleString(value)]

  return base64([...u32(payload.length), ...payload])
}

// 標準入力の JSON を書き込む。引数があれば、その名前のペーストボードを使う（動作確認用）。
export const SCRIPT = `
ObjC.import('AppKit')
function run(argv) {
  const stdin = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const input = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(stdin, $.NSUTF8StringEncoding)))
  const board = argv.length > 0 ? $.NSPasteboard.pasteboardWithName(argv[0]) : $.NSPasteboard.generalPasteboard
  board.clearContents
  const custom = $.NSData.alloc.initWithBase64EncodedStringOptions(input.custom, 0)
  const ok = [
    board.setStringForType(input.plain, 'public.utf8-plain-text'),
    board.setStringForType(input.html, 'public.html'),
    board.setDataForType(custom, 'org.chromium.web-custom-data'),
  ]
  if (!ok.every(Boolean)) throw new Error('pasteboard write failed')
}
`

export const stdinOf = ({ plain, html, blocks }: Copied): string =>
  JSON.stringify({ plain, html, custom: webCustomData('slack/block-kit', blocks) })
