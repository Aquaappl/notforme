// ZIP の目次を読み、各ファイルのデータ位置を確定する。展開はしない。
import {
  BlobReader,
  ERR_CENTRAL_DIRECTORY_NOT_FOUND,
  ERR_EOCDR_LOCATOR_ZIP64_NOT_FOUND,
  ERR_EOCDR_NOT_FOUND,
  ERR_SPLIT_ZIP_FILE,
  ZipReader,
} from '../../vendor/zip.js'
import { NovelError } from '../core/errors.js'
import { KiB, MiB } from '../core/format.js'
import { assertFileCount, checkCollisions, isIgnored, normalizePath } from '../files/paths.js'
import { guessEncoding } from './names.js'

const STORED = 0
const DEFLATE = 8
const LOCAL_HEADER = 30
const MAX_SINGLE_READ = 64 * MiB
const METHODS = { 1: 'Shrink', 6: 'Implode', 9: 'Deflate64', 12: 'bzip2', 14: 'LZMA', 93: 'Zstandard', 95: 'XZ', 98: 'PPMd', 99: 'AES 暗号化' }

const broken = (code, message) => new NovelError('directory', code, message, {
  hint: 'ダウンロードが途中で切れている可能性があります。ZIP を取得し直すか、展開済みのフォルダを選択してください。',
})

// 壊れた目次は巨大な長さを指すことがある。zip.js は目次を一括で読むため、上限を設ける。
class GuardedReader extends BlobReader {
  async readUint8Array(offset, length) {
    if (!(offset >= 0) || !(length >= 0) || length > MAX_SINGLE_READ) {
      throw broken('bad-directory', 'ZIP の目次が壊れているか、大きすぎます。')
    }
    return super.readUint8Array(offset, length)
  }
}

function translate(error) {
  if (error instanceof NovelError) return error
  switch (error?.message) {
    case ERR_EOCDR_NOT_FOUND:
      return broken('no-directory', 'ZIP の終端が見つかりません。ZIP ではないか、途中で切れています。')
    case ERR_SPLIT_ZIP_FILE:
      return new NovelError('directory', 'split-zip', '分割 ZIP には対応していません。', {
        hint: '結合してから選び直すか、展開済みのフォルダを選択してください。',
      })
    case ERR_CENTRAL_DIRECTORY_NOT_FOUND:
    case ERR_EOCDR_LOCATOR_ZIP64_NOT_FOUND:
      return broken('bad-directory', 'ZIP の目次が壊れています。')
  }
  if (error?.name === 'NotReadableError' || error?.name === 'AbortError') return error
  return broken('bad-directory', `ZIP の目次を読めません（${error?.message || error}）。`)
}

/** 近い位置のヘッダーをまとめて読む。10 万ファイルでも 1 件ずつ I/O しないための小さな窓。 */
class HeaderWindow {
  constructor(file) {
    this.file = file
    this.start = 0
    this.bytes = new Uint8Array(0)
  }

  async read(offset, length) {
    if (offset < this.start || offset + length > this.start + this.bytes.length) {
      this.start = offset
      this.bytes = new Uint8Array(await this.file.slice(offset, offset + 256 * KiB).arrayBuffer())
    }
    const inner = offset - this.start
    return this.bytes.subarray(inner, inner + length)
  }
}

/**
 * @returns {Promise<{items: object[], encoding: string, caseConflicts: number, deflatedBytes: number, storedBytes: number}>}
 */
export async function readDirectory(file, { signal, onProgress = () => {} } = {}) {
  const reader = new ZipReader(new GuardedReader(file))
  const raw = []
  try {
    for await (const entry of reader.getEntriesGenerator({ filenameEncoding: 'utf-8' })) {
      signal?.throwIfAborted()
      assertFileCount(raw.length, 'directory')
      raw.push(entry)
      if (raw.length % 2000 === 0) onProgress({ stage: 'directory', done: raw.length })
    }
  } catch (error) {
    throw translate(error)
  }

  // Info-ZIP の Unicode 名フィールドがあれば、zip.js が検証してから filename に入れている。
  const undecided = entry => !entry.filenameUTF8 && !entry.extraFieldUnicodePath?.valid
  const encoding = guessEncoding(raw.filter(undecided).map(entry => entry.rawFilename))
  const decoder = new TextDecoder(encoding)

  const items = []
  let deflatedBytes = 0
  let storedBytes = 0
  for (const entry of raw) {
    const name = undecided(entry) ? decoder.decode(entry.rawFilename) : entry.filename
    if (entry.directory || isIgnored(name.replaceAll('\\', '/'))) continue
    const path = normalizePath(name, 'directory')
    if (entry.encrypted) {
      throw new NovelError('directory', 'encrypted', '暗号化（パスワード付き）ZIP には対応していません。', {
        hint: 'お使いの端末で展開してから、フォルダを選択してください。',
      })
    }
    const method = entry.compressionMethod
    if (method !== STORED && method !== DEFLATE) {
      throw new NovelError('directory', 'unsupported-method', `未対応の圧縮形式です（${METHODS[method] || '方式 ' + method}）。`, {
        hint: '無圧縮または Deflate で作り直すか、展開済みのフォルダを選択してください。',
      })
    }
    const { offset, compressedSize, uncompressedSize } = entry
    if (![offset, compressedSize, uncompressedSize].every(value => Number.isSafeInteger(value) && value >= 0)) {
      throw broken('bad-size', 'ZIP 内のファイルサイズが不正です。')
    }
    if (method === STORED && compressedSize !== uncompressedSize) throw broken('bad-size', 'ZIP 内のファイルサイズが矛盾しています。')
    if (method === DEFLATE) deflatedBytes += uncompressedSize
    else storedBytes += uncompressedSize
    items.push({ path, method, offset, compressedSize, size: uncompressedSize, mtime: entry.lastModDate?.getTime?.() || 0, entry })
  }
  if (!Number.isSafeInteger(deflatedBytes + storedBytes)) throw broken('bad-size', 'ZIP 内のファイルサイズが不正です。')
  const { caseConflicts } = checkCollisions(items.map(item => item.path), 'directory')

  // 目次の位置だけを信用せず、実際のヘッダーからデータ位置を求め、範囲の重なりも拒否する。
  items.sort((a, b) => a.offset - b.offset)
  const headers = new HeaderWindow(file)
  for (let i = 0; i < items.length; i++) {
    if (i % 500 === 0) {
      signal?.throwIfAborted()
      onProgress({ stage: 'directory', done: i, total: items.length })
    }
    const item = items[i]
    const bytes = await headers.read(item.offset, LOCAL_HEADER)
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (header.byteLength !== LOCAL_HEADER || header.getUint32(0, true) !== 0x04034b50) {
      throw broken('bad-local-header', 'ZIP 内のファイルの先頭が見つかりません。')
    }
    item.dataStart = item.offset + LOCAL_HEADER + header.getUint16(26, true) + header.getUint16(28, true)
    const end = item.dataStart + item.compressedSize
    if (end > file.size || (i + 1 < items.length && end > items[i + 1].offset)) {
      throw broken('truncated', 'ZIP が途中で切れているか、ファイルの範囲が重なっています。')
    }
  }
  return { items, encoding, caseConflicts, deflatedBytes, storedBytes }
}
