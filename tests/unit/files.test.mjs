import assert from 'node:assert/strict'
import { test } from 'node:test'
import { toNovelError, NovelError } from '../../app/js/core/errors.js'
import { FileRange } from '../../app/js/core/file-range.js'
import { guessFormats, guessRole } from '../../app/js/files/classify.js'
import { inspectFiles } from '../../app/js/files/inspect.js'
import { checkCollisions, composeName, normalizePath } from '../../app/js/files/paths.js'
import { inspectExe } from '../../app/js/files/pe.js'
import { fakeExe, fakeX64 } from '../support/fixtures.mjs'

const code = expected => error => error instanceof NovelError && error.code === expected

test('パスの正規化', () => {
  assert.equal(normalizePath('a\\b\\c.exe'), 'a/b/c.exe')
  assert.equal(normalizePath('./a/b'), 'a/b')
  assert.equal(normalizePath('ゲーム/がぱ.exe'.normalize('NFD')), 'ゲーム/がぱ.exe')
  for (const bad of ['../a', 'a/../b', '/a', 'a//b', 'C:/a', 'a/', '', '.', 'a\0b', 'a\nb']) assert.throws(() => normalizePath(bad), code('invalid-path'), bad)
})

test('合成は結合文字だけに限り、CP932 の拡張漢字は変えない', () => {
  // U+FA10・U+FA19 は、文字列全体を NFC にすると別の漢字へ置き換わる
  for (const name of ['\ufa10', '\ufa19\u3042', 'が', 'ＡＢＣ①']) assert.equal(composeName(name), name)
  assert.notEqual('\ufa10'.normalize('NFC'), '\ufa10')
  assert.equal(composeName('\ufa10か\u3099'), '\ufa10が')
  assert.equal(composeName('e\u0301'), 'é')
  assert.equal(composeName('한'.normalize('NFD')), '한')
})

test('重複と衝突', () => {
  assert.throws(() => checkCollisions(['a', 'a']), code('duplicate-path'))
  assert.throws(() => checkCollisions(['a/b', 'a']), code('path-conflict'))
  const { dirs, caseConflicts } = checkCollisions(['x/y/z.txt', 'x/Y/z.txt', 'x/w.txt'])
  assert.deepEqual(dirs, ['x', 'x/Y', 'x/y'])
  assert.equal(caseConflicts, 1)
})

test('EXE の種類', async () => {
  const arch = async bytes => { const { arch, runnable } = await inspectExe(new Blob([bytes])); return [arch, runnable] }
  assert.deepEqual(await arch(fakeExe()), ['x86', true])
  assert.deepEqual(await arch(fakeX64()), ['x64', false])
  assert.deepEqual(await arch(fakeExe({ machine: 0xaa64, magic: 0x20b })), ['arm64', false])
  assert.deepEqual(await arch(fakeExe({ characteristics: 0x2102 })), ['dll', false])
  assert.deepEqual(await arch(Buffer.from('not an exe')), ['invalid', false])
  assert.deepEqual(await arch(fakeExe().subarray(0, 0x90)), ['dos', false])
  const ne = fakeExe()
  ne.write('NE', 0x80, 'latin1')
  assert.deepEqual(await arch(ne), ['win16', false])
  assert.match((await inspectExe(new Blob([fakeExe({ clr: true })]))).note, /Wine Mono/)
  assert.equal((await inspectExe(new Blob([fakeExe()]))).note, '')
})

test('形式と役割の推定は名前だけを見る', () => {
  assert.deepEqual(guessFormats(['data.xp3', 'x/UnityPlayer.dll']), ['吉里吉里系', 'Unity'])
  assert.deepEqual(guessFormats(['readme.txt']), [])
  assert.equal(guessRole('a/unins000.exe'), '管理ツール候補')
  assert.equal(guessRole('ゲーム起動.exe'), 'ランチャー候補')
  assert.equal(guessRole('環境設定.exe'), '設定候補')
  assert.equal(guessRole('launcher/game.exe'), '本体・その他')
})

test('候補は本体・ランチャー・設定・管理ツールの順に並ぶ', async () => {
  const files = ['unins000.exe', 'config.exe', 'launcher.exe', 'b.exe', 'a/a.exe', 'data.xp3'].map(path => ({ path, blob: new Blob([fakeExe()]) }))
  const info = await inspectFiles(files)
  assert.deepEqual(info.exes.map(exe => exe.path), ['a/a.exe', 'b.exe', 'launcher.exe', 'config.exe', 'unins000.exe'])
  assert.deepEqual(info.dirs, ['', 'a'])
  await assert.rejects(inspectFiles([{ path: 'a.txt', blob: new Blob([]) }]), code('no-exe'))
  await assert.rejects(inspectFiles([]), code('empty'))
})

test('別レルムの NovelError も、段階と対処法を保つ', () => {
  const foreign = { name: 'NovelError', stage: 'selftest', code: 'x', message: 'm', hint: 'h' }
  const error = toNovelError(foreign, 'mount')
  assert.deepEqual([error.stage, error.code, error.message, error.hint], ['selftest', 'x', 'm', 'h'])
  assert.equal(toNovelError(new DOMException('', 'QuotaExceededError'), 'extract').code, 'quota-exceeded')
  assert.equal(toNovelError(new DOMException('', 'AbortError'), 'extract').code, 'cancelled')
  assert.equal(toNovelError(new Error('x'), 'extract').stage, 'extract')
})

test('ファイルの一部は、Blob と同じ範囲の規則で読める', async () => {
  const file = new Blob(['0123456789'])
  const range = new FileRange(file, 2, 5)
  const text = async (...args) => (await range.slice(...args)).text()
  assert.equal(range.size, 5)
  assert.equal(Buffer.from(await range.arrayBuffer()).toString(), '23456')
  assert.deepEqual([await text(), await text(1, 3), await text(3, 99), await text(5, 9), await text(9, 12)], ['23456', '34', '56', '', ''])
})
