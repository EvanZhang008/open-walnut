/**
 * Unsent words from the app on Chromium back to the Swift one: what the two records say of an entry
 * (desktop/electron/src/move/both.ts), and the script the Swift app carries, in a context as bare as its own. The file
 * it reads is in electron-keep-words.test.ts, many changes in a row in electron-both-ways-histories.test.ts, a real
 * WebKit store in tests/e2e/browser/words-back.webkit.spec.ts, and what the Swift app decides in words-back-tests.swift.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { line } from '../../desktop/electron/src/move/codec.js'
import { compare, takenBack } from '../../desktop/electron/src/move/both.js'
import { readEntries, type Line } from '../../desktop/electron/src/move/entries.js'
import { exportFile, exportText, otherVersions, readMoveState, writePrivate } from '../../desktop/electron/src/move/file.js'
import { planLocal } from '../../desktop/electron/src/move/plan.js'
import type { MoveRecord } from '../../desktop/electron/src/move/record.js'
import { LOCAL } from '../fixtures/old-app-store/made-up.js'
import { Local } from './electron-move-world.js'
import { buildWordsBack, runWordsBack } from './words-back-app.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const SITE = 'http://localhost:3456'
const META = 'walnut-drafts-meta'
const temp: string[] = []
const folder = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-both-')); temp.push(d); return d }
afterEach(() => { vi.restoreAllMocks(); for (const d of temp.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })
const local = (key: string, value: string): string => line({ at: SITE, kind: 'local', key, value })
const meta = (t: Record<string, number>): string => local(META, JSON.stringify(t))

describe('what the two records say', () => {
  const read = (...lines: string[]): Line[] => readEntries({ lines }).get(SITE) ?? []
  const record = (...lines: Line[]): MoveRecord => ({ moved: new Set(lines.flatMap((l) => [l.version, ...l.items, ...l.bare])), tried: new Set(), lost: new Set(), origins: new Set(), pending: new Map() })
  const QUESTION = 'walnut:thread-question-unsaved.v1:q'
  const COMMENTS = 'open-walnut-diff-review:s'

  it('words the other app had and holds no more went there: silently; words it never saw become a file', () => {
    const here = read(local('draft:a', 'mine'), meta({ 'draft:a': 100 }))
    const there = read(meta({ 'draft:a': 200 }))
    const gone = (mine: MoveRecord): unknown => compare(there, here, { mine, theirs: record(), mark: 'x' }).both.gone
    expect(gone(record(...here))).toEqual([{ key: 'draft:a', file: false }])
    expect(gone(record())).toEqual([{ key: 'draft:a', file: true }])
    // Written here after it went there.
    expect(compare(there, read(local('draft:a', 'mine'), meta({ 'draft:a': 300 })), { mine: record(), theirs: record(), mark: 'x' }).both.gone).toEqual([])
    const plan = planLocal([[META, '{"draft:a":200}']], (k) => ({ 'draft:a': 'mine', [META]: '{"draft:a":100}' })[k] ?? null, 900, undefined, compare(there, here, { mine: record(), theirs: record(), mark: 'x' }).both)
    expect([plan.ends, plan.asides, plan.times(META)]).toEqual([[['draft:a', null]], [{ label: 'draft:a', text: 'mine' }], '{"draft:a":200}'])
  })

  it('the base of a note that a stop left without its time gets it, or the server\'s later one would lose to it', () => {
    const NOTE = 'draft:board-mark:t:m'
    const store = (k: string): string | null => ({ [`${NOTE}:base`]: 'base' })[k] ?? null
    const plan = planLocal([[NOTE, 'words'], [`${NOTE}:base`, 'base'], [META, JSON.stringify({ [NOTE]: 100, [`${NOTE}:base`]: 100 })]], store, 900)
    expect(JSON.parse(plan.times(META)!)).toEqual({ [NOTE]: 100, [`${NOTE}:base`]: 100 })
  })

  it('an earlier state of the words that stay is no second version', () => {
    const here = read(local('draft:a', 'hello'), meta({ 'draft:a': 100 }))
    const there = read(local('draft:a', 'hello world'), meta({ 'draft:a': 200 }))
    const store = (k: string): string | null => ({ 'draft:a': 'hello', [META]: '{"draft:a":100}' })[k] ?? null
    const plan = (mine: MoveRecord): ReturnType<typeof planLocal> => planLocal([['draft:a', 'hello world'], [META, '{"draft:a":200}']], store, 900, undefined, compare(there, here, { mine, theirs: record(), mark: 'x' }).both)
    expect([plan(record(...here)).outcomes[0], plan(record(...here)).asides]).toEqual(['replaced', []])
    expect(plan(record()).asides).toEqual([{ label: 'draft:a', text: 'hello' }])
  })

  it('without a time, a thing that went there goes here once, and only while its store is the one it was', () => {
    const here = read(local(COMMENTS, '[{"id":1,"comment":"a"},{"id":2,"comment":"b"}]'), local(QUESTION, 'why'))
    const there = read(local(COMMENTS, '[{"id":1,"comment":"b"}]'))
    const mine = record(...here)
    const { both, ends } = compare(there, here, { mine, theirs: record(), mark: 'x' })
    expect(both.gone).toEqual([{ key: COMMENTS, things: ['{"id":0,"comment":"a"}'] }, { key: QUESTION }])
    // Typed again after that, it stays.
    for (const v of ends) mine.moved.add(v)
    expect(compare(there, here, { mine, theirs: record(), mark: 'x' }).both.gone).toEqual([])
    // A store that is empty because it is new says nothing of what was sent.
    expect(compare([], here, { mine: record(...here), theirs: record(), mark: null }).both.gone).toEqual([])
  })

  it('a batch the other app wrote, and whose mark its store does not show, may never have reached its disk', () => {
    const here = read(local(QUESTION, 'why'))
    const theirs = { ...record(...here), pending: new Map([['batch-1', { origin: SITE, versions: [here[0]!.version] }]]) }
    expect(compare([], here, { mine: record(), theirs, mark: 'batch-0' }).both.gone).toEqual([])
    expect(compare([], here, { mine: record(), theirs, mark: 'batch-1' }).both.gone).toEqual([{ key: QUESTION }])
  })

  it('what the other app got from here and still holds is not new here, unless a power cut took it', () => {
    const there = read(local(QUESTION, 'why'))
    const theirs = record(...there)
    expect(compare(there, [], { mine: record(), theirs, mark: 'x' }).versions).toContain(there[0]!.version)
    expect(compare(there, [], { mine: { ...record(), lost: new Set([there[0]!.version]) }, theirs, mark: 'x' }).versions).toEqual([])
    // The same in both is here, whatever a start before this one tried and did not finish.
    expect(compare(there, there, { mine: { ...record(), tried: new Set([there[0]!.version]) }, theirs, mark: 'x' }).versions).toEqual([there[0]!.version])
    // Of a list each thing counts for itself, and so does what it was before its draft's time moved on.
    const [files] = read(local('walnut.attachments:draft:a', '[{"id":"one"},{"id":"two"}]'), meta({ 'draft:a': 200 }))
    const two = compare([files!], [], { mine: { ...record(), lost: new Set([files!.bare[0]!]) }, theirs: record(files!), mark: 'x' }).versions
    expect(two).toEqual([files!.items[1]])
    // It was killed between the word and its record.
    expect(compare(there, [], { mine: record(), theirs: { ...record(), tried: new Set([there[0]!.version]) }, mark: 'x' }).versions).toContain(there[0]!.version)
  })
})

describe('what this app wrote into its file and does not hold any more', () => {
  const read = (...lines: string[]): Line[] => readEntries({ lines }).get(SITE) ?? []
  const back = (file: Line[], here: Line[]): unknown => takenBack(file, here).asides
  const FILES = 'walnut.attachments:draft:a'
  it('was taken by a power cut, unless a later time here says that it went', () => {
    const file = read(local('draft:a', 'words'), local(FILES, '[{"id":"one"},{"id":"two"}]'), meta({ 'draft:a': 200 }))
    expect(back(file, file)).toEqual([])
    expect(back(file, read(meta({ 'draft:a': 300 })))).toEqual([])
    expect(back(file, read(local('draft:a', 'wor'), local(FILES, '[{"id":"two"}]'), meta({ 'draft:a': 100 })))).toEqual([{ label: 'draft:a', text: 'words' }, { label: FILES, text: '[{"id":"one"}]' }])
    expect(takenBack(file, []).versions).toEqual(expect.arrayContaining(file.filter((l) => l.key !== META).flatMap((l) => [l.version, ...l.items, ...l.bare])))
  })
  it('nor is a later text of the same file a loss of the earlier one', () => {
    const stash = (text: string, updatedAt: number): string => local('walnut-file-draft-stash:/a.md', JSON.stringify({ path: '/a.md', text, updatedAt }))
    expect(back(read(stash('one', 1)), read(stash('two', 2)))).toEqual([])
    expect(back(read(stash('two', 2)), read(stash('one', 1)))).toEqual([{ label: '/a.md', text: 'two' }])
  })
  it('is never read as sent by the other app', () => {
    const mine = read(local('walnut:thread-question-unsaved.v1:q', 'why'))
    const both = (theirs: MoveRecord): unknown => compare([], mine, { mine: record(...mine), theirs, mark: 'x' }).both.gone
    const record = (...lines: Line[]): MoveRecord => ({ moved: new Set(lines.map((l) => l.version)), tried: new Set(), lost: new Set(), origins: new Set(), pending: new Map() })
    expect(both(record())).toEqual([{ key: 'walnut:thread-question-unsaved.v1:q' }])
    expect(both({ ...record(), lost: new Set([mine[0]!.version]) })).toEqual([])
  })
  it('a draft whose time did not get written is still known, and goes when it went over there', () => {
    const there = read(local('draft:a', 'words'), meta({ 'draft:a': 100 }))
    const mine = { moved: new Set<string>(), tried: new Set(there.flatMap((l) => [l.version, ...l.bare])), lost: new Set<string>(), origins: new Set<string>(), pending: new Map() }
    expect(compare(read(meta({ 'draft:a': 300 })), read(local('draft:a', 'words')), { mine, theirs: null, mark: 'x' }).both.gone).toEqual([{ key: 'draft:a', file: false }])
  })
})

describe('the script the Swift app carries', () => {
  let script = ''
  beforeAll(() => { script = buildWordsBack(ROOT, fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-words-back-'))) }, 120_000)
  afterAll(() => fs.rmSync(path.dirname(script), { recursive: true, force: true }))

  const app = (): { userData: string; back: string; store: Local; idb: IDBFactory } => { const userData = folder(); return { userData, back: path.join(userData, 'words-back'), store: new Local(), idb: new IDBFactory() } }
  const leave = (userData: string, lines: string[]): void => writePrivate(exportFile(path.join(userData, 'words-back')), exportText({ from: 'chromium', addresses: { [SITE]: { record: 0 } } }, lines))

  it('takes every word in with nothing but what the app gives it, and is done at the start after', async () => {
    const a = app()
    leave(a.userData, LOCAL.map(([k, v]) => local(k!, v!)))
    const first = await runWordsBack(script, a)
    expect(first.log.join('\n')).toMatch(/^drafts_moved \{[^\n]*"left":0,"problems":\[\]\}$/)
    expect(Object.fromEntries([...a.store.map].filter(([k]) => k !== 'walnut.moved-in' && k !== META))).toEqual(Object.fromEntries(LOCAL.filter(([k]) => k !== META)))
    expect(first.said).toEqual({ after: 'begin', holds: true, ports: [3456], settled: false })
    // The server took one box since: those words are a file before the console opens.
    const key = LOCAL.find(([k]) => k === 'draft:session:aaaa-1111')![0]!
    const asked = await first.beforeConsole(3456, JSON.stringify({ drafts: { [key]: { v: null, ts: Date.now() } } }))
    expect(asked).toMatchObject({ holds: false, notice: { message: '1 unsent draft was kept as text files.' } })
    expect(fs.readdirSync(otherVersions(a.back))).toHaveLength(1)
    expect(await first.seen(asked.notice!.id)).toEqual({ after: 'seen', holds: false, ports: [], settled: false })
    // The next start finds the mark on the disk, and nothing is left.
    const second = await runWordsBack(script, a)
    expect([second.said, second.opened]).toEqual([{ after: 'begin', holds: false, ports: [], settled: true }, 1])
    for (const f of ['moved.log', 'state.json', 'export.jsonl']) expect(fs.statSync(path.join(a.back, f)).mode & 0o777, f).toBe(0o600)
  })

  it('takes words in beside a picture kept in a database, which it cannot read itself: there is no Blob there', async () => {
    const a = app()
    const r = a.idb.open('made-up-kept-files', 1)
    await new Promise<void>((yes, no) => {
      r.onupgradeneeded = () => { r.result.createObjectStore('files').put({ picture: new Blob(['made up']) }, 7) }
      r.onsuccess = () => { r.result.close(); yes() }
      r.onerror = () => no(r.error!)
    })
    leave(a.userData, [local('draft:a', 'words'), meta({ 'draft:a': 1 })])
    const { said, log } = await runWordsBack(script, a)
    expect([said.failed, log.find((l) => l.startsWith('drafts_moved')), a.store.getItem('draft:a')]).toEqual([undefined, expect.stringContaining('"problems":[]'), 'words'])
  })

  it('a page that hangs ends at the deadline, and counts as one of three tries; then it is said', async () => {
    const a = app()
    leave(a.userData, [local('draft:a', 'words'), meta({ 'draft:a': 1 })])
    const kinds: Array<string | undefined> = []
    for (let i = 0; i < 3; i++) kinds.push((await runWordsBack(script, a, { hangs: true })).said.notice?.message)
    expect(kinds).toEqual(['The unsent drafts of the new Walnut app were not moved yet.', undefined, 'The unsent drafts of the new Walnut app could not be moved.'])
    expect(readMoveState(a.back)).toMatchObject({ gaveUp: true })
    expect(a.store.map.size).toBe(0)
  })

  it('once the person answered, nothing is left; what is asked in between does not take the answer away', async () => {
    const a = app()
    a.store.setItem('draft:a', 'mine')
    a.store.setItem(META, '{"draft:a":1}')
    leave(a.userData, [local('draft:a', 'theirs'), meta({ 'draft:a': 2 })])
    const first = await runWordsBack(script, a)
    const asked = await first.beforeConsole(3456, JSON.stringify({ drafts: {} }))
    expect(asked).toMatchObject({ holds: false, settled: false, notice: { message: '1 unsent draft was kept as text files.' } })
    // Its window opens at another port while the notice is on the screen.
    await first.beforeConsole(4567, null)
    // The OK on another notice is not the one for these.
    expect(await first.seen(99)).toMatchObject({ settled: false })
    await first.seen(asked.notice!.id)
    const second = await runWordsBack(script, a)
    expect(second.said).toEqual({ after: 'begin', holds: false, ports: [], settled: true })
  })

  it('says so when something throws that never should: the app waits for its word', async () => {
    const a = app()
    leave(a.userData, [local('draft:a', 'words')])
    for (const f of ['moved.log', 'state.json']) fs.mkdirSync(path.join(a.back, f))
    expect((await runWordsBack(script, a)).said).toEqual({ after: 'begin', holds: false, ports: [], settled: false, failed: true })
  })

  it('goes through 30,000 entries in a moment', async () => {
    const a = app()
    leave(a.userData, Array.from({ length: 30_000 }, (_v, i) => local(`open-walnut-setting-${i}`, `made-up ${i}`)))
    const from = performance.now()
    expect((await runWordsBack(script, a)).said).toMatchObject({ settled: false })
    console.log(`30,000 entries: ${Math.round(performance.now() - from)} ms`)
    expect(a.store.map.size).toBeGreaterThan(29_999)
  }, 60_000)

  it('uses no function newer than the WebKit of macOS 12', () => {
    expect(fs.readFileSync(script, 'utf8')).not.toMatch(/structuredClone|Object\.hasOwn|\.findLast\(|\.at\(|\.toSorted\(|Object\.groupBy|Promise\.withResolvers|\(\?<[=!]/)
  })

  it('the app looks at one file, and holds the console for ten seconds at most', () => {
    const swift = fs.readFileSync(path.join(ROOT, 'desktop/WordsBack.swift'), 'utf8')
    expect(swift).toContain('static let longest: TimeInterval = 10')
    const main = fs.readFileSync(path.join(ROOT, 'desktop/main.swift'), 'utf8')
    expect(swift).toContain('queue.async { [self] in load(url) }')
    // Every load of the console goes through loadWebUI, and that asks first.
    expect(main.slice(main.indexOf('func loadWebUI('), main.indexOf('func loadWebUI(') + 400)).toContain('WordsBack.shared.holdsConsole(')
    for (const f of ['desktop/build.sh', 'desktop/build-release.sh']) expect(fs.readFileSync(path.join(ROOT, f), 'utf8')).toContain('build-words-back.mjs" "$RESOURCES/words-back.js"')
  })
})

it('the build of the script needs bun and nothing installed', () => {
  expect(fs.readFileSync(path.join(ROOT, 'desktop/build-words-back.mjs'), 'utf8').match(/^import .* from '([^']+)'/gm)!.every((l) => l.includes("'node:"))).toBe(true)
  expect(spawnSync('bun', ['--version']).status).toBe(0)
})
