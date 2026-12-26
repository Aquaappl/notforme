// 画面上の操作ボタン。押している間だけ、キーやマウスのボタンを押し続ける。
import { LEFT, RIGHT } from './guest-input.js'

const KEYS = [
  ['←', 'ArrowLeft', '左'], ['↑', 'ArrowUp', '上'], ['↓', 'ArrowDown', '下'], ['→', 'ArrowRight', '右'],
  ['決定', 'Enter', '決定（Enter）'], ['空白', 'Space', '空白（Space）'], ['Esc', 'Escape'], ['⌫', 'Backspace', '1 文字消す（Backspace）'],
  ['Ctrl', 'ControlLeft'], ['Shift', 'ShiftLeft'], ['Z', 'KeyZ'], ['X', 'KeyX'],
]
const TAP = 80 // キーボードや読み上げ機能から操作したときに、押し続ける時間（ミリ秒）

/** @returns 押しているボタンをすべて離す関数 */
export function buildKeyPanel(container, guest) {
  const held = new Set()

  function add(label, name, set) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    if (name) button.setAttribute('aria-label', name)
    let pointer = null
    const release = () => {
      if (pointer === null) return
      pointer = null
      held.delete(release)
      delete button.dataset.held
      set(false)
    }
    const press = id => {
      if (pointer !== null) return
      pointer = id
      held.add(release)
      button.dataset.held = ''
      set(true)
    }
    button.onpointerdown = event => {
      event.preventDefault() // フォーカスを作品や入力欄から奪わない
      if (event.button) return
      try {
        button.setPointerCapture(event.pointerId)
      } catch {
        // 合成イベントなど、捕捉できない場合も入力は続ける
      }
      press(event.pointerId)
    }
    button.onpointerup = button.onpointercancel = button.onlostpointercapture = event => {
      if (event.pointerId === pointer) release()
    }
    button.onclick = event => {
      if (event.detail || pointer !== null) return // 指やマウスの分は、上で送信済み
      press('tap')
      setTimeout(release, TAP)
    }
    button.oncontextmenu = event => event.preventDefault()
    container.append(button)
  }

  for (const [label, code, name] of KEYS) add(label, name, down => guest.key(code, down))
  add('左クリック', '', down => guest.button(LEFT, down))
  add('右クリック', '', down => guest.button(RIGHT, down))

  return () => {
    for (const release of [...held]) release()
  }
}
