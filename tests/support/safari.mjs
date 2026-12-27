// safaridriver（W3C WebDriver）で、本物の Safari と iOS シミュレータの Safari を操作する。
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from '../../scripts/deps.mjs'

const PORT = 4823
export const PLATFORM = process.env.SAFARI_PLATFORM || 'macos'
const RESULTS = join(ROOT, 'test-results', 'safari-' + PLATFORM)

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

/** 使えるいちばん新しい iPhone のシミュレータを起動しておく。 */
function bootSimulator() {
  const { devices } = JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '--json'], { encoding: 'utf8' }))
  const version = runtime => runtime.match(/iOS-(\d+)-(\d+)/)?.slice(1).map(Number) ?? [0, 0]
  const [runtime, list] = Object.entries(devices)
    .filter(([name, items]) => name.includes('iOS') && items.some(item => item.name.startsWith('iPhone')))
    .sort(([a], [b]) => version(b)[0] - version(a)[0] || version(b)[1] - version(a)[1])[0]
  const device = list.find(item => item.name.startsWith('iPhone'))
  if (device.state !== 'Booted') execFileSync('xcrun', ['simctl', 'boot', device.udid])
  execFileSync('xcrun', ['simctl', 'bootstatus', device.udid, '-b'], { stdio: 'ignore' })
  execFileSync('xcrun', ['simctl', 'launch', device.udid, 'com.apple.mobilesafari'], { stdio: 'ignore' })
  return { udid: device.udid, name: device.name, version: version(runtime).join('.') }
}

export async function openSafari(url) {
  mkdirSync(RESULTS, { recursive: true })
  const simulator = PLATFORM === 'ios-simulator' ? bootSimulator() : null
  const driver = spawn('safaridriver', ['-p', String(PORT)], { stdio: 'ignore' })
  try {
    return await connect(driver, simulator, url)
  } catch (error) {
    driver.kill() // 残すと、テストが失敗した後も終了できない
    throw error
  }
}

async function connect(driver, simulator, url) {
  const request = async (method, path, body, timeout = 300000) => {
    const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
      method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    })
    const { value } = await response.json()
    if (value?.error) throw new Error(`${value.error}: ${value.message}`)
    return value
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await request('GET', '/status')
      break
    } catch (error) {
      if (attempt > 180) throw error // シミュレータの起動直後は、応答するまで時間がかかる
      await sleep(1000)
    }
  }
  const alwaysMatch = {
    browserName: 'safari',
    unhandledPromptBehavior: 'accept',
    ...(simulator && { platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceUDID': simulator.udid }),
  }
  let created
  for (let attempt = 1; !created; attempt++) {
    try {
      created = await request('POST', '/session', { capabilities: { alwaysMatch } })
    } catch (error) {
      // 作りたてのシミュレータでは、Safari の初回起動が接続の制限時間に間に合わないことがある
      if (attempt === 5) throw error
      await sleep(20000)
    }
  }
  const { sessionId, capabilities } = created
  const session = '/session/' + sessionId
  await request('POST', session + '/timeouts', { script: 280000, pageLoad: 120000 })

  const page = {
    version: `${capabilities.browserName} ${capabilities.browserVersion}（${simulator ? `iOS シミュレータ ${simulator.version}・${simulator.name}` : 'macOS'}）`,
    async eval(fn, ...args) {
      const script = `const done = arguments[arguments.length - 1]; const args = [...arguments].slice(0, -1);
        (async () => (${fn})(...args))().then(value => done({ value }), error => done({ error: [error?.name, error?.message, error?.stack].join(' | ') }))`
      const result = await request('POST', session + '/execute/async', { script, args })
      if (result?.error) throw new Error('ページ内の例外: ' + result.error)
      return result?.value
    },
    async waitFor(fn, { timeout = 30000, interval = 250, args = [], what = '' } = {}) {
      const end = Date.now() + timeout
      for (;;) {
        const value = await page.eval(fn, ...args)
        if (value) return value
        if (Date.now() > end) {
          await page.screenshot('timeout').catch(() => {})
          const state = await page.eval(() => ['message', 'status', 'progress'].map(id => document.getElementById(id)?.textContent.trim()))
          throw new Error(`待ち時間切れ: ${what}\n${JSON.stringify(state)}`)
        }
        await sleep(interval)
      }
    },
    /** 利用者の操作として扱われるタップ。シミュレータで受け付けられないことがあるので、届いたかどうかは呼び出し側で確かめる。 */
    async click(selector) {
      const [x, y] = await page.eval(selector => {
        const box = document.querySelector(selector).getBoundingClientRect()
        return [Math.round(box.left + box.width / 2), Math.round(box.top + box.height / 2)]
      }, selector)
      await request('POST', session + '/actions', { actions: [{
        type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' },
        actions: [
          { type: 'pointerMove', duration: 0, origin: 'viewport', x, y },
          { type: 'pointerDown', button: 0 }, { type: 'pause', duration: 80 }, { type: 'pointerUp', button: 0 },
        ],
      }] })
    },
    async reload() {
      await request('POST', session + '/refresh', {})
      await page.waitFor(() => window.novelReady, { what: 'main.js の読み込み' })
    },
    async screenshot(name) {
      writeFileSync(join(RESULTS, name + '.png'), Buffer.from(await request('GET', session + '/screenshot'), 'base64'))
    },
    async close() {
      await request('DELETE', session, undefined, 15000).catch(() => {})
      driver.kill()
    },
  }
  await request('POST', session + '/url', { url })
  await page.waitFor(() => window.novelReady, { what: 'main.js の読み込み' })
  return page
}
