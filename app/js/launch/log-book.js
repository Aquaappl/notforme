// 端末内ログ（パスや引数を含む）と、公開しても差し支えないログを分けて持つ。

const MAX_LINES = 400
const MAX_LENGTH = 500
const NOISE = /MIPS|compiledBlocks|ran main loop/

// 公開用ログへそのまま載せてよい行。引数や名前が入り得ない、固定の文だけを許可する。
const SAFE_LINES = [
  /^Starting \.\.\.$/,
  /^BoxedWine build timestamp: [\w :]+$/,
  /^Loaded [\w.-]+-web\.zip in \d+ ms$/,
  /^Showing Window$/,
  /^WASM JIT simd (en|dis)abled$/,
  /^\[WASM JIT\] first JIT block executed, tableIdx: \d+$/,
]
// Wine の診断は「種別・チャンネル・関数」までに切り詰め、後ろの内容は捨てる。
const WINE_LINE = /^(?:[0-9a-f]{4}:)?(err|warn|fixme):([a-z0-9_]+):([A-Za-z0-9_]+)/

export function redactLine(line) {
  if (SAFE_LINES.some(pattern => pattern.test(line))) return line
  const wine = WINE_LINE.exec(line)
  if (wine) return `${wine[1]}:${wine[2]}:${wine[3]} …`
  return `［省略 ${line.length} 文字］`
}

const clip = (list, max) => (list.length > max ? list.splice(0, list.length - max) : list)

export class LogBook {
  constructor(now = () => Date.now()) {
    this.now = now
    this.reset()
  }

  reset() {
    this.started = this.now()
    this.lines = []
    this.publicLines = []
  }

  #stamp() {
    return ((this.now() - this.started) / 1000).toFixed(1).padStart(6) + 's '
  }

  /** Boxedwine / Wine の出力。端末内ログにだけ全文を残す。 */
  engine(text) {
    if (!text.trim() || NOISE.test(text)) return
    this.lines.push(this.#stamp() + text.slice(0, MAX_LENGTH))
    clip(this.lines, MAX_LINES)
    const redacted = redactLine(text)
    const last = this.publicLines.at(-1)
    if (last?.text === redacted) last.count++
    else this.publicLines.push({ stamp: this.#stamp(), text: redacted, count: 1 })
    clip(this.publicLines, MAX_LINES)
  }

  /**
   * プレイヤー自身の記録。
   * @param {string} code 固定の識別子
   * @param {Record<string, number|boolean|string>} facts 数値・真偽値・固定語だけを渡す
   * @param {string} detail 端末内ログだけに残す説明
   */
  event(code, facts = {}, detail = '') {
    const values = Object.entries(facts).map(([key, value]) => `${key}=${value}`).join(' ')
    const text = `[${code}]${values ? ' ' + values : ''}`
    this.lines.push(this.#stamp() + text + (detail ? ' ' + detail.slice(0, MAX_LENGTH) : ''))
    clip(this.lines, MAX_LINES)
    this.publicLines.push({ stamp: this.#stamp(), text, count: 1 })
    clip(this.publicLines, MAX_LINES)
  }

  localText() {
    return this.lines.join('\n')
  }

  publicText(environment = '') {
    const body = this.publicLines.map(({ stamp, text, count }) => stamp + text + (count > 1 ? ` ×${count}` : ''))
    return ['NOVEL 04 公開用ログ（パス・引数・ファイル名を除去済み）', environment, ...body].filter(Boolean).join('\n')
  }
}
