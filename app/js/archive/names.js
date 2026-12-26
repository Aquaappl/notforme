// UTF-8 フラグのない ZIP の、ファイル名の文字コードを推定する。

const strictUtf8 = new TextDecoder('utf-8', { fatal: true })
const isAscii = bytes => bytes.every(byte => byte < 0x80)
const hasThreeByteLead = bytes => bytes.some(byte => byte >= 0xe0 && byte < 0xf0)

/**
 * macOS / iOS の「圧縮」は UTF-8 の名前にフラグを付けない。NOVEL 03 は常に Shift_JIS として
 * 読んでいたため、これらの ZIP の日本語名が化けていた。
 * 全件が正しい UTF-8 で、かつ日本語に当たる 3 バイト文字を含むときだけ UTF-8 とみなす。
 * （半角カナ 2 文字の Shift_JIS は、2 バイトの UTF-8 としても正しく読めてしまう）
 *
 * @param {Uint8Array[]} names フラグのない名前の生バイト列
 */
export function guessEncoding(names) {
  const foreign = names.filter(name => !isAscii(name))
  if (!foreign.length) return 'utf-8'
  const valid = foreign.every(name => {
    try {
      strictUtf8.decode(name)
      return true
    } catch {
      return false
    }
  })
  return valid && foreign.some(hasThreeByteLead) ? 'utf-8' : 'shift_jis'
}
