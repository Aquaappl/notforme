// 起動まわり。Wine の中で検証用 EXE を動かし、ゲームから見た状態を確かめる。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { BROWSER, openPlayer, pickAndRead, idle, readUi } from '../support/browser.mjs'
import { fakeExe, fakeX64, probeExe, remove, tempDir, writeTree, writeZip } from '../support/fixtures.mjs'
import { driveSnapshot, launch, localLog, pressPad, probe, publicLog, quit, readGuestFile, readStatus, START_TIMEOUT } from '../support/guest.mjs'

let player, page, dir
before(async () => {
  dir = tempDir('launch')
  player = await openPlayer()
  page = player.page
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})

// 途中で失敗しても、次のテストを初期画面から始める
afterEach(() => page.eval(() => {
  document.querySelector('#logDialog').close()
  if (!document.querySelector('#stage').hidden) document.querySelector('#quit').click()
}))

const untilDrawn = () => page.waitFor(() => document.querySelector('#status').dataset.kind === 'ok', { timeout: START_TIMEOUT, interval: 250, what: '描画の検出' })

test('Wine の start.exe から開いたメモ帳が、画面に描かれる', async () => {
  await page.eval(() => document.querySelector('#trial').click())
  await idle(page)
  assert.equal((await readUi(page)).selected, 'start.exe')
  await launch(page, {})
  // 背景だけの段階を「起動成功」と表示しないこと
  const seen = new Set()
  await page.waitFor(() => /背景だけ/.test(document.querySelector('#status').textContent), { timeout: START_TIMEOUT, what: '背景だけの表示' })
  seen.add((await readStatus(page)).kind)
  assert.deepEqual([...seen], ['warn'])
  await untilDrawn()
  await new Promise(resolve => setTimeout(resolve, 3000))
  await page.screenshot('notepad')
  // メモ帳の白い編集領域が、画面の 2 割以上を占めることを画素で確かめる
  const white = await page.eval(() => {
    const copy = document.createElement('canvas')
    copy.width = 800
    copy.height = 600
    const context = copy.getContext('2d')
    // 描画先は方式によって 2 枚の canvas のどちらかになる
    for (const canvas of document.querySelector('#screen iframe').contentDocument.querySelectorAll('canvas')) context.drawImage(canvas, 0, 0, 800, 600)
    const { data } = context.getImageData(0, 0, copy.width, copy.height)
    let count = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] > 250 && data[i + 1] > 250 && data[i + 2] > 250) count++
    return count / (data.length / 4)
  })
  assert.ok(white > 0.2, `白い領域の割合 ${white}`)

  const snapshot = await driveSnapshot(page)
  assert.equal(snapshot.rangeReadable, true)
  assert.ok(snapshot.cacheBytes <= snapshot.cacheLimit)
  assert.match(await publicLog(page), /\[wine-image\] mode=range/, 'Wine の実行環境が範囲読み込みされている')
  await quit(page)
  assert.equal(await page.eval(() => document.querySelector('#frame').children.length), 0, '終了後に iframe が残らない')
})

