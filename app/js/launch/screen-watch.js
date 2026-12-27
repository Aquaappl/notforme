// canvas の画素を調べ、「背景だけ」と「何かが描かれている」を見分ける。
// Wine は作品の起動に失敗していても単色のデスクトップを表示するため、
// ウィンドウ生成のログだけでは起動成功とみなせない。

const WIDTH = 200
const HEIGHT = 150
const MIN_RATIO = 0.002 // 最も多い色以外が、この割合を超えたら描画ありとする

/** RGBA の画素列から、最も多い色と、それ以外の割合を求める。 */
export function analyzePixels(data) {
  const counts = new Map()
  const total = data.length / 4
  for (let i = 0; i < data.length; i += 4) {
    // 縮小時のわずかな色ずれを吸収するため、下位 3 ビットは見ない
    const color = data[i + 3] ? ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3) : -1
    counts.set(color, (counts.get(color) ?? 0) + 1)
  }
  let color = -1
  let most = 0
  for (const [key, count] of counts) if (count > most) [color, most] = [key, count]
  const other = (total - most) / total
  if (other > MIN_RATIO) return { state: 'content', other }
  return { state: color <= 0 ? 'blank' : 'background', other }
}

export class ScreenWatch {
  /** @param {(result: {state: string, other: number}) => void} onChange */
  constructor(document, onChange, interval = 1000) {
    this.document = document
    this.onChange = onChange
    this.sample = document.createElement('canvas')
    this.sample.width = WIDTH
    this.sample.height = HEIGHT
    this.context = this.sample.getContext('2d', { willReadFrequently: true })
    this.last = ''
    this.timer = setInterval(() => this.check(), interval)
  }

  check() {
    const result = this.#sample()
    if (result.state === this.last) return
    this.last = result.state
    this.onChange(result)
  }

  #sample() {
    const { context, document } = this
    try {
      context.clearRect(0, 0, WIDTH, HEIGHT)
      for (const id of ['canvas', 'boxedwine-webgl-canvas-0']) {
        const canvas = document.getElementById(id)
        // 使われていない描画面は、隠れていても真っ黒な内容を持つことがある。重ねると作品の画面が消える
        if (canvas?.width && canvas.height && canvas.checkVisibility({ visibilityProperty: true })) context.drawImage(canvas, 0, 0, WIDTH, HEIGHT)
      }
      return analyzePixels(context.getImageData(0, 0, WIDTH, HEIGHT).data)
    } catch {
      // GPU を使えない仮想マシンの Safari では、画素の取得が InvalidStateError になる。
      // 「背景だけ」とも「描画あり」とも言えないので、判定できないことをそのまま伝える。
      return { state: 'unknown', other: 0 }
    }
  }

  stop() {
    clearInterval(this.timer)
  }
}
