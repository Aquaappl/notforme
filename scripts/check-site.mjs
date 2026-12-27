// 成果物に配信用ファイルだけが含まれ、参照がすべて相対パスで解決できることを確かめる。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { ROOT } from './deps.mjs'

// 直下に置くもの。版と関係なく、同じ URL で配信する
const TOP = [/^index\.html$/, /^build\.json$/, /^licenses\/([\w.-]+|(boxedwine|krkr)\/[\w.-]+)\.txt$/]
const VERSIONED = [
  /^build\.json$/,
  /^css\/[\w-]+\.css$/,
  /^js\/(\w+\/)?[\w-]+\.js$/,
  /^vendor\/zip\.js$/,
  /^runtime\/novel(\.css|-input\.exe)$/,
  /^runtime\/krkr\.(html|css)$/,
  /^runtime\/krkr\/krkr\.(js|wasm)$/,
  /^runtime\/st(-jit)?\/(boxedwine\.(js|wasm|css|html)|boxedwine-shell\.js|fsfs\.js)$/,
  /^data\/(TinyCore15Wine11\.0-web|ja-overlay)\.zip$/,
  /^data\/BIZUDGothic-Regular\.ttf$/,
  /^data\/krkr-demo\.xp3$/,
  /^data\/trial\/(start|notepad)\.exe$/,
]

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(item => (item.isDirectory() ? walk(join(dir, item.name)) : [join(dir, item.name)]))

export function checkSite(dist) {
  const problems = []
  const files = walk(dist)
  const { commit, base } = JSON.parse(readFileSync(join(dist, 'build.json'), 'utf8'))
  if (base !== `v/${commit}/`) problems.push('build.json の版と場所が合わない')
  if (JSON.parse(readFileSync(join(dist, base, 'build.json'), 'utf8')).commit !== commit) problems.push('版のフォルダの build.json が違う版')
  for (const file of files) {
    const path = relative(dist, file)
    const versioned = path.startsWith(base)
    const name = versioned ? path.slice(base.length) : path
    if (!(versioned ? VERSIONED : TOP).some(pattern => pattern.test(name))) problems.push('配信対象ではないファイル: ' + path)
    if (/^js\/.*\.js$/.test(name)) {
      for (const [, target] of readFileSync(file, 'utf8').matchAll(/(?:from\s+|import\(|new URL\()'([^']+)'/g)) {
        if (target.includes("'") || !target.startsWith('.')) problems.push(`${name}: 相対パスではない参照 ${target}`)
        else if (target !== '../../' && !existsSync(join(dirname(file), target))) problems.push(`${name}: 参照先がない ${target}`)
      }
    }
    if (name === 'index.html' || name === 'css/player.css') {
      for (const [, target] of readFileSync(file, 'utf8').matchAll(/(?:src|href)="([^"#]+)"|url\(([^)]+)\)/g)) {
        if (!target || target.startsWith('data:')) continue
        if (target === '?') continue // このページ自身
        if (name === 'index.html' && !target.startsWith(base) && !target.startsWith('licenses/')) problems.push(`${name}: 版のフォルダにない参照 ${target}`)
        if (/^(\/|\w+:)/.test(target)) problems.push(`${name}: 相対パスではない参照 ${target}`)
        else if (!existsSync(join(dirname(file), target))) problems.push(`${name}: 参照先がない ${target}`)
      }
    }
  }
  if (problems.length) throw new Error('成果物の検査に失敗しました\n' + problems.join('\n'))
  return { files: files.length, bytes: files.reduce((sum, file) => sum + statSync(file).size, 0) }
}

if (process.argv[1] === new URL(import.meta.url).pathname) console.log(checkSite(process.argv[2] || join(ROOT, 'dist')))
