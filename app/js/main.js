import { isAbort, NovelError, STAGES, toNovelError } from './core/errors.js'
import { humanSize } from './core/format.js'
import { openZip } from './archive/zip-open.js'
import { fromDrop, fromFileList } from './files/folder.js'
import { inspectFiles } from './files/inspect.js'
import { dirName } from './files/paths.js'
import { crossCheck, testKnownBytes } from './drive/selftest.js'
import { ENGINE_REQUIREMENT, engineSupported, isWebKit } from './launch/engine-support.js'
import { Launcher } from './launch/launcher.js'
import { LogBook } from './launch/log-book.js'
import { defaults, parseArgs, Profile } from './launch/profiles.js'
import { buildTouchPad } from './launch/touch-pad.js'
import { MEMORY_FALLBACK_LIMIT } from './launch/limits.js'
import { opfsAvailable } from './storage/scope.js'
import { prepareRuntimeImage } from './storage/runtime-image.js'
import { removeRuntimeCache, sweepSessions, tryLock } from './storage/session-store.js'

const $ = id => document.getElementById(id)
const AUTO = '@auto'

const log = new LogBook()
const manifest = fetch('build.json').then(response => {
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return response.json()
})

/** 現在の選択。次の選択を始めるか、一時データを消すと破棄する。 */
let selection = null // {files, info, store, profile, trial}
let task = null // 実行中の準備処理の AbortController

// ---- 表示 ----

function showMessage(kind, text) {
  $('message').dataset.kind = kind
  $('message').textContent = text
  $('message').hidden = !text
}

function showError(error, stage) {
  const failure = toNovelError(error, stage)
  log.event('failed', { stage: failure.stage, code: failure.code }, failure.message)
  if (isAbort(failure)) return showMessage('warn', '中止しました。')
  showMessage('error', `${STAGES[failure.stage]}で失敗しました。\n${failure.message}${failure.hint ? '\n' + failure.hint : ''}`)
}

function showProgress({ stage, done, total, bytes, totalBytes }) {
  $('progress').hidden = false
  $('progressStage').textContent = STAGES[stage] ?? ''
  const bar = $('progressBar')
  if (totalBytes || total) bar.value = totalBytes ? bytes / totalBytes : done / total
  else bar.removeAttribute('value')
  $('progressDetail').textContent = [
    total ? `${done.toLocaleString('ja-JP')} / ${total.toLocaleString('ja-JP')} 件` : '',
    totalBytes ? `${humanSize(bytes)} / ${humanSize(totalBytes)}` : '',
  ].filter(Boolean).join('　')
}

function setBusy(busy) {
  for (const id of ['pickZip', 'pickFolder', 'trial', 'play', 'clearTemp', 'clearRuntime', 'runChecks']) $(id).disabled = busy
  if (!busy) $('play').disabled = !$('exe').value
}

/** 準備処理を 1 つずつ実行する。中止ボタンと、段階つきの失敗表示をまとめて扱う。 */
async function runTask(stage, action) {
  if (task) return
  task = new AbortController()
  setBusy(true)
  showMessage('', '')
  try {
    return await action(task.signal)
  } catch (error) {
    showError(error, stage)
  } finally {
    task = null
    $('progress').hidden = true
    setBusy(false)
  }
}

// ---- 選択 ----

async function clearSelection() {
  const { store } = selection ?? {}
  selection = null
  $('choices').hidden = true
  await store?.dispose()
}

const PICK_STAGES = { zip: 'directory', folder: 'select' }

function openWith(kind, read) {
  return runTask(PICK_STAGES[kind], async signal => {
    await clearSelection()
    log.reset()
    log.event('open', { kind })
    showProgress({ stage: PICK_STAGES[kind] })
    const opened = await read(signal)
    try {
      signal.throwIfAborted()
      await applySelection(opened, { kind })
    } catch (error) {
      selection = null
      $('choices').hidden = true
      await opened.store?.dispose()
      throw toNovelError(error, 'inspect')
    }
  })
}

