import { isAbort, NovelError, STAGES, toNovelError } from './core/errors.js'
import { humanSize } from './core/format.js'
import { asset } from './core/site.js'
import { openZip } from './archive/zip-open.js'
import { fromDrop, fromFileList } from './files/folder.js'
import { inspectFiles } from './files/inspect.js'
import { dirName } from './files/paths.js'
import { crossCheck, testKnownBytes } from './drive/selftest.js'
import { ENGINE_REQUIREMENT, engineSupported, isWebKit } from './launch/engine-support.js'
import { clearAssetCache } from './krkr/assets.js'
import { KrkrLauncher } from './krkr/launcher.js'
import { Launcher } from './launch/launcher.js'
import { errorName, LogBook } from './launch/log-book.js'
import { defaults, parseArgs, Profile } from './launch/profiles.js'
import { setupComposer } from './input/composer.js'
import { GuestInput } from './input/guest-input.js'
import { buildKeyPanel } from './input/key-panel.js'
import { TextSender } from './input/text-sender.js'
import { TrackPad } from './input/track-pad.js'
import { MEMORY_FALLBACK_LIMIT } from './launch/limits.js'
import { opfsAvailable } from './storage/scope.js'
import { prepareRuntimeImage } from './storage/runtime-image.js'
import { followViewport } from './ui/viewport.js'
import { KrkrPanel } from './ui/krkr-panel.js'
import { SavePanel } from './ui/save-panel.js'
import { saveBlob } from './ui/export-text.js'
import { setupLogPanel } from './ui/log-panel.js'
import { watchVersion } from './ui/update-notice.js'
import { removeRuntimeCache, sweepSessions, tryLock } from './storage/session-store.js'

const $ = id => document.getElementById(id)
const AUTO = '@auto'

const log = new LogBook()
addEventListener('error', event => log.exception(event.error, { filename: event.filename, line: event.lineno, message: event.message }))
addEventListener('unhandledrejection', event => log.exception(event.reason))
const checkVersion = watchVersion({ log })
const manifest = fetch(asset('build.json')).then(response => {
  if (!response.ok) throw new Error('HTTP ' + response.status)
  return response.json()
})

/** 現在の選択。次の選択を始めるか、一時データを消すと破棄する。 */
let selection = null // {files, info, store, profile, trial}
let task = null // 実行中の準備処理の AbortController
let again = null // 失敗または中止した操作を、同じ内容でやり直す
const saves = new SavePanel({ log })
const krkr = new KrkrPanel({ log, manifest, onChange: () => renderPlay() })

// ---- 表示 ----

const KINDS = { error: 'エラー', warn: '注意', ok: 'お知らせ' }

/** 種類は色だけでなく、言葉でも示す。 */
function showMessage(kind, text, { retry = null } = {}) {
  $('message').dataset.kind = kind
  $('messageKind').textContent = KINDS[kind] ?? ''
  $('messageText').textContent = text
  again = retry
  $('retry').hidden = !retry
  $('messageLog').hidden = kind !== 'error' && !retry
  $('messageActions').hidden = $('messageLog').hidden
  $('message').hidden = !text
}
$('retry').onclick = () => again?.()

function showError(error, stage, retry = null) {
  const failure = toNovelError(error, stage)
  if (failure.stage === 'runtime') checkVersion() // 開いたままの間に更新され、この版のファイルがなくなったのかもしれない
  const stopped = isAbort(failure)
  log.failure(failure, stopped ? 'info' : 'error')
  if (stopped) showMessage('warn', '中止しました。', { retry })
  else showMessage('error', `${STAGES[failure.stage]}で失敗しました。\n${failure.message}${failure.hint ? '\n' + failure.hint : ''}`, { retry })
  $('message').scrollIntoView({ block: 'nearest' })
}

