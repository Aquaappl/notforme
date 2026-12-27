// XP3 の診断。拡張子ではなく中身で判断し、保護や未対応を「動く」と言わない。
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { BUILTIN_PLUGINS, diagnose, extract, readIndex } from '../../app/js/krkr/xp3.js'
import { inspectFiles } from '../../app/js/files/inspect.js'
import { LogBook } from '../../app/js/launch/log-book.js'
import { demoFiles } from '../../scripts/krkr-demo.mjs'
import { packXp3, SIGNATURE } from '../../scripts/xp3-pack.mjs'

const file = (path, data) => ({ path, blob: new Blob([data]) })
const check = async (...files) => diagnose(files)
const script = 'Plugins.link("KAGParser.dll");\nSystem.inform("");'

test('標準の XP3 を読み、日本語名と中身を取り出す', async () => {
  for (const options of [{}, { packIndex: false }, { packFiles: false }]) {
    const blob = new Blob([packXp3({ 'startup.tjs': script, '背景/夕焼け.txt': 'あ'.repeat(5000) }, options)])
    const index = await readIndex(blob)
    assert.deepEqual(index.map(item => item.path), ['startup.tjs', '背景/夕焼け.txt'])
    assert.equal(new TextDecoder().decode(await extract(blob, index[1])), 'あ'.repeat(5000))
  }
})

test('目次の位置を後ろへつなぐ形式（吉里吉里 2.30 以降）も読む', async () => {
  const plain = packXp3({ 'startup.tjs': script }, { base: 21 })
  const at = plain.readBigUInt64LE(11)
  plain.writeBigUInt64LE(0x17n, 11)
  plain.writeUInt32LE(1, 19)
  plain[0x17] = 0x80
  plain.writeBigUInt64LE(0n, 0x18)
  plain.writeBigUInt64LE(at, 0x20)
  assert.equal((await readIndex(new Blob([plain])))[0].path, 'startup.tjs')
})

test('診断: 動かせそうなもの', async () => {
  const demo = await check(file('data.xp3', packXp3(demoFiles())))
  assert.deepEqual([demo.verdict, demo.project, demo.archives, demo.plugins], ['ready', 'data.xp3', 1, []])
  const loose = await check(file('作品/data/startup.tjs', script), file('作品/data/a.ks', ''))
  assert.deepEqual([loose.verdict, loose.project], ['ready', '作品/data/'])
  const split = await check(file('g/voice.xp3', packXp3({ 'a.ogg': 'x' })), file('g/data.xp3', packXp3({ 'startup.tjs': script })))
  assert.deepEqual([split.verdict, split.project, split.archives], ['ready', 'g/data.xp3', 2])
})

test('診断: 動かせないもの、確かめられないもの', async () => {
  assert.equal(await check(file('game.exe', 'MZ'), file('data.bin', 'x')), null)
  const verdict = async data => (await check(file('data.xp3', data))).verdict
  assert.equal(await verdict('XP3 ではない内容をここに書いておく'), 'broken')
  assert.equal(await verdict(Buffer.concat([SIGNATURE, Buffer.alloc(20, 0xff)])), 'broken')
  assert.equal(await verdict(packXp3({ 'startup.tjs': script }).subarray(0, 60)), 'broken')
  assert.equal(await verdict(packXp3({ 'image.png': 'x' })), 'no-startup')
  // 名前や目次は標準のまま、中身だけを加工したもの。解除は試みない
  assert.equal(await verdict(packXp3({ 'startup.tjs': script }, { transform: data => data.map(byte => byte ^ 0x5a) })), 'protected')
  assert.equal(await verdict(packXp3({ 'startup.tjs': script }, { adler: false })), 'broken')
})

/** 一括で読んだ量を数える Blob。 */
class Counted extends Blob {
  static read = 0
  slice(...range) {
    const part = super.slice(...range)
    part.arrayBuffer = () => {
      Counted.read += part.size
      return Blob.prototype.arrayBuffer.call(part)
    }
    return part
  }
}

