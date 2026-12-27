// 圧縮 ZIP の展開、一時領域、中止、容量不足、破損・未対応の入力、名前の文字コード。
import assert from 'node:assert/strict'
import { truncateSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { crc32 } from 'node:zlib'
import { BROWSER, openPlayer, pickAndRead, idle, readUi } from '../support/browser.mjs'
import { bigDeflate, fakeExe, GiB, MiB, probeExe, remove, tempDir, writeZip } from '../support/fixtures.mjs'
import { probe, quit } from '../support/guest.mjs'

let player, page, dir
before(async () => {
  dir = tempDir('zip')
  player = await openPlayer()
  page = player.page
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})

const exe = { name: 'a.exe', data: fakeExe() }
const BIG = 400 * MiB + 321
const makeBig = () => {
  const path = join(dir, '圧縮.zip')
  const big = bigDeflate(BIG)
  writeZip(path, [
    { name: '作品/data.xp3', data: big, method: 8, flags: 0x800 },
    { name: '作品/game.exe', data: probeExe(), method: 8, flags: 0x800 },
    { name: '作品/無圧縮.txt', data: Buffer.from('stored'), flags: 0x800 },
  ])
  return { path, big }
}

/** 端末内に残っている一時データ（セッション）の一覧と合計サイズ。 */
const sessions = target => (target ?? page).eval(async () => {
  const { openDir, SESSIONS_PATH } = await import(window.novelBase + 'js/storage/scope.js')
  const root = await openDir(SESSIONS_PATH).catch(() => null)
  const list = []
  if (root) {
    for await (const [name, dir] of root.entries()) {
      const file = await (await dir.getFileHandle('data.bin').catch(() => null))?.getFile()
      list.push({ name, size: file?.size ?? 0 })
    }
  }
  return list
})

test('展開後 400 MiB の Deflate を端末内へ展開し、Wine から正しく読める', async t => {
  const { path, big } = makeBig()
  const started = Date.now()
  const ui = await pickAndRead(page, 'zip', path)
  assert.equal(ui.kind, 'ok', ui.message)
  assert.match(ui.size, /一時領域 400\.\d MiB/)
  const [stored] = await sessions()
  assert.equal(stored.size, BIG + probeExe().length)
  const method = (await page.eval(async () => {
    const log = document.querySelector('#openLog')
    log.click()
    const text = document.querySelector('#logText').value
    document.querySelector('#closeLog').click()
    return text
  })).match(/written=(\S+)/)[1]
  t.diagnostic(`${BROWSER}: ${Date.now() - started} ms、書き込み方式 ${method}`)

  const ranges = [0, MiB - 100, 256 * MiB - 2500, BIG - 5000].map(offset => ({ offset, length: 5000 }))
  const lines = await probe(page, ranges.flatMap(({ offset, length }) => ['read', 'D:\\作品\\data.xp3', offset, length]))
  ranges.forEach(({ offset, length }, i) => {
    assert.equal(lines[i], `read offset=${offset} size=${BIG} count=${length} crc=${crc32(big.expect(offset, length)).toString(16).padStart(8, '0')}`)
  })
  await quit(page)
  assert.equal((await sessions()).length, 1, '終了後も、選び直すまでは再度起動できる')

  await page.eval(() => document.querySelector('#clearTemp').click())
  await idle(page)
  assert.deepEqual(await sessions(), [], '「一時データを削除」で消える')
  assert.equal((await readUi(page)).choices, false)
})

test('展開を中止すると一時データが消え、同じ ZIP をもう一度開ける', async () => {
  const { path } = makeBig()
  await page.pick('#pickZip', path)
  await page.waitFor(() => /展開/.test(document.querySelector('#progressStage').textContent) && /MiB/.test(document.querySelector('#progressDetail').textContent) && document.querySelector('#progressBar').value > 0.02, { interval: 20, what: '展開の開始' })
  await page.eval(() => document.querySelector('#cancel').click())
  await idle(page)
  const cancelled = await readUi(page)
  assert.deepEqual([cancelled.kind, cancelled.message, cancelled.choices], ['warn', '中止しました。', false])
  assert.deepEqual(await sessions(), [])

  const again = await pickAndRead(page, 'zip', path)
  assert.equal(again.kind, 'ok', again.message)
  assert.equal(again.exes.length, 1)

  // 別の作品を選び直すと、前の一時データは消える
  const small = join(dir, 'small.zip')
  writeZip(small, [{ name: 'a.exe', data: fakeExe() }])
  await pickAndRead(page, 'zip', small)
  assert.deepEqual(await sessions(), [])
  remove(path)
})

test('大きな展開は確認を求め、断ると何も書かない', async () => {
  const path = join(dir, 'huge.zip')
  // 目次だけが 600 MiB と名乗る ZIP。確認は展開の前に出る
  writeZip(path, [{ name: 'a.bin', data: Buffer.alloc(1000), method: 8, size: 600 * MiB }, { name: 'a.exe', data: fakeExe() }])
  page.dialogs.length = 0
  await page.answer(false)
  const ui = await pickAndRead(page, 'zip', path)
  assert.match(page.dialogs.join(), /600\.0 MiB/)
  assert.equal(ui.message, '中止しました。')
  assert.deepEqual(await sessions(), [])
})

test('空き容量が足りなければ、展開を始める前に必要量を伝える', async () => {
  const path = join(dir, 'too-big.zip')
  writeZip(path, [{ name: 'a.bin', data: Buffer.alloc(1000), method: 8, size: 900 * GiB }, { name: 'a.exe', data: fakeExe() }])
  const ui = await pickAndRead(page, 'zip', path)
  assert.equal(ui.kind, 'error')
  assert.match(ui.message, /一時領域の確保で失敗[\s\S]*900\.00 GiB 必要[\s\S]*無圧縮 ZIP64/)
  assert.deepEqual(await sessions(), [])
})

test('使用量の見積もりだけが大きいときは、拒否せずに確認して続ける', async () => {
  // WebKit は、一時データを消した後も使用量を大きめに返し続ける
  await page.eval(() => {
    // navigator.storage へ直接代入すると、WebKit では GC でラッパーごと消えることがある
    window.realEstimate = StorageManager.prototype.estimate
    StorageManager.prototype.estimate = async () => ({ quota: 100 * 2 ** 20, usage: 95 * 2 ** 20 })
  })
  const path = join(dir, 'tight.zip')
  writeZip(path, [{ name: 'a.bin', data: bigDeflate(20 * MiB), method: 8 }, exe])
  page.dialogs.length = 0
  const ui = await pickAndRead(page, 'zip', path)
  await page.eval(() => { StorageManager.prototype.estimate = window.realEstimate })
  assert.match(page.dialogs.join(), /空き容量が足りず、途中で失敗する可能性/)
  assert.equal(ui.kind, 'ok', ui.message)
})

test('展開の途中で容量が尽きても、残骸を消して理由を伝える', { skip: BROWSER !== 'chromium' && '保存容量の上限を操作できるのは Chromium だけ' }, async () => {
  const { path } = makeBig()
  const cdp = await page.page.context().newCDPSession(page.page)
  const { origin } = new URL(player.server.url)
  // 見積もり（estimate）は足りると答えるが、実際の書き込みは途中で失敗する状況を作る
  await page.eval(() => { StorageManager.prototype.estimate = async () => ({ quota: 1e12, usage: 0 }) })
  await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 150 * MiB })
  const ui = await pickAndRead(page, 'zip', path)
  await cdp.send('Storage.overrideQuotaForOrigin', { origin })
  assert.equal(ui.kind, 'error')
  assert.match(ui.message, /一時領域が不足/)
  assert.deepEqual(await sessions(), [])
  remove(path)
  await page.goto(player.server.url)
  await page.waitFor(() => window.novelReady)
})

