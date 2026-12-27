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
  window.flushSaves = () => keeper.check(true) // 終了と、画面を離れるときに親ページが呼ぶ
}

export class SaveKeeper {
  /**
   * @param {object} FS Emscripten のファイルシステム
   * @param {{name: string, path: string, skip?: RegExp}[]} places 調べる場所。name は保存名の先頭に付ける
   * @param {{files: {path: string, data: Uint8Array, mtime: number}[], write: (change: object) => Promise<void>, onError: (code: string, error?: Error) => void, maxFile: number, maxTotal: number}} saves
   */
  constructor(FS, places, saves) {
    Object.assign(this, { FS, places, saves, known: new Map(), pending: new Map(), stored: new Map(), warned: new Set() })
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
      const path = this.#full(name)
      if (!path) continue
      try {
        FS.mkdirTree(path.slice(0, path.lastIndexOf('/')))
        FS.writeFile(path, data)
        FS.utime(path, mtime, mtime)
        this.stored.set(name, data.length)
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

  /** @param {boolean} now 終了のときなど、落ち着くのを待たずに保存する */
  check(now = false) {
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
    const files = []
    let total = [...this.stored.values()].reduce((sum, size) => sum + size, 0)
    for (const [name, item] of ready) {
      total += item.size - (this.stored.get(name) ?? 0)
      if (item.size > this.saves.maxFile || total > this.saves.maxTotal) {
        total -= item.size - (this.stored.get(name) ?? 0)
        this.known.set(name, item)
        this.#warn('save-too-large')
        continue
      }
      try {
        files.push({ path: name, data: this.FS.readFile(item.path), mtime: item.mtime })
      } catch {
        // 次の機会にもう一度読む
      }
    }
    if (!files.length && !removed.length) return this.writing ?? Promise.resolve()
    // 順番が入れ替わらないよう、前の保存が終わってから書く
    this.writing = (this.writing ?? Promise.resolve()).then(() => this.saves.write({ files, removed })).then(() => {
      for (const { path, data } of files) {
        this.stored.set(path, data.length)
        this.known.set(path, found.get(path))
      }
      for (const name of removed) this.stored.delete(name)
    }, error => this.#warn('save-failed', error))
    return this.writing
  }

  stop() {
    clearInterval(this.timer)
  }
}
