/**
 * ファイルの一部を指す、軽い Blob の代わり。
 *
 * Blob.slice() は、作るたびにブラウザの別プロセスへの登録が発生する。10 万件の ZIP で
 * 先に全件を slice すると Chromium で 30 秒ほどかかったため、読むときにだけ作る。
 */
export class FileRange {
  constructor(file, start, size) {
    this.file = file
    this.start = start
    this.size = size
  }

  slice(from = 0, to = this.size) {
    const end = Math.min(to, this.size)
    return this.file.slice(this.start + Math.min(from, end), this.start + end)
  }

  arrayBuffer() {
    return this.slice().arrayBuffer()
  }
}
