// サイトを更新したとき、ブラウザに残った古い版のファイルが新しい HTML と混ざらないことを確かめる。
// 同じブラウザのキャッシュを保ったまま、配信する中身だけを差し替える。
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { ROOT } from '../../scripts/deps.mjs'
import { idle, openPlayer, pickAndRead } from '../support/browser.mjs'
import { bigDeflate, fakeExe, MiB, remove, tempDir, writeTree, writeZip } from '../support/fixtures.mjs'
import { publicLog } from '../support/guest.mjs'

const DIST = process.env.NOVEL_DIST || join(ROOT, 'dist')
const current = JSON.parse(readFileSync(join(DIST, 'build.json'), 'utf8'))
let player, page, dir

/** 今のビルドを、別のコミットのものとして配信できる形にする。大きなデータは複製しない。 */
function release(commit) {
  const out = join(dir, commit)
  const base = join(out, 'v', commit)
  mkdirSync(base, { recursive: true })
  for (const name of ['js', 'css', 'vendor']) cpSync(join(DIST, current.base, name), join(base, name), { recursive: true })
  for (const name of ['data', 'runtime']) symlinkSync(join(DIST, current.base, name), join(base, name))
  const swap = (from, to) => writeFileSync(to, readFileSync(from, 'utf8').replaceAll(current.commit, commit))
  swap(join(DIST, 'index.html'), join(out, 'index.html'))
  swap(join(DIST, 'build.json'), join(out, 'build.json'))
  swap(join(DIST, current.base, 'build.json'), join(base, 'build.json'))
  return out
}

/** 版のフォルダを使っていなかった頃（0.4.0）の形。JS と CSS の URL が、版が変わっても同じ。 */
function legacy() {
  const old = "document.documentElement.dataset.old = 'ran'; window.novelReady = true"
  return writeTree(join(dir, 'legacy'), {
    'index.html': '<!doctype html><meta charset="utf-8"><title>old</title><link rel="stylesheet" href="css/player.css"><p>old</p><script type="module" src="js/main.js"></script>',
    'css/player.css': 'body { color: red }',
    'js/main.js': old,
    'build.json': '{"version":"0.4.0","commit":"333775c"}',
  })
}

before(async () => {
  dir = tempDir('update')
  player = await openPlayer()
  page = player.page
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})

const url = () => player.server.url
const site = () => player.server.site
const ready = () => page.waitFor(() => window.novelReady && document.querySelector('#build')?.textContent, { what: '版の表示' })
const shown = () => page.eval(() => ({
  build: document.querySelector('#build').textContent, update: document.querySelector('#update').hidden ? '' : document.querySelector('#updateText').textContent,
  loading: !document.querySelector('#loading').hidden, old: document.documentElement.dataset.old ?? '',
}))
const requested = () => player.server.requests.map(({ path }) => path.replace('/notforme/', ''))

test('版のフォルダがない頃のファイルが残っていても、新しい HTML は新しい処理だけを使う', async () => {
  site().dir = legacy()
  site().pageCache = 'no-cache' // HTML だけは毎回確かめる。報告された、HTML だけが新しい状態を再現する
  await page.goto(url() + '?site')
  await page.waitFor(() => document.documentElement.dataset.old === 'ran', { what: '古い版の読み込み' })

  site().dir = release('aaaaaaa')
  player.server.requests.length = 0
  await page.goto(url() + '?site')
  await ready()
  const state = await shown()
  assert.match(state.build, / aaaaaaa$/)
  assert.deepEqual([state.old, state.update, state.loading], ['', '', false])
  const stray = requested().filter(path => /\.(js|css|json)(\?|$)/.test(path) && !path.startsWith('v/aaaaaaa/') && !path.startsWith('build.json?t='))
  assert.deepEqual(stray, [], '版のフォルダの外の処理を読まない')

  // 報告されたボタンが反応し、Worker も同じ版から読む
  await page.eval(() => {
    document.querySelector('#diagnostics').open = true
    document.querySelector('#krkrTrial').click()
  })
  await idle(page)
  assert.equal(await page.eval(() => document.querySelector('#engineKrkr').checked), true)
  writeZip(join(dir, 'a.zip'), [{ name: 'a.bin', data: bigDeflate(2 * MiB), method: 8 }, { name: 'a.exe', data: fakeExe() }])
  await pickAndRead(page, 'zip', join(dir, 'a.zip'))
  assert.ok(requested().includes('v/aaaaaaa/js/archive/zip-worker.js'), 'Worker')
})

test('次の版へ更新しても、前の版のファイルと混ざらない', async () => {
  site().dir = release('bbbbbbb')
  player.server.requests.length = 0
  await page.goto(url() + '?site')
  await ready()
  assert.match((await shown()).build, / bbbbbbb$/)
  assert.deepEqual(requested().filter(path => path.includes('aaaaaaa')), [])
  const loaded = await page.eval(() => performance.getEntriesByType('resource').map(({ name }) => name).filter(name => /\.(js|css)$/.test(name)))
  assert.ok(loaded.length > 20 && loaded.every(name => name.includes('/v/bbbbbbb/')), loaded.join('\n'))
})

test('古い HTML が残っていたら、新しい版を案内し、ボタンで切り替わる', async () => {
  site().dir = release('ccccccc')
  site().pageCache = 'max-age=600'
  await page.goto(url() + '?stale')
  await ready()
  site().dir = release('ddddddd')
  await page.goto(url() + '?other')
  await page.goto(url() + '?stale') // 残っている ccccccc の HTML と処理
  await ready()
  assert.match((await shown()).build, / ccccccc$/)
  await page.waitFor(() => !document.querySelector('#update').hidden, { what: '更新の案内' })
  assert.match((await shown()).update, /新しい版/)
  await page.screenshot('update-notice')
  assert.match(await publicLog(page), /\[version\] state=outdated html=ccccccc loaded=ccccccc latest=ddddddd/)
  await page.eval(() => { setTimeout(() => document.querySelector('#updateNow').click(), 50) }) // 応答を返してから移動する
  await new Promise(resolve => setTimeout(resolve, 1500))
  await page.waitFor(() => / ddddddd$/.test(document.querySelector('#build')?.textContent ?? ''), { what: '更新' })
  assert.equal((await shown()).update, '')
})

test('HTML と読み込んだ処理の版が違えば、案内する', async () => {
  const out = release('eeeeeee')
  const html = join(out, 'index.html')
  writeFileSync(html, readFileSync(html, 'utf8').replace('content="eeeeeee"', 'content="fffffff"'))
  site().dir = out
  await page.goto(url() + '?mixed')
  await page.waitFor(() => !document.querySelector('#update').hidden, { what: '食い違いの案内' })
  assert.match((await shown()).update, /食い違っています/)
})

test('古い HTML の指す版がもう配信されていなくても、最新の版を開く案内が読める', async () => {
  const out = release('9999999')
  renameSync(join(out, 'v/9999999'), join(out, 'v/gone'))
  site().dir = out
  await page.goto(url() + '?gone')
  const text = await page.eval(() => {
    const note = document.querySelector('#loading')
    return note.checkVisibility() ? note.textContent + note.querySelector('a').getAttribute('href') : ''
  })
  assert.match(text, /最新の版を開く\?$/)
})
