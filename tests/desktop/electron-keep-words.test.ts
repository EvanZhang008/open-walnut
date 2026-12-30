/**
 * The file the Electron app leaves for the Swift one (desktop/electron/src/move/keep-words.ts, kept-file.ts): when
 * it is written, with what, and what it does not wait for. Electron is made up: windows whose pages have a
 * localStorage and an IndexedDB of this process, one of each for every address.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { line } from '../../desktop/electron/src/move/codec.js'
import { readEntries } from '../../desktop/electron/src/move/entries.js'
import { exportFile, exportText, readExport, writePrivate } from '../../desktop/electron/src/move/file.js'
import { addressesOf } from '../../desktop/electron/src/move/kept-file.js'
import { addToRecord, readRecord, recordSize } from '../../desktop/electron/src/move/record.js'
import { Local } from './electron-move-world.js'
import { buildWordsBack, runWordsBack } from './words-back-app.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const SITE = 'http://localhost:3456'
const OTHER = 'http://localhost:4567'
const META = 'walnut-drafts-meta'
const COMMENTS = 'open-walnut-diff-review:s'
const local = (key: string, value: string, at = SITE): string => line({ at, kind: 'local', key, value })

let PAGE = ''
beforeAll(async () => { PAGE = (await import('esbuild')).buildSync({ entryPoints: [path.join(ROOT, 'desktop/electron/src/move/page.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'es2022' }).outputFiles[0]!.text })

interface Site { local: Local; idb: IDBFactory }
let userData = ''
let sites: Record<string, Site>
/** What the page at an address does when it is asked; empty: it answers. */
let trouble: Record<string, 'does not load' | 'no answer'>
let handlers: Record<string, (e: { preventDefault(): void }) => void>
let quit: ReturnType<typeof vi.fn>
/** The empty pages that were closed. */
let closed: string[]
let loading: string[]
const site = (origin = SITE): Site => (sites[origin] ??= { local: new Local(), idb: new IDBFactory() })
const never = <T>(): Promise<T> => new Promise(() => {})

/** One page of this address: page.ts is in it once it was run. */
function pageAt(origin: string): (code: string) => Promise<unknown> {
  const scope = {} as { walnutMove?: unknown }
  return async (code) => {
    if (trouble[origin] === 'no answer') return never()
    if (code === 'document.title') return 'walnut-move-in'
    if (code === 'typeof walnutMove') return typeof scope.walnutMove
    if (code.startsWith('walnutMove.')) return new Function('walnutMove', `return ${code}`)(scope.walnutMove) as unknown
    new Function('localStorage', 'indexedDB', 'location', 'globalThis', 'document', PAGE)(site(origin).local, site(origin).idb, { origin }, scope, { hidden: true })
    return 0
  }
}
class Window {
  origin = ''
  run: (code: string) => Promise<unknown> = never
  onClose = (): void => {}
  webContents = { once: () => {}, executeJavaScript: (code: string) => this.run(code) }
  once(what: string, f: () => void): void { if (what === 'closed') this.onClose = f }
  loadURL(url: string): Promise<void> { this.origin = new URL(url).origin; loading.push(this.origin); this.run = pageAt(this.origin); return trouble[this.origin] === 'does not load' ? never() : Promise.resolve() }
  gone = false
  isDestroyed(): boolean { return this.gone }
  destroy(): void { this.gone = true; closed.push(this.origin); this.onClose() }
}
const consoleAt = (origin: string): never => { const run = pageAt(origin); return { webContents: { executeJavaScriptInIsolatedWorld: (_w: number, [{ code }]: [{ code: string }]) => run(code) } } as never }

beforeEach(() => {
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-keep-'))
  sites = {}; trouble = {}; handlers = {}; quit = vi.fn(); closed = []; loading = []
  vi.resetModules()
  vi.stubEnv('WALNUT_APP_REPLACES', '1')
  const electron = (): object => {
    const made = {
      app: { getPath: () => userData, getVersion: () => '1.0.0', on: (n: string, f: () => void) => { handlers[n] = f }, quit }, powerMonitor: { on: () => {} }, net: {}, dialog: {}, shell: {}, BrowserWindow: Window,
      session: { defaultSession: { flushStorageData: () => {}, protocol: { handle: () => {}, unhandle: () => {} } } },
    }
    return { ...made, default: made }
  }
  vi.doMock('electron', electron)
  // Where it is installed, desktop/electron finds its own.
  vi.doMock('../../desktop/electron/node_modules/electron/index.js', electron)
  // The app's page script is a file of its build.
  const read = fs.readFileSync
  vi.spyOn(fs, 'readFileSync').mockImplementation(((p: string, ...rest: []) => (String(p).endsWith('move-page.js') ? PAGE : read(p, ...rest))) as never)
})
afterEach(() => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.doUnmock('electron'); vi.doUnmock('../../desktop/electron/node_modules/electron/index.js')
  fs.rmSync(userData, { recursive: true, force: true })
})

