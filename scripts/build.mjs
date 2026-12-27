// 配信用ファイルを dist/ に組み立てる。  使い方: node scripts/build.mjs
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { crc32 } from 'node:zlib'
import { DEPS, fetchDep, ROOT } from './deps.mjs'
import { japaneseOverlay } from './ja-overlay.mjs'
import { applyPatches, ENGINE_PATCHES, HTML_PATCHES, SHELL_PATCHES } from './shell-patches.mjs'
import { checkSite } from './check-site.mjs'
import { versionedPage } from './versioned-page.mjs'
import { ENGINE_DIR, engineReady, SOURCES } from './build-krkr.mjs'
import { demoFiles } from './krkr-demo.mjs'
import { packXp3 } from './xp3-pack.mjs'

const DIST = process.env.NOVEL_DIST || join(ROOT, 'dist')
const WINE_IMAGE = 'TinyCore15Wine11.0-web.zip'
const WINE_EXES = 'opt/wine/lib/wine/i386-windows/'
const TRIAL = ['start.exe', 'notepad.exe']
const EPOCH = new Date('2026-01-01T00:00:00Z')

// 版ごとのフォルダ。この中のファイルは、すべて同じコミットのものになる。直下に置くのは入口とライセンスだけ
const COMMIT = commit() || 'dev'
const BASE = `v/${COMMIT}/`
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))

function write(path, data) {
  const target = join(DIST, path.startsWith('licenses/') || path === 'index.html' ? '' : BASE, path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data)
}

function commit() {
  if (process.env.GITHUB_SHA) return process.env.GITHUB_SHA.slice(0, 7)
  try {
    return execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

if (!engineReady()) throw new Error('吉里吉里エンジンがまだ作られていないか、古くなっています。先に npm run build:krkr を実行してください（Linux x86_64。手順は README）。')

rmSync(DIST, { recursive: true, force: true })
cpSync(join(ROOT, 'app'), join(DIST, BASE), { recursive: true })
rmSync(join(DIST, BASE, 'index.html'))
write('index.html', versionedPage(readFileSync(join(ROOT, 'app/index.html'), 'utf8'), BASE, COMMIT))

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
  write(to + 'boxedwine.js', applyPatches('boxedwine.js', decoder.decode(await engine.read(from + 'boxedwine.js')), ENGINE_PATCHES))
  for (const name of ['boxedwine.wasm', 'boxedwine.css', 'fsfs.js']) write(to + name, await engine.read(from + name))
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
  mkdirSync(join(DIST, BASE, 'runtime'), { recursive: true })
  execFileSync(compiler, ['-Os', '-s', '-Wall', '-Wextra', '-Werror', '-Wno-unused-parameter', '-nostdlib', '-ffreestanding', '-fno-asynchronous-unwind-tables', '-mconsole',
    '-Wl,-e,_entry@0', '-Wl,--no-insert-timestamp', '-o', join(DIST, BASE, 'runtime/novel-input.exe'), join(ROOT, 'native/novel-input.c'), '-lkernel32', '-luser32'], { stdio: 'inherit' })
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
  systemReg: await wine.read('home/username/.wine/system.reg'),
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

// --- 吉里吉里エンジン（npm run build:krkr の結果）と、動作テスト用の自作データ
const krkr = {}
for (const name of ['krkr.js', 'krkr.wasm']) write('runtime/krkr/' + name, krkr[name] = readFileSync(join(ENGINE_DIR, name)))
cpSync(join(ENGINE_DIR, 'licenses'), join(DIST, 'licenses/krkr'), { recursive: true })
const face = await fonts.read('BIZUDGothic-Regular.ttf')
write('data/BIZUDGothic-Regular.ttf', face)
write('data/krkr-demo.xp3', packXp3(demoFiles()))
const digest = createHash('sha256').update(krkr['krkr.js']).update(krkr['krkr.wasm']).update(face).digest('hex').slice(0, 12)

// --- ライセンス表示
cpSync(join(ROOT, 'licenses'), join(DIST, 'licenses'), { recursive: true })
write('licenses/THIRD_PARTY.txt', [
  'NOVEL 05 が配信に含む第三者のソフトウェア',
  '',
  ...Object.values(DEPS).flatMap(({ file, url, sha256, license, source }) => [file, `  ライセンス: ${license}`, `  ソース: ${source}`, `  取得元: ${url}`, `  SHA-256: ${sha256}`, '']),
  'Boxedwine の boxedwine-shell.js と boxedwine.html には、起動設定の受け渡し、仮想ドライブ、',
  '文字入力、ログ、表示に関する変更を加えています。変更内容は、このサイトのリポジトリの',
  'scripts/shell-patches.mjs にあります: https://github.com/Aquaappl/notforme',
  'boxedwine.js は、画面の転送の 1 か所だけを変更しています。boxedwine.wasm は変更していません。',
  '',
  '--- 吉里吉里モード（runtime/krkr/） ---',
  '',
  'krkrsdl2 に変更を加えて WebAssembly に翻訳したものです。変更内容とビルド手順は、リポジトリの',
  'krkr/ と scripts/build-krkr.mjs にあります。KAGParser は、吉里吉里２のデュアルライセンスのうち',
  'GNU GPL を選んで使っています。このため、runtime/krkr/ の krkr.js と krkr.wasm は、全体として',
  'GNU GPL バージョン 2 の条件で配布します。',
  '',
  ...SOURCES.repositories.flatMap(({ name, url, commit, license }) => [name, `  ライセンス: ${license}`, `  ソース: ${url}`, `  コミット: ${commit}`, '']),
  ...Object.entries(SOURCES.files).filter(([name]) => name.startsWith('KAGParser')).flatMap(([name, { url, sha256 }]) => [name, '  ライセンス: GPL-2.0', `  取得元: ${url}`, `  SHA-256: ${sha256}`, '']),
  ...SOURCES.ports.flatMap(({ name, url, license }) => [name, `  ライセンス: ${license}`, `  取得元: ${url}`, '']),
  'Ogg Vorbis の読み込み（OggVorbisDecoder.cpp）', '  ライセンス: MIT', '  ソース: https://github.com/aurumple/krkr2web', '',
  'Emscripten 3.1.58 の実行時ライブラリ', '  ライセンス: MIT', '  ソース: https://github.com/emscripten-core/emscripten', '',
  '全文: licenses/boxedwine/、licenses/krkr/、licenses/zip.js.txt、licenses/BIZUDGothic-OFL.txt',
  '',
].join('\n'))

write('build.json', JSON.stringify({
  version,
  commit: COMMIT,
  wineImage: { url: 'data/' + WINE_IMAGE, name: DEPS.boxedwine.sha256.slice(0, 12) + '-wine.zip', size: image.length, crc32: crc32(image) },
  trial: TRIAL,
  krkr: { version: '2-' + digest, wasm: 'runtime/krkr/krkr.wasm', font: 'data/BIZUDGothic-Regular.ttf', fontName: 'BIZ UDGothic', demo: 'data/krkr-demo.xp3' },
}, null, 2) + '\n')

// 公開中の版。開いたままの画面や残っていた HTML が、新しい版に気付くために読む
writeFileSync(join(DIST, 'build.json'), JSON.stringify({ version, commit: COMMIT, base: BASE }, null, 2) + '\n')

const { files, bytes } = checkSite(DIST)
console.log(`${DIST}: ${files} ファイル、${(bytes / 1048576).toFixed(1)} MiB`)
