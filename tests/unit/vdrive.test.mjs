import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BLOCK, BlockCache, CowFile, mountFile, NoSpaceError, Source, WriteBudget } from '../../app/js/drive/vdrive.js'
import { crossCheck, knownPatterns, probeOffsets, testKnownBytes } from '../../app/js/drive/selftest.js'

// Blob の代わりに、範囲だけを覚える軽い入れ物を使う。10 TiB でも実体はいらない。
class Range {
  constructor(size, start = 0) { this.size = size; this.start = start }
  slice(from, to) { return new Range(Math.max(0, Math.min(this.size, to) - from), this.start + from) }
}
const byteAt = position => (position % 251) ^ (Math.floor(position / BLOCK) & 255)
const makeReader = log => range => {
  log?.push([range.start, range.size])
  return Uint8Array.from({ length: range.size }, (_, i) => byteAt(range.start + i))
}
const expected = (position, length) => Uint8Array.from({ length }, (_, i) => byteAt(position + i))
const read = (file, position, length) => {
  const out = new Uint8Array(length)
  const count = file.read(out, 0, length, position)
  return out.subarray(0, count)
}

test('4 GiB・10 TiB の位置でも、境界をまたいで正しく読む', () => {
  const cache = new BlockCache({ read: makeReader() })
  const size = 10 * 2 ** 40 + 5
  const file = new CowFile(new Source(new Range(size)), cache, new WriteBudget())
  for (const center of [0, BLOCK, 2 ** 31, 2 ** 32, 2 ** 33, size]) {
    const position = Math.max(0, Math.min(center - 50, size - 100))
    assert.deepEqual(read(file, position, 100), expected(position, 100))
  }
  assert.equal(read(file, size - 3, 100).length, 3, '末尾を越えた分は読まない')
  assert.equal(read(file, size + 10, 100).length, 0)
})

test('キャッシュは上限を守り、順番読みのときだけ先読みする', () => {
  const log = []
  const cache = new BlockCache({ maxBytes: 8 * BLOCK, read: makeReader(log) })
  const file = new CowFile(new Source(new Range(1000 * BLOCK)), cache, new WriteBudget())
  for (let i = 0; i < 40; i++) read(file, i * BLOCK, BLOCK)
  assert.ok(cache.bytes <= 8 * BLOCK)
  assert.ok(log.length < 15, `順番読みは要求をまとめる（${log.length} 回）`)
  assert.ok(Math.max(...log.map(([, size]) => size)) <= 4 * BLOCK)
  log.length = 0
  for (const index of [900, 100, 700, 300, 500]) read(file, index * BLOCK + 10, 10)
  assert.deepEqual(log.map(([, size]) => size), Array(5).fill(BLOCK), '飛び飛びの読み込みでは 1 ブロックだけ')
  log.length = 0
  read(file, 500 * BLOCK, 10)
  assert.equal(log.length, 0, '読んだばかりのブロックは残っている')
})

test('複数のファイルのキャッシュを取り違えない', () => {
  const cache = new BlockCache({ read: range => new Uint8Array(range.size).fill(range.tag) })
  const tagged = tag => ({ size: 100, slice: () => ({ size: 100, tag }) })
  const files = [1, 2].map(tag => new CowFile(new Source(tagged(tag)), cache, new WriteBudget()))
  assert.deepEqual(files.map(file => read(file, 0, 1)[0]), [1, 2])
  assert.deepEqual(files.map(file => read(file, 0, 1)[0]), [1, 2])
})

test('一時的な読み込みの失敗は 1 度だけやり直す', () => {
  let failures = 1
  const good = makeReader()
  const cache = new BlockCache({ read: range => { if (failures-- > 0) throw new Error('x'); return good(range) } })
  const file = new CowFile(new Source(new Range(100)), cache, new WriteBudget())
  assert.deepEqual(read(file, 0, 100), expected(0, 100))
  failures = 2
  assert.throws(() => read(new CowFile(new Source(new Range(100)), cache, new WriteBudget()), 0, 1), /x/)
})

test('書き込みは差分だけを持ち、参照実装と同じ結果になる', () => {
  const size = 300000
  const cache = new BlockCache({ read: makeReader() })
  const budget = new WriteBudget()
  const file = new CowFile(new Source(new Range(size)), cache, budget)
  let model = expected(0, size)
  let seed = 12345
  const random = limit => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed % limit }
  for (let step = 0; step < 400; step++) {
    const position = random(model.length + 70000)
    const length = 1 + random(70000)
    if (step % 13 === 0) {
      const next = new Uint8Array(position)
      next.set(model.subarray(0, position))
      model = next
      file.truncate(position)
    } else if (step % 3 === 0) {
      const bytes = Uint8Array.from({ length }, () => random(256))
      if (position + length > model.length) {
        const next = new Uint8Array(position + length)
        next.set(model)
        model = next
      }
      model.set(bytes, position)
      assert.equal(file.write(bytes, 0, length, position), length)
    } else {
      assert.deepEqual(read(file, position, length), model.slice(position, position + length), `手順 ${step}`)
    }
    assert.equal(file.size, model.length)
    assert.equal(budget.used, file.dirty.size * 65536)
  }
})

