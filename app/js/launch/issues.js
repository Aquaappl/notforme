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
      const issue = this.add('warn', 'dll-missing', `${fileName(owner)} に必要な DLL（${fileName(dll)}）が見つかりません。任意の機能であれば、このまま続けられます。`)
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
      return this.add('error', 'start-failed', `${fileName(program)} を起動できません。${reason}`)
    }
    if ((match = UNIMPLEMENTED.exec(line))) {
      return this.add('error', 'unimplemented', `Wine が対応していない機能（${match[1]}）を呼び出して、プログラムが停止しました。`)
    }
    if ((match = UNHANDLED.exec(line))) {
      return this.add('error', 'unhandled', `プログラムが異常終了しました（${match[1] ?? '例外 ' + match[2]}）。画面に出ているのは、エラーの表示かもしれません。`)
    }
    if (CANNOT_OPEN.test(line)) return this.add('error', 'cannot-open', 'EXE を開けませんでした。')
    return null
  }

  /** @returns 追加した項目。すでに同じ内容があれば null */
  add(level, code, text) {
    if (this.list.some(issue => issue.text === text)) return null
    const issue = { level, code, text }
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
