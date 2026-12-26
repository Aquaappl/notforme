// タッチパッドモード。画面をなぞるとカーソルが相対的に動き、離しても位置を保つ。
//
//   なぞる               移動だけ（クリックしない）
//   短くタップ           現在位置で左クリック
//   長押ししてからなぞる 左ボタンを押したままのドラッグ
//
// 透明な層が作品の画面を覆って操作を受け取るため、直接タップとの二重入力は起きない。
import { LEFT } from './guest-input.js'

const SLOP = 8 // この距離（CSS px）までは、指のぶれとみなす
const LONG_PRESS = 450
const CLICK_HOLD = 70 // 毎フレーム状態を見る作品でも気付けるよう、少しの間押し続ける

/** 指の速さ（CSS px / ミリ秒）に応じた倍率。ゆっくりなら細かく、速ければ大きく動かす。 */
export const gain = speed => Math.min(2.4, 0.7 + speed * 1.6)

/** 指の動きを、移動・クリック・ドラッグに振り分ける。画面には依存しない。 */
export class Gesture {
  /** @param {{move: (dx: number, dy: number) => void, press: () => void, release: () => void, later?: Function, cancel?: Function}} actions */
  constructor({ move, press, release, later = (fn, ms) => setTimeout(fn, ms), cancel = id => clearTimeout(id) }) {
    Object.assign(this, { move, press, release, later, cancel })
    this.finger = null
    this.pressed = false
  }

  #set(pressed) {
    if (pressed === this.pressed) return
    this.pressed = pressed
    if (pressed) this.press()
    else this.release()
  }

  down(id, x, y, time) {
    if (this.finger) return // 2 本目以降の指は無視する
    this.cancel(this.clicking)
    this.#set(false)
    this.finger = { id, x, y, time, startX: x, startY: y, moved: false }
    this.holding = this.later(() => this.#set(true), LONG_PRESS)
  }

  moveTo(id, x, y, time) {
    const { finger } = this
    if (finger?.id !== id) return
    if (!finger.moved) {
      if (Math.hypot(x - finger.startX, y - finger.startY) < SLOP) return
      finger.moved = true
      this.cancel(this.holding)
      // ぶれとみなした分は捨て、カーソルが飛ばないようにここから数える
      Object.assign(finger, { x, y, time })
      return
    }
    const dx = x - finger.x, dy = y - finger.y
    const rate = gain(Math.hypot(dx, dy) / Math.max(1, time - finger.time))
    Object.assign(finger, { x, y, time })
    this.move(dx * rate, dy * rate)
  }

  up(id) {
    const { finger } = this
    if (finger?.id !== id) return
    this.finger = null
    this.cancel(this.holding)
    if (this.pressed) return this.#set(false)
    if (finger.moved) return
    this.#set(true)
    this.clicking = this.later(() => this.#set(false), CLICK_HOLD)
  }

  /** 操作の中断。クリックとしては扱わず、押しているボタンを離す。 */
  abort() {
    this.finger = null
    this.cancel(this.holding)
    this.cancel(this.clicking)
    this.#set(false)
  }
}

export class TrackPad {
  constructor(layer, cursor, guest) {
    Object.assign(this, { layer, cursor, guest })
    this.gesture = new Gesture({
      move: (dx, dy) => {
        const view = guest.view()
        if (!view) return
        guest.moveBy(dx / view.scale, dy / view.scale)
        this.draw()
      },
      press: () => {
        guest.button(LEFT, true)
        this.draw()
      },
      release: () => {
        guest.button(LEFT, false)
        this.draw()
      },
    })
    const { gesture } = this
    layer.onpointerdown = event => {
      event.preventDefault()
      if (event.button) return
      try {
        layer.setPointerCapture(event.pointerId)
      } catch {
        // 捕捉できない場合も入力は続ける
      }
      gesture.down(event.pointerId, event.clientX, event.clientY, event.timeStamp)
    }
    layer.onpointermove = event => gesture.moveTo(event.pointerId, event.clientX, event.clientY, event.timeStamp)
    layer.onpointerup = event => {
      gesture.up(event.pointerId)
      guest.focus()
    }
    layer.onpointercancel = () => gesture.abort()
    layer.oncontextmenu = event => event.preventDefault()
    // iOS の拡大鏡や、タップの後に合成されるマウスイベントを止める
    for (const type of ['touchstart', 'touchmove', 'touchend']) layer.addEventListener(type, event => event.preventDefault(), { passive: false })
  }

  get enabled() {
    return !this.layer.hidden
  }

  set enabled(on) {
    this.gesture.abort()
    this.layer.hidden = !on
    if (on) this.guest.moveBy(0, 0) // 表示した位置と、作品の中の位置をそろえる
    this.draw()
  }

  /** カーソルの絵を、作品の画面の対応する位置に重ねる。拡縮・余白・回転の後にも呼ぶ。 */
  draw() {
    if (!this.enabled) return
    const view = this.guest.view()
    const at = this.guest.where()
    this.cursor.toggleAttribute('hidden', !view || !at)
    if (!view || !at) return
    const { left, top } = this.layer.getBoundingClientRect()
    this.cursor.style.transform = `translate(${view.left - left + at.x * view.scale}px, ${view.top - top + at.y * view.scale}px)`
    this.cursor.toggleAttribute('data-pressed', this.guest.buttons.has(LEFT))
  }
}
