import { NovelError, STAGES, toNovelError } from '../core/errors.js'
import { asset } from '../core/site.js'
import { tryLock } from '../storage/session-store.js'
import { Issues } from './issues.js'
import { errorName, ESCAPES } from './log-book.js'

const MODES = { jit: 'st-jit', limited: 'st-jit', interpreter: 'st' }
const SLOW_AFTER = 90

export function runtimeUrl({ mode, japanese, image, desktop, limitFrames }) {
  const query = new URLSearchParams({
    root: image.url.split('/').pop(),
    rootBase: '../../data/',
    storage: 'memory',
    storageKey: 'default',
    auto: 'true',
    'wine-override': 'nomono',
    resolution: desktop,
  })
  if (mode === 'limited') {
    query.set('disableWasmJitForWrittenCode', 'true')
    query.set('safe-memory', 'true')
  }
  if (limitFrames) query.set('skipFrameFPS', '30')
  let url = asset(`runtime/${MODES[mode] ?? MODES.jit}/boxedwine.html`) + '?' + query
  if (japanese) {
    // Boxedwine の shell は env を引用符つきの生の形でしか受け付けない。
    url += '&overlay=ja-overlay.zip&overlayBase=../../data/&env=%22LC_ALL:ja_JP.UTF-8%22'
  }
  return url
}

const HELPER = 'Z:\\opt\\novel04\\novel-input.exe'

/** Wine に渡すコマンド。文字入力を使うときは、補助プログラムが作品を起動する。 */
export function guestCommand({ program, args, inputHelper }) {
  const command = ['D:\\' + program.replaceAll('/', '\\'), ...args]
  return inputHelper ? [HELPER, ...command] : command
}

/**
 * 実行用 iframe の作成と、起動状態の判定を受け持つ。
 * 状態は「処理中 / 背景だけ / 描画あり / 失敗」を区別し、描画ありでも作品の画面とは断定しない。
 * 異常の検出（issues）は描画の有無と分けて持ち、画面が出た後も原因を確かめられるようにする。
 */
export class Launcher {
  /**
   * @param {HTMLElement} slot
   * @param {{log: import('./log-book.js').LogBook, input: import('../input/guest-input.js').GuestInput, sender: import('../input/text-sender.js').TextSender, onStatus: (status: {kind: string, text: string, issues: {level: string, text: string}[]}) => void}} options
   */
  constructor(slot, { log, input, sender, onStatus }) {
    this.slot = slot
    this.log = log
    this.input = input
    this.sender = sender
    this.onStatus = onStatus
    this.frame = null
  }

