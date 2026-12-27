// 実行中の Windows へ、マウスとキーの操作を送る。
//
// 画面上のボタンやタッチパッドは、Boxedwine が公開している入力の関数を直接呼ぶ。ブラウザの合成イベントを
// 経由しないので、キーボードのフォーカスや表示の拡縮に左右されない。直接タップと物理キーボードは、
// これまでどおり Boxedwine 自身の処理が受け取る。

export const LEFT = 0
export const RIGHT = 1

// USB HID の番号。Boxedwine（SDL）が使うキーの表し方と同じ。
export const SCAN = { Enter: 40, Escape: 41, Backspace: 42, Space: 44, ScrollLock: 71, ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82, ControlLeft: 224, ShiftLeft: 225, KeyX: 27, KeyZ: 29 }

const clamp = (value, max) => Math.max(0, Math.min(max, value))

/** 要素の枠の中で、縦横比を保って描かれている範囲（object-fit: contain の余白を除く）。 */
export function contentBox(box, width, height) {
  const scale = Math.min(box.width / width, box.height / height)
  return { left: box.left + (box.width - width * scale) / 2, top: box.top + (box.height - height * scale) / 2, scale }
}

export class GuestInput {
  /** @param {() => HTMLIFrameElement | null} getFrame */
  constructor(getFrame) {
    this.getFrame = getFrame
    this.reset()
  }

  reset() {
    this.position = null // 作品の画面の画素で数えた、最後のカーソル位置。回転や拡縮の影響を受けない
    this.keys = new Map()
    this.buttons = new Set()
  }

  /** 直接タップした位置も覚え、右クリックなどを同じ場所へ送れるようにする。Boxedwine の処理より先に呼ぶ。 */
  attach(window) {
    this.reset()
    const remember = event => {
      const surface = this.surface()
      if (!surface) return
      const { left, top, scale } = contentBox(surface.getBoundingClientRect(), surface.width, surface.height)
      this.position = this.#inside((event.clientX - left) / scale, (event.clientY - top) / scale)
    }
    window.addEventListener('mousemove', remember, true)
    window.addEventListener('mousedown', remember, true)
  }

  get module() {
    const module = this.getFrame()?.contentWindow?.Module
    return module?._boxedwineEmscriptenKey ? module : null
  }

  /** 作品の画面として見えている canvas。 */
  surface() {
    const doc = this.getFrame()?.contentDocument
    const layer = doc?.getElementById('boxedwine-webgl-canvas-0')
    if (layer?.width && layer.height && layer.checkVisibility({ visibilityProperty: true })) return layer
    const canvas = doc?.getElementById('canvas')
    return canvas?.width && canvas.height ? canvas : null
  }

  #inside(x, y) {
    const { width, height } = this.surface()
    return { x: clamp(x, width - 1), y: clamp(y, height - 1) }
  }

  /** 作品の画面が、このページのどこに、何倍で表示されているか。 */
  view() {
    const surface = this.surface()
    if (!surface) return null
    const frame = this.getFrame().getBoundingClientRect()
    const { left, top, scale } = contentBox(surface.getBoundingClientRect(), surface.width, surface.height)
    return { left: frame.left + left, top: frame.top + top, scale }
  }

  /** 現在位置。まだどこも指していなければ中央。画面の大きさが変わっていれば、内側へ収める。 */
  where() {
    const surface = this.surface()
    if (!surface) return null
    const { x, y } = this.position ?? { x: surface.width / 2, y: surface.height / 2 }
    this.position = this.#inside(x, y)
    return this.position
  }

  #point() {
    const at = this.where()
    return at && { x: Math.round(at.x), y: Math.round(at.y) }
  }

  moveBy(dx, dy) {
    const at = this.where()
    if (!at) return
    this.position = this.#inside(at.x + dx, at.y + dy)
    const { x, y } = this.#point()
    this.module?._boxedwineEmscriptenMouseMove(x, y, 0)
  }

  button(which, down) {
    if (down === this.buttons.has(which)) return
    const { module } = this
    const at = this.#point()
    if (down) {
      if (!module || !at) return
      this.buttons.add(which)
      module._boxedwineEmscriptenMouseMove(at.x, at.y, 0)
    } else {
      this.buttons.delete(which)
    }
    if (module && at) module._boxedwineEmscriptenMouseButton(down ? 1 : 0, which, at.x, at.y, 0)
  }

  /** 押している間だけ押すキー。releaseAll の対象になる。 */
  key(code, down) {
    if (down === this.keys.has(code)) return
    if (down) this.keys.set(code, true)
    else this.keys.delete(code)
    this.rawKey(SCAN[code], down)
  }

  rawKey(scan, down) {
    this.module?._boxedwineEmscriptenKey(scan, 0, down ? 1 : 0)
  }

  releaseAll() {
    for (const code of [...this.keys.keys()]) this.key(code, false)
    for (const which of [...this.buttons]) this.button(which, false)
  }

  /** 物理キーボードの入力が作品へ届くよう、フォーカスを戻す。 */
  focus() {
    const frame = this.getFrame()
    const canvas = frame?.contentDocument?.getElementById('canvas')
    if (!canvas) return
    frame.focus({ preventScroll: true })
    canvas.tabIndex = 0
    canvas.focus({ preventScroll: true })
  }
}
