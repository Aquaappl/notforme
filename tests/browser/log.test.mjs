// ログ: 起動前の失敗でも開け、終了後も残り、コピー・保存・共有の結果を正しく伝える。
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { BROWSER, idle, openPlayer, pickAndRead } from '../support/browser.mjs'
import { brokenPlugin, probeExe, remove, tempDir, writeTree } from '../support/fixtures.mjs'
import { launch, localLog, pressPad, publicLog, quit, START_TIMEOUT } from '../support/guest.mjs'

const SECRET = /ひみつ|himitsu|secret|probe|plugin|D:\\/i
let player, page, dir
before(async () => {
  dir = tempDir('log')
  player = await openPlayer({
    // ブラウザの機能の有無と結果を、試験から差し替えられるようにする
    before: () => {
      window.fake = { clipboard: 'NotAllowedError', exec: false, share: 'AbortError', saved: [], revoked: 0 }
      Object.defineProperty(Clipboard.prototype, 'writeText', { configurable: true, value: async text => {
        if (window.fake.clipboard) throw new DOMException('himitsu', window.fake.clipboard)
        window.fake.copied = text
      } })
      document.execCommand = () => window.fake.exec
      Object.defineProperty(Navigator.prototype, 'canShare', { configurable: true, value: data => data.files?.[0]?.type.startsWith('text/plain') })
      Object.defineProperty(Navigator.prototype, 'share', { configurable: true, value: async data => {
        if (window.fake.share) throw new DOMException('himitsu', window.fake.share)
        window.fake.shared = data
      } })
      const create = URL.createObjectURL
      URL.createObjectURL = blob => {
        const url = create.call(URL, blob)
        if (blob.type.startsWith('text/plain')) window.fake.saved.push({ blob, name: blob.name, url })
        return url
      }
    },
  })
  page = player.page
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})

const click = selector => page.eval(selector => document.querySelector(selector).click(), selector)
const result = async (button, pattern) => {
  await page.eval(() => { document.querySelector('#logResult').textContent = '' })
  await click(button)
  return page.waitFor(() => document.querySelector('#logResult').textContent, { what: '結果の表示' }).then(text => assert.match(text, pattern))
}
/** 書き出した内容に、作品の実行中の記録があり、秘密の文字列がない。 */
function exported(content) {
  assert.match(content, /\[unhandled\] type=other/)
  assert.doesNotMatch(content, SECRET)
}
const text = () => page.eval(() => document.querySelector('#logText').value)

test('何も選んでいなくても、ホームからログを開ける', async () => {
  await click('#homeLog')
  assert.deepEqual(await page.eval(() => [document.querySelector('#logDialog').open, document.activeElement.id]), [true, 'copyLog'])
  assert.match(await text(), /公開用ログ[\s\S]*UA: [\s\S]*最新のエラー: なし/)
  await click('#closeLog')
})

test('破損した ZIP: 失敗の表示からログを開け、やり直せる', async () => {
  const broken = join(dir, 'ひみつの作品.zip')
  writeFileSync(broken, Buffer.alloc(5000, 7))
  const ui = await pickAndRead(page, 'zip', broken)
  assert.equal(ui.kind, 'error')
  assert.equal(await page.eval(() => document.querySelector('#messageKind').textContent), 'エラー', '色だけに頼らず、言葉でも示す')
  await click('#messageLog')
  const log = await text()
  assert.match(log, /^\d\d:\d\d:\d\d\.\d{3} エラー ZIP の目次の確認 \[[\w-]+\]/m)
  assert.match(log, /^最新のエラー: .*ZIP の目次の確認/m)
  assert.doesNotMatch(log, SECRET)
  await page.screenshot('log-public')
  await click('#closeLog')
  const failures = () => page.eval(() => document.querySelector('#message').dataset.kind)
  await click('#retry')
  await idle(page)
  assert.equal(await failures(), 'error', '同じファイルで、もう一度読み込む')
})

test('未処理の例外も、名前と場所だけを公開用に残す', async () => {
  await page.eval(() => new Promise(resolve => {
    setTimeout(() => {
      setTimeout(resolve, 200)
      Promise.reject(new TypeError('himitsu の本文'))
    })
  }))
  assert.match(await publicLog(page), /エラー 画面の処理 \[unhandled-exception\] name=TypeError at=other/)
  assert.doesNotMatch(await publicLog(page), SECRET)
  assert.match(await localLog(page), /himitsu の本文/)
})

