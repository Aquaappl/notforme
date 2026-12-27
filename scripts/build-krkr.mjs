// 吉里吉里エンジン（krkrsdl2）を WebAssembly に翻訳し、.cache/krkr/out/ に置く。
//   使い方: npm run build:krkr   （Linux x86_64。cmake、ninja、git、curl、tar、bzip2 が必要）
// 取得元は krkr/sources.json のコミットと SHA-256 で固定し、コンパイラも krkr/toolchain.lock で固定する。
// krkr/ とこのファイルが変わっていなければ、前回の結果をそのまま使う。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fetchFile, ROOT } from './deps.mjs'

const WORK = process.env.NOVEL_KRKR_DIR || join(ROOT, '.cache/krkr')
export const ENGINE_DIR = join(WORK, 'out')
const INPUT = join(ROOT, 'krkr')
export const SOURCES = JSON.parse(readFileSync(join(INPUT, 'sources.json'), 'utf8'))

const walk = dir => readdirSync(dir, { withFileTypes: true }).flatMap(item => (item.isDirectory() ? walk(join(dir, item.name)) : [join(dir, item.name)]))

/** ビルドの入力（パッチ、追加ソース、固定情報、手順）から決まる印。デモのデータは含めない。 */
export function engineKey() {
  const hash = createHash('sha256')
  const files = [...walk(INPUT).filter(path => !path.startsWith(join(INPUT, 'demo'))), join(ROOT, 'scripts/build-krkr.mjs')]
  for (const path of files.sort()) hash.update(relative(ROOT, path) + '\0').update(readFileSync(path)).update('\0')
  return hash.digest('hex')
}

export function engineReady() {
  const stamp = join(ENGINE_DIR, 'key')
  return existsSync(stamp) && readFileSync(stamp, 'utf8') === engineKey()
}

const run = (command, args, options = {}) => execFileSync(command, args, { stdio: 'inherit', ...options })

function toolchain() {
  const root = join(WORK, 'conda')
  const prefix = join(root, 'envs/em')
  const lock = readFileSync(join(INPUT, 'toolchain.lock'), 'utf8')
  const stamp = join(root, 'lock')
  if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== lock) {
    rmSync(root, { recursive: true, force: true })
    mkdirSync(root, { recursive: true })
    execFileSync('tar', ['-xjf', '-', '-C', root, 'bin/micromamba'], { input: fetchFile(SOURCES.toolchain), stdio: ['pipe', 'inherit', 'inherit'] })
    // 1 つでも SHA-256 が合わなければ micromamba が中止する
    run(join(root, 'bin/micromamba'), ['-r', root, 'create', '-y', '-q', '-n', 'em', '--file', join(INPUT, 'toolchain.lock')])
    writeFileSync(stamp, lock)
  }
  return prefix
}

function checkout() {
  const source = join(WORK, 'src')
  rmSync(source, { recursive: true, force: true })
  for (const { path, url, commit } of SOURCES.repositories) {
    const target = join(source, path)
    const git = (...args) => run('git', ['-c', 'advice.detachedHead=false', '-c', 'core.autocrlf=false', '-C', target, ...args])
    mkdirSync(target, { recursive: true })
    git('init', '-q')
    git('fetch', '-q', '--depth', '1', url, commit)
    git('checkout', '-q', commit)
  }
  for (const [patch, path] of [['krkrsdl2', '.'], ['krkrz', 'external/krkrz']]) {
    run('git', ['-C', join(source, path), 'apply', '--whitespace=nowarn', join(INPUT, 'patches', patch + '.patch')])
  }
  const novel = join(source, 'src/novel')
  cpSync(join(INPUT, 'src'), novel, { recursive: true })
  const kag = join(WORK, 'kag')
  mkdirSync(kag, { recursive: true })
  for (const [file, entry] of Object.entries(SOURCES.files)) writeFileSync(join(kag, file), fetchFile({ file, ...entry }))
  run('python3', ['-I', join(INPUT, 'prepare-kag.py'), kag, novel])
  return { source, kag }
}

