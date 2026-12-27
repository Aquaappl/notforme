import { NovelError } from '../core/errors.js'
import { assertFileCount, checkCollisions } from './paths.js'
import { guessFormats, guessRole, ROLES } from './classify.js'
import { inspectExe } from './pe.js'

/**
 * @typedef {{path: string, blob: Blob | import('../core/file-range.js').FileRange, mtime?: number}} GameFile
 * @param {GameFile[]} files
 */
export async function inspectFiles(files) {
  assertFileCount(files.length)
  if (!files.length) throw new NovelError('inspect', 'empty', 'ファイルがありません。')
  const paths = files.map(file => file.path)
  const { dirs, caseConflicts } = checkCollisions(paths)
  const exes = []
  for (const { path, blob } of files) {
    if (!/\.exe$/i.test(path)) continue
    exes.push({ path, size: blob.size, role: guessRole(path), ...await inspectExe(blob) })
  }
  exes.sort((a, b) => ROLES.indexOf(a.role) - ROLES.indexOf(b.role) || (a.path < b.path ? -1 : 1))
  // EXE がなくても、吉里吉里のデータがあれば吉里吉里モードで試せる
  if (!exes.length && !paths.some(path => /(\.xp3|(^|\/)startup\.tjs)$/i.test(path))) throw new NovelError('inspect', 'no-exe', 'EXE が見つかりません。')
  return {
    count: files.length,
    bytes: files.reduce((sum, file) => sum + file.blob.size, 0),
    largest: files.reduce((a, b) => (b.blob.size > a.blob.size ? b : a)),
    // 作品を見分ける目印。大きいほうから 2 つの名前と大きさ
    landmarks: [...files].sort((a, b) => b.blob.size - a.blob.size || (a.path < b.path ? -1 : 1)).slice(0, 2).map(({ path, blob }) => path.split('/').pop() + '#' + blob.size),
    formats: guessFormats(paths),
    dirs: ['', ...dirs],
    caseConflicts,
    exes,
  }
}
