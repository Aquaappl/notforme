// 画面幅とタッチのエミュレーション。iPhone 実機での確認の代わりにはならない。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { BROWSER, idle, openPlayer, pickAndRead } from '../support/browser.mjs'
import { fakeExe, fakeX64, probeExe, remove, tempDir, writeTree } from '../support/fixtures.mjs'
import { launch, localLog, readGuestFile, START_TIMEOUT } from '../support/guest.mjs'

let player, page, dir
before(async () => {
  dir = tempDir('mobile')
  player = await openPlayer({ mobile: true })
  page = player.page
  await page.resize(393, 740)
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})

const overflow = () => page.eval(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)

/** 見えているボタンや入力欄が 44px 以上で、画面の横幅からはみ出さない。 */
async function buttonsFit(what) {
  const bad = await page.eval(() => [...document.querySelectorAll('button, select, textarea, input, summary, label.check')]
    .filter(item => item.checkVisibility({ visibilityProperty: true }) && !item.matches('label input'))
    .map(item => [item.id || item.textContent.trim().slice(0, 20), item.getBoundingClientRect()])
    .filter(([, box]) => box.width < 44 || box.height < 44 || box.left < 0 || box.right > innerWidth + 0.5)
    .map(([name, box]) => `${name}: ${Math.round(box.width)}×${Math.round(box.height)} 左 ${Math.round(box.left)} 右 ${Math.round(box.right)}`))
  assert.deepEqual(bad, [], what)
}
const settle = () => new Promise(resolve => setTimeout(resolve, 500))

test('iPhone の幅で横にはみ出さず、入力欄は 16px 以上', async () => {
  await page.screenshot('mobile-home')
  assert.ok(await overflow() <= 0)
  await buttonsFit('ホーム')
  const root = writeTree(join(dir, '作品'), {
    'とても長い名前のフォルダ/とても長い名前のサブフォルダ/とても長い名前の実行ファイル.exe': fakeExe(),
    'config.exe': fakeExe(), 'game64.exe': fakeX64(), 'probe.exe': probeExe(), 'data.xp3': Buffer.alloc(3000000),
  })
  const ui = await pickAndRead(page, 'folder', root)
  assert.equal(ui.exes.length, 4)
  await page.eval(() => document.querySelectorAll('#choices details').forEach(item => { item.open = true }))
  assert.ok(await overflow() <= 0)
  const sizes = await page.eval(() => [...document.querySelectorAll('select, textarea, button')].filter(item => item.offsetParent).map(item => [item.id || item.textContent, parseFloat(getComputedStyle(item).fontSize), item.offsetHeight]))
  for (const [name, font, height] of sizes) assert.ok(font >= 16 && height >= 44, `${name}: 文字 ${font}px、高さ ${height}px`)
  await buttonsFit('選択後')
  await page.eval(() => document.querySelector('#choices').scrollIntoView())
  await page.screenshot('mobile-choices')
})

test('幅 320px と、文字を 200% に拡大した状態でも、はみ出さない', async () => {
  for (const [name, width, height, scale] of [['w320', 320, 640, 1], ['w390', 390, 700, 1], ['large-text', 390, 700, 2], ['landscape', 740, 340, 1], ['pc', 1280, 800, 1]]) {
    await page.resize(width, height)
    await page.eval(scale => {
      document.documentElement.style.fontSize = scale === 1 ? '' : 16 * scale + 'px'
      document.querySelectorAll('details').forEach(item => { item.open = scale > 1 })
      scrollTo(0, 0)
    }, scale)
    await settle()
    assert.ok(await overflow() <= 0, name)
    await buttonsFit(name)
    await page.screenshot('ready-' + name)
    await page.eval(() => document.querySelector('#homeLog').click())
    await settle()
    await buttonsFit('ログ ' + name)
    const dialog = await page.eval(() => {
      const box = document.querySelector('#logDialog').getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight + 1
    })
    assert.ok(dialog, 'ログの画面が収まる: ' + name)
    await page.screenshot('log-' + name)
    await page.eval(() => document.querySelector('#closeLog').click())
  }
  await page.eval(() => { document.documentElement.style.fontSize = '' })
  await page.resize(393, 740)
})

