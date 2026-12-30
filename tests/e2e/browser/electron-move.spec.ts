import { _electron, expect, test, type ElectronApplication } from '@playwright/test'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { listen } from './electron-helpers'
import { LOCAL } from '../../fixtures/old-app-store/made-up.js'

/**
 * The old Mac app's unsent words, written into this app's own Chromium before the console opens
 * (desktop/electron/src/move): the real program, and the export a real WebKit wrote from a made-up
 * store. The console here is a page that says what its store holds. Needs Electron's binary, as
 * electron-shell.spec.ts does.
 *
 * Two apps: the preview, which moves only an export put into its folder, and the one that replaces
 * the old app, which is the same build with its one switch turned, and asks a made-up exporter.
 */

const APP = path.join(import.meta.dirname, '../../../desktop/electron')
const HOOK = path.join(import.meta.dirname, '../../fixtures/old-app-store/move-hook.cjs')
const EXPORT = path.join(import.meta.dirname, '../../fixtures/old-app-store/export.jsonl')
const electronBinary = (): string | null => {
  try {
    const file = createRequire(path.join(APP, 'package.json'))('electron') as string
    return fs.existsSync(file) && fs.existsSync(path.join(APP, 'out/move-page.js')) ? file : null
  } catch { return null }
}
test.skip(process.platform !== 'linux' || !electronBinary(), 'Electron is not installed in desktop/electron')
test.setTimeout(120_000)

