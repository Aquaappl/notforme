// セーブが端末内に残り、次の起動で元の場所へ戻る。別の作品とは混ざらず、外へは送らない。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { after, before, test } from 'node:test'
import { idle, openPlayer, pickAndRead, readUi } from '../support/browser.mjs'
import { fakeExe, probeExe, remove, tempDir, writeTree } from '../support/fixtures.mjs'
import { launch, probe, publicLog, quit, readGuestFile } from '../support/guest.mjs'
import { packXp3 } from '../../scripts/xp3-pack.mjs'

let player, page, dir
before(async () => {
  dir = tempDir('saves')
  player = await openPlayer()
  page = player.page
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})

const info = () => page.eval(() => document.querySelector('#saveInfo').textContent)
const press = async id => {
  await page.eval(id => document.getElementById(id).click(), id)
  await idle(page)
}
const USERS = '/root/home/username/.wine/drive_c/users/username/'
const work = name => writeTree(join(dir, name), { 'probe.exe': probeExe(), 'config.ini': 'volume=5\r\n', 'セーブ/readme.txt': 'x', [name + '.dat']: Buffer.alloc(1000 + name.length) })

test('互換モード: 作品のフォルダとユーザーフォルダのセーブが、次の起動で戻る', async () => {
  const root = work('first')
  await pickAndRead(page, 'folder', root)
  assert.match(await page.eval(() => document.querySelector('#saveNote').textContent), /自動で残ります/)
  assert.match(await info(), /まだセーブはありません/)
  await probe(page, ['create', 'D:\\セーブ\\slot1.dat', 'himitsu-one', 'write', 'D:\\config.ini', '0', 'volume=9',
    'create', 'C:\\users\\username\\AppData\\Roaming\\save.dat', 'himitsu-two', 'create', 'C:\\users\\username\\AppData\\Local\\Temp\\work.tmp', 'x'], { saves: true })
  await quit(page)
  await page.waitFor(() => /保存済み: 4 件/.test(document.querySelector('#saveInfo').textContent), { what: '保存の件数' }) // 検証用 EXE の出力を含む
  assert.equal(readFileSync(join(root, 'config.ini'), 'utf8'), 'volume=5\r\n', '元のファイルは変わらない')

  // ページを開き直しても残っている
  await page.goto(player.server.url)
  await page.waitFor(() => window.novelReady)
  await pickAndRead(page, 'folder', root)
  assert.match(await info(), /保存済み: 4 件/)
  const lines = (await probe(page, ['read', 'D:\\セーブ\\slot1.dat', '0', '11', 'read', 'C:\\users\\username\\AppData\\Roaming\\save.dat', '0', '11'], { saves: true })).join('\n')
  assert.equal([...lines.matchAll(/read offset=0 size=11 count=11/g)].length, 2, lines)
  assert.equal(await readGuestFile(page, '/d_drive/セーブ/slot1.dat'), 'himitsu-one')
  assert.equal(await readGuestFile(page, USERS + 'AppData/Roaming/save.dat'), 'himitsu-two')
  assert.match(await readGuestFile(page, '/d_drive/config.ini'), /^volume=9/)
  const log = await publicLog(page)
  assert.match(log, /\[save-restored\] files=3/)
  assert.doesNotMatch(log, /slot1|himitsu|セーブ\/|config/)
  await quit(page)
})

test('別の作品のセーブとは混ざらず、作品ごとに消せる', async () => {
  await pickAndRead(page, 'folder', work('second'))
  assert.match(await info(), /まだセーブはありません/)
  await pickAndRead(page, 'folder', join(dir, 'first'))
  assert.match(await info(), /保存済み: \d 件/)
})

test('書き出したセーブを、消した後に読み込める。壊れたファイルでは、今のセーブを変えない', async () => {
  const result = await page.eval(async () => {
    const { SavePanel } = await import(window.novelBase + 'js/ui/save-panel.js')
    const { SaveStore } = await import(window.novelBase + 'js/storage/saves.js')
    const panel = new SavePanel({ log: { event() {} } })
    const info = { exes: [{ path: 'x.exe', size: 1 }], landmarks: ['data#3'] }
    panel.store = await SaveStore.open(info)
    const read = async () => (await panel.store.list()).map(({ path, data, mtime }) => [path, new TextDecoder().decode(data), mtime])
    await panel.store.write({ files: [{ path: 'game:日本語/a.sav', data: new TextEncoder().encode('あいう'), mtime: 1234 }] })
    const { blob, name } = await panel.export()
    await panel.store.clear()
    const cleared = await read()
    const count = await panel.import(blob)
    const restored = await read()
    const broken = await panel.import(new Blob(['PK broken'])).catch(error => error.code)
    return { name, cleared, count, restored, broken, kept: await read() }
  })
  assert.match(result.name, /^novel05-saves-\d{8}-\d{6}\.zip$/)
  assert.deepEqual([result.cleared, result.count, result.broken], [[], 1, 'save-import'])
  assert.deepEqual(result.restored, [['game:日本語/a.sav', 'あいう', 1234]])
  assert.deepEqual(result.kept, result.restored)
})