test('大きさの食い違う無圧縮の中身は、読み込む前に断る', async () => {
  const data = packXp3({ 'startup.tjs': script }, { packIndex: false, packFiles: false })
  const huge = 32 * 1048576
  const segment = data.lastIndexOf('segm') + 12
  assert.equal(data.readBigUInt64LE(segment + 12), data.readBigUInt64LE(segment + 20))
  data.writeBigUInt64LE(BigInt(huge), segment + 20) // 格納した大きさだけを大きくする
  const blob = new Counted([data, new Uint8Array(huge)])
  const [entry] = await readIndex(blob)
  Counted.read = 0
  await assert.rejects(extract(blob, entry), { code: 'xp3-range' })
  assert.equal(Counted.read, 0, '1 バイトも読まない')

  assert.equal((await diagnose([{ path: 'data.xp3', blob }])).verdict, 'broken')
  assert.ok(Counted.read < 10000, `診断で読んだ量 ${Counted.read}`)

  // 小さいほうへ食い違う場合も同じ
  data.writeBigUInt64LE(1n, segment + 20)
  const small = new Blob([data])
  await assert.rejects(extract(small, (await readIndex(small))[0]), { code: 'xp3-range' })
})

test('診断: 起動スクリプトだけが標準で、残りが保護された作品を見分ける', async () => {
  const names = Array.from({ length: 30 }, (_, i) => `data${i}.bin`)
  const files = Object.fromEntries([['startup.tjs', script], ...names.map(name => [name, name.repeat(50)])])
  let count = 0
  const lock = data => (count++ === 0 ? data : data.map(byte => byte ^ 0x5a)) // 先頭の startup.tjs はそのまま
  assert.equal((await check(file('data.xp3', packXp3(files, { transform: lock })))).verdict, 'protected')
  assert.equal((await check(file('data.xp3', packXp3(files)))).verdict, 'ready')
  // 本体は標準でも、別のアーカイブが保護されていれば同じ
  const other = packXp3({ 'a.bin': 'a'.repeat(99), 'b.bin': 'b'.repeat(99) }, { transform: data => data.map(byte => byte ^ 1) })
  assert.equal((await check(file('data.xp3', packXp3(files)), file('voice.xp3', other))).verdict, 'protected')
  // 1 つだけ壊れているものは、保護とは言わない
  count = 0
  const damaged = data => (count++ === 5 ? data.map(byte => byte ^ 1) : data)
  assert.equal((await check(file('data.xp3', packXp3(files, { transform: damaged })))).verdict, 'ready')
})

/** 中身の読み取りだけが失敗する Blob。目次は fail が真を返さない限り読める。 */
class Failing extends Blob {
  constructor(parts, fail) {
    super(parts)
    this.fail = fail
  }
  slice(start, end) {
    const part = super.slice(start, end)
    if (!this.fail(start, end)) return part
    const error = new DOMException('gone', 'NotReadableError')
    part.arrayBuffer = () => Promise.reject(error)
    part.stream = () => new ReadableStream({ start: controller => controller.error(error) })
    return part
  }
}

