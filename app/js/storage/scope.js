// 同じオリジン（*.github.io）を別の公開ページと共有するため、保存名に公開パスを含める。
const base = new URL('../../', import.meta.url).pathname
export const SCOPE = base.split('/').filter(Boolean).join('-') || 'root'
export const ROOT_DIR = `novel04-${SCOPE}`
export const LEGACY_FILE = `novel03-${SCOPE}.tmp`
export const DATA_FILE = 'data.bin'
export const SESSIONS_PATH = [ROOT_DIR, 'sessions']
export const RUNTIME_PATH = [ROOT_DIR, 'runtime']

export const lockName = suffix => `${ROOT_DIR}:${suffix}`

/** API の有無だけでは分からない。プライベートブラウズの Safari は、呼び出した時点で失敗する。 */
export async function opfsAvailable() {
  try {
    await navigator.storage.getDirectory()
    return true
  } catch {
    return false
  }
}

export async function openDir(path, { create = false } = {}) {
  let dir = await navigator.storage.getDirectory()
  for (const part of path) dir = await dir.getDirectoryHandle(part, { create })
  return dir
}
