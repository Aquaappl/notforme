import { NovelError, STAGES, toNovelError } from '../core/errors.js'
import { asset } from '../core/site.js'
import { Issues } from '../launch/issues.js'
import { errorName } from '../launch/log-book.js'
import { tryLock } from '../storage/session-store.js'
import { AudioGate } from './audio.js'

/** 計測する時点。起動のタップを 0 とする。公開用ログには、この名前とミリ秒だけを残す。 */
export const MARKS = {
  audio: '音声の準備',
  engine: 'エンジンの開始',
  present: '最初の描画',
  content: '単色でない最初の画面',
  ready: '操作できる状態',
  decoded: '最初の音のデコード',
  started: '最初の音の再生開始',
  sound: '無音でない最初の音',
}

/**
 * 吉里吉里モードの起動と状態の判定。Boxedwine 版の Launcher と同じ形で使う。
 * 画面が単色なだけでは、終了や失敗とは言わない。終了は、エンジンが終了を伝えたときだけ表示する。
 */
export class KrkrLauncher {
  constructor(slot, { log, input, sender, onStatus, onAudio }) {
    Object.assign(this, { slot, log, input, sender, onStatus, frame: null })
    this.audio = new AudioGate({
      onState: state => {
        if (this.state && state !== this.state.audio) {
          this.state.audio = state
          log.event('audio-context', { state }, { stage: 'audio', level: state === 'running' ? 'info' : 'warn' })
        }
        onAudio(state)
      },
      onSound: () => {
        this.#mark('sound')
        this.#show()
      },
    })
  }

  /** 起動のタップの中で、最初に同期的に呼ぶ。時間の計測もここから始める。 */
  tap() {
    this.tapped = performance.now()
    this.marks = {}
    this.state = null
    this.audio.open()
    this.#mark('audio')
  }

  /** @param {{files: {path: string, blob: Blob}[], project: string, assets: object, waited: number}} launch */
  async start(launch, warnings = []) {
    const release = await tryLock('running')
    if (!release) {
      this.audio.close()
      throw new NovelError('launch', 'already-running', '別のタブで実行中です。', { hint: '同時に動かすとメモリが足りなくなります。先にもう一方を終了してください。' })
    }
    this.release = release
    this.state = { stage: 'krkr', failed: '', ended: false, drawn: false, screen: '', audio: this.audio.context.state, since: performance.now(), issues: new Issues() }
    for (const text of warnings) this.#record('warn', 'settings', text, 'launch')
    this.log.event('audio-context', { state: this.state.audio }, { stage: 'audio' })
    this.sender.reset()
    this.audio.listen()
    window.novelHost = this.#host(launch)
    this.#show()
    this.frame = document.createElement('iframe')
    this.frame.title = '実行画面'
    this.frame.allow = 'autoplay; fullscreen; gamepad'
    this.frame.src = asset('runtime/krkr.html')
    this.slot.replaceChildren(this.frame)
  }

  stop() {
    this.input.releaseAll()
    this.input.reset()
    this.sender.reset()
    if (this.frame) {
      this.log.event('stopped', { drawn: this.state.drawn }, { stage: 'krkr' })
      this.frame.src = 'about:blank'
      this.frame.remove()
      this.frame = null
    }
    this.audio.close()
    window.novelHost = null
    this.release?.()
    this.release = null
  }

  /** 利用者が異常の内容を確認した。 */
  acknowledge() {
    this.state.issues.acknowledge()
    this.#show()
  }

