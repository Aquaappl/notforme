// 配信ファイルの場所。JS、CSS、エンジンなどは版ごとのフォルダ（v/<コミット>/）にまとめて配信する。
// ブラウザに古い版のファイルが残っていても、HTML と違う版の処理が混ざらない。
const base = new URL('../../', import.meta.url)

/** この版のフォルダにあるファイルの URL。ページの場所ではなく、このスクリプトの場所を基準にする。 */
export const asset = path => new URL(path, base).href

/** 公開ページのパス。端末内の保存名に使うので、版が変わっても同じ値にする。 */
export const sitePath = (pathname = base.pathname) => pathname.replace(/v\/[\w-]+\/$/, '')
