// ファイル名だけを根拠にした推定。作品名には依存しない。

const FORMATS = [
  ['吉里吉里系', /\.(xp3|ks|tjs)$/i],
  ['NScripter 系', /(^|\/)(nscript\.dat|nscr_sec\.dat|arc[0-9]*\.nsa|onscripter\.exe)$/i],
  ['Ren’Py', /\.(rpa|rpyc|rpy)$/i],
  ['ティラノスクリプト', /(^|\/)tyrano\/|tyrano\.js$/i],
  ['Artemis', /\.pfs$/i],
  ['Unity', /(^|\/)UnityPlayer\.dll$/i],
]

export function guessFormats(paths) {
  return FORMATS.filter(([, pattern]) => paths.some(path => pattern.test(path))).map(([name]) => name)
}

export const ROLES = ['本体・その他', 'ランチャー候補', '設定候補', '管理ツール候補']

export function guessRole(path) {
  const name = path.split('/').pop().toLowerCase()
  if (/unins|remove|crash|updat|redist|install|setup|patcher/.test(name)) return ROLES[3]
  if (/launcher|launch|startup|起動|ランチャ/.test(name)) return ROLES[1]
  if (/config|setting|option|設定/.test(name)) return ROLES[2]
  return ROLES[0]
}
