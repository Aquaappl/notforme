const KEYS = [
  ['←', 'ArrowLeft', 37],
  ['↑', 'ArrowUp', 38],
  ['↓', 'ArrowDown', 40],
  ['→', 'ArrowRight', 39],
  ['Z', 'KeyZ', 90, 'z'],
  ['X', 'KeyX', 88, 'x'],
  ['決定', 'Enter', 13],
  ['空白', 'Space', 32, ' '],
  ['Esc', 'Escape', 27],
]

function hold(button, press) {
  let release = null
  button.onpointerdown = event => {
    event.preventDefault()
    if (release) return
    try {
      button.setPointerCapture(event.pointerId)
    } catch {
      // 合成イベントなど、捕捉できない場合も入力は続ける
    }
    release = press()
  }
  button.onpointerup = button.onpointercancel = button.onlostpointercapture = () => {
    release?.()
    release = null
  }
  button.oncontextmenu = event => event.preventDefault()
}

/** @param {() => Window | null} getWindow 実行中の iframe の window */
export function buildTouchPad(container, getWindow) {
  const target = () => {
    const window = getWindow()
    const canvas = window?.document?.querySelector('#canvas')
    if (!canvas) return null
    canvas.tabIndex = 0
    canvas.focus({ preventScroll: true })
    return { window, canvas }
  }
  const add = (label, press) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    hold(button, press)
    container.append(button)
  }
  for (const [label, code, keyCode, key = code] of KEYS) {
    add(label, () => {
      const found = target()
      if (!found) return null
      const send = type => found.canvas.dispatchEvent(new found.window.KeyboardEvent(type, { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true }))
      send('keydown')
      return () => send('keyup')
    })
  }
  // タッチでは右クリックができず、メニューを右クリックで開く作品を操作できないため補う。
  add('右クリック', () => {
    const found = target()
    if (!found) return null
    const box = found.canvas.getBoundingClientRect()
    const send = (type, buttons) => found.canvas.dispatchEvent(new found.window.MouseEvent(type, {
      button: 2, buttons, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true, view: found.window,
    }))
    send('mousedown', 2)
    return () => send('mouseup', 0)
  })
}
