// DLL 不足と異常終了を、画面に何か描かれる前と後のそれぞれで知らせる。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { openPlayer, pickAndRead } from '../support/browser.mjs'
import { brokenPlugin, missingDllExe, probeExe, remove, tempDir, writeTree } from '../support/fixtures.mjs'
import { launch, localLog, pressPad, publicLog, readGuestFile, readIssues, readStatus, START_TIMEOUT } from '../support/guest.mjs'

let player, page, dir
before(async () => {
  dir = tempDir('issues')
  player = await openPlayer()
  page = player.page
  await pickAndRead(page, 'folder', writeTree(join(dir, 'g'), { 'probe.exe': probeExe(), 'missing.exe': missingDllExe(), 'plugin.dll': brokenPlugin() }))
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})
afterEach(() => page.eval(() => {
  if (!document.querySelector('#stage').hidden) document.querySelector('#quit').click()
}))

const untilIssue = text => page.waitFor(text => document.querySelector('#issueList').textContent.includes(text) && !document.querySelector('#issues').hidden, { timeout: START_TIMEOUT, args: [text], what: `「${text}」の表示` })
const untilStatus = kind => page.waitFor(kind => document.querySelector('#status').dataset.kind === kind, { timeout: START_TIMEOUT, args: [kind], what: `状態 ${kind}` })
const untilDrawn = () => page.waitFor(() => /画面の描画を検出|何か描かれて/.test(document.querySelector('#status').textContent), { timeout: START_TIMEOUT, what: '描画の検出' })

test('描画の前: 本体の DLL 不足は、起動を妨げるエラーになる', async () => {
  await launch(page, { exe: 'missing.exe', args: [] })
  await untilIssue('missing.exe を起動できません')
  assert.deepEqual(await readIssues(page), [['error', 'エラー: missing.exe を起動できません。必要な DLL（novel04missing.dll）が見つかりません。']])
  const status = await readStatus(page)
  assert.equal(status.kind, 'error')
  assert.match(status.text, /妨げるエラー/)
  assert.match(await publicLog(page), /エラー DLL の読み込み \[start-failed\] status=\w+ dll=other drawn=false/)
  assert.doesNotMatch(await publicLog(page), /missing\.|novel04/, '公開用ログに名前を残さない')
  assert.match(await localLog(page), /novel04missing\.dll/)
})

test('描画の前: プラグインの DLL 不足は警告にとどめ、描画の後も残る', async () => {
  await launch(page, { exe: 'probe.exe', args: ['load', 'D:\\plugin.dll', 'window'] })
  await untilIssue('plugin.dll に必要な DLL（novel04missing.dll）')
  await untilDrawn()
  const [[level]] = await readIssues(page)
  assert.equal(level, 'warn')
  assert.equal((await readStatus(page)).kind, 'ok', '続行できる警告は、描画の判定を変えない')
  assert.match(await readGuestFile(page, '/d_drive/probe-out.txt'), /load ok=0/)
})

test('描画の前: 異常終了は、エラーのダイアログが描かれても成功と表示しない', async () => {
  await launch(page, { exe: 'probe.exe', args: ['crash'] })
  await untilIssue('異常終了しました（page fault）')
  assert.equal((await readStatus(page)).kind, 'error')
  // Wine のエラーダイアログが描かれると、画素のうえでは「描画あり」になる
  await untilDrawn()
  await page.screenshot('crash-dialog')
  const status = await readStatus(page)
  assert.equal(status.kind, 'warn')
  assert.match(status.text, /エラーを検出しました/)
  assert.equal((await readIssues(page))[0][0], 'error')
})

test('描画の後: DLL 不足と異常終了を知らせ、確認すると閉じられる', async () => {
  await launch(page, { exe: 'probe.exe', args: ['window'] })
  await untilStatus('ok')
  assert.deepEqual(await readIssues(page), [])

  await pressPad(page, '空白')
  await untilIssue('plugin.dll に必要な DLL')
  assert.deepEqual([(await readIssues(page)).map(([level]) => level), (await readStatus(page)).kind], [['warn'], 'ok'])
  await page.eval(() => document.querySelector('#closeIssues').click())
  assert.deepEqual(await readIssues(page), [])

  await pressPad(page, 'Esc')
  await untilIssue('異常終了しました')
  await page.screenshot('crash-after-drawing')
  assert.equal((await readIssues(page))[0][0], 'error')
  assert.equal((await readStatus(page)).kind, 'warn')
  assert.match(await publicLog(page), /エラー Wine の実行 \[unhandled\] type=page-fault drawn=true/)
  await page.eval(() => document.querySelector('#closeIssues').click())
  assert.deepEqual(await readIssues(page), [])
})
