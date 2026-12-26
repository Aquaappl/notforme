// ZIP の解析と Deflate の展開を行う Worker。画面を止めず、SyncAccessHandle を使うために分離する。
import { configure, ERR_INVALID_SIGNATURE, ERR_INVALID_UNCOMPRESSED_SIZE } from '../../vendor/zip.js'
import { NovelError, toNovelError } from '../core/errors.js'
import { MiB } from '../core/format.js'
import { OpfsSink } from '../storage/opfs-sink.js'
import { DATA_FILE, openDir } from '../storage/scope.js'
import { readDirectory } from './zip-directory.js'

configure({ useWebWorkers: false, chunkSize: 256 * 1024 })

const MEMORY_LIMIT = 16 * MiB // これ以下の展開結果は一時領域を使わず Blob に置く
const DEFLATE = 8

const controller = new AbortController()
const { signal } = controller
let proceed

addEventListener('message', async ({ data }) => {
  if (data.type === 'abort') return controller.abort()
  if (data.type === 'proceed') return proceed?.(data)
  if (data.type !== 'open') return
  try {
    postMessage({ type: 'done', ...await open(data.file) })
  } catch (error) {
    postMessage({ type: 'error', error: toNovelError(error, 'extract').toJSON() })
  }
})

let lastReport = 0
function report(progress, force = false) {
  const now = performance.now()
  if (!force && now - lastReport < 120) return
  lastReport = now
  postMessage({ type: 'progress', ...progress })
}

async function open(file) {
  report({ stage: 'directory' }, true)
  const { items, encoding, caseConflicts, deflatedBytes, storedBytes } = await readDirectory(file, { signal, onProgress: report })
  const compressed = items.filter(item => item.method === DEFLATE)
  const summary = { count: items.length, encoding, caseConflicts, deflatedBytes, storedBytes, needsDisk: deflatedBytes > MEMORY_LIMIT }

  // 展開前に必要量を伝え、空き容量の確認と利用者の同意を画面側で済ませる。
  postMessage({ type: 'plan', ...summary })
  const { path } = await new Promise((resolve, reject) => {
    proceed = resolve
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
  signal.throwIfAborted()

  const sink = summary.needsDisk ? await OpfsSink.open(await openDir(path, { create: true }), DATA_FILE, deflatedBytes) : null
  let written = 0
  let stored
  try {
    for (const [index, item] of compressed.entries()) {
      signal.throwIfAborted()
      item.start = written
      const parts = []
      const progress = () => report({ stage: 'extract', done: index + 1, total: compressed.length, bytes: written, totalBytes: deflatedBytes })
      progress()
      await inflate(item, async bytes => {
        written += bytes.length
        if (sink) await sink.append(bytes)
        else parts.push(bytes.slice())
        progress()
      })
      if (written - item.start !== item.size) throw damaged('size-mismatch', '展開後のサイズが目次と一致しません。')
      if (!sink) item.blob = new Blob(parts)
    }
    if (sink) stored = await sink.close()
  } catch (error) {
    await sink?.abort()
    throw error
  }
  return {
    summary,
    stored,
    entries: items.map(({ path, size, mtime, method, dataStart, start, blob }) =>
      method === DEFLATE ? { path, size, mtime, from: blob ? 'memory' : 'disk', start, blob } : { path, size, mtime, from: 'source', start: dataStart }),
  }
}

const damaged = (code, message) => new NovelError('extract', code, `ZIP のデータが壊れています。${message}`, {
  hint: 'ZIP を取得し直すか、展開済みのフォルダを選択してください。',
})

async function inflate(item, onBytes) {
  // 書き込み側の失敗（容量不足など）は、zip.js の例外に包まれる前のものを優先して伝える。
  let failure
  const writable = new WritableStream({
    async write(bytes) {
      try {
        signal.throwIfAborted()
        await onBytes(bytes)
      } catch (error) {
        failure ??= error
        throw error
      }
    },
  })
  try {
    await item.entry.getData(writable, { checkSignature: true, signal, useWebWorkers: false })
  } catch (error) {
    if (failure) throw failure
    if (signal.aborted) throw signal.reason
    if (error?.message === ERR_INVALID_SIGNATURE) throw damaged('bad-crc', '検査値（CRC-32）が一致しません。')
    if (error?.message === ERR_INVALID_UNCOMPRESSED_SIZE) throw damaged('size-mismatch', '展開後のサイズが目次と一致しません。')
    if (error?.name === 'NotReadableError' || error?.name === 'QuotaExceededError') throw error
    throw damaged('bad-deflate', '圧縮データを展開できません。')
  }
}
