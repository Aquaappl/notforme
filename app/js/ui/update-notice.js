// 表示している HTML、読み込んだ処理、公開中の版が食い違っていないかを確かめ、更新を案内する。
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

/** @param {{log: import('../launch/log-book.js').LogBook, manifest: Promise<{commit: string}>}} options */
export function watchVersion({ log, manifest }) {
  const $ = id => document.getElementById(id)
  const html = document.querySelector('meta[name=novel-build]').content
  let checked = -Infinity
  let shown = ''
  let target = ''

  async function check() {
    if (document.hidden || performance.now() - checked < INTERVAL) return
    checked = performance.now()
    const { commit: loaded } = await manifest
    let latest = ''
    try {
      // 公開中の版。端末や途中のキャッシュに残った答えは使わない
      const response = await fetch('build.json?t=' + Date.now(), { cache: 'no-store' })
      if (response.ok) latest = (await response.json()).commit
    } catch {
      // 通信できないときは、手元のファイルどうしだけを比べる
    }
    target = latest || loaded
    const state = compareVersions({ html, loaded, latest })
    $('update').hidden = !state
    $('updateText').textContent = TEXTS[state] ?? ''
    if (state && state !== shown) log.event('version', { state, html: html || 'none', loaded, latest: latest || 'unknown' }, { stage: 'page', level: 'warn' })
    shown = state
  }

  // 同じ URL を開き直すと、残っている HTML がまた使われることがある。版を付けた URL なら取り直しになる
  $('updateNow').onclick = () => location.replace('?v=' + encodeURIComponent(target))
  const quietly = () => check().catch(() => {}) // build.json を読めないことは、main.js が知らせる
  document.addEventListener('visibilitychange', quietly)
  addEventListener('pageshow', quietly)
  quietly()
}
