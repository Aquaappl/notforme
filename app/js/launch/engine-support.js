// Boxedwine 26R2 は、WebAssembly の例外処理の新しい形式（try_table / exnref）で
// ビルドされている。対応していない Safari 18.4 より前では、エンジンを読み込めない。
// 約 100 MB を取得した後で失敗しないよう、最小のモジュールで先に確かめる。

// (module (func (try_table)))
const TRY_TABLE = Uint8Array.of(
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
  0x03, 0x02, 0x01, 0x00,
  0x0a, 0x08, 0x01, 0x06, 0x00, 0x1f, 0x40, 0x00, 0x0b, 0x0b,
)

export const ENGINE_REQUIREMENT = 'iOS 18.4 / Safari 18.4 以降が必要です。'

/** ロックダウンモードなど、WebAssembly 自体が使えない場合も false になる。 */
export function engineSupported() {
  try {
    return WebAssembly.validate(TRY_TABLE)
  } catch {
    return false
  }
}
