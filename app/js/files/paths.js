import { NovelError } from '../core/errors.js'

export const MAX_FILES = 100000

const IGNORED = /(^|\/)(__MACOSX\/|\.DS_Store$)/

export const isIgnored = path => IGNORED.test(path)
export const dirName = path => path.slice(0, Math.max(0, path.lastIndexOf('/')))

const DECOMPOSED = /[^\u0300-\u036f\u3099\u309a][\u0300-\u036f\u3099\u309a]+|[\u1100-\u11ff]+/g

/**
 * 分解された文字（か＋濁点 など）だけを合成する。
 *
 * macOS / iOS は NFD の名前を返すことがあり、Windows の作品は合成済みの名前で開くため、
 * そのままでは「見えているのに開けない」。ただし文字列全体を NFC にすると、CP932 の
 * IBM 拡張漢字（U+FA10「塚」など）まで別の文字へ置き換わるので、結合文字の並びに限定する。
 */
export const composeName = name => name.replace(DECOMPOSED, part => part.normalize('NFC'))

/** ZIP やフォルダから得た名前を、仮想ドライブ内の相対パスにそろえる。 */
export function normalizePath(raw, stage = 'inspect') {
  let path = composeName(raw.replaceAll('\\', '/'))
  while (path.startsWith('./')) path = path.slice(2)
  const invalid = /[:\u0000-\u001f]/.test(path) || path.split('/').some(part => !part || part === '.' || part === '..')
  if (invalid) {
    throw new NovelError(stage, 'invalid-path', `不正なパスが含まれています: ${JSON.stringify(raw.slice(0, 120))}`, {
      hint: '「..」、絶対パス、「:」や制御文字を含む名前は、安全のため扱いません。',
    })
  }
  return path
}

/** 重複と、同じ名前のファイル・フォルダの衝突を拒否する。大文字小文字だけの違いは件数を返す。 */
export function checkCollisions(paths, stage = 'inspect') {
  const files = new Set()
  const dirs = new Set()
  const folded = new Set()
  let caseConflicts = 0
  for (const path of paths) {
    if (files.has(path)) {
      throw new NovelError(stage, 'duplicate-path', `同じパスのファイルが重複しています: ${path}`)
    }
    files.add(path)
    const lower = path.toLowerCase()
    if (folded.has(lower)) caseConflicts++
    folded.add(lower)
    for (let dir = dirName(path); dir && !dirs.has(dir); dir = dirName(dir)) dirs.add(dir)
  }
  for (const dir of dirs) {
    if (files.has(dir)) {
      throw new NovelError(stage, 'path-conflict', `ファイルとフォルダの名前が衝突しています: ${dir}`)
    }
  }
  return { dirs: [...dirs].sort(), caseConflicts }
}

export function assertFileCount(count, stage = 'inspect') {
  if (count > MAX_FILES) {
    throw new NovelError(stage, 'too-many-files', `ファイル数が上限（${MAX_FILES.toLocaleString('ja-JP')} 件）を超えています。`)
  }
}
