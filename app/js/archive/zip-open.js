import { cancelled, NovelError } from '../core/errors.js'
import { FileRange } from '../core/file-range.js'
import { humanSize, MiB } from '../core/format.js'
import { SessionStore } from '../storage/session-store.js'
import { verifyReadback } from '../storage/readback.js'

const CONFIRM_OVER = 512 * MiB

/**
 * 展開を始める前の容量確認。上限そのものを超えるときだけ拒否する。
 * WebKit の estimate() は、一時データを消した後も使用量を大きめに返し続けるため、
 * 「上限 − 使用量」を根拠に拒否すると、実際には足りる場合まで止めてしまう。
 *
 * @returns {Promise<boolean>} 足りない可能性があるか
 */
async function isSpaceTight(needed) {
  const { quota, usage = 0 } = await navigator.storage.estimate?.().catch(() => null) ?? {}
  if (needed > quota) {
    throw new NovelError('storage', 'not-enough-space', `空き容量が足りません。展開に ${humanSize(needed)} 必要ですが、このブラウザが使えるのは最大で約 ${humanSize(quota)} です。`, {
      hint: '端末の空き容量を増やすか、無圧縮 ZIP64 またはフォルダを使用してください。',
    })
  }
  return needed > quota - usage
}

/**
 * ZIP を開き、ゲームのファイル一覧を返す。無圧縮の項目は元ファイルの範囲、Deflate の項目は
 * 一時領域（少量ならメモリ）の範囲を指す。
 *
 * @param {File} file
 * @param {{signal: AbortSignal, onProgress: Function, confirmDisk: (bytes: number, tight: boolean) => boolean | Promise<boolean>}} options
 */
export async function openZip(file, { signal, onProgress = () => {}, confirmDisk = () => true }) {
  signal.throwIfAborted()
  let store = null
  let worker
  try {
    worker = new Worker(new URL('./zip-worker.js', import.meta.url), { type: 'module' })
    const result = await new Promise((resolve, reject) => {
      let timer
      signal.addEventListener('abort', () => {
        worker.postMessage({ type: 'abort' })
        // 応答しない場合も待ち続けない。終了時に Worker ごと止める。
        timer = setTimeout(() => reject(cancelled('extract')), 3000)
      }, { once: true })
      worker.onerror = event => {
        event.preventDefault?.()
        reject(new NovelError('directory', 'worker-failed', 'ZIP の処理を開始できません。', {
          hint: 'iOS / Safari を更新するか、フォルダを選択してください。' + (event.message ? `（${event.message}）` : ''),
        }))
      }
      worker.onmessage = async ({ data }) => {
        try {
          if (data.type === 'progress') return onProgress(data)
          if (data.type === 'done') return resolve(data)
          if (data.type === 'error') return reject(NovelError.fromJSON(data.error))
          if (data.type === 'plan') {
            if (data.needsDisk) {
              onProgress({ stage: 'storage' })
              store = await SessionStore.create()
              const tight = await isSpaceTight(data.deflatedBytes)
              if ((tight || data.deflatedBytes > CONFIRM_OVER) && !(await confirmDisk(data.deflatedBytes, tight))) throw cancelled('storage')
            }
            worker.postMessage({ type: 'proceed', path: store?.path })
          }
        } catch (error) {
          reject(error)
        } finally {
          if (data.type === 'done' || data.type === 'error') clearTimeout(timer)
        }
      }
      worker.postMessage({ type: 'open', file })
    })
    signal.throwIfAborted()
    let disk = null
    if (result.stored) {
      onProgress({ stage: 'selftest' })
      disk = await store.file()
      verifyReadback(disk, result.stored)
    }
    const files = result.entries.map(({ path, size, mtime, from, start, blob }) => ({
      path,
      mtime,
      blob: from === 'memory' ? blob : new FileRange(from === 'disk' ? disk : file, start, size),
    }))
    return { files, store, info: { ...result.summary, writeMethod: result.stored?.method ?? null } }
  } catch (error) {
    worker?.terminate() // ハンドルを解放してから消す
    worker = null
    await store?.dispose().catch(() => {})
    throw error
  } finally {
    worker?.terminate()
  }
}
