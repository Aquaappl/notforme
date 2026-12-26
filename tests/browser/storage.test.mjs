// サイトのデータ保存を使えないブラウザでも、設定の記憶をあきらめるだけで、選択と起動は続けられる。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { BROWSER, openPlayer, pickAndRead } from '../support/browser.mjs'
import { probeExe, remove, tempDir, writeTree, writeZip } from '../support/fixtures.mjs'
import { probe, quit, readIssues } from '../support/guest.mjs'

let dir
before(() => {
  dir = tempDir('storage')
  writeTree(join(dir, 'folder'), { 'probe.exe': probeExe() })
  writeZip(join(dir, 'game.zip'), [{ name: 'probe.exe', data: probeExe() }])
})
after(() => remove(dir))

async function withPlayer(options, action) {
  const player = await openPlayer(options)
  try {
    await action(player.page)
    assert.deepEqual(player.page.errors, [])
  } finally {
    await player.close()
  }
}

/** ZIP とフォルダの両方で EXE の選択まで進み、起動もできることを確かめる。 */
async function selectAndRun(page) {
  for (const [kind, path] of [['zip', 'game.zip'], ['folder', 'folder']]) {
    const ui = await pickAndRead(page, kind, join(dir, path))
    assert.equal(ui.choices, true, `${kind}: ${ui.message}`)
    assert.deepEqual([ui.selected, ui.canPlay, ui.canRemember], ['probe.exe', true, false], kind)
    assert.match(ui.message, /起動設定を記憶できません[\s\S]*そのまま起動できます/, kind)
  }
  assert.match((await probe(page, ['info']))[0], /info acp=932/)
  await quit(page)
}

test('localStorage の参照自体が SecurityError になる', () => withPlayer({
  before: () => Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('denied', 'SecurityError') } }),
}, selectAndRun))

test('ブラウザの設定でサイトのデータ保存を禁止している', { skip: BROWSER !== 'chromium' && '設定を自動で変更できるのは Chromium だけ' }, () => withPlayer({ blockSiteData: true }, async page => {
  // localStorage のほか、Web Locks・OPFS・IndexedDB も拒否される
  const denied = await page.eval(async () => [
    await navigator.locks.request('x', () => 'ok').catch(error => error.name),
    await navigator.storage.getDirectory().then(() => 'ok', error => error.name),
  ])
  assert.deepEqual(denied, ['SecurityError', 'SecurityError'])
  await selectAndRun(page)
}))

test('読めるが、書き込みと削除ができない', () => withPlayer({
  before: () => {
    const refuse = () => { throw new DOMException('', 'QuotaExceededError') }
    Storage.prototype.setItem = refuse
    Storage.prototype.removeItem = refuse
  },
}, async page => {
  await pickAndRead(page, 'zip', join(dir, 'game.zip'))
  for (const [remember, expected] of [[true, /記憶できませんでした/], [false, /削除できませんでした/]]) {
    const lines = await probe(page, ['info'], { remember })
    assert.match(lines[0], /info acp=932/)
    const [[level, text]] = await readIssues(page)
    assert.equal(level, 'warn')
    assert.match(text, expected)
    await quit(page)
  }
}))