test('診断: 読み取りの失敗・チェックサムの欠落・1 件だけの不一致を、保護と断定しない', async () => {
  const main = file('data.xp3', packXp3({ 'startup.tjs': script, 'a.bin': 'a'.repeat(99) }))
  const single = { 'voice.bin': 'v'.repeat(99) }
  for (const packFiles of [true, false]) { // 圧縮の有無で、読み取りの経路が違う
    const data = packXp3(single, { packFiles })
    const [entry] = await readIndex(new Blob([data]))
    const blob = new Failing([data], start => start === entry.segments[0].start)
    await assert.rejects(extract(blob, entry), { code: 'xp3-unreadable' })
    const found = await check(main, { path: 'voice.xp3', blob })
    assert.deepEqual([found.verdict, found.unverified], ['ready', 1], '別のアーカイブの読み取り失敗で、起動を禁止しない')
  }
  const missing = await check(main, file('voice.xp3', packXp3(single, { adler: false })))
  assert.deepEqual([missing.verdict, missing.unverified], ['ready', 1], 'チェックサムの欠落')
  const flip = data => data.map(byte => byte ^ 1)
  const one = await check(main, file('voice.xp3', packXp3(single, { transform: flip })))
  assert.deepEqual([one.verdict, one.unverified], ['ready', 1], '1 件だけの不一致')
  const two = await check(main, file('a.xp3', packXp3(single, { transform: flip })), file('b.xp3', packXp3(single, { transform: flip })), file('c.xp3', packXp3(single, { transform: flip })))
  assert.equal(two.verdict, 'protected', 'アーカイブをまたいだ不一致')
  const big = await check(main, file('movie.xp3', packXp3({ 'big.bin': Buffer.alloc(1048577) })))
  assert.deepEqual([big.verdict, big.unverified], ['ready', 1], '確かめられる大きさのものがない')
  const good = await check(main, file('voice.xp3', packXp3(single)))
  assert.deepEqual([good.verdict, good.unverified], ['ready', 0])
})

test('診断: 起動スクリプトや目次を読み取れないときは、保護とも破損とも言わない', async () => {
  const data = packXp3({ 'startup.tjs': script })
  const [entry] = await readIndex(new Blob([data]))
  const body = await diagnose([{ path: 'data.xp3', blob: new Failing([data], start => start === entry.segments[0].start) }])
  assert.equal(body.verdict, 'unreadable')
  const index = await diagnose([{ path: 'data.xp3', blob: new Failing([data], () => true) }])
  assert.equal(index.verdict, 'unreadable')
  const side = await check(file('data.xp3', data), { path: 'voice.xp3', blob: new Failing([data], () => true) })
  assert.deepEqual([side.verdict, side.unverified], ['ready', 1])
})

test('診断: 未対応のプラグインを、文字コードによらず見つける', async () => {
  const text = 'Plugins.link("KAGParser.dll"); Plugins.link("extrans.dll");\nPlugins . link( \'plugin/Layer Ex.dll\' );'
  const wide = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
  for (const data of [text, wide]) {
    const found = await check(file('data.xp3', packXp3({ 'startup.tjs': 'x', 'system/Init.tjs': data })))
    assert.deepEqual([found.verdict, found.plugins], ['needs-plugins', ['extrans.dll', 'layer ex.dll']])
  }
  const compiled = await check(file('data.xp3', packXp3({ 'startup.tjs': 'x', 'a.tjs': Buffer.from('TJS2100\0') })))
  assert.deepEqual([compiled.verdict, compiled.unread], ['ready', 1])
})

test('組み込み済みとして扱うプラグインは、エンジン側の一覧と同じ', () => {
  const source = readFileSync(new URL('../../krkr/src/novel_web.cpp', import.meta.url), 'utf8')
  for (const name of BUILTIN_PLUGINS) assert.ok(source.includes(name), name)
})

test('EXE がなくても、吉里吉里のデータがあれば選択を受け付ける', async () => {
  assert.deepEqual((await inspectFiles([file('data.xp3', 'x')])).exes, [])
  await assert.rejects(inspectFiles([file('data.bin', 'x')]), { code: 'no-exe' })
})

test('エンジンの出力は、Wine の書式に似ていても公開用ログに載せない', () => {
  const log = new LogBook()
  log.engine('err:秘密:himitsu', 'krkr')
  log.engine('Starting ...', 'krkr')
  assert.match(log.localText(), /err:秘密:himitsu/)
  assert.doesNotMatch(log.publicText(), /himitsu|秘密|Starting/)
  assert.match(log.publicText(), /吉里吉里エンジンの実行 ［省略 \d+ 文字］/)
})
