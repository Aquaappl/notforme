import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { DEPS, ROOT } from '../../scripts/deps.mjs'
import { addFontReplacements, japaneseOverlay } from '../../scripts/ja-overlay.mjs'
import { applyPatches } from '../../scripts/shell-patches.mjs'

const read = path => readFileSync(join(ROOT, path), 'utf8')

test('置換元がちょうど 1 か所でなければ、ビルドを止める', () => {
  assert.equal(applyPatches('x', 'a b c', [{ find: 'b', replace: '$& $1' }]), 'a $& $1 c')
  assert.throws(() => applyPatches('x', 'a b b', [{ find: 'b', replace: '' }]), /2 か所/)
  assert.throws(() => applyPatches('x', 'a', [{ find: 'b', replace: '' }]), /0 か所/)
})

test('依存物は、版を固定した HTTPS と SHA-256 を持つ', () => {
  for (const { url, sha256, license } of Object.values(DEPS)) {
    assert.match(url, /^https:\/\//)
    assert.doesNotMatch(url, /latest|\/main\/|\/master\//)
    assert.match(sha256, /^[0-9a-f]{64}$/)
    assert.ok(license)
  }
  // 参照版と同じ Boxedwine / Wine を使い続けていること
  assert.ok(read('reference/novel03.yml').includes(DEPS.boxedwine.sha256))
})

test('日本語環境のレジストリ', () => {
  const registry = addFontReplacements('WINE REGISTRY Version 2\n\n[A] 1\n"x"="y"\n')
  assert.match(registry, /\[Software\\\\Wine\\\\Fonts\\\\Replacements\]\n/)
  assert.ok(registry.includes('"MS Gothic"="BIZ UDGothic"'))
  assert.ok(registry.includes('"\\xff2d\\xff33 \\x30b4\\x30b7\\x30c3\\x30af"="BIZ UDGothic"'))
  assert.throws(() => addFontReplacements('x'))
  assert.throws(() => addFontReplacements(registry), /すでに/)
  assert.equal(japaneseOverlay({ userReg: 'WINE REGISTRY Version 2\n', fonts: {} })['usr/lib/locale/ja_JP.utf8.link'], 'en_US.utf8')
})

test('PR のワークフローは公開せず、公開は main だけで行う', () => {
  const ci = read('.github/workflows/ci.yml')
  const pages = read('.github/workflows/pages.yml')
  assert.match(ci, /pull_request:/)
  assert.doesNotMatch(ci, /deploy-pages|pages: write|id-token|pull_request_target|secrets\./)
  assert.match(pages, /push:\s+branches: \[main\]/)
  assert.doesNotMatch(pages, /pull_request/)
  assert.match(pages, /path: dist/)
  for (const text of [ci, pages]) {
    for (const [, reference] of text.matchAll(/uses: (?!\.\/)(\S+)/g)) assert.match(reference, /@[0-9a-f]{40}$/, reference + ' は commit SHA で固定する')
  }
})
