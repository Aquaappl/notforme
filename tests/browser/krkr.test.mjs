// 吉里吉里モード（実験）。自作のデータを実際のエンジンで動かし、描画・進行・分岐・発音を別々に確かめる。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { closeSync, ftruncateSync, mkdirSync, openSync, writeSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { BROWSER, idle, openPlayer, pickAndRead, readUi } from '../support/browser.mjs'
import { fakeExe, GiB, remove, tempDir, writeTree } from '../support/fixtures.mjs'
import { localLog, publicLog, quit, readIssues, readStatus } from '../support/guest.mjs'
import { writeKag3 } from '../support/kag3.mjs'
import { demoFiles } from '../../scripts/krkr-demo.mjs'
import { packParts, packXp3 } from '../../scripts/xp3-pack.mjs'

const CHROMIUM = BROWSER === 'chromium'
let player, page, dir
before(async () => {
  dir = tempDir('krkr')
  player = await openPlayer()
  page = player.page
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})

/** Chromium では本物のクリックを使う。音声の許可は、スクリプトからの click() では得られない。 */
const press = id => (CHROMIUM ? page.page.click('#' + id) : page.eval(id => document.getElementById(id).click(), id))
const openTrial = async () => {
  await page.eval(() => { document.querySelector('#diagnostics').open = true })
  await press('krkrTrial')
  await idle(page)
}
const start = async () => {
  await press('play')
  await page.waitFor(() => !document.querySelector('#stage').hidden || !document.querySelector('#message').hidden, { what: '起動' })
}
const drawn = () => page.waitFor(() => document.querySelector('#status').dataset.kind === 'ok', { what: '描画の検出' })
const inLog = (pattern, what) => page.waitFor(source => {
  document.querySelector('#openLog').click()
  document.querySelector('[name=logKind][value=local]').click()
  const found = new RegExp(source).test(document.querySelector('#logText').value)
  document.querySelector('#closeLog').click()
  return found
}, { args: [pattern], what })

/** 作品の画面（800×600）の位置を押す。 */
const tap = (x, y) => tapIn(800, 600, x, y)
const kagTap = (x, y) => tapIn(640, 480, x, y)
async function tapIn(width, height, x, y) {
  const at = await page.eval((width, height, x, y) => {
    const frame = document.querySelector('#screen iframe')
    const outer = frame.getBoundingClientRect()
    const box = frame.contentDocument.querySelector('#canvas').getBoundingClientRect()
    const scale = Math.min(box.width / width, box.height / height)
    return { x: box.left + (box.width - width * scale) / 2 + x * scale, y: box.top + (box.height - height * scale) / 2 + y * scale, left: outer.left, top: outer.top }
  }, width, height, x, y)
  if (CHROMIUM) await page.page.mouse.click(at.left + at.x, at.top + at.y)
  else {
    await page.eval(({ x, y }) => {
      const { contentWindow: window, contentDocument: doc } = document.querySelector('#screen iframe')
      for (const type of ['mousemove', 'mousedown', 'mouseup']) {
        doc.querySelector('#canvas').dispatchEvent(new window.MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, buttons: type === 'mousedown' ? 1 : 0 }))
      }
    }, at)
  }
  await new Promise(resolve => setTimeout(resolve, 200))
}

const MARKS = ['audio', 'engine', 'present', 'content', 'ready', 'decoded', 'started', 'sound']
const readMarks = async () => Object.fromEntries([...(await publicLog(page)).matchAll(/\[timing\] mark=(\w+) ms=(\d+)/g)].map(([, name, ms]) => [name, Number(ms)]))

