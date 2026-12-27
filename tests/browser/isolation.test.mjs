// 別タブとの競合、異常終了の後始末、通信先の点検、読み込み経路が壊れているときの振る舞い。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { BROWSER, openPlayer, pickAndRead, idle, readUi } from '../support/browser.mjs'
import { bigDeflate, fakeExe, fakeX64, MiB, probeExe, remove, tempDir, writeTree, writeZip } from '../support/fixtures.mjs'
import { launch, probe, quit } from '../support/guest.mjs'

let player, page, dir
before(async () => {
  dir = tempDir('isolation')
  player = await openPlayer()
  page = player.page
  writeZip(join(dir, 'a.zip'), [{ name: 'a.bin', data: bigDeflate(20 * MiB), method: 8 }, { name: 'a.exe', data: probeExe() }])
  writeTree(join(dir, 'b'), { 'b.exe': probeExe() })
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})

const listSessions = target => target.eval(async () => {
  const { openDir, SESSIONS_PATH } = await import(window.novelBase + 'js/storage/scope.js')
  const names = []
  const root = await openDir(SESSIONS_PATH).catch(() => null)
  if (root) for await (const name of root.keys()) names.push(name)
  return names
})
const click = (target, id) => target.eval(id => document.getElementById(id).click(), id)

test('2 つのタブで同時に展開しても、互いのデータを消さない', async () => {
  const tab = await player.newTab()
  await pickAndRead(page, 'zip', join(dir, 'a.zip'))
  const [first] = await listSessions(page)
  const ui = await pickAndRead(tab, 'zip', join(dir, 'a.zip'))
  assert.equal(ui.kind, 'ok', ui.message)
  assert.equal((await listSessions(page)).length, 2)

  // 片方で「一時データを削除」しても、もう片方が使用中のものは残る
  await click(tab, 'clearTemp')
  await idle(tab)
  assert.match((await readUi(tab)).message, /別のタブで使用中のもの（1 件）は残しています/)
  assert.deepEqual(await listSessions(page), [first])

  const lines = await probe(page, ['read', 'D:\\a.bin', '0', '10'])
  assert.match(lines[0], /size=20971520 count=10/)

  // 実行中は、別のタブからの起動を止める
  await pickAndRead(tab, 'folder', join(dir, 'b'))
  await click(tab, 'play')
  await idle(tab)
  assert.match((await readUi(tab)).message, /別のタブで実行中です/)
  await quit(page)
  await tab.close()
})

test('閉じたタブが残した一時データは、次に開いたときに片付く', async () => {
  await click(page, 'clearTemp')
  await idle(page)
  const tab = await player.newTab()
  await pickAndRead(tab, 'zip', join(dir, 'a.zip'))
  assert.equal((await listSessions(page)).length, 1)
  await tab.close()
  const next = await player.newTab()
  for (let i = 0; i < 50 && (await listSessions(next)).length; i++) await new Promise(resolve => setTimeout(resolve, 100))
  assert.deepEqual(await listSessions(next), [])
  await next.close()
})

test('64 ビットの EXE しかない作品は起動できない', async () => {
  const ui = await pickAndRead(page, 'folder', writeTree(join(dir, 'x64'), { 'game.exe': fakeX64() }))
  assert.equal(ui.canPlay, false)
  assert.deepEqual(ui.exes.map(exe => exe.disabled), [true])
  assert.match(ui.message, /64 ビットの作品には対応していません/)
})

