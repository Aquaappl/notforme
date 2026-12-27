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

/** Windows から見た画面の大きさ。広いほど鮮明だが、描く量が増える。最初のものが既定。 */
export const DESKTOPS = ['800x600', '1024x768', '1280x720']

export const defaults = () => ({ dir: '@auto', args: '', japanese: true, textInput: true, mode: defaultMode(), desktop: DESKTOPS[0] })

/** サイトのデータ保存を禁止しているブラウザでは、localStorage を参照しただけで例外になる。 */
function browserStorage() {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

/**
 * 記憶は補助の機能なので、読み書きも削除も、失敗を理由に選択や起動を止めない。
 * 使えないことは available と戻り値で伝え、画面に表示する。
 */
export class Profile {
  static async load(exes, storage = browserStorage()) {
    const profile = new Profile()
    profile.storage = storage
    profile.available = false
    let saved = null
    try {
      profile.key = PREFIX + await digest(exeKey(exes))
      profile.legacy = legacyKey(exes)
      saved = parse(storage.getItem(profile.key)) ?? fromLegacy(parse(storage.getItem(profile.legacy)))
      profile.available = true
    } catch {
      // 記憶なしとして続ける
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
    if (!this.available) return false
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

  /** @returns {boolean} 記憶が残っていないと言えるか */
  forget() {
    this.last = ''
    this.items = {}
    if (!this.available) return true
    try {
      this.storage.removeItem(this.key)
      this.storage.removeItem(this.legacy)
      return true
    } catch {
      return false
    }
  }
}

/** 引数欄は 1 行に 1 つ。空白を含んでもそのまま 1 つの引数になる。 */
export const parseArgs = text => text.split(/\r?\n/).filter(Boolean)