async function applySelection({ files, store = null, info: archive = null, flat = false }, { kind, trial = false }) {
  showProgress({ stage: 'inspect' })
  const info = await inspectFiles(files)
  const profile = trial ? null : await Profile.load(info.exes)
  selection = { files, info, store, profile, trial }
  log.event('selected', {
    kind, files: info.count, bytes: info.bytes, largest: info.largest.blob.size,
    exes: info.exes.length, x86: info.exes.filter(exe => exe.runnable).length,
    ...(archive && { deflated: archive.deflatedBytes, names: archive.encoding, written: archive.writeMethod ?? 'none' }),
  })
  renderSelection(info, archive)
  const notes = []
  if (flat) notes.push('フォルダの階層を取得できませんでした。サブフォルダのある作品は、iOS 18.4 以降に更新するか ZIP64 で選択してください。')
  if (info.caseConflicts) notes.push(`大文字と小文字だけが違う名前が ${info.caseConflicts} 件あります。Windows とは動作が異なる可能性があります。`)
  const runnable = info.exes.filter(exe => exe.runnable)
  if (profile && !profile.available) notes.push('このブラウザの設定により、起動設定を記憶できません。記憶なしで、そのまま起動できます。')
  if (!runnable.length) notes.push('起動できる 32 ビット x86 の EXE がありません。64 ビットの作品には対応していません。')
  const reading = await checkReading(info)
  if (reading) notes.push(reading)
  if (runnable.length) notes.push(runnable.length > 1 ? '起動する EXE を選択してください。' : '起動する EXE を確認してください。')
  showMessage(notes.length > 1 || !runnable.length ? 'warn' : 'ok', notes.join('\n'))
}

/** 選んだファイルの途中や末尾まで、ゲームと同じ経路で読めるかを起動前に確かめる。 */
async function checkReading(info) {
  const known = testKnownBytes()
  const result = known.ok ? await crossCheck(info.largest.blob) : known
  log.event('precheck', { ok: result.ok, checked: result.offsets?.length ?? 0 }, result.reason)
  if (result.ok) return ''
  return info.bytes <= MEMORY_FALLBACK_LIMIT
    ? `範囲読み込みを使えないため、全体をメモリに読み込んで起動します（${result.reason}）。`
    : `このブラウザではファイルを正しく範囲読み込みできません（${result.reason}）。この大きさの作品は起動できません。iOS / Safari の更新、または別のブラウザをお試しください。`
}

function renderSelection(info, archive) {
  const size = `${info.count.toLocaleString('ja-JP')} 件・${humanSize(info.bytes)}`
  const names = archive && archive.encoding !== 'utf-8' ? '・名前は Shift_JIS と推定' : ''
  const disk = archive?.needsDisk ? `・一時領域 ${humanSize(archive.deflatedBytes)}` : ''
  $('reportSize').textContent = size + disk + names
  $('reportFormat').textContent = info.formats.join('、') || '不明'
  const byLabel = new Map()
  for (const { label } of info.exes) byLabel.set(label, (byLabel.get(label) ?? 0) + 1)
  $('reportExe').textContent = [...byLabel].map(([label, count]) => `${label} ${count} 件`).join('、')

  const exe = $('exe')
  const { profile } = selection
  exe.replaceChildren(...info.exes.map(({ path, role, label, runnable }) => {
    const option = new Option(`${role} ｜ ${path}  [${label}]`, path)
    option.disabled = !runnable
    return option
  }))
  $('workDir').replaceChildren(
    new Option('EXE と同じ場所', AUTO),
    ...info.dirs.map(dir => new Option(dir || '選択した場所の直下', dir)),
  )
  const runnable = info.exes.filter(item => item.runnable)
  if (runnable.length !== 1) {
    const placeholder = new Option(runnable.length ? '起動する EXE を選択してください' : '起動できる EXE がありません', '')
    placeholder.disabled = true
    exe.prepend(placeholder)
  }
  const remembered = runnable.some(item => item.path === profile?.last)
  exe.value = remembered ? profile.last : runnable.length === 1 ? runnable[0].path : ''
  $('remember').checked = remembered
  $('remember').disabled = !profile?.available
  renderExe()
  $('choices').hidden = false
}

function renderExe() {
  const path = $('exe').value
  const found = selection?.info.exes.find(exe => exe.path === path)
  const { dir, args, japanese, mode } = selection?.profile?.get(path) ?? defaults()
  $('workDir').value = dir
  if ($('workDir').selectedIndex < 0) $('workDir').value = AUTO
  $('args').value = args
  $('japanese').checked = japanese
  $('mode').value = mode
  if ($('mode').selectedIndex < 0) $('mode').value = defaults().mode
  $('exeNote').textContent = found ? [found.role + '（名前からの推定）', found.note].filter(Boolean).join('。') : ''
  $('play').disabled = !path
}

$('exe').onchange = renderExe
$('modeHint').textContent = isWebKit()
  ? 'Safari では「互換」が既定です。「高速」は、青い背景のまま作品の画面が出ないことを確認しています。'
  : '「高速」で画面が出ない場合や途中で止まる場合は、「互換」を試してください。'

// 同じファイルを選び直しても change が起きるよう、開く直前に空へ戻す。
// 選択の後に消すと、iOS が用意した一時コピーの寿命に影響しないとは言い切れないため避ける。
const openPicker = input => {
  input.value = ''
  input.click()
}
$('pickZip').onclick = () => openPicker($('zipInput'))
$('pickFolder').onclick = () => openPicker($('folderInput'))

