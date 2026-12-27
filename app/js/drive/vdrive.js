import { KiB, MiB } from '../core/format.js'
import { readBlobSync } from './blob-reader.js'

export const BLOCK = 256 * KiB
const MAX_RUN = 4 // 連続読みでまとめて取る最大ブロック数（1 MiB）
const WRITE_BLOCK = 64 * KiB

// Emscripten の ErrnoError に渡す WASI の番号
const EIO = 29
const ENODEV = 43
const ENOSPC = 51

/** 読み取り元。bytes があるときだけメモリ上の写しを使う（自己診断に失敗した端末向けの代替）。 */
export class Source {
  static #next = 1

  constructor(blob, bytes = null) {
    this.id = Source.#next++
    this.blob = blob
    this.bytes = bytes
    this.size = bytes ? bytes.length : blob.size
    this.expected = -1 // 直前の読み込みの次のブロック
    this.run = 1
  }
}

/** 全ファイルで共有する、容量に上限のある LRU キャッシュ。 */
export class BlockCache {
  /** @param {{maxBytes?: number, read?: (blob: Blob) => Uint8Array}} [options] */
  constructor({ maxBytes = 24 * MiB, read = readBlobSync } = {}) {
    this.maxBytes = maxBytes
    this.readRange = read
    this.blocks = new Map()
    this.newest = null
    this.bytes = 0
    this.stats = { requests: 0, bytes: 0, hits: 0, retries: 0 }
  }

  // ブロック番号は 2^32 未満（256 KiB 単位で 1 PiB 未満）なので、安全な整数に収まる。
  #key(source, index) {
    return source.id * 0x100000000 + index
  }

  #load(source, index, wanted) {
    const last = Math.ceil(source.size / BLOCK) - 1
    // 順番に読まれているときだけ先読みを 1→2→4 と広げる。飛び飛びの読み込みでは広げない。
    source.run = index === source.expected ? Math.min(MAX_RUN, source.run * 2) : 1
    let count = Math.min(Math.max(source.run, Math.min(wanted, MAX_RUN)), last - index + 1)
    for (let i = 1; i < count; i++) if (this.blocks.has(this.#key(source, index + i))) count = i
    source.expected = index + count
    const start = index * BLOCK
    const range = source.blob.slice(start, Math.min(source.size, start + count * BLOCK))
    let data
    try {
      data = this.readRange(range)
    } catch {
      // 一時的な失敗に備えて 1 度だけやり直す。2 度目の例外は呼び出し元で入出力エラーにする。
      this.stats.retries++
      data = this.readRange(range)
    }
    this.stats.requests++
    this.stats.bytes += data.length
    for (let i = 0; i < count; i++) {
      // subarray のままだと 1 ブロックだけ残っても 1 MiB 全体が解放されないため、複製する。
      const block = count === 1 ? data : data.slice(i * BLOCK, (i + 1) * BLOCK)
      this.newest = this.#key(source, index + i)
      this.blocks.set(this.newest, block)
      this.bytes += block.length
    }
    for (const [key, block] of this.blocks) {
      if (this.bytes <= this.maxBytes) break
      this.blocks.delete(key)
      this.bytes -= block.length
    }
    return count === 1 ? data : data.subarray(0, BLOCK)
  }

  /** source の position から out へ length バイト写す。範囲は呼び出し側で size 以内に収める。 */
  read(source, position, out, offset, length) {
    if (source.bytes) {
      out.set(source.bytes.subarray(position, position + length), offset)
      return
    }
    while (length > 0) {
      const index = Math.floor(position / BLOCK)
      const inner = position - index * BLOCK
      const key = this.#key(source, index)
      let block = this.blocks.get(key)
      if (block) {
        // 同じブロックからの細かい連続読み込みでは LRU の順序は変わらない。
        if (key !== this.newest) {
          this.blocks.delete(key)
          this.blocks.set(key, block)
          this.newest = key
        }
        this.stats.hits++
      } else {
        block = this.#load(source, index, Math.ceil((inner + length) / BLOCK))
      }
      const count = Math.min(length, block.length - inner)
      if (count <= 0) throw new Error('範囲外の読み込みです')
      out.set(block.subarray(inner, inner + count), offset)
      position += count
      offset += count
      length -= count
    }
  }
}

/** 書き込み差分の合計を制限する。上限を超えたらゲストには「空き容量なし」を返す。 */
export class WriteBudget {
  constructor(maxBytes = 64 * MiB) {
    this.maxBytes = maxBytes
    this.used = 0
  }

  take(bytes) {
    if (this.used + bytes > this.maxBytes) return false
    this.used += bytes
    return true
  }

  give(bytes) {
    this.used -= bytes
  }
}

export class NoSpaceError extends Error {}

