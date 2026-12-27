// 自作データを標準の XP3 にまとめる。動作テスト用の配信データと、試験用のデータに使う。
import { deflateSync } from 'node:zlib'
import { adler32 } from '../app/js/krkr/xp3.js'

const u16 = value => { const b = Buffer.alloc(2); b.writeUInt16LE(value); return b }
const u32 = value => { const b = Buffer.alloc(4); b.writeUInt32LE(value >>> 0); return b }
const u64 = value => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b }
const chunk = (name, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from(name, 'latin1'), u64(body.length), body]) }

export const SIGNATURE = Buffer.from([0x58, 0x50, 0x33, 0x0d, 0x0a, 0x20, 0x0a, 0x1a, 0x8b, 0x67, 0x01])

/**
 * @param {Record<string, Buffer | string>} files
 * @param {{packIndex?: boolean, packFiles?: boolean, base?: number, transform?: (data: Buffer) => Buffer, adler?: boolean}} [options]
 *   transform は、独自の保護が掛かったアーカイブを再現するための、格納前の加工
 * @returns {{header: Buffer, body: Buffer, index: Buffer}} base（目次の前に空ける大きさ）を使うと、疎ファイルにできる
 */
export function packParts(files, { packIndex = true, packFiles = true, base = 0, transform = data => data, adler = true } = {}) {
  let offset = SIGNATURE.length + 8 + base
  const bodies = []
  const entries = Object.entries(files).map(([name, content]) => {
    const plain = Buffer.from(content)
    const data = transform(plain)
    const packed = packFiles && !/\.(png|ogg|wav)$/.test(name)
    const stored = packed ? deflateSync(data) : data
    const entry = chunk('File',
      chunk('info', u32(0), u64(plain.length), u64(stored.length), u16(name.length), Buffer.from(name, 'utf16le')),
      chunk('segm', u32(packed ? 1 : 0), u64(offset), u64(plain.length), u64(stored.length)),
      ...(adler ? [chunk('adlr', u32(adler32(plain)))] : []))
    bodies.push(stored)
    offset += stored.length
    return entry
  })
  const raw = Buffer.concat(entries)
  const packed = deflateSync(raw)
  const index = packIndex ? Buffer.concat([Buffer.of(1), u64(packed.length), u64(raw.length), packed]) : Buffer.concat([Buffer.of(0), u64(raw.length), raw])
  return { header: Buffer.concat([SIGNATURE, u64(offset)]), body: Buffer.concat(bodies), index }
}

export function packXp3(files, options) {
  const { header, body, index } = packParts(files, options)
  return Buffer.concat([header, Buffer.alloc(options?.base ?? 0), body, index])
}