$('zipInput').onchange = event => {
  const file = event.target.files[0]
  if (!file) return
  openWith('zip', signal => openZip(file, {
    signal,
    onProgress: showProgress,
    confirmDisk: (bytes, tight) => confirm(`展開のため、端末の一時領域を ${humanSize(bytes)} 使用します。${tight ? '空き容量が足りず、途中で失敗する可能性があります。' : ''}続けますか？`),
  }))
}

$('folderInput').onchange = event => {
  const list = [...event.target.files]
  if (list.length) openWith('folder', async () => fromFileList(list))
}

addEventListener('dragover', event => {
  event.preventDefault()
  if (!task) $('drop').classList.add('over')
})
addEventListener('dragleave', event => {
  if (!event.relatedTarget) $('drop').classList.remove('over')
})
addEventListener('drop', event => {
  event.preventDefault()
  $('drop').classList.remove('over')
  if (task || !$('stage').hidden) return
  try {
    const reading = fromDrop(event.dataTransfer.items)
    reading.catch(() => {}) // openWith が受け取るまでの間に、未処理の例外として扱わせない
    openWith('folder', () => reading)
  } catch (error) {
    showError(error, 'select')
  }
})

$('cancel').onclick = () => {
  $('progressStage').textContent = '中止しています…'
  task?.abort()
}

$('trial').onclick = () => runTask('runtime', async signal => {
  await clearSelection()
  log.reset()
  log.event('open', { kind: 'trial' })
  showProgress({ stage: 'runtime' })
  const { trial } = await manifest
  const files = await Promise.all(trial.map(async name => {
    const response = await fetch('data/trial/' + name, { signal })
    if (!response.ok) throw new Error('テスト用ファイルを取得できません（HTTP ' + response.status + '）。')
    return { path: name, blob: await response.blob() }
  }))
  await applySelection({ files }, { kind: 'trial', trial: true })
  $('exe').value = 'start.exe'
  renderExe()
  $('args').value = '/wait\nnotepad.exe'
  showMessage('ok', '動作テストです。起動すると、Wine の start.exe がメモ帳を開きます。メモ帳の画面が出れば成功です。')
  $('choices').scrollIntoView({ block: 'start' })
})

// ---- 起動 ----

const launcher = new Launcher($('screen'), {
  log,
  onStatus({ kind, text, issues }) {
    if ($('status').textContent !== text) $('status').textContent = text
    $('status').dataset.kind = kind
    renderIssues(issues)
  },
})
buildTouchPad($('pad'), () => launcher.window)

/** 異常は、描画の状態とは別の欄に残す。1 秒ごとに呼ばれるため、変わったときだけ書き換える。 */
function renderIssues(issues) {
  const key = issues.map(({ level, text }) => level + text).join('\n')
  if ($('issues').dataset.key === key) return
  $('issues').dataset.key = key
  $('issues').hidden = !issues.length
  $('issueList').replaceChildren(...issues.toReversed().map(({ level, text }) => {
    const item = document.createElement('li')
    item.dataset.level = level
    item.textContent = `${level === 'error' ? 'エラー' : '警告'}: ${text}`
    return item
  }))
}
$('closeIssues').onclick = () => launcher.acknowledge()

$('play').onclick = () => runTask('launch', async signal => {
  const program = $('exe').value
  if (!program || !selection) return
  if (!engineSupported()) {
    throw new NovelError('launch', 'engine-unsupported', 'このブラウザでは、Windows の実行環境を動かせません。', {
      hint: ENGINE_REQUIREMENT + 'ロックダウンモードを使っている場合は、このサイトだけ除外してください。',
    })
  }
  const settings = { dir: $('workDir').value, args: $('args').value, japanese: $('japanese').checked, mode: $('mode').value }
  const { profile } = selection
  const warnings = []
  if ($('remember').checked && profile?.save(program, settings) === false) warnings.push('起動設定を記憶できませんでした。今回は記憶せずに起動します。')
  if (!$('remember').checked && profile?.forget() === false) warnings.push('以前に記憶した起動設定を削除できませんでした。')

  showProgress({ stage: 'runtime' })
  const { wineImage: image } = await manifest
  const { file, reason, detail } = await prepareRuntimeImage(image, {
    signal,
    onProgress: ({ done, total }) => showProgress({ stage: 'runtime', bytes: done, totalBytes: total }),
  })
  log.event('wine-image', { source: reason }, detail)
  signal.throwIfAborted()

  await launcher.start({
    files: selection.files,
    program,
    args: parseArgs(settings.args),
    workDir: settings.dir === AUTO ? dirName(program) : settings.dir,
    japanese: settings.japanese,
    mode: settings.mode,
    image,
    wineImage: file,
  }, warnings)
  log.event('launch', { mode: settings.mode, japanese: settings.japanese, args: parseArgs(settings.args).length })
  $('home').hidden = true
  $('stage').hidden = false
  scrollTo(0, 0)
})

