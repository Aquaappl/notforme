// 吉里吉里モード（実験）の画面。診断の表示、実行エンジンの選択、音の確認を受け持つ。
import { prepareAssets } from '../krkr/assets.js'
import { MARKS } from '../krkr/launcher.js'
import { diagnose } from '../krkr/xp3.js'

const $ = id => document.getElementById(id)

const VERDICTS = {
  ready: '起動スクリプトを読めました。動くかどうかは、起動して確かめます。',
  'needs-plugins': '対応していないプラグイン（DLL）を使う作品です。途中で止まるか、一部の機能が動かない可能性があります。',
  protected: '作品のデータを標準の形式では読めません。独自の保護がかかっている可能性があります。保護は解除しないため、吉里吉里モードでは起動できません。',
  'no-startup': '起動スクリプト（startup.tjs）が見つかりません。吉里吉里モードでは起動できません。',
  broken: 'XP3 を標準の形式として読めません。独自の形式か、ファイルが壊れています。吉里吉里モードでは起動できません。',
  unreadable: '端末から XP3 を読み込めませんでした。保護や破損とは限りません。ファイルが端末にダウンロード済みか確かめて、もう一度選んでください。',
}
const startable = found => found?.verdict === 'ready' || found?.verdict === 'needs-plugins'
const seconds = ms => (ms / 1000).toFixed(2) + ' 秒'

export class KrkrPanel {
  /** @param {{log: import('../launch/log-book.js').LogBook, manifest: Promise<object>, onChange: () => void}} options */
  constructor({ log, manifest, onChange }) {
    Object.assign(this, { log, manifest, found: null, assets: null })
    for (const radio of document.getElementsByName('engine')) {
      radio.onchange = () => {
        this.#render()
        if (this.active) this.#prefetch()
        onChange()
      }
    }
  }

  /** launcher は、このパネルの onAudio を必要とするため後から渡す。 */
  bind(launcher) {
    this.launcher = launcher
    $('soundTest').onclick = () => {
      launcher.audio.open()
      launcher.audio.tone()
      this.log.event('tone', { state: launcher.audio.context.state }, { stage: 'audio' })
      this.#ask($('soundAnswer'), 'tone')
    }
    $('resumeAudio').onclick = () => launcher.audio.resume()
  }

  /** 利用者が吉里吉里モードを選んでいるか。 */
  get active() {
    return startable(this.found) && $('engineKrkr').checked
  }

  clear() {
    this.found = null
    $('engineCompat').checked = true
    $('soundAnswer').replaceChildren()
    this.#render()
  }

  /** 選んだファイルの XP3 を、この端末の中で調べる。結果は推定であり、起動の成功は約束しない。 */
  async inspect(files, { choose = false } = {}) {
    this.clear()
    this.found = await diagnose(files)
    const { found } = this
    if (found) {
      this.log.event('xp3', { verdict: found.verdict, archives: found.archives, plugins: found.plugins.length, unread: found.unread, unverified: found.unverified, video: found.video }, { detail: found.plugins.join(', '), stage: 'inspect' })
      if (choose && startable(found)) {
        $('engineKrkr').checked = true
        this.#prefetch()
      }
    }
    this.#render()
    return found
  }

  /** エンジンと書体の取得を始めておく。失敗は、起動のときに表示する。 */
  #prefetch() {
    this.assets ??= this.manifest.then(({ krkr }) => prepareAssets(krkr))
    this.assets.catch(() => { this.assets = null })
  }

  async load() {
    this.#prefetch()
    const since = performance.now()
    const assets = await this.assets
    this.log.event('krkr-assets', { cached: assets.cached, fetch: Math.round(assets.elapsed), waited: Math.round(performance.now() - since) }, { stage: 'runtime' })
    return assets
  }

  forget() {
    this.assets = null
  }

  #render() {
    const { found } = this
    $('engineChoice').hidden = !found
    $('engineKrkr').disabled = !startable(found)
    $('windowsSettings').hidden = this.active
    $('krkrSettings').hidden = !this.active
    if (!found) return
    $('krkrVerdict').textContent = [
      VERDICTS[found.verdict],
      found.plugins.length ? `見つかった未対応のプラグイン: ${found.plugins.join('、')}` : '',
      found.unread && startable(found) ? `内容を確かめられないスクリプトが ${found.unread} 件あります。` : '',
      found.unverified && startable(found) ? `XP3 のうち ${found.unverified} 個は、独自の保護の有無を判定できませんでした（読み込めない、または確かめられるファイルが足りない）。起動して確かめてください。` : '',
      found.video && startable(found) ? '動画の再生には対応していません。' : '',
      this.active ? '' : '互換モードは、これまでどおり使えます。',
    ].filter(Boolean).join('\n')
  }

  #ask(place, about) {
    const text = document.createElement('span')
    text.textContent = '音は聞こえますか？'
    place.replaceChildren(text, ...[['聞こえた', true], ['聞こえない', false]].map(([label, heard]) => {
      const button = document.createElement('button')
      Object.assign(button, { type: 'button', className: 'quiet', textContent: label })
      button.onclick = () => {
        this.log.event('heard', { source: about, heard }, { stage: 'audio', level: heard ? 'info' : 'warn' })
        text.textContent = heard ? '聞こえたと記録しました。' : '聞こえないと記録しました。本体の音量、消音スイッチ、Bluetooth の接続先を確かめてください。'
        place.replaceChildren(text)
      }
      return button
    }))
  }

  /** 実行中に、音の状態が変わったとき。 */
  audioState(state) {
    $('audioStopped').hidden = $('stage').hidden || state === 'running' || state === 'closed'
  }

  begin() {
    this.asked = false
    $('stageAnswer').replaceChildren()
    $('audioBar').hidden = false
    this.audioState(this.launcher.audio.context.state)
  }

  /** 音が出たことを検出したら、聞こえたかを 1 度だけ尋ねる。 */
  progress() {
    if (this.asked || !('sound' in this.launcher.marks)) return
    this.asked = true
    this.#ask($('stageAnswer'), 'game')
  }

  end() {
    $('audioBar').hidden = true
    const { marks } = this.launcher
    const lines = ['present', 'content', 'ready', 'sound'].map(name => `${MARKS[name]} ${name in marks ? seconds(marks[name]) : '検出なし'}`)
    return '起動のタップからの時間: ' + lines.join('、')
  }
}