const payload = Buffer.from('payload '.repeat(4000))
const invalid = [
  ['CRC が違う Deflate', [{ name: 'a.txt', data: payload, method: 8, crc: 1 }, exe], /展開で失敗[\s\S]*CRC-32/],
  ['目次より短い Deflate', [{ name: 'a.txt', data: payload, method: 8, size: payload.length + 9 }, exe], /ZIP のデータが壊れています/],
  ['目次より長い Deflate', [{ name: 'a.txt', data: payload, method: 8, size: payload.length - 9 }, exe], /ZIP のデータが壊れています/],
  ['パスワード付き', [{ name: 'a.txt', data: payload, flags: 1 }, exe], /暗号化（パスワード付き）/],
  ['未対応の圧縮方式', [{ name: 'a.txt', data: payload, method: 14 }, exe], /未対応の圧縮形式です（LZMA）/],
  ['親フォルダへ抜けるパス', [{ name: '../a.txt', data: payload }, exe], /不正なパス/],
  ['絶対パス', [{ name: '/etc/a.txt', data: payload }, exe], /不正なパス/],
  ['ドライブ名', [{ name: 'C:\\a.txt', data: payload }, exe], /不正なパス/],
  ['重複', [exe, exe], /重複しています: a\.exe/],
  ['ファイルとフォルダの衝突', [{ name: 'a', data: payload }, { name: 'a/b', data: payload }, exe], /衝突しています: a/],
  ['EXE なし', [{ name: 'a.txt', data: payload }], /EXE が見つかりません/],
]
for (const [name, entries, expected] of invalid) {
  test('拒否する ZIP: ' + name, async () => {
    const path = join(dir, 'invalid.zip')
    writeZip(path, entries)
    const ui = await pickAndRead(page, 'zip', path)
    assert.equal(ui.kind, 'error')
    assert.match(ui.message, expected)
    assert.equal(ui.choices, false)
    assert.deepEqual(await sessions(), [])
  })
}

