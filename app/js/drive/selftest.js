// 実際に使う読み込み経路を、既知のバイト列と、選ばれた実ファイルの両方で確かめる。
import { BLOCK } from './vdrive.js'
import { readBlobSync } from './blob-reader.js'

const same = (a, b) => a.length === b.length && a.every((value, i) => value === b[i])

/** 0x00–0xFF をすべて含み、BOM と同じ先頭、奇数長、ブロック境界またぎを含む固定データ。 */
export function knownPatterns() {
  const all = Uint8Array.from({ length: 256 }, (_, i) => i)
  const long = new Uint8Array(BLOCK + 4099)
  for (let i = 0, x = 0x4e4f; i < long.length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0
    long[i] = x >>> 16
  }
  return [
    ['全バイト値', all],
    ['UTF-16LE の BOM と同じ先頭', Uint8Array.of(0xff, 0xfe, 0x42, 0x30, 0x0d, 0x00)],
    ['UTF-16BE の BOM と同じ先頭', Uint8Array.of(0xfe, 0xff, 0x30, 0x42)],
    ['UTF-8 の BOM と同じ先頭', Uint8Array.of(0xef, 0xbb, 0xbf, 0x80, 0xff)],
    ['ブロック境界をまたぐ長さ', long],
  ]
}

/** @returns {{ok: boolean, reason: string}} */
export function testKnownBytes(read = readBlobSync) {
  for (const [name, bytes] of knownPatterns()) {
    try {
      if (!same(read(new Blob([bytes])), bytes)) return { ok: false, reason: `${name}: 内容が一致しません` }
      // 実際の使い方と同じく、File の途中を slice した範囲も確かめる
      const part = new Blob([Uint8Array.of(1, 2, 3), bytes, Uint8Array.of(4)]).slice(3, 3 + bytes.length)
      if (!same(read(part), bytes)) return { ok: false, reason: `${name}: 途中からの読み込みが一致しません` }
    } catch (error) {
      return { ok: false, reason: `${name}: ${error.message}` }
    }
  }
  return { ok: true, reason: '' }
}

/** 先頭、ブロック境界、2 GiB / 4 GiB / 8 GiB の前後、末尾。 */
export function probeOffsets(size, window = 4096) {
  const centers = [0, BLOCK, 2 ** 31, 2 ** 32, 2 ** 32 + BLOCK, 2 ** 33, size]
  const starts = centers.map(center => Math.max(0, Math.min(size - window, center - window / 2)))
  return [...new Set(starts.filter((start, i) => i === 0 || centers[i] <= size))]
}

/**
 * 同じ範囲を同期読み込みと Blob.arrayBuffer() の別経路で読み、比較する。
 * 大容量ファイルの途中や末尾が、そのブラウザで本当に読めるかを起動前に確かめるためのもの。
 */
export async function crossCheck(blob, read = readBlobSync) {
  const offsets = probeOffsets(blob.size)
  for (const start of offsets) {
    const part = blob.slice(start, Math.min(blob.size, start + 4096))
    let actual
    try {
      actual = read(part)
    } catch (error) {
      // ファイル自体が読めないなら、読み込み経路ではなくファイルの問題として呼び出し元へ伝える
      await part.arrayBuffer()
      return { ok: false, offsets, reason: `位置 ${start}: ${error.message}` }
    }
    if (!same(actual, new Uint8Array(await part.arrayBuffer()))) {
      return { ok: false, offsets, reason: `位置 ${start}: 内容が一致しません` }
    }
  }
  return { ok: true, offsets, reason: '' }
}