/**
 * 元ファイルを変更しない書き込み可能ファイル。変更した 64 KiB 単位だけをメモリに持つ。
 * NOVEL 03 は 1 MiB 以上、または合計 8 MiB を超えた後のファイルが読み取り専用になり、
 * 設定やセーブを読み書きモードで開く作品が失敗していた。
 */
export class CowFile {
  constructor(source, cache, budget) {
    this.source = source
    this.cache = cache
    this.budget = budget
    this.size = source.size
    this.originalEnd = source.size // これより後ろの元データは、切り詰め後に復活させない
    this.dirty = new Map()
  }

  read(out, offset, length, position) {
    const total = Math.max(0, Math.min(length, this.size - position))
    let left = total
    while (left > 0) {
      const index = Math.floor(position / WRITE_BLOCK)
      const inner = position - index * WRITE_BLOCK
      const block = this.dirty.size ? this.dirty.get(index) : undefined
      let count
      if (block) {
        count = Math.min(left, WRITE_BLOCK - inner)
        out.set(block.subarray(inner, inner + count), offset)
      } else {
        count = this.dirty.size ? Math.min(left, WRITE_BLOCK - inner) : left
        const available = Math.max(0, Math.min(count, this.originalEnd - position))
        if (available) this.cache.read(this.source, position, out, offset, available)
        if (available < count) out.fill(0, offset + available, offset + count)
      }
      position += count
      offset += count
      left -= count
    }
    return total
  }

  #writable(index) {
    let block = this.dirty.get(index)
    if (block) return block
    if (!this.budget.take(WRITE_BLOCK)) throw new NoSpaceError()
    block = new Uint8Array(WRITE_BLOCK)
    const start = index * WRITE_BLOCK
    const available = Math.min(WRITE_BLOCK, this.originalEnd - start)
    try {
      if (available > 0) this.cache.read(this.source, start, block, 0, available)
    } catch (error) {
      this.budget.give(WRITE_BLOCK)
      throw error
    }
    this.dirty.set(index, block)
    return block
  }

  write(bytes, offset, length, position) {
    let done = 0
    while (done < length) {
      const index = Math.floor(position / WRITE_BLOCK)
      const inner = position - index * WRITE_BLOCK
      const count = Math.min(length - done, WRITE_BLOCK - inner)
      let block
      try {
        block = this.#writable(index)
      } catch (error) {
        if (error instanceof NoSpaceError && done) break // POSIX と同じく、書けた分だけ返す
        throw error
      }
      block.set(bytes.subarray(offset + done, offset + done + count), inner)
      done += count
      position += count
      this.size = Math.max(this.size, position)
    }
    return done
  }

  truncate(size) {
    if (size < this.size) {
      this.originalEnd = Math.min(this.originalEnd, size)
      for (const [index, block] of this.dirty) {
        const start = index * WRITE_BLOCK
        if (start >= size) {
          this.dirty.delete(index)
          this.budget.give(WRITE_BLOCK)
        } else if (start + WRITE_BLOCK > size) {
          block.fill(0, size - start)
        }
      }
    }
    this.size = size
  }
}

/**
 * Emscripten の MEMFS に、遅延読み込みのファイルを 1 つ置く。
 * @param {(kind: 'io' | 'space', error: Error) => void} onError 画面へ知らせるための通知
 */
export function mountFile(FS, path, source, { cache, budget, mtime, onError = () => {} }) {
  const file = new CowFile(source, cache, budget)
  const node = FS.create(path, 0o666)
  const base = node.node_ops
  node.usedBytes = file.size // MEMFS の llseek と getattr はこの値を参照する
  if (mtime) node.atime = node.mtime = node.ctime = mtime

  const guard = action => {
    try {
      return action()
    } catch (error) {
      const space = error instanceof NoSpaceError
      onError(space ? 'space' : 'io', error)
      throw new FS.ErrnoError(space ? ENOSPC : EIO)
    }
  }
  // HEAP8 は Int8Array。Uint8Array 同士で写すと要素ごとの変換が起きない。
  const asBytes = buffer => (buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength))

  node.stream_ops = {
    ...node.stream_ops,
    read: (stream, buffer, offset, length, position) => guard(() => file.read(asBytes(buffer), offset, length, position)),
    write: (stream, buffer, offset, length, position) => {
      if (!length) return 0
      return guard(() => {
        const count = file.write(asBytes(buffer), offset, length, position)
        node.usedBytes = file.size
        node.mtime = node.ctime = Date.now()
        return count
      })
    },
    // Boxedwine はファイルの写像を read で行う。ここで全体を確保すると巨大ファイルで破綻するため拒否する。
    mmap() {
      throw new FS.ErrnoError(ENODEV)
    },
    msync: () => 0,
  }
  node.node_ops = {
    ...base,
    setattr(target, attr) {
      const { size, ...rest } = attr
      base.setattr(target, rest)
      if (size !== undefined) {
        file.truncate(size)
        node.usedBytes = size
      }
    },
  }
  return file
}
