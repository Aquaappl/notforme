// 吉里吉里２に付属する標準のシナリオの仕組み（KAG3）。「改変・配布は自由」とされているが、
// リポジトリにも配信物にも含めず、試験のときに固定したコミットから取り出す。
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from '../../scripts/deps.mjs'
import { demoFiles } from '../../scripts/krkr-demo.mjs'

const COMMIT = 'dec49af97e174d31059c3ccd7efc700ba3c6b788'
const PATH = 'kirikiri2/branches/2.32stable/kag3/template'
const CACHE = join(ROOT, '.cache/kag3-' + COMMIT.slice(0, 12))

function template() {
  if (!existsSync(CACHE)) {
    const work = CACHE + '.partial'
    rmSync(work, { recursive: true, force: true })
    mkdirSync(work, { recursive: true })
    const git = (...args) => execFileSync('git', ['-C', work, '-c', 'advice.detachedHead=false', '-c', 'core.autocrlf=false', ...args], { stdio: 'ignore' })
    git('init', '-q')
    git('remote', 'add', 'origin', 'https://github.com/krkrz/krkr2.git')
    git('fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', COMMIT)
    git('sparse-checkout', 'set', PATH)
    git('checkout', '-q', COMMIT)
    renameSync(work, CACHE)
  }
  return join(CACHE, PATH)
}

const FACES = { image: ['background.png', 'background2.png'], bgm: ['tone.ogg'], sound: ['tone.wav'] }

/** 標準の KAG3 に、自作のシナリオと素材を入れた作品を作る。 */
export function writeKag3(dir, scenario) {
  cpSync(template(), dir, { recursive: true })
  const files = demoFiles()
  for (const [folder, names] of Object.entries(FACES)) for (const name of names) writeFileSync(join(dir, folder, name), files[name])
  // 配布時の手順どおりに Config.~new の名前を変え、版の印を足す。音は Wave にする
  const config = readFileSync(join(dir, 'system/Config.~new'), 'latin1').replace(';type = "MIDI";', ';type = "Wave";')
  writeFileSync(join(dir, 'system/Config.tjs'), config + '\r\n;global.config_version = "3.32 stable rev. 2";\r\n', 'latin1')
  writeFileSync(join(dir, 'scenario/first.ks'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(scenario, 'utf16le')]))
  return dir
}