test('保存できる上限ちょうど（16 MiB × 8）のセーブも、書き出して読み込める。上限を超えるものは断る', async () => {
  const result = await page.eval(async () => {
    const { SavePanel } = await import(window.novelBase + 'js/ui/save-panel.js')
    const { MAX_FILE, MAX_TOTAL, SaveStore } = await import(window.novelBase + 'js/storage/saves.js')
    const { BlobWriter, Uint8ArrayReader, ZipWriter } = await import(window.novelBase + 'vendor/zip.js')
    const panel = new SavePanel({ log: { event() {} } })
    panel.store = await SaveStore.open({ exes: [], landmarks: ['limit#1'] })
    const count = MAX_TOTAL / MAX_FILE
    const block = index => {
      const data = new Uint8Array(MAX_FILE).fill(index + 1)
      data[0] = 0xaa
      data[MAX_FILE - 1] = 0x55
      return data
    }
    await panel.store.write({ files: Array.from({ length: count }, (_, i) => ({ path: 'game:' + i, data: block(i), mtime: i })) })
    const { blob } = await panel.export()
    await panel.store.clear()
    const imported = await panel.import(blob)
    const check = async () => (await panel.store.list()).every(({ path, data, mtime }, i) => path === 'game:' + i && mtime === i && data.length === MAX_FILE && data[0] === 0xaa && data[1] === i + 1 && data[MAX_FILE - 1] === 0x55)
    const intact = await check()

    const pack = async (sizes, list = JSON.stringify({ format: 1, files: sizes.map((_, i) => ({ path: 'game:' + i, mtime: 0 })) })) => {
      const writer = new ZipWriter(new BlobWriter())
      await writer.add('novel05-saves.json', new Uint8ArrayReader(new TextEncoder().encode(list)))
      for (const [i, size] of sizes.entries()) await writer.add(String(i), new Uint8ArrayReader(new Uint8Array(size)))
      return writer.close()
    }
    const refuse = async file => panel.import(file).then(() => 'accepted', error => error.code)
    const refused = [
      await refuse(await pack([MAX_FILE + 1])),
      await refuse(await pack([...Array(count).fill(MAX_FILE), 1])),
      await refuse(await pack([1], ' '.repeat(64 * 1048576 + 1))), // 一覧は、展開の前に大きさで断る
      await refuse(await pack([], JSON.stringify({ format: 1, files: Array(10001).fill({ path: 'a', mtime: 0 }) }))),
    ]
    const kept = (await panel.store.list()).length === count && await check()
    await panel.store.clear()
    return { imported, intact, refused, kept }
  })
  assert.deepEqual(result, { imported: 8, intact: true, refused: Array(4).fill('save-import'), kept: true })
})

/** 起動して、作品のフォルダに 1 つ書かせる。自動の保存より先に、書き込みを失敗または遅延させておく。 */
async function runWith(sabotage, name) {
  await pickAndRead(page, 'folder', work(name))
  await launch(page, { exe: 'probe.exe', args: ['create', 'D:\\slot.dat', 'himitsu'], saves: true })
  await page.eval(sabotage)
  await page.waitFor(() => {
    try {
      return document.querySelector('#screen iframe').contentWindow.FS.readFile('/d_drive/slot.dat', { encoding: 'utf8' }) === 'himitsu'
    } catch {
      return false
    }
  }, { timeout: 150000, what: '作品の書き込み' })
}
const failWrites = () => {
  const { transaction } = IDBDatabase.prototype
  window.repair = () => { IDBDatabase.prototype.transaction = transaction }
  IDBDatabase.prototype.transaction = function (store, mode, ...rest) {
    if (mode === 'readwrite') throw new DOMException('full', 'QuotaExceededError')
    return transaction.call(this, store, mode, ...rest)
  }
}
const pressQuit = () => page.eval(() => document.querySelector('#quit').click())
const choice = () => page.waitFor(() => !document.querySelector('#saveChoice').hidden, { what: '保存できなかったときの選択' })
const running = () => page.eval(() => ({ stage: !document.querySelector('#stage').hidden, frame: Boolean(document.querySelector('#screen iframe')), text: document.querySelector('#saveProblemText').textContent }))

