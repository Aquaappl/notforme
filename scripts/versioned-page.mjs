/** 入口の HTML の JS と CSS を版のフォルダへ向け、HTML 自身の版も書き込む。 */
export function versionedPage(html, base, commit) {
  let count = 0
  const page = html
    .replace(/(src|href)="((?:js|css)\/[^"]+)"/g, (_, name, path) => (count++, `${name}="${base}${path}"`))
    .replace('<meta name="novel-build" content="">', () => (count++, `<meta name="novel-build" content="${commit}">`))
  if (count !== 4) throw new Error(`index.html の書き換えが ${count} か所（4 か所のはず）`)
  return page
}