test('起動ボタンは、設定を開いていても画面の中にある', async () => {
  await page.eval(() => {
    document.querySelector('#settings').open = true
    document.querySelector('#workDir').scrollIntoView({ block: 'center' })
  })
  const box = await page.eval(() => {
    const { top, bottom } = document.querySelector('#play').getBoundingClientRect()
    return top > 0 && bottom <= innerHeight
  })
  assert.ok(box)
})

test('実行画面が画面内に収まり、タップがクリックとして届く', async () => {
  await launch(page, { exe: 'probe.exe', args: ['window'] })
  await page.waitFor(() => document.querySelector('#status').dataset.kind === 'ok', { timeout: START_TIMEOUT, what: '描画の検出' })
  const fits = () => page.eval(() => {
    const frame = document.querySelector('#screen iframe')
    const canvas = frame.contentDocument.querySelector('#boxedwine-webgl-canvas-0, #canvas')
    const pad = document.querySelector('#pad').getBoundingClientRect()
    const box = canvas.getBoundingClientRect()
    const outer = frame.getBoundingClientRect()
    return { pad: pad.bottom <= innerHeight + 1, right: pad.right <= innerWidth + 1, canvas: box.right <= outer.width + 1 && box.bottom <= outer.height + 1, width: box.width, height: outer.height }
  })
  await page.screenshot('mobile-run')
  await buttonsFit('縦画面')
  const portrait = await fits()
  assert.ok(portrait.pad && portrait.right && portrait.canvas, JSON.stringify(portrait))
  if (BROWSER !== 'chromium') return // WebKitGTK のドライバーはタッチを送れない

  const tap = await page.eval(() => {
    const outer = document.querySelector('#screen iframe').getBoundingClientRect()
    const box = document.querySelector('#screen iframe').contentDocument.querySelector('#canvas').getBoundingClientRect()
    return { x: outer.left + box.left + box.width / 2, y: outer.top + box.top + box.height / 2 }
  })
  await page.page.touchscreen.tap(tap.x, tap.y)
  let events = ''
  for (let i = 0; i < 30 && !/lup/.test(events); i++) {
    await new Promise(resolve => setTimeout(resolve, 300))
    events = await readGuestFile(page, '/d_drive/probe-events.txt')
  }
  const [, x, y] = events.match(/ldown (-?\d+) (-?\d+)\nlup/) ?? assert.fail('クリックが届かない: ' + events)
  assert.ok(Math.abs(x - 400) < 12 && Math.abs(y - 300) < 12, `画面の中央をタップした位置 ${x}, ${y}`)

  await page.resize(740, 340)
  await new Promise(resolve => setTimeout(resolve, 500))
  await page.screenshot('mobile-landscape')
  await buttonsFit('横画面')
  const landscape = await fits()
  assert.ok(landscape.pad && landscape.right && landscape.canvas && landscape.height > 240, JSON.stringify(landscape))

  // 異常の表示が出ても、操作ボタンが画面の外へ押し出されない
  await page.eval(() => {
    window.novelHost.log('0024:err:module:import_dll Library とても長い名前の部品.dll (which is needed by L"D:\\\\とても長い名前のプラグイン.dll") not found', true)
    window.novelHost.log('wine: Unhandled page fault on read access to 00000000 at address 00401000 (thread 0024), starting debugger...', true)
  })
  for (const [name, width, height] of [['mobile-issues-landscape', 740, 340], ['mobile-issues', 393, 740]]) {
    await page.resize(width, height)
    await new Promise(resolve => setTimeout(resolve, 500))
    await page.screenshot(name)
    const box = await fits()
    assert.ok(box.pad && box.right && box.canvas, name + JSON.stringify(box))
    assert.equal(await page.eval(() => {
      const button = document.querySelector('#closeIssues').getBoundingClientRect()
      return document.elementFromPoint(button.left + button.width / 2, button.top + button.height / 2)?.id
    }), 'closeIssues', name + ': 「確認した」がほかの部品に隠れている')
  }
})

