// 吉里吉里エンジンと書体の取得。Wine の実行環境（約 100 MB）は使わない。
import { NovelError } from '../core/errors.js'
import { asset, sitePath } from '../core/site.js'

const CACHE_PREFIX = `novel04-krkr:${sitePath()}:`

async function openCache(version) {
  try {
    const name = CACHE_PREFIX + version
    for (const key of await caches.keys()) if (key.startsWith(CACHE_PREFIX) && key !== name) await caches.delete(key)
    return await caches.open(name)
  } catch {
    return null // データの保存を禁止している場合など。毎回取得して続ける
  }
}

export async function clearAssetCache() {
  try {
    for (const key of await caches.keys()) if (key.startsWith(CACHE_PREFIX)) await caches.delete(key)
  } catch {
    // 保存されていない
  }
}

// 保存するときの名前には版の URL を使わない。エンジンが同じなら、サイトを更新しても取り直さない
async function get(cache, path, type) {
  const key = sitePath() + path
  const stored = await cache?.match(key).catch(() => null)
  if (stored) return { response: stored, cached: true }
  let response
  try {
    response = await fetch(asset(path))
  } catch (error) {
    throw new NovelError('runtime', 'download-failed', '吉里吉里エンジンを取得できませんでした。', { hint: '通信環境を確かめて、もう一度お試しください。', cause: error })
  }
  if (!response.ok) throw new NovelError('runtime', 'download-failed', `吉里吉里エンジンを取得できませんでした（HTTP ${response.status}）。`)
  // 配信元の設定によらず、ストリーミングでコンパイルできる種類にそろえる
  const typed = new Response(response.body, { headers: { 'content-type': type } })
  if (cache) {
    const copy = typed.clone()
    cache.put(key, copy).catch(() => {}) // 容量不足など。次回また取得する
  }
  return { response: typed, cached: false }
}

/**
 * コンパイルまで済ませる。作品を選んだ時点で始めておき、起動のタップでは待たないようにする。
 * @param {{version: string, wasm: string, font: string, fontName: string}} manifest
 */
export async function prepareAssets({ version, wasm, font, fontName }) {
  const started = performance.now()
  const cache = await openCache(version)
  const [engine, face] = await Promise.all([get(cache, wasm, 'application/wasm'), get(cache, font, 'font/ttf')])
  const [module, bytes] = await Promise.all([WebAssembly.compileStreaming(engine.response), face.response.arrayBuffer()])
  return { wasm: module, font: new Uint8Array(bytes), fontName, cached: engine.cached && face.cached, elapsed: performance.now() - started }
}
