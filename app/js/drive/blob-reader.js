// Blob / File を「同期的に」範囲読み込みする唯一の経路。
//
// Boxedwine の単一スレッド版はメインスレッドで動き、ゲストの read() はその場で値を返す必要が
// ある。メインスレッドで使える同期読み込みは blob: URL への同期 XMLHttpRequest だけで、
// responseType は指定できない（InvalidAccessError）。そのため 1 バイトを 1 文字へ写す
// x-user-defined で受け取り、下位 8 ビットを取り出す。

const SENTINEL = 0x4e
const SENTINEL_BYTES = Uint8Array.of(SENTINEL)

export class SyncReadError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'SyncReadError'
    this.code = code
  }
}

/**
 * 先頭の番兵 1 バイトは必須。responseText のデコードは overrideMimeType より BOM を優先するため、
 * 範囲の先頭が FF FE / FE FF / EF BB BF だと UTF-16 / UTF-8 として読まれてデータが壊れる
 * （Chromium と WebKit の両方で再現する）。番兵があれば先頭は決して BOM にならない。
 *
 * @param {Blob} blob 読み込む範囲だけに slice 済みの Blob
 * @returns {Uint8Array}
 */
export function readBlobSync(blob) {
  const size = blob.size
  if (!size) return new Uint8Array(0)
  const url = URL.createObjectURL(new Blob([SENTINEL_BYTES, blob]))
  try {
    const request = new XMLHttpRequest()
    request.open('GET', url, false)
    request.overrideMimeType('text/plain; charset=x-user-defined')
    try {
      request.send()
    } catch (error) {
      throw new SyncReadError('xhr-failed', '同期読み込みが拒否されました: ' + (error?.name || error))
    }
    const text = request.responseText
    if (text.length !== size + 1) {
      throw new SyncReadError('length-mismatch', `読み込んだ長さが違います（期待 ${size}、実際 ${Math.max(0, text.length - 1)}）`)
    }
    if (text.charCodeAt(0) !== SENTINEL) throw new SyncReadError('decode-mismatch', 'バイト列を正しく受け取れません')
    const bytes = new Uint8Array(size)
    // Uint8Array への代入で下位 8 ビットだけが残る（0x80–0xFF は U+F780–U+F7FF で届く）。
    for (let i = 0; i < size; i++) bytes[i] = text.charCodeAt(i + 1)
    return bytes
  } finally {
    URL.revokeObjectURL(url)
  }
}