  /** @param {string[]} [warnings] 起動前に分かった、続行できる問題 */
  async start(launch, warnings = []) {
    const release = await tryLock('running')
    if (!release) {
      throw new NovelError('launch', 'already-running', '別のタブで実行中です。', { hint: '同時に動かすとメモリが足りなくなります。先にもう一方を終了してください。' })
    }
    this.release = release
    this.state = { screen: '', failed: false, stage: 'runtime', windowed: false, since: performance.now(), mode: launch.mode, issues: new Issues() }
    for (const text of warnings) this.#record(this.state.issues.add('warn', 'settings', text))
    this.sender.reset()
    if (launch.inputHelper) this.sender.helper = 'starting'
    window.novelHost = this.#host({ ...launch, command: guestCommand(launch) })
    this.#show()
    // 前回のメモリを確実に手放すため、iframe は使い回さず毎回作り直す。
    this.frame = document.createElement('iframe')
    this.frame.title = '実行画面'
    this.frame.allow = 'autoplay; fullscreen; gamepad'
    this.frame.src = runtimeUrl(launch)
    this.slot.replaceChildren(this.frame)
    this.timer = setInterval(() => this.#show(), 1000)
  }

  stop() {
    clearInterval(this.timer)
    this.input.releaseAll()
    this.input.reset()
    this.sender.reset()
    if (this.frame) this.log.event('stopped', { drawn: Boolean(this.state.drawn) })
    if (this.frame) {
      this.frame.src = 'about:blank'
      this.frame.remove()
      this.frame = null
    }
    window.novelHost = null
    this.release?.()
    this.release = null
  }

  #host(launch) {
    const { log, state, sender } = this
    return {
      launch,
      attach: window => this.input.attach(window),
      fault: (error, place) => {
        const engine = ['RuntimeError', 'CompileError', 'LinkError'].includes(error?.name)
        log.exception(error, { ...place, stage: engine ? 'wasm' : 'page' })
        if (!engine) return
        state.failed ||= '実行環境が停止しました。'
        this.#show()
      },
      stage: (stage, progress) => {
        state.stage = stage
        state.progress = progress
        if (!progress) log.event('stage', { name: stage }, { stage })
        this.#show()
      },
      selfTest: ({ ok, reason, offsets }) => {
        log.event('selftest', { ok, checked: offsets.length, max: Math.max(0, ...offsets) }, { detail: reason, stage: 'selftest', level: ok ? 'info' : 'warn' })
        state.memoryMode = !ok
      },
      imageMode: mode => log.event('wine-image', { mode }),
      driveError: (type, error) => {
        log.event('drive-error', { type, cause: errorName(error) }, { detail: error?.message, stage: type === 'space' ? 'storage' : 'mount', level: type === 'space' ? 'warn' : 'error' })
        this.#record(type === 'space'
          ? state.issues.add('warn', 'drive-space', '書き込みが上限（64 MiB）を超えました。作品には「空き容量なし」と伝えています。')
          : state.issues.add('error', 'drive-io', 'ゲームファイルの読み込みに失敗しました。ファイルが移動・削除された可能性があります。'))
      },
      screen: ({ state: screen, other }) => {
        log.event('screen', { state: screen, other: other.toFixed(4) })
        if (screen === 'content' && !state.drawn) {
          state.drawn = true
          log.event('wine-content', { ms: Math.round(performance.now() - state.since), mode: state.mode })
        }
        state.screen = screen
        this.#show()
      },
      fail: (stage, error) => {
        const failure = toNovelError(error, stage)
        log.failure(failure)
        state.failed = `${STAGES[failure.stage]}で失敗しました。${failure.message}${failure.hint}`
        this.#show()
      },
      log: (raw, isError) => {
        const text = raw.replace(ESCAPES, '') // コンソール用の制御文字が先頭に付くことがある
        const answer = sender.read(text)
        if (answer) {
          if (sender.helper === 'failed') log.event('input-helper', { result: answer.kind, status: answer.value }, { stage: 'input', level: 'warn' })
          if (answer.kind === 'start-failed') this.#record(state.issues.add('error', 'cannot-open', 'EXE を開けませんでした。'))
          return
        }
        log.engine(text)
        this.#interpret(text, isError)
      },
    }
  }

  #interpret(text, isError) {
    const { state } = this
    // Boxedwine は 10 秒ごとに、直近 20 秒の命令実行数を出力する。ウィンドウが残っていれば
    // 待機中でも 0 にはならず、すべてのプログラムが終わると最大値まで 0 になる。
    const activity = /^\[MIPS\] .*\bmax=(\d+)/.exec(text)
    if (activity) {
      const halted = activity[1] === '0'
      if (halted !== state.halted) {
        state.halted = halted
        if (halted) this.sender.end()
        if (halted) this.log.event('halted', { drawn: Boolean(state.drawn) }, { stage: 'wine', level: 'warn' })
        this.#show()
      }
      return
    }
    if (/^Showing Window/.test(text)) {
      state.windowed = true
      this.log.event('observed', { kind: 'window' }, { stage: 'wine' })
      return this.#show()
    }
    let code = 'out-of-memory'
    if (/out of memory|memory access out of bounds|Cannot enlarge memory/i.test(text)) state.failed = 'メモリが不足しました。ほかのタブやアプリを閉じてやり直してください。'
    else if (isError && /abort|runtimeerror|unable to prepare/i.test(text) && !/^wine:/.test(text)) {
      code = 'engine-stopped'
      state.failed = '実行環境が停止しました。'
    } else return this.#record(state.issues.read(text))
    this.sender.end()
    this.log.event(code, { drawn: Boolean(state.drawn) }, { stage: 'wasm', level: 'error' })
    this.#show()
  }

  #record(issue) {
    if (!issue) return
    const { level, code, text, facts } = issue
    const stage = { 'dll-missing': 'dll', 'start-failed': 'dll', 'drive-space': 'storage', 'drive-io': 'mount', settings: 'launch' }[code] ?? 'wine'
    this.log.event(code, { ...facts, drawn: Boolean(this.state.drawn) }, { detail: text, stage, level })
    this.#show()
  }

  /** 利用者が異常の内容を確認した。 */
  acknowledge() {
    this.state.issues.acknowledge()
    this.#show()
  }

  #show() {
    const { issues } = this.state
    this.onStatus({ ...this.#describe(), issues: issues.unread ? issues.list : [] })
  }

  #describe() {
    const { state } = this
    const seconds = Math.floor((performance.now() - state.since) / 1000)
    if (state.failed) return { kind: 'error', text: state.failed + ' ログを確認してください。' }
    const extra = state.memoryMode ? '代替のメモリ読み込みで動作中です。' : ''
    const status = (kind, text) => ({ kind, text: extra ? `${text} ${extra}` : text })
    if (state.issues.blocking) {
      return state.screen === 'content'
        ? status('warn', '画面に何か描かれていますが、エラーを検出しました。')
        : status('error', '作品の起動または続行を妨げるエラーを検出しました。')
    }
    if (state.halted) {
      return state.screen === 'content'
        ? status('warn', '画面は出ていますが、プログラムの動きが止まっています。')
        : status('error', state.drawn ? 'プログラムが終了しました。' : 'プログラムが画面を出さずに終了したか、停止しています。ログを確認してください。')
    }
    if (state.screen === 'content') return status('ok', '画面の描画を検出しました。作品の画面かどうかは目で確かめてください。')
    if (state.drawn) return status('warn', '背景だけの表示に戻りました。プログラムが終了した可能性があります。')
    if (state.screen === 'unknown') return status('warn', '画面の内容を自動では判定できません。作品の画面が出ているか、目で確かめてください。')
    const slow = seconds < SLOW_AFTER ? ''
      : state.mode !== 'interpreter' ? ' 終了して、実行方式を「互換（JIT なし）」にすると進む場合があります。'
        : ' 時間がかかりすぎています。ログを確認してください。'
    if (state.windowed || state.screen === 'background') {
      return status('warn', `背景だけが表示されています（${seconds} 秒経過）。作品の画面はまだ確認できていません。${slow}`)
    }
    if (state.stage === 'wine') return status('busy', `Wine を起動しています（${seconds} 秒経過。1〜3 分かかることがあります）。${slow}`)
    const { progress } = state
    return status('busy', `${STAGES[state.stage]}${progress ? `（${progress.done} / ${progress.total}）` : ''}…`)
  }
}
