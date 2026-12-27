// 作品が書いたファイルを見つけて保存へ渡し、次に起動したときに元の場所へ戻す。
//
// 数秒ごとに更新日時と大きさを調べる。書いている途中のものを拾わないよう、2 回続けて同じだったときだけ保存する。

const INTERVAL = 3000

/** iframe の中で、作品のファイルを用意した後、起動の直前に呼ぶ。saves がなければ何もしない。 */
export function keepSaves(FS, places, saves) {
  if (!saves) return
  const keeper = new SaveKeeper(FS, places, saves)
  saves.onRestored(keeper.restore())
  keeper.start()
  window.flushSaves = () => keeper.flush() // 終了と、画面を離れるときに親ページが呼ぶ
}

export class SaveKeeper {
  /**
   * @param {object} FS Emscripten のファイルシステム
   * @param {{name: string, path: string, skip?: RegExp}[]} places 調べる場所。name は保存名の先頭に付ける
   * @param {{files: {path: string, data: Uint8Array, mtime: number}[], write: (change: object) => Promise<void>, onError: (code: string, error?: Error) => void, onRecovered: () => void, maxFile: number, maxTotal: number, maxFiles: number}} saves
   */
  constructor(FS, places, saves) {
    Object.assign(this, { FS, places, saves, known: new Map(), pending: new Map(), stored: new Map(), lost: new Map(), warned: new Set(), writing: null, unsaved: '' })
  }

  #full(name) {
    const at = name.indexOf(':')
    const place = this.places.find(item => item.name === name.slice(0, at))
    const rest = name.slice(at + 1)
    if (!place || rest.split('/').some(part => !part || part === '.' || part === '..')) return null
    return place.path + '/' + rest
  }

  /** 起動の前に呼ぶ。戻せないものがあっても、起動は続ける。 */
  restore() {
    const { FS } = this
    let count = 0
    for (const { path: name, data, mtime } of this.saves.files) {
      this.lost.set(name, data.length) // 戻せなくても、保存先には残っている。上限の計算に含める
      const path = this.#full(name)
      if (!path) continue
      try {
        FS.mkdirTree(path.slice(0, path.lastIndexOf('/')))
        FS.writeFile(path, data)
        FS.utime(path, mtime, mtime)
        this.stored.set(name, data.length)
        this.lost.delete(name)
        count++
      } catch (error) {
        this.#warn('save-restore', error)
      }
    }
    return count
  }

  /** 戻した後の状態を基準にする。ここから変わったものだけを保存する。 */
  start() {
    this.known = this.#scan()
    this.timer = setInterval(() => this.check().catch(() => {}), INTERVAL)
  }

  #warn(code, error) {
    if (this.warned.has(code)) return
    this.warned.add(code)
    this.saves.onError(code, error)
  }

  #scan() {
    const { FS } = this
    const found = new Map()
    const walk = (dir, prefix, skip) => {
      let names
      try {
        names = FS.readdir(dir)
      } catch {
        return // まだない場所
      }
      for (const name of names) {
        if (name === '.' || name === '..') continue
        const path = dir + '/' + name
        const label = prefix + name
        if (skip?.test(label)) continue
        try {
          const stat = FS.lstat(path)
          if (FS.isDir(stat.mode)) walk(path, label + '/', skip)
          else if (FS.isFile(stat.mode)) found.set(label, { path, mark: +stat.mtime + ':' + stat.size, size: stat.size, mtime: +stat.mtime })
        } catch {
          // 調べている間に消えた
        }
      }
    }
    for (const { name, path, skip } of this.places) walk(path, name + ':', skip)
    return found
  }

  /**
   * 変わったものを保存する。書き込みは 1 つずつ行い、前のものが終わるまでは次を始めない。
   * @param {boolean} now 終了のときなど、落ち着くのを待たずに保存する
   * @returns {Promise<void>} 書き込みに失敗したら reject する
   */
  check(now = false) {
    if (this.writing) return this.writing
    const found = this.#scan()
    const ready = []
    const pending = new Map()
    for (const [name, item] of found) {
      if (this.known.get(name)?.mark === item.mark) continue
      if (now || this.pending.get(name) === item.mark) ready.push([name, item])
      else pending.set(name, item.mark)
    }
    this.pending = pending
    const removed = [...this.stored.keys()].filter(name => !found.has(name))
    const sizes = new Map([...this.lost, ...this.stored])
    for (const name of removed) sizes.delete(name)
    let total = [...sizes.values()].reduce((sum, size) => sum + size, 0)
    const files = []
    this.unsaved = ''
    for (const [name, item] of ready) {
      const next = total + item.size - (sizes.get(name) ?? 0)
      if (item.size > this.saves.maxFile || next > this.saves.maxTotal || (!sizes.has(name) && sizes.size >= this.saves.maxFiles)) {
        // known には入れない。終了のときにも、保存できていないことを伝えるため
        this.unsaved = 'save-too-large'
        this.#warn('save-too-large')
        continue
      }
      try {
        files.push({ path: name, data: this.FS.readFile(item.path), mtime: item.mtime })
      } catch (error) {
        this.unsaved ||= 'save-failed' // 次の機会にもう一度読む
        if (now) this.#warn('save-failed', error)
        continue
      }
      total = next
      sizes.set(name, item.size)
    }
    if (!files.length && !removed.length) return Promise.resolve()
    this.writing = this.saves.write({ files, removed }).then(() => {
      for (const { path, data } of files) {
        this.stored.set(path, data.length)
        this.lost.delete(path)
        this.known.set(path, found.get(path))
      }
      for (const name of removed) this.stored.delete(name)
      if (this.warned.delete('save-failed') && !this.unsaved) this.saves.onRecovered()
    }, error => {
      this.#warn('save-failed', error)
      throw error
    }).finally(() => { this.writing = null })
    return this.writing
  }

  /**
   * 今あるものを、すべて保存し終えるまで待つ。
   * @returns {Promise<string>} 残らず保存できたら空。できなければ理由のコード
   */
  async flush() {
    // 進行中の書き込みには、その後の変更が入っていない。失敗していても、続けて全部を書き直す
    while (this.writing) await this.writing.catch(() => {})
    try {
      await this.check(true)
    } catch {
      return 'save-failed'
    }
    return this.unsaved
  }

  stop() {
    clearInterval(this.timer)
  }
}
