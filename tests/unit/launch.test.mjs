import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guessEncoding } from '../../app/js/archive/names.js'
import { crc32 } from '../../app/js/core/crc32.js'
import { defaultMode, engineSupported } from '../../app/js/launch/engine-support.js'
import { LogBook, redactLine } from '../../app/js/launch/log-book.js'
import { legacyKey, parseArgs, Profile } from '../../app/js/launch/profiles.js'
import { analyzePixels } from '../../app/js/launch/screen-watch.js'
import { crc32 as reference } from 'node:zlib'

const memoryStorage = () => {
  const map = new Map()
  return { getItem: key => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: key => map.delete(key), map }
}

test('起動設定を EXE ごとに記憶し、消せる', async () => {
  const storage = memoryStorage()
  const exes = [{ path: 'a.exe', size: 1 }, { path: 'b.exe', size: 2 }]
  const profile = await Profile.load(exes, storage)
  assert.deepEqual(profile.get('a.exe'), { dir: '@auto', args: '', japanese: true, mode: 'jit' })
  assert.equal(profile.save('a.exe', { dir: 'x', args: '-w\na b', japanese: false, mode: 'interpreter' }), true)
  profile.save('b.exe', { dir: '', args: '' })
  const again = await Profile.load(exes.toReversed(), storage)
  assert.equal(again.last, 'b.exe')
  assert.equal(again.get('a.exe').args, '-w\na b')
  assert.equal(again.get('b.exe').japanese, true, '項目が増えても既定値で補う')
  assert.equal((await Profile.load([{ path: 'a.exe', size: 9 }], storage)).last, '', '別の作品とは混ざらない')
  assert.deepEqual(again.get('__proto__').dir, '@auto')
  again.forget()
  assert.equal(storage.map.size, 0)
})

test('既定の実行方式は、WebKit だけ JIT なし', () => {
  assert.equal(defaultMode('Apple Computer, Inc.'), 'interpreter')
  assert.equal(defaultMode('Google Inc.'), 'jit')
  assert.equal(defaultMode(''), 'jit')
  assert.equal(typeof engineSupported(), 'boolean')
})

test('NOVEL 03 の設定を引き継ぐ', async () => {
  const storage = memoryStorage()
  const exes = [{ path: 'g/a.exe', size: 10 }]
  storage.setItem(legacyKey(exes), JSON.stringify({ last: 'g/a.exe', 'g/a.exe': { dir: 'g', args: 'x' } }))
  const profile = await Profile.load(exes, storage)
  assert.equal(profile.last, 'g/a.exe')
  assert.deepEqual([profile.get('g/a.exe').dir, profile.get('g/a.exe').args], ['g', 'x'])
  profile.save('g/a.exe', { dir: 'g', args: 'y' })
  assert.equal(storage.map.has(legacyKey(exes)), false)
  // 参照版の式をそのまま計算した値と一致すること
  let hash = 0
  for (const ch of 'g/a.exe#10') hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0
  assert.equal(legacyKey(exes), 'novel-v1-' + hash)
})

test('壊れた記憶や、使えない保存領域でも続けられる', async () => {
  const exes = [{ path: 'a.exe', size: 1 }]
  const storage = memoryStorage()
  storage.getItem = () => '{壊れた'
  assert.equal((await Profile.load(exes, storage)).last, '')
  const closed = { getItem() { throw new Error('x') }, setItem() { throw new Error('x') }, removeItem() { throw new Error('x') } }
  const profile = await Profile.load(exes, closed)
  assert.equal(profile.save('a.exe', {}), false)
  profile.forget()
})

test('引数は 1 行に 1 つ', () => {
  assert.deepEqual(parseArgs('a b\r\n\n"c d"\n -x '), ['a b', '"c d"', ' -x '])
  assert.deepEqual(parseArgs(''), [])
})

test('公開用ログに、名前・パス・引数が残らない', () => {
  const log = new LogBook(() => 0)
  const lines = [
    'Launching "/bin/wine" "D:\\ひみつ\\game.exe" "secret arg"',
    'Emulator params:-root,/root,D:\\ひみつ\\game.exe',
    '0024:err:module:import_dll Library secret.dll (which is needed by L"D:\\\\ひみつ\\\\game.exe") not found',
    'wine: failed to open L"D:\\\\ひみつ\\\\game.exe": c0000135',
    'Loaded secret.zip in 3 ms',
    'secret',
  ]
  for (const line of lines) log.engine(line)
  log.event('failed', { stage: 'mount', code: 'unexpected' }, 'ひみつ/secret が開けません')
  const text = log.publicText('UA: x')
  assert.doesNotMatch(text, /secret|ひみつ|D:|game/)
  assert.match(text, /err:module:import_dll …/)
  assert.match(text, /\[failed\] stage=mount code=unexpected/)
  for (const word of ['secret arg', 'ひみつ/secret が開けません']) assert.ok(log.localText().includes(word))
  assert.equal(redactLine('Showing Window'), 'Showing Window')
  assert.equal(redactLine('Showing Window D:\\x'), '［省略 19 文字］')
})

test('ログは件数と長さに上限がある', () => {
  const log = new LogBook(() => 0)
  for (let i = 0; i < 5000; i++) log.engine('x'.repeat(2000) + i)
  assert.ok(log.localText().length < 400 * 520)
  assert.ok(log.publicText().split('\n').length <= 402)
})

test('画面は、背景だけか、何か描かれているかを見分ける', () => {
  const image = (fill, paint = () => null) => {
    const data = new Uint8ClampedArray(200 * 150 * 4)
    for (let i = 0; i < 30000; i++) data.set(paint(i % 200, Math.floor(i / 200)) ?? fill, i * 4)
    return analyzePixels(data).state
  }
  const blue = [58, 110, 165, 255]
  assert.equal(image([0, 0, 0, 0]), 'blank')
  assert.equal(image([0, 0, 0, 255]), 'blank')
  assert.equal(image(blue), 'background')
  assert.equal(image(blue, x => (x % 2 ? [59, 111, 166, 255] : null)), 'background', 'わずかな色むらは背景とみなす')
  assert.equal(image(blue, (x, y) => (x < 5 && y < 5 ? [255, 255, 255, 255] : null)), 'background', 'カーソル程度の点では判定しない')
  assert.equal(image(blue, (x, y) => (x > 80 && x < 120 && y > 60 && y < 80 ? [255, 255, 255, 255] : null)), 'content')
  assert.equal(image([0, 0, 0, 255], (x, y) => (y > 130 ? [200, 200, 200, 255] : null)), 'content')
})

test('ZIP 内の名前の文字コード', () => {
  const utf8 = text => new TextEncoder().encode(text)
  assert.equal(guessEncoding([utf8('abc.txt')]), 'utf-8')
  assert.equal(guessEncoding([utf8('作品/起動.exe'), utf8('a')]), 'utf-8')
  assert.equal(guessEncoding([Uint8Array.of(0x8d, 0xec, 0x95, 0x69)]), 'shift_jis')
  assert.equal(guessEncoding([utf8('作品'), Uint8Array.of(0x8d, 0xec)]), 'shift_jis')
  assert.equal(guessEncoding([Uint8Array.of(0xc3, 0xb1)]), 'shift_jis', '半角カナは UTF-8 としても読めるが Shift_JIS とみなす')
})

test('CRC-32 は分割しても同じ', () => {
  const bytes = Uint8Array.from({ length: 1000 }, (_, i) => i * 7)
  assert.equal(crc32(bytes), reference(bytes))
  assert.equal(crc32(bytes.subarray(300), crc32(bytes.subarray(0, 300))), reference(bytes))
})
