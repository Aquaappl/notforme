// 文字列のコピー、.txt 保存、共有。送り先は利用者が選んだものだけで、自動では送信しない。
//
// どれも、結果を固定の識別子で返す。
//   done / cancelled（利用者が取りやめた）/ denied（ブラウザが拒否した）/ unsupported（機能がない）/ failed

const REVOKE_AFTER = 60000 // iOS は確認画面の後で読みに来るため、少し待ってから解放する

const reason = error => ({ AbortError: 'cancelled', NotAllowedError: 'denied', SecurityError: 'denied' })[error?.name] ?? 'failed'

/** @param {HTMLTextAreaElement} field 内容を持つ欄。新しい API が使えないときは、この欄を選択してコピーする */
export async function copyText(field, { clipboard = navigator.clipboard, doc = document } = {}) {
  let result = 'unsupported'
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(field.value)
      return 'done'
    } catch (error) {
      result = reason(error)
    }
  }
  selectAll(field)
  try {
    if (doc.execCommand('copy')) return 'done'
  } catch {
    // 下で、最初の失敗の理由を返す
  }
  return result
}

/** 手動でコピーできるよう、全体を選択した状態にする。 */
export function selectAll(field) {
  field.focus({ preventScroll: true })
  field.setSelectionRange(0, field.value.length) // iOS では select() だけだと選択されないことがある
}

// 先頭の BOM は、iOS の「ファイル」などが日本語の文字コードを取り違えないようにするため。
const textFile = (text, name) => new File(['\ufeff' + text], name, { type: 'text/plain;charset=utf-8' })

export const saveText = (text, name, options) => saveBlob(textFile(text, name), name, options)

export function saveBlob(blob, name, { doc = document, urls = URL, later = setTimeout } = {}) {
  let url
  try {
    url = urls.createObjectURL(blob)
    const link = doc.createElement('a')
    link.href = url
    link.download = name
    link.hidden = true
    doc.body.append(link)
    link.click()
    link.remove()
    return 'done'
  } catch (error) {
    return reason(error)
  } finally {
    if (url) later(() => urls.revokeObjectURL(url), REVOKE_AFTER)
  }
}

export function canShareFiles(nav = navigator) {
  try {
    return Boolean(nav.share && nav.canShare?.({ files: [textFile('', 'log.txt')] }))
  } catch {
    return false
  }
}

export async function shareText(text, name, nav = navigator) {
  if (!canShareFiles(nav)) return 'unsupported'
  try {
    await nav.share({ files: [textFile(text, name)] })
    return 'done'
  } catch (error) {
    return reason(error)
  }
}
