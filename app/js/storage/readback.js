import { NovelError } from '../core/errors.js'
import { crc32 } from '../core/crc32.js'
import { readBlobSync } from '../drive/blob-reader.js'

/**
 * 端末内に書いたデータを、ゲーム実行時と同じ同期読み込みで読み戻して確かめる。
 * 「書けた」という戻り値だけでは成功とみなさない。
 */
export function verifyReadback(file, { size, samples }, read = readBlobSync) {
  if (file.size !== size) {
    throw new NovelError('storage', 'readback-size', `一時領域のサイズが一致しません（期待 ${size}、実際 ${file.size}）。`, {
      hint: '端末の空き容量を確認してやり直すか、無圧縮 ZIP64 またはフォルダを使用してください。',
    })
  }
  for (const { offset, length, crc } of samples) {
    let actual
    try {
      actual = crc32(read(file.slice(offset, offset + length)))
    } catch (error) {
      throw new NovelError('storage', 'readback-failed', `一時領域を読み戻せません（${error.message}）。`, {
        hint: '無圧縮 ZIP64 またはフォルダを使用してください。',
        cause: error,
      })
    }
    if (actual !== crc) {
      throw new NovelError('storage', 'readback-mismatch', '一時領域の内容が書き込んだデータと一致しません。', {
        hint: 'このブラウザでは圧縮 ZIP を安全に扱えません。無圧縮 ZIP64 またはフォルダを使用してください。',
      })
    }
  }
}
