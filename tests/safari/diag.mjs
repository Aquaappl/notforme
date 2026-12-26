import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from '../../scripts/deps.mjs'
import { serve } from '../../scripts/serve.mjs'
import { tempDir } from '../support/fixtures.mjs'
import { openSafari } from '../support/safari.mjs'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const server = await serve(join(ROOT, 'dist'))
const page = await openSafari(server.url)
console.log('VERSION', page.version)
const dir = tempDir('diag')
async function shot(name) {
  const png = join(dir, name + '.png'), jpg = join(dir, name + '.jpg')
  writeFileSync(png, await page.screenshotBytes())
  execFileSync('sips', ['-Z', '520', '-s', 'format', 'jpeg', '-s', 'formatOptions', '45', png, '--out', jpg], { stdio: 'ignore' })
  const text = readFileSync(jpg).toString('base64')
  for (let i = 0; i < text.length; i += 3000) console.log(`IMG ${name} ${i / 3000} ${text.slice(i, i + 3000)}`)
}
async function run(name, { mode = 'jit', japanese = true, extra = '', seconds = 110 }) {
  console.log('=== ' + name)
  try {
    await page.eval(extra => {
      const own = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src')
      window.srcOwn ??= own
      Object.defineProperty(HTMLIFrameElement.prototype, 'src', { configurable: true, get() { return window.srcOwn.get.call(this) }, set(v) { window.srcOwn.set.call(this, /boxedwine/.test(v) ? v + extra : v) } })
      document.querySelector('#trial').click()
    }, extra)
    await sleep(500)
    await page.waitFor(() => document.querySelector('#progress').hidden && !document.querySelector('#choices').hidden, { timeout: 60000, what: 'trial' })
    await page.eval((mode, japanese) => { document.querySelector('#mode').value = mode; document.querySelector('#japanese').checked = japanese; document.querySelector('#play').click() }, mode, japanese)
    await page.waitFor(() => !document.querySelector('#stage').hidden, { timeout: 240000, what: 'stage' })
    const t0 = Date.now()
    await page.eval(() => {
      window.activity = []
      const { log, screen } = window.novelHost
      window.novelHost.log = (text, e) => { if (/\[MIPS|main loop|err|rror|fixme|Showing/.test(text)) window.activity.push(Math.round(performance.now() / 1000) + 's ' + text.slice(0, 200)); log(text, e) }
      window.novelHost.screen = r => { window.activity.push(Math.round(performance.now() / 1000) + 's SCREEN ' + JSON.stringify(r)); screen(r) }
    })
    let ok = false
    while (Date.now() - t0 < seconds * 1000) {
      const kind = await page.eval(() => document.querySelector('#status').dataset.kind)
      if (kind === 'ok' || kind === 'error') { ok = kind; break }
      await sleep(1000)
    }
    console.log(`RESULT ${name}: ${ok || 'timeout'} ${((Date.now() - t0) / 1000).toFixed(1)}s`)
    await sleep(ok ? 6000 : 0)
    await shot(name)
    console.log(await page.eval(() => {
      const w = document.querySelector('#screen iframe').contentWindow
      const out = { status: document.querySelector('#status').textContent, vis: document.visibilityState, modules: w.Module.wasmJitRuntimeModuleCount }
      for (const c of w.document.querySelectorAll('canvas')) {
        const s = document.createElement('canvas'); s.width = 200; s.height = 150
        const x = s.getContext('2d')
        try { x.drawImage(c, 0, 0, 200, 150); out[c.id + '-draw'] = 'ok' } catch (e) { out[c.id + '-draw'] = e.name + ': ' + e.message }
        try { const d = x.getImageData(0, 0, 200, 150).data; const m = new Map(); for (let i = 0; i < d.length; i += 4) { const k = [d[i], d[i + 1], d[i + 2], d[i + 3]].join(); m.set(k, (m.get(k) || 0) + 1) } out[c.id] = [...m].sort((a, b) => b[1] - a[1]).slice(0, 4) } catch (e) { out[c.id] = e.name + ': ' + e.message }
        out[c.id + '-size'] = [c.width, c.height]
      }
      return JSON.stringify(out) + '\n' + window.activity.join('\n')
    }))
    await page.eval(() => document.querySelector('#quit').click())
    await sleep(2000)
  } catch (e) { console.log('EXC ' + name + ' ' + e.message.slice(0, 1500)); await page.eval(() => document.querySelector('#quit').click()).catch(() => {}) }
}
const variants = {
  jit1: {}, interp1: { mode: 'interpreter' }, jitEnglish: { japanese: false }, jitP2: { extra: '&cpu=p2' }, jitWritten: { extra: '&disableWasmJitForWrittenCode=true' }, jitNoSound: { extra: '&sound=false' }, jit2: {}, interp2: { mode: 'interpreter' },
}
for (const name of (process.env.VARIANTS || Object.keys(variants).join()).split(',')) await run(name, variants[name])
await page.close(); process.exit()
