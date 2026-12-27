// 文字の送信が失敗し、その応答も届かなかった後の再送。Wine の中の補助プログラムで失敗を起こして確かめる。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { openPlayer, pickAndRead } from '../support/browser.mjs'
import { faultyInputHelper, probeExe, remove, tempDir, writeTree } from '../support/fixtures.mjs'
import { launch, START_TIMEOUT } from '../support/guest.mjs'
import { compose, notepad, untilNotepad } from '../support/notepad.mjs'

let player, page, dir
before(async () => {
  dir = tempDir('input-failure')
  player = await openPlayer({ mobile: true })
  page = player.page
  await page.resize(393, 740)
  await page.eval(base64 => {
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0))
    const real = window.fetch
    window.fetch = (url, options) => (String(url).endsWith('novel-input.exe') ? Promise.resolve(new Response(bytes)) : real(url, options))
  }, faultyInputHelper().toString('base64'))
  await pickAndRead(page, 'folder', writeTree(join(dir, 'g'), { 'probe.exe': probeExe() }))
  await launch(page, { args: ['notepad'] })
  await untilNotepad(page, state => state.edit[2] > 0, 'メモ帳の表示', START_TIMEOUT)
  await page.eval(() => document.querySelector('#openComposer').click())
  await page.eval(() => {
    window.realLog = window.novelHost.log
    window.answers = []
    window.muted = false
    window.novelHost.log = (line, isError) => {
      const answer = /novel-input: ([a-z-]+)/.exec(line)?.[1]
      if (answer) window.answers.push(answer)
      if (!answer || !window.muted) window.realLog(line, isError)
    }
  })
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})

/** 応答を届かなくするかどうかを選び、応答の記録を空にする。 */
const mute = muted => page.eval(muted => {
  window.muted = muted
  window.answers.length = 0
}, muted)
const state = () => page.eval(() => ({
  field: document.querySelector('#composerText').value,
  size: document.querySelector('#screen iframe').contentWindow.FS.stat('/novel-input/text.bin').size,
  answers: [...window.answers],
}))

// 失敗は、tests/fixtures/input-faults.c が 1・3・5 回目の試行で起こす。各試験は 2 回ずつ試みる
for (const { name, kind, typed, message } of [
  { name: '送り先がない', kind: 'no-window', typed: '', message: /送り先のウィンドウがありません/ },
  { name: '受け付けられない', kind: 'blocked', typed: '', message: /受け取りませんでした/ },
  { name: '途中まで入力', kind: 'partial', typed: '再', message: /途中までしか入力できませんでした/ },
]) {
  test(`${name} → 応答なし → 同じ文の再送: 「届いていた」と言わず、入力を残す`, async () => {
    const start = (await notepad(page)).text
    await mute(true)
    assert.match(await compose(page, '再送文', 40000), /確かめられませんでした/)
    await untilNotepad(page, ({ text }) => text === start + typed, '1 回目の結果')
    assert.deepEqual(await state(), { field: '再送文', size: 0, answers: [kind] })

    // 原因がなくなっていても、同じ番号は入力せずに、前の結果を返す
    await mute(false)
    assert.match(await compose(page, '再送文'), message)
    await new Promise(resolve => setTimeout(resolve, 1500))
    assert.equal((await notepad(page)).text, start + typed, '自動では送り直さない')
    assert.deepEqual(await state(), { field: '再送文', size: 0, answers: [kind] })

    // 利用者がもう一度送ると、新しい送信として 1 回だけ入る
    assert.match(await compose(page, '再送文'), /送信しました/)
    await untilNotepad(page, ({ text }) => text === start + typed + '再送文', '新しい送信の反映')
    assert.deepEqual(await state(), { field: '', size: 0, answers: [kind, 'sent'] })
  })
}

test('成功 → 応答なし → 同じ文の再送だけを「届いていた」と扱う', async () => {
  const start = (await notepad(page)).text
  await mute(true)
  assert.match(await compose(page, '成功文', 40000), /確かめられませんでした/)
  await untilNotepad(page, ({ text }) => text === start + '成功文', '1 回目の反映')
  await mute(false)
  assert.match(await compose(page, '成功文'), /すでに届いていました/)
  assert.deepEqual(await state(), { field: '成功文', size: 0, answers: ['duplicate'] })
  assert.equal((await notepad(page)).text, start + '成功文')
})