function licenses(out, source, kag, prefix, cache) {
  const target = join(out, 'licenses')
  mkdirSync(target, { recursive: true })
  const slug = name => name.replace(/（.*$/, '').trim().replace(/[^\w.-]+/g, '-').toLowerCase()
  for (const { name, path, licenseFiles } of SOURCES.repositories) {
    writeFileSync(join(target, slug(name) + '.txt'), licenseFiles.map(file => readFileSync(join(source, path, file), 'latin1')).join('\n\n'), 'latin1')
  }
  for (const { name, licenseFile } of SOURCES.ports) cpSync(join(cache, 'ports', licenseFile), join(target, 'port-' + slug(name) + '.txt'))
  cpSync(join(prefix, 'lib/emscripten-3.1.58/LICENSE'), join(target, 'emscripten.txt'))
  cpSync(join(INPUT, 'licenses/krkr2web-MIT.txt'), join(target, 'krkr2web.txt'))
  cpSync(join(kag, 'krkr2-GPL-2.0.txt'), join(target, 'kagparser-gpl-2.0.txt'))
  writeFileSync(join(target, 'kagparser-original.txt'), new TextDecoder('shift_jis').decode(readFileSync(join(kag, 'krkr2-license.txt'))))
}

function build() {
  const prefix = toolchain()
  const { source, kag } = checkout()
  const cache = join(WORK, 'emcache')
  const objects = join(WORK, 'obj')
  for (const dir of [objects, cache]) rmSync(dir, { recursive: true, force: true })
  // ビルド時刻や置き場所を成果物に残さない
  const env = { ...process.env, PATH: join(prefix, 'bin') + ':' + process.env.PATH, EM_CACHE: cache, CONDA_PREFIX: prefix, SOURCE_DATE_EPOCH: '1767225600', LANG: 'C.UTF-8' }
  delete env.EM_CONFIG
  // 付属ライブラリ（SDL など）の翻訳にも効くよう、コンパイラの呼び出し全体に足す
  const wrapper = join(WORK, 'compiler.sh')
  writeFileSync(wrapper, `#!/bin/sh\nexec "$@" '-ffile-prefix-map=${WORK}=/krkr'\n`, { mode: 0o755 })
  env.EM_COMPILER_WRAPPER = wrapper
  run('cmake', ['-S', source, '-B', objects, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release',
    '-DCMAKE_TOOLCHAIN_FILE=' + join(prefix, 'lib/emscripten-3.1.58/cmake/Modules/Platform/Emscripten.cmake'),
    '-DCMAKE_CROSSCOMPILING_EMULATOR=' + join(prefix, 'bin/node'),
    '-DOPTION_ENABLE_EXTERNAL_PLUGINS=OFF', '-DKRKRSDL2_EMSCRIPTEN_ENABLE_WASM_SIMD=ON', '-DKRKRSDL2_EMSCRIPTEN_INITIAL_MEMORY=67108864'], { env })
  run('ninja', ['-C', objects], { env })

  const next = join(WORK, 'out.partial')
  rmSync(next, { recursive: true, force: true })
  mkdirSync(next, { recursive: true })
  const js = readFileSync(join(objects, 'krkrsdl2.js'), 'utf8')
  if (!js.includes('krkrsdl2.wasm')) throw new Error('エンジンの JavaScript に Wasm の参照が見つかりません')
  writeFileSync(join(next, 'krkr.js'), js.replaceAll('krkrsdl2.wasm', 'krkr.wasm'))
  cpSync(join(objects, 'krkrsdl2.wasm'), join(next, 'krkr.wasm'))
  licenses(next, source, kag, prefix, cache)
  writeFileSync(join(next, 'key'), engineKey())
  rmSync(ENGINE_DIR, { recursive: true, force: true })
  renameSync(next, ENGINE_DIR)
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  if (engineReady()) console.log('吉里吉里エンジンは最新です')
  else build()
  for (const name of ['krkr.js', 'krkr.wasm']) {
    const bytes = readFileSync(join(ENGINE_DIR, name))
    console.log(`${createHash('sha256').update(bytes).digest('hex')}  ${name}  ${bytes.length}`)
  }
}
