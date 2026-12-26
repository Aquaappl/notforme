// マウス操作と文字入力。画面の表示ではなく、Wine 付属のメモ帳の状態（本文・選択・カーソル・メニュー）で確かめる。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { openPlayer, pickAndRead } from '../support/browser.mjs'
import { probeExe, remove, tempDir, writeTree } from '../support/fixtures.mjs'
import { launch, localLog, publicLog, readGuestFile, START_TIMEOUT } from '../support/guest.mjs'
import { compose, drag, finger, notepad, pointAt, untilNotepad } from '../support/notepad.mjs'

let player, page, dir
before(async () => {
  dir = tempDir('input')
  player = await openPlayer({ mobile: true })
  page = player.page
  await page.resize(393, 740)
  await pickAndRead(page, 'folder', writeTree(join(dir, 'g'), { 'probe.exe': probeExe() }))
  await launch(page, { args: ['notepad'] })
  await untilNotepad(page, state => state.edit[2] > 0, 'メモ帳の表示', START_TIMEOUT)
  await page.waitFor(() => document.querySelector('#status').dataset.kind === 'ok', { timeout: START_TIMEOUT, what: '描画の検出' })
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})
const click = selector => page.eval(selector => document.querySelector(selector).click(), selector)

test('文字入力: 英数字・記号・空白・日本語が、メモ帳に一度だけ入る', async () => {
  await click('#openComposer')
  assert.equal(await page.eval(() => document.activeElement.id), 'composerText')
  await page.screenshot('composer')
  const ascii = 'abc XYZ 019 !#$%&\'()*+,-./:;<=>?[\\]^_`{|}~'
  assert.match(await compose(page, ascii), /送信しました/)
  assert.equal((await untilNotepad(page, state => state.text.length >= ascii.length, '英数字の反映')).text, ascii)
  const japanese = ' 山田 太郎"@"①髙～ｶﾅ'
  assert.match(await compose(page, japanese), /送信しました/)
  await untilNotepad(page, state => state.text.length >= ascii.length + japanese.length, '日本語の反映')
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.equal((await notepad(page)).text, ascii + japanese)
  assert.equal(await page.eval(() => document.querySelector('#composerText').value), '', '送信できたら空にする')
})

test('文字入力: 変換中は送らず、確定後の文字列だけを送る', async () => {
  const before = (await notepad(page)).text
  const reply = await page.eval(() => {
    const field = document.querySelector('#composerText')
    field.dispatchEvent(new CompositionEvent('compositionstart'))
    field.value = 'にほん'
    field.dispatchEvent(new InputEvent('input', { isComposing: true }))
    document.querySelector('#sendText').click()
    const reply = document.querySelector('#composerResult').textContent
    field.value = '日本'
    field.dispatchEvent(new CompositionEvent('compositionend'))
    return [reply, field.value]
  })
  assert.match(reply[0], /変換中です/)
  assert.match(await compose(page, '日本'), /送信しました/)
  await untilNotepad(page, state => state.text === before + '日本', '確定後の反映')
})

test('文字入力: 作品の文字を消せる', async () => {
  const before = (await notepad(page)).text
  await click('#composerBackspace')
  await untilNotepad(page, state => state.text === before.slice(0, -1), '1 文字の削除')
})

test('文字入力: 送信に失敗したら、入力を残して理由を示す', async () => {
  const before = (await notepad(page)).text
  // 補助プログラムへの合図だけを止め、応答がない状態を作る
  await page.eval(() => {
    const module = document.querySelector('#screen iframe').contentWindow.Module
    window.realKey = module._boxedwineEmscriptenKey
    module._boxedwineEmscriptenKey = () => {}
  })
  assert.match(await compose(page, '消えない文字', 40000), /確かめられませんでした/)
  await page.eval(() => { document.querySelector('#screen iframe').contentWindow.Module._boxedwineEmscriptenKey = window.realKey })
  assert.equal(await page.eval(() => document.querySelector('#composerText').value), '消えない文字')
  assert.equal((await notepad(page)).text, before)
})

