import { asset } from '../core/site.js'
import { NovelError } from '../core/errors.js'
import { verifyReadback } from './readback.js'
import { lockName, opfsAvailable, openDir, RUNTIME_PATH } from './scope.js'

/**
 * Wine の実行環境を端末内の File として用意する。2 回目以降は通信しない。
 *
 * NOVEL 03 は毎回 ArrayBuffer として全体をページのメモリに載せていた。端末内のファイルを
 * 範囲読み込みすれば、その分をゲームに回せる。使えない場合は null を返し、呼び出し側は
 * 従来どおりメモリへ読み込む。ここでの失敗で起動を止めない。
 *
 * @param {{url: string, name: string, size: number, crc32: number}} image
 */
export async function prepareRuntimeImage(image, { onProgress = () => {}, signal } = {}) {
  if (!navigator.locks || !(await opfsAvailable())) return { file: null, reason: 'opfs-unavailable' }
  try {
    // 複数タブが同時に書かないよう、保存が終わるまで待ち合わせる。
    return await navigator.locks.request(lockName('runtime'), { signal }, () => load(image, onProgress, signal))
  } catch (error) {
    if (signal?.aborted) throw signal.reason
    if (error?.code === 'download-failed' || error?.code === 'download-corrupt') throw error
    return { file: null, reason: error?.code || error?.name || 'unknown', detail: error?.message }
  }
}

async function load(image, onProgress, signal) {
  const marker = image.name + '.json' // 書き込みと検査がすべて終わった印
  const dir = await openDir(RUNTIME_PATH, { create: true })
  try {
    const stored = JSON.parse(await (await (await dir.getFileHandle(marker)).getFile()).text())
    const file = await (await dir.getFileHandle(image.name)).getFile()
    if (stored.crc32 === image.crc32 && stored.size === image.size) {
      verifyReadback(file, stored)
      return { file, reason: 'cached' }
    }
  } catch {
    // 未保存、または途中で終わった残骸。取り直す。
  }
  for (const name of await names(dir)) await dir.removeEntry(name, { recursive: true }).catch(() => {})

  const stored = await download(image, onProgress, signal)
  const file = await (await dir.getFileHandle(image.name)).getFile()
  verifyReadback(file, stored)
  await writeMarker(marker, { ...stored, crc32: image.crc32 })
  return { file, reason: 'downloaded' }
}

async function names(dir) {
  const list = []
  for await (const name of dir.keys()) list.push(name)
  return list
}

function run(worker, message, onProgress, signal) {
  return new Promise((resolve, reject) => {
    signal?.addEventListener('abort', () => {
      worker.terminate()
      reject(signal.reason)
    }, { once: true })
    worker.onerror = event => reject(new NovelError('runtime', 'worker-failed', event.message || 'Worker を開始できません。'))
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') onProgress(data)
      else if (data.type === 'done') resolve(data.stored)
      else reject(NovelError.fromJSON(data.error))
    }
    worker.postMessage(message)
  }).finally(() => worker.terminate())
}

const download = (image, onProgress, signal) =>
  run(new Worker(new URL('./image-worker.js', import.meta.url), { type: 'module' }),
    { type: 'download', url: asset(image.url), path: RUNTIME_PATH, name: image.name, size: image.size, crc: image.crc32 }, onProgress, signal)

const writeMarker = (name, value) =>
  run(new Worker(new URL('./marker-worker.js', import.meta.url), { type: 'module' }),
    { path: RUNTIME_PATH, name, text: JSON.stringify(value) }, () => {}, null)