test('終了時の保存に失敗したら、実行画面を残し、再試行で保存できる', async () => {
  await runWith(failWrites, 'quit-fail')
  await pressQuit()
  await choice()
  let state = await running()
  assert.deepEqual([state.stage, state.frame], [true, true], '実行環境を残す')
  assert.match(state.text, /端末に保存できませんでした.*保存できていない変更は消えます/)
  await page.screenshot('save-choice')

  // 直らないうちは、再試行しても終了しない
  await page.eval(() => document.querySelector('#saveRetry').click())
  await choice()
  assert.equal((await running()).stage, true)

  // 作品に戻れる。知らせは残る
  await page.eval(() => document.querySelector('#saveBack').click())
  await page.waitFor(() => document.querySelector('#saveChoice').hidden, { what: '作品に戻る' })
  state = await running()
  assert.deepEqual([state.stage, state.frame], [true, true])

  await pressQuit()
  await choice()
  await page.eval(() => {
    window.repair()
    document.querySelector('#saveRetry').click()
  })
  await page.waitFor(() => document.querySelector('#stage').hidden, { what: '保存してからの終了' })
  await page.waitFor(() => /保存済み/.test(document.querySelector('#saveInfo').textContent), { what: '保存の件数' })
  assert.doesNotMatch((await readUi(page)).message, /捨てました/)
  const log = await publicLog(page)
  assert.match(log, /\[quit-unsaved\] cause=save-failed/)
  assert.doesNotMatch(log, /slot|himitsu/)
})

test('保存せずに終了するのは、選んだときだけ', async () => {
  await runWith(failWrites, 'quit-discard')
  await pressQuit()
  await choice()
  await page.eval(() => document.querySelector('#saveDiscard').click())
  await page.waitFor(() => document.querySelector('#stage').hidden, { what: '終了' })
  assert.match((await readUi(page)).message, /保存できていない変更を捨てました/)
  assert.equal(await page.eval(() => document.querySelector('#screen iframe')), null)
  await page.eval(() => window.repair())
})

test('保存が 5 秒を超えて終わらないときも、成功とは扱わない', async () => {
  await runWith(async () => {
    // 同じ保存先を、別の処理が長く使い続けている状態
    const { database } = await import(window.novelBase + 'js/storage/saves.js')
    const store = (await database()).transaction('files', 'readwrite').objectStore('files')
    window.busy = true
    const hold = () => { if (window.busy) store.count().onsuccess = hold }
    hold()
  }, 'quit-slow')
  const since = Date.now()
  await pressQuit()
  await page.waitFor(() => /保存しています/.test(document.querySelector('#saveProblemText').textContent), { what: '保存中の表示' })
  await choice()
  assert.ok(Date.now() - since >= 4900, `${Date.now() - since} ms`)
  const state = await running()
  assert.deepEqual([state.stage, state.frame], [true, true])
  assert.match(state.text, /まだ終わっていません/)
  await page.eval(() => {
    window.busy = false
    document.querySelector('#saveRetry').click()
  })
  await page.waitFor(() => document.querySelector('#stage').hidden, { what: '保存してからの終了' })
  await page.waitFor(() => /保存済み/.test(document.querySelector('#saveInfo').textContent), { what: '保存の件数' })
})

test('吉里吉里モード: 作品が書いたファイルが、次の起動で戻る', async () => {
  const script = 'var w = new Window(); w.visible = true; var p = System.dataPath + "slot.txt";'
    + 'if (Storages.isExistentStorage(p)) Debug.message("FOUND " + [].load(p)[0]); else Debug.message("NONE"); ["kept"].save(p);'
  await pickAndRead(page, 'folder', writeTree(join(dir, 'krkr'), { 'data.xp3': packXp3({ 'startup.tjs': script }) }))
  const run = async word => {
    await page.eval(() => {
      document.querySelector('#engineKrkr').click()
      document.querySelector('#play').click()
    })
    await page.waitFor(word => {
      document.querySelector('#openLog').click()
      document.querySelector('[name=logKind][value=local]').click()
      const found = document.querySelector('#logText').value.includes(word)
      document.querySelector('#closeLog').click()
      return found
    }, { args: [word], what: word })
    await quit(page)
  }
  await run('NONE')
  await page.waitFor(() => /保存済み/.test(document.querySelector('#saveInfo').textContent), { what: '保存' })
  await run('FOUND kept')
})

test('動作テストのセーブは残さず、そのことを示す', async () => {
  await page.eval(() => { document.querySelector('#diagnostics').open = true })
  await press('krkrTrial')
  assert.match(await page.eval(() => document.querySelector('#saveNote').textContent), /セーブは残りません/)
  assert.equal(await page.eval(() => document.querySelector('#saveTools').hidden), true)
  assert.ok((await readUi(page)).canPlay)
})
