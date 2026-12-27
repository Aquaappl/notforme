// 実行用 iframe の中で動く。吉里吉里エンジンへ、仮想ドライブ・音声・入力をつなぐ。
import { NovelError } from '../core/errors.js'
import { humanSize } from '../core/format.js'
import { crossCheck, testKnownBytes } from '../drive/selftest.js'
import { keepSaves } from '../drive/keeper.js'
import { BlockCache, mountFile, Source, WriteBudget } from '../drive/vdrive.js'
import { dirName } from '../files/paths.js'
import { MEMORY_FALLBACK_LIMIT } from '../launch/limits.js'
import { analyzePixels } from '../launch/screen-watch.js'

const host = parent.novelHost
const canvas = document.getElementById('canvas')
addEventListener('error', event => {
  if (event.error?.name === 'ExitStatus') event.preventDefault() // 作品の終了。onExit で知らせてある
  else host.fault(event.error, { message: event.message, filename: event.filename, line: event.lineno })
})
addEventListener('unhandledrejection', event => {
  if (event.reason?.name === 'ExitStatus') event.preventDefault()
  else host.fault(event.reason, {})
})
host.attach(window)

// 起動のタップで作った AudioContext を使わせる。この iframe の中で新しく作ると、再生が許可されない。
window.AudioContext = window.webkitAudioContext = function () { return host.audioContext }

// ---- 画面上のボタンとタッチパッドの入力。GuestInput が Boxedwine と同じ名前で呼ぶ ----

const KEYS = {
  40: ['Enter', 13], 41: ['Escape', 27], 42: ['Backspace', 8], 44: [' ', 32, 'Space'], 79: ['ArrowRight', 39], 80: ['ArrowLeft', 37], 81: ['ArrowDown', 40], 82: ['ArrowUp', 38],
  224: ['Control', 17, 'ControlLeft'], 225: ['Shift', 16, 'ShiftLeft'], 27: ['x', 88, 'KeyX'], 29: ['z', 90, 'KeyZ'],
}
const buttons = new Set()
const mouse = (type, x, y, button) => {
  const box = canvas.getBoundingClientRect()
  const clientX = box.left + (x + 0.5) * box.width / canvas.width
  const clientY = box.top + (y + 0.5) * box.height / canvas.height
  const held = [...buttons].reduce((bits, item) => bits | (item === 2 ? 2 : 1), 0)
  canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window, clientX, clientY, button: button ?? 0, buttons: held }))
}
const input = {
  _boxedwineEmscriptenKey(scan, _, down) {
    const [key, keyCode, code = key] = KEYS[scan] ?? []
    if (key) window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true }))
  },
  _boxedwineEmscriptenMouseMove: (x, y) => mouse('mousemove', x, y),
  _boxedwineEmscriptenMouseButton(down, which, x, y) {
    const button = which === 1 ? 2 : 0
    if (down) buttons.add(button)
    else buttons.delete(button)
    mouse(down ? 'mousedown' : 'mouseup', x, y, button)
  },
}

// ---- ファイル ----

const cache = new BlockCache()
const budget = new WriteBudget()
const reported = new Set()
const onError = (type, error) => {
  if (reported.has(type)) return
  reported.add(type)
  host.driveError(type, error)
}
const GAME = '/game'

async function checkReading({ files, project }) {
  const known = testKnownBytes()
  if (!known.ok) return { ...known, offsets: [] }
  const target = files.find(file => file.path === project) ?? files.reduce((a, b) => (b.blob.size > a.blob.size ? b : a))
  return crossCheck(target.blob)
}

async function mount(FS, { files }, check) {
  const total = files.reduce((sum, file) => sum + file.blob.size, 0)
  if (!check.ok && total > MEMORY_FALLBACK_LIMIT) {
    throw new NovelError('selftest', 'sync-read-unavailable', `このブラウザではファイルを正しく範囲読み込みできません（${check.reason}）。`, {
      hint: `${humanSize(MEMORY_FALLBACK_LIMIT)} 以下の作品なら、全体をメモリに読み込む方式で試せます。`,
    })
  }
  FS.mkdirTree(GAME)
  const made = new Set([''])
  for (const { path, blob, mtime } of files) {
    const dir = dirName(path)
    if (!made.has(dir)) {
      FS.mkdirTree(GAME + '/' + dir)
      made.add(dir)
    }
    const bytes = check.ok ? null : new Uint8Array(await blob.arrayBuffer())
    mountFile(FS, GAME + '/' + path, new Source(blob, bytes), { cache, budget, mtime, onError })
  }
}

// ---- 初描画の検出 ----

const sample = document.createElement('canvas')
sample.width = 100
sample.height = 75
const pixels = sample.getContext('2d', { willReadFrequently: true })
let watching = true
/** 描画の直後に、同じ処理の中で画素を読む。後から読むと、WebGL の内容は消えている。 */
function onPresent() {
  if (!watching) return
  let result
  try {
    pixels.drawImage(canvas, 0, 0, 100, 75)
    result = analyzePixels(pixels.getImageData(0, 0, 100, 75).data)
  } catch {
    result = { state: 'unknown', other: 0 }
  }
  if (result.state === 'content' || result.state === 'unknown') {
    watching = false
    host.screen(result)
  }
}

async function main() {
  const { launch } = host
  host.stage('selftest')
  const [check, wasm, font] = await Promise.all([checkReading(launch), launch.assets.wasm, launch.assets.font])
  host.selfTest(check)
  host.stage('krkr')
  const { FS } = await window.createKrkr({
    canvas,
    noInitialRun: true,
    locateFile: name => name,
    instantiateWasm(imports, done) {
      WebAssembly.instantiate(wasm, imports).then(instance => done(instance, wasm), error => host.fail('wasm', error))
      return {}
    },
    print: text => host.log(text, false),
    printErr: text => host.log(text, true),
    onNovelEvent: (kind, text) => host.event(kind, text),
    onNovelPresent: onPresent,
    onAbort: () => host.event('abort', ''),
    onExit: () => host.event('exit', ''),
  }).then(module => {
    window.engine = module
    return module
  })
  Object.assign(window, { Module: { ...input, canvas }, FS })
  host.stage('mount')
  FS.mkdirTree('/fonts')
  FS.writeFile('/fonts/default.ttf', font)
  FS.mkdirTree('/save')
  await mount(FS, launch, check)
  keepSaves(FS, [{ name: 'game', path: GAME }, { name: 'krkr', path: '/save' }], launch.saves)
  FS.chdir(GAME)
  host.stage('krkr')
  host.event('engine-start', '')
  const args = ['-nosel', `-deffont=${launch.assets.fontName}`, '-datapath=/save/', `${GAME}/${launch.project}`.replace(/\/$/, '')]
  window.engine.callMain(args)
}

/** 動作確認用。 */
window.snapshot = () => ({ cacheBytes: cache.bytes, cacheLimit: cache.maxBytes, ...cache.stats, writtenBytes: budget.used, heapBytes: window.engine?.HEAPU8?.length ?? 0 })
main().catch(error => { if (error?.name !== 'ExitStatus') host.fail('krkr', error) })
