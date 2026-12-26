import { NovelError } from '../core/errors.js'
import { isIgnored, normalizePath } from './paths.js'

const toEntry = (path, file) => ({ path: normalizePath(path, 'select'), blob: file, mtime: file.lastModified })

/** <input webkitdirectory> の結果。先頭の選択フォルダ名は取り除く。 */
export function fromFileList(list) {
  const files = [...list]
  if (!files.length) throw new NovelError('select', 'empty', 'フォルダにファイルがありません。')
  const flat = files.length > 0 && files.every(file => !file.webkitRelativePath)
  const entries = files
    .map(file => [file.webkitRelativePath.split('/').slice(1).join('/') || file.name, file])
    .filter(([path]) => !isIgnored(path))
    .map(([path, file]) => toEntry(path, file))
  // iOS 18.4 より前の Safari はフォルダ選択に対応せず、階層のないファイルだけが届く。
  return { files: entries, flat }
}

const fileOf = entry => new Promise((resolve, reject) => entry.file(resolve, reject))
const readBatch = reader => new Promise((resolve, reject) => reader.readEntries(resolve, reject))

async function walk(entry, path, out, signal) {
  signal?.throwIfAborted()
  if (entry.isFile) {
    if (!isIgnored(path)) out.push(toEntry(path, await fileOf(entry)))
    return
  }
  const reader = entry.createReader()
  for (let batch; (batch = await readBatch(reader)).length;) {
    for (const child of batch) await walk(child, path ? path + '/' + child.name : child.name, out, signal)
  }
}

/** ドロップされた1つのフォルダ。DataTransfer はイベント中しか読めないため、最初に同期で取り出す。 */
export function fromDrop(items, signal) {
  const root = items.length === 1 ? items[0].webkitGetAsEntry?.() : null
  if (!root?.isDirectory) {
    throw new NovelError('select', 'not-a-folder', 'フォルダを1つだけドロップしてください。ZIP は「ZIP / ZIP64 を選択」から開いてください。')
  }
  const files = []
  return walk(root, '', files, signal).then(() => ({ files, flat: false }))
}
