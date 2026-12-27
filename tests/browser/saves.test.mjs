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