test('自作のデータで、描画・日本語の本文・進行・分岐・発音を確かめる', async () => {
  player.server.requests.length = 0
  await openTrial()
  assert.ok((await readUi(page)).canPlay)
  await start()
  await drawn()
  await inLog('NOVEL05 mark opening', '最初の場面')
  await page.waitFor(() => /聞こえますか/.test(document.querySelector('#stageAnswer').textContent), { what: '無音でない音の検出' })
  await page.screenshot('krkr-opening')

  await tap(400, 200)
  await tap(400, 200)
  await inLog('NOVEL05 choice 2', '選択肢')
  await page.screenshot('krkr-choice')
  await tap(400, 400) // 選択肢の外では進まない
  assert.doesNotMatch(await localLog(page), /mark (yes|no)/)
  await tap(400, 152)
  await inLog('NOVEL05 mark yes', '1 つ目の選択肢')
  await page.screenshot('krkr-yes')
  await tap(400, 200)
  await tap(400, 200)
  await tap(400, 200)
  await inLog('choice 2[^]*choice 2|choice 2 ×2', '2 回目の選択肢')
  await tap(400, 242)
  await inLog('NOVEL05 mark no', '2 つ目の選択肢')

  const marks = await readMarks()
  for (const name of MARKS) assert.ok(marks[name] >= 0, `${name} が記録されていない: ${JSON.stringify(marks)}`)
  assert.ok(marks.engine <= marks.present && marks.present <= marks.content && marks.started <= marks.sound + 50, JSON.stringify(marks))
  console.log(`  ${BROWSER} 初回: ${JSON.stringify(marks)}`)

  // Wine の実行環境も日本語環境も取得しない。送信もしない
  const paths = player.server.requests.map(({ path }) => path)
  assert.ok(paths.some(path => path.includes('runtime/krkr/krkr.wasm')))
  assert.deepEqual(paths.filter(path => /TinyCore|overlay|boxedwine|novel-input/.test(path)), [])
  for (const { method, length } of player.server.requests) assert.deepEqual([method, length || 0], ['GET', 0])

  await press('quit')
  await page.waitFor(() => document.querySelector('#stage').hidden)
  assert.match((await readUi(page)).message, /起動のタップからの時間: 最初の描画 \d+\.\d\d 秒/)
  assert.equal(await page.eval(() => document.querySelector('#screen iframe')), null)
  assert.deepEqual(page.errors, [])
})

test('2 回目は保存したエンジンを使い、聞こえたかの回答も記録する', async () => {
  await page.goto(player.server.url)
  await page.waitFor(() => window.novelReady)
  player.server.requests.length = 0
  await openTrial()
  await start()
  await drawn()
  await page.waitFor(() => document.querySelector('#stageAnswer button'), { what: '音の確認' })
  assert.deepEqual(player.server.requests.filter(({ path }) => /krkr\.wasm|\.ttf/.test(path)), [])
  await page.eval(() => document.querySelector('#stageAnswer button').click())
  const text = await publicLog(page)
  assert.match(text, /\[krkr-assets\] cached=true/)
  assert.match(text, /\[heard\] source=game heard=true/)
  console.log(`  ${BROWSER} 保存済み: ${JSON.stringify(await readMarks())}`)
})

test('音が中断されたら知らせ、ボタンで再開できる', async () => {
  await page.eval(() => window.novelHost.audioContext.suspend())
  await page.waitFor(() => !document.querySelector('#audioStopped').hidden, { what: '中断の表示' })
  assert.match(await publicLog(page), /\[audio-context\] state=suspended/)
  await press('resumeAudio')
  await page.waitFor(() => document.querySelector('#audioStopped').hidden, { what: '再開' })
  assert.equal(await page.eval(() => window.novelHost.audioContext.state), 'running')
  await quit(page)
})

test('テスト音は、エンジンを起動せずに確かめられる', async () => {
  await openTrial()
  await press('soundTest')
  assert.match(await page.eval(() => document.querySelector('#soundAnswer').textContent), /聞こえますか/)
  await page.eval(() => document.querySelectorAll('#soundAnswer button')[1].click())
  assert.match(await publicLog(page), /\[tone\][^]*\[heard\] source=tone heard=false/)
})

