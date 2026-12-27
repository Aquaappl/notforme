// GitHub Pages と同じ /notforme/ 配下で dist/ を配信する。  使い方: node scripts/serve.mjs [ポート]
import { createReadStream, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize } from 'node:path'
import { ROOT } from './deps.mjs'

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.wasm': 'application/wasm', '.zip': 'application/zip', '.txt': 'text/plain; charset=utf-8' }
export const BASE = '/notforme/'

export function serve(dir, port = 0, host = '127.0.0.1') {
  const requests = []
  const site = { dir, pageCache: 'max-age=600' } // 試験で、配信中の中身と HTML のキャッシュの条件を差し替える
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url, 'http://localhost')
    requests.push({ method: request.method, path: request.url, length: Number(request.headers['content-length'] || 0) })
    const fail = status => response.writeHead(status).end()
    if (!['GET', 'HEAD'].includes(request.method)) return fail(405)
    if (!pathname.startsWith(BASE)) return fail(404)
    const path = normalize(decodeURIComponent(pathname.slice(BASE.length))) || '.'
    if (path.startsWith('..')) return fail(404)
    let file = join(site.dir, path)
    let stat = statSync(file, { throwIfNoEntry: false })
    if (stat?.isDirectory()) stat = statSync(file = join(file, 'index.html'), { throwIfNoEntry: false })
    if (!stat) return fail(404)
    // GitHub Pages はヘッダーを変更できない。COOP / COEP なしで動くことを確かめるため、ここでも付けない。
    response.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'content-length': stat.size, 'cache-control': file.endsWith('index.html') ? site.pageCache : 'max-age=600' })
    if (request.method === 'HEAD') response.end()
    else createReadStream(file).pipe(response)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve({
      url: `http://${host}:${server.address().port}${BASE}`,
      requests,
      site,
      close: () => new Promise(done => { server.close(done); server.closeAllConnections() }),
    }))
  })
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const { url } = await serve(process.env.NOVEL_DIST || join(ROOT, 'dist'), Number(process.argv[2] || 8080), process.env.HOST || '127.0.0.1')
  console.log(url)
}