  #mark(name) {
    if (!this.marks || name in this.marks) return
    this.marks[name] = Math.round(performance.now() - this.tapped)
    this.log.event('timing', { mark: name, ms: this.marks[name] }, { stage: ['audio', 'decoded', 'started', 'sound'].includes(name) ? 'audio' : 'krkr' })
  }

  #record(level, code, text, stage = 'krkr', facts = {}) {
    if (!this.state.issues.add(level, code, text)) return
    this.log.event(code, facts, { detail: text, level, stage })
  }

  #host(launch) {
    const { log, state } = this
    return {
      launch,
      audioContext: this.audio.context,
      attach: window => this.input.attach(window),
      fault: (error, place) => {
        const engine = ['RuntimeError', 'CompileError', 'LinkError'].includes(error?.name)
        log.exception(error, { ...place, stage: engine ? 'wasm' : 'page' })
        if (engine) this.#fail('吉里吉里エンジンが停止しました。')
      },
      stage: name => {
        state.stage = name
        log.event('stage', { name }, { stage: name })
        this.#show()
      },
      selfTest: ({ ok, reason, offsets }) => log.event('selftest', { ok, checked: offsets.length, max: Math.max(0, ...offsets) }, { detail: reason, stage: 'selftest', level: ok ? 'info' : 'warn' }),
      driveError: (type, error) => {
        const space = type === 'space'
        this.#record(space ? 'warn' : 'error', space ? 'drive-space' : 'drive-io', space
          ? '書き込みが上限（64 MiB）を超えました。'
          : 'ゲームファイルの読み込みに失敗しました。ファイルが移動・削除された可能性があります。', space ? 'storage' : 'mount', { cause: errorName(error) })
        this.#show()
      },
      screen: ({ state: screen, other }) => {
        log.event('screen', { state: screen, other: other.toFixed(4) }, { stage: 'krkr' })
        state.screen = screen
        if (screen === 'content') {
          state.drawn = true
          this.#mark('content')
        }
        this.#show()
      },
      fail: (stage, error) => {
        const failure = toNovelError(error, stage)
        log.failure(failure)
        this.#fail(`${STAGES[failure.stage]}で失敗しました。${failure.message}${failure.hint}`)
      },
      log: text => log.engine(text, 'krkr'),
      event: (kind, text) => this.#event(kind, text),
    }
  }

  #event(kind, text) {
    const { state } = this
    if (kind === 'engine-start') this.#mark('engine')
    else if (kind === 'startup-begin') state.stage = 'script'
    else if (kind === 'first-present') this.#mark('present')
    else if (kind === 'startup-end') {
      // 起動スクリプトが終わり、次の画面の更新を迎えた時点。ここから入力が処理される
      this.frame?.contentWindow.requestAnimationFrame(() => {
        state.ready = true
        this.#mark('ready')
        this.#show()
      })
    } else if (kind === 'audio-decoded') this.#mark('decoded')
    else if (kind === 'audio-started') this.#mark('started')
    else if (kind === 'plugin-missing') this.#record('warn', 'plugin-missing', `作品が、対応していないプラグイン（${text}）を要求しました。続行できないときは、互換モードをお試しください。`)
    else if (kind === 'modal-unsupported') this.#record('warn', 'modal-unsupported', '作品が確認の画面を開こうとしましたが、このモードでは表示できません。続行できないときは、互換モードをお試しください。')
    else if (kind === 'script-error') this.#record('error', 'script-error', `スクリプトでエラーが起きました。${text}`)
    else if (kind === 'fatal') {
      this.#record('error', 'engine-fatal', `起動できませんでした。${text}`)
      this.#fail('作品を起動できませんでした。互換モードをお試しください。')
    } else if (kind === 'abort') {
      this.log.event('engine-stopped', { drawn: state.drawn }, { stage: 'wasm', level: 'error' })
      this.#fail('吉里吉里エンジンが停止しました。')
    } else if (kind === 'exit') {
      if (state.ended) return
      state.ended = true
      this.log.event('exited', { drawn: state.drawn }, { stage: 'krkr' })
    }
    this.#show()
  }

  #fail(text) {
    this.state.failed ||= text
    this.#show()
  }

  #show() {
    if (!this.state || !this.release) return
    const { issues } = this.state
    this.onStatus({ ...this.#describe(), issues: issues.unread ? issues.list : [] })
  }

  #describe() {
    const { failed, ended, issues, drawn, ready, screen, stage } = this.state
    if (failed) return { kind: 'error', text: failed }
    if (issues.blocking) return { kind: 'error', text: '作品でエラーが起きています。下の内容を確かめてください。' }
    if (ended) return { kind: 'warn', text: '作品が終了しました。「終了」で戻れます。' }
    if (drawn) return { kind: 'ok', text: '画面の描画を検出しました。' }
    if (screen === 'unknown') return { kind: 'warn', text: '画面の内容を判定できません。目で確かめてください。' }
    if (ready) return { kind: 'warn', text: '作品は動いています。画面はまだ単色です（演出や待ち時間の場合もあります）。' }
    return { kind: 'busy', text: `${STAGES[stage] ?? STAGES.krkr}…` }
  }
}
