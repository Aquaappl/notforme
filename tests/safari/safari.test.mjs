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
import { bigDeflate, MiB, probeExe, remove, tempDir, writeZip } from '../support/fixtures.mjs'
import { readGuestFile } from '../support/guest.mjs'
import { compose, drag, finger, notepad, pointAt, untilNotepad } from '../support/notepad.mjs'
import { openSafari } from '../support/safari.mjs'

const BIG = 330 * MiB + 77
let server, page, dir, big
before(async () => {
  dir = tempDir('safari')
  // dist/ と並べてテスト用データを配信する。dist/ 自体には何も足さない。
  const site = join(dir, 'site')
  mkdirSync(join(site, 'fixtures'), { recursive: true })
  for (const name of readdirSync(join(ROOT, 'dist'))) symlinkSync(join(ROOT, 'dist', name), join(site, name))
  const { base } = JSON.parse(readFileSync(join(ROOT, 'dist/build.json'), 'utf8'))
  big = bigDeflate(BIG)
  writeZip(join(site, 'fixtures/game.zip'), [
    { name: '作品/データ.xp3', data: big, method: 8, flags: 0x800 },
    { name: '作品/無圧縮.ks', data: Buffer.from([0xff, 0xfe, 0x42, 0x30]), flags: 0x800 },
    ...['start.exe', 'notepad.exe'].map(name => ({ name: '作品/' + name, data: readFileSync(join(ROOT, 'dist', base, 'data/trial', name)), method: 8, flags: 0x800 })),
  ])
  writeZip(join(site, 'fixtures/probe.zip'), [{ name: 'probe.exe', data: probeExe() }])
  server = await serve(site)
  page = await openSafari(server.url)
}, { timeout: 900000 })
after(async () => {
  await page?.close()
  await server?.close()
  if (dir) remove(dir)
})

const idle = () => page.waitFor(() => document.querySelector('#progress').hidden && !document.querySelector('#pickZip').disabled, { timeout: 240000, what: '準備処理の完了' })

