import { NovelError, STAGES, toNovelError } from '../core/errors.js'
import { tryLock } from '../storage/session-store.js'

const MODES = { jit: 'st-jit', interpreter: 'st' }
const SLOW_AFTER = 90

function runtimeUrl({ mode, japanese, image }) {
  const query = new URLSearchParams({
    root: image.url.split('/').pop(),
    rootBase: '../../data/',
    storage: 'memory',
    storageKey: 'default',
    auto: 'true',
    'wine-override': 'nomono',
  })
  let url = `runtime/${MODES[mode] ?? MODES.jit}/boxedwine.html?${query}`
  if (japanese) {
    // Boxedwine の shell は env を引用符つきの生の形でしか受け付けない。
    url += '&overlay=ja-overlay.zip&overlayBase=../../data/&env=%22LC_ALL:ja_JP.UTF-8%22'
  }
  return url
}

/**
 * 実行用 iframe の作成と、起動状態の判定を受け持つ。
 * 状態は「処理中 / 背景だけ / 描画あり / 失敗」を区別し、描画ありでも作品の画面とは断定しない。
 */
export class Launcher {
  /**
   * @param {HTMLElement} slot
   * @param {{log: import('./log-book.js').LogBook, onStatus: (status: {kind: string, text: string}) => void}} options
   */
  constructor(slot, { log, onStatus }) {
    this.slot = slot
    this.log = log
    this.onStatus = onStatus
    this.frame = null
  }

  get window() {
    return this.frame?.contentWindow ?? null
  }

  async start(launch) {
    const release = await tryLock('running')
    if (!release) {
      throw new NovelError('launch', 'already-running', '別のタブで実行中です。', { hint: '同時に動かすとメモリが足りなくなります。先にもう一方を終了してください。' })
    }
    this.release = release
    this.state = { screen: '', failed: false, stage: 'runtime', windowed: false, since: performance.now(), mode: launch.mode }
    window.novelHost = this.#host(launch)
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
    const { log, state } = this
    return {
      launch,
      stage: (stage, progress) => {
        state.stage = stage
        state.progress = progress
        if (!progress) log.event('stage', { name: stage })
        this.#show()
      },
      selfTest: ({ ok, reason, offsets }) => {
        log.event('selftest', { ok, checked: offsets.length, max: Math.max(0, ...offsets) }, reason)
        state.memoryMode = !ok
      },
      imageMode: mode => log.event('wine-image', { mode }),
      driveError: (type, error) => {
        log.event('drive-error', { type, code: error?.code ?? error?.name ?? '' }, error?.message)
        state.notice = type === 'space'
          ? '書き込みが上限（64 MiB）を超えました。作品には「空き容量なし」と伝えています。'
          : 'ゲームファイルの読み込みに失敗しました。ファイルが移動・削除された可能性があります。'
        this.#show()
      },
      screen: ({ state: screen, other }) => {
        log.event('screen', { state: screen, other: other.toFixed(4) })
        if (screen === 'content') state.drawn = true
        state.screen = screen
        this.#show()
      },
      fail: (stage, error) => {
        const failure = toNovelError(error, stage)
        log.event('failed', { stage: failure.stage, code: failure.code }, failure.message)
        state.failed = `${STAGES[failure.stage]}で失敗しました。${failure.message}${failure.hint}`
        this.#show()
      },
      log: (text, isError) => {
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
        if (halted) this.log.event('halted', { drawn: Boolean(state.drawn) })
        this.#show()
      }
      return
    }
    const dll = /import_dll Library (\S+) .*not found/.exec(text)
    if (/^Showing Window/.test(text)) state.windowed = true
    else if (/wine: (failed to open|cannot find|could not load|could not exec)|could not load kernel32/i.test(text)) state.problem = 'EXE を開けませんでした。'
    else if (dll) state.problem = `必要な DLL が見つかりません（${dll[1]}）。`
    else if (/Unhandled (exception|page fault)/i.test(text)) state.problem = 'プログラムの内部でエラーが発生しました。'
    else if (/out of memory|memory access out of bounds|Cannot enlarge memory/i.test(text)) state.failed = 'メモリが不足しました。ほかのタブやアプリを閉じてやり直してください。'
    else if (isError && /abort|runtimeerror|unable to prepare/i.test(text)) state.failed = '実行環境が停止しました。'
    else return
    this.log.event('observed', { kind: state.failed ? 'failed' : state.windowed && !state.problem ? 'window' : 'problem' })
    this.#show()
  }

  #show() {
    this.onStatus(this.#describe())
  }

  #describe() {
    const { state } = this
    const seconds = Math.floor((performance.now() - state.since) / 1000)
    if (state.failed) return { kind: 'error', text: state.failed + ' ログを確認してください。' }
    const extra = [state.notice, state.memoryMode && '代替のメモリ読み込みで動作中です。'].filter(Boolean).join(' ')
    const status = (kind, text) => ({ kind, text: extra ? `${text} ${extra}` : text })
    if (state.problem && state.screen !== 'content') return status('error', state.problem + ' ログを確認してください。')
    if (state.halted) {
      return state.screen === 'content'
        ? status('warn', '画面は出ていますが、プログラムの動きが止まっています。')
        : status('error', state.drawn ? 'プログラムが終了しました。' : 'プログラムが画面を出さずに終了したか、停止しています。ログを確認してください。')
    }
    if (state.screen === 'content') return status('ok', '画面の描画を検出しました。作品の画面かどうかは目で確かめてください。')
    if (state.drawn) return status('warn', '背景だけの表示に戻りました。プログラムが終了した可能性があります。')
    if (state.screen === 'unknown') return status('warn', '画面の内容を自動では判定できません。作品の画面が出ているか、目で確かめてください。')
    const slow = seconds < SLOW_AFTER ? ''
      : state.mode === 'jit' ? ' 終了して、実行方式を「互換（JIT なし）」にすると進む場合があります。'
        : ' 時間がかかりすぎています。ログを確認してください。'
    if (state.windowed || state.screen === 'background') {
      return status('warn', `背景だけが表示されています（${seconds} 秒経過）。作品の画面はまだ確認できていません。${slow}`)
    }
    if (state.stage === 'wine') return status('busy', `Wine を起動しています（${seconds} 秒経過。1〜3 分かかることがあります）。${slow}`)
    const { progress } = state
    return status('busy', `${STAGES[state.stage]}${progress ? `（${progress.done} / ${progress.total}）` : ''}…`)
  }
}