test('書き込みの上限に達したら、壊さずに空き容量なしとして扱う', () => {
  const cache = new BlockCache({ read: makeReader() })
  const file = new CowFile(new Source(new Range(1000000)), cache, new WriteBudget(2 * 65536))
  assert.equal(file.write(new Uint8Array(200000).fill(9), 0, 200000, 0), 131072, '書けた分だけを返す')
  assert.throws(() => file.write(new Uint8Array(1), 0, 1, 500000), NoSpaceError)
  assert.deepEqual(read(file, 500000, 10), expected(500000, 10))
  file.truncate(0)
  assert.equal(file.write(new Uint8Array(1), 0, 1, 500000), 1, '切り詰めると上限が戻る')
})

test('MEMFS のノードとして振る舞う', () => {
  const node = { node_ops: { getattr: () => {}, setattr(target, attr) { Object.assign(target, attr) } }, stream_ops: { llseek() {}, read() {}, write() {} } }
  const FS = { ErrnoError: class extends Error { constructor(errno) { super(); this.errno = errno } }, create: () => node }
  const errors = []
  let broken = false
  const good = makeReader()
  const cache = new BlockCache({ read: range => { if (broken) throw new Error('消えた'); return good(range) } })
  const size = 2 ** 32 + 100
  mountFile(FS, '/d/a', new Source(new Range(size)), { cache, budget: new WriteBudget(65536), mtime: 5, onError: (kind, error) => errors.push([kind, error.message]) })
  assert.equal(node.usedBytes, size)
  assert.equal(node.mtime, 5)
  const heap = new Int8Array(new ArrayBuffer(64), 8, 32) // Boxedwine は HEAP8 を渡してくる
  assert.equal(node.stream_ops.read(null, heap, 4, 10, 2 ** 32), 10)
  assert.deepEqual(new Uint8Array(heap.buffer, 12, 10), expected(2 ** 32, 10))
  assert.equal(node.stream_ops.write(null, Int8Array.of(-1, -2), 0, 2, size), 2)
  assert.equal(node.usedBytes, size + 2)
  node.node_ops.setattr(node, { size: 3, mode: 7 })
  assert.deepEqual([node.usedBytes, node.mode, 'size' in node], [3, 7, false])
  broken = true
  assert.throws(() => node.stream_ops.read(null, heap, 0, 3, 0), error => error.errno === 29)
  broken = false
  node.stream_ops.write(null, Int8Array.of(1), 0, 1, 0)
  assert.throws(() => node.stream_ops.write(null, Int8Array.of(1), 0, 1, 10 * 65536), error => error.errno === 51)
  assert.deepEqual(errors.map(([kind]) => kind), ['io', 'space'])
  assert.throws(() => node.stream_ops.mmap(), error => error.errno === 43)
})

test('自己診断は、壊れた読み込みを見逃さない', async () => {
  // Blob を同期で読めない Node では、内容を控えた Blob で代用する
  const OriginalBlob = globalThis.Blob
  class TestBlob {
    constructor(parts) { this.bytes = Uint8Array.from(parts.flatMap(part => [...part])); this.size = this.bytes.length }
    slice(from, to) { return new TestBlob([this.bytes.subarray(from, to)]) }
    async arrayBuffer() { return this.bytes.slice().buffer }
  }
  globalThis.Blob = TestBlob
  try {
    const good = blob => blob.bytes.slice()
    assert.deepEqual(testKnownBytes(good), { ok: true, reason: '' })
    // BOM を見て文字コードを変える、NOVEL 03 と同じ壊れ方
    const bom = blob => (blob.bytes[0] === 0xff && blob.bytes[1] === 0xfe ? blob.bytes.slice(0, blob.size / 2) : good(blob))
    assert.match(testKnownBytes(bom).reason, /UTF-16LE の BOM/)
    assert.match(testKnownBytes(blob => good(blob).map(byte => byte & 127)).reason, /全バイト値/)
    const file = new TestBlob([Uint8Array.from({ length: 10000 }, (_, i) => i % 199)])
    assert.equal((await crossCheck(file, good)).ok, true)
    assert.match((await crossCheck(file, blob => good(blob).reverse())).reason, /一致しません/)
  } finally {
    globalThis.Blob = OriginalBlob
  }
  assert.deepEqual(knownPatterns()[0][1].length, 256)
})

test('診断する位置は、2 / 4 / 8 GiB の前後と末尾を含み、範囲を越えない', () => {
  const size = 11 * 2 ** 30
  const offsets = probeOffsets(size)
  for (const center of [2 ** 31, 2 ** 32, 2 ** 33]) assert.ok(offsets.some(start => start < center && start + 4096 > center))
  assert.equal(Math.max(...offsets), size - 4096)
  assert.deepEqual(probeOffsets(10), [0])
  for (const small of [1, 5000, BLOCK, 2 ** 31 + 1]) assert.ok(probeOffsets(small).every(start => start >= 0 && start < small))
})

test('連続ヒットで LRU を組み替えず、別ブロックの読み込み後は新しい順を維持する', () => {
  const cache = new BlockCache({ maxBytes: 2 * BLOCK, read: b => new Uint8Array(b.size) })
  const file = new CowFile(new Source(new Range(6 * BLOCK)), cache, new WriteBudget())
  for (const n of [0, 2, 0, 0, 4, 0]) read(file, n * BLOCK, 1)
  assert.equal(cache.stats.requests, 3)
  read(file, 2 * BLOCK, 1)
  assert.equal(cache.stats.requests, 4)
})