test('拒否する ZIP: 途中で切れたもの・ZIP ではないもの', async () => {
  const path = join(dir, 'broken.zip')
  const { size, directoryStart } = writeZip(path, [{ name: 'a.txt', data: payload }, exe])
  truncateSync(path, size - 30)
  assert.match((await pickAndRead(page, 'zip', path)).message, /目次の確認で失敗[\s\S]*終端が見つかりません/)
  writeZip(path, [{ name: 'a.txt', data: payload }, exe])
  const { readFileSync } = await import('node:fs')
  const bytes = readFileSync(path)
  bytes.fill(0, directoryStart, directoryStart + 4)
  writeFileSync(path, bytes)
  assert.match((await pickAndRead(page, 'zip', path)).message, /ZIP/)
  writeZip(path, [{ name: 'a.txt', data: payload }, exe])
  const head = readFileSync(path)
  head.fill(0, 0, 4)
  writeFileSync(path, head)
  assert.match((await pickAndRead(page, 'zip', path)).message, /先頭が見つかりません/)
  writeFileSync(path, 'これは ZIP ではありません'.repeat(10))
  assert.match((await pickAndRead(page, 'zip', path)).message, /終端が見つかりません/)
})

const sjis = text => Buffer.from([...text].flatMap(char => ({ 表: [0x95, 0x5c], 示: [0x8e, 0xa6], ソ: [0x83, 0x5c], 塚: [0xed, 0xb7] })[char] ?? [char.charCodeAt(0)]))
const names = [
  ['Shift_JIS（2 バイト目が 5C の文字）', sjis('ソ/表示.exe'), 0, 'ソ/表示.exe'],
  ['UTF-8 のフラグなし（macOS・iOS の圧縮）', Buffer.from('作品/起動.exe'), 0, '作品/起動.exe'],
  ['UTF-8 のフラグあり', Buffer.from('作品/起動.exe'), 0x800, '作品/起動.exe'],
  ['濁点を分解した名前（NFD）', Buffer.from('ゲーム/がぎぐ.exe'.normalize('NFD')), 0x800, 'ゲーム/がぎぐ.exe'],
  ['円記号区切り', Buffer.from('dir\\sub\\a.exe'), 0, 'dir/sub/a.exe'],
]
for (const [name, raw, flags, expected] of names) {
  test('ZIP 内の名前: ' + name, async () => {
    const path = join(dir, 'names.zip')
    writeZip(path, [{ name: raw, flags, data: fakeExe() }])
    const ui = await pickAndRead(page, 'zip', path)
    assert.deepEqual(ui.exes.map(item => item.path), [expected], ui.message)
  })
}
