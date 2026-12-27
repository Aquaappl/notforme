// 作品が書いたセーブと設定を、この端末のブラウザの中に残す。外部へは送らない。
import { SCOPE } from './scope.js'

const NAME = `novel05-saves-${SCOPE}`
export const MAX_FILE = 16 * 1048576
export const MAX_TOTAL = 128 * 1048576
export const MAX_FILES = 10000

const done = request => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result)
  request.onerror = () => reject(request.error)
})

let opening = null
export function database() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1)
    request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: ['work', 'path'] })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('blocked'))
  })
  opening.catch(() => { opening = null })
  return opening
}

async function digest(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(hash).subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** 作品を見分ける値。EXE の名前と大きさに、大きなファイル 2 つの名前と大きさを加える。エンジンの EXE だけが同じ別の作品と混ぜない。 */
export const workKey = ({ exes, landmarks }) => digest([...exes.map(({ path, size }) => path + '#' + size).sort(), ...landmarks].join('|'))

const range = work => IDBKeyRange.bound([work, ''], [work, '\uffff'])

/** 1 つの作品のセーブ。path は「場所:相対パス」。 */
export class SaveStore {
  /** 使えない（保存を禁止している、など）ときは null。 */
  static async open(info) {
    try {
      const store = new SaveStore()
      store.work = await workKey(info)
      store.db = await database()
      await store.list()
      return store
    } catch {
      return null
    }
  }

  /** @returns {Promise<{path: string, data: Uint8Array, mtime: number}[]>} */
  list() {
    return done(this.db.transaction('files').objectStore('files').getAll(range(this.work)))
  }

  /** 1 回分の変更をまとめて書く。途中で失敗したら、どれも書かれない。 */
  write({ files = [], removed = [], replace = false }) {
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction('files', 'readwrite')
      const store = transaction.objectStore('files')
      transaction.oncomplete = () => resolve()
      transaction.onerror = transaction.onabort = () => reject(transaction.error)
      if (replace) store.delete(range(this.work))
      for (const path of removed) store.delete([this.work, path])
      for (const { path, data, mtime } of files) store.put({ work: this.work, path, data, mtime })
    })
  }

  clear() {
    return this.write({ replace: true })
  }

  async summary() {
    const files = await this.list()
    return { count: files.length, bytes: files.reduce((sum, { data }) => sum + data.length, 0), latest: Math.max(0, ...files.map(({ mtime }) => mtime)) }
  }
}