function showProgress({ stage, done, total, bytes, totalBytes }) {
  $('progress').hidden = false
  const name = STAGES[stage] ?? ''
  if ($('progressStage').dataset.stage !== stage) {
    $('progressStage').dataset.stage = stage
    $('progressStage').textContent = name + '…'
    $('progress').scrollIntoView({ block: 'nearest' })
  }
  const bar = $('progressBar')
  if (totalBytes || total) bar.value = totalBytes ? bytes / totalBytes : done / total
  else bar.removeAttribute('value')
  $('progressDetail').textContent = [
    total ? `${done.toLocaleString('ja-JP')} / ${total.toLocaleString('ja-JP')} 件` : '',
    totalBytes ? `${humanSize(bytes)} / ${humanSize(totalBytes)}` : '',
  ].filter(Boolean).join('　')
}

function setBusy(busy) {
  for (const id of ['pickZip', 'pickFolder', 'trial', 'krkrTrial', 'exportSaves', 'importSaves', 'clearSaves', 'play', 'clearTemp', 'clearRuntime', 'runChecks']) $(id).disabled = busy
  if (!busy) renderPlay()
  if (!busy && selection) saves.refresh().catch(() => {}) // 件数に応じて、書き出しと削除のボタンを使えなくする
  $('home').dataset.view = busy ? 'busy' : selection ? 'ready' : 'empty'
}

/** 準備処理を 1 つずつ実行する。中止ボタンと、段階つきの失敗表示をまとめて扱う。 */
async function runTask(stage, action, { retry = null } = {}) {
  if (task) return
  task = new AbortController()
  setBusy(true)
  showMessage('', '')
  try {
    return await action(task.signal)
  } catch (error) {
    showError(error, stage, retry)
  } finally {
    task = null
    const focused = $('progress').contains(document.activeElement)
    $('progress').hidden = true
    delete $('progressStage').dataset.stage
    setBusy(false)
    if (focused) (again ? $('retry') : $('choices').hidden ? $('pickFolder') : $('play')).focus() // 消えた「中止」の次の操作へ
  }
}

// ---- 選択 ----

async function clearSelection() {
  const { store } = selection ?? {}
  selection = null
  $('choices').hidden = true
  krkr.clear()
  await store?.dispose()
}

const PICK_STAGES = { zip: 'directory', folder: 'select' }

function openWith(kind, read) {
  return runTask(PICK_STAGES[kind], async signal => {
    await clearSelection()
    log.event('open', { kind }, { stage: PICK_STAGES[kind] })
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
  }, { retry: () => openWith(kind, read) })
}

async function applySelection({ files, store = null, info: archive = null, flat = false }, { kind, trial = false, chooseKrkr = false }) {
  showProgress({ stage: 'inspect' })
  const info = await inspectFiles(files)
  const profile = trial ? null : await Profile.load(info.exes)
  selection = { files, info, store, profile, trial }
  log.event('selected', {
    kind, files: info.count, bytes: info.bytes, largest: info.largest.blob.size,
    exes: info.exes.length, x86: info.exes.filter(exe => exe.runnable).length,
    ...(archive && { deflated: archive.deflatedBytes, names: archive.encoding, written: archive.writeMethod ?? 'none' }),
  }, { stage: 'inspect' })
  const found = await krkr.inspect(files, { choose: chooseKrkr })
  await saves.open(trial ? null : info)
  renderSelection(info, archive)
  const notes = []
  if (flat) notes.push('フォルダの階層を取得できませんでした。サブフォルダのある作品は、iOS 18.4 以降に更新するか ZIP64 で選択してください。')
  if (info.caseConflicts) notes.push(`大文字と小文字だけが違う名前が ${info.caseConflicts} 件あります。Windows とは動作が異なる可能性があります。`)
  const runnable = info.exes.filter(exe => exe.runnable)
  if (profile && !profile.available) notes.push('このブラウザの設定により、起動設定を記憶できません。記憶なしで、そのまま起動できます。')
  const direct = found?.verdict === 'ready' || found?.verdict === 'needs-plugins'
  if (!runnable.length && !chooseKrkr) notes.push(`起動できる 32 ビット x86 の EXE がありません。${direct ? '「実行エンジン」で吉里吉里モード（実験）を選ぶと、試せます。' : '64 ビットの作品には対応していません。'}`)
  const reading = await checkReading(info)
  if (reading) notes.push(reading)
  if (runnable.length) notes.push(runnable.length > 1 ? '起動する EXE を選択してください。' : '起動する EXE を確認してください。')
  showMessage(notes.length > 1 || !runnable.length ? 'warn' : 'ok', notes.join('\n'))
}

