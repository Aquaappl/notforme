// 起動設定の記憶。利用者が選んだときだけ、このブラウザの localStorage に保存する。
import { defaultMode } from './engine-support.js'

const PREFIX = 'novel04-profile-'

const exeKey = exes => exes.map(({ path, size }) => path + '#' + size).sort().join('|')

async function digest(text) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(hash).subarray(0, 16), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** NOVEL 03 と同じ計算。以前の設定を引き継ぐためだけに使う。 */
export function legacyKey(exes) {
  let hash = 0
  for (const char of exeKey(exes)) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0
  return 'novel-v1-' + hash
}

function parse(text) {
  try {
    const value = JSON.parse(text)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

function fromLegacy(old) {
  if (!old?.last) return null
  const items = {}
  for (const [path, pref] of Object.entries(old)) {
    if (path !== 'last' && pref && typeof pref === 'object') items[path] = { dir: pref.dir ?? '@auto', args: pref.args ?? '' }
  }
  return { last: old.last, items }
}

export const defaults = () => ({ dir: '@auto', args: '', japanese: true, mode: defaultMode() })

export class Profile {
  static async load(exes, storage = globalThis.localStorage) {
    const profile = new Profile()
    profile.storage = storage
    profile.key = PREFIX + await digest(exeKey(exes))
    profile.legacy = legacyKey(exes)
    let saved = null
    try {
      saved = parse(storage.getItem(profile.key)) ?? fromLegacy(parse(storage.getItem(profile.legacy)))
    } catch {
      // 保存領域が使えない環境では、記憶なしとして続ける
    }
    profile.last = typeof saved?.last === 'string' ? saved.last : ''
    profile.items = saved?.items && typeof saved.items === 'object' ? saved.items : {}
    return profile
  }

  get(path) {
    const item = Object.hasOwn(this.items, path) ? this.items[path] : null
    return { ...defaults(), ...item }
  }

  /** @returns {boolean} 保存できたか */
  save(path, settings) {
    this.last = path
    this.items = { ...this.items, [path]: settings }
    try {
      this.storage.setItem(this.key, JSON.stringify({ last: this.last, items: this.items }))
      this.storage.removeItem(this.legacy)
      return true
    } catch {
      return false
    }
  }

  forget() {
    this.last = ''
    this.items = {}
    try {
      this.storage.removeItem(this.key)
      this.storage.removeItem(this.legacy)
    } catch {
      // 保存領域が使えない環境では、消すものもない
    }
  }
}

/** 引数欄は 1 行に 1 つ。空白を含んでもそのまま 1 つの引数になる。 */
export const parseArgs = text => text.split(/\r?\n/).filter(Boolean)
