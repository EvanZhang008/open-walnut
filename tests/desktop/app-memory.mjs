#!/usr/bin/env bun
/**
 * The memory of the Mac app's two shells on one page: the Swift app (WebKit) and the app on Chromium,
 * each on the browser suite's fixture server with long chats open (as many as the window holds), through the same steps.
 * Prints the total of all their processes at rest, at its highest and at the end, and the ratio.
 *
 *   bun tests/desktop/app-memory.mjs --swift <Walnut.app> --chromium <Walnut.app> --meter <app-memory> [--rounds N] [--work <dir>]
 *
 * --meter is tests/desktop/app-memory.swift, built. The app on Chromium is a test copy (package-mac.mjs).
 * Made-up data only, no sound, behind every window. A virtual Mac's numbers say how the two compare,
 * not what either takes on a person's Mac.
 */
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { accountInfo } from '../../src/lib/account.ts'
import { guardedPath } from '../setup/exec-guard-core.ts'

const args = process.argv.slice(2)
const arg = (name, or) => (args.includes(name) ? args[args.indexOf(name) + 1] : or)
const ROOT = path.resolve(import.meta.dirname, '..', '..')
const meter = path.resolve(arg('--meter'))
const apps = { swift: path.resolve(arg('--swift')), chromium: path.resolve(arg('--chromium')) }
const work = fs.realpathSync(arg('--work') ? (fs.mkdirSync(arg('--work'), { recursive: true }), arg('--work')) : fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-app-memory-')))
const PORT = 13471
const CDP = 9392
const REST_MS = 60_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const pageScript = path.join(import.meta.dirname, 'app-memory-page.js')

const serverLog = fs.openSync(path.join(work, 'server.log'), 'a')
const server = spawn(process.execPath, ['tests/e2e/browser/test-server.ts'], {
  cwd: ROOT, stdio: ['ignore', serverLog, serverLog],
  env: { ...process.env, PW_TEST_PORT: String(PORT), PW_BUILT_SPA: '1', WALNUT_WEB_STATIC_DIR: path.join(ROOT, 'dist/web/static') },
})
/** What the page said of itself: its log lines reach the server's file, in the home test-server.ts makes. */
const logs = () => fs.readdirSync(os.tmpdir()).filter((d) => /^walnut-pw-\d{13}13471$/.test(d)).map((d) => path.join(os.tmpdir(), d, 'daemon')).filter((d) => fs.existsSync(d))
  .flatMap((d) => fs.readdirSync(d).filter((f) => f.startsWith('open-walnut-') && f.endsWith('.log')).map((f) => path.join(d, f)))
const said = () => logs()
  .flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/\[app-memory\] (\S+) at (\d+)([^"\\]*)/g)]).map((m) => ({ what: m[1], at: Number(m[2]), rest: m[3].trim() }))
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[s.length >> 1] : NaN }

/** The Swift app runs a page script itself; the other's page is given it from outside. */
async function inject(until) {
  const js = fs.readFileSync(pageScript, 'utf8')
  while (Date.now() < until) {
    try {
      const t = (await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json()).find((x) => x.type === 'page' && x.url.startsWith('http://localhost'))
      if (t) await new Promise((done) => {
        const ws = new WebSocket(t.webSocketDebuggerUrl)
        const late = setTimeout(() => { ws.close(); done() }, 4000)
        ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: js } }))
        ws.onmessage = () => { clearTimeout(late); ws.close(); done() }
        ws.onerror = () => { clearTimeout(late); done() }
      })
    } catch { /* it has no page yet */ }
    await sleep(500)
  }
}

