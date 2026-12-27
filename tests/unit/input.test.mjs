import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contentBox, GuestInput, LEFT, RIGHT } from '../../app/js/input/guest-input.js'
import { encodeRequest, keyFor, TextSender } from '../../app/js/input/text-sender.js'
import { gain, Gesture } from '../../app/js/input/track-pad.js'
import { copyText, saveText, shareText } from '../../app/js/ui/export-text.js'

function gesture() {
  const calls = []
  let timers = []
  const it = new Gesture({
    move: (dx, dy) => calls.push(['move', Math.sign(dx), Math.sign(dy)]),
    press: () => calls.push('press'),
    release: () => calls.push('release'),
    later: (fn, ms) => timers.push({ fn, ms }) && timers.at(-1),
    cancel: timer => { timers = timers.filter(item => item !== timer) },
  })
  const elapse = ms => {
    const due = timers.filter(timer => timer.ms <= ms)
    timers = timers.filter(timer => timer.ms > ms)
    for (const { fn } of due) fn()
  }
  return { it, calls, elapse }
}

test('タッチパッド: なぞると動くだけで、クリックしない', () => {
  const { it, calls, elapse } = gesture()
  it.down(1, 0, 0, 0)
  it.moveTo(1, 5, 0, 10) // ぶれ
  it.moveTo(1, 20, 0, 20)
  it.moveTo(1, 40, 0, 30)
  elapse(1000)
  it.up(1)
  elapse(1000)
  assert.deepEqual(calls, [['move', 1, 0]])
})

test('タッチパッド: 短いタップは 1 回の左クリックになる', () => {
  const { it, calls, elapse } = gesture()
  it.down(1, 0, 0, 0)
  it.up(1)
  assert.deepEqual(calls, ['press'])
  elapse(100)
  assert.deepEqual(calls, ['press', 'release'])
  // 続けてタップしたら、前のクリックを終えてから次を始める
  it.down(1, 0, 0, 0); it.up(1); it.down(1, 0, 0, 0); it.up(1); elapse(100)
  assert.deepEqual(calls.slice(2), ['press', 'release', 'press', 'release'])
})

test('タッチパッド: 長押しからなぞるとドラッグになり、中断すると離す', () => {
  const { it, calls, elapse } = gesture()
  it.down(1, 0, 0, 0)
  elapse(500)
  it.moveTo(1, 20, 0, 600)
  it.moveTo(1, 40, 10, 610)
  it.down(2, 0, 0, 620) // 2 本目の指は無視する
  it.up(2)
  it.up(1)
  assert.deepEqual(calls, ['press', ['move', 1, 1], 'release'])
  it.down(1, 0, 0, 0)
  elapse(500)
  it.abort()
  it.up(1)
  elapse(500)
  assert.deepEqual(calls.slice(3), ['press', 'release'], '中断はクリックとして扱わない')
})

test('タッチパッドの倍率は、遅いほど細かい', () => {
  assert.ok(gain(0.05) < 1 && gain(1) > 2 && gain(100) <= 2.4)
})

test('縦横比を保った表示の余白を除いて、位置を求める', () => {
  assert.deepEqual(contentBox({ left: 10, top: 0, width: 400, height: 500 }, 800, 600), { left: 10, top: 100, scale: 0.5 })
})

function fakeGuest(width = 800, height = 600) {
  const calls = []
  const files = []
  const canvas = { width, height, getBoundingClientRect: () => ({ left: 0, top: 0, width: canvas.width / 2, height: canvas.height / 2 }) }
  const contentWindow = {
    Uint8Array,
    FS: { writeFile: (path, bytes) => files.push(Buffer.from(bytes)) },
    Module: {
      _boxedwineEmscriptenKey: (scan, key, down) => calls.push(['key', scan, down]),
      _boxedwineEmscriptenMouseMove: (x, y) => calls.push(['move', x, y]),
      _boxedwineEmscriptenMouseButton: (down, button, x, y) => calls.push([down ? 'down' : 'up', button, x, y]),
    },
  }
  const guest = new GuestInput(() => ({ contentWindow, contentDocument: { getElementById: id => (id === 'canvas' ? canvas : null) } }))
  return { guest, calls, files, canvas, contentWindow }
}

