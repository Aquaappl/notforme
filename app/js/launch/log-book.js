// 端末内ログ（パスや引数を含む）と、公開しても差し支えないログを、同じ記録から作り分ける。
import { STAGES } from '../core/errors.js'

const MAX_LENGTH = 500
// 種類ごとに上限を持つ。通常の出力がいくら増えても、エラーの記録は押し出されない。
const LIMITS = { normal: 400, engineError: 100, error: 100 }
const LEVELS = { info: '情報', warn: '警告', error: 'エラー' }
const NOISE = /MIPS|compiledBlocks|ran main loop/
export const ESCAPES = /\x1b\[[0-9;?]*[A-Za-z]/g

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

const hidden = line => `［省略 ${line.length} 文字］`

export function redactLine(line) {
  if (SAFE_LINES.some(pattern => pattern.test(line))) return line
  const wine = WINE_LINE.exec(line)
  if (wine) return `${wine[1]}:${wine[2]}:${wine[3]} …`
  return hidden(line)
}

// 例外の種類は、ブラウザが定める名前だけを載せる。作品やページが付けた名前は載せない。
const ERROR_NAMES = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError',
  'CompileError', 'LinkError', 'RuntimeError', 'AbortError', 'DataCloneError', 'EncodingError', 'InvalidStateError', 'NetworkError',
  'NoModificationAllowedError', 'NotAllowedError', 'NotFoundError', 'NotReadableError', 'NotSupportedError', 'OperationError',
  'QuotaExceededError', 'SecurityError', 'TimeoutError', 'TypeMismatchError', 'UnknownError'])
export const errorName = error => (ERROR_NAMES.has(error?.name) ? error.name : 'other')

/** 例外の発生場所。このサイトのスクリプトの、ファイル名と行番号だけを取り出す。 */
export function errorPlace(filename, line) {
  const own = /\/((?:js|vendor|runtime)\/[\w./-]+\.(?:js|html|wasm))(?:$|[?#])/.exec(String(filename ?? ''))
  return own ? own[1] + (Number.isInteger(line) ? ':' + line : '') : 'other'
}

const two = number => String(number).padStart(2, '0')
const clock = time => {
  const date = new Date(time)
  return `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}`
}
/** 例: 2026-12-26 22:57:03 */
export const timestamp = time => {
  const date = new Date(time)
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${clock(time).slice(0, 8)}`
}

export class LogBook {
  constructor(now = () => Date.now()) {
    this.now = now
    this.entries = []
    this.counts = { normal: 0, engineError: 0, error: 0 }
    this.dropped = 0
    this.added = 0 // これまでに追加した件数。表示中のログより新しい記録があるかの判定に使う
    this.latest = null // 最新のエラー
    this.onAdd = null
  }

  #add(entry, bucket) {
    this.added++
    const last = this.entries.at(-1)
    const same = last?.bucket === bucket && ['level', 'stage', 'local', 'open'].every(key => last[key] === entry[key])
    if (same) {
      last.count++
      last.at = this.now()
    } else {
      this.entries.push({ ...entry, at: this.now(), count: 1, bucket })
      if (++this.counts[bucket] > LIMITS[bucket]) {
        this.entries.splice(this.entries.findIndex(item => item.bucket === bucket), 1)
        this.counts[bucket]--
        this.dropped++
      }
    }
    if (bucket === 'error' && entry.level === 'error') this.latest = this.entries.at(-1)
    this.onAdd?.()
  }

  /** Boxedwine / Wine、吉里吉里エンジンの出力。端末内ログにだけ全文を残す。 */
  engine(raw, stage = 'wine') {
    const text = raw.replace(ESCAPES, '').trimEnd()
    if (!text.trim() || NOISE.test(text)) return
    // 吉里吉里の出力には、作品が書いた文がそのまま混ざる。Wine の書式に見えても載せない
    const wine = stage === 'wine'
    const isError = wine && /^(?:[0-9a-f]{4}:)?err:|^wine: /.test(text)
    this.#add({ level: isError ? 'error' : 'info', stage, local: text.slice(0, MAX_LENGTH), open: wine ? redactLine(text) : hidden(text) }, isError ? 'engineError' : 'normal')
  }

  /**
   * プレイヤー自身の記録。
   * @param {string} code 固定の識別子
   * @param {Record<string, number|boolean|string>} facts 数値・真偽値・固定語だけを渡す
   * @param {{detail?: string, level?: 'info'|'warn'|'error', stage?: keyof STAGES}} [options] detail は端末内ログだけに残す
   */
  event(code, facts = {}, { detail = '', level = 'info', stage = '' } = {}) {
    const values = Object.entries(facts).map(([key, value]) => ` ${key}=${value}`).join('')
    const open = `[${code}]${values}`
    this.#add({ level, stage, code, open, local: open + (detail ? ' ' + String(detail).slice(0, MAX_LENGTH) : '') }, level === 'info' ? 'normal' : 'error')
  }

  /** 段階つきのエラー。識別子がエラーコードになり、説明の文は端末内ログにだけ残る。 */
  failure(error, level = 'error') {
    const facts = error.cause ? { cause: errorName(error.cause) } : {}
    this.event(error.code, facts, { detail: error.message, level, stage: error.stage })
  }

  /** どこでも処理されなかった例外。 */
  exception(error, { filename, line, stage = 'page', message = '' } = {}) {
    const place = errorPlace(filename, line)
    this.event('unhandled-exception', { name: errorName(error), at: place }, { detail: error?.message || message, level: 'error', stage })
  }

  #line({ at, level, stage, count }, text) {
    return [clock(at), LEVELS[level], STAGES[stage], text, count > 1 ? `×${count}` : ''].filter(Boolean).join(' ')
  }

  #text(kind, title, environment) {
    const { latest } = this
    return [
      title,
      `作成: ${timestamp(this.now())}（UTC${this.#offset()}）`,
      environment,
      latest ? `最新のエラー: ${this.#line(latest, latest[kind])}` : '最新のエラー: なし',
      this.dropped ? `古い通常の記録を ${this.dropped} 件省略しています（エラーは別枠で保持）` : '',
      '',
      ...this.entries.map(entry => this.#line(entry, entry[kind])),
    ].filter((line, index) => line || index === 5).join('\n')
  }

  #offset() {
    const minutes = -new Date(this.now()).getTimezoneOffset()
    return `${minutes < 0 ? '-' : '+'}${two(Math.floor(Math.abs(minutes) / 60))}:${two(Math.abs(minutes) % 60)}`
  }

  localText(environment = '') {
    return this.#text('local', 'NOVEL 05 端末内用ログ（ファイル名・引数を含みます。公開しないでください）', environment)
  }

  publicText(environment = '') {
    return this.#text('open', 'NOVEL 05 公開用ログ（名前・パス・引数・例外の本文を除去済み）', environment)
  }
}
