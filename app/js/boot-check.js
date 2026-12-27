// 古い Safari では main.js（ES モジュール）を解釈できず、何も起きない画面になる。
// 古い構文だけで書き、読み込み後も準備が終わっていなければ理由を表示する。
addEventListener('load', function () {
  setTimeout(function () {
    if (window.novelReady) return
    var message = document.getElementById('message')
    message.hidden = false
    document.getElementById('loading').hidden = true
    message.setAttribute('data-kind', 'error')
    message.textContent = 'このブラウザでは起動できません。iOS 18.4 / Safari 18.4 以降に更新するか、ページを再読み込みしてください。'
  }, 1500)
})
