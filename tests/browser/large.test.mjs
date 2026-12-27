// 合計 10 GiB 以上のデータ。フォルダと無圧縮 ZIP64 を、JS の仮想ドライブ層と、
// Wine の中の ReadFile の両方で読み、既知の値と比較する。
//
// 既定は疎ファイル（検査位置にだけ印を書いたもの）。NOVEL_DENSE=1 で、全体が乱数の実データになる
// （空きディスクが約 11 GiB 必要）。
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { crc32 } from 'node:zlib'
import { BROWSER, openPlayer, pickAndRead } from '../support/browser.mjs'
import { dense, GiB, MiB, probeExe, probeRanges, remove, sparse, tempDir, writeBigFile, writeTree, writeZip } from '../support/fixtures.mjs'
import { driveSnapshot, probe, publicLog, quit } from '../support/guest.mjs'

const DENSE = process.env.NOVEL_DENSE === '1'
const content = (size, seed) => (DENSE ? dense(seed) : sparse(size))
const hex = value => value.toString(16).padStart(8, '0')

// 単一ファイルで 8 GiB を超えるものと、合計で 10 GiB を超えるための 2 つ目
const FIRST = { name: 'データ/本編.xp3', size: 8 * GiB + 300 * MiB + 123 }
const SECOND = { name: 'データ/音声.xp3', size: 2 * GiB + 77 }
FIRST.content = content(FIRST.size, 1)
SECOND.content = content(SECOND.size, 2)

let player, page, dir
before(async () => {
  dir = tempDir('large')
  player = await openPlayer()
  page = player.page
})
after(async () => {
  await player?.close()
  if (dir) remove(dir)
})
afterEach(() => page.eval(() => {
  if (!document.querySelector('#stage').hidden) document.querySelector('#quit').click()
}))

/** 検査位置の一覧を Wine の中から読み、CRC を比較する。 */
async function verifyInGuest(prefix, exe) {
  const targets = [FIRST, SECOND].flatMap(file => probeRanges(file.size).map(range => ({ file, ...range })))
  const args = targets.flatMap(({ file, offset, length }) => ['read', 'D:\\' + (prefix + file.name).replaceAll('/', '\\'), offset, length])
  const lines = (await probe(page, args, { exe })).filter(line => line.startsWith('read'))
  assert.equal(lines.length, targets.length)
  targets.forEach(({ file, offset, length }, i) => {
    assert.equal(lines[i], `read offset=${offset} size=${file.size} count=${length} crc=${hex(crc32(file.content.expect(offset, length)))}`)
  })
  return targets.length
}

/** 画面が持つ Blob を、実行時と同じ BlockCache で読む。順番読みと飛び飛びの読み込みを混ぜる。 */
async function verifyInPage(getFiles, prefix) {
  const targets = [FIRST, SECOND].flatMap(file => probeRanges(file.size, 600001).map(range => ({ path: prefix + file.name, file, ...range })))
  // ページの CSP は eval を禁じているので、関数は文字列の段階で組み合わせる
  const check = async list => {
    const { BlockCache, CowFile, Source, WriteBudget } = await import(window.novelBase + 'js/drive/vdrive.js')
    const { crc32 } = await import(window.novelBase + 'js/core/crc32.js')
    const files = await getFiles()
    const cache = new BlockCache({ maxBytes: 4 * 1048576 })
    const open = new Map()
    const read = ({ path, offset, length }) => {
      if (!open.has(path)) open.set(path, new CowFile(new Source(files.find(file => file.path === path).blob), cache, new WriteBudget()))
      const out = new Uint8Array(length)
      let crc = 0
      // ゲームに多い、小さく不揃いな単位で続けて読む
      for (let done = 0; done < length;) {
        const count = open.get(path).read(out, 0, Math.min(65536 - 7, length - done), offset + done)
        crc = crc32(out.subarray(0, count), crc)
        done += count
      }
      return crc
    }
    const forward = list.map(read)
    const backward = list.toReversed().map(read).toReversed()
    return { forward, backward, limit: cache.bytes <= cache.maxBytes, requests: cache.stats.requests }
  }
  const results = await page.eval(`list => { const getFiles = ${getFiles}; return (${check})(list) }`, targets.map(({ path, offset, length }) => ({ path, offset, length })))
  targets.forEach(({ file, offset, length }, i) => {
    const expected = crc32(file.content.expect(offset, length))
    assert.equal(results.forward[i], expected, `${file.name} ${offset}（前から）`)
    assert.equal(results.backward[i], expected, `${file.name} ${offset}（後ろから）`)
  })
  assert.ok(results.limit, 'キャッシュが上限を超えない')
}

