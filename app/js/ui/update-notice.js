// 表示している HTML、読み込んだ処理、公開中の版が食い違っていないかを確かめ、更新を案内する。
import { loadedBuild } from '../core/site.js'

const INTERVAL = 60000

/** @returns {'' | 'mixed' | 'outdated'} */
export function compareVersions({ html, loaded, latest }) {
  if (html !== loaded) return 'mixed'
  return latest && latest !== loaded ? 'outdated' : ''
}

const TEXTS = {
  mixed: '画面と処理の版が食い違っています。正しく動かないことがあるので、更新してください。',
  outdated: '新しい版が公開されています。',
}

/**
 * ほかの配信ファイルを読めなくても案内できるよう、build.json の読み込みの成否には依存しない。
 * @param {{log: import('../launch/log-book.js').LogBook}} options
 * @returns {() => void} 間隔を空けずに確かめ直す。配信ファイルを読めなかったときに呼ぶ
 */
export function watchVersion({ log }) {
  const $ = id => document.getElementById(id)
  const html = document.querySelector('meta[name=novel-build]').content
  const loaded = loadedBuild()
  let checked = -Infinity
  let shown = ''
  let latest = ''

  async function check() {
    checked = performance.now()
    try {
      // 公開中の版。端末や途中のキャッシュに残った答えは使わない
      const response = await fetch('build.json?t=' + Date.now(), { cache: 'no-store' })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      latest = (await response.json()).commit
    } catch {
      checked = -Infinity // 通信できないときは、手元のファイルどうしだけを比べ、次の機会に確かめ直す
    }
    const state = compareVersions({ html, loaded, latest })
    $('update').hidden = !state
    $('updateText').textContent = TEXTS[state] ?? ''
    if (state && state !== shown) log.event('version', { state, html: html || 'none', loaded, latest: latest || 'unknown' }, { stage: 'page', level: 'warn' })
    shown = state
  }

  // 同じ URL を開き直すと、残っている HTML がまた使われることがある。版を付けた URL なら取り直しになる
  $('updateNow').onclick = () => location.replace('?v=' + encodeURIComponent(latest || loaded))
  const occasionally = () => { if (!document.hidden && performance.now() - checked >= INTERVAL) check() }
  document.addEventListener('visibilitychange', occasionally)
  addEventListener('pageshow', occasionally)
  check()
  return check
}
