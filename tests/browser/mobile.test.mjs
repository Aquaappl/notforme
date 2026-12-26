// 画面幅とタッチのエミュレーション。iPhone 実機での確認の代わりにはならない。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { BROWSER, openPlayer, pickAndRead } from '../support/browser.mjs'
import { fakeExe, fakeX64, probeExe, remove, tempDir, writeTree } from '../support/fixtures.mjs'
import { launch, readGuestFile, START_TIMEOUT } from '../support/guest.mjs'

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

test('iPhone の幅で横にはみ出さず、入力欄は 16px 以上', async () => {
  await page.screenshot('mobile-home')
  assert.ok(await overflow() <= 0)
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
  await page.eval(() => document.querySelector('#choices').scrollIntoView())
  await page.screenshot('mobile-choices')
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