test('実行画面: 320px・拡大した文字・キーボード表示中・PC でも、操作と作品の画面が残る', { skip: BROWSER !== 'chromium' && '大きさを変えられるのは Chromium だけ' }, async () => {
  await page.eval(() => document.querySelector('#closeIssues').click())
  for (const [name, width, height, scale] of [['w320', 320, 640, 1], ['w390', 390, 700, 1], ['large-text', 390, 700, 2], ['landscape', 740, 340, 1], ['small-landscape', 568, 270, 1], ['pc', 1280, 800, 1]]) {
    await page.resize(width, height)
    await page.eval(scale => { document.documentElement.style.fontSize = scale === 1 ? '' : 16 * scale + 'px' }, scale)
    await settle()
    await buttonsFit(name)
    await page.screenshot('play-' + name)
    const screen = await page.eval(() => document.querySelector('#screen').getBoundingClientRect().toJSON())
    assert.ok(screen.width >= 200 && screen.height >= 120, name + JSON.stringify(screen))
    await page.eval(() => document.querySelector('#togglePad').click())
    const wider = await page.eval(() => document.querySelector('#screen').getBoundingClientRect().toJSON())
    assert.ok(wider.width * wider.height > screen.width * screen.height, 'キーを畳むと、作品の画面が広がる: ' + name)
    await page.eval(() => document.querySelector('#togglePad').click())
  }
  await page.eval(() => { document.documentElement.style.fontSize = '' })
  // 画面上のキーボードが開くと、見えている範囲（visualViewport）だけが縮む
  await page.resize(390, 700)
  await page.eval(() => {
    document.querySelector('#openComposer').click()
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 370 })
    visualViewport.dispatchEvent(new Event('resize'))
  })
  await settle()
  await page.screenshot('play-keyboard')
  const bottoms = await page.eval(() => ['#composer', '#screen'].map(selector => document.querySelector(selector).getBoundingClientRect()).map(({ bottom, height }) => [bottom, height]))
  assert.ok(bottoms[0][0] <= 370 && bottoms[1][1] >= 120, JSON.stringify(bottoms))
  await page.eval(() => {
    delete visualViewport.height
    document.querySelector('#closeComposer').click()
    visualViewport.dispatchEvent(new Event('resize'))
  })
  assert.equal(await page.eval(() => document.querySelector('#stage').style.height), '')
})

test('吉里吉里モード: 画面に収まり、1 回のタップで 1 回だけ進む', async () => {
  await page.eval(() => document.querySelector('#quit').click())
  await page.waitFor(() => document.querySelector('#stage').hidden, { what: '終了' })
  await page.resize(393, 740)
  await page.eval(() => {
    document.querySelector('#diagnostics').open = true
    document.querySelector('#krkrTrial').click()
  })
  await idle(page)
  assert.ok(await overflow() <= 0)
  if (BROWSER === 'chromium') await page.page.tap('#soundTest')
  else await page.eval(() => document.querySelector('#soundTest').click())
  await buttonsFit('吉里吉里モードの選択後')
  await page.eval(() => document.querySelector('#choices').scrollIntoView())
  await page.screenshot('mobile-krkr-choices')
  if (BROWSER === 'chromium') await page.page.tap('#play')
  else await page.eval(() => document.querySelector('#play').click())
  await page.waitFor(() => document.querySelector('#stageAnswer button'), { what: '音の検出' })
  await buttonsFit('吉里吉里モードの縦画面')
  await page.screenshot('mobile-krkr-run')
  if (BROWSER !== 'chromium') return

  const count = async pattern => [...(await localLog(page)).matchAll(pattern)].reduce((sum, [, times]) => sum + Number(times ?? 1), 0)
  const touch = async () => {
    const at = await page.eval(() => {
      const box = document.querySelector('#screen iframe').getBoundingClientRect()
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 }
    })
    await page.page.touchscreen.tap(at.x, at.y)
    await settle()
  }
  const waits = /NOVEL05 wait(?: ×(\d+))?/g
  const before = await count(waits)
  await touch()
  assert.equal(await count(waits), before + 1, '1 回のタップで 1 ページ進む')
  await touch()
  assert.equal(await count(/NOVEL05 choice 2(?: ×(\d+))?/g), 1)
  await page.resize(740, 340)
  await settle()
  await buttonsFit('吉里吉里モードの横画面')
  await page.screenshot('mobile-krkr-landscape')
})
