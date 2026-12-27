// 端末のキーボードで入力し、「送信」を押したときだけ作品へ送る入力欄。
const $ = id => document.getElementById(id)

const KEEP = '入力した内容は残しています。'
const RESULTS = {
  sent: '送信しました。作品の画面で確かめてください。',
  busy: '前の文字を送信しています。',
  'not-running': '作品が動いていないため、送信できません。' + KEEP,
  'too-long': '一度に送れるのは 200 文字までです。分けて送信してください。' + KEEP,
  'helper-off': '日本語と一部の記号（" と @）を送る機能が動いていません。半角の英数字だけなら送信できます。使うには、終了して「詳しい設定」の「日本語の文字入力を使う」を確かめてください。' + KEEP,
  'helper-starting': '日本語を送る準備ができていません。作品の画面が出てから、もう一度送信してください。' + KEEP,
  'no-window': '送り先のウィンドウがありません。作品の入力欄を選んでから、もう一度送信してください。' + KEEP,
  'no-answer': '送信できたか確かめられませんでした。作品の画面に入力されていなければ、もう一度送信してください。' + KEEP,
  'already-sent': '前回の送信で、すでに届いていました。二重に入れないよう、今回は送っていません。もう一度入れるには、もう一度送信してください。' + KEEP,
  partial: '途中までしか入力できませんでした。作品の画面を見て、入った文字を消してから、もう一度送信してください。' + KEEP,
  failed: '作品が文字を受け取りませんでした。もう一度送信してください。' + KEEP,
}

/**
 * @param {import('./text-sender.js').TextSender} sender
 * @param {{log: import('../launch/log-book.js').LogBook, onToggle: (open: boolean) => void}} options
 */
export function setupComposer(sender, { log, onToggle }) {
  const form = $('composer')
  const field = $('composerText')
  let composing = false

  const say = (kind, text) => {
    $('composerResult').dataset.kind = kind
    $('composerResult').textContent = text
  }

  // 変換中の文字は送らない。終了の通知が来ない場合に備え、通常の入力とフォーカスの移動でも解除する。
  field.addEventListener('compositionstart', () => { composing = true })
  field.addEventListener('compositionend', () => { composing = false })
  field.addEventListener('input', event => { composing = event.isComposing })
  field.addEventListener('blur', () => { composing = false })
  field.addEventListener('keydown', event => {
    // Safari は、変換を確定する Enter を確定後のキーとして届ける。keyCode 229 で見分ける
    if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault()
  })

  // 時間切れの後で、番号の一致する応答が届いた。送り直して二重に入ることを防ぐ
  sender.onLate = (text, result) => {
    const sent = result === 'sent' || result === 'already-sent'
    log.event('text-late-result', { result }, { stage: 'input', level: sent ? 'info' : 'warn' })
    if (field.value !== text || composing) return
    if (!sent) return say('error', RESULTS[result])
    field.value = ''
    say('ok', '前回の文字は、遅れて届きました。作品の画面で確かめてください。')
  }

  form.onsubmit = async event => {
    event.preventDefault()
    if (composing) return say('warn', '変換中です。文字を確定してから送信してください。')
    const text = field.value
    if (!text) return say('warn', '送信する文字を入力してください。')
    if (sender.busy) return say('warn', RESULTS.busy)
    say('info', '送信しています…')
    $('sendText').setAttribute('aria-disabled', 'true')
    let result
    try {
      result = await sender.send(text)
    } catch (error) {
      log.exception(error, { stage: 'input' })
      result = 'failed'
    }
    $('sendText').removeAttribute('aria-disabled')
    // 内容も長さも記録しない
    if (result === 'sent') log.event('text-sent', {}, { stage: 'input' })
    else log.event('text-not-sent', { reason: result }, { level: 'warn', stage: 'input' })
    if (result === 'sent' && field.value === text) field.value = ''
    say(result === 'sent' ? 'ok' : 'error', RESULTS[result])
  }

  // 押してもキーボードを閉じない
  for (const button of form.querySelectorAll('button')) button.addEventListener('pointerdown', event => event.preventDefault())

  function toggle(open) {
    form.hidden = !open
    $('openComposer').setAttribute('aria-expanded', String(open))
    composing = false
    onToggle(open)
    if (!open) return
    say('info', '')
    field.focus() // iOS は、ボタンの操作の中で同期的に呼んだときだけキーボードを開く
  }
  $('closeComposer').onclick = () => toggle(false)

  return {
    toggle,
    get open() { return !form.hidden },
    /** 終了時。前の作品へ入力した内容を残さない。 */
    clear() {
      field.value = ''
      if (!form.hidden) toggle(false)
    },
  }
}
