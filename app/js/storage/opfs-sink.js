// Worker 専用。OPFS への追記を、使える API に合わせて行う。
//
// - FileSystemSyncAccessHandle: Safari 15.2 以降、Chromium。Worker でのみ使える。
// - createWritable: Safari 26 以降、Chromium。WebKitGTK は前者が NotSupportedError になる。
//
// どちらで書いたかは記録し、書いた後に呼び出し側が必ず読み戻して確かめる。
import { NovelError } from '../core/errors.js'
import { crc32 } from '../core/crc32.js'
import { MiB } from '../core/format.js'

const SAMPLE = 64 * 1024
const MAX_SAMPLES = 24

/**
 * WebKit の FileSystemWritableFileStream.write() は、渡した Uint8Array の範囲を無視して
 * 元の ArrayBuffer 全体を書き込む（WebKitGTK 2.52.6 で確認）。バッファの一部だけを指す
 * 配列は、必ず実体を切り出してから渡す。SyncAccessHandle にも同じ扱いをしておく。
 */
const exact = bytes => (bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice())

/**
 * SyncAccessHandle を本当に使えるかを、使い捨てのファイルで確かめる。
 * WebKitGTK では NotSupportedError になった後もそのファイルのロックが残り、続けて同じ
 * ファイルに createWritable を呼ぶと InvalidStateError になる。本番のファイルでは試さない。
 */
async function supportsSyncAccess(dir) {
  const name = 'probe-' + Math.random().toString(36).slice(2)
  try {
    const handle = await dir.getFileHandle(name, { create: true })
    if (typeof handle.createSyncAccessHandle !== 'function') return false
    const access = await handle.createSyncAccessHandle()
    const written = access.write(Uint8Array.of(1), { at: 0 })
    await access.close()
    return written === 1
  } catch (error) {
    if (error.name === 'QuotaExceededError') throw error
    return false
  } finally {
    await dir.removeEntry(name).catch(() => {})
  }
}

async function openSyncAccess(handle) {
  const access = await handle.createSyncAccessHandle()
  await access.truncate(0)
  let at = 0
  return {
    method: 'sync-access-handle',
    async reserve(size) {
      await access.truncate(size) // 足りなければ、展開を始める前に失敗させる
    },
    write(bytes) {
      for (let done = 0; done < bytes.length;) {
        const count = access.write(exact(bytes.subarray(done)), { at })
        if (!(count > 0)) throw new DOMException('書き込みが進みません', 'QuotaExceededError')
        done += count
        at += count
      }
    },
    async close(size) {
      await access.truncate(size)
      await access.flush()
      await access.close()
    },
    abort: () => access.close(),
  }
}

async function openWritableStream(handle) {
  const stream = await handle.createWritable()
  return {
    method: 'writable-stream',
    async reserve() {},
    write: bytes => stream.write(exact(bytes)),
    close: () => stream.close(),
    abort: () => stream.abort(),
  }
}

async function openWriter(dir, name) {
  const sync = await supportsSyncAccess(dir)
  const handle = await dir.getFileHandle(name, { create: true })
  if (sync) return openSyncAccess(handle)
  if (typeof handle.createWritable === 'function') return openWritableStream(handle)
  throw new NovelError('storage', 'opfs-write-unsupported', 'このブラウザは端末内への一時保存に対応していません。', {
    hint: '無圧縮 ZIP64 またはフォルダを使用してください。',
  })
}

export class OpfsSink {
  /** @param {number} expected 書き込む予定の合計。読み戻し検査の間隔を決めるのにも使う。 */
  static async open(dir, name, expected) {
    const sink = new OpfsSink()
    sink.writer = await openWriter(dir, name)
    sink.method = sink.writer.method
    sink.size = 0
    sink.batch = new Uint8Array(MiB)
    sink.fill = 0
    sink.samples = []
    sink.stride = Math.max(MiB, Math.ceil(expected / MAX_SAMPLES / MiB) * MiB)
    try {
      await sink.writer.reserve(expected)
    } catch (error) {
      await sink.abort()
      throw error
    }
    return sink
  }

  async append(bytes) {
    for (let done = 0; done < bytes.length;) {
      const count = Math.min(MiB - this.fill, bytes.length - done)
      this.batch.set(bytes.subarray(done, done + count), this.fill)
      this.fill += count
      done += count
      if (this.fill === MiB) await this.#flush()
    }
  }

  async #flush(last = false) {
    if (!this.fill) return
    const chunk = this.batch.subarray(0, this.fill)
    if (last || this.size % this.stride === 0) {
      const start = Math.max(0, last ? chunk.length - SAMPLE : 0)
      const sample = chunk.subarray(start, start + SAMPLE)
      this.samples.push({ offset: this.size + start, length: sample.length, crc: crc32(sample) })
    }
    await this.writer.write(chunk)
    this.size += this.fill
    this.fill = 0
  }

  /** @returns 読み戻し検査に使う {offset, length, crc} の一覧 */
  async close() {
    await this.#flush(true)
    await this.writer.close(this.size)
    return { size: this.size, method: this.method, samples: this.samples }
  }

  async abort() {
    try {
      await this.writer.abort()
    } catch {
      // すでに閉じている場合は何もしない
    }
  }
}
