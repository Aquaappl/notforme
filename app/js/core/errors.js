// 失敗は必ず「どの段階で」「なぜ」「次に何をすればよいか」を持たせて画面へ出す。
export const STAGES = {
  select: '選択',
  directory: 'ZIP の目次の確認',
  extract: '圧縮データの展開',
  storage: '一時領域の確保',
  selftest: '読み込み経路の自己診断',
  inspect: '中身の確認',
  launch: '起動設定の確認',
  runtime: '実行環境の取得',
  mount: '仮想ドライブの準備',
  wine: 'Wine の実行',
  krkr: '吉里吉里エンジンの実行',
  script: '起動スクリプトの実行',
  audio: '音声',
  wasm: 'WebAssembly の実行',
  dll: 'DLL の読み込み',
  input: '文字の送信',
  page: '画面の処理',
}

export class NovelError extends Error {
  /**
   * @param {keyof STAGES} stage 失敗した段階
   * @param {string} code 公開用ログにも残せる固定の識別子（パスや引数を入れない）
   * @param {string} message 利用者向けの説明
   * @param {{hint?: string, cause?: unknown}} [extra]
   */
  constructor(stage, code, message, { hint = '', cause } = {}) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'NovelError'
    this.stage = stage
    this.code = code
    this.hint = hint
  }

  // Worker や iframe をまたぐと独自クラスは失われるため、素のオブジェクトで受け渡す。
  toJSON() {
    return { stage: this.stage, code: this.code, message: this.message, hint: this.hint }
  }

  static fromJSON({ stage, code, message, hint }) {
    return new NovelError(stage, code, message, { hint })
  }
}

export const isAbort = error => error?.name === 'AbortError' || error?.code === 'cancelled'

export const cancelled = stage => new NovelError(stage, 'cancelled', '中止しました。')

const NO_SPACE_HINT = '端末の空き容量を増やすか、無圧縮 ZIP64 またはフォルダを使用してください。'

/** ブラウザの例外を、段階つきのエラーへ変換する。 */
export function toNovelError(error, stage) {
  if (error instanceof NovelError) return error
  // 実行用 iframe で作られたものは別の NovelError クラスなので、instanceof では判定できない
  if (error?.name === 'NovelError' && error.stage in STAGES) return NovelError.fromJSON(error)
  if (isAbort(error)) return cancelled(stage)
  if (error?.name === 'QuotaExceededError') {
    return new NovelError('storage', 'quota-exceeded', '端末の一時領域が不足しています。', { hint: NO_SPACE_HINT, cause: error })
  }
  if (error?.name === 'NotReadableError' || error?.name === 'NotFoundError') {
    return new NovelError(stage, 'source-unreadable', '選択したファイルを読み取れません。', {
      hint: '移動・削除されたか、iCloud などからのダウンロードが終わっていない可能性があります。端末に保存してから選び直してください。',
      cause: error,
    })
  }
  return new NovelError(stage, 'unexpected', error?.message || String(error), { cause: error })
}
