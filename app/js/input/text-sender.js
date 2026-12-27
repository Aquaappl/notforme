// 確定済みの文字列を、Wine の中のプログラムへ送る。
//
// US 配列のキーで正しく打てる文字だけなら、キー入力として送る（ほとんどの作品が受け付ける）。
// それ以外を含むときは、全体を補助プログラム（native/novel-input.c）に渡し、WM_CHAR として届ける。
//
// 送信ごとに番号を付け、補助プログラムの応答と照合する。前の送信への遅れた応答は、今の送信の結果にしない。
// 補助プログラムも、一度受け取った番号は二度と入力しない。遅れた合図が重なっても、文字は 1 回だけ入る。
// 応答がなかった文字列をそのまま送り直すときは、同じ番号を使う。実は届いていた場合に、二重に入れないため。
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

// 補助プログラムの応答と、送信の結果。duplicate は、同じ番号ですべて入力済みのときだけ返る
const RESULTS = { sent: 'sent', duplicate: 'already-sent', partial: 'partial', 'no-window': 'no-window', 'no-answer': 'no-answer', stopped: 'not-running' }

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

export class TextSender {
  /** @param {import('./guest-input.js').GuestInput} guest */
  constructor(guest, { answerTimeout = ANSWER_TIMEOUT } = {}) {
    this.lastId = 0
    this.onLate = null // 応答がなかった送信の結果が、後から分かったときに (文字列, 結果) で呼ぶ
    this.guest = guest
    this.answerTimeout = answerTimeout
    this.busy = false
    this.reset()
  }

  reset() {
    this.helper = 'none' // none（使わない）/ starting / ready / failed / ended（作品が終わった）
    this.pending?.answer('stopped')
    this.pending = null // 応答を待っている送信 { id, answer }
    this.unconfirmed = null // 応答がなかった最後の送信 { id, text }
  }

  /** 作品がすべて終了したか、実行環境が止まった。 */
  end() {
    this.reset()
    this.helper = 'ended'
  }

  /** 補助プログラムの出力。@returns 補助プログラムのものだったか */
  read(line) {
    const [, kind, number] = /novel-input: ([a-z-]+) (\d+)/.exec(line) ?? []
    if (!kind) return null
    const value = Number(number) // 送信の結果では送信の番号、それ以外では Windows のエラー番号
    if (kind === 'ready') this.helper = 'ready'
    else if (kind === 'unavailable' || kind === 'start-failed') this.helper = 'failed'
    else if (this.pending?.id === value) this.pending.answer(kind)
    else if (this.unconfirmed?.id === value) {
      // 結果が確定したので、次に送るときは新しい番号を使う
      const { text } = this.unconfirmed
      this.unconfirmed = null
      this.onLate?.(text, RESULTS[kind] ?? 'failed')
    }
    return { kind, value }
  }

  /**
   * @returns {Promise<'sent' | 'busy' | 'not-running' | 'too-long' | 'helper-off' | 'helper-starting' | 'no-window' | 'no-answer' | 'already-sent' | 'partial' | 'failed'>}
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
    const id = this.unconfirmed?.text === text ? this.unconfirmed.id : ++this.lastId
    this.unconfirmed = null
    let timer
    try {
      FS.writeFile(TEXT_FILE, new Uint8Array(encodeRequest(id, text)))
      const answered = new Promise(answer => {
        this.pending = { id, answer }
        timer = setTimeout(() => answer('no-answer'), this.answerTimeout)
      })
      this.guest.rawKey(SCAN.ScrollLock, true)
      this.guest.rawKey(SCAN.ScrollLock, false)
      const kind = await answered
      if (kind === 'no-answer') this.unconfirmed = { id, text }
      return RESULTS[kind] ?? 'failed'
    } finally {
      clearTimeout(timer)
      if (this.pending?.id === id) this.pending = null
      clearRequest(FS, Uint8Array)
    }
  }
}

/** text.bin の内容。送信の番号、文字数（どちらも 32 ビット）、UTF-16LE の文字列。 */
export function encodeRequest(id, text) {
  const data = new DataView(new ArrayBuffer(8 + text.length * 2))
  data.setUint32(0, id, true)
  data.setUint32(4, text.length, true)
  for (let i = 0; i < text.length; i++) data.setUint16(8 + i * 2, text.charCodeAt(i), true)
  return new Uint8Array(data.buffer)
}

/** 結果にかかわらず、渡した内容を残さない。空にできなければ、ファイルごと消す。 */
function clearRequest(FS, Uint8Array) {
  try {
    FS.writeFile(TEXT_FILE, new Uint8Array(0))
  } catch {
    try {
      FS.unlink(TEXT_FILE)
    } catch {
      // 実行環境ごと破棄された後
    }
  }
}
