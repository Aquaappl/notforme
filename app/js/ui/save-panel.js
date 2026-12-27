// セーブの保存状況の表示と、書き出し・読み込み・削除。
import { BlobReader, BlobWriter, configure, TextWriter, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter } from '../../vendor/zip.js'
import { NovelError } from '../core/errors.js'
import { humanSize } from '../core/format.js'
import { errorName, timestamp } from '../launch/log-book.js'
import { MAX_FILE, MAX_TOTAL, SaveStore } from '../storage/saves.js'

configure({ useWebWorkers: false }) // 小さいので、画面の側で処理する。zip.js が作る Worker は CSP で動かない

const $ = id => document.getElementById(id)
const PROBLEMS = {
  'save-failed': 'セーブを端末に保存できませんでした。終了すると、この後の変更は消えます。端末の空き容量を確かめてください。',
  'save-too-large': '作品が大きなファイルを書いたため、一部は保存できません。',
  'save-restore': '前回のセーブの一部を戻せませんでした。',
}

export class SavePanel {
  constructor({ log }) {
    this.log = log
    this.store = null
  }

  /** 作品を選んだとき。動作テストでは info を渡さない。 */
  async open(info) {
    this.store = info ? await SaveStore.open(info) : null
    this.test = !info
    await this.refresh()
  }

  async refresh() {
    const { store } = this
    $('saveTools').hidden = !store
    const note = $('saveNote')
    const strong = document.createElement('strong')
    if (!store) {
      strong.textContent = 'セーブは残りません。'
      note.replaceChildren(strong, `${this.test ? '' : 'このブラウザの設定（プライベートブラウズなど）では保存できません。'}ゲーム内の変更やセーブは、終了時にすべて消えます。元のファイルは変更しません。`)
      return
    }
    const { count, bytes, latest } = await store.summary()
    strong.textContent = 'セーブは、この端末のブラウザの中に自動で残ります。'
    note.replaceChildren(strong, '元のファイルは変更しません。サイトのデータを消すか、長い間開かないと消えることがあります。大切なセーブは「セーブの管理」から書き出してください。')
    $('saveInfo').textContent = count ? `保存済み: ${count} 件・${humanSize(bytes)}・最後の変更 ${timestamp(latest)}` : 'まだセーブはありません。'
    $('exportSaves').disabled = $('clearSaves').disabled = !count
  }

  /** 起動時に実行画面へ渡すもの。 */
  async launch() {
    $('saveProblem').hidden = true
    const { store, log } = this
    if (!store) return null
    // 長く残してもらえるよう頼む。断られても使える
    navigator.storage?.persist?.().then(kept => log.event('save-persist', { kept }, { stage: 'storage' }), () => {})
    return {
      files: await store.list(),
      maxFile: MAX_FILE,
      maxTotal: MAX_TOTAL,
      write: async change => {
        await store.write(change)
        log.event('saved', { files: change.files.length, removed: change.removed.length, bytes: change.files.reduce((sum, { data }) => sum + data.length, 0) }, { stage: 'storage' })
      },
      onRestored: count => log.event('save-restored', { files: count }, { stage: 'storage' }),
      onError: (code, error) => {
        log.event(code, { cause: error ? errorName(error) : 'none' }, { detail: error?.message, stage: 'storage', level: 'warn' })
        $('saveProblem').textContent = PROBLEMS[code]
        $('saveProblem').hidden = false
      },
    }
  }

  /** @returns {Promise<{blob: Blob, name: string}>} 端末の外へは、利用者が保存や共有をしたときだけ出る */
  async export() {
    const writer = new ZipWriter(new BlobWriter('application/zip'))
    const files = await this.store.list()
    await writer.add('novel05-saves.json', new Uint8ArrayReader(new TextEncoder().encode(JSON.stringify({ format: 1, files: files.map(({ path, mtime }) => ({ path, mtime })) }))))
    for (const [index, { data }] of files.entries()) await writer.add(String(index), new Uint8ArrayReader(data))
    return { blob: await writer.close(), name: `novel05-saves-${timestamp(Date.now()).replaceAll(/[-:]/g, '').replace(' ', '-')}.zip` }
  }

  /** 今のセーブを、書き出したものに置き換える。 */
  async import(blob) {
    const invalid = cause => new NovelError('storage', 'save-import', '書き出したセーブのファイルではないか、壊れています。', { cause })
    let files
    try {
      const entries = new Map((await new ZipReader(new BlobReader(blob)).getEntries()).map(entry => [entry.filename, entry]))
      const { format, files: list } = JSON.parse(await entries.get('novel05-saves.json').getData(new TextWriter()))
      if (format !== 1 || entries.size !== list.length + 1) throw new Error('format')
      if ([...entries.values()].reduce((sum, { uncompressedSize }) => sum + uncompressedSize, 0) > MAX_TOTAL) throw new Error('size')
      files = []
      for (const [index, { path, mtime }] of list.entries()) {
        if (typeof path !== 'string' || !Number.isFinite(mtime)) throw new Error('path')
        files.push({ path, mtime, data: await entries.get(String(index)).getData(new Uint8ArrayWriter(), { checkSignature: true }) })
      }
    } catch (error) {
      throw invalid(error)
    }
    await this.store.write({ files, replace: true })
    return files.length
  }
}