const META = 'walnut-drafts-meta'
let data = ''
let server: http.Server
let port = 0
/** What the server says its drafts are; null: it never answers that. */
let drafts: Record<string, { v: string | null; ts: number }> | null = {}
let app: ElectronApplication | null = null
const moved = (): string => path.join(data, 'moved-in')
interface State { id?: string; tries?: number; told?: string[]; unasked?: Record<string, string[]> }
const state = (): State => JSON.parse(fs.readFileSync(path.join(moved(), 'state.json'), 'utf8')) as State
const others = (): string[] => { const dir = path.join(moved(), 'other-versions'); return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).sort() : [] }
const events = (name: string): Array<Record<string, unknown>> => fs.readFileSync(path.join(data, 'desktop.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.event === name)

test.beforeEach(async () => {
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-move-'))
  // `atOpen` is what the console's first script finds: the words have to be there by then.
  drafts = {}
  server = http.createServer((q, r) => {
    if (q.url === '/api/drafts') { if (drafts) { r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify({ drafts })) } return }
    r.setHeader('Content-Type', 'text/html'); r.end('<!doctype html><title>Walnut</title><script>window.atOpen = Object.entries(localStorage)</script>')
  })
  port = await listen(server)
})
test.afterEach(async () => {
  await app?.close().catch(() => {})
  app = null
  server.closeAllConnections()
  server.close()
  fs.rmSync(data, { recursive: true, force: true })
})

/** An export with these entries, whole. */
function exportText(lines: string[], id: string): string {
  const body = [JSON.stringify({ walnutStore: 1, id, from: 'made.up', at: '' }), ...lines].join('\n') + '\n'
  return body + JSON.stringify({ end: true, entries: 0, unreadable: 0, sha256: createHash('sha256').update(body, 'latin1').digest('hex') }) + '\n'
}
/** The export as if this console's address had been the old app's, with `change` made to its entries. */
function putExport(change: (lines: string[]) => string[] = (l) => l, id = 'export-1'): void {
  const lines = fs.readFileSync(EXPORT, 'latin1').trim().split('\n').slice(1, -1).map((l) => l.replace(/^\{"at":"http:\/\/(localhost|127\.0\.0\.1):\d+"/, `{"at":"http://$1:${port}"`))
  fs.mkdirSync(moved(), { recursive: true })
  fs.writeFileSync(path.join(moved(), 'export.jsonl'), exportText(change(lines), id))
}

const launch = (dir = APP, env: Record<string, string> = {}): Parameters<typeof _electron.launch>[0] => ({
  executablePath: electronBinary()!,
  args: ['--no-sandbox', '--ozone-platform=headless', '-r', HOOK, dir],
  env: { ...process.env as Record<string, string>, WALNUT_DESKTOP_PORTS: String(port), WALNUT_DESKTOP_USER_DATA: data, WALNUT_DESKTOP_E2E_BACKGROUND: '1', ...env },
})
async function open(dir?: string, env?: Record<string, string>): Promise<{ first: Map<string, string>; run: <T>(f: string) => Promise<T> }> {
  app = await _electron.launch(launch(dir, env))
  await expect.poll(() => app!.windows().some((w) => w.url() === `http://localhost:${port}/`), { timeout: 60_000 }).toBe(true)
  const page = app.windows().find((w) => w.url() === `http://localhost:${port}/`)!
  await page.waitForLoadState()
  return {
    first: new Map(await page.evaluate(() => (window as unknown as { atOpen: Array<[string, string]> }).atOpen)),
    run: <T>(f: string) => page.evaluate(f) as Promise<T>,
  }
}
const quit = async (): Promise<void> => { await app!.close(); app = null }

/** The two databases as the console would open them. */
const READ = `(async () => {
  const done = (r) => new Promise((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error) })
  const drafts = await done(indexedDB.open('walnut-file-drafts', 1))
  const store = drafts.transaction('drafts').objectStore('drafts')
  const texts = Object.fromEntries((await done(store.index('updatedAt').getAll())).map((d) => [d.path, d.text]))
  drafts.close()
  const files = await done(indexedDB.open('made-up-kept-files', 3))
  const kept = await done(files.transaction('files').objectStore('files').get(7))
  files.close()
  return { texts, name: kept.file.name, type: kept.file.type, modified: kept.file.lastModified, bytes: [...new Uint8Array(await kept.file.arrayBuffer())], blob: await kept.blob.text(), caches: (await indexedDB.databases()).map((d) => d.name).filter((n) => n.includes('cache')) }
})()`
/** Puts one file draft into the console's own database, made as the console makes it. */
const writeDraft = (text: string, updatedAt: number): string => `(async () => {
  const r = indexedDB.open('walnut-file-drafts', 1)
  r.onupgradeneeded = () => r.result.createObjectStore('drafts').createIndex('updatedAt', 'updatedAt')
  const db = await new Promise((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error) })
  const t = db.transaction('drafts', 'readwrite')
  t.objectStore('drafts').put({ host: null, path: '/home/someone/notes.md', text: ${JSON.stringify(text)}, baseHash: 'x', updatedAt: ${updatedAt} }, 'local /home/someone/notes.md')
  await new Promise((yes) => { t.oncomplete = yes })
  db.close()
})()`

test('every word is there before the console runs, once, and is found again after a restart', async () => {
  putExport()
  const { first, run } = await open()
  expect(first.get('walnut.moved-in')).toMatch(/^[0-9a-f-]{36}$/)
  first.delete('walnut.moved-in')
  expect(first.size).toBe(LOCAL.length)
  for (const [key, value] of LOCAL) expect(key === META ? JSON.parse(first.get(key)!) : first.get(key), key).toEqual(key === META ? JSON.parse(value!) : value)
  const kept = await run<{ texts: Record<string, string>; name: string; type: string; modified: number; bytes: number[]; blob: string; caches: string[] }>(READ)
  expect(kept.texts['/srv/\u6587\u4ef6.txt']).toBe('unsaved \ud83d\ude00')
  expect(kept.texts['/home/someone/notes.md']).toHaveLength(4008)
  expect({ ...kept, texts: 0, bytes: 0 }).toEqual({ texts: 0, bytes: 0, name: '\u56fe.png', type: 'image/png', modified: Date.UTC(2026, 11, 1), blob: 'some words \u4e2d', caches: [] })
  expect(kept.bytes).toEqual(Array.from({ length: 5000 }, (_, i) => (i * 31) % 256))
  expect(state()).toMatchObject({ id: 'export-1', told: [] })
  expect(events('drafts_moved')[0]).toMatchObject({ left: 0, counts: { placed: 18 }, problems: [] })
  expect(events('drafts_notice')).toHaveLength(0)
  // The log counts; it holds no words.
  expect(fs.readFileSync(path.join(data, 'desktop.log'), 'utf8')).not.toContain('Please look')

  await test.step('words sent since then stay sent', async () => {
    await run(`localStorage.removeItem('draft:session:aaaa-1111')`)
    await quit()
    const again = await open()
    expect(again.first.has('draft:session:aaaa-1111')).toBe(false)
    // Seen: what stays says only that this is the store words were moved to.
    expect(again.first.get('walnut.moved-in')).toBe('-')
    expect(again.first.get('draft:session:bbbb-2222')).toHaveLength(LOCAL[1]![1]!.length)
    expect(events('drafts_moved')).toHaveLength(1)
  })
})

test('both apps hold different words: the later is in place, the other is a file', async () => {
  const before = await open()
  await before.run(`localStorage.setItem('draft:session:aaaa-1111', 'typed in the new app'); localStorage.setItem('draft:session:cccc-3333', 'typed earlier here'); localStorage.setItem('walnut-drafts-meta', '{"draft:session:aaaa-1111":5000,"draft:session:cccc-3333":5}'); localStorage.setItem('draft:routine-form:new', '{"name":"mine"}'); localStorage.setItem('open-walnut-theme', 'light')`)
  await before.run(writeDraft('the later text', Date.UTC(2026, 11, 20)))
  // localStorage reaches the disk as the page goes.
  await quit()
  putExport()
  const { first, run } = await open()
  expect(first.get('draft:session:aaaa-1111')).toBe('typed in the new app')
  expect(first.get('draft:session:cccc-3333')).toBe(LOCAL[2]![1])
  expect(first.get('draft:routine-form:new')).toBe('{"name":"mine"}')
  expect(first.get('open-walnut-theme')).toBe('light')
  expect((await run<{ texts: Record<string, string> }>(READ)).texts['/home/someone/notes.md']).toBe('the later text')
  expect(others().map((t) => t.slice(0, 11))).toEqual(['# Notes\nA l', 'Please look', 'typed earli', '{"name":"Mo'])
  expect(events('drafts_notice')).toMatchObject([{ kind: 'other-versions' }])
})

test('stopped half way: the next start goes on, and nothing is there twice', async () => {
  const before = await open()
  await before.run(`localStorage.setItem('draft:session:aaaa-1111', 'typed in the new app')`)
  await quit()
  putExport()
  // Ends the app the moment the first writes are made: the words are in, nothing says so yet.
  app = await _electron.launch(launch(APP, { MOVE_HOOK: 'stop-half-way' })).catch(() => null)
  await expect.poll(() => fs.existsSync(path.join(data, 'stopped-half-way')), { timeout: 60_000 }).toBe(true)
  await app?.close().catch(() => {})
  // Only what was about to be written.
  expect(fs.readFileSync(path.join(moved(), 'moved.log'), 'utf8').trim()).toMatch(/^(trying [0-9a-f]{64}\s*)+$/)

  const { first } = await open()
  expect(first.get('draft:session:aaaa-1111')).toBe('Please look at the log first')
  expect(first.get('draft:session:cccc-3333')).toBe(LOCAL[2]![1])
  expect(others()).toEqual(['typed in the new app'])
  expect(state()).not.toHaveProperty('tries')
})

const NOT_THERE = 'made-up-kept-files'
test('what cannot be written is tried at three starts and said once, by name; sent words stay sent', async () => {
  putExport((l) => [...l, JSON.stringify({ at: `http://localhost:${port}`, kind: 'record', name: NOT_THERE, store: 'not-there', key: 1, value: 'x' })])
  const { first, run } = await open()
  expect(first.get('draft:session:aaaa-1111')).toBe('Please look at the log first')
  expect(state().tries).toBe(1)
  expect(events('drafts_moved')[0]).toMatchObject({ left: 1 })
  await run(`localStorage.removeItem('draft:session:aaaa-1111')`)
  await quit()
  for (let i = 0; i < 3; i++) {
    expect((await open()).first.has('draft:session:aaaa-1111')).toBe(false)
    await quit()
  }
  expect(events('drafts_moved')).toHaveLength(3)
  expect(events('drafts_notice')).toMatchObject([{ kind: 'left-behind' }])
  expect(fs.readFileSync(path.join(moved(), 'not-moved.txt'), 'utf8')).toBe(`an entry of ${NOT_THERE}, at localhost:${port}\n`)
  expect(state().told).toHaveLength(1)
  expect(fs.existsSync(path.join(moved(), 'export.jsonl'))).toBe(true)
})

test('writes that never reached the disk are made again; a broken file changes nothing', async () => {
  putExport()
  await open()
  await quit()
  // As after a power cut: the app believes the words are in, the store is empty.
  fs.rmSync(path.join(data, 'Local Storage'), { recursive: true })
  const again = await open()
  // One line for each address; the three lists count for themselves and for the one thing in each, the three drafts with their time and without.
  expect(events('drafts_lost_since').map((e) => e.versions)).toEqual([23, 1])
  expect(again.first.get('draft:session:aaaa-1111')).toBe('Please look at the log first')
  await quit()

  putExport((l) => l, 'export-2')
  const file = path.join(moved(), 'export.jsonl')
  fs.writeFileSync(file, fs.readFileSync(file, 'latin1').replace('Please look', 'Please Look'))
  const broken = await open()
  expect(events('drafts_not_moved')).toHaveLength(1)
  expect(broken.first.get('draft:session:aaaa-1111')).toBe('Please look at the log first')
  expect(fs.existsSync(path.join(moved(), 'export.damaged.jsonl'))).toBe(true)
})

test('a full store: the draft with no room is not taken for removed, and moves once there is room', async () => {
  const before = await open()
  await before.run(`(() => { let n = 4_000_000, text = ''; while (n >= 1000) { try { localStorage.setItem('fill', text + 'x'.repeat(n)); text += 'x'.repeat(n) } catch { n = Math.floor(n / 2) } } localStorage.setItem('fill', text.slice(6000)) })()`)
  await quit()
  putExport()
  const { first, run } = await open()
  expect(first.get('draft:session:aaaa-1111')).toBe('Please look at the log first')
  expect(first.has('draft:session:bbbb-2222')).toBe(false)
  expect(JSON.parse(first.get(META)!)).not.toHaveProperty('draft:session:bbbb-2222')
  await run(`localStorage.removeItem('fill'); localStorage.removeItem('draft:session:aaaa-1111')`)
  await quit()
  const again = await open()
  expect(again.first.get('draft:session:bbbb-2222')).toBe(LOCAL[1]![1])
  expect(JSON.parse(again.first.get(META)!)).toMatchObject({ 'draft:session:bbbb-2222': 2000 })
  expect(again.first.has('draft:session:aaaa-1111')).toBe(false)
  expect(state()).not.toHaveProperty('tries')
})

test('text stashed as a file closed is kept when this app has a later draft of that file', async () => {
  const before = await open()
  await before.run(writeDraft('the later text', 2000))
  await quit()
  const key = 'walnut-file-draft-stash:local /home/someone/notes.md'
  putExport(() => [JSON.stringify({ at: `http://localhost:${port}`, kind: 'local', key, value: JSON.stringify({ host: null, path: '/home/someone/notes.md', text: 'typed as it closed', baseHash: 'x', updatedAt: 1000 }) })])
  const { first } = await open()
  expect(first.has(key)).toBe(false)
  expect(others()).toEqual(['typed as it closed'])
  expect(events('drafts_notice')).toMatchObject([{ kind: 'other-versions' }])
})

test.describe('the app that replaces the old one', () => {
  let place = ''
  const res = (): string => path.join(place, 'resources')
  test.beforeAll(() => {
    // The build, with its one switch turned; beside it the page's code and a made-up exporter.
    place = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-successor-'))
    for (const part of ['out', 'ui', 'package.json']) fs.cpSync(path.join(APP, part), path.join(place, 'app', part), { recursive: true })
    const main = path.join(place, 'app/out/main.js')
    const code = fs.readFileSync(main, 'utf8')
    const turned = code.replace(/(REPLACES_INSTALLED_APP = )[^;]*;/, '$1true;')
    expect(turned).not.toBe(code)
    fs.writeFileSync(main, turned)
    fs.mkdirSync(res())
    fs.copyFileSync(path.join(APP, 'out/move-page.js'), path.join(res(), 'move-page.js'))
    // The made-up store's one file is the export itself.
    fs.writeFileSync(path.join(res(), 'old-app-store'), `#!/bin/sh
echo "$@" >> "$HOME/exporter-runs"
while [ $# -gt 0 ]; do [ "$1" = --out ] && OUT="$2"; shift; done
CODE=$(cat "$HOME/exporter-exit" 2>/dev/null || echo 0)
[ "$CODE" = 0 ] || [ "$CODE" = 5 ] || exit "$CODE"
cp "$HOME/Library/WebKit/com.local.walnut-desktop/WebsiteData/Default/LocalStorage/localstorage.sqlite3" "$OUT"
exit "$CODE"
`, { mode: 0o755 })
  })
  test.afterAll(() => fs.rmSync(place, { recursive: true, force: true }))

  const homeDir = (): string => path.join(data, 'home')
  const exporterRuns = (): string[] => (fs.existsSync(path.join(homeDir(), 'exporter-runs')) ? fs.readFileSync(path.join(homeDir(), 'exporter-runs'), 'utf8').trim().split('\n') : [])
  const exporterExits = (code: number): void => fs.writeFileSync(path.join(homeDir(), 'exporter-exit'), String(code))
  const entry = (key: string, value: string, host = 'localhost'): string => JSON.stringify({ at: `http://${host}:${port}`, kind: 'local', key, value })
  let saves = 0
  /** What the old app holds from now on. */
  function oldAppHolds(lines: string[]): void {
    const dir = path.join(homeDir(), 'Library/WebKit/com.local.walnut-desktop/WebsiteData/Default/LocalStorage')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'localstorage.sqlite3'), exportText(lines, `old-${++saves}`))
  }
  /** Walnut is installed and its server runs already, so this app starts none (electron-server.spec.ts has the rest). */
  function installedWalnut(server?: object): Record<string, string> {
    const dir = path.join(homeDir(), 'runtime')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'walnut'), '')
    const world = path.join(homeDir(), 'world.json')
    const update = { enabled: false, status: 'disabled', currentVersion: '1.0.0', hostArch: 'arm64', appArch: 'arm64', runningUnderArm64Translation: false, availableVersion: null, downloadedVersion: null, downloadPercent: null, checkedAt: null, message: null, errorContext: null, canRetry: false, disabledReason: null }
    fs.writeFileSync(world, JSON.stringify({ dir, carried: '1.0.0', asked: path.join(homeDir(), 'asked'), update, server }))
    return { WALNUT_DESKTOP_CORE: path.join(import.meta.dirname, '../../fixtures/standin-app-core.cjs'), WALNUT_DESKTOP_CORE_NODE: process.execPath, CORE_WORLD: world }
  }
  const env = (hook = '', server?: object): Record<string, string> => ({ HOME: homeDir(), MOVE_RES: res(), MOVE_HOOK: hook, ...installedWalnut(server) })
  /** A start that ends by itself, before the console. */
  async function toItsEnd(hook: string): Promise<void> {
    const { executablePath, args, env: vars } = launch(path.join(place, 'app'), env(hook))
    const child = spawn(executablePath!, args!, { stdio: 'ignore', env: vars as NodeJS.ProcessEnv })
    const ended = await Promise.race([new Promise<string>((done) => child.once('exit', (code) => done(`exit ${code}`))), new Promise<string>((done) => setTimeout(() => done('still running'), 30_000))])
    child.kill()
    expect(ended).toBe('exit 0')
  }
  const start = (hook = ''): ReturnType<typeof open> => open(path.join(place, 'app'), env(hook))
  const COMMENT = ['open-walnut-diff-review:s', '[{"id":1,"comment":"rename this"}]'] as const

  test('old app, new app, old app, new app: nothing is lost, and nothing sent comes back', async () => {
    oldAppHolds([entry('draft:a', 'first words'), entry('draft:b', 'about b'), entry(...COMMENT), meta({ 'draft:a': 100, 'draft:b': 100 })])
    const one = await start()
    expect([one.first.get('draft:a'), one.first.get('draft:b'), one.first.get(COMMENT[0])]).toEqual(['first words', 'about b', COMMENT[1]])
    // Sent here, submitted here, and typed on here.
    await one.run(`localStorage.removeItem('draft:a'); localStorage.removeItem('${COMMENT[0]}'); localStorage.setItem('draft:b', 'more about b'); localStorage.setItem('${META}', '{"draft:a":200,"draft:b":200}')`)
    await quit()

    // Nothing was typed in the old app: it is not asked again.
    expect((await start()).first.get('draft:b')).toBe('more about b')
    await quit()
    expect(exporterRuns()).toHaveLength(1)

    // Back in the old app, where all is as it was: new words, and b written on there, later.
    oldAppHolds([entry('draft:a', 'first words'), entry('draft:b', 'about b, from the old app'), entry('draft:c', 'typed after going back'), entry(...COMMENT), meta({ 'draft:a': 100, 'draft:b': 300, 'draft:c': 300 })])
    const two = await start()
    expect(exporterRuns()).toHaveLength(2)
    expect([two.first.get('draft:b'), two.first.get('draft:c')]).toEqual(['about b, from the old app', 'typed after going back'])
    expect([two.first.has('draft:a'), two.first.has(COMMENT[0])]).toEqual([false, false])
    expect(others()).toEqual(['more about b'])
    expect(events('drafts_notice')).toMatchObject([{ kind: 'other-versions' }])
    await two.run(`localStorage.removeItem('draft:c')`)
    await quit()

    // And once more: the same box, written again there.
    oldAppHolds([entry('draft:a', 'something new for a'), entry('draft:b', 'about b, from the old app'), entry('draft:c', 'typed after going back'), entry(...COMMENT), meta({ 'draft:a': 400, 'draft:b': 300, 'draft:c': 300 })])
    const three = await start()
    expect([three.first.get('draft:a'), three.first.get('draft:b')]).toEqual(['something new for a', 'about b, from the old app'])
    expect([three.first.has('draft:c'), three.first.has(COMMENT[0])]).toEqual([false, false])
    expect(others()).toEqual(['more about b'])
    expect(exporterRuns()).toHaveLength(3)
    for (const line of exporterRuns()) expect(line).toMatch(/ --parent \d+$/)
  })

  test('the words are in a file for the Swift app once this one is quit, and a quit with nothing new leaves the file alone', async () => {
    oldAppHolds([entry('draft:a', 'from the old app'), meta({ 'draft:a': 100 })])
    const { run } = await start()
    await run(`localStorage.setItem('draft:b', 'typed here'); localStorage.setItem('${META}', '{"draft:a":100,"draft:b":200}')`)
    await quit()
    const file = path.join(data, 'words-back/export.jsonl')
    const text = fs.readFileSync(file, 'utf8')
    expect(text).toContain('typed here')
    expect(text).toContain('from the old app')
    expect(fs.statSync(file).mode & 0o777).toBe(0o600)
    expect(events('words_kept')).toHaveLength(1)
    // This start finds the moved words on the disk and says so in the record: the file goes with it, once.
    await start()
    await quit()
    const seen = fs.readFileSync(file, 'utf8')
    expect(JSON.parse(seen.split('\n')[0]!).addresses).not.toEqual(JSON.parse(text.split('\n')[0]!).addresses)
    await start()
    await quit()
    expect(fs.readFileSync(file, 'utf8')).toBe(seen)
  })

  const meta = (t: Record<string, number>): string => entry(META, JSON.stringify(t))
  /** Sent, submitted or cleared in this app: the box is empty, and the console knows since when. */
  const sent = (key: string, times?: Record<string, number>): string => `localStorage.removeItem('${key}'); ${times ? `localStorage.setItem('${META}', '${JSON.stringify(times)}')` : ''}`

  test('the same words typed again in the old app are new words', async () => {
    oldAppHolds([entry('draft:a', 'please continue'), entry('draft:b', 'one'), meta({ 'draft:a': 100, 'draft:b': 100 })])
    const one = await start()
    await one.run(sent('draft:a', { 'draft:a': 200, 'draft:b': 200 }) + `; localStorage.setItem('draft:b', 'two')`)
    await quit()
    // Something else is new there, these two are as they were.
    oldAppHolds([entry('draft:a', 'please continue'), entry('draft:b', 'one'), entry('draft:c', 'x'), meta({ 'draft:a': 100, 'draft:b': 100, 'draft:c': 250 })])
    const two = await start()
    expect([two.first.has('draft:a'), two.first.get('draft:b'), two.first.get('draft:c')]).toEqual([false, 'two', 'x'])
    await quit()
    oldAppHolds([entry('draft:a', 'please continue'), entry('draft:b', 'one'), meta({ 'draft:a': 300, 'draft:b': 300 })])
    const three = await start()
    expect([three.first.get('draft:a'), three.first.get('draft:b'), others()]).toEqual(['please continue', 'one', ['two']])
  })

  test('words this app never had stay out of a box that was sent from since, and are kept in a file', async () => {
    oldAppHolds([entry('draft:a', 'long words never moved'), meta({ 'draft:a': 100 })])
    exporterExits(3)
    await (await start()).run(sent('draft:a', { 'draft:a': 200 }))
    await quit()
    exporterExits(0)
    const { first } = await start()
    expect([first.has('draft:a'), others()]).toEqual([false, ['long words never moved']])
    expect(events('drafts_notice').at(-1)).toMatchObject({ kind: 'other-versions' })
  })

  test('a file sent here stays sent when the old app hears from the server that its draft is gone', async () => {
    const files = ['walnut.attachments:draft:a', '[{"id":"f","name":"plan.txt"}]'] as const
    oldAppHolds([entry('draft:a', 'please read this'), entry(...files), meta({ 'draft:a': 100 })])
    const one = await start()
    expect(one.first.get(files[0])).toBe(files[1])
    await one.run(`localStorage.removeItem('${files[0]}'); ` + sent('draft:a', { 'draft:a': 200 }))
    await quit()
    // Opened once, nothing typed: the words and their time follow the server, the file stays.
    oldAppHolds([entry(...files), meta({ 'draft:a': 200 })])
    const two = await start()
    expect([two.first.has(files[0]), two.first.has('draft:a'), others()]).toEqual([false, false, []])
    await quit()
    // New words beside it are a new message with that file.
    oldAppHolds([entry('draft:a', 'and once more'), entry(...files), meta({ 'draft:a': 300 })])
    const three = await start()
    expect([three.first.get('draft:a'), three.first.get(files[0])]).toEqual(['and once more', files[1]])
    expect(events('drafts_notice')).toHaveLength(0)
  })

  test('words the server has a later entry for are files before the console loads', async () => {
    oldAppHolds([entry('draft:a', 'only here'), entry('draft:b', 'only here too'), entry('draft:c', 'as the server has it'), entry('draft:d', 'later here'), meta({ 'draft:a': 100, 'draft:b': 100, 'draft:c': 100, 'draft:d': 300 })])
    drafts = { 'draft:a': { v: null, ts: 200 }, 'draft:b': { v: 'ok', ts: 200 }, 'draft:c': { v: 'as the server has it', ts: 200 }, 'draft:d': { v: null, ts: 200 } }
    await start()
    expect(others()).toEqual(['only here', 'only here too'])
    expect(events('drafts_checked_with_server')).toMatchObject([{ answered: true, boxes: 4, kept: 2 }])
    expect(events('drafts_notice')).toMatchObject([{ kind: 'other-versions' }])
    expect(state().unasked).toEqual({})
    await quit()
    // Once for each move.
    await start()
    expect(events('drafts_checked_with_server')).toHaveLength(1)
    expect(events('drafts_notice')).toHaveLength(1)
  })

  test('a server that does not say its drafts holds the window back for seconds only, and every moved draft is a file too', async () => {
    oldAppHolds([entry('draft:a', 'only here'), meta({ 'draft:a': 100 })])
    drafts = null
    expect((await start()).first.get('draft:a')).toBe('only here')
    expect(others()).toEqual(['only here'])
    expect(events('drafts_checked_with_server')).toMatchObject([{ answered: false, kept: 1 }])
    expect(events('drafts_notice')).toMatchObject([{ kind: 'copies' }])
  })

  test('the app is quit while it waits for a server: the next start asks before its console loads', async () => {
    oldAppHolds([entry('draft:a', 'only here'), meta({ 'draft:a': 100 })])
    drafts = { 'draft:a': { v: null, ts: 200 } }
    // One that starts would outlive the quit, and hold the output Playwright waits for.
    app = await _electron.launch(launch(path.join(place, 'app'), { ...env('', { exit: 3 }), WALNUT_DESKTOP_PORTS: '1' }))
    await expect.poll(() => (fs.existsSync(path.join(data, 'desktop.log')) ? [events('drafts_moved').length, events('server_discovery_started').length] : []), { timeout: 60_000 }).toEqual([1, 1])
    await quit()
    expect([others(), events('console_opened').length]).toEqual([[], 0])
    await start()
    expect(others()).toEqual(['only here'])
    expect(events('drafts_moved')).toHaveLength(1)
  })

  test('comments submitted here stay submitted when one more is written in the old app', async () => {
    const [key] = COMMENT
    const comments = (...words: string[]): string => JSON.stringify(words.map((comment, i) => ({ id: i + 1, comment })))
    oldAppHolds([entry(key, comments('first', 'second'))])
    await (await start()).run(sent(key))
    await quit()
    oldAppHolds([entry(key, comments('first', 'second', 'third'))])
    const { first } = await start()
    expect(JSON.parse(first.get(key)!)).toEqual([{ id: 3, comment: 'third' }])
    expect([others(), state().tries]).toEqual([[], undefined])
  })

  for (const [hook, how] of [['quit-at-unmark', 'the app is quit'], ['dies-at-unmark', 'the page dies']] as const) {
    test(`a power cut, then ${how} just after the loss was found: the words still come back`, async () => {
      oldAppHolds([entry('draft:a', 'the only copy'), meta({ 'draft:a': 100 })])
      await start()
      await quit()
      fs.rmSync(path.join(data, 'Local Storage'), { recursive: true })
      if (hook === 'quit-at-unmark') await toItsEnd(hook)
      else { await start(hook); await quit() }
      expect((await start()).first.get('draft:a')).toBe('the only copy')
      expect(state()).not.toHaveProperty('tries')
    })
  }

  test('a quit right after a text was replaced: the next start tells of the file, once', async () => {
    oldAppHolds([])
    exporterExits(3)
    await (await start()).run(`localStorage.setItem('draft:a', 'mine'); localStorage.setItem('${META}', '{"draft:a":50}')`)
    await quit()
    exporterExits(0)
    oldAppHolds([entry('draft:a', 'theirs'), meta({ 'draft:a': 100 })])
    await toItsEnd('quit-after-write')
    for (let i = 0; i < 2; i++) {
      expect((await start()).first.get('draft:a')).toBe('theirs')
      await quit()
    }
    expect(others()).toEqual(['mine'])
    expect(events('drafts_notice').map((e) => e.kind)).toEqual(['old-app-open', 'other-versions'])
  })

  test('the page that reads back dies: what was submitted since does not come back', async () => {
    oldAppHolds([entry(...COMMENT)])
    const one = await start('readback-dies')
    expect(one.first.get(COMMENT[0])).toBe(COMMENT[1])
    await one.run(`localStorage.removeItem('${COMMENT[0]}')`)
    await quit()
    expect((await start()).first.has(COMMENT[0])).toBe(false)
    expect(state()).not.toHaveProperty('tries')
    expect(events('drafts_notice')).toHaveLength(0)
  })

  test('an entry that cannot be read is asked for at three starts, said once, and brings nothing back', async () => {
    const bad = JSON.stringify({ at: `http://localhost:${port}`, kind: 'unreadable', what: 'an entry of made-up', why: 'x' })
    oldAppHolds([entry(...COMMENT), entry(...COMMENT, '127.0.0.1'), bad])
    exporterExits(5)
    const one = await start()
    await one.run(`localStorage.removeItem('${COMMENT[0]}')`)
    await quit()
    // At the second start the page of this address does not even open.
    await start('localhost-fails')
    await quit()
    expect(events('drafts_notice')).toHaveLength(0)
    for (let i = 0; i < 2; i++) {
      expect((await start()).first.has(COMMENT[0])).toBe(false)
      await quit()
    }
    expect(exporterRuns()).toHaveLength(3)
    expect(events('drafts_notice')).toMatchObject([{ kind: 'left-behind' }])
    expect(fs.readFileSync(path.join(moved(), 'not-moved.txt'), 'utf8')).toBe(`an entry of made-up, at localhost:${port}\n`)
    expect(fs.existsSync(path.join(moved(), 'export.jsonl'))).toBe(true)
    // Words typed there later still come, and the old news is not told again.
    oldAppHolds([entry('draft:new', 'later words'), bad])
    expect((await start()).first.get('draft:new')).toBe('later words')
    expect(events('drafts_notice')).toHaveLength(1)
  })

  test('an export with nothing in it, or damaged, is not taken for the store', async () => {
    oldAppHolds([])
    const one = await start()
    expect(one.first.size).toBe(0)
    expect(events('drafts_notice')).toMatchObject([{ kind: 'not-moved' }])
    await quit()
    // It could be read after all.
    oldAppHolds([entry('draft:a', 'words')])
    expect((await start()).first.get('draft:a')).toBe('words')
    await quit()
    // Damaged on the disk since: another is made.
    fs.truncateSync(path.join(moved(), 'export.jsonl'), 60)
    expect((await start()).first.get('draft:a')).toBe('words')
    expect(exporterRuns()).toHaveLength(3)
    expect(state()).not.toHaveProperty('tries')
    expect(fs.readFileSync(path.join(moved(), 'export.jsonl'), 'utf8')).toContain('"words"')
    expect(fs.existsSync(path.join(moved(), 'export.damaged.jsonl'))).toBe(false)
  })

  test('a store that cannot be opened is tried at three starts, then only once it changes', async () => {
    oldAppHolds([entry('draft:a', 'words')])
    exporterExits(1)
    for (let i = 0; i < 4; i++) { await start(); await quit() }
    expect(exporterRuns()).toHaveLength(3)
    expect(events('drafts_notice')).toMatchObject([{ kind: 'not-moved' }, { kind: 'gave-up' }])
    // The old app is open: said each time, and it uses up no try.
    oldAppHolds([entry('draft:a', 'words'), entry('draft:b', 'more')])
    exporterExits(3)
    await start()
    expect(events('drafts_notice').at(-1)).toMatchObject({ kind: 'old-app-open' })
    await quit()
    exporterExits(0)
    const { first } = await start()
    expect([first.get('draft:a'), first.get('draft:b')]).toEqual(['words', 'more'])
  })

  test('quitting in the middle of the move ends the app, and the next start goes on', async () => {
    oldAppHolds([entry('draft:a', 'words')])
    await toItsEnd('quit')
    expect(events('app_quit')).toHaveLength(1)
    expect(events('drafts_notice')).toHaveLength(0)
    expect(state().tries).toBe(0)
    expect((await start()).first.get('draft:a')).toBe('words')
  })
})
