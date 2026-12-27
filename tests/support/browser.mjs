// Chromium（Playwright）と WebKit（WebKitGTK）を、同じ手順で操作するための共通の窓口。
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { ROOT } from '../../scripts/deps.mjs'
import { serve } from '../../scripts/serve.mjs'

export const BROWSER = process.env.BROWSER || 'chromium'
export const RESULTS = join(ROOT, 'test-results', BROWSER)
mkdirSync(RESULTS, { recursive: true })

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

class Page {
  /** 条件が真になるまで待ち、その値を返す。時間切れでは画面の状態を添えて失敗する。 */
  async waitFor(fn, { timeout = 30000, interval = 100, args = [], what = String(fn).slice(0, 100) } = {}) {
    const end = Date.now() + timeout
    for (;;) {
      const value = await this.eval(fn, ...args)
      if (value) return value
      if (Date.now() > end) {
        await this.screenshot('timeout').catch(() => {})
        const state = await this.eval(() => ({
          url: location.href,
          ready: document.readyState,
          message: document.querySelector('#message')?.textContent,
          status: document.querySelector('#status')?.textContent,
          progress: document.querySelector('#progress')?.innerText,
        }))
        throw new Error([`待ち時間切れ: ${what}`, JSON.stringify(state), ...this.errors, ...(this.console ?? [])].join('\n'))
      }
      await sleep(interval)
    }
  }
}

// ---- Chromium ----

const DESKTOP = { width: 900, height: 800 }

class ChromiumPage extends Page {
  constructor(page) {
    super()
    this.page = page
    this.requests = []
    this.dialogs = []
    this.answers = []
    this.errors = []
    page.on('request', request => this.requests.push({ url: request.url(), method: request.method() }))
    page.on('pageerror', error => this.errors.push(error.message))
    page.on('crash', () => this.errors.push('ページがクラッシュしました'))
    page.on('dialog', dialog => {
      this.dialogs.push(dialog.message())
      return (this.answers.length ? this.answers.shift() : true) ? dialog.accept() : dialog.dismiss()
    })
  }

  goto(url) { return this.page.goto(url) }
  eval(fn, ...args) { return this.page.evaluate(`(${fn})(...${JSON.stringify(args)})`) }
  screenshot(name) { return this.page.screenshot({ path: join(RESULTS, name + '.png') }) }
  async answer(...answers) { this.answers = answers }
  close() { return this.page.close() }

  resize(width, height) { return this.page.setViewportSize({ width, height }) }
  /** 以後の読み込みで、ページのスクリプトより先に実行する。 */
  before(fn) { return this.page.addInitScript(`(${fn})()`) }

  async pick(button, paths) {
    // 幅が狭いと、Playwright からのフォルダの受け渡しが終わらない（最小のページでも再現する）
    const size = this.page.viewportSize()
    if (size.width < 500) await this.resize(DESKTOP.width, DESKTOP.height)
    const chooser = this.page.waitForEvent('filechooser')
    await this.page.click(button)
    await (await chooser).setFiles(paths)
    if (size.width < 500) await this.resize(size.width, size.height)
  }
}

async function launchChromium({ mobile = false, blockSiteData = false } = {}) {
  const { chromium } = await import('playwright')
  const profile = mkdtempSync(join(tmpdir(), 'novel04-chromium-'))
  if (blockSiteData) {
    // 設定画面の「サイトがデバイスにデータを保存することを許可しない」と同じ状態
    mkdirSync(join(profile, 'Default'), { recursive: true })
    writeFileSync(join(profile, 'Default/Preferences'), JSON.stringify({ profile: { default_content_setting_values: { cookies: 2 } } }))
  }
  const context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.NOVEL_CHROMIUM || undefined,
    // 既定の headless shell は設定ファイルを読まない。サイトの設定を変える試験だけ、通常版を使う
    ...(blockSiteData && !process.env.NOVEL_CHROMIUM && { channel: 'chromium' }),
    viewport: DESKTOP,
    ...(mobile && { deviceScaleFactor: 2, hasTouch: true }),
    env: { ...process.env, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }, // 日本語名のファイルを開くために必要
  })
  return {
    version: 'Chromium ' + context.browser()?.version(),
    context,
    async newPage() { return new ChromiumPage(await context.newPage()) },
    async close() {
      await context.close()
      rmSync(profile, { recursive: true, force: true })
    },
  }
}

// ---- WebKit ----

class WebKitPage extends Page {
  constructor(driver, name) {
    super()
    this.driver = driver
    this.name = name
    this.console = []
    this.requests = []
    this.dialogs = []
    this.errors = []
  }

  async goto(url) {
    const loaded = this.driver.event(event => event.event === 'load' && event.view === this.name && event.state === 'finished')
    await this.driver.send({ op: 'goto', url, view: this.name })
    await loaded
  }
  eval(fn, ...args) { return this.driver.send({ op: 'eval', view: this.name, fn: String(fn), args }) }
  screenshot(name) { return this.driver.send({ op: 'screenshot', view: this.name, path: join(RESULTS, name + '.png') }) }
  async resize() {} // 大きさは起動時に決まる
  before(fn) { return this.driver.send({ op: 'init-script', view: this.name, source: `(${fn})()` }) }
  answer(...answers) { return this.driver.send({ op: 'answers', answers }) }
  close() { return this.driver.send({ op: 'close', view: this.name }) }

  async pick(button, paths) {
    await this.driver.send({ op: 'files', view: this.name, paths: [paths].flat() })
    await this.eval(selector => document.querySelector(selector).click(), button)
  }
}

