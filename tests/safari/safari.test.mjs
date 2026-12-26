// 本物の Safari / iOS シミュレータの Safari での確認。
//
// WebDriver からはファイル選択の画面を操作できないため、配信したテスト用データをページ内で
// File に組み立て、<input type="file"> に入れて change を起こす。選択画面そのものと、
// 「ファイル」アプリから渡される File の挙動は、実機でしか確かめられない。
import assert from 'node:assert/strict'
import { mkdirSync, readdirSync, readFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { ROOT } from '../../scripts/deps.mjs'
import { serve } from '../../scripts/serve.mjs'
import { bigDeflate, MiB, remove, tempDir, writeZip } from '../support/fixtures.mjs'
import { openSafari } from '../support/safari.mjs'

const BIG = 330 * MiB + 77
let server, page, dir, big
before(async () => {
  dir = tempDir('safari')
  // dist/ と並べてテスト用データを配信する。dist/ 自体には何も足さない。
  const site = join(dir, 'site')
  mkdirSync(join(site, 'fixtures'), { recursive: true })
  for (const name of readdirSync(join(ROOT, 'dist'))) symlinkSync(join(ROOT, 'dist', name), join(site, name))
  big = bigDeflate(BIG)
  writeZip(join(site, 'fixtures/game.zip'), [
    { name: '作品/データ.xp3', data: big, method: 8, flags: 0x800 },
    { name: '作品/無圧縮.ks', data: Buffer.from([0xff, 0xfe, 0x42, 0x30]), flags: 0x800 },
    ...['start.exe', 'notepad.exe'].map(name => ({ name: '作品/' + name, data: readFileSync(join(ROOT, 'dist/data/trial', name)), method: 8, flags: 0x800 })),
  ])
  server = await serve(site)
  page = await openSafari(server.url)
}, { timeout: 900000 })
after(async () => {
  await page?.close()
  await server?.close()
  if (dir) remove(dir)
})

const idle = () => page.waitFor(() => document.querySelector('#progress').hidden && !document.querySelector('#pickZip').disabled, { timeout: 240000, what: '準備処理の完了' })

/** 実行画面の状態を、CI のログだけで追えるように出力する。 */
async function report(t) {
  const state = await page.eval(() => {
    const frame = document.querySelector('#screen iframe').contentWindow
    const copy = document.createElement('canvas')
    copy.width = 400
    copy.height = 300
    const context = copy.getContext('2d')
    let white = null // 画素を取得できない環境では null のまま
    try {
      for (const canvas of frame.document.querySelectorAll('canvas')) context.drawImage(canvas, 0, 0, 400, 300)
      const { data } = context.getImageData(0, 0, 400, 300)
      white = 0
      for (let i = 0; i < data.length; i += 4) if (data[i] > 250 && data[i + 1] > 250 && data[i + 2] > 250) white++
      white /= 120000
    } catch { /* 下で「判定できない」として扱う */ }
    document.querySelector('#openLog').click()
    const log = document.querySelector('#logText').value
    document.querySelector('#closeLog').click()
    const { kind } = document.querySelector('#status').dataset
    return { kind, text: document.querySelector('#status').textContent, white, log, wasmMiB: frame.Module.HEAPU32?.buffer.byteLength / 1048576 }
  })
  for (const line of [state.text, `白い領域 ${state.white}、WebAssembly メモリ ${state.wasmMiB} MiB`, ...state.log.split('\n').slice(0, 60)]) t.diagnostic(line)
  return state
}

/** ZIP の中の start.exe からメモ帳を開き、白い編集領域が描かれるまで待つ。 */
async function openNotepad(t, { mode, seconds }) {
  const used = await page.eval(mode => {
    const exe = document.querySelector('#exe')
    exe.value = '作品/start.exe'
    exe.dispatchEvent(new Event('change'))
    document.querySelector('#args').value = '/wait\nnotepad.exe'
    if (mode) document.querySelector('#mode').value = mode
    const used = document.querySelector('#mode').value
    document.querySelector('#play').click()
    return used
  }, mode)
  await page.waitFor(() => !document.querySelector('#stage').hidden, { timeout: 240000, what: '実行画面への切り替え' })
  const started = Date.now()
  try {
    await page.waitFor(() => ['ok', 'error'].includes(document.querySelector('#status').dataset.kind) || /自動では判定できません/.test(document.querySelector('#status').textContent), { timeout: seconds * 1000, interval: 1000, what: '描画の検出' })
    t.diagnostic(`${used}: 判定まで ${Date.now() - started} ms`)
    await new Promise(resolve => setTimeout(resolve, 6000))
    await page.screenshot('notepad-' + used)
    const state = await report(t)
    // GPU のない仮想マシンの Safari は、canvas の中身を取得できず、画面も黒いままになる
    if (state.white === null) return t.skip('この環境では canvas の内容を取得できないため、画面を確認できない')
    assert.equal(state.kind, 'ok', state.text)
    assert.match(state.log, /\[selftest\] ok=true/)
    assert.ok(state.white > 0.2, `メモ帳の白い領域の割合 ${state.white}`)
  } finally {
    await page.eval(() => document.querySelector('#quit').click())
  }
  return used
}

test('読み込み経路の自己診断', async t => {
  t.diagnostic(page.version)
  t.diagnostic(await page.eval(() => navigator.userAgent))
  await page.eval(() => {
    document.querySelector('#diagnostics').open = true
    document.querySelector('#runChecks').click()
  })
  const lines = await page.waitFor(() => [...document.querySelectorAll('#checks li')].map(item => item.textContent).join('\n'), { what: '診断の表示' })
  for (const line of lines.split('\n')) t.diagnostic(line)
  assert.match(lines, /同期の範囲読み込み: 正常/)
  assert.match(lines, /OPFS）: 使用できます/)
})

test('OPFS の書き込み方式ごとの挙動', async t => {
  // Safari の版ごとの差を記録する。どちらか一方でも正しく使えれば、製品は動く。
  const facts = await page.eval(async () => {
    const { OpfsSink } = await import('./js/storage/opfs-sink.js').catch(error => ({ error }))
    const dir = await navigator.storage.getDirectory()
    const facts = { sink: typeof OpfsSink, createWritable: typeof FileSystemFileHandle.prototype.createWritable }
    if (facts.createWritable === 'function') {
      const handle = await dir.getFileHandle('view-test', { create: true })
      const stream = await handle.createWritable()
      await stream.write(new Uint8Array(1000).subarray(0, 10))
      await stream.close()
      facts.partialViewWrites = (await handle.getFile()).size // 正しければ 10。1000 なら範囲を無視している
      await dir.removeEntry('view-test')
    }
    return facts
  })
  for (const [name, value] of Object.entries(facts)) t.diagnostic(`${name}: ${value}`)
})

test('展開後 320 MiB 以上の Deflate ZIP を開き、内容を照合する', async t => {
  await page.eval(async () => {
    const blob = await (await fetch('fixtures/game.zip')).blob()
    const transfer = new DataTransfer()
    transfer.items.add(new File([blob], 'game.zip', { type: 'application/zip' }))
    const input = document.querySelector('#zipInput')
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await new Promise(resolve => setTimeout(resolve, 500))
  await idle()
  const ui = await page.eval(() => ({ kind: document.querySelector('#message').dataset.kind, message: document.querySelector('#message').textContent, size: document.querySelector('#reportSize').textContent }))
  assert.equal(ui.kind, 'ok', ui.message)
  t.diagnostic(ui.size)
  const ranges = [0, MiB - 100, 200 * MiB, BIG - 5000].map(offset => [offset, 5000])
  const actual = await page.eval(async list => {
    const { SESSIONS_PATH, openDir } = await import('./js/storage/scope.js')
    const { readBlobSync } = await import('./js/drive/blob-reader.js')
    const { crc32 } = await import('./js/core/crc32.js')
    const root = await openDir(SESSIONS_PATH)
    for await (const dir of root.values()) {
      const file = await (await dir.getFileHandle('data.bin')).getFile()
      return list.map(([offset, length]) => crc32(readBlobSync(file.slice(offset, offset + length))))
    }
  }, ranges)
  const { crc32 } = await import('node:zlib')
  assert.deepEqual(actual, ranges.map(([offset, length]) => crc32(big.expect(offset, length))))
})

test('既定の設定で、ZIP の中の start.exe からメモ帳が画面に描かれる', { timeout: 600000 }, async t => {
  const used = await openNotepad(t, { seconds: 240 })
  if (used) assert.equal(used, 'interpreter', 'Safari の既定は JIT なし')
})

// iOS の Safari 26.5 では、JIT ありだと青い背景のまま作品のウィンドウが描かれない。
// 直ったことに気付けるよう実行は続けるが、失敗しても全体は失敗にしない。
test('JIT ありでも、メモ帳が画面に描かれる', { timeout: 500000, todo: 'iOS の Safari では描かれない（docs/test-report.md）' }, t => openNotepad(t, { mode: 'jit', seconds: 100 }))