test('階層・日本語名・空白を含む引数・作業フォルダが、そのままゲームに届く', async () => {
  const root = writeTree(join(dir, '作品'), {
    '起動 ランチャー.exe': probeExe(),
    'bin/game.exe': probeExe(),
    'bin/設定.exe': fakeExe(),
    'bin/game64.exe': fakeX64(),
    'unins000.exe': fakeExe(),
    'データ 集/第一章/表示ソ.txt': '日本語',
    'データ 集/UTF16.ks': Buffer.from([0xff, 0xfe, 0x42, 0x30, 0x44, 0x30]),
    'save/config.ini': 'volume=5\r\n',
  })
  const ui = await pickAndRead(page, 'folder', root)
  assert.match(ui.format, /吉里吉里系/)
  assert.equal(ui.selected, '', '複数の候補があるときは、勝手に選ばない')
  assert.equal(ui.canPlay, false)
  assert.deepEqual(ui.exes.map(({ path, disabled }) => [path, disabled]), [
    ['bin/game.exe', false], ['bin/game64.exe', true], ['起動 ランチャー.exe', false], ['bin/設定.exe', false], ['unins000.exe', false],
  ].sort((a, b) => ui.exes.findIndex(exe => exe.path === a[0]) - ui.exes.findIndex(exe => exe.path === b[0])))
  assert.match(ui.exes.find(exe => exe.path === 'bin/game64.exe').text, /64ビット/)
  assert.match(ui.exes.find(exe => exe.path === 'bin/設定.exe').text, /設定候補/)

  const args = [
    'info', 'list', 'D:\\データ 集',
    'ansi', 'D:\\データ 集\\第一章\\表示ソ.txt',
    'read', 'D:\\データ 集\\UTF16.ks', '0', '6',
    'write', 'D:\\save\\config.ini', '7', '10',
    'create', 'D:\\save\\新しいセーブ.dat', 'セーブ',
    'truncate', 'D:\\save\\config.ini', '3',
    'exit', '3', '--', 'a b  c', '日本 語', '"quoted"', '-flag=1',
  ]
  const lines = await probe(page, args, { exe: 'bin/game.exe', workDir: 'データ 集', remember: true })
  const text = lines.join('\n')
  assert.match(text, /info acp=932 oem=932/)
  assert.ok(lines.includes('cwd D:\\データ 集'), text)
  assert.deepEqual(lines.filter(line => line.startsWith('arg ')).slice(1).map(line => line.slice(4)), args)
  assert.ok(lines.includes('file 9 D:\\データ 集\\第一章\\表示ソ.txt'))
  assert.match(text, /ansi lossy=0 count=9/, 'ANSI 版の API でも日本語名を開ける')
  assert.match(text, /read offset=0 size=6 count=6 crc=05b82bd8/, 'BOM で始まるファイルが化けない')
  assert.match(text, /write same=1 size=10/)
  assert.match(text, /write same=1 size=9/)
  assert.match(text, /truncate ok=1 size=3/)
  assert.equal(readFileSync(join(root, 'save/config.ini'), 'utf8'), 'volume=5\r\n', '元のファイルは変わらない')

  // 画面を出さずに終わったことが、起動中のまま放置されずに伝わる
  await page.waitFor(() => /画面を出さずに終了/.test(document.querySelector('#status').textContent), { timeout: 120000, what: '終了の検出' })
  assert.equal((await readStatus(page)).kind, 'error')

  const hidden = await publicLog(page)
  for (const secret of ['データ', 'game.exe', 'quoted', '表示', 'config', 'D:', '作品', 'a b']) assert.ok(!hidden.includes(secret), `公開用ログに ${secret} が残っている`)
  assert.ok((await localLog(page)).includes('game.exe'), '端末内ログには残る')
  await quit(page)
})

test('記憶した設定を復元し、チェックを外して起動すると削除する', async () => {
  // 1 つ前のテストで記憶した内容を、別の選択を挟んで復元する
  await pickAndRead(page, 'folder', writeTree(join(dir, '別作品'), { 'other.exe': fakeExe() }))
  const ui = await pickAndRead(page, 'folder', join(dir, '作品'))
  assert.equal(ui.selected, 'bin/game.exe')
  const read = () => page.eval(() => ({
    args: document.querySelector('#args').value,
    dir: document.querySelector('#workDir').value,
    remember: document.querySelector('#remember').checked,
    keys: Object.keys(localStorage).filter(key => key.startsWith('novel04-profile-')).length,
  }))
  const saved = await read()
  assert.equal(saved.dir, 'データ 集')
  assert.ok(saved.args.split('\n').includes('a b  c'))
  assert.deepEqual([saved.remember, saved.keys], [true, 1])
  await probe(page, ['exit', '0'], { remember: false })
  assert.equal((await read()).keys, 0)
  await quit(page)
})

test('日本語の画面が描かれ、キー・クリック・右クリックが届く', async () => {
  const root = writeTree(join(dir, '入力'), { 'probe.exe': probeExe() })
  await pickAndRead(page, 'folder', root)
  await probe(page, ['window'])
  await untilDrawn()
  await page.screenshot('japanese-window')
  for (const label of ['決定', '↑', 'Z', '右クリック']) await pressPad(page, label)
  const wanted = ['keydown 13', 'keyup 13', 'keydown 38', 'keyup 38', 'keydown 90', 'keyup 90', 'rdown', 'rup']
  let events = []
  for (let i = 0; i < 40 && !wanted.every(name => events.includes(name)); i++) {
    await new Promise(resolve => setTimeout(resolve, 500))
    events = (await readGuestFile(page, '/d_drive/probe-events.txt')).split('\n')
  }
  for (const name of wanted) assert.ok(events.includes(name), `${name} が届かない: ${events.join(', ')}`)
  await quit(page)
})

test('既定の実行方式は WebKit だけ JIT なしで、もう一方の方式でも起動する', async () => {
  const [normal, other] = BROWSER === 'webkit' ? ['interpreter', 'jit'] : ['jit', 'interpreter']
  await pickAndRead(page, 'folder', join(dir, '入力'))
  assert.equal(await page.eval(() => document.querySelector('#mode').value), normal)
  const lines = await probe(page, ['info'], { mode: other })
  assert.match(lines.join('\n'), /info acp=932/)
  const path = await page.eval(() => document.querySelector('#screen iframe').contentWindow.location.pathname)
  assert.ok(path.endsWith(other === 'jit' ? '/runtime/st-jit/boxedwine.html' : '/runtime/st/boxedwine.html'), path)
  await quit(page)
})

