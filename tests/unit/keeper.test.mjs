// セーブの見張り。保存できなかったことを、終了する側へ必ず伝える。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SaveKeeper } from '../../app/js/drive/keeper.js'

/** /d の下にファイルだけを置ける、小さなファイルシステム。 */
function setup({ write, files = {}, saved = [], ...limits } = {}) {
  const disk = new Map(Object.entries(files).map(([name, text]) => [name, { data: Buffer.from(text), mtime: 1 }]))
  const name = path => path.slice('/d/'.length)
  const FS = {
    readdir: () => ['.', '..', ...disk.keys()],
    lstat: path => ({ mode: 1, size: disk.get(name(path)).data.length, mtime: disk.get(name(path)).mtime }),
    isDir: () => false,
    isFile: () => true,
    readFile: path => disk.get(name(path)).data,
    mkdirTree() {},
    writeFile(path, data) {
      if (name(path) === 'refused') throw new Error('refused')
      disk.set(name(path), { data, mtime: 1 })
    },
    utime() {},
  }
  const log = []
  const store = new Map(saved.map(({ path, data }) => [path, String(data)]))
  const keeper = new SaveKeeper(FS, [{ name: 'game', path: '/d' }], {
    files: saved, maxFile: 100, maxTotal: 150, maxFiles: 4, ...limits,
    onError: code => log.push(code),
    onRecovered: () => log.push('recovered'),
    write: async change => {
      await write?.(change)
      for (const path of change.removed) store.delete(path)
      for (const { path, data } of change.files) store.set(path, String(data))
    },
  })
  keeper.restore()
  keeper.known = new Map()
  let clock = 10
  return { keeper, store, log, disk, put: (path, text) => disk.set(path, { data: Buffer.from(text), mtime: clock++ }) }
}

test('書き込みに失敗したら理由を返し、次の保存で同じ変更をもう一度書く', async () => {
  let fail = true
  const { keeper, store, log, put } = setup({ write: async () => { if (fail) throw new Error('quota') } })
  put('a.sav', 'one')
  assert.equal(await keeper.flush(), 'save-failed')
  assert.equal(await keeper.flush(), 'save-failed', '1 回伝えた後も、成功扱いにしない')
  assert.deepEqual([store.size, log], [0, ['save-failed']])
  fail = false
  assert.equal(await keeper.flush(), '')
  assert.deepEqual([store.get('game:a.sav'), log], ['one', ['save-failed', 'recovered']])
})

test('進行中の書き込みを待ち、その間の変更も保存してから終わる', async () => {
  let release
  const gate = new Promise(resolve => { release = resolve })
  let writes = 0
  const { keeper, store, put } = setup({ write: async () => { if (writes++ === 0) await gate } })
  put('a.sav', 'old')
  const first = keeper.check(true)
  put('a.sav', 'new')
  let done = false
  const flushed = [keeper.flush(), keeper.flush()].map(promise => promise.then(value => { done = true; return value }))
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(done, false)
  assert.equal(writes, 1, '前の書き込みが終わるまで、次を始めない')
  release()
  await first
  assert.deepEqual(await Promise.all(flushed), ['', ''])
  assert.equal(store.get('game:a.sav'), 'new')
  assert.equal(writes, 2)
})

test('進行中の書き込みが失敗しても、終了の前にもう一度書く', async () => {
  let writes = 0
  const { keeper, store, put } = setup({ write: async () => { if (writes++ === 0) throw new Error('busy') } })
  put('a.sav', 'one')
  keeper.check(true).catch(() => {})
  assert.equal(await keeper.flush(), '')
  assert.equal(store.get('game:a.sav'), 'one')
})

test('上限を超えて保存できないものがあれば、終了のたびに伝える', async () => {
  const { keeper, store, log, disk, put } = setup()
  put('big', 'x'.repeat(101))
  put('ok', 'y'.repeat(100))
  put('over', 'z'.repeat(51))
  assert.equal(await keeper.flush(), 'save-too-large')
  assert.equal(await keeper.flush(), 'save-too-large')
  assert.deepEqual([[...store.keys()], log], [['game:ok'], ['save-too-large']])
  disk.delete('big')
  put('over', 'z'.repeat(50)) // ちょうど上限
  assert.equal(await keeper.flush(), '')
  assert.deepEqual([...store.keys()], ['game:ok', 'game:over'])
  for (const name of ['c', 'd', 'e']) put(name, '')
  assert.equal(await keeper.flush(), 'save-too-large', '件数の上限')
  assert.equal(store.size, 4)
})

test('戻せなかったセーブは消さず、上限の計算に含める', async () => {
  const { keeper, store, put } = setup({ saved: [{ path: 'game:refused', data: Buffer.from('r'.repeat(90)), mtime: 1 }] })
  put('a', 'x'.repeat(61))
  assert.equal(await keeper.flush(), 'save-too-large')
  assert.deepEqual([...store.keys()], ['game:refused'])
})