const secret = 'ひみつの作品'
const folder = (name, files) => writeTree(join(dir, name, secret), files)
/** 目次の「格納した大きさ」だけを、元の大きさより大きくしたもの。 */
function mismatched(files) {
  const data = packXp3(files, { packIndex: false, packFiles: false })
  data.writeBigUInt64LE(BigInt(16 * 1048576), data.lastIndexOf('segm') + 12 + 20)
  return Buffer.concat([data, Buffer.alloc(16 * 1048576)])
}
const krkrState = () => page.eval(() => ({
  shown: !document.querySelector('#engineChoice').hidden,
  usable: !document.querySelector('#engineKrkr').disabled,
  chosen: document.querySelector('#engineKrkr').checked,
  windows: !document.querySelector('#windowsSettings').hidden,
  text: document.querySelector('#krkrVerdict').textContent,
}))

test('互換モードが既定で、選んだときだけ吉里吉里モードになる', async () => {
  await pickAndRead(page, 'folder', folder('both', { 'game.exe': fakeExe(), 'data.xp3': packXp3(demoFiles()) }))
  let state = await krkrState()
  assert.deepEqual([state.shown, state.usable, state.chosen, state.windows], [true, true, false, true])
  assert.match(state.text, /起動して確かめます/)
  await press('engineKrkr')
  state = await krkrState()
  assert.deepEqual([state.chosen, state.windows], [true, false])
  await page.screenshot('krkr-choices')
  await press('engineCompat')
  assert.equal((await krkrState()).windows, true)
  assert.ok((await readUi(page)).canPlay)

  await pickAndRead(page, 'folder', folder('plain', { 'game.exe': fakeExe(), 'data.bin': 'x' }))
  assert.equal((await krkrState()).shown, false)
})

test('保護・破損・起動スクリプトなしは、理由を示して選べないようにする', async () => {
  const startup = { 'startup.tjs': 'Debug.message("x");' }
  for (const [name, data, reason] of [
    ['protected', packXp3(startup, { transform: bytes => bytes.map(byte => byte ^ 0x33) }), /保護は解除しない/],
    ['broken', Buffer.from('これは XP3 ではありません。名前だけが同じです。'), /標準の形式として読めません/],
    ['no-startup', packXp3({ 'a.png': 'x' }), /startup\.tjs/],
    ['mismatch', mismatched(startup), /標準の形式として読めません/],
  ]) {
    const ui = await pickAndRead(page, 'folder', folder(name, { 'game.exe': fakeExe(), 'data.xp3': data }))
    const state = await krkrState()
    assert.deepEqual([state.usable, state.chosen, state.windows, ui.canPlay], [false, false, true, true], name)
    assert.match(state.text, reason)
    assert.match(state.text, /互換モードは、これまでどおり使えます/)
  }
})

test('未対応のプラグインとスクリプトのエラーを、動作中と区別して伝える', async () => {
  await pickAndRead(page, 'folder', folder('plugin', { 'data.xp3': packXp3({ 'startup.tjs': 'Plugins.link("himitsu.dll");' }) }))
  assert.match((await krkrState()).text, /himitsu\.dll/)
  await press('engineKrkr')
  await start()
  await page.waitFor(() => document.querySelector('#status').dataset.kind === 'error', { what: 'エラーの表示' })
  const issues = await readIssues(page)
  assert.ok(issues.some(([level, text]) => level === 'warn' && /himitsu\.dll/.test(text)), JSON.stringify(issues))
  assert.ok(issues.some(([level]) => level === 'error'), JSON.stringify(issues))
  const text = await publicLog(page)
  assert.match(text, /\[plugin-missing\]/)
  assert.match(text, /\[script-error\]/)
  assert.doesNotMatch(text, /himitsu|ひみつ|data\.xp3|startup\.tjs/, '公開用ログに名前を残さない')
  assert.doesNotMatch((await readStatus(page)).text, /検出しました/)
  await page.eval(() => document.querySelector('#quit').click())
  await page.waitFor(() => document.querySelector('#stage').hidden)
})

test('画面が単色のままでも、失敗や終了とは言わない', async () => {
  await pickAndRead(page, 'folder', folder('black', { 'data.xp3': packXp3({ 'startup.tjs': 'var w = new Window(); w.setInnerSize(640, 480); var l = new Layer(w, null); w.add(l); l.setImageSize(640, 480); l.setSizeToImageSize(); l.fillRect(0, 0, 640, 480, 0xff000000); l.visible = true; w.visible = true;' }) }))
  await press('engineKrkr')
  await start()
  await page.waitFor(() => /単色/.test(document.querySelector('#status').textContent), { what: '単色の説明' })
  await new Promise(resolve => setTimeout(resolve, 1500))
  assert.equal((await readStatus(page)).kind, 'warn')
  await quit(page)
})

