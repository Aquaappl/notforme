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

/** 実行画面の状態を、CI のログだけで追えるようにまとめて出力する。 */
async function report(t) {
  const state = await page.eval(async () => {
    const frame = document.querySelector('#screen iframe').contentWindow
    const rate = (schedule, ms = 2000) => new Promise(resolve => {
      let count = 0
      const end = performance.now() + ms
      const step = () => { count++; performance.now() < end ? schedule(step) : resolve(Math.round(count / ms * 1000)) }
      schedule(step)
      setTimeout(() => resolve(Math.round(count / ms * 1000)), ms * 2)
    })
    const copy = document.createElement('canvas')
    copy.width = 400
    copy.height = 300
    const context = copy.getContext('2d')
    for (const canvas of frame.document.querySelectorAll('canvas')) context.drawImage(canvas, 0, 0, 400, 300)
    const { data } = context.getImageData(0, 0, 400, 300)
    let white = 0
    for (let i = 0; i < data.length; i += 4) if (data[i] > 250 && data[i + 1] > 250 && data[i + 2] > 250) white++
    document.querySelector('#openLog').click()
    const log = document.querySelector('#logText').value
    document.querySelector('#closeLog').click()
    return {
      kind: document.querySelector('#status').dataset.kind, text: document.querySelector('#status').textContent, log, white: white / 120000,
      facts: {
        visibility: document.visibilityState, focus: document.hasFocus(),
        frames: await rate(step => frame.requestAnimationFrame(step)), timers: await rate(step => frame.setTimeout(step, 0)),
        wasmMiB: frame.Module.HEAPU32.buffer.byteLength / 1048576, modules: frame.Module.wasmJitRuntimeModuleCount,
      },
      activity: (window.activity ?? []).join('\n'), image: copy.toDataURL('image/jpeg', 0.5),
    }
  })
  for (const line of [state.text, JSON.stringify(state.facts), ...state.log.split('\n').slice(0, 60), ...state.activity.split('\n'), state.image]) t.diagnostic(line)
  return state
}

/** メモ帳を開き、白い編集領域が描かれるまで待つ。 */
async function openNotepad(t, mode) {
  await page.eval(mode => {
    const exe = document.querySelector('#exe')
    exe.value = '作品/start.exe'
    exe.dispatchEvent(new Event('change'))
    document.querySelector('#args').value = '/wait\nnotepad.exe'
    document.querySelector('#mode').value = mode
    document.querySelector('#play').click()
  }, mode)
  await page.waitFor(() => !document.querySelector('#stage').hidden, { timeout: 240000, what: '実行画面への切り替え' })
  const started = Date.now()
  await page.eval(() => {
    // 命令実行数の行は通常のログでは捨てているので、診断のために控える
    window.activity = []
    const { log } = window.novelHost
    window.novelHost.log = (text, isError) => {
      if (/MIPS|ran main loop/.test(text)) window.activity.push(Math.round(performance.now() / 1000) + 's ' + text)
      log(text, isError)
    }
  })
  try {
    await page.waitFor(() => ['ok', 'error'].includes(document.querySelector('#status').dataset.kind), { timeout: 300000, interval: 1000, what: '描画の検出' })
    t.diagnostic(`${mode}: 描画の検出まで ${Date.now() - started} ms`)
    await new Promise(resolve => setTimeout(resolve, 5000))
  } finally {
    await page.screenshot('notepad-' + mode)
    var state = await report(t)
    await page.eval(() => document.querySelector('#quit').click())
  }
  assert.equal(state.kind, 'ok', state.text)
  assert.match(state.log, /\[selftest\] ok=true/)
  assert.ok(state.white > 0.2, `メモ帳の白い領域の割合 ${state.white}`)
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

for (const [mode, name] of [['jit', '標準（JIT）'], ['interpreter', '互換（JIT なし）']]) {
  test(`ZIP の中の start.exe からメモ帳を開き、画面に描かれる: ${name}`, { timeout: 700000 }, t => openNotepad(t, mode))
}