/** 選んだファイルの途中や末尾まで、ゲームと同じ経路で読めるかを起動前に確かめる。 */
async function checkReading(info) {
  const known = testKnownBytes()
  const result = known.ok ? await crossCheck(info.largest.blob) : known
  log.event('precheck', { ok: result.ok, checked: result.offsets?.length ?? 0 }, { detail: result.reason, stage: 'selftest', level: result.ok ? 'info' : 'warn' })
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
  $('reportExe').textContent = [...byLabel].map(([label, count]) => `${label} ${count} 件`).join('、') || 'なし'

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
  const { dir, args, japanese, textInput, mode, desktop, preloadWine = false, limitFrames = false } = selection?.profile?.get(path) ?? defaults()
  $('workDir').value = dir
  if ($('workDir').selectedIndex < 0) $('workDir').value = AUTO
  $('args').value = args
  $('japanese').checked = japanese
  $('textInput').checked = textInput
  $('desktop').value = desktop
  if ($('desktop').selectedIndex < 0) $('desktop').value = defaults().desktop
  $('preloadWine').checked = preloadWine
  $('limitFrames').checked = limitFrames
  $('mode').value = mode
  if ($('mode').selectedIndex < 0) $('mode').value = defaults().mode
  $('exeNote').textContent = found ? [found.role + '（名前からの推定）', found.note].filter(Boolean).join('。') : ''
  renderPlay()
}

function renderPlay() {
  $('play').disabled = Boolean(task) || !(krkr.active || $('exe').value)
}

$('exe').onchange = renderExe
$('modeHint').textContent = '制限付きJITは書き換えられたコードの高速化を抑えます。' + (isWebKit()
  ? 'Safari では「互換」が既定です。「高速」は、青い背景のまま作品の画面が出ないことを確認しています。'
  : '「高速」で画面が出ない場合や途中で止まる場合は、「互換」を試してください。')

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
  log.event('open', { kind: 'trial' }, { stage: 'runtime' })
  showProgress({ stage: 'runtime' })
  const { trial } = await manifest
  const files = await Promise.all(trial.map(async name => {
    const response = await fetch(asset('data/trial/' + name), { signal })
    if (!response.ok) throw new Error('テスト用ファイルを取得できません（HTTP ' + response.status + '）。')
    return { path: name, blob: await response.blob() }
  }))
  await applySelection({ files }, { kind: 'trial', trial: true })
  $('exe').value = 'start.exe'
  renderExe()
  $('args').value = '/wait\nnotepad.exe'
  showMessage('ok', '動作テストです。起動すると、Wine の start.exe がメモ帳を開きます。メモ帳の画面が出れば成功です。')
  $('choices').scrollIntoView({ block: 'start' })
}, { retry: () => $('trial').click() })

$('krkrTrial').onclick = () => runTask('runtime', async signal => {
  await clearSelection()
  log.event('open', { kind: 'krkr-trial' }, { stage: 'runtime' })
  showProgress({ stage: 'runtime' })
  const { krkr: { demo } } = await manifest
  const response = await fetch(asset(demo), { signal })
  if (!response.ok) throw new Error('テスト用ファイルを取得できません（HTTP ' + response.status + '）。')
  await applySelection({ files: [{ path: 'data.xp3', blob: await response.blob() }] }, { kind: 'krkr-trial', trial: true, chooseKrkr: true })
  showMessage('ok', '吉里吉里モードの動作テストです。起動すると、絵と日本語の文章が出て、音が鳴ります。画面をタップすると進みます。')
  $('choices').scrollIntoView({ block: 'start' })
}, { retry: () => $('krkrTrial').click() })

// ---- 起動 ----