// Shift_JIS のスクリプト、太字、メニュー、確認の画面など、吉里吉里２の作品が共通して使う機能の確認
test('吉里吉里２に付属する標準の KAG3 で、文章・画面の切り替え・保存・確認・分岐ができる', async () => {
  const root = writeKag3(join(dir, 'kag3', secret), `*start|はじめ
[image storage="background" page=fore layer=base]
[playbgm storage="tone"]
[backlay][image storage="background2" page=back layer=base][trans method=crossfade time=200][wt]
[position layer=message0 page=fore left=0 top=0 width=640 height=200]
保存の確認です。[eval exp="kag.saveBookMark(1)"][eval exp="dm('KAG saved ' + (kag.bookMarkDates[1] != ''))"][l]
[eval exp="dm('KAG answer ' + askYesNo('続けますか？'))"]
[cm][locate x=0 y=40][link target=*yes]選択肢[endlink][eval exp="dm('KAG choice')"][s]
*yes|選択後
[cm][playse storage="tone.wav"][eval exp="dm('KAG yes')"]
[eval exp="kag.shutdown()"][s]
`)
  await pickAndRead(page, 'folder', root)
  await press('engineKrkr')
  page.dialogs.length = 0
  await start()
  await drawn()
  await inLog('KAG saved 1', '文章の表示と保存')
  await page.screenshot('krkr-kag3')
  await new Promise(resolve => setTimeout(resolve, 500))
  await kagTap(500, 300)
  await inLog('KAG answer 1', '確認の画面')
  assert.deepEqual(page.dialogs, ['続けますか？'])
  await inLog('KAG choice', '選択肢の表示')
  await new Promise(resolve => setTimeout(resolve, 300))
  await kagTap(40, 60)
  await inLog('KAG yes', '選択肢の分岐')
  await page.waitFor(() => /作品が終了しました/.test(document.querySelector('#status').textContent), { what: '作品側からの終了' })
  assert.deepEqual(await readIssues(page), [])
  await page.eval(() => document.querySelector('#quit').click())
  await page.waitFor(() => document.querySelector('#stage').hidden)
})

test('XP3 にまとめていない作品も、日本語のサブフォルダから動かせる', async () => {
  const files = Object.fromEntries(Object.entries(demoFiles()).map(([name, data]) => ['データ/' + name, data]))
  await pickAndRead(page, 'folder', folder('loose', files))
  await press('engineKrkr')
  await start()
  await drawn()
  await inLog('NOVEL05 ready', 'スクリプトの開始')
  await quit(page)
})

test('4 GiB を超える位置にある XP3 の中身を、必要な分だけ読む', async () => {
  const { header, body, index } = packParts(demoFiles(), { base: 4 * GiB + 12345 })
  mkdirSync(join(dir, 'large', secret), { recursive: true })
  const fd = openSync(join(dir, 'large', secret, 'data.xp3'), 'w')
  const at = header.length + 4 * GiB + 12345
  ftruncateSync(fd, at)
  writeSync(fd, header, 0, header.length, 0)
  writeSync(fd, body, 0, body.length, at)
  writeSync(fd, index, 0, index.length, at + body.length)
  closeSync(fd)
  await pickAndRead(page, 'folder', join(dir, 'large', secret))
  await press('engineKrkr')
  await start()
  await drawn()
  await inLog('NOVEL05 ready', 'スクリプトの開始')
  const memory = await page.eval(() => document.querySelector('#screen iframe').contentWindow.snapshot())
  assert.ok(memory.cacheBytes <= memory.cacheLimit && memory.heapBytes < 300 * 1048576, JSON.stringify(memory))
  console.log(`  ${BROWSER} メモリ: ${JSON.stringify(memory)}`)
  await quit(page)
})
