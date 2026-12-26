// 配信用ファイルを dist/ に組み立てる。  使い方: node scripts/build.mjs
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import { DEPS, fetchDep, ROOT } from './deps.mjs'
import { japaneseOverlay } from './ja-overlay.mjs'
import { applyPatches, HTML_PATCHES, SHELL_PATCHES } from './shell-patches.mjs'
import { checkSite } from './check-site.mjs'

const DIST = process.env.NOVEL_DIST || join(ROOT, 'dist')
const WINE_IMAGE = 'TinyCore15Wine11.0-web.zip'
const WINE_EXES = 'opt/wine/lib/wine/i386-windows/'
const TRIAL = ['start.exe', 'notepad.exe']
const EPOCH = new Date('2026-01-01T00:00:00Z')

function write(path, data) {
  const target = join(DIST, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data)
}

const commit = () => {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7)
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

rmSync(DIST, { recursive: true, force: true })
cpSync(join(ROOT, 'app'), DIST, { recursive: true })

// --- zip.js（配信用と、このスクリプト自身の ZIP 操作に使う）
fetchDep('zipjs')
const unpacked = mkdtempSync(join(tmpdir(), 'novel04-'))
const tarball = join(process.env.NOVEL_DEPS_DIR || join(ROOT, '.cache/deps'), DEPS.zipjs.file)
execFileSync('tar', ['-xzf', tarball, '-C', unpacked, 'package/index.min.js', 'package/LICENSE', 'package/package.json'])
write('vendor/zip.js', readFileSync(join(unpacked, 'package/index.min.js')))
write('licenses/zip.js.txt', readFileSync(join(unpacked, 'package/LICENSE')))
const zip = await import(join(unpacked, 'package/index.min.js'))
zip.configure({ useWebWorkers: false })
rmSync(unpacked, { recursive: true })

async function openArchive(bytes) {
  const entries = new Map()
  for (const entry of await new zip.ZipReader(new zip.Uint8ArrayReader(bytes)).getEntries()) entries.set(entry.filename, entry)
  return {
    names: [...entries.keys()],
    async read(name) {
      const entry = entries.get(name)
      if (!entry) throw new Error('ZIP 内に見つかりません: ' + name)
      return entry.getData(new zip.Uint8ArrayWriter(), { checkSignature: true })
    },
  }
}

// --- Boxedwine
const engine = await openArchive(fetchDep('boxedwine'))
const top = engine.names[0].split('/')[0]
const decoder = new TextDecoder()
for (const build of ['st-jit', 'st']) {
  const from = `${top}/www/${build}/`
  const to = `runtime/${build}/`
  for (const name of ['boxedwine.js', 'boxedwine.wasm', 'boxedwine.css', 'fsfs.js']) write(to + name, await engine.read(from + name))
  write(to + 'boxedwine-shell.js', applyPatches('boxedwine-shell.js', decoder.decode(await engine.read(from + 'boxedwine-shell.js')), SHELL_PATCHES))
  write(to + 'boxedwine.html', applyPatches('boxedwine.html', decoder.decode(await engine.read(from + 'boxedwine.html')), HTML_PATCHES))
}
for (const name of engine.names.filter(name => name.startsWith(`${top}/licenses/`) && !name.endsWith('/'))) {
  write('licenses/boxedwine/' + name.split('/').pop(), await engine.read(name))
}
write('licenses/boxedwine/README.txt', await engine.read(`${top}/README.txt`))

// --- 文字入力の補助プログラム（32 ビット x86 の Windows 用）
const compiler = process.env.MINGW_CC || 'i686-w64-mingw32-gcc'
try {
  mkdirSync(join(DIST, 'runtime'), { recursive: true })
  execFileSync(compiler, ['-Os', '-s', '-Wall', '-Wextra', '-Werror', '-Wno-unused-parameter', '-nostdlib', '-ffreestanding', '-fno-asynchronous-unwind-tables', '-mconsole',
    '-Wl,-e,_entry@0', '-Wl,--no-insert-timestamp', '-o', join(DIST, 'runtime/novel-input.exe'), join(ROOT, 'native/novel-input.c'), '-lkernel32', '-luser32'], { stdio: 'inherit' })
} catch (error) {
  if (error.code !== 'ENOENT') throw error
  throw new Error(`${compiler} がありません。Ubuntu では gcc-mingw-w64-i686-win32、macOS では Homebrew の mingw-w64 を入れてください。`)
}

// --- Wine の実行環境と、動作テスト用の EXE
const image = await engine.read(`${top}/www/data/${WINE_IMAGE}`)
write('data/' + WINE_IMAGE, image)
const wine = await openArchive(image)
for (const name of TRIAL) write('data/trial/' + name, await wine.read(WINE_EXES + name))

// --- 日本語環境
const fonts = await openArchive(fetchDep('bizudgothic'))
const overlay = japaneseOverlay({
  userReg: decoder.decode(await wine.read('home/username/.wine/user.reg')),
  fonts: {
    'BIZUDGothic-Regular.ttf': await fonts.read('BIZUDGothic-Regular.ttf'),
    'BIZUDPGothic-Regular.ttf': await fonts.read('BIZUDPGothic-Regular.ttf'),
  },
})
const writer = new zip.ZipWriter(new zip.Uint8ArrayWriter(), { lastModDate: EPOCH, extendedTimestamp: false, useCompressionStream: false })
for (const [name, content] of Object.entries(overlay)) {
  await writer.add(name, typeof content === 'string' ? new zip.TextReader(content) : new zip.Uint8ArrayReader(content))
}
write('data/ja-overlay.zip', await writer.close())

// --- ライセンス表示
cpSync(join(ROOT, 'licenses'), join(DIST, 'licenses'), { recursive: true })
write('licenses/THIRD_PARTY.txt', [
  'NOVEL 04 が配信に含む第三者のソフトウェア',
  '',
  ...Object.values(DEPS).flatMap(({ file, url, sha256, license, source }) => [file, `  ライセンス: ${license}`, `  ソース: ${source}`, `  取得元: ${url}`, `  SHA-256: ${sha256}`, '']),
  'Boxedwine の boxedwine-shell.js と boxedwine.html には、起動設定の受け渡し、仮想ドライブ、',
  '文字入力、ログ、表示に関する変更を加えています。変更内容は、このサイトのリポジトリの',
  'scripts/shell-patches.mjs にあります: https://github.com/Aquaappl/notforme',
  'boxedwine.js と boxedwine.wasm は変更していません。',
  '',
  '全文: licenses/boxedwine/、licenses/zip.js.txt、licenses/BIZUDGothic-OFL.txt',
  '',
].join('\n'))

const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
write('build.json', JSON.stringify({
  version,
  commit: commit(),
  wineImage: { url: 'data/' + WINE_IMAGE, name: DEPS.boxedwine.sha256.slice(0, 12) + '-wine.zip', size: image.length, crc32: crc32(image) },
  trial: TRIAL,
}, null, 2) + '\n')

const { files, bytes } = checkSite(DIST)
console.log(`${DIST}: ${files} ファイル、${(bytes / 1048576).toFixed(1)} MiB`)