test('隠れている真っ黒な描画面があっても、作品の画面を見落とさない', async () => {
  const states = await page.eval(async () => {
    const { ScreenWatch } = await import(window.novelBase + 'js/launch/screen-watch.js')
    const frame = document.body.appendChild(document.createElement('iframe'))
    const doc = frame.contentDocument
    doc.body.innerHTML = '<canvas id="canvas" width="80" height="60"></canvas><canvas id="boxedwine-webgl-canvas-0" width="80" height="60"></canvas>'
    const [main, layer] = doc.querySelectorAll('canvas')
    layer.style.visibility = 'hidden'
    const paint = (canvas, color, width) => Object.assign(canvas.getContext('2d'), { fillStyle: color }).fillRect(0, 0, width, 60)
    paint(main, '#fff', 80)
    paint(main, '#c33', 40)
    paint(layer, '#000', 80)
    const states = []
    const watch = new ScreenWatch(doc, ({ state }) => states.push(state), 1e6)
    watch.check()
    layer.style.visibility = 'visible' // 使われ始めたら、上の描画面を見る
    watch.check()
    watch.stop()
    frame.remove()
    return states
  })
  assert.deepEqual(states, ['content', 'blank'])
})

test('Windows の画面の大きさを変えて起動できる', async () => {
  await pickAndRead(page, 'folder', writeTree(join(dir, '画面'), { 'probe.exe': probeExe() }))
  await launch(page, { exe: 'probe.exe', args: ['window'], desktop: '1280x720' })
  await page.waitFor(() => document.querySelector('#status').dataset.kind === 'ok', { timeout: START_TIMEOUT, what: '描画の検出' })
  assert.deepEqual(await page.eval(() => {
    const { width, height } = document.querySelector('#screen iframe').contentDocument.querySelector('#canvas')
    return [width, height]
  }), [1280, 720])
  assert.match(await publicLog(page), /desktop=1280x720/)
  await quit(page)
})

test('画素を取得できない環境では、起動成功とも背景だけとも言わない', async () => {
  await pickAndRead(page, 'folder', join(dir, '入力'))
  await launch(page, { args: ['window'] })
  await page.eval(() => {
    const wait = setInterval(() => {
      const inner = document.querySelector('#screen iframe')?.contentWindow
      if (!inner?.CanvasRenderingContext2D) return
      inner.CanvasRenderingContext2D.prototype.getImageData = () => { throw new inner.DOMException('', 'InvalidStateError') }
      clearInterval(wait)
    }, 1)
  })
  await page.waitFor(() => /自動では判定できません/.test(document.querySelector('#status').textContent), { timeout: START_TIMEOUT, what: '判定できない旨の表示' })
  assert.equal((await readStatus(page)).kind, 'warn')
  await quit(page)
})

test('ZIP の中の EXE を、別のサブフォルダを作業フォルダにして起動する', async () => {
  const path = join(dir, 'game.zip')
  writeZip(path, [
    { name: '作品/system/engine.exe', data: probeExe(), method: 8, flags: 0x800 },
    { name: '作品/data/音楽.dat', data: Buffer.from('music'), flags: 0x800 },
  ])
  const ui = await pickAndRead(page, 'zip', path)
  assert.deepEqual(ui.exes.map(exe => exe.path), ['作品/system/engine.exe'])
  const lines = await probe(page, ['info', 'list', '.'], { workDir: '作品/data' })
  assert.ok(lines.includes('cwd D:\\作品\\data'))
  assert.ok(lines.includes('file 5 .\\音楽.dat'))
  await quit(page)
})

test('制限付き JIT、先読み、描画間引きで検証用 EXE を起動する', { skip: BROWSER !== 'chromium' }, async () => {
  await pickAndRead(page, 'folder', writeTree(join(dir, '速度'), { 'probe.exe': probeExe() }))
  await page.eval(() => {
    document.querySelector('#preloadWine').checked = true
    document.querySelector('#limitFrames').checked = true
  })
  await launch(page, { args: ['window'], mode: 'limited' })
  await untilDrawn()
  const log = await publicLog(page)
  assert.match(log, /\[wine-image\] mode=preloaded/)
  assert.match(log, /\[wine-content\] ms=\d+ mode=limited/)
  await quit(page)
})