$('quit').onclick = () => {
  if (!confirm('実行を終了しますか？ ゲーム内の変更とセーブは消えます。')) return
  launcher.stop()
  $('stage').hidden = true
  $('home').hidden = false
}

if (document.documentElement.requestFullscreen) {
  $('fullscreen').hidden = false
  $('fullscreen').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('stage').requestFullscreen())
}

// ---- ログ ----

function environment() {
  return [
    `UA: ${navigator.userAgent}`,
    `画面: ${innerWidth}×${innerHeight} 倍率 ${devicePixelRatio} タッチ ${navigator.maxTouchPoints}`,
  ].join('\n')
}

function renderLog() {
  const kind = document.querySelector('[name=logKind]:checked').value
  $('logText').value = kind === 'local' ? log.localText() : log.publicText(environment())
  $('logText').scrollTop = $('logText').scrollHeight
}

$('openLog').onclick = () => {
  renderLog()
  $('logDialog').showModal()
}
$('closeLog').onclick = () => $('logDialog').close()
for (const radio of document.querySelectorAll('[name=logKind]')) radio.onchange = renderLog
$('copyLog').onclick = async () => {
  try {
    await navigator.clipboard.writeText($('logText').value)
  } catch {
    $('logText').select()
    document.execCommand('copy')
  }
  $('copyLog').textContent = 'コピーしました'
  setTimeout(() => { $('copyLog').textContent = 'コピー' }, 1500)
}

// ---- 診断と一時データ ----

async function canLock() {
  const release = await tryLock('check', null)
  release?.()
  return Boolean(release)
}

$('runChecks').onclick = () => runTask('selftest', async () => {
  const known = testKnownBytes()
  const lines = [
    ['実行環境（WebAssembly）', engineSupported() ? '対応しています' : `対応していません。${ENGINE_REQUIREMENT}`],
    ['同期の範囲読み込み', known.ok ? '正常' : '異常: ' + known.reason],
    ['端末内の一時領域（OPFS）', await opfsAvailable() ? '使用できます（書き込み時に毎回読み戻して確認）' : '使えません（プライベートブラウズの可能性）。圧縮 ZIP は 16 MiB まで'],
    ['タブ間の排他（Web Locks）', await canLock() ? '使用できます' : '使えません。複数のタブで開かないでください'],
    ['起動設定の記憶', (await Profile.load([])).available ? '使用できます' : '使えません（ブラウザがサイトのデータ保存を禁止しています）'],
    ['フォルダ選択', 'webkitdirectory' in HTMLInputElement.prototype ? '項目あり（iPhone は iOS 18.4 以降で動作）' : '使えません。ZIP64 を使用してください'],
  ]
  if (selection) {
    const { ok, reason, offsets } = await crossCheck(selection.info.largest.blob)
    lines.push(['選択中の最大ファイル', ok ? `${offsets.length} か所（末尾まで）を照合して一致` : '異常: ' + reason])
  }
  const estimate = await navigator.storage?.estimate?.().catch(() => null)
  if (estimate) lines.push(['保存領域', `使用 ${humanSize(estimate.usage)} / 上限の目安 ${humanSize(estimate.quota)}`])
  $('checks').replaceChildren(...lines.map(([name, value]) => Object.assign(document.createElement('li'), { textContent: `${name}: ${value}` })))
})

$('clearTemp').onclick = () => runTask('storage', async () => {
  await clearSelection()
  const { inUse } = await sweepSessions()
  showMessage(inUse ? 'warn' : 'ok', inUse ? `一時データを削除しました。別のタブで使用中のもの（${inUse} 件）は残しています。` : '一時データを削除しました。')
})

$('clearRuntime').onclick = () => runTask('storage', async () => {
  await removeRuntimeCache()
  showMessage('ok', '保存した実行環境を削除しました。次回の起動時に取得し直します。')
})

// 前回の異常終了などで残った一時データを片付ける。ほかのタブが使用中のものは消さない。
sweepSessions().catch(() => {})
manifest.then(({ version, commit }) => {
  $('build').textContent = [version, commit].filter(Boolean).join(' · ')
}, () => showMessage('error', '配信ファイルを読み込めません。ページを再読み込みしてください。'))
window.novelReady = true
