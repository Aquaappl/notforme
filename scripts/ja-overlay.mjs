// 日本語環境の追加データ。Boxedwine の overlay 機能で、Wine のイメージに重ねて使う。
//
// 1. glibc に ja_JP.UTF-8 があるように見せる。Wine は LC_ALL から ANSI コードページ（932）を
//    決めるが、glibc 側のロケールがないと setlocale が失敗し、日本語のファイル名が壊れる。
//    LC_CTYPE の文字分類は en_US.UTF-8 と共通なので、リンクで足りる（.link は Boxedwine の表記）。
// 2. 日本語フォントを追加し、作品がよく指定する Windows の書体名を割り当てる。
// 3. ゲームでは使わない Wine のサービスを止め、起動を短くする。

const FIXED = 'BIZ UDGothic'
const PROPORTIONAL = 'BIZ UDPGothic'
const REPLACEMENTS = {
  [FIXED]: ['MS Gothic', 'ＭＳ ゴシック', 'MS Mincho', 'ＭＳ 明朝'],
  [PROPORTIONAL]: ['MS PGothic', 'ＭＳ Ｐゴシック', 'MS UI Gothic', 'MS PMincho', 'ＭＳ Ｐ明朝', 'Meiryo', 'メイリオ', 'Yu Gothic', '游ゴシック', 'Yu Mincho', '游明朝'],
}
const PREFIX = 'home/username/.wine/'

// Wine のレジストリファイルは、ASCII 以外を \xHHHH で表す。
const escapeName = name => [...name].map(c => (/[\x20-\x7e]/.test(c) ? c : '\\x' + c.charCodeAt(0).toString(16).padStart(4, '0'))).join('')

export function addFontReplacements(userReg) {
  if (!userReg.startsWith('WINE REGISTRY Version 2')) throw new Error('user.reg の形式が想定と違います')
  if (/^\[Software\\\\Wine\\\\Fonts\\\\Replacements\]/m.test(userReg)) throw new Error('user.reg にはすでに置換の設定があります')
  const lines = Object.entries(REPLACEMENTS).flatMap(([font, names]) => names.map(name => `"${escapeName(name)}"="${font}"`))
  return `${userReg.trimEnd()}\n\n[Software\\\\Wine\\\\Fonts\\\\Replacements]\n${lines.join('\n')}\n`
}

// Bluetooth、HID（ゲームパッド）、イベントログ。ネットワークや PlugPlay は、作品が状態を尋ねることがあるので残す
const UNUSED_SERVICES = ['Eventlog', 'winebth', 'winebus', 'winehid']

/** 文字コードを変えないよう、1 バイトを 1 文字として扱う。 */
export function disableServices(systemReg) {
  let text = Array.from(systemReg, byte => String.fromCharCode(byte)).join('')
  let count = 0
  for (const name of UNUSED_SERVICES) {
    text = text.replaceAll(new RegExp(`(\\[System\\\\\\\\(?:CurrentControlSet|ControlSet001)\\\\\\\\Services\\\\\\\\${name}\\][^[]*?"Start"=dword:)\\w{8}`, 'g'), (_, head) => (count++, head + '00000004'))
  }
  if (count !== UNUSED_SERVICES.length) throw new Error(`止めるサービスが ${count} 件しか見つかりません`)
  return Uint8Array.from(text, char => char.charCodeAt(0))
}

/**
 * @param {{systemReg: Uint8Array, userReg: string, fonts: Record<string, Uint8Array>}} input
 * @returns {Record<string, string | Uint8Array>} ZIP 内のパスと内容
 */
export function japaneseOverlay({ systemReg, userReg, fonts }) {
  const files = {
    'usr/lib/locale/ja_JP.utf8.link': 'en_US.utf8',
    [PREFIX + 'system.reg']: disableServices(systemReg),
    [PREFIX + 'user.reg']: addFontReplacements(userReg),
  }
  for (const [name, bytes] of Object.entries(fonts)) files[PREFIX + 'drive_c/windows/Fonts/' + name] = bytes
  return files
}