async function launchWebKit({ ephemeral = false, mobile = false } = {}) {
  const profile = ephemeral ? null : mkdtempSync(join(tmpdir(), 'novel04-webkit-'))
  // 接続先は 127.0.0.1 だけ。空文字を入れると GLib が壊れたプロキシとして扱うため、変数ごと除く
  const withoutProxy = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(https?|all)_proxy$/i.test(name)))
  const python = process.env.WEBKIT_PYTHON || '/usr/bin/python3'
  const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1400x1000x24', 'dbus-run-session', '--', python, join(ROOT, 'tests/support/webkit_driver.py'), ...(profile ? [profile] : [])], {
    detached: true,
    stdio: ['pipe', 'pipe', process.env.WEBKIT_VERBOSE ? 'inherit' : 'ignore'],
    env: {
      ...withoutProxy, LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', GDK_BACKEND: 'x11', GTK_A11Y: 'none', LIBGL_ALWAYS_SOFTWARE: '1',
      WEBKIT_DISABLE_DMABUF_RENDERER: '1', WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS: '1',
      ...(mobile && { VIEW_WIDTH: '393', VIEW_HEIGHT: '740' }),
    },
  })
  const waiting = new Map()
  const listeners = new Set()
  const pages = new Map()
  let next = 0
  createInterface({ input: child.stdout }).on('line', line => {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      // ページの console 出力。時間切れのときの手掛かりとして、最後の分だけ残す
      const lines = pages.get('main')?.console
      if (lines?.push(line.slice(0, 300)) > 30) lines.shift()
      return
    }
    if (message.event) {
      const page = pages.get(message.view) ?? pages.get('main')
      if (message.event === 'request') page?.requests.push({ url: message.url, method: message.method })
      if (message.event === 'dialog') page?.dialogs.push(message.message)
      if (message.event === 'crash') {
        page?.errors.push('Web プロセスが終了しました: ' + message.reason)
        for (const { reject } of waiting.values()) reject(new Error('Web プロセスが終了しました: ' + message.reason))
        waiting.clear()
      }
      for (const listener of listeners) listener(message)
      return
    }
    const { resolve, reject } = waiting.get(message.id) ?? {}
    waiting.delete(message.id)
    if (message.error) reject?.(new Error(message.error))
    else resolve?.(message.value)
  })
  const driver = {
    send: command => new Promise((resolve, reject) => {
      waiting.set(++next, { resolve, reject })
      child.stdin.write(JSON.stringify({ id: next, ...command }) + '\n')
    }),
    event: matches => new Promise(resolve => {
      const listener = message => {
        if (!matches(message)) return
        listeners.delete(listener)
        resolve(message)
      }
      listeners.add(listener)
    }),
  }
  const exited = new Promise((_, reject) => child.once('exit', code => reject(new Error(`WebKit を起動できません（終了コード ${code}）。README の手順で必要なパッケージを入れてください`))))
  exited.catch(() => {})
  const { version } = await Promise.race([driver.event(message => message.event === 'ready'), exited])
  return {
    version: 'WebKitGTK ' + version,
    async newPage() {
      const name = pages.size ? 'view' + pages.size : 'main'
      const page = new WebKitPage(driver, name)
      pages.set(name, page)
      return page
    },
    async close() {
      try { process.kill(-child.pid) } catch { /* すでに終了 */ }
      await sleep(300)
      if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    },
  }
}

// ---- 共通 ----

export const launchBrowser = options => (BROWSER === 'webkit' ? launchWebKit(options) : launchChromium(options))

/** 配信サーバー・ブラウザ・最初のページをまとめて用意する。 */
export async function openPlayer(options = {}) {
  const server = await serve(process.env.NOVEL_DIST || join(ROOT, 'dist'))
  const browser = await launchBrowser(options)
  const open = async before => {
    const page = await browser.newPage()
    if (before) await page.before(before)
    await page.goto(server.url)
    await page.waitFor(() => window.novelReady, { what: 'main.js の読み込み' })
    return page
  }
  const page = await open(options.before)
  return {
    server, browser, page,
    newTab: open,
    async close() {
      await browser.close()
      await server.close()
    },
  }
}

export const idle = page => page.waitFor(() => document.querySelector('#progress').hidden && !document.querySelector('#pickZip').disabled, { timeout: 600000, interval: 200, what: '準備処理の完了' })

export const readUi = page => page.eval(() => {
  const $ = id => document.getElementById(id)
  return {
    message: $('message').hidden ? '' : $('messageText').textContent,
    kind: $('message').dataset.kind,
    choices: !$('choices').hidden,
    canRemember: !$('remember').disabled,
    size: $('reportSize').textContent,
    format: $('reportFormat').textContent,
    exeReport: $('reportExe').textContent,
    exes: [...$('exe').options].filter(option => option.value).map(option => ({ path: option.value, text: option.text, disabled: option.disabled })),
    dirs: [...$('workDir').options].map(option => option.value),
    selected: $('exe').value,
    canPlay: !$('play').disabled,
  }
})

export async function pickAndRead(page, kind, paths) {
  // 選択が届く前に「準備は終わっている」と判定しないよう、change を待ってから進む
  await page.eval(() => {
    window.picked = false
    for (const input of document.querySelectorAll('input[type=file]')) input.addEventListener('change', () => { window.picked = true }, { once: true })
  })
  await page.pick(kind === 'zip' ? '#pickZip' : '#pickFolder', paths)
  await page.waitFor(() => window.picked, { what: 'ファイル選択の反映' })
  await idle(page)
  return readUi(page)
}
