#!/usr/bin/env bun
/**
 * What only a person at a Mac could try of the app on Chromium: its keys while another app is in
 * front, dictation into that app, the camera and the microphone in the page, a notice. On a CI Mac
 * only: it presses keys for the whole Mac, and gives a test copy the permissions a person would.
 *
 *   bun tests/desktop/app-keys.mjs --app <Walnut.app> --keys <app-keys> [--work <dir>]
 *
 * --keys is tests/desktop/app-keys.swift, built. The app is a test copy (package-mac.mjs), opened as
 * a person opens it: with its keys, in front. The server is a stand-in: it writes down what the app
 * asks, and answers every take with the same words. Each line says ok, FAIL or not tried, and why.
 */
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

if (process.env.GITHUB_ACTIONS !== 'true') { console.log('app-keys: runs on a CI Mac only, never on a Mac a person uses'); process.exit(1) }
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const app = path.resolve(arg('--app')), keys = path.resolve(arg('--keys'))
const work = arg('--work') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-app-keys-'))
fs.mkdirSync(work, { recursive: true })
const ID = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim()
const WORDS = 'the words of a take \u4f60\u597d'
const D = '2', SPACE = '49'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tried = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 180_000 }) } catch (err) { return `failed: ${String(err.stderr || err.message).trim().slice(0, 300)}` } }
const until = async (what, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) { const v = what(); if (v) return v } return null }