async function run(shell, n) {
  const dir = path.join(work, `${n}-${shell}`)
  const home = path.join(dir, 'home')
  const support = path.join(home, 'Library', 'Application Support', 'Walnut')
  fs.mkdirSync(support, { recursive: true })
  fs.mkdirSync(path.join(home, '.open-walnut'), { recursive: true })
  fs.writeFileSync(path.join(support, 'config.json'), JSON.stringify({ walnutHome: path.join(home, '.open-walnut'), walnutSourceDir: ROOT }))
  const before = path.join(dir, 'before.json')
  fs.writeFileSync(before, execFileSync(meter, ['--webkit']))
  const log = fs.openSync(path.join(dir, 'app.log'), 'a')
  const began = Date.now()
  const app = spawn(path.join(apps[shell], 'Contents', 'MacOS', 'Walnut'), shell === 'swift' ? [] : ['--use-mock-keychain', '--mute-audio', `--remote-debugging-port=${CDP}`], {
    stdio: ['ignore', log, log],
    env: {
      HOME: home, CFFIXED_USER_HOME: home, USER: accountInfo().username, TMPDIR: process.env.TMPDIR ?? '/tmp', LANG: 'en_US.UTF-8', PATH: guardedPath([], '/usr/bin:/bin:/usr/sbin:/sbin'),
      WALNUT_DAEMON_DIR: path.join(dir, 'daemon'), WALNUT_DESKTOP_PORTS: String(PORT), WALNUT_UPDATE_FEED_URL: 'http://127.0.0.1:9/releases',
      WALNUT_DESKTOP_E2E_BACKGROUND: '1', WALNUT_DESKTOP_E2E_SCRIPT: pageScript,
    },
  })
  const readings = path.join(dir, 'memory.jsonl')
  const watch = spawn(meter, ['--root', String(app.pid), '--every', '1', '--label', shell, '--since', before], { stdio: ['ignore', fs.openSync(readings, 'a'), 'ignore'] })
  if (shell !== 'swift') void inject(began + 90_000)
  const mark = (what) => said().filter((m) => m.what === what && m.at >= began).at(-1)
  try {
    while (!mark('end')) {
      if (app.exitCode !== null) throw new Error(`the ${shell} app ended by itself (${app.exitCode})`)
      if (Date.now() - began > REST_MS + 200_000) throw new Error(`the ${shell} app's page did not get to the end: ${said().filter((m) => m.at >= began).map((m) => m.what).join(', ')}`)
      await sleep(1000)
    }
  } finally {
    app.kill('SIGTERM')
    for (let i = 0; i < 20 && app.exitCode === null && app.signalCode === null; i++) await sleep(1000)
    if (app.exitCode === null && app.signalCode === null) app.kill('SIGKILL')
    watch.kill()
  }
  const all = fs.readFileSync(readings, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.rootAlive)
  const around = (at) => median(all.filter((r) => r.t > at - 15_000 && r.t <= at).map((r) => r.totalMB))
  const last = all.findLast((r) => r.t <= mark('end').at)
  const got = { rest: around(mark('rest').at), peak: Math.max(...all.filter((r) => r.t <= mark('end').at).map((r) => r.totalMB)), end: around(mark('end').at) }
  console.log(`  ${n} ${shell}: rest ${got.rest.toFixed(0)} MB, highest ${got.peak.toFixed(0)}, end ${got.end.toFixed(0)}; ${last.procs.length} processes; ${mark('rest').rest}`)
  console.log(`    ${last.procs.map((p) => `${p.name} ${Math.round(p.footprintMB ?? NaN)}`).join(', ')}`)
  if (shell === 'swift' && !last.procs.some((p) => p.name === 'com.apple.WebKit.WebContent')) throw new Error("the Swift app's page was not among its processes: its memory is not known")
  if (last.procs.some((p) => p.footprintMB === null)) throw new Error('the memory of one process could not be read')
  return got
}

try {
  const until = Date.now() + 180_000
  while (!(await fetch(`http://localhost:${PORT}/`).then((r) => r.ok, () => false))) {
    if (Date.now() > until || server.exitCode !== null) throw new Error(`the fixture server did not start: ${fs.readFileSync(path.join(work, 'server.log'), 'utf8').slice(-1500)}`)
    await sleep(500)
  }
  await sleep(10_000)
  const got = { swift: [], chromium: [] }
  for (let n = 1; n <= Number(arg('--rounds', '1')); n++) for (const shell of n % 2 ? ['swift', 'chromium'] : ['chromium', 'swift']) got[shell].push(await run(shell, n))
  for (const at of ['rest', 'peak', 'end']) {
    const [a, b] = [median(got.swift.map((g) => g[at])), median(got.chromium.map((g) => g[at]))]
    console.log(`MEMORY ${at}: Swift ${a.toFixed(0)} MB, Chromium ${b.toFixed(0)} MB, ${b >= a ? '+' : ''}${((b / a - 1) * 100).toFixed(0)}%`)
  }
} finally { server.kill('SIGTERM') }
process.exit(0)
