// 検証用 EXE を Wine の中で実行し、結果を受け取る。
import { BROWSER, idle } from './browser.mjs'

export const START_TIMEOUT = BROWSER === 'webkit' ? 240000 : 150000

/** 画面の操作で EXE と引数を設定し、起動する。 */
export async function launch(page, { exe, args, workDir, mode, japanese, remember }) {
  await page.eval(options => {
    const $ = id => document.getElementById(id)
    if (options.exe) {
      $('exe').value = options.exe
      $('exe').dispatchEvent(new Event('change'))
    }
    if (options.args) $('args').value = options.args.join('\n')
    if (options.workDir !== undefined) $('workDir').value = options.workDir
    if (options.mode) $('mode').value = options.mode
    if (options.japanese !== undefined) $('japanese').checked = options.japanese
    if (options.remember !== undefined) $('remember').checked = options.remember
    $('play').click()
  }, { exe, args, workDir, mode, japanese, remember })
  await idle(page)
  await page.waitFor(() => !document.querySelector('#stage').hidden, { what: '実行画面への切り替え' })
}

export const readGuestFile = (page, path) => page.eval(name => {
  try {
    return document.querySelector('#screen iframe').contentWindow.FS.readFile(name, { encoding: 'utf8' })
  } catch {
    return ''
  }
}, path)

/** 検証用 EXE の出力を、行の配列で返す。 */
export async function probe(page, args, options = {}) {
  await launch(page, { args, ...options })
  await page.waitFor(() => {
    try {
      return document.querySelector('#screen iframe').contentWindow.FS.readFile('/d_drive/probe-out.txt', { encoding: 'utf8' }).endsWith('done\n')
    } catch {
      return false
    }
  }, { timeout: START_TIMEOUT, interval: 500, what: '検証用 EXE の完了' })
  return (await readGuestFile(page, '/d_drive/probe-out.txt')).split('\n').slice(0, -2)
}

export const readStatus = page => page.eval(() => ({ kind: document.querySelector('#status').dataset.kind, text: document.querySelector('#status').textContent }))

export async function quit(page) {
  await page.eval(() => document.querySelector('#quit').click())
  await page.waitFor(() => document.querySelector('#stage').hidden, { what: '終了' })
}

export const publicLog = page => page.eval(() => {
  document.querySelector('[name=logKind][value=public]').click()
  document.querySelector('#openLog').click()
  const text = document.querySelector('#logText').value
  document.querySelector('#closeLog').click()
  return text
})
export const localLog = page => page.eval(() => {
  document.querySelector('[name=logKind][value=local]').click()
  document.querySelector('#openLog').click()
  const text = document.querySelector('#logText').value
  document.querySelector('#closeLog').click()
  return text
})

/** 実行用 iframe の中の、キャッシュなどの状態。 */
export const driveSnapshot = page => page.eval(async () => {
  const window = document.querySelector('#screen iframe').contentWindow
  return (await window.eval("import('../../js/launch/runtime-mount.js')")).snapshot()
})
