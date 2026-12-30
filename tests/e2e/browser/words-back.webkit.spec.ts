import { expect, test, webkit, type BrowserContext, type Page } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { LOCAL } from '../../fixtures/old-app-store/made-up.js'
import { buildWordsBack, runWordsBack, type PageOf } from '../../desktop/words-back-app.js'
import { listen } from './electron-helpers'

/**
 * The unsent words of the Mac app on Chromium, taken into a real WebKit store on the disk by the script the Swift
 * app carries (desktop/build-words-back.mjs), before the console's first line runs. The browser is closed
 * between starts, as the app is. Made-up words. The Swift around it (desktop/WordsBack.swift) needs a Mac.
 */
const ROOT = path.resolve(import.meta.dirname, '../../..')
const META = 'walnut-drafts-meta'
test.setTimeout(180_000)

let dir = ''
let script = ''
let server: http.Server
let site = ''
let browser: BrowserContext | null = null

test.beforeEach(async ({ browserName }) => {
  test.skip(browserName !== 'webkit', 'the store is WebKit\'s')
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-words-back-'))
  script = buildWordsBack(ROOT, dir)
  server = http.createServer((_q, r) => { r.setHeader('Content-Type', 'text/html'); r.end('<!doctype html><title>Walnut</title><script>window.atOpen = Object.entries(localStorage)</script>') })
  site = `http://localhost:${await listen(server)}`
})
test.afterEach(async () => {
  await browser?.close()
  browser = null
  server?.closeAllConnections()
  server?.close()
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
})

const quit = async (): Promise<void> => { await browser!.close(); browser = null }
/** One start of the Swift app: the words come in through an empty page, then the console opens. */
async function start(): Promise<{ taken: Awaited<ReturnType<typeof runWordsBack>>; ms: number; first: Map<string, string>; page: Page }> {
  browser = await webkit.launchPersistentContext(path.join(dir, 'store'), { headless: true })
  let empty: Page | null = null
  const page: PageOf = {
    open: async (origin, code) => {
      empty = await browser!.newPage()
      await empty.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>walnut-words-back</title>' }))
      await empty.goto(`${origin}/`)
      await empty.evaluate(`${code};0`)
    },
    call: (code) => empty!.evaluate(`(async () => JSON.stringify((await (${code})) ?? null))()`),
    close: () => { void empty?.close().catch(() => {}) },
  }
  const from = Date.now()
  const taken = await runWordsBack(script, { userData: dir, page })
  if (taken.said.holds) taken.said = await taken.beforeConsole(Number(new URL(site).port), '{"drafts":{}}')
  const ms = Date.now() - from
  const console_ = await browser.newPage()
  await console_.goto(`${site}/`)
  return { taken, ms, page: console_, first: new Map(await console_.evaluate(() => (window as unknown as { atOpen: Array<[string, string]> }).atOpen)) }
}