test('文字入力: 遅れた合図と応答が重なっても、1 回だけ入り、別の送信の成功にしない', async () => {
  const start = (await notepad(page)).text
  const size = () => page.eval(() => document.querySelector('#screen iframe').contentWindow.FS.stat('/novel-input/text.bin').size)
  // 補助プログラムは実際に文字を入れるが、その応答だけが届かない状態を作る
  await page.eval(() => {
    window.realLog = window.novelHost.log
    window.late = []
    window.novelHost.log = (line, isError) => (/novel-input:/.test(line) ? window.late.push(line) : window.realLog(line, isError))
  })
  assert.match(await compose(page, '遅延一', 40000), /確かめられませんでした/)
  await untilNotepad(page, state => state.text === start + '遅延一', '1 回目の反映')
  assert.equal(await page.eval(() => document.querySelector('#composerText').value), '遅延一')
  assert.equal(await size(), 0, '応答がないときも空にする')

  // 気付かずに送り直しても、二重には入らない
  await page.eval(() => { window.novelHost.log = window.realLog })
  assert.match(await compose(page, '遅延一'), /すでに届いていました/)
  assert.equal(await page.eval(() => document.querySelector('#composerText').value), '遅延一')
  assert.equal(await size(), 0)

  // 同じ長さの別の文字列を送る間に、前回の応答と、余分な合図が届く
  await page.eval(() => {
    const module = document.querySelector('#screen iframe').contentWindow.Module
    const real = module._boxedwineEmscriptenKey
    module._boxedwineEmscriptenKey = (scan, key, down) => {
      real(scan, key, down)
      if (scan !== 71 || down) return
      module._boxedwineEmscriptenKey = real
      for (let i = 0; i < 3; i++) {
        real(71, 0, 1)
        real(71, 0, 0)
      }
      for (const line of window.late) window.realLog(line, false)
      window.after = document.querySelector('#composerText').value
      window.shown = document.querySelector('#composerResult').textContent
    }
  })
  assert.match(await compose(page, '別送二'), /送信しました/)
  assert.deepEqual(await page.eval(() => [window.late.length, window.after, window.shown]), [1, '別送二', '送信しています…'], '前回の応答では、入力を消さない')
  await new Promise(resolve => setTimeout(resolve, 3000))
  assert.equal((await notepad(page)).text, start + '遅延一別送二', '合図が重なっても、1 回だけ入る')
  assert.equal(await size(), 0)
})

