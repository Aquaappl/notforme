// 検証用 EXE が記録する、メモ帳の状態の読み取りと、指の動きの再現。
import { readGuestFile } from './guest.mjs'

const numbers = text => text.split(',').map(Number)

/** メモ帳の最新の状態。座標は Windows の画面の画素。 */
export async function notepad(page) {
  const line = (await readGuestFile(page, '/d_drive/probe-notepad.txt')).split('\n').filter(line => /text=/.test(line)).at(-1) ?? 'edit=0,0,0,0 menu=0,0,0,0 cursor=0,0 select=0,0 text='
  const [, edit, menu, cursor, select, text] = /^edit=(\S+) menu=(\S+) cursor=(\S+) select=(\S+) text=(.*)$/.exec(line)
  return { edit: numbers(edit), menu: numbers(menu), cursor: numbers(cursor), select: numbers(select), text }
}

export async function untilNotepad(page, matches, what, timeout = 30000) {
  for (const end = Date.now() + timeout; ;) {
    const state = await notepad(page)
    if (matches(state)) return state
    if (Date.now() > end) throw new Error(`待ち時間切れ: ${what}\n${JSON.stringify(state)}`)
    await new Promise(resolve => setTimeout(resolve, 200))
  }
}

/** 入力欄から送信し、結果の表示を返す。 */
export async function compose(page, text, timeout = 30000) {
  await page.eval(text => {
    const field = document.querySelector('#composerText')
    field.value = text
    field.dispatchEvent(new InputEvent('input'))
    document.querySelector('#sendText').click()
  }, text)
  return page.waitFor(() => {
    const { textContent } = document.querySelector('#composerResult')
    return textContent !== '送信しています…' && textContent
  }, { timeout, what: '送信の結果' })
}

/** タッチパッドの上で指を動かす。点が 1 つなら短いタップ。hold は、動かす前に押したまま待つ時間。 */
export const finger = (page, points, hold = 0) => page.eval(async (points, hold) => {
  const layer = document.querySelector('#trackPad')
  const send = (type, [clientX, clientY]) => layer.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', clientX, clientY, bubbles: true, cancelable: true }))
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  send('pointerdown', points[0])
  await wait(hold || 30)
  for (const point of points.slice(1)) {
    send('pointermove', point)
    await wait(50)
  }
  send('pointerup', points.at(-1))
  await wait(300)
}, points, hold)
export const drag = (page, points) => finger(page, points, 700)

/** 指をなぞって、カーソルを Windows の画面の指定した位置へ運ぶ。 */
export async function pointAt(page, x, y) {
  await page.eval(async (x, y) => {
    const layer = document.querySelector('#trackPad')
    const iframe = document.querySelector('#screen iframe')
    const canvas = iframe.contentDocument.querySelector('#canvas')
    const send = (type, clientX, clientY) => layer.dispatchEvent(new PointerEvent(type, { pointerId: 7, pointerType: 'touch', clientX, clientY, bubbles: true, cancelable: true }))
    const at = () => {
      const cursor = document.querySelector('#cursor').getBoundingClientRect()
      const box = canvas.getBoundingClientRect()
      const frame = iframe.getBoundingClientRect()
      const scale = box.width / canvas.width
      return [(cursor.left + 1 - frame.left - box.left) / scale, (cursor.top + 1 - frame.top - box.top) / scale, scale]
    }
    let px = 200, py = 200
    send('pointerdown', px, py)
    send('pointermove', px += 10, py)
    // 表示されているカーソルを見ながら、ゆっくり近づける
    for (let i = 0; i < 400; i++) {
      const [cx, cy, scale] = at()
      const dx = (x - cx) * scale, dy = (y - cy) * scale
      if (Math.hypot(dx, dy) < 0.8) break
      await new Promise(resolve => setTimeout(resolve, 16))
      send('pointermove', px += Math.max(-12, Math.min(12, dx * 0.7)), py += Math.max(-12, Math.min(12, dy * 0.7)))
    }
    send('pointerup', px, py)
  }, x, y)
  await untilNotepad(page, ({ cursor }) => Math.abs(cursor[0] - x) < 5 && Math.abs(cursor[1] - y) < 5, `カーソルを ${x},${y} へ`)
}
