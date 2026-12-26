// Wine の実行環境（約 92 MiB）を、メモリに溜めずに端末内へ保存する Worker。
import { NovelError, toNovelError } from '../core/errors.js'
import { crc32 } from '../core/crc32.js'
import { OpfsSink } from './opfs-sink.js'
import { openDir } from './scope.js'

const controller = new AbortController()

addEventListener('message', async ({ data }) => {
  if (data.type === 'abort') return controller.abort()
  let sink
  try {
    const response = await fetch(data.url, { signal: controller.signal })
    if (!response.ok || !response.body) throw new NovelError('runtime', 'download-failed', `実行環境を取得できません（HTTP ${response.status}）。`)
    sink = await OpfsSink.open(await openDir(data.path, { create: true }), data.name, data.size)
    let crc = 0
    let done = 0
    let last = 0
    const reader = response.body.getReader()
    for (let chunk; !(chunk = await reader.read()).done;) {
      crc = crc32(chunk.value, crc)
      done += chunk.value.length
      if (done > data.size) break
      await sink.append(chunk.value)
      if (performance.now() - last > 150) {
        last = performance.now()
        postMessage({ type: 'progress', done, total: data.size })
      }
    }
    if (done !== data.size || crc !== data.crc) {
      throw new NovelError('runtime', 'download-corrupt', '取得した実行環境が壊れています。', { hint: '通信状態の良い場所でやり直してください。' })
    }
    const stored = await sink.close()
    sink = null
    postMessage({ type: 'done', stored })
  } catch (error) {
    await sink?.abort()
    postMessage({ type: 'error', error: toNovelError(error, 'runtime').toJSON() })
  }
})