const file = (): string => exportFile(path.join(userData, 'words-back'))
const id = (): string => readExport(file()).id
const valueOf = (key: string, at = SITE): unknown => readExport(file()).lines.map((l) => JSON.parse(l) as { at: string; key?: string; value: string }).find((l) => l.at === at && l.key === key)?.value
type Keep = typeof import('../../desktop/electron/src/move/keep-words.js')
/** A start of the app; `shown`: the address whose console is on the screen, null while its server is away. */
async function start(shown: { now: string | null }): Promise<Keep> {
  const k = await import('../../desktop/electron/src/move/keep-words.js')
  k.startKeepingWords({ page: () => (shown.now ? consoleAt(shown.now) : null), port: () => 3456 })
  return k
}
/** Later, when the next save by itself is due. */
function minutes(k: Keep): () => Promise<void> {
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now')
  return async () => { now += 10_000_000; clock.mockReturnValue(now); await k.keepByItself() }
}

describe('the file the Electron app leaves', () => {
  it('is written when something changed, and a page with 1,400 entries that did not writes nothing', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const store = site().local
    for (let i = 0; i < 1400; i++) store.setItem(i % 7 === 0 ? `draft:session:${i}` : `open-walnut-setting-${i}`, `made-up ${'words '.repeat(i % 7 === 0 ? 60 : 5)}${i}`)
    store.setItem(META, JSON.stringify({ 'draft:session:0': 1 }))
    const k = await start({ now: SITE })
    const { keepWords, consoleOpens, restOf } = k
    consoleOpens(3456)
    const from = performance.now()
    await keepWords()
    const first = { ms: Math.round(performance.now() - from), bytes: fs.statSync(file()).size }
    expect([readExport(file()).lines.length, addressesOf(file())[SITE]!.record, fs.statSync(file()).mode & 0o777]).toEqual([1401, 0, 0o600])

    const was = id()
    const again = performance.now()
    await keepWords()
    console.log(`one write: ${first.bytes} bytes, ${first.ms} ms; nothing changed: no write, ${Math.round(performance.now() - again)} ms`)
    expect(id()).toBe(was)

    // By itself: a setting is no reason to write, words are; and not again within the minute.
    const minute = minutes(k)
    store.setItem('open-walnut-setting-1', 'changed')
    await minute()
    expect(id()).toBe(was)
    store.setItem('draft:session:0', 'more words')
    await minute()
    const next = id()
    expect(next).not.toBe(was)
    store.setItem('draft:session:0', 'and more')
    await k.keepByItself()
    expect(id(), 'not twice within a minute').toBe(next)
    expect([restOf(1000), restOf(30_000_000)]).toEqual([60_000, 300_000])
    // Every minute, asked by no one.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000_000)
    await vi.advanceTimersByTimeAsync(60_000)
    await vi.waitFor(() => expect(valueOf('draft:session:0')).toBe('and more'))
    store.setItem('draft:session:0', 'the last')

    // A quit waits for it, then goes on.
    const held = vi.fn()
    handlers['will-quit']!({ preventDefault: held })
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1))
    expect([held.mock.calls.length, valueOf('draft:session:0')]).toEqual([1, 'the last'])
    handlers['will-quit']!({ preventDefault: held })
    expect(held).toHaveBeenCalledTimes(1)
  }, 60_000)

  it('is written again when more was taken in since, though the store looks as it did: what was submitted meanwhile is only in the record', async () => {
    const store = site().local
    store.setItem('walnut.moved-in', '-')
    store.setItem('open-walnut-theme', 'dark')
    const { keepWords, consoleOpens } = await start({ now: SITE })
    consoleOpens(3456)
    await keepWords()
    const was = id()
    // A comment typed in the Swift app came in, and was submitted before anyone looked.
    const VALUE = '[{"id":1,"comment":"made up"}]'
    const [l] = readEntries({ lines: [local(COMMENTS, VALUE)] }).get(SITE)!
    const dir = path.join(userData, 'moved-in')
    addToRecord(dir, readRecord(dir), [l!.version, ...l!.items].map((v) => `moved ${SITE} b1 ${v}`))
    store.setItem('walnut.moved-in', 'b1')
    await keepWords()
    expect([id() === was, addressesOf(file())[SITE]!.record]).toEqual([false, recordSize(dir)])
    // So the Swift app, which still has it, lets it go.
    const swift = new Local()
    swift.setItem(COMMENTS, VALUE)
    await runWordsBack(buildWordsBack(ROOT, userData), { userData, store: swift, idb: new IDBFactory() })
    expect(swift.getItem(COMMENTS)).toBeNull()
  }, 60_000)

  it('goes on by itself after the console moved to another port, with the words of both', async () => {
    const shown = { now: SITE as string | null }
    const k = await start(shown)
    const { consoleOpens } = k
    const minute = minutes(k)
    consoleOpens(3456)
    site().local.setItem('draft:a', 'one')
    await minute()
    // The last words there are typed after the last save.
    site().local.setItem('draft:a', 'one more')
    shown.now = OTHER
    consoleOpens(4567)
    site(OTHER).local.setItem('draft:b', 'two')
    await minute()
    expect([valueOf('draft:a'), valueOf('draft:b', OTHER)]).toEqual(['one more', 'two'])
    site(OTHER).local.setItem('draft:b', 'three')
    const pages = closed.length
    await minute()
    expect([valueOf('draft:a'), valueOf('draft:b', OTHER), closed.length - pages]).toEqual(['one more', 'three', 0])
  }, 60_000)

  it('keeps the words of an address that does not answer, with the record they were read beside, and asks it again', async () => {
    const dir = path.join(userData, 'moved-in')
    writePrivate(file(), exportText({ from: 'chromium', addresses: { [OTHER]: { words: 'x', all: 'x', record: 0 } } }, [local('draft:b', 'there', OTHER)]))
    addToRecord(dir, readRecord(dir), [`had ${'a'.repeat(64)}`])
    site(OTHER).local.setItem('draft:b', 'there, and more')
    site().local.setItem('draft:a', 'here')
    trouble[OTHER] = 'does not load'
    const { keepWords, consoleOpens } = await start({ now: SITE })
    consoleOpens(3456)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const keeping = keepWords()
    while (loading.length === 0) await new Promise((r) => setImmediate(r))
    const said = expect(keeping).rejects.toThrow('What was typed at localhost:4567 could not be read (the page did not answer).')
    await vi.advanceTimersByTimeAsync(10_000)
    vi.useRealTimers()
    await said
    expect([valueOf('draft:a'), valueOf('draft:b', OTHER), addressesOf(file())[OTHER]!.record, closed]).toEqual(['here', 'there', 0, [OTHER]])
    trouble = {}
    await keepWords()
    expect([valueOf('draft:a'), valueOf('draft:b', OTHER), addressesOf(file())[OTHER]!.record]).toEqual(['here', 'there, and more', recordSize(dir)])
  }, 60_000)

  it('a file that is no longer whole is made anew of every address', async () => {
    writePrivate(file(), exportText({ from: 'chromium', addresses: { [OTHER]: { words: 'x', all: 'x', record: 0 } } }, [local('draft:b', 'there', OTHER)]).replace('there', 'theRe'))
    site(OTHER).local.setItem('draft:b', 'there')
    site().local.setItem('draft:a', 'here')
    const { keepWords, consoleOpens } = await start({ now: SITE })
    consoleOpens(3456)
    await keepWords()
    expect([valueOf('draft:a'), valueOf('draft:b', OTHER)]).toEqual(['here', 'there'])
  }, 60_000)

  it('a database that cannot be opened is in it by name, and holds up nothing else', async () => {
    const made = site().idb.open('made-up-words', 1)
    await new Promise((yes) => { made.onsuccess = yes })
    made.result.close()
    const { idb } = site()
    const open = idb.open.bind(idb)
    idb.open = ((name: string, v?: number) => { if (name === 'made-up-words') throw new DOMException('damaged', 'UnknownError'); return open(name, v) }) as never
    site().local.setItem('draft:a', 'here')
    const { keepWords, consoleOpens } = await start({ now: SITE })
    consoleOpens(3456)
    await keepWords()
    expect([valueOf('draft:a'), readExport(file()).lines.some((l) => l.includes('"unreadable"') && l.includes('made-up-words'))]).toEqual(['here', true])
  }, 60_000)

  it('a database that cannot be opened any more keeps what the last file had of it: that may be the only copy', async () => {
    const { idb } = site()
    const put = async (name: string, key: string, value: string): Promise<void> => {
      const r = idb.open(name, 1)
      r.onupgradeneeded = () => { r.result.createObjectStore('drafts') }
      await new Promise((yes) => { r.onsuccess = yes })
      const t = r.result.transaction('drafts', 'readwrite')
      t.objectStore('drafts').put({ path: key, text: value, updatedAt: 1 }, key)
      await new Promise((yes) => { t.oncomplete = yes })
      r.result.close()
    }
    await put('walnut-file-drafts', '/a.md', 'text of a file')
    await put('made-up-other', '/b.md', 'something else')
    const { keepWords, consoleOpens } = await start({ now: SITE })
    consoleOpens(3456)
    await keepWords()
    const rows = (): string[] => readExport(file()).lines.map((l) => JSON.parse(l) as { kind: string; name?: string }).filter((l) => l.name).map((l) => `${l.kind} ${l.name}`).sort()
    expect(rows()).toEqual(['database made-up-other', 'database walnut-file-drafts', 'record made-up-other', 'record walnut-file-drafts'])
    const open = idb.open.bind(idb)
    idb.open = ((name: string, v?: number) => { if (name === 'walnut-file-drafts') throw new DOMException('damaged', 'UnknownError'); return open(name, v) }) as never
    await put('made-up-other', '/b.md', 'changed')
    for (const words of ['here', 'here again']) {
      site().local.setItem('draft:a', words)
      await keepWords()
      expect(rows()).toEqual(['database made-up-other', 'database walnut-file-drafts', 'record made-up-other', 'record walnut-file-drafts', 'unreadable walnut-file-drafts'])
      expect(readExport(file()).lines.filter((l) => l.includes('text of a file'))).toHaveLength(1)
    }
  }, 60_000)

  it('before any server answered, it has the words of every address one was at, or says that it has not', async () => {
    const dir = path.join(userData, 'moved-in')
    const FAR = 'http://localhost:5678'
    writePrivate(file(), exportText({ from: 'chromium', addresses: { [OTHER]: { words: 'x', all: 'x', record: 0 } } }, []))
    addToRecord(dir, readRecord(dir), [`moved ${FAR} b1 ${'a'.repeat(64)}`])
    for (const [i, at] of [SITE, OTHER, FAR].entries()) site(at).local.setItem('draft:a', `words ${i}`)
    const { keepWords } = await start({ now: null })
    await keepWords()
    expect([valueOf('draft:a'), valueOf('draft:a', OTHER), valueOf('draft:a', FAR)]).toEqual(['words 0', 'words 1', 'words 2'])
    trouble[FAR] = 'no answer'
    site().local.setItem('draft:a', 'more')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const said = expect(keepWords()).rejects.toThrow('localhost:5678 could not be read')
    while (loading.filter((o) => o === FAR).length < 2) await new Promise((r) => setImmediate(r))
    await vi.advanceTimersByTimeAsync(10_000)
    await said
    expect([valueOf('draft:a'), valueOf('draft:a', FAR)]).toEqual(['more', 'words 2'])
  }, 60_000)

  it('says so when it is asked before this app is ready', async () => {
    const { keepWords } = await import('../../desktop/electron/src/move/keep-words.js')
    await expect(keepWords()).rejects.toThrow('Walnut is still starting.')
  })

  it('a quit does not wait for a save under way, and that one writes nothing any more', async () => {
    const shown = { now: SITE as string | null }
    const k = await start(shown)
    k.consoleOpens(3456)
    site().local.setItem('draft:a', 'words')
    trouble[SITE] = 'no answer'
    let ended = false
    void minutes(k)().then(() => { ended = true })
    // Its window is closed; an empty page answers.
    trouble = {}
    shown.now = null
    handlers['will-quit']!({ preventDefault: () => {} })
    await vi.waitFor(() => expect(quit).toHaveBeenCalled(), { timeout: 10_000 })
    expect([valueOf('draft:a'), ended]).toEqual(['words', false])
  }, 60_000)

  it('has the words of a console whose server went away before the first save', async () => {
    const shown = { now: SITE as string | null }
    const { keepWords, consoleOpens } = await start(shown)
    consoleOpens(3456)
    site().local.setItem('draft:a', 'words')
    shown.now = null
    await keepWords()
    expect(valueOf('draft:a')).toBe('words')
  }, 60_000)

  it('a disk with no room is an error, and leaves the last file whole', () => {
    writePrivate(file(), exportText({ from: 'chromium' }, [local('draft:a', 'first')]))
    const full = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => { throw Object.assign(new Error('no space left'), { code: 'ENOSPC' }) })
    expect(() => writePrivate(file(), 'x')).toThrow('no space left')
    full.mockRestore()
    expect(readExport(file()).lines).toEqual([local('draft:a', 'first')])
  })
})

it('an empty page that hangs while it loads is closed when its time is up', async () => {
  trouble[SITE] = 'does not load'
  const { openEmptyPage } = await import('../../desktop/electron/src/move/empty-page.js')
  const stop = new AbortController()
  const opening = openEmptyPage(SITE, stop.signal)
  opening.catch(() => {})
  stop.abort()
  await expect(opening).rejects.toThrow('closed')
  expect(closed).toEqual([SITE])
  await expect(openEmptyPage(SITE, stop.signal)).rejects.toThrow('stopped')
  // The move hands it the signal of its own deadline.
  expect(fs.readFileSync(path.join(ROOT, 'desktop/electron/src/move/move-in.ts'), 'utf8')).toContain('openEmptyPage(origin, stop.signal)')
})
