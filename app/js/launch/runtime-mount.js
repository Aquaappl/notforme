// 実行用 iframe の中で動く。Boxedwine の shell から呼ばれ、仮想ドライブを用意する。
import { NovelError } from '../core/errors.js'
import { humanSize, MiB } from '../core/format.js'
import { dirName } from '../files/paths.js'
import { crossCheck, testKnownBytes } from '../drive/selftest.js'
import { BlockCache, mountFile, Source, WriteBudget } from '../drive/vdrive.js'
import { keepSaves } from '../drive/keeper.js'
import { HELPER_DIR } from '../input/text-sender.js'
import { MEMORY_FALLBACK_LIMIT } from './limits.js'
import { ScreenWatch } from './screen-watch.js'

const host = parent.novelHost
// Boxedwine が入力の処理を登録する前に、親ページの処理をつなぐ
host.attach(window)
addEventListener('error', event => host.fault(event.error, { message: event.message, filename: event.filename, line: event.lineno }))
addEventListener('unhandledrejection', event => host.fault(event.reason, {}))
const cache = new BlockCache()
const budget = new WriteBudget()
let rangeReadable = false
const reported = new Set()

const onError = kind => (type, error) => {
  // 同じ失敗でログが埋まらないよう、種類ごとに最初の 1 回だけ知らせる。
  if (reported.has(kind + type)) return
  reported.add(kind + type)
  host.driveError(type, error)
}

/** 実際に読むのと同じ window で、既知のバイト列と選択された実ファイルを確かめる。 */
async function diagnose(files, program) {
  const known = testKnownBytes()
  if (!known.ok) return { ...known, offsets: [] }
  const largest = files.reduce((a, b) => (b.blob.size > a.blob.size ? b : a))
  const targets = new Set([largest, files.find(file => file.path === program) ?? largest])
  let offsets = []
  for (const file of targets) {
    const result = await crossCheck(file.blob)
    if (!result.ok) return result
    if (result.offsets.length > offsets.length) offsets = result.offsets
  }
  return { ok: true, reason: '', offsets }
}

export async function mountFiles(FS, Config) {
  const { files, program, inputHelper } = host.launch
  host.stage('selftest')
  const check = await diagnose(files, program)
  rangeReadable = check.ok
  host.selfTest(check)

  const total = files.reduce((sum, file) => sum + file.blob.size, 0)
  if (!check.ok && total > MEMORY_FALLBACK_LIMIT) {
    throw new NovelError('selftest', 'sync-read-unavailable', `このブラウザではファイルを正しく範囲読み込みできません（${check.reason}）。`, {
      hint: `${humanSize(MEMORY_FALLBACK_LIMIT)} 以下の作品なら、全体をメモリに読み込む方式で試せます。iOS / Safari の更新、または別のブラウザもお試しください。`,
    })
  }

  host.stage('mount')
  FS.mkdirTree(Config.d_drive)
  if (inputHelper) {
    FS.mkdirTree(HELPER_DIR)
    FS.writeFile(HELPER_DIR + '/novel-input.exe', new Uint8Array(inputHelper))
    FS.writeFile(HELPER_DIR + '/text.bin', new Uint8Array(0))
  }
  const made = new Set([''])
  for (const [index, { path, blob, mtime }] of files.entries()) {
    const dir = dirName(path)
    if (!made.has(dir)) {
      FS.mkdirTree(Config.d_drive + '/' + dir)
      made.add(dir)
    }
    const bytes = check.ok ? null : new Uint8Array(await blob.arrayBuffer())
    mountFile(FS, Config.d_drive + '/' + path, new Source(blob, bytes), { cache, budget, mtime, onError: onError('game') })
    if (index % 2000 === 1999) {
      host.stage('mount', { done: index + 1, total: files.length })
      await new Promise(resolve => setTimeout(resolve))
    }
  }
  // 作品のフォルダのほか、Windows のユーザーフォルダ（ドキュメント、AppData など）に書く作品も多い
  keepSaves(FS, [
    { name: 'game', path: Config.d_drive },
    { name: 'users', path: '/root/home/username/.wine/drive_c/users', skip: /[:/](Temp|INetCache|INetCookies|History|Recent|Start Menu)(\/|$)|\.lnk$/i },
  ], host.launch.saves)
}

/** Wine の実行環境。端末内の File があれば範囲読み込みし、なければ従来どおり全体を読み込む。 */
export async function mountWineImage(FS, Config, loadIntoMemory) {
  const { wineImage } = host.launch
  host.stage('runtime')
  // OPFS の検査済みイメージだけを直接読む。ゲームや Wasm ヒープに全体を複製しない。
  let bytes = null
  if (host.launch.preloadWine && wineImage && wineImage.size <= 100 * MiB && wineImage.size === host.launch.image.size) {
    try {
      const buffer = await wineImage.arrayBuffer()
      if (buffer.byteLength === wineImage.size) bytes = new Uint8Array(buffer)
    } catch {
      // 先読みできない環境では通常の経路を使う。
    }
  }
  if (bytes) {
    mountFile(FS, '/' + Config.rootZipFile, new Source(wineImage, bytes), { cache, budget, onError: onError('wine') })
    host.imageMode('preloaded')
  } else if (wineImage && rangeReadable && (await crossCheck(wineImage)).ok) {
    mountFile(FS, '/' + Config.rootZipFile, new Source(wineImage), { cache, budget, onError: onError('wine') })
    host.imageMode('range')
  } else {
    await loadIntoMemory()
    host.imageMode('memory')
  }
  host.stage('wine')
  const watch = new ScreenWatch(document, result => host.screen(result))
  addEventListener('pagehide', () => watch.stop())
}

/** 動作確認用。テストと端末内ログから、キャッシュと書き込みの量を見る。 */
export const snapshot = () => ({
  cacheBytes: cache.bytes,
  cacheLimit: cache.maxBytes,
  ...cache.stats,
  writtenBytes: budget.used,
  rangeReadable,
})