const asked = [], told = {}
const PAGE = `<!doctype html><title>stand-in</title><script>(async () => {
  const tell = (what, v) => fetch('/told', { method: 'POST', body: JSON.stringify({ what, v }) })
  const bar = (m) => webkit.messageHandlers.walnutQuickBar.postMessage(m)
  if (location.pathname === '/quickbar') return bar({ type: 'layout', mode: 'bar', height: 72 })
  if (location.pathname !== '/') return
  bar({ type: 'flag', on: true })
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true }); await tell('capture', s.getTracks().map((t) => t.kind + ' ' + t.readyState).sort()); s.getTracks().forEach((t) => t.stop()) } catch (e) { await tell('capture', 'refused: ' + e.name) }
  try { await tell('notice', await webkit.messageHandlers.walnutNotify.postMessage({ op: 'post', id: 'app-keys', title: 'Walnut test', body: 'made up' })) } catch (e) { await tell('notice', 'refused: ' + e.message) }
})()</script>`
const server = http.createServer((q, s) => {
  let body = ''
  q.on('data', (d) => { body += d })
  q.on('end', () => {
    const { pathname } = new URL(q.url, 'http://localhost')
    asked.push(`${q.method} ${pathname}`)
    if (pathname === '/told') { const { what, v } = JSON.parse(body); told[what] = v; return s.end('ok') }
    if (!pathname.startsWith('/api/')) { s.setHeader('content-type', 'text/html'); return s.end(PAGE) }
    s.setHeader('content-type', 'application/json')
    if (pathname === '/api/stt/transcribe') { told.take = Buffer.from(JSON.parse(body).audio, 'base64').length; return s.end(JSON.stringify({ text: WORDS })) }
    s.end(pathname === '/api/drafts' ? '{"drafts":{}}' : '{}')
  })
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const { port } = server.address()

const results = []
const say = (name, ok, detail = '') => { results.push(ok); console.log(`  ${ok === null ? 'not tried' : ok ? 'ok' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`) }

// The answers a person gives macOS once, for the test copy's own id.
const grant = (db, services) => tried('/usr/bin/sudo', ['/usr/bin/sqlite3', db, services.map((s) => `insert or replace into access (service,client,client_type,auth_value,auth_reason,auth_version,indirect_object_identifier_type,indirect_object_identifier,flags,last_modified) values ('kTCCService${s}','${ID}',0,2,4,1,0,'UNUSED',0,strftime('%s','now'));`).join('')])
const TCC = 'Library/Application Support/com.apple.TCC/TCC.db'
// The person's own store. macOS 27 moved it out of the home folder: it is the one the running tccd holds open,
// and a store made at the old place is read by nobody (every permission then waits for a person, for ever).
const MOVED = '/private/var/containers/Data/ProtectedSystem'
const found = () => {
  const all = tried('/usr/bin/sudo', ['/usr/bin/find', MOVED, '-mindepth', '6', '-maxdepth', '6', '-type', 'f', '-path', `*/Data/${TCC}`]).split('\n').filter((l) => l.startsWith('/'))
  if (all.length < 2) return all[0]
  const open = tried('/usr/bin/sudo', ['/usr/sbin/lsof', '-c', 'tccd', '-Fn']).split('\n').map((l) => l.slice(1))
  return all.find((f) => open.includes(f))
}
const macOS = tried('/usr/bin/sw_vers', ['-productVersion']).trim()
const own = Number(macOS.split('.')[0]) >= 27 ? found() ?? path.join(MOVED, 'not found') : path.join(os.homedir(), TCC)
console.log(`  macOS ${macOS}, the person's store of permissions: ${own.replace(os.homedir(), '~')}`)
console.log(`  permissions: ${grant(own, ['Microphone', 'Camera']) || 'given'}, ${grant(`/${TCC}`, ['Accessibility', 'ListenEvent', 'PostEvent']) || 'given'}; ${tried(keys, []).trim()}`)
tried('/usr/bin/sudo', ['/usr/bin/killall', 'tccd'])
const TCCD_SAID = `log show --last "$2" --info --style compact --predicate 'process == "tccd" AND eventMessage BEGINSWITH "AUTHREQ_"' > "$TMPDIR/said.txt"
ids=$(grep -F "$1" "$TMPDIR/said.txt" | grep -oE 'msgID=[0-9.]+' | sort -u)
[ -z "$ids" ] || grep -F "$ids" "$TMPDIR/said.txt" | grep -E 'AUTHREQ_(CTX|PROMPTING|RESULT)' | cut -c1-260 | tail -40`
const input = () => /Input Channels: [1-9]/.test(tried('/usr/sbin/system_profiler', ['SPAudioDataType']))
if (!input()) {
  console.log(`  a microphone that hears nothing: ${tried('/bin/bash', ['-c', 'HOMEBREW_NO_AUTO_UPDATE=1 brew install --quiet --cask blackhole-2ch && sudo launchctl kickstart -k system/com.apple.audio.coreaudiod']).trim().split('\n').pop()}`)
  await sleep(5000)
}
const hears = input()

const support = path.join(os.homedir(), 'Library/Application Support/Walnut')
fs.mkdirSync(path.join(work, 'none/dist'), { recursive: true }); fs.writeFileSync(path.join(work, 'none/dist/cli.js'), 'process.exit(1)\n')
fs.mkdirSync(path.join(work, 'data'), { recursive: true }); fs.mkdirSync(support, { recursive: true })
fs.writeFileSync(path.join(support, 'config.json'), JSON.stringify({ walnutHome: path.join(work, 'data'), walnutSourceDir: path.join(work, 'none') }))
tried('/usr/bin/defaults', ['write', `${ID}.dictation`, 'dictationDoubleTapFn', '-bool', 'true'])
const log = () => { try { return fs.readFileSync(path.join(support, 'desktop.log'), 'utf8') } catch { return '' } }
const pid = () => Number([...log().matchAll(/"app_launched"[^\n]*?"pid":\s*"?(\d+)/g)].pop()?.[1] ?? 0)

// macOS opens it, so that the permissions it asks for are its own and not this script's.
tried('/usr/bin/open', ['-n', '--env', `WALNUT_DESKTOP_PORTS=${port}`, '--env', `WALNUT_DESKTOP_INSTALLED_ID=${ID}`, '--env', 'WALNUT_UPDATE_FEED_URL=http://127.0.0.1:9/', '--env', 'WALNUT_TEST_SWITCHES=--use-mock-keychain --use-fake-device-for-media-stream', app])
const target = path.join(work, 'target.txt')
const box = () => { try { const [where, ...rest] = fs.readFileSync(target, 'utf8').split('\n'); return { front: where === 'front', text: rest.join('\n') } } catch { return { front: false, text: '' } } }
let other
try {
  if (!await until(() => log().includes('"console_opened"'), 90_000)) throw new Error('the app did not open its console')
  const capture = await until(() => told.capture, 30_000)
  say('camera and microphone in the page', JSON.stringify(capture) === '["audio live","video live"]', JSON.stringify(capture))
  const notice = await until(() => told.notice, 30_000)
  say('a notice', notice?.status === 'allowed' ? true : notice?.status === 'ask' ? null : false, `${JSON.stringify(notice)}${notice?.status === 'ask' ? ' (macOS waits for a person)' : ''}`)
  say('the dictation key is the app\u2019s', !!await until(() => log().includes('"dictation_hotkey_registered"'), 20_000))
  say('the quick bar key is the app\u2019s', !!await until(() => log().includes('"quickbar_hotkey_registered"'), 10_000))

  other = spawn(keys, ['target', target], { stdio: 'ignore' })
  const front = await until(() => box().front, 20_000)
  if (!front) throw new Error('the other app did not come to the front')
  const take = async (name, press) => {
    const had = box().text.length
    delete told.take
    press()
    await sleep(3000)
    press()
    const typed = await until(() => box().text.slice(had).includes(WORDS), 30_000)
    say(name, hears ? !!typed : null, `sent ${told.take ?? 0} bytes of sound; the other app ${box().front ? 'stayed in front' : 'WENT BEHIND'} and holds ${JSON.stringify(box().text.slice(had))}`)
  }
  await take('dictation by its key, typed into another app', () => tried(keys, ['chord', D]))
  await take('dictation by Fn twice, typed into another app', () => tried(keys, ['fn']))
  const before = asked.length
  tried(keys, ['chord', SPACE])
  const bar = await until(() => asked.slice(before).find((a) => /^GET \/quickbar$/.test(a)), 20_000)
  await sleep(2000)
  say('the quick bar by its key', !!bar, `${bar ?? 'no page asked'}; the other app ${box().front ? 'stayed in front' : 'went behind'}`)
} catch (err) { say('the walk', false, err.message) } finally {
  other?.kill()
  const mine = pid()
  if (mine > 1) { try { process.kill(mine, 'SIGTERM') } catch { /* it ended by itself */ } }
  await sleep(5000)
  console.log(log().split('\n').filter((l) => /dictation|quickbar|capture_asked|approval_notice|installed_app|helper/.test(l)).slice(-40).map((l) => `    ${l.slice(0, 260)}`).join('\n'))
  // What macOS itself decided of each permission: a wait for a person and a refusal look the same from the page.
  // (A result names only its request, so: the requests that name this app, then all said of them.)
  if (results.includes(false)) console.log(`  macOS on the permissions:\n${tried('/bin/bash', ['-c', TCCD_SAID, 'said', ID, '6m']).trim() || '(nothing said)'}`)
  server.close()
}
process.exit(results.includes(false) ? 1 : 0)