const guest = new GuestInput(() => $('frame').querySelector('iframe'))
const sender = new TextSender(guest)
const parts = {
  log,
  input: guest,
  sender,
  onStatus({ kind, text, issues }) {
    if ($('status').textContent !== text) $('status').textContent = text
    showStatus(kind)
    renderIssues(issues)
    trackPad.draw() // 作品が画面の大きさを変えることがある
    if (launcher === krkrLauncher) krkr.progress()
  },
}
const winLauncher = new Launcher($('frame'), parts)
const krkrLauncher = new KrkrLauncher($('frame'), { ...parts, onAudio: state => krkr.audioState(state) })
let launcher = winLauncher // 実行中、または最後に使ったもの
krkr.bind(krkrLauncher)

const STATUS_MARKS = { ok: '✓', warn: '⚠', error: '✕' }
const QUIET_AFTER = 8000
let quietTimer
/** 描画を検出できたら、少し後に状態の表示を畳み、作品の画面を広く使う。警告とエラーは残す。 */
function showStatus(kind) {
  if ($('status').dataset.kind === kind) return
  $('status').dataset.kind = kind
  $('status').dataset.mark = STATUS_MARKS[kind] ?? ''
  clearTimeout(quietTimer)
  delete $('status').dataset.quiet
  if (kind === 'ok') quietTimer = setTimeout(() => { $('status').dataset.quiet = '' }, QUIET_AFTER)
}

// ---- 実行中の操作 ----

const trackPad = new TrackPad($('trackPad'), $('cursor'), guest)
const releaseKeys = buildKeyPanel($('pad'), guest)

/** 押しっぱなしを防ぐ。フォーカスの喪失、回転、画面の切り替え、終了のたびに呼ぶ。 */
function releaseAll() {
  releaseKeys()
  trackPad.gesture.abort()
  guest.releaseAll()
}
addEventListener('blur', releaseAll)
addEventListener('pagehide', releaseAll)
document.addEventListener('visibilitychange', () => {
  releaseAll()
  // 戻ったときに音の再開を試みる。ブラウザが許さなければ「音を再開」が残る
  if ($('stage').hidden) return
  if (document.hidden) flushSaves()
  else krkrLauncher.audio.resume()
})
matchMedia('(orientation: portrait)').addEventListener('change', releaseAll)
followViewport($('stage'), () => trackPad.draw())

const composer = setupComposer(sender, {
  log,
  onToggle(open) {
    releaseAll()
    $('stage').toggleAttribute('data-composing', open)
    if (!open && !$('stage').hidden) guest.focus()
  },
})
$('openComposer').onclick = () => composer.toggle(!composer.open)
for (const [id, code] of [['composerBackspace', 'Backspace'], ['composerEnter', 'Enter']]) {
  $(id).onclick = () => {
    guest.key(code, true)
    setTimeout(() => guest.key(code, false), 80)
  }
}

function setTrackPad(on) {
  releaseAll()
  trackPad.enabled = on
  $('toggleTrackPad').setAttribute('aria-pressed', String(on))
}
$('toggleTrackPad').onclick = () => {
  setTrackPad(!trackPad.enabled)
  guest.focus()
}
$('togglePad').onclick = () => {
  releaseAll()
  $('pad').hidden = !$('pad').hidden
  $('togglePad').setAttribute('aria-expanded', String(!$('pad').hidden))
  guest.focus()
}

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
$('closeIssues').onclick = () => {
  launcher.acknowledge()
  guest.focus()
}

function enterStage() {
  $('home').hidden = true
  $('stage').hidden = false
  scrollTo(0, 0)
  guest.focus()
}

/** 吉里吉里モード。Wine の実行環境は取得しない。音声の許可を得るため、最初の await より前に tap() を呼ぶ。 */
const playKrkr = () => runTask('launch', async signal => {
  krkrLauncher.tap()
  try {
    if (!engineSupported()) throw new NovelError('launch', 'engine-unsupported', 'このブラウザでは、吉里吉里エンジンを動かせません。', { hint: ENGINE_REQUIREMENT })
    showProgress({ stage: 'runtime' })
    const assets = await krkr.load()
    signal.throwIfAborted()
    launcher = krkrLauncher
    await krkrLauncher.start({ files: selection.files, project: krkr.found.project, assets, saves: await saves.launch() })
  } catch (error) {
    krkrLauncher.audio.close()
    throw error
  }
  log.event('launch', { engine: 'krkr' }, { stage: 'launch' })
  $('openComposer').hidden = true
  enterStage()
  krkr.begin()
}, { retry: play })