test('入力した文字は、ログにも設定にも通信にも残らない', async () => {
  await click('#closeComposer')
  assert.equal(await page.eval(() => document.activeElement.tagName), 'IFRAME', '閉じたら、作品へフォーカスを戻す')
  const stored = await page.eval(() => JSON.stringify({ ...localStorage }))
  for (const place of [await publicLog(page), await localLog(page), stored, JSON.stringify(page.requests)]) assert.doesNotMatch(place, /山田|日本"|消えない|遅延一|別送二|XYZ/)
  assert.equal(await page.eval(() => document.querySelector('#screen iframe').contentWindow.FS.stat('/novel-input/text.bin').size), 0)
})

test('タッチパッド: なぞるとカーソルが相対的に動き、離しても保たれ、クリックしない', async () => {
  await click('#toggleTrackPad')
  assert.equal(await page.eval(() => document.querySelector('#toggleTrackPad').getAttribute('aria-pressed')), 'true')
  const start = (await untilNotepad(page, state => state.cursor[0] > 0, '最初の位置')).cursor
  const { select, text } = await notepad(page)
  await finger(page, [[200, 100], [215, 100], [235, 115], [255, 130]])
  const moved = await untilNotepad(page, state => state.cursor[0] > start[0] + 20 && state.cursor[1] > start[1] + 10, 'カーソルの移動')
  assert.deepEqual([moved.select, moved.text, moved.menu[2]], [select, text, 0])
  await page.screenshot('trackpad')
})

test('タッチパッド: 画面端のメニューを、ホバーとタップで選べる', async () => {
  await pointAt(page, 20, 38) // 左上の File メニュー
  await finger(page, [[200, 150]])
  const { menu } = await untilNotepad(page, state => state.menu[2] > 0, 'メニューの表示')
  await page.screenshot('trackpad-menu')
  // 「編集」の上へなぞるだけで、隣のメニューに切り替わる（ホバーが届いている）
  await pointAt(page, 93, 38)
  await untilNotepad(page, state => state.menu[2] > 0 && state.menu[0] > menu[0], 'ホバーによる切り替え')
  await page.eval(() => [...document.querySelectorAll('#pad button')].find(item => item.textContent === 'Esc').click())
  await untilNotepad(page, state => state.menu[2] === 0, 'メニューが閉じる').catch(async () => {
    await page.eval(() => [...document.querySelectorAll('#pad button')].find(item => item.textContent === 'Esc').click())
    await untilNotepad(page, state => state.menu[2] === 0, 'メニューが閉じる')
  })
})

test('タッチパッド: 長押しからなぞると、文字を選択できる', async () => {
  const { edit } = await notepad(page)
  await pointAt(page, edit[0] + 6, edit[1] + 10)
  await finger(page, [[200, 150]]) // 先頭にカーソルを置く
  await untilNotepad(page, state => state.select.join() === '0,0', '先頭をクリック')
  await drag(page, [[200, 100], [215, 100], [230, 100], [245, 100]])
  const { select } = await untilNotepad(page, state => state.select[1] - state.select[0] >= 2, 'ドラッグ選択')
  assert.equal(select[0], 0)
  // 選択した範囲を、画面上の ⌫ で消す
  const { text } = await notepad(page)
  await page.eval(() => [...document.querySelectorAll('#pad button')].find(item => item.textContent === '⌫').click())
  await untilNotepad(page, state => state.text === text.slice(select[1]), '選択範囲の削除')
})

test('右クリックは、画面の中央ではなく現在位置に届く', async () => {
  const { edit } = await notepad(page)
  const target = [edit[0] + 60, edit[1] + 40]
  await pointAt(page, ...target)
  await page.eval(() => [...document.querySelectorAll('#pad button')].find(item => item.textContent === '右クリック').click())
  const { menu } = await untilNotepad(page, state => state.menu[2] > 0, '右クリックのメニュー')
  assert.ok(Math.abs(menu[0] - target[0]) < 8 && Math.abs(menu[1] - target[1]) < 8, `メニュー ${menu}、カーソル ${target}`)
  await page.screenshot('right-click')
  await page.eval(() => [...document.querySelectorAll('#pad button')].find(item => item.textContent === 'Esc').click())
  await untilNotepad(page, state => state.menu[2] === 0, 'メニューが閉じる')
})

test('回転しても位置が保たれ、押しっぱなしは解除される', async () => {
  const before = (await notepad(page)).cursor
  const held = await page.eval(async () => {
    const button = [...document.querySelectorAll('#pad button')].find(item => item.textContent === 'Ctrl')
    button.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 5, bubbles: true, cancelable: true }))
    const during = 'held' in button.dataset
    window.dispatchEvent(new Event('blur'))
    return [during, 'held' in button.dataset]
  })
  assert.deepEqual(held, [true, false])
  await page.resize(740, 340)
  await new Promise(resolve => setTimeout(resolve, 800))
  const { shown, expected } = await page.eval(([x, y]) => {
    const canvas = document.querySelector('#screen iframe').contentDocument.querySelector('#canvas')
    const frame = document.querySelector('#screen iframe').getBoundingClientRect()
    const box = canvas.getBoundingClientRect()
    const cursor = document.querySelector('#cursor').getBoundingClientRect()
    return { shown: [cursor.left + 1, cursor.top + 1], expected: [frame.left + box.left + x * box.width / canvas.width, frame.top + box.top + y * box.height / canvas.height] }
  }, before)
  assert.ok(Math.hypot(shown[0] - expected[0], shown[1] - expected[1]) < 3, JSON.stringify({ shown, expected }))
  await page.screenshot('trackpad-landscape')
  await page.resize(393, 740)
})

test('直接タップへ戻せ、その間タッチパッドは反応しない', async () => {
  await click('#toggleTrackPad')
  assert.equal(await page.eval(() => document.querySelector('#trackPad').hidden), true)
  assert.match(await readGuestFile(page, '/d_drive/probe-notepad.txt'), /text=/)
})
