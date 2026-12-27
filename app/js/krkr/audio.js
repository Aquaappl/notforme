// 吉里吉里モードの音声。起動のタップの中で AudioContext を作り、エンジンに渡す。
//
// 「作れた」「デコードできた」「再生を始めた」「音が出ている」「利用者に聞こえた」は、別々のこととして記録する。

const SILENCE = 0.001 // -60 dBFS。これを超えたら無音ではないとみなす

export class AudioGate {
  /** @param {{onState: (state: string) => void, onSound: () => void}} options */
  constructor({ onState, onSound }) {
    this.onState = onState
    this.onSound = onSound
    this.context = null
  }

  /** 必ず、タップやクリックの処理の中で同期的に呼ぶ。 */
  open() {
    if (this.context && this.context.state !== 'closed') {
      this.resume()
      return this.context
    }
    // iPhone の消音スイッチが入っていても、動画や音楽と同じように鳴らす（Safari 16.4 以降）
    try {
      if (navigator.audioSession) navigator.audioSession.type = 'playback'
    } catch {
      // 対応していなくても、再生はできる
    }
    const context = new AudioContext({ latencyHint: 'playback' })
    this.context = context
    this.master = context.createGain()
    this.analyser = context.createAnalyser()
    this.analyser.fftSize = 2048
    this.master.connect(this.analyser)
    this.analyser.connect(context.destination)
    // エンジンは context.destination へつなぐ。実際に出ていく音を調べられるよう、手前の節を見せる
    Object.defineProperty(context, 'destination', { configurable: true, value: this.master })
    context.onstatechange = () => this.onState(context.state)
    this.resume()
    return context
  }

  async resume() {
    try {
      await this.context?.resume()
    } catch {
      // 拒否されたときは state が running にならないので、表示に任せる
    }
    if (this.context) this.onState(this.context.state)
  }

  /** 最初に無音でない音が出たときに 1 度だけ知らせる。 */
  listen() {
    clearInterval(this.timer)
    const samples = new Float32Array(this.analyser.fftSize)
    this.timer = setInterval(() => {
      this.analyser.getFloatTimeDomainData(samples)
      if (!samples.some(value => Math.abs(value) > SILENCE)) return
      clearInterval(this.timer)
      this.onSound()
    }, 20)
  }

  /** 0.5 秒の音を鳴らす。 */
  tone() {
    const { context } = this
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.frequency.value = 660
    gain.gain.setValueAtTime(0, context.currentTime)
    gain.gain.linearRampToValueAtTime(0.2, context.currentTime + 0.02)
    gain.gain.linearRampToValueAtTime(0, context.currentTime + 0.5)
    oscillator.connect(gain).connect(this.master)
    oscillator.start()
    oscillator.stop(context.currentTime + 0.5)
  }

  close() {
    clearInterval(this.timer)
    const { context } = this
    this.context = null
    if (context && context.state !== 'closed') {
      context.onstatechange = null
      context.close().catch(() => {})
    }
  }
}
