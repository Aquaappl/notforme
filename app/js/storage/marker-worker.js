// 小さなテキストを 1 つ保存する。Safari 26 より前はメインスレッドから OPFS へ書けない。
import { toNovelError } from '../core/errors.js'
import { OpfsSink } from './opfs-sink.js'
import { openDir } from './scope.js'

addEventListener('message', async ({ data }) => {
  try {
    const bytes = new TextEncoder().encode(data.text)
    const sink = await OpfsSink.open(await openDir(data.path, { create: true }), data.name, bytes.length)
    await sink.append(bytes)
    postMessage({ type: 'done', stored: await sink.close() })
  } catch (error) {
    postMessage({ type: 'error', error: toNovelError(error, 'storage').toJSON() })
  }
})
