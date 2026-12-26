import { NovelError } from '../core/errors.js'
import { DATA_FILE, LEGACY_FILE, lockName, opfsAvailable, openDir, ROOT_DIR, RUNTIME_PATH, SESSIONS_PATH } from './scope.js'

/**
 * Web Locks で名前を確保する。取れなければ null、取れたら解放関数を返す。
 * ロックはタブが閉じる・落ちると自動で外れるので、残骸の判定に使える。
 *
 * サイトのデータ保存を禁止しているブラウザでは、API があっても要求が SecurityError になる。
 * 排他は安全のための補助なので起動は止めず、API がない場合と同じく unavailable を返す。
 */
export function tryLock(name, unavailable = () => {}) {
  if (!navigator.locks) return Promise.resolve(unavailable)
  return new Promise(resolve => {
    navigator.locks
      .request(lockName(name), { ifAvailable: true }, lock => {
        if (!lock) return resolve(null)
        return new Promise(release => resolve(release))
      })
      .catch(() => resolve(unavailable))
  })
}

async function removeIfExists(dir, name) {
  // 直前に終了した Worker のハンドルが解放されるまで、削除が拒否されることがある。
  for (let attempt = 0; ; attempt++) {
    try {
      return await dir.removeEntry(name, { recursive: true })
    } catch (error) {
      if (error.name === 'NotFoundError') return
      if (attempt >= 10) throw error
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
}

/**
 * 選択 1 回ごとの一時領域。タブごとに別フォルダを使い、使用中はロックを保持する。
 * NOVEL 03 は 1 つのファイルを全タブで共有し、展開が終わるとロックを外していたため、
 * 別タブの展開や削除で実行中のデータが消えることがあった。
 */
export class SessionStore {
  constructor(id, release) {
    this.id = id
    this.path = [...SESSIONS_PATH, id]
    this.release = release
  }

  static async create() {
    if (!(await opfsAvailable())) {
      throw new NovelError('storage', 'opfs-unavailable', 'このブラウザ、またはプライベートブラウズでは一時領域を使えません。', {
        hint: '通常のタブで開き直すか、無圧縮 ZIP64 またはフォルダを使用してください。',
      })
    }
    const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), byte => byte.toString(16).padStart(2, '0')).join('')
    const release = await tryLock('session:' + id)
    return new SessionStore(id, release)
  }

  async file() {
    const dir = await openDir(this.path)
    return (await dir.getFileHandle(DATA_FILE)).getFile()
  }

  async dispose() {
    try {
      const dir = await openDir(SESSIONS_PATH).catch(() => null)
      if (dir) await removeIfExists(dir, this.id)
    } finally {
      this.release()
    }
  }
}

/** どのタブも使っていない一時データを消す。使用中のものは残し、その数を返す。 */
export async function sweepSessions() {
  if (!(await opfsAvailable())) return { removed: 0, inUse: 0 }
  const root = await navigator.storage.getDirectory()
  let removed = 0
  let inUse = 0
  const legacy = await tryLockLegacy()
  if (legacy) {
    try {
      await root.removeEntry(LEGACY_FILE)
      removed++
    } catch {
      // NOVEL 03 の残骸がなければ何もしない
    } finally {
      legacy()
    }
  }
  const sessions = await openDir(SESSIONS_PATH).catch(() => null)
  if (!sessions) return { removed, inUse }
  const names = []
  for await (const name of sessions.keys()) names.push(name)
  for (const name of names) {
    // Web Locks が使えないと使用中かどうか分からないため、自動では消さない。
    const release = await tryLock('session:' + name, null)
    if (!release) {
      inUse++
      continue
    }
    try {
      await removeIfExists(sessions, name)
      removed++
    } finally {
      release()
    }
  }
  return { removed, inUse }
}

function tryLockLegacy() {
  if (!navigator.locks) return null
  return new Promise(resolve => {
    navigator.locks
      .request(LEGACY_FILE, { ifAvailable: true }, lock => (lock ? new Promise(release => resolve(release)) : resolve(null)))
      .catch(() => resolve(null))
  })
}

export async function removeRuntimeCache() {
  if (!(await opfsAvailable())) return
  const root = await openDir([ROOT_DIR]).catch(() => null)
  if (root) await removeIfExists(root, RUNTIME_PATH.at(-1))
}
