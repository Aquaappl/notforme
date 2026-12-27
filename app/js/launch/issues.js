// Wine の出力から異常を読み取る。画面に何か描かれているかどうかとは独立に扱う。
//
//   error  プログラムの起動または続行を妨げるもの（本体の DLL 不足、異常終了 など）
//   warn   続行できる可能性があるもの（任意のプラグインの DLL 不足 など）

const MAX_ISSUES = 20

const fileName = path => path.replaceAll('\\\\', '\\').split('\\').pop()
// 行頭の番号は Wine のスレッド。DLL 不足と、それによる起動失敗を結び付けるのに使う。
const MISSING_DLL = /^(?:([0-9a-f]{4}):)?err:module:import_dll Library (.+?) \(which is needed by L"(.+)"\) not found/
const START_FAILED = /^(?:([0-9a-f]{4}):)?err:module:loader_init Importing dlls for L"(.+)" failed, status ([0-9a-f]+)/
const UNIMPLEMENTED = /^wine: Call from \S+ to unimplemented function (\S+), aborting/
const UNHANDLED = /^wine: Unhandled (?!exception)([a-z ]+?)(?: on | at | in | \(|,|$)|^wine: Unhandled exception (?:code )?(\S+)/i
const CANNOT_OPEN = /wine: (failed to open|cannot find|could not load|could not exec)|could not load kernel32/i

// 配布元が決まっている、よく使われる実行時ライブラリ。原因の特定に役立ち、作品を特定できないので公開用ログに載せる。
const KNOWN_DLL = /^(d3d(8|9|10|11|compiler_\d{1,3}|x9_\d{1,3}|x10_\d{1,3}|x11_\d{1,3})|dinput8?|dsound|ddraw|xinput\d_\d|xaudio2_\d|x3daudio\d_\d|msvc[rp]\d{1,3}|vcruntime\d{1,3}|ucrtbase|mfc\d{1,3}u?|atl\d{1,3}|quartz|wmvcore|mf(plat|readwrite)?|gdiplus|mscoree|vcomp\d{1,3}|openal32|vulkan-1|opengl32|comctl32|riched20|msxml\d)\.dll$/i
export const publicDll = name => (KNOWN_DLL.test(name) ? name.toLowerCase() : 'other')

// 異常終了の種類は、Wine が出す固定の語と 8 桁の番号だけを公開用に載せる。作品が書いた文は載せない。
const KNOWN_FAULTS = new Set(['page fault', 'division by zero', 'overflow', 'array bounds', 'illegal instruction', 'stack overflow', 'privileged instruction', 'breakpoint'])
const publicStatus = code => (/^(0x)?[0-9a-f]{8}$/i.test(code) ? code.toLowerCase() : 'other')
const publicFault = (words, code) => (words === undefined ? publicStatus(code) : KNOWN_FAULTS.has(words.toLowerCase()) ? words.toLowerCase().replaceAll(' ', '-') : 'other')

export class Issues {
  constructor() {
    this.list = []
    this.unread = false
    this.missing = new Map() // スレッド番号 → 直前に見つからなかった DLL の項目
  }

  /** 1 行を読む。@returns 新しく見つかった異常、なければ null */
  read(line) {
    let match
    if ((match = MISSING_DLL.exec(line))) {
      const [, thread = '', dll, owner] = match
      const issue = this.add('warn', 'dll-missing', `${fileName(owner)} に必要な DLL（${fileName(dll)}）が見つかりません。任意の機能であれば、このまま続けられます。`, { dll: publicDll(fileName(dll)) })
      const entry = this.missing.get(thread) ?? { dlls: [], issues: [] }
      if (!entry.dlls.includes(fileName(dll))) entry.dlls.push(fileName(dll))
      if (issue) entry.issues.push(issue)
      this.missing.set(thread, entry)
      return issue
    }
    if ((match = START_FAILED.exec(line))) {
      const [, thread = '', program, status] = match
      const { dlls = [], issues = [] } = this.missing.get(thread) ?? {}
      this.missing.delete(thread)
      // 同じ DLL の「続けられるかもしれない」という警告は、起動失敗の説明に置き換える
      this.list = this.list.filter(issue => !issues.includes(issue))
      const reason = dlls.length ? `必要な DLL（${dlls.join('、')}）が見つかりません。` : `必要な DLL を読み込めません（状態 ${status}）。`
      return this.add('error', 'start-failed', `${fileName(program)} を起動できません。${reason}`, { status: publicStatus(status), dll: dlls.map(publicDll).join('+') || 'none' })
    }
    if ((match = UNIMPLEMENTED.exec(line))) {
      return this.add('error', 'unimplemented', `Wine が対応していない機能（${match[1]}）を呼び出して、プログラムが停止しました。`)
    }
    if ((match = UNHANDLED.exec(line))) {
      return this.add('error', 'unhandled', `プログラムが異常終了しました（${match[1] ?? '例外 ' + match[2]}）。画面に出ているのは、エラーの表示かもしれません。`, { type: publicFault(match[1], match[2]) })
    }
    if (CANNOT_OPEN.test(line)) return this.add('error', 'cannot-open', 'EXE を開けませんでした。')
    return null
  }

  /**
   * @param {Record<string, string>} [facts] 公開用ログにも残せる、固定の分類
   * @returns 追加した項目。すでに同じ内容があれば null
   */
  add(level, code, text, facts = {}) {
    if (this.list.some(issue => issue.text === text)) return null
    const issue = { level, code, text, facts }
    this.list.push(issue)
    if (this.list.length > MAX_ISSUES) this.list.shift()
    this.unread = true
    return issue
  }

  /** 利用者が内容を確認した。新しい異常が起きるまで、起動状態の表示には影響させない。 */
  acknowledge() {
    this.unread = false
  }

  get blocking() {
    return this.unread && this.list.some(issue => issue.level === 'error')
  }
}
