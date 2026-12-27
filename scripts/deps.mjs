// 依存物を取得し、固定した SHA-256 と一致したものだけを返す。キャッシュも毎回検証する。
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export const ROOT = new URL('..', import.meta.url).pathname
const CACHE = process.env.NOVEL_DEPS_DIR || join(ROOT, '.cache/deps')

export const DEPS = JSON.parse(readFileSync(join(ROOT, 'deps.json'), 'utf8'))

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export const fetchDep = name => fetchFile(DEPS[name])

export function fetchFile({ file, url, sha256: expected }) {
  const path = join(CACHE, file)
  if (existsSync(path)) {
    const bytes = readFileSync(path)
    if (sha256(bytes) === expected) return bytes
    console.warn(`${file}: キャッシュのハッシュが一致しないため取り直します`)
    rmSync(path)
  }
  mkdirSync(CACHE, { recursive: true })
  const partial = path + '.partial'
  // curl はプロキシや再試行の設定を環境から引き継げる
  execFileSync('curl', ['-fLsS', '--retry', '3', '--proto', '=https', '-o', partial, url], { stdio: 'inherit' })
  const bytes = readFileSync(partial)
  const actual = sha256(bytes)
  if (actual !== expected) {
    rmSync(partial)
    throw new Error(`${file}: SHA-256 が一致しません\n  期待 ${expected}\n  実際 ${actual}`)
  }
  renameSync(partial, path)
  return bytes
}