test(`合計 10 GiB 以上のフォルダ（${DENSE ? '実データ' : '疎ファイル'}）`, async t => {
  const root = writeTree(join(dir, '作品'), { 'game.exe': probeExe(), 'zz/末尾.exe': probeExe() })
  for (const file of [FIRST, SECOND]) writeBigFile(join(root, file.name), file.content, file.size)
  const started = Date.now()
  const ui = await pickAndRead(page, 'folder', root)
  t.diagnostic(`${BROWSER}: 選択から確認まで ${Date.now() - started} ms、${ui.size}`)
  assert.equal(ui.kind, 'ok', ui.message)
  assert.match(ui.size, /10\.\d+ GiB/)
  assert.deepEqual(ui.exes.map(exe => exe.path), ['game.exe', 'zz/末尾.exe'])
  await verifyInPage(() => [...document.querySelector('#folderInput').files].map(file => ({ path: file.webkitRelativePath.split('/').slice(1).join('/').normalize('NFC'), blob: file })), '')
  const count = await verifyInGuest('', 'zz/末尾.exe')
  const snapshot = await driveSnapshot(page)
  assert.ok(snapshot.cacheBytes <= snapshot.cacheLimit)
  t.diagnostic(`Wine の中から ${count} か所を照合。読み込み要求 ${snapshot.requests} 回・${(snapshot.bytes / MiB).toFixed(0)} MiB、キャッシュ ${(snapshot.cacheBytes / MiB).toFixed(1)} MiB`)
  await quit(page)
  remove(root)
})

test(`合計 10 GiB 以上の無圧縮 ZIP64（${DENSE ? '実データ' : '疎ファイル'}）`, async t => {
  const path = join(dir, '作品.zip')
  const zip = writeZip(path, [
    { name: 'ゲーム/readme.txt', data: Buffer.from('x'.repeat(5000)), method: 8, flags: 0x800 },
    ...[FIRST, SECOND].map(({ name, content, size }) => ({ name: 'ゲーム/' + name, data: { content, size }, flags: 0x800 })),
    { name: 'ゲーム/末尾.exe', data: probeExe(), flags: 0x800 },
    { name: 'ゲーム/末尾64.exe', data: Buffer.alloc(0), flags: 0x800 },
  ])
  assert.ok(zip.size > 10 * GiB && zip.entries.at(-2).offset > 10 * GiB, 'EXE が 10 GiB より後ろにある')
  const started = Date.now()
  const ui = await pickAndRead(page, 'zip', path)
  t.diagnostic(`${BROWSER}: 選択から確認まで ${Date.now() - started} ms、${ui.size}`)
  assert.equal(ui.selected, 'ゲーム/末尾.exe', '末尾側の EXE を認識する')
  assert.doesNotMatch(ui.size, /一時領域/, '無圧縮の項目は端末へ複製しない')
  await verifyInPage(async () => {
    const { openZip } = await import(window.novelBase + 'js/archive/zip-open.js')
    return (await openZip(document.querySelector('#zipInput').files[0], { signal: new AbortController().signal })).files
  }, 'ゲーム/')
  const count = await verifyInGuest('ゲーム/')
  t.diagnostic(`Wine の中から ${count} か所を照合`)
  assert.match(await publicLog(page), /\[selftest\] ok=true/)
  await quit(page)
  remove(path)
})
