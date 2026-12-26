// ログの画面。ホーム、エラー表示、実行中、終了後のどこからでも開ける。
import { timestamp } from '../launch/log-book.js'
import { canShareFiles, copyText, saveText, selectAll, shareText } from './export-text.js'

const $ = id => document.getElementById(id)
const NAMES = { public: '公開用', local: '端末内用' }

const MANUAL = '下の内容を選択した状態にしました。長押しして「コピー」を選んでください。'
const RESULTS = {
  copy: {
    done: 'コピーしました。',
    denied: 'コピーできませんでした（ブラウザが許可しませんでした）。' + MANUAL,
    unsupported: 'コピーできませんでした（このブラウザはコピーの機能に対応していません）。' + MANUAL,
    failed: 'コピーできませんでした。' + MANUAL,
  },
  save: {
    done: '保存を始めました。確認が出たら「ダウンロード」を選んでください。',
    denied: '保存できませんでした（ブラウザが許可しませんでした）。コピーをお使いください。',
    failed: '保存できませんでした。コピーをお使いください。',
  },
  share: {
    done: '共有先へ渡しました。',
    cancelled: '共有を取りやめました。どこにも送っていません。',
    denied: '共有できませんでした（ブラウザが許可しませんでした）。保存かコピーをお使いください。',
    unsupported: 'このブラウザは、ファイルの共有に対応していません。保存かコピーをお使いください。',
    failed: '共有できませんでした。保存かコピーをお使いください。',
  },
}

/**
 * @param {import('../launch/log-book.js').LogBook} log
 * @param {{environment: () => string, onClose: () => void}} options
 */
export function setupLogPanel(log, { environment, onClose }) {
  const dialog = $('logDialog')
  const field = $('logText')
  let shown = 0 // 表示している内容を作った時点の log.added

  const kind = () => document.querySelector('[name=logKind]:checked').value
  const fileName = () => `novel04-log-${kind()}-${timestamp(Date.now()).replaceAll(/[-:]/g, '').replace(' ', '-')}.txt`

  function say(result, text) {
    $('logResult').dataset.kind = result === 'done' ? 'ok' : result === 'cancelled' ? 'info' : 'error'
    $('logResult').textContent = text
  }

  function render() {
    const type = kind()
    shown = log.added
    field.value = type === 'local' ? log.localText(environment()) : log.publicText(environment())
    field.scrollTop = field.scrollHeight
    $('localWarning').hidden = type !== 'local'
    for (const [id, label] of [['copyLog', 'をコピー'], ['saveLog', 'を .txt で保存'], ['shareLog', 'を共有']]) $(id).textContent = NAMES[type] + label
    $('refreshLog').hidden = true
    say('info', '')
  }

  // 選択中の文字や読んでいる位置を壊さないよう、表示中の内容は勝手に書き換えず、件数だけを知らせる。
  log.onAdd = () => {
    if (!dialog.open) return
    $('refreshLog').textContent = `新しい記録 ${log.added - shown} 件を表示`
    $('refreshLog').hidden = false
  }

  const run = (action, perform) => async () => {
    const result = await perform()
    say(result, RESULTS[action][result] ?? RESULTS[action].failed)
    if (action === 'copy' && result !== 'done') selectAll(field)
  }

  $('refreshLog').onclick = () => {
    render()
    field.focus({ preventScroll: true }) // 押したボタンが消えるので、フォーカスの行き先を決めておく
  }
  for (const radio of document.querySelectorAll('[name=logKind]')) radio.onchange = render
  $('copyLog').onclick = run('copy', () => copyText(field))
  $('saveLog').onclick = run('save', () => saveText(field.value, fileName()))
  $('shareLog').onclick = run('share', () => shareText(field.value, fileName()))
  $('shareLog').hidden = !canShareFiles()
  $('closeLog').onclick = () => dialog.close()
  dialog.onclose = () => {
    field.value = '' // 端末内用の内容を、閉じた後まで残さない
    onClose()
  }

  return function open() {
    document.querySelector('[name=logKind][value=public]').checked = true
    dialog.showModal()
    render()
  }
}