test('右クリックは現在位置へ送り、二重に押さない', () => {
  const { guest, calls, canvas } = fakeGuest()
  guest.moveBy(-10000, 20) // 端で止まる
  guest.button(RIGHT, true)
  guest.button(RIGHT, true)
  guest.button(RIGHT, false)
  assert.deepEqual(calls, [['move', 0, 320], ['move', 0, 320], ['down', 1, 0, 320], ['up', 1, 0, 320]])
  guest.moveBy(10000, 10000)
  Object.assign(canvas, { width: 640, height: 480 }) // 作品が解像度を変えた
  assert.deepEqual(guest.where(), { x: 639, y: 479 })
})

test('中断すると、押しているキーとボタンをすべて離す', () => {
  const { guest, calls } = fakeGuest()
  guest.key('ControlLeft', true)
  guest.button(LEFT, true)
  calls.length = 0
  guest.releaseAll()
  guest.releaseAll()
  assert.deepEqual(calls.map(([kind, code]) => [kind, code]), [['key', 224], ['up', 0]])
})

test('キーで打てない文字（日本語、@、"）を見分ける', () => {
  for (let code = 32; code < 127; code++) {
    const char = String.fromCharCode(code)
    assert.equal(keyFor(char) === null, '@"'.includes(char), char)
  }
  for (const char of ['あ', 'é', '\n', '\0', '　']) assert.equal(keyFor(char), null)
  assert.deepEqual([keyFor('a'), keyFor('Z'), keyFor('0'), keyFor(')')], [{ scan: 4, shift: false }, { scan: 29, shift: true }, { scan: 39, shift: false }, { scan: 39, shift: true }])
})

const FAILURES = [['no-window', 'no-window'], ['blocked', 'failed'], ['partial', 'partial']]
const request = (id, text) => Buffer.from(id ? encodeRequest(id, text) : [])

test('渡す内容は、番号・文字数・UTF-16LE の文字列', () => {
  assert.equal(Buffer.from(encodeRequest(258, 'あ𠮷')).toString('hex'), '02010000' + '03000000' + '4230' + '42d8b7df')
})

/** 応答がないまま 1 回目を終えた送信。 */
async function timedOut(text) {
  const { guest, files, calls, contentWindow } = fakeGuest()
  const sender = new TextSender(guest, { answerTimeout: 20 })
  sender.read('novel-input: ready 1')
  assert.equal(await sender.send(text), 'no-answer')
  sender.answerTimeout = 200
  return { sender, files, calls, contentWindow }
}

test('前の送信への遅れた応答を、次の送信の成功にしない', async () => {
  // 長さの違う文字列、同じ長さの別の文字列
  for (const next of ['次の文字列', '鈴木']) {
    for (const late of ['sent', 'no-window', 'blocked', 'partial', 'duplicate']) {
      const { sender, files } = await timedOut('山田')
      const arrived = []
      sender.onLate = text => arrived.push(text)
      let result
      const sending = sender.send(next).then(value => { result = value })
      sender.read(`novel-input: ${late} 1`)
      await new Promise(resolve => setTimeout(resolve, 10))
      assert.equal(result, undefined, `${next}: 前回の ${late} では終わらない`)
      sender.read('novel-input: sent 2')
      await sending
      assert.equal(result, 'sent')
      assert.deepEqual(files, [request(1, '山田'), request(), request(2, next), request()])
      assert.deepEqual(arrived, [])
    }
  }
})

test('前回の応答だけが届いて今回の応答がなければ、失敗として扱う', async () => {
  const { sender, files } = await timedOut('山田')
  sender.answerTimeout = 20
  const sending = sender.send('鈴木')
  sender.read('novel-input: sent 1')
  assert.equal(await sending, 'no-answer')
  assert.equal(files.at(-1).length, 0)
})