const fixture = (): string[] => fs.readFileSync(path.join(ROOT, 'tests/fixtures/old-app-store/export.jsonl'), 'latin1').trim().split('\n').slice(1, -1)
  .filter((l) => l.startsWith('{"at":"http://localhost:')).map((l) => l.replace(/^\{"at":"http:\/\/localhost:\d+"/, `{"at":"${site}"`))
/** The file as the app on Chromium leaves it (desktop/electron/src/move/file.ts, whose folder Playwright loads as CommonJS). */
function leave(lines: string[]): void {
  const body = [JSON.stringify({ walnutStore: 1, id: randomUUID(), from: 'chromium', addresses: { [site]: { record: 0 } } }), ...lines].join('\n') + '\n'
  fs.mkdirSync(path.join(dir, 'words-back'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'words-back/export.jsonl'), body + JSON.stringify({ end: true, sha256: createHash('sha256').update(body, 'latin1').digest('hex') }) + '\n')
}
const TEXTS = `(async () => {
  const done = (r) => new Promise((yes, no) => { r.onsuccess = () => yes(r.result); r.onerror = () => no(r.error) })
  const db = await done(indexedDB.open('walnut-file-drafts', 1))
  const all = await done(db.transaction('drafts').objectStore('drafts').getAll())
  db.close()
  const files = await done(indexedDB.open('made-up-kept-files', 3))
  const kept = await done(files.transaction('files').objectStore('files').get(7))
  files.close()
  return { texts: Object.fromEntries(all.map((d) => [d.path, d.text])), name: kept.file.name, bytes: kept.file.size, blob: await kept.blob.text() }
})()`

test('every word is in the WebKit store before the console runs, and what is sent in the other app since goes', async () => {
  leave(fixture())
  const one = await start()
  expect(one.taken.log.find((l) => l.startsWith('drafts_moved'))).toContain('"left":0')
  for (const [key, value] of LOCAL) expect(key === META ? JSON.parse(one.first.get(key!)!) : one.first.get(key!), key!).toEqual(key === META ? JSON.parse(value!) : value)
  const kept = await one.page.evaluate(TEXTS) as { texts: Record<string, string>; name: string; bytes: number; blob: string }
  expect(kept.texts['/srv/\u6587\u4ef6.txt']).toBe('unsaved \ud83d\ude00')
  expect(kept).toMatchObject({ name: '\u56fe.png', bytes: 5000, blob: 'some words \u4e2d' })
  console.log(`taken in: ${fixture().length} lines in ${one.ms} ms`)
  await quit()

  // The next start finds its mark on the disk; nothing is left to do.
  const two = await start()
  expect(two.taken.said).toEqual({ after: 'begin', holds: false, ports: [], settled: true })
  expect(two.first.get('draft:session:aaaa-1111')).toBe('Please look at the log first')
  // Typed here since.
  await two.page.evaluate(`localStorage.setItem('draft:session:new', 'typed in the Swift app'); localStorage.setItem('${META}', JSON.stringify({ ...JSON.parse(localStorage.getItem('${META}')), 'draft:session:new': 9000 }))`)
  await quit()

  // In the other app one draft was sent, one written on, and one file saved.
  const file = (l: string): boolean => l.includes('"walnut-file-drafts"') && l.includes('/home/someone/notes.md') && l.includes('"kind":"record"')
  const times = { ...JSON.parse(LOCAL.find(([k]) => k === META)![1]!) as Record<string, number>, 'draft:session:aaaa-1111': 8000, 'draft:session:cccc-3333': 8000 }
  // Its store once took words in from this app, and says so (page.ts).
  leave([JSON.stringify({ at: site, kind: 'local', key: 'walnut.moved-in', value: '-' }), ...fixture()].filter((l) => !l.includes('"key":"draft:session:aaaa-1111"') && !file(l)).map((l) => {
    const e = JSON.parse(l) as { kind: string; key: unknown; value: unknown }
    if (e.kind === 'local' && e.key === META) return JSON.stringify({ ...e, value: JSON.stringify(times) })
    return e.kind === 'local' && e.key === 'draft:session:cccc-3333' ? JSON.stringify({ ...e, value: 'written on there' }) : l
  }))
  const three = await start()
  expect([three.first.has('draft:session:aaaa-1111'), three.first.get('draft:session:cccc-3333'), three.first.get('draft:session:new')]).toEqual([false, 'written on there', 'typed in the Swift app'])
  const left = await three.page.evaluate(TEXTS) as { texts: Record<string, string> }
  expect(Object.keys(left.texts)).not.toContain('/home/someone/notes.md')
  expect(left.texts['/srv/\u6587\u4ef6.txt']).toBe('unsaved \ud83d\ude00')
  // Nothing of it is a second version.
  expect([three.taken.said.notice, fs.existsSync(path.join(dir, 'words-back/other-versions'))]).toEqual([undefined, false])
})