const playWindows = () => runTask('launch', async signal => {
  const program = $('exe').value
  if (!program || !selection) return
  if (!engineSupported()) {
    throw new NovelError('launch', 'engine-unsupported', 'このブラウザでは、Windows の実行環境を動かせません。', {
      hint: ENGINE_REQUIREMENT + 'ロックダウンモードを使っている場合は、このサイトだけ除外してください。',
    })
  }
  const settings = { dir: $('workDir').value, args: $('args').value, japanese: $('japanese').checked, textInput: $('textInput').checked, mode: $('mode').value, desktop: $('desktop').value,
    preloadWine: $('preloadWine').checked, limitFrames: $('limitFrames').checked }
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
  log.event('wine-image', { source: reason }, { detail, stage: 'runtime' })
  let inputHelper = null
  if (settings.textInput) {
    try {
      const response = await fetch(asset('runtime/novel-input.exe'), { signal })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      inputHelper = await response.arrayBuffer()
    } catch (error) {
      if (isAbort(error)) throw error
      log.event('input-helper', { result: 'unavailable', cause: errorName(error) }, { detail: error.message, stage: 'input', level: 'warn' })
      warnings.push('日本語の文字入力を準備できませんでした。半角の英数字だけを送信できます。')
    }
  }
  signal.throwIfAborted()

  launcher = winLauncher
  await launcher.start({
    files: selection.files,
    program,
    args: parseArgs(settings.args),
    workDir: settings.dir === AUTO ? dirName(program) : settings.dir,
    japanese: settings.japanese,
    desktop: settings.desktop,
    mode: settings.mode,
    preloadWine: settings.preloadWine,
    limitFrames: settings.limitFrames,
    image,
    wineImage: file,
    inputHelper,
    saves: await saves.launch(),
  }, warnings)
  log.event('launch', { mode: settings.mode, desktop: settings.desktop, limitFrames: settings.limitFrames, preloadWine: settings.preloadWine, japanese: settings.japanese, args: parseArgs(settings.args).length, input: Boolean(inputHelper) }, { stage: 'launch' })
  $('openComposer').hidden = false
  enterStage()
}, { retry: play })

function play() {
  if (krkr.active) playKrkr()
  else playWindows()
}
$('play').onclick = play

const SAVE_TIMEOUT = 5000

/**
 * 実行画面に残っている変更を保存する。
 * @returns {Promise<string>} 残らず保存できたら空。できなければ理由のコード。時間切れも、できなかったものとして扱う
 */
