// 確定済みの文字列を、Wine の中のプログラムへ送る。
//
// US 配列のキーで正しく打てる文字だけなら、キー入力として送る（ほとんどの作品が受け付ける）。
// それ以外を含むときは、全体を補助プログラム（native/novel-input.c）に渡し、WM_CHAR として届ける。
// 送る内容は、ログ、設定、通信のどれにも載せない。
import { SCAN } from './guest-input.js'

export const HELPER_DIR = '/novel-input'
export const MAX_TEXT = 200
const TEXT_FILE = HELPER_DIR + '/text.bin'
const KEY_GAP = 20
const ANSWER_TIMEOUT = 20000

const PLAIN = { ' ': 44, '-': 45, '=': 46, '[': 47, ']': 48, '\\': 49, ';': 51, "'": 52, '`': 53, ',': 54, '.': 55, '/': 56 }
const SHIFTED = { _: 45, '+': 46, '{': 47, '}': 48, '|': 49, ':': 51, '~': 53, '<': 54, '>': 55, '?': 56 }
const DIGITS = '1234567890'
// Boxedwine 26R2 の配列表では、Shift+2（@）と Shift+'（"）が別の文字になるため、キーでは送らない。
const DIGITS_SHIFTED = '!\0#$%^&*()'

/** @returns {{scan: number, shift: boolean} | null} キーで打てなければ null */
export function keyFor(char) {
  if (/^[a-z]$/.test(char)) return { scan: char.charCodeAt(0) - 93, shift: false }
  if (/^[A-Z]$/.test(char)) return { scan: char.charCodeAt(0) - 61, shift: true }
  if (DIGITS.includes(char)) return { scan: 30 + DIGITS.indexOf(char), shift: false }
  if (char !== '\0' && DIGITS_SHIFTED.includes(char)) return { scan: 30 + DIGITS_SHIFTED.indexOf(char), shift: true }
  if (Object.hasOwn(PLAIN, char)) return { scan: PLAIN[char], shift: false }
  if (Object.hasOwn(SHIFTED, char)) return { scan: SHIFTED[char], shift: true }
  return null
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

export class TextSender {
  /** @param {import('./guest-input.js').GuestInput} guest */
  constructor(guest, { answerTimeout = ANSWER_TIMEOUT } = {}) {
    this.guest = guest
    this.answerTimeout = answerTimeout
    this.busy = false
    this.reset()
  }

  reset() {
    this.helper = 'none' // none（使わない）/ starting / ready / failed / ended（作品が終わった）
    this.answer?.({ kind: 'stopped' })
    this.answer = null
  }

  /** 作品がすべて終了したか、実行環境が止まった。 */
  end() {
    this.reset()
    this.helper = 'ended'
  }

  /** 補助プログラムの出力。@returns 補助プログラムのものだったか */
  read(line) {
    const [, kind, value] = /novel-input: ([a-z-]+) (\d+)/.exec(line) ?? []
    if (!kind) return null
    if (kind === 'ready') this.helper = 'ready'
    else if (kind === 'unavailable' || kind === 'start-failed') this.helper = 'failed'
    else this.answer?.({ kind, value: Number(value) })
    return { kind, value: Number(value) }
  }

  /**
   * @returns {Promise<'sent' | 'busy' | 'not-running' | 'too-long' | 'helper-off' | 'helper-starting' | 'no-window' | 'no-answer' | 'failed'>}
   */
  async send(text) {
    if (this.busy) return 'busy'
    if (text.length > MAX_TEXT) return 'too-long'
    if (!this.guest.module || this.helper === 'ended') return 'not-running'
    this.busy = true
    try {
      const keys = [...text].map(keyFor)
      return await (keys.every(Boolean) ? this.#type(keys) : this.#hand(text))
    } finally {
      this.busy = false
    }
  }

  async #type(keys) {
    const { guest } = this
    const { module } = guest
    for (const { scan, shift } of keys) {
      if (guest.module !== module) return 'not-running' // 途中で終了した
      try {
        if (shift) guest.rawKey(SCAN.ShiftLeft, true)
        guest.rawKey(scan, true)
        await wait(KEY_GAP)
      } finally {
        guest.rawKey(scan, false)
        if (shift) guest.rawKey(SCAN.ShiftLeft, false)
      }
      await wait(KEY_GAP)
    }
    return 'sent'
  }

  async #hand(text) {
    if (this.helper !== 'ready') return this.helper === 'starting' ? 'helper-starting' : 'helper-off'
    const { FS, Uint8Array } = this.guest.getFrame().contentWindow
    const units = new DataView(new ArrayBuffer(text.length * 2))
    for (let i = 0; i < text.length; i++) units.setUint16(i * 2, text.charCodeAt(i), true)
    FS.writeFile(TEXT_FILE, new Uint8Array(new globalThis.Uint8Array(units.buffer)))
    let timer
    const answered = new Promise(resolve => {
      this.answer = resolve
      timer = setTimeout(() => resolve({ kind: 'no-answer' }), this.answerTimeout)
    })
    this.guest.rawKey(SCAN.ScrollLock, true)
    this.guest.rawKey(SCAN.ScrollLock, false)
    const { kind } = await answered
    clearTimeout(timer)
    this.answer = null
    try {
      // 後から届いた合図で二重に送られないよう、また内容を残さないよう、すぐに空にする
      FS.writeFile(TEXT_FILE, new Uint8Array(0))
    } catch {
      // 終了済み
    }
    if (kind === 'sent' || kind === 'no-answer' || kind === 'no-window') return kind
    return kind === 'stopped' ? 'not-running' : 'failed'
  }
}
