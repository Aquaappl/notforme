// 実行画面を、アドレスバーや画面上のキーボードを除いた「見えている範囲」に合わせる。
//
// iOS の Safari では、キーボードを開いても dvh や position: fixed の範囲は変わらず、入力欄が隠れる。
// 見えている範囲は VisualViewport からだけ分かる。

/** @param {HTMLElement} stage @param {() => void} onChange 表示の大きさが変わった */
export function followViewport(stage, onChange) {
  const view = window.visualViewport
  const update = () => {
    // 利用者が指で拡大している間は、画面を縮めない
    const zoomed = !view || Math.abs(view.scale - 1) > 0.01
    const covered = !zoomed && innerHeight - view.height > 1
    stage.style.height = covered ? `${view.height}px` : ''
    stage.style.top = !zoomed && view.offsetTop > 0 ? `${view.offsetTop}px` : ''
    onChange()
  }
  view?.addEventListener('resize', update)
  view?.addEventListener('scroll', update)
  addEventListener('resize', update)
  new ResizeObserver(onChange).observe(stage.querySelector('#screen'))
  return update
}