test('選択から実行まで、ローカルの情報をどこにも送らない', async () => {
  const secret = 'ひみつの作品'
  player.server.requests.length = 0
  page.requests.length = 0
  await pickAndRead(page, 'folder', writeTree(join(dir, secret), { 'secret-game.exe': probeExe(), 'secret-data.xp3': Buffer.alloc(300000, 1) }))
  await probe(page, ['info', 'read', 'D:\\secret-data.xp3', '0', '300000', 'create', 'D:\\secret-save.dat', 'secret-text', '--', 'secret-arg'])
  await quit(page)
  const { origin } = new URL(player.server.url)
  const outside = page.requests.filter(({ url }) => !url.startsWith(origin + '/notforme/') && !/^(blob:|data:|about:)/.test(url))
  assert.deepEqual(outside, [], '配信元以外への通信')
  for (const { method, path, length } of player.server.requests) {
    assert.equal(method, 'GET')
    assert.equal(length, 0, '本文を送らない')
    const text = decodeURIComponent(path)
    for (const word of ['secret', secret, 'info']) assert.ok(!text.includes(word), `${text} に ${word} が含まれている`)
  }
  const paths = [...new Set(player.server.requests.map(({ path }) => path.split('?')[0].replace('/notforme/', '')))]
  assert.ok(paths.every(path => /^v\/[\w-]+\/(js|data|runtime)\//.test(path)), paths.join('\n'))
})

test('ページと実行画面の両方で、外部への通信が遮断される', async () => {
  const attempt = async () => {
    const results = []
    const urls = ['https://example.com/leak?x=1']
    for (const url of urls) {
      results.push(await fetch(url, { mode: 'no-cors' }).then(() => 'sent', () => 'blocked'))
      results.push(await new Promise(resolve => {
        const image = new Image()
        const seen = event => { if (event.blockedURI.startsWith('https://example.com')) resolve('blocked') }
        document.addEventListener('securitypolicyviolation', seen)
        image.src = url + '&image'
        setTimeout(() => resolve('sent'), 3000)
      }))
    }
    return results
  }
  assert.deepEqual(await page.eval(attempt), ['blocked', 'blocked'])
  await pickAndRead(page, 'folder', join(dir, 'b'))
  await launch(page, {})
  await page.waitFor(() => document.querySelector('#screen iframe').contentDocument?.querySelector('#canvas'))
  const inner = await page.eval(source => document.querySelector('#screen iframe').contentWindow.eval(`(${source})()`), String(attempt))
  assert.deepEqual(inner, ['blocked', 'blocked'])
  await quit(page)
})

/** 同期 XHR だけが壊れたブラウザを再現する。 */
const breakSyncRead = target => target.eval(() => {
  const patch = window => {
    const descriptor = Object.getOwnPropertyDescriptor(window.XMLHttpRequest.prototype, 'responseText')
    Object.defineProperty(window.XMLHttpRequest.prototype, 'responseText', { get() { return descriptor.get.call(this).slice(0, -1) } })
  }
  patch(window)
  // iframe は起動のたびに作られるので、読み込みの開始時に差し替える
  new MutationObserver(() => {
    const frame = document.querySelector('#screen iframe')
    if (!frame) return
    const wait = setInterval(() => {
      const inner = frame.contentWindow
      if (!inner || inner.location.href === 'about:blank' || inner.patched) return
      inner.patched = true
      patch(inner)
      clearInterval(wait)
    }, 1)
  }).observe(document.querySelector('#frame'), { childList: true })
})

test('同期読み込みが壊れていれば自己診断で検出し、小さな作品は代替方式で動かす', async () => {
  const tab = await player.newTab()
  await breakSyncRead(tab)
  const small = await pickAndRead(tab, 'folder', join(dir, 'b'))
  assert.match(small.message, /全体をメモリに読み込んで起動します/)
  const lines = await probe(tab, ['info'])
  assert.match(lines[0], /info acp=932/)
  assert.match(await tab.eval(() => document.querySelector('#status').textContent), /代替のメモリ読み込みで動作中/)
  await quit(tab)

  // 大きな作品は、壊れたまま動かさずに理由と代替手段を示す
  const { writeBigFile, sparse } = await import('../support/fixtures.mjs')
  const root = writeTree(join(dir, 'large'), { 'c.exe': probeExe() })
  writeBigFile(join(root, 'c.xp3'), sparse(300 * MiB), 300 * MiB)
  const large = await pickAndRead(tab, 'folder', root)
  assert.match(large.message, /正しく範囲読み込みできません[\s\S]*起動できません/)
  await launch(tab, {})
  await tab.waitFor(() => document.querySelector('#status').dataset.kind === 'error', { timeout: 60000 })
  assert.match(await tab.eval(() => document.querySelector('#status').textContent), /自己診断で失敗しました/)
  await quit(tab)
  await tab.close()
})

test('実行環境に対応しないブラウザでは、約 100 MB を取得する前に知らせる', async () => {
  const tab = await player.newTab()
  await tab.eval(() => { WebAssembly.validate = () => false })
  await pickAndRead(tab, 'folder', join(dir, 'b'))
  player.server.requests.length = 0
  await click(tab, 'play')
  await idle(tab)
  assert.match((await readUi(tab)).message, /実行環境を動かせません[\s\S]*Safari 18\.4 以降/)
  assert.deepEqual(player.server.requests, [])
  await tab.close()
})

test('選択後にファイルが消えたら、ブラウザではなくファイルの問題として伝える', async () => {
  const root = writeTree(join(dir, 'gone'), { 'g.exe': probeExe(), 'g.xp3': Buffer.alloc(3 * MiB, 1) })
  assert.equal((await pickAndRead(page, 'folder', root)).kind, 'ok')
  remove(join(root, 'g.xp3'))
  await launch(page, {})
  await page.waitFor(() => document.querySelector('#status').dataset.kind === 'error', { timeout: 60000, what: '読み取り失敗の表示' })
  assert.match(await page.eval(() => document.querySelector('#status').textContent), /選択したファイルを読み取れません[\s\S]*選び直してください/)
  await quit(page)
})

test('プライベートブラウズ相当（一時領域なし）でも、無圧縮なら開ける', { skip: BROWSER !== 'webkit' && 'WebKit の一時セッションで確認する' }, async () => {
  const other = await openPlayer({ ephemeral: true })
  try {
    const compressed = await pickAndRead(other.page, 'zip', join(dir, 'a.zip'))
    assert.equal(compressed.kind, 'error')
    assert.match(compressed.message, /一時領域|端末内/)
    writeZip(join(dir, 'stored.zip'), [{ name: 'a.bin', data: Buffer.alloc(20 * MiB) }, { name: 'a.exe', data: fakeExe() }])
    const stored = await pickAndRead(other.page, 'zip', join(dir, 'stored.zip'))
    assert.equal(stored.kind, 'ok', stored.message)
  } finally {
    await other.close()
  }
})