test('起動・描画後の DLL エラー・終了の後も、ログが残る', async () => {
  const root = writeTree(join(dir, 'ひみつの作品'), { 'probe.exe': probeExe(), 'plugin.dll': brokenPlugin() })
  await pickAndRead(page, 'folder', root)
  await launch(page, { args: ['window', '--', 'himitsu の引数'] })
  await page.waitFor(() => document.querySelector('#status').dataset.kind === 'ok', { timeout: START_TIMEOUT, what: '描画の検出' })

  // 開いている間に増えた記録は、選択を壊さずに件数だけを知らせる
  await click('#openLog')
  await page.eval(() => document.querySelector('#logText').setSelectionRange(3, 12))
  const before = await text()
  await page.eval(() => window.novelHost.log('0024:err:module:import_dll Library himitsu.dll (which is needed by L"D:\\\\himitsu.exe") not found', true))
  assert.equal(await text(), before)
  assert.deepEqual(await page.eval(() => [document.querySelector('#logText').selectionStart, document.querySelector('#logText').selectionEnd, document.querySelector('#refreshLog').hidden]), [3, 12, false])
  // 作品が Wine の異常終了に似せた文を出しても、その文は公開用に載せない
  await page.eval(() => window.novelHost.log('wine: Unhandled himitsu player name at address 12345678', true))
  await click('#refreshLog')
  assert.match(await text(), /エラー Wine の実行 \[unhandled\] type=other drawn=true/)
  assert.match(await text(), /警告 DLL の読み込み \[dll-missing\] dll=other drawn=true/)
  await click('#closeLog')
  await page.waitFor(() => document.activeElement.tagName === 'IFRAME', { what: '閉じたら、作品をすぐ操作できる' })

  await pressPad(page, '空白') // plugin.dll を読み込む
  await page.waitFor(() => /plugin\.dll/.test(document.querySelector('#issueList').textContent), { timeout: 60000, what: 'DLL 不足の表示' })
  await quit(page)
  assert.match(await page.eval(() => document.querySelector('#messageText').textContent), /終了しました/)
  await click('#messageLog')
  const log = await text()
  for (const pattern of [/\[bad|\[not|\[no-|\[zip/, /\[launch\] mode=/, /\[dll-missing\] dll=other drawn=true/, /\[unhandled\] type=other/, /\[stopped\] drawn=true/]) assert.match(log, pattern)
  assert.doesNotMatch(log, SECRET, '公開用に、作品名・パス・引数・例外の本文を残さない')
  await click('[name=logKind][value=local]')
  assert.match(await text(), /himitsu の引数/)
  assert.equal(await page.eval(() => document.querySelector('#localWarning').hidden), false)
  assert.match(await page.eval(() => document.querySelector('#copyLog').textContent), /端末内用/)
  await page.screenshot('log-local')
  await click('#closeLog')
  await page.waitFor(() => !document.querySelector('#logText').value, { what: '閉じたら、詳細な内容を画面に残さない' })
})

test('コピー: 拒否を成功と言わず、手動でコピーできる状態にする', async () => {
  await click('#homeLog')
  assert.equal(await page.eval(() => document.querySelector('[name=logKind]:checked').value), 'public', '毎回、公開用から始める')
  await result('#copyLog', /できませんでした（ブラウザが許可しませんでした）/)
  assert.deepEqual(await page.eval(() => {
    const field = document.querySelector('#logText')
    return [document.activeElement.id, field.selectionStart, field.selectionEnd === field.value.length]
  }), ['logText', 0, true])
  await page.eval(() => { window.fake.clipboard = '' })
  await result('#copyLog', /^コピーしました/)
  assert.equal(await page.eval(() => window.fake.copied), await text())
  exported(await page.eval(() => window.fake.copied))
})

test('保存: BOM つき UTF-8 の .txt に、表示どおりの内容を書く', async () => {
  const download = BROWSER === 'chromium' && page.page.waitForEvent('download')
  await result('#saveLog', /保存を始めました/)
  const saved = await page.eval(async () => {
    const { blob, name } = window.fake.saved.at(-1)
    return { name, bytes: [...new Uint8Array(await blob.arrayBuffer())] }
  })
  const expected = Buffer.from('\ufeff' + await text())
  assert.match(saved.name, /^novel04-log-public-\d{8}-\d{6}\.txt$/)
  assert.deepEqual(Buffer.from(saved.bytes), expected)
  exported(Buffer.from(saved.bytes).toString())
  if (!download) return // WebKitGTK のドライバーは、ダウンロードを受け取らない
  const file = await download
  assert.match(file.suggestedFilename(), /^novel04-log-public-[\d-]+\.txt$/)
  assert.deepEqual(readFileSync(await file.path()), expected)
})

test('共有: 取りやめ・拒否を区別し、選んだときだけ 1 ファイルを渡す', async () => {
  assert.equal(await page.eval(() => document.querySelector('#shareLog').hidden), false)
  await result('#shareLog', /取りやめました。どこにも送っていません/)
  await page.eval(() => { window.fake.share = 'NotAllowedError' })
  await result('#shareLog', /共有できませんでした（ブラウザが許可しませんでした）/)
  await page.eval(() => { window.fake.share = '' })
  await result('#shareLog', /渡しました/)
  const shared = await page.eval(async () => (window.fake.shared.files.length === 1 ? window.fake.shared.files[0].text() : ''))
  assert.equal(shared.replace('\ufeff', ''), await text())
  exported(shared)
  await click('#closeLog')
})

test('記録と保存の間、配信元以外へ通信しない', () => {
  const outside = page.requests.filter(({ url, method }) => !/^(blob|data):/.test(url) && (!url.startsWith(player.server.url) || method !== 'GET'))
  assert.deepEqual(outside, [])
})