test('応答がなかった文字列の再送は、同じ番号を使い、二重に入れない', async () => {
  const first = await timedOut('山田')
  const resending = first.sender.send('山田')
  first.sender.read('novel-input: sent 1') // 1 回目の応答でも 2 回目の応答でも、文字は 1 回だけ入っている
  assert.equal(await resending, 'sent')
  assert.deepEqual(first.files[2], request(1, '山田'))
  // 確認が取れた後の同じ文字列は、新しい送信として扱う
  const again = first.sender.send('山田')
  first.sender.read('novel-input: sent 2')
  assert.equal(await again, 'sent')

  const second = await timedOut('山田')
  const duplicate = second.sender.send('山田')
  second.sender.read('novel-input: duplicate 1')
  assert.equal(await duplicate, 'already-sent')
})

test('待つのをやめた後に届いた応答は、その文字列が届いたことだけを知らせる', async () => {
  const { sender } = await timedOut('山田')
  const arrived = []
  sender.onLate = (...result) => arrived.push(result)
  sender.read('novel-input: sent 9')
  assert.deepEqual(arrived, [])
  sender.read('novel-input: sent 1')
  sender.read('novel-input: sent 1')
  assert.deepEqual(arrived, [['山田', 'sent']])
})

test('最初の失敗の応答がなくても、再送で「届いていた」と扱わず、次は新しい番号で送る', async () => {
  for (const [kind, expected] of FAILURES) {
    const { sender, files } = await timedOut('山田')
    const resending = sender.send('山田')
    sender.read(`novel-input: ${kind} 1`) // 補助プログラムは、同じ番号には同じ結果を返す
    assert.equal(await resending, expected)
    assert.deepEqual(files.slice(2), [request(1, '山田'), request()], '自動では送り直さない')
    const again = sender.send('山田')
    sender.read('novel-input: sent 2')
    assert.equal(await again, 'sent')
    assert.deepEqual(files.slice(4), [request(2, '山田'), request()])
  }
})

test('失敗の応答が遅れて届いたら、その結果を知らせ、次は新しい番号で送る', async () => {
  for (const [kind, expected] of FAILURES) {
    const { sender, files } = await timedOut('山田')
    const arrived = []
    sender.onLate = (...result) => arrived.push(result)
    sender.read(`novel-input: ${kind} 1`)
    assert.deepEqual(arrived, [['山田', expected]])
    const again = sender.send('山田')
    sender.read('novel-input: sent 2')
    assert.equal(await again, 'sent')
    assert.deepEqual(files[2], request(2, '山田'))
  }
})

test('どの失敗でも、渡した内容を残さない', async () => {
  for (const [kind, expected] of [...FAILURES, ['duplicate', 'already-sent']]) {
    const { guest, files } = fakeGuest()
    const sender = new TextSender(guest)
    sender.read('novel-input: ready 1')
    const sending = sender.send('山田')
    sender.read(`novel-input: ${kind} 1`)
    assert.equal(await sending, expected)
    assert.equal(files.at(-1).length, 0, kind)
  }
  // 合図の途中で実行環境が例外を出した
  const { guest, files, contentWindow } = fakeGuest()
  const sender = new TextSender(guest)
  sender.read('novel-input: ready 1')
  contentWindow.Module._boxedwineEmscriptenKey = () => { throw new Error('x') }
  await assert.rejects(sender.send('山田'))
  assert.equal(files.at(-1).length, 0)
  // 空にできないときは、ファイルごと消す
  const removed = []
  contentWindow.FS.unlink = path => removed.push(path)
  contentWindow.FS.writeFile = (path, bytes) => { if (!bytes.length) throw new Error('x') }
  await assert.rejects(sender.send('山田'))
  assert.deepEqual(removed, ['/novel-input/text.bin'])
})