async function flushSaves() {
  let timer
  try {
    const flushed = $('frame').querySelector('iframe')?.contentWindow.flushSaves?.()
    return await Promise.race([flushed, new Promise(resolve => { timer = setTimeout(resolve, SAVE_TIMEOUT, 'save-timeout') })]) ?? ''
  } catch (error) {
    log.exception(error, { stage: 'storage' })
    return 'save-failed'
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 終了してよいか。保存できなかったら、もう一度保存するか、捨てるかを選んでもらうまで、実行画面を残す。
 * @returns {Promise<'saved' | 'discard' | 'back'>}
 */
async function saveBeforeQuit() {
  for (;;) {
    if (saves.store) saves.waiting()
    const problem = await flushSaves()
    if (!problem) return 'saved'
    log.event('quit-unsaved', { cause: problem }, { stage: 'storage', level: 'warn' })
    const answer = await saves.choose(problem)
    log.event('quit-choice', { answer }, { stage: 'storage' })
    if (answer !== 'retry') return answer
  }
}
addEventListener('pagehide', flushSaves)

let quitting = false
$('quit').onclick = async () => {
  if (quitting) return
  releaseAll() // 確認の表示中は、指を離したことが伝わらない
  if (!confirm(saves.store ? '実行を終了しますか？ 作品の中でセーブしていない進み具合は消えます。' : '実行を終了しますか？ ゲーム内の変更とセーブは消えます。')) return guest.focus()
  quitting = true
  const outcome = await saveBeforeQuit().finally(() => { quitting = false })
  if (outcome === 'back') {
    saves.keepPlaying()
    return guest.focus()
  }
  saves.settle()
  const failed = $('status').dataset.kind === 'error'
  if (document.fullscreenElement) document.exitFullscreen()
  setTrackPad(false)
  launcher.stop()
  const times = launcher === krkrLauncher ? krkr.end() : ''
  $('stage').hidden = true
  composer.clear()
  $('home').hidden = false
  saves.refresh().catch(() => {})
  const discarded = outcome === 'discard' ? '保存できていない変更を捨てました。' : ''
  showMessage(failed ? 'error' : 'ok', failed ? `${discarded}作品はエラーのまま終了しました。ログで原因を確かめられます。` : `${discarded}終了しました。実行中のログは「ログを開く」から見られます。${times && '\n' + times}`, { retry: failed ? play : null })
  $('messageActions').hidden = $('messageLog').hidden = false
  $('messageLog').focus({ preventScroll: true })
  $('message').scrollIntoView({ block: 'center' })
}

if (document.documentElement.requestFullscreen) {
  $('fullscreen').hidden = false
  $('fullscreen').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('stage').requestFullscreen())
}

// ---- セーブ ----

$('exportSaves').onclick = () => runTask('storage', async () => {
  const { blob, name } = await saves.export()
  const result = saveBlob(blob, name)
  showMessage(result === 'done' ? 'ok' : 'error', result === 'done' ? 'セーブを書き出しました。「ファイル」などに保存されたことを確かめてください。' : 'セーブを書き出せませんでした。')
})
$('importSaves').onclick = () => openPicker($('saveInput'))
$('saveInput').onchange = event => {
  const file = event.target.files[0]
  if (!file || !confirm('今のセーブを、選んだファイルの内容に置き換えます。続けますか？')) return
  runTask('storage', async () => {
    const count = await saves.import(file)
    await saves.refresh()
    showMessage('ok', `セーブを ${count} 件読み込みました。次の起動から使います。`)
  })
}
$('clearSaves').onclick = () => {
  if (!confirm('この作品のセーブを、この端末から消します。元に戻せません。続けますか？')) return
  runTask('storage', async () => {
    await saves.store.clear()
    await saves.refresh()
    showMessage('ok', 'セーブを消しました。')
  })
}

// ---- ログ ----

function environment() {
  return [
    $('build').textContent && `版: ${$('build').textContent}`,
    `UA: ${navigator.userAgent}`,
    `画面: ${innerWidth}×${innerHeight} 倍率 ${devicePixelRatio} タッチ ${navigator.maxTouchPoints}`,
  ].filter(Boolean).join('\n')
}

const openLog = setupLogPanel(log, {
  environment,
  onClose() {
    // ふだんは開いたボタンへ戻るが、実行中は作品をすぐ操作できるようにする
    if (!$('stage').hidden) guest.focus()
  },
})
for (const id of ['homeLog', 'messageLog', 'openLog']) {
  $(id).onclick = () => {
    releaseAll()
    openLog()
  }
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
  await clearAssetCache()
  krkr.forget()
  showMessage('ok', '保存した実行環境を削除しました。次回の起動時に取得し直します。')
})

// 前回の異常終了などで残った一時データを片付ける。ほかのタブが使用中のものは消さない。
sweepSessions().catch(() => {})
manifest.then(({ version, commit }) => {
  $('build').textContent = [version, commit].filter(Boolean).join(' · ')
}, () => {
  showMessage('error', '配信ファイルを読み込めません。「更新する」が出ていれば押してください。出ていなければ、通信環境を確かめてから、ページを再読み込みしてください。')
  checkVersion()
})
$('loading').hidden = true
window.novelBase = asset('') // 動作確認用
window.novelReady = true