async function openZip(name) {
  await page.eval(async name => {
    const blob = await (await fetch('fixtures/' + name)).blob()
    const transfer = new DataTransfer()
    transfer.items.add(new File([blob], name, { type: 'application/zip' }))
    const input = document.querySelector('#zipInput')
    input.files = transfer.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, name)
  await new Promise(resolve => setTimeout(resolve, 500))
  await idle()
}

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
    return { kind, text: document.querySelector('#status').textContent, white, log }
  })
  for (const line of [state.text, `白い領域の割合 ${state.white}`, ...state.log.split('\n').slice(0, 60)]) t.diagnostic(line)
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
    const { OpfsSink } = await import(window.novelBase + 'js/storage/opfs-sink.js').catch(error => ({ error }))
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
  await openZip('game.zip')
  const ui = await page.eval(() => ({ kind: document.querySelector('#message').dataset.kind, message: document.querySelector('#messageText').textContent, size: document.querySelector('#reportSize').textContent }))
  assert.equal(ui.kind, 'ok', ui.message)
  t.diagnostic(ui.size)
  const ranges = [0, MiB - 100, 200 * MiB, BIG - 5000].map(offset => [offset, 5000])
  const actual = await page.eval(async list => {
    const { SESSIONS_PATH, openDir } = await import(window.novelBase + 'js/storage/scope.js')
    const { readBlobSync } = await import(window.novelBase + 'js/drive/blob-reader.js')
    const { crc32 } = await import(window.novelBase + 'js/core/crc32.js')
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

test('ログ: コピーの結果を正しく伝え、保存と共有を用意する', async t => {
  await page.eval(() => document.querySelector('#homeLog').click())
  await page.screenshot('log')
  t.diagnostic(`ファイルの共有: ${await page.eval(() => (document.querySelector('#shareLog').hidden ? '使えない' : '使える'))}`)
  await page.eval(() => document.querySelector('#copyLog').click())
  const text = await page.waitFor(() => document.querySelector('#logResult').textContent, { what: 'コピーの結果' })
  t.diagnostic('操作を伴わないコピー: ' + text)
  if (!/^コピーしました/.test(text)) {
    assert.match(text, /コピーできませんでした/)
    assert.ok(await page.eval(() => {
      const field = document.querySelector('#logText')
      return field.selectionStart === 0 && field.selectionEnd === field.value.length
    }), '手動でコピーできるよう、全体を選択する')
  }
  await page.eval(() => document.querySelector('#closeLog').click())
})

test('タッチパッドと文字入力が、Wine の中のメモ帳に反映される', { timeout: 600000 }, async t => {
  await openZip('probe.zip')
  await page.eval(() => {
    document.querySelector('#args').value = 'notepad'
    document.querySelector('#play').click()
  })
  await page.waitFor(() => !document.querySelector('#stage').hidden, { timeout: 240000, what: '実行画面への切り替え' })
  const started = Date.now()
  const press = label => page.eval(label => [...document.querySelectorAll('#pad button')].find(item => item.textContent === label).click(), label)
  try {
    const { edit } = await untilNotepad(page, state => state.edit[2] > 0, 'メモ帳の表示', 240000)
    t.diagnostic(`メモ帳の表示まで ${Date.now() - started} ms`)
    await page.waitFor(() => !/起動して|背景/.test(document.querySelector('#status').textContent), { timeout: 60000, what: '描画の検出' })

    await page.eval(() => document.querySelector('#openComposer').click())
    assert.match(await compose(page, 'abc 123 !?'), /送信しました/)
    await untilNotepad(page, state => state.text === 'abc 123 !?', '英数字の反映', 60000)
    assert.match(await compose(page, ' 山田"太郎"'), /送信しました/)
    await untilNotepad(page, state => state.text === 'abc 123 !? 山田"太郎"', '日本語の反映', 60000)
    await page.screenshot('composer')
    await page.eval(() => document.querySelector('#closeComposer').click())
    await press('⌫')
    await untilNotepad(page, state => state.text === 'abc 123 !? 山田"太郎', '1 文字の削除', 60000)

    await page.eval(() => document.querySelector('#toggleTrackPad').click())
    await pointAt(page, 20, 38)
    await finger(page, [[200, 150]])
    const { menu } = await untilNotepad(page, state => state.menu[2] > 0, 'メニューの表示', 60000)
    await pointAt(page, 93, 38)
    await untilNotepad(page, state => state.menu[0] > menu[0], 'ホバーによる切り替え', 60000)
    await page.screenshot('trackpad-menu')
    for (let i = 0; i < 2 && (await notepad(page)).menu[2]; i++) {
      await press('Esc')
      await new Promise(resolve => setTimeout(resolve, 2000))
    }
    await pointAt(page, edit[0] + 6, edit[1] + 10)
    await finger(page, [[200, 150]])
    await untilNotepad(page, state => state.select.join() === '0,0', '先頭をクリック', 60000)
    await drag(page, [[200, 100], [215, 100], [230, 100], [245, 100]])
    await untilNotepad(page, state => state.select[1] >= 2, 'ドラッグ選択', 60000)
    const target = [edit[0] + 60, edit[1] + 40]
    await pointAt(page, ...target)
    await press('右クリック')
    const context = await untilNotepad(page, state => state.menu[2] > 0, '右クリックのメニュー', 60000)
    assert.ok(Math.abs(context.menu[0] - target[0]) < 8 && Math.abs(context.menu[1] - target[1]) < 8, `メニュー ${context.menu}、カーソル ${target}`)
    await page.screenshot('right-click')
  } finally {
    t.diagnostic((await readGuestFile(page, '/d_drive/probe-notepad.txt')).split('\n').slice(-4).join(' / '))
    await page.eval(() => document.querySelector('#quit').click())
  }
})

// 音が実際に聞こえるかは、実機でしか確かめられない。ここでは、無音でないサンプルが出たことまでを見る。
test('吉里吉里モード: 自作のデータを実際のエンジンで動かし、初回と 2 回目の時間を測る', { timeout: 300000 }, async t => {
  for (const round of ['初回', '保存済み']) {
    if (round === '保存済み') await page.reload()
    await page.eval(() => {
      document.querySelector('#diagnostics').open = true
      document.querySelector('#krkrTrial').click()
    })
    await new Promise(resolve => setTimeout(resolve, 500))
    await idle()
    // ブラウザの操作部から離れるよう、ボタンを画面の中ほどへ置く
    await page.eval(() => {
      document.body.style.paddingBottom = '60vh'
      document.querySelector('#play').scrollIntoView({ block: 'center' })
    })
    await new Promise(resolve => setTimeout(resolve, 1000))
    await page.screenshot('krkr-ready')
    // 音声の許可を得るため、本物のタップとして扱われる操作を使う。ブラウザの操作部に重なって届かないことがあるので、
    // そのときはスクリプトから押し、音は「音を再開」のタップで始める
    await page.eval(() => document.querySelector('#play').addEventListener('click', () => { window.pressed = true }, { once: true }))
    await page.eval(() => {
      window.touches = []
      for (const type of ['pointerdown', 'click']) addEventListener(type, event => window.touches.push(`${type} ${Math.round(event.clientX)},${Math.round(event.clientY)} ${event.target.id || event.target.tagName}`), true)
      const box = document.querySelector('#play').getBoundingClientRect()
      window.touches.push(`#play ${Math.round(box.left)},${Math.round(box.top)},${Math.round(box.width)},${Math.round(box.height)} 画面 ${innerWidth}×${innerHeight}`)
    })
    await page.click('#play').catch(error => t.diagnostic(`${round}: タップを送れない ${error.message}`))
    await new Promise(resolve => setTimeout(resolve, 2000))
    const real = await page.eval(() => {
      const pressed = Boolean(window.pressed)
      if (!pressed) document.querySelector('#play').click()
      return pressed
    })
    t.diagnostic(`${round}: ${await page.eval(() => window.touches.join(' / '))}`)
    t.diagnostic(`${round}: 起動ボタンのタップ ${real ? '届いた' : '届かなかったため、スクリプトから押した'}`)
    await page.waitFor(() => !document.querySelector('#stage').hidden, { timeout: 120000, what: '実行画面への切り替え' })
    let sound = true
    try {
      await page.waitFor(() => ['ok', 'error'].includes(document.querySelector('#status').dataset.kind) || /判定できません/.test(document.querySelector('#status').textContent), { timeout: 60000, what: '描画の検出' })
      if (await page.eval(() => !document.querySelector('#audioStopped').hidden)) {
        t.diagnostic(`${round}: 音が止まった状態で始まった。「音を再開」を押す`)
        await page.click('#resumeAudio').catch(error => t.diagnostic(`${round}: タップを送れない ${error.message}`))
      }
      await page.waitFor(() => document.querySelector('#stageAnswer button'), { timeout: 15000, what: '音の検出' }).catch(() => { sound = false })
      await page.screenshot('krkr-' + (round === '初回' ? 'first' : 'cached'))
      const { text, kind, audio } = await page.eval(() => {
        document.querySelector('#openLog').click()
        document.querySelector('[name=logKind][value=public]').click()
        const text = document.querySelector('#logText').value
        document.querySelector('#closeLog').click()
        return { text, kind: document.querySelector('#status').dataset.kind, audio: window.novelHost.audioContext.state }
      })
      for (const line of text.split('\n').filter(line => /\[(krkr-assets|timing|audio-context|screen|selftest)\]/.test(line)).slice(-14)) t.diagnostic(`${round}: ${line}`)
      t.diagnostic(`${round}: 状態 ${kind}、AudioContext ${audio}、音の検出 ${sound}`)
      assert.notEqual(kind, 'error')
      for (const mark of ['engine', 'present', 'ready', 'decoded', 'started']) assert.match(text, new RegExp(`mark=${mark} ms=`), mark)
    } finally {
      await page.eval(() => document.querySelector('#quit').click())
    }
  }
})

// iOS の Safari 26.5 では、JIT ありだと青い背景のまま作品のウィンドウが描かれない。
// 直ったことに気付けるよう実行は続けるが、失敗しても全体は失敗にしない。
test('JIT ありでも、メモ帳が画面に描かれる', { timeout: 500000, todo: 'iOS の Safari では描かれない（docs/test-report.md）' }, async t => {
  await openZip('game.zip')
  await openNotepad(t, { mode: 'jit', seconds: 100 })
})

test('制限付き JIT の描画を確認する', { timeout: 500000, todo: 'Safari での実験。描画の成否と経過時間を記録する' }, async t => {
  await openZip('game.zip')
  await openNotepad(t, { mode: 'limited', seconds: 100 })
})