test('英数字はキーで、日本語を含む文字列は補助プログラムへ一度だけ送る', async () => {
  const { guest, calls, files } = fakeGuest()
  const sender = new TextSender(guest, { answerTimeout: 50 })
  assert.equal(await sender.send('aB'), 'sent')
  assert.deepEqual(calls, [['key', 4, 1], ['key', 4, 0], ['key', 225, 1], ['key', 5, 1], ['key', 5, 0], ['key', 225, 0]])
  assert.equal(await sender.send('山田'), 'helper-off')
  sender.helper = 'starting'
  assert.equal(await sender.send('山田'), 'helper-starting')
  sender.read('novel-input: ready 1')
  calls.length = 0
  const sending = sender.send('山田A')
  assert.equal(await sender.send('x'), 'busy')
  sender.read('novel-input: sent 1')
  assert.equal(await sending, 'sent')
  assert.deepEqual([calls, files], [[['key', 71, 1], ['key', 71, 0]], [request(1, '山田A'), request()]], '送った後は内容を残さない')
  assert.equal(await sender.send('山田'), 'no-answer')
  assert.equal(files.at(-1).length, 0, '応答がないときも、後から送られないように消す')
  const stopping = sender.send('山田')
  sender.end()
  assert.equal(await stopping, 'not-running')
  assert.equal(await sender.send('a'), 'not-running')
})

const field = () => ({ value: '内容', selected: false, focus() {}, setSelectionRange(from, to) { this.selected = to - from === this.value.length } })
const reject = name => async () => { throw new DOMException('x', name) }

test('コピー: 拒否と非対応を区別し、代わりの方法も失敗したら成功と言わない', async () => {
  const refuse = { execCommand: () => false }
  for (const [clipboard, doc, expected] of [
    [{ writeText: async () => {} }, refuse, 'done'],
    [{ writeText: reject('NotAllowedError') }, refuse, 'denied'],
    [{ writeText: reject('DataError') }, refuse, 'failed'],
    [undefined, refuse, 'unsupported'],
    [undefined, { execCommand() { throw new Error('x') } }, 'unsupported'],
    [{ writeText: reject('NotAllowedError') }, { execCommand: () => true }, 'done'],
  ]) {
    const target = field()
    // undefined を渡すと既定値になるため、機能がない状態は null で表す
    assert.equal(await copyText(target, { clipboard: clipboard ?? null, doc }), expected)
    if (expected !== 'done') assert.ok(target.selected, '手動でコピーできるよう、全体を選択する')
  }
})

test('保存: BOM つき UTF-8 で書き出し、後で Blob URL を解放する', async () => {
  let blob, later
  const revoked = []
  const link = { click() { this.clicked = true }, remove() {} }
  const urls = { createObjectURL: value => { blob = value; return 'blob:1' }, revokeObjectURL: url => revoked.push(url) }
  assert.equal(saveText('日本語\n', 'a.txt', { doc: { createElement: () => link, body: { append() {} } }, urls, later: fn => { later = fn } }), 'done')
  assert.deepEqual([link.clicked, link.download, link.href, blob.type], [true, 'a.txt', 'blob:1', 'text/plain;charset=utf-8'])
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), Buffer.from('\ufeff日本語\n'))
  assert.deepEqual(revoked, [])
  later()
  assert.deepEqual(revoked, ['blob:1'])
})

test('共有: 取りやめ・拒否・非対応を区別する', async () => {
  const nav = share => ({ canShare: () => true, share })
  assert.equal(await shareText('x', 'a.txt', nav(async () => {})), 'done')
  assert.equal(await shareText('x', 'a.txt', nav(reject('AbortError'))), 'cancelled')
  assert.equal(await shareText('x', 'a.txt', nav(reject('NotAllowedError'))), 'denied')
  assert.equal(await shareText('x', 'a.txt', { ...nav(async () => {}), canShare: () => false }), 'unsupported')
  assert.equal(await shareText('x', 'a.txt', {}), 'unsupported')
})
