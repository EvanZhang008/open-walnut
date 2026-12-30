/**
 * Unsent words from the old Mac app to the one on Chromium (desktop/electron/src/move): what becomes
 * of each entry, and the export a real WebKit wrote (tests/fixtures/old-app-store/export.jsonl, made by
 * old-app-store-check.sh on a Mac) against what was put into that store. The writes themselves run
 * in the real app: tests/e2e/browser/electron-move.spec.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decode, encode, line, type Encoded } from '../../desktop/electron/src/move/codec.js'
import { knownFiles, lineToMove, lostWords, notMoved, readEntries, versionOf, wanted, type Line } from '../../desktop/electron/src/move/entries.js'
import { asideKept, exportFile, keepAsides, lastExport, otherVersions, readExport, readMoveState } from '../../desktop/electron/src/move/file.js'
import { NOT_KEPT, toTell } from '../../desktop/electron/src/move/notice.js'
import { exportOldStore, storeSign } from '../../desktop/electron/src/move/old-store.js'
import { applyPlan, isDraft, isSettled, isWords, laterRecord, nameOf, planLocal, type Outcome } from '../../desktop/electron/src/move/plan.js'
import { addToRecord, readRecord } from '../../desktop/electron/src/move/record.js'
import { askServer, oweCheck, wouldGo, type Held, type ServerDrafts } from '../../desktop/electron/src/move/server-check.js'
import type { Host } from '../../desktop/electron/src/move/steps.js'
import { DRAFT_KEY_PREFIXES, planDraftMerge } from '../../web/src/utils/draft-merge.js'
import { KEPT_ATTACHMENTS_PREFIX } from '../../web/src/utils/kept-attachments-key.js'
import { DATABASES, LOCAL } from '../fixtures/old-app-store/made-up.js'

const FIXTURE = path.join(__dirname, '../fixtures/old-app-store/export.jsonl')
const META = 'walnut-drafts-meta'
const temp: string[] = []
const folder = (): string => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-move-')); temp.push(d); return d }
afterEach(() => { for (const d of temp.splice(0)) fs.rmSync(d, { recursive: true, force: true }) })

/** Plans, writes, and plans again as the check does. */
function move(old: Record<string, string>, here: Record<string, string>): { store: Map<string, string>; outcomes: Record<string, Outcome>; asides: string[] } {
  const store = new Map(Object.entries(here))
  const entries = Object.entries(old)
  const plan = planLocal(entries, (k) => store.get(k) ?? null, 9000)
  expect(applyPlan(plan, { get: (k) => store.get(k) ?? null, set: (k, v) => { store.set(k, v) }, remove: (k) => { store.delete(k) } }).size).toBe(0)
  const again = planLocal(entries, (k) => store.get(k) ?? null, 9001)
  expect(again.writes).toEqual([])
  expect(again.outcomes.every(isSettled)).toBe(true)
  return { store, outcomes: Object.fromEntries(entries.map(([k], i) => [k, plan.outcomes[i]!])), asides: plan.asides.map((a) => a.text) }
}
const at = (times: Record<string, number>): string => JSON.stringify(times)

describe('what becomes of an entry', () => {
  it('an empty app takes everything as it was, times included', () => {
    const old = Object.fromEntries(LOCAL)
    const { store } = move(old, {})
    expect(JSON.parse(store.get(META)!)).toEqual(JSON.parse(old[META]!))
    expect(Object.fromEntries(store)).toEqual({ ...old, [META]: store.get(META) })
  })

  it('two different texts: the later one is in place, the other goes whole to a file', () => {
    const [mine, old] = [{ 'draft:s': 'new words' }, { 'draft:s': 'old words' }]
    const newer = move({ ...old, [META]: at({ 'draft:s': 100 }) }, { ...mine, [META]: at({ 'draft:s': 200 }) })
    expect([newer.store.get('draft:s'), newer.asides, newer.outcomes['draft:s'], newer.store.get(META)]).toEqual(['new words', ['old words'], 'aside', at({ 'draft:s': 200 })])
    const older = move({ ...old, [META]: at({ 'draft:s': 300 }) }, { ...mine, [META]: at({ 'draft:s': 200 }) })
    expect([older.store.get('draft:s'), older.asides, older.outcomes['draft:s'], older.store.get(META)]).toEqual(['old words', ['new words'], 'replaced', at({ 'draft:s': 300 })])
    // No time on either side: this app's stays.
    const none = move(old, mine)
    expect([none.store.get('draft:s'), none.asides]).toEqual(['new words', ['old words']])
  })

  it('words sent here before others were typed in the same box stay out of it', () => {
    const { store, asides } = move({ 'draft:s': 'sent already', [META]: at({ 'draft:s': 100 }) }, { 'draft:s': 'typed after', [META]: at({ 'draft:s': 300 }) })
    expect([store.get('draft:s'), asides]).toEqual(['typed after', ['sent already']])
  })

  it('a short text inside a longer one is a text of its own', () => {
    const { store, asides, outcomes } = move({ 'draft:s': 'no' }, { 'draft:s': 'I know the answer' })
    expect([store.get('draft:s'), asides, outcomes['draft:s']]).toEqual(['I know the answer', ['no'], 'aside'])
  })

  it('a value kept as JSON is one value: the note of a permission stays readable', () => {
    const [mine, old] = [JSON.stringify('ask me first'), JSON.stringify('not on prod')]
    const { store, asides } = move({ 'draft:permission-note:1': old }, { 'draft:permission-note:1': mine })
    expect([store.get('draft:permission-note:1'), asides]).toEqual([mine, [old]])
  })

  it('the base of a note goes where the note goes, never by itself', () => {
    const [key, base] = ['draft:board-mark:t:m', 'draft:board-mark:t:m:base']
    const two = (oldAt: number): ReturnType<typeof move> => move({ [base]: 'A', [key]: 'old edit', [META]: at({ [key]: oldAt, [base]: 900 }) }, { [key]: 'new edit', [base]: 'B', [META]: at({ [key]: 200, [base]: 200 }) })
    const mine = two(100)
    expect([mine.store.get(key), mine.store.get(base), mine.asides]).toEqual(['new edit', 'B', ['old edit']])
    const theirs = two(300)
    expect([theirs.store.get(key), theirs.store.get(base), theirs.asides]).toEqual(['old edit', 'A', ['new edit']])
    // Stopped between the two writes: the words are here, their base is not yet.
    const half = move({ [key]: 'old edit', [base]: 'A', [META]: at({ [key]: 300 }) }, { [key]: 'old edit', [base]: 'B', [META]: at({ [key]: 200 }) })
    expect(half.store.get(base)).toBe('A')
    // The note was moved before and is not looked at again: its base leaves this app's alone.
    expect(move({ [base]: 'A' }, { [key]: 'new edit', [base]: 'B' }).store.get(base)).toBe('B')
    expect(move({ [key]: 'x', [base]: 'A' }, {}).store.get(base)).toBe('A')
    // A thing that is only named so has words of its own.
    expect(move({ 'draft:note-agent:base': 'words' }, {}).store.get('draft:note-agent:base')).toBe('words')
  })

  it('a full store: what has no room gets no time either, so the console does not take it for removed', () => {
    const full = (old: Record<string, string>, here: Record<string, string>, refuse: string): { store: Map<string, string>; refused: string[] } => {
      const store = new Map(Object.entries(here))
      const plan = planLocal(Object.entries(old), (k) => store.get(k) ?? null, 9000)
      const refused = applyPlan(plan, { get: (k) => store.get(k) ?? null, remove: (k) => store.delete(k), set: (k, v) => { if (k === refuse) throw new DOMException('full', 'QuotaExceededError'); store.set(k, v) } })
      return { store, refused: [...refused.keys()] }
    }
    const old = { 'draft:s': 'long words', 'draft:t': 'short', [META]: at({ 'draft:s': 500, 'draft:t': 500 }) }
    const { store, refused } = full(old, {}, 'draft:s')
    expect(refused).toEqual(['draft:s'])
    expect([store.get('draft:t'), store.get(META)]).toEqual(['short', at({ 'draft:t': 500 })])
    const meta = JSON.parse(store.get(META)!) as Record<string, number>
    const merged = planDraftMerge({ 'draft:s': { v: 'server words', ts: 400 } }, { get: (k) => store.get(k) ?? null, ts: (k) => meta[k], keys: () => [...store.keys()] })
    expect(merged.push['draft:s']).toBeUndefined()
    // Words and their base: both or neither, or the console drops the words.
    const pair = full({ 'draft:board-mark:t:m': 'old edit', 'draft:board-mark:t:m:base': 'A', [META]: at({ 'draft:board-mark:t:m': 500 }) }, { 'draft:board-mark:t:m': 'new edit', 'draft:board-mark:t:m:base': 'B', [META]: at({ 'draft:board-mark:t:m': 200 }) }, 'draft:board-mark:t:m:base')
    expect(Object.fromEntries(pair.store)).toEqual({ 'draft:board-mark:t:m': 'new edit', 'draft:board-mark:t:m:base': 'B', [META]: at({ 'draft:board-mark:t:m': 200 }) })
  })

  it('words sent from this app later do not come back; words written after that do', () => {
    const old = { 'draft:s': 'words', 'walnut.attachments:draft:s': '[{"id":"f"}]' }
    const sent = move({ ...old, [META]: at({ 'draft:s': 100 }) }, { [META]: at({ 'draft:s': 200 }) })
    expect([...sent.store.keys()]).toEqual([META])
    expect(sent.outcomes['draft:s']).toBe('removed')
    // This app never had them (an entry it had is not planned at all): the box stays empty, a file has them.
    expect(sent.asides).toEqual(['words', '[{"id":"f"}]'])
    expect(move({ 'draft:s': ' \n', [META]: at({ 'draft:s': 100 }) }, { [META]: at({ 'draft:s': 200 }) }).asides).toEqual([])
    const later = move({ ...old, [META]: at({ 'draft:s': 300 }) }, { [META]: at({ 'draft:s': 200 }) })
    expect(later.store.get('draft:s')).toBe('words')
    expect(JSON.parse(later.store.get(META)!)).toEqual({ 'draft:s': 300 })
    // No time in the old app: kept, and stamped now, or the removal would take it at the first merge.
    const unstamped = move(old, { [META]: at({ 'draft:s': 200 }) })
    expect(unstamped.store.get('draft:s')).toBe('words')
    expect(JSON.parse(unstamped.store.get(META)!)).toEqual({ 'draft:s': 9000 })
  })

  it('the same words in both are as old as the later of the two', () => {
    // So also after a stop between the words and their time: with the old time, another browser's words would win.
    const { store, outcomes, asides } = move({ 'draft:s': 'words', [META]: at({ 'draft:s': 300 }) }, { 'draft:s': 'words', [META]: at({ 'draft:s': 100 }) })
    expect([outcomes['draft:s'], asides, store.get(META)]).toEqual(['settled', [], at({ 'draft:s': 300 })])
    expect(move({ 'draft:s': 'words', [META]: at({ 'draft:s': 100 }) }, { 'draft:s': 'words', [META]: at({ 'draft:s': 300 }) }).store.get(META)).toBe(at({ 'draft:s': 300 }))
  })

  it('a base is written before its words: a page that stops between them leaves no words the console would drop', () => {
    const [key, base] = ['draft:board-mark:t:m', 'draft:board-mark:t:m:base']
    const written: string[] = []
    applyPlan(planLocal([[key, 'edit'], [base, 'A'], [META, at({ [key]: 1 })]], () => null, 9000), { get: () => null, set: (k) => { written.push(k) }, remove: () => {} })
    expect(written).toEqual([base, key, META])
  })

  it('two forms: the later one is in place, the other goes to a file', () => {
    const [a, b] = ['{"name":"a"}', '{"name":"b"}']
    const oldLater = move({ 'draft:form': a, [META]: at({ 'draft:form': 300 }) }, { 'draft:form': b, [META]: at({ 'draft:form': 200 }) })
    expect([oldLater.store.get('draft:form'), oldLater.asides, oldLater.outcomes['draft:form']]).toEqual([a, [b], 'replaced'])
    const oldEarlier = move({ 'draft:form': a, [META]: at({ 'draft:form': 100 }) }, { 'draft:form': b, [META]: at({ 'draft:form': 200 }) })
    expect([oldEarlier.store.get('draft:form'), oldEarlier.asides, oldEarlier.outcomes['draft:form']]).toEqual([b, [a], 'aside'])
    const stash = move({ 'walnut-file-draft-stash:local /a': '{"text":"x","updatedAt":2}' }, { 'walnut-file-draft-stash:local /a': '{"text":"y","updatedAt":1}' })
    expect(stash.asides).toEqual(['{"text":"y","updatedAt":1}'])
  })

  it('text stashed as its file closed is compared with the draft of that file in the database', () => {
    const key = 'walnut-file-draft-stash:local /a'
    const text = (words: string, updatedAt: number): Record<string, unknown> => ({ path: '/a', text: words, updatedAt })
    const plan = (old: unknown, here: unknown, oldFiled?: unknown): ReturnType<typeof planLocal> => planLocal([[key, JSON.stringify(old)]], () => null, 9000, { here: () => here, old: () => oldFiled })
    // The console would drop the older one as it opens, without a word.
    const older = plan(text('old', 1), text('new', 2))
    expect([older.outcomes, older.writes, older.asides]).toEqual([['aside'], [], [{ label: '/a', text: 'old' }]])
    const later = plan(text('old', 3), text('new', 2))
    expect([later.outcomes, later.writes.map(([k]) => k), later.asides]).toEqual([['replaced'], [key], [{ label: '/a', text: 'new' }]])
    expect(plan(text('same', 3), text('same', 2)).outcomes).toEqual(['settled'])
    // Older than the draft of it in the old store, which moves too.
    expect(plan(text('old', 1), undefined, text('old and more', 2)).outcomes).toEqual(['older'])
    expect(plan(text('old', 1), undefined).outcomes).toEqual(['placed'])
  })

  it('lists become one: attachments by id, review comments with a number of their own', () => {
    const files = move({ 'walnut.attachments:draft:s': '[{"id":"a"},{"id":"b"}]' }, { 'walnut.attachments:draft:s': '[{"id":"b"},{"id":"c"}]' })
    expect(JSON.parse(files.store.get('walnut.attachments:draft:s')!)).toEqual([{ id: 'b' }, { id: 'c' }, { id: 'a' }])
    const review = move({ 'open-walnut-diff-review:s': '[{"id":1,"comment":"old"}]' }, { 'open-walnut-diff-review:s': '[{"id":1,"comment":"new"}]' })
    expect(JSON.parse(review.store.get('open-walnut-diff-review:s')!)).toEqual([{ id: 1, comment: 'new' }, { id: 2, comment: 'old' }])
    // One thing in two states: this app's stays in the list, the old list is kept whole beside it.
    const both = move({ 'walnut.attachments:draft:s': '[{"id":"b","n":1},{"id":"a"}]' }, { 'walnut.attachments:draft:s': '[{"id":"b","n":2}]' })
    expect(JSON.parse(both.store.get('walnut.attachments:draft:s')!)).toEqual([{ id: 'b', n: 2 }, { id: 'a' }])
    expect(both.asides).toEqual(['[{"id":"b","n":1},{"id":"a"}]'])
  })

  it('a list that is a draft has a time, so it is no longer joined: what the server carried to the old app and was sent here since stays out of the box', () => {
    const [mine, old] = ['[{"pageKey":"new"}]', '[{"pageKey":"sent"}]']
    const { store, asides } = move({ 'draft:ask-pages:s': old, [META]: at({ 'draft:ask-pages:s': 100 }) }, { 'draft:ask-pages:s': mine, [META]: at({ 'draft:ask-pages:s': 200 }) })
    expect([store.get('draft:ask-pages:s'), asides]).toEqual([mine, [old]])
  })

  it('a setting this app has stays its own; words are written before settings', () => {
    const { store, outcomes } = move({ 'open-walnut-theme': 'dark' }, { 'open-walnut-theme': 'light' })
    expect([store.get('open-walnut-theme'), outcomes['open-walnut-theme']]).toEqual(['light', 'setting'])
    expect(planLocal([['zoom', '1'], ['draft:s', 'x']], () => null).writes.map(([k]) => k)).toEqual(['draft:s', 'zoom'])
  })

  it('every key family the console keeps drafts under is known as words here', () => {
    expect(DRAFT_KEY_PREFIXES.every((p) => isDraft(`${p}x`))).toBe(true)
    expect(isWords(`${KEPT_ATTACHMENTS_PREFIX}draft:x`)).toBe(true)
  })

  it('the later of two file drafts is in place', () => {
    expect(laterRecord({ updatedAt: 1 }, { updatedAt: 2 })).toBe('old')
    expect(laterRecord({ updatedAt: 2 }, { updatedAt: 2 })).toBe('mine')
    expect(laterRecord('no time', 'no time')).toBe('mine')
  })
})

describe('the export WebKit wrote', () => {
  const e = readExport(FIXTURE)
  const lines = e.lines.map((l) => JSON.parse(l) as { at: string; kind: string; key: unknown; value: unknown; name: string; stores: unknown })
  const first = lines.filter((l) => l.at.startsWith('http://localhost:'))

  it('has every address of the console, and every key and value unchanged', () => {
    expect(lines.filter((l) => l.at.startsWith('http://127.0.0.1:')).map((l) => [l.key, l.value])).toEqual([LOCAL[0]])
    expect(new Map(first.filter((l) => l.kind === 'local').map((l) => [l.key, l.value]))).toEqual(new Map(LOCAL as Array<[string, string]>))
  })

  it('has every record of every database but the caches, files and bytes included', async () => {
    const kept = DATABASES.filter((d) => d.name !== 'walnut-history-cache')
    expect(new Set(first.filter((l) => l.kind === 'database').map((l) => l.name))).toEqual(new Set(kept.map((d) => d.name)))
    const want = new Map<string, string>()
    for (const d of kept) for (const [key, value] of d.records as Array<[unknown, unknown]>) want.set(`${d.name} ${line(await encode(key))}`, line(await encode(value)).replace('text/plain;charset=utf-8', 'text/plain')) // Bun names the charset; WebKit kept the type as given.
    expect(new Map(first.filter((l) => l.kind === 'record').map((l) => [`${l.name} ${line(l.key)}`, line(l.value)]))).toEqual(want)
    const { file, blob } = decode(first.find((l) => l.name === 'made-up-kept-files' && l.kind === 'record')!.value as Encoded) as { file: File; blob: Blob }
    expect([file.name, file.size, file.type]).toEqual(['\u56fe.png', 5000, 'image/png'])
    expect(await blob.text()).toBe('some words \u4e2d')
  })

  it('is plain ASCII, and refused when a byte changed or its end is missing', () => {
    const text = fs.readFileSync(FIXTURE, 'latin1')
    expect(/^[\n\x20-\x7e]*$/.test(text)).toBe(true)
    const file = path.join(folder(), 'x.jsonl')
    for (const broken of [text.replace('Please look', 'Please Look'), text.slice(0, text.lastIndexOf('{"end"')), text.slice(0, -40)]) {
      fs.writeFileSync(file, broken)
      expect(() => readExport(file)).toThrow()
    }
  })
})

it('every kind of value comes back as it was, and one it cannot hold is refused', async () => {
  const value = { u: undefined, n: [NaN, -0, Infinity], big: 12n, when: new Date(5), none: new Date(NaN), re: /x/gi, m: new Map([[{ a: 1 }, 'v']]), s: new Set(['\ud800']), dv: new DataView(Uint8Array.of(1, 2).buffer), ['__proto__x']: 1 }
  const text = line(await encode(value))
  expect(decode(JSON.parse(text) as Encoded)).toEqual(value)
  expect(line(await encode(decode(JSON.parse(text) as Encoded)))).toBe(text)
  const loop: Record<string, unknown> = {}
  loop.me = loop
  await expect(encode(loop)).rejects.toThrow('holds itself')
  await expect(encode(new Error('x'))).rejects.toThrow('cannot move')
})

it('a second version is one private file, however often it is written', () => {
  const dir = folder()
  const aside = { label: '/home/someone/\u6587.md', text: 'words \ud83d' }
  expect(asideKept(dir, aside)).toBe(false)
  keepAsides(dir, [aside, aside])
  keepAsides(dir, [aside, { ...aside, text: 'other words' }])
  expect(asideKept(dir, aside)).toBe(true)
  const files = fs.readdirSync(otherVersions(dir))
  expect(files).toHaveLength(2)
  expect(fs.statSync(path.join(otherVersions(dir), files[0]!)).mode & 0o777).toBe(0o600)
})

it.each([[0, 'written'], [5, 'written'], [4, 'nothing'], [3, 'old app open'], [1, 'failed']] as const)('the exporter ending with %i means: %s', async (code, result) => {
  const dir = folder()
  const tool = path.join(dir, 'tool')
  fs.writeFileSync(tool, `#!/bin/sh\necho "$@"\nexit ${code}\n`, { mode: 0o755 })
  expect(await exportOldStore(tool, dir, '/page.js')).toEqual({ result, report: `--page /page.js --out ${exportFile(dir)} --parent ${process.pid}` })
})

it('the record keeps what was moved, over a line cut short, and takes back only what is said to be lost', () => {
  const dir = folder()
  const [a, b, c] = ['a', 'b', 'c'].map((x) => versionOf(x)) as [string, string, string]
  const at1 = 'http://localhost:1'
  expect(readRecord(dir).moved.size).toBe(0)
  const r = readRecord(dir)
  addToRecord(dir, r, [`moved ${at1} batch-1 ${a}`, `moved ${at1} batch-1 ${b}`])
  fs.appendFileSync(path.join(dir, 'moved.log'), `moved ${at1} batch-1 ${c.slice(0, 63)}`)
  addToRecord(dir, r, [`moved http://localhost:2 batch-2 ${c}`, 'checked batch-1', `lost ${b}`])
  const again = readRecord(dir)
  expect(again.moved).toEqual(new Set([a, c]))
  expect([...again.pending]).toEqual([['batch-2', { origin: 'http://localhost:2', versions: [c] }]])
  expect(again).toEqual(r)
  expect(fs.statSync(path.join(dir, 'moved.log')).mode & 0o777).toBe(0o600)
})

describe('which entries of an export are new here', () => {
  const site = 'http://localhost:3456'
  const local = (key: string, value: string, where = site): string => JSON.stringify({ at: where, kind: 'local', key, value })
  const read = (...lines: string[]): Line[] => [...readEntries({ id: 'e', from: '', at: '', lines }).values()].flat()
  const having = (...lines: Line[]): ReturnType<typeof readRecord> => ({ moved: new Set(lines.flatMap((l) => [l.version, ...l.items, ...l.bare])), tried: new Set(), lost: new Set(), pending: new Map() })
  const keys = (lines: Line[]): unknown[] => lines.map((l) => l.key)

  it('a draft goes by its words and their time; its files and its base go by its time', () => {
    const box = (time: number, other = 1): Line[] => read(local('draft:a', 'words'), local('draft:a:base', 'A'), local('walnut.attachments:draft:a', '[{"id":"f"}]'), local('draft:b', 'x'), local(META, at({ 'draft:a': time, 'draft:b': 1, 'draft:c': other })))
    expect(keys(wanted(box(100), having(...box(100))))).toEqual([])
    expect(keys(wanted(box(100, 2), having(...box(100))))).toEqual([META])
    expect(keys(wanted(box(300), having(...box(100))))).toEqual(['draft:a', 'draft:a:base', 'walnut.attachments:draft:a', META])
  })

  describe('the files of a draft that was sent here', () => {
    const files = 'walnut.attachments:draft:a'
    /** The old app's box: its words, or none, and the time of them or of their removal. */
    const old = (words: string | null, time: number): Line[] => read(...(words === null ? [] : [local('draft:a', words)]), local(files, '[{"id":"f"}]'), local(META, at({ 'draft:a': time })))
    const before = having(...old('words', 100))
    const known = (all: Line[], sentAt: number): { fresh: unknown[]; asides: string[] } => {
      const r = { ...before, moved: new Set(before.moved) }
      const { versions, asides } = knownFiles(all, r, { 'draft:a': sentAt })
      for (const v of versions) r.moved.add(v)
      return { fresh: keys(notMoved([all], r)).filter((k) => k !== META), asides: asides.map((a) => a.text) }
    }

    it('stay sent when the old app took the removal from the server and kept them', () => {
      expect(known(old(null, 200), 200)).toEqual({ fresh: [], asides: [] })
      // Another browser wrote and sent in that box after that, and this app has not heard of it.
      expect(known(old(null, 900), 200)).toEqual({ fresh: [], asides: [] })
      // Not heard of there: as it was.
      expect(known(old('words', 100), 200)).toEqual({ fresh: [], asides: [] })
    })

    it('move again beside words written there later, and go to a file where the box here was written later still', () => {
      expect(known(old('new words', 300), 200)).toEqual({ fresh: ['draft:a', files], asides: [] })
      expect(known(old('new words', 300), 400)).toEqual({ fresh: ['draft:a'], asides: ['[{"id":"f"}]'] })
    })
  })

  it('words a power cut took back are known by the last export', () => {
    const [a, b] = [read(local('draft:a', 'one')), read(local('draft:b', 'two'), local('zoom', '1'))]
    const r = having(...a, ...b)
    expect(lostWords([a, b], r)).toEqual([])
    for (const l of b) { r.moved.delete(l.version); r.lost.add(l.version) }
    expect(lostWords([a, b], r)).toEqual([{ label: 'draft:b', text: 'two' }])
  })

  it('a list without times goes thing by thing, whatever number the console gave each', () => {
    const key = 'open-walnut-diff-review:s'
    const before = having(...read(local(key, '[{"id":1,"comment":"a"},{"id":2,"comment":"b"}]')))
    const [longer] = read(local(key, '[{"id":1,"comment":"a"},{"id":2,"comment":"b"},{"id":3,"comment":"c"}]'))
    expect(notMoved([[longer!]], before)).toEqual([longer])
    expect(JSON.parse((JSON.parse(lineToMove(longer!, before)) as { value: string }).value)).toEqual([{ id: 3, comment: 'c' }])
    // One of them taken out there: nothing new.
    expect(notMoved([read(local(key, '[{"id":1,"comment":"b"}]'))], before)).toEqual([])
  })

  it('the text of a file is the same text when the old app carried it from its stash to its database', async () => {
    const text = { host: null, path: '/a', text: 'typed \u6587', baseHash: 'x', updatedAt: 5 }
    const [stash] = read(local('walnut-file-draft-stash:local /a', JSON.stringify(text)))
    const record = async (v: object): Promise<Line> => read(line({ at: site, kind: 'record', name: 'walnut-file-drafts', store: 'drafts', key: 'local /a', value: await encode(v) }))[0]!
    expect((await record({ ...text, baseHash: 'y' })).version).toBe(stash!.version)
    expect((await record({ ...text, updatedAt: 6 })).version).not.toBe(stash!.version)
  })

  it('an entry of another site is never written, and is said by name', () => {
    const [l] = read(local('draft:a', 'words', 'https://example.com'))
    expect([wanted([l!], having()), nameOf(notMoved([[l!]], having())[0]!)]).toEqual([[], 'an entry of another site, at example.com'])
  })
})

describe('the words the server would take, before the console loads', () => {
  const [note, base] = ['draft:board-mark:t:m', 'draft:board-mark:t:m:base']
  const held = (words: Record<string, string>, times: Record<string, number>, origin = 'http://localhost:3456'): Held => ({ origin, words, times })
  const texts = (h: Held, server: ServerDrafts | null): string[] => wouldGo(h, server).map((a) => a.text)

  it('are those with a later entry there: other words, or a removal', () => {
    const h = held({ 'draft:a': 'mine', 'draft:b': 'theirs', 'draft:c': ' \n' }, { 'draft:a': 100, 'draft:b': 100, 'draft:c': 100 })
    expect(texts(h, { 'draft:a': { v: 'theirs', ts: 200 }, 'draft:b': { v: 'theirs', ts: 200 }, 'draft:c': { v: null, ts: 200 } })).toEqual(['mine'])
    expect(texts(h, { 'draft:a': { v: null, ts: 101 } })).toEqual(['mine'])
    for (const ts of [99, 100]) expect(texts(h, { 'draft:a': { v: null, ts } })).toEqual([])
    expect(texts(h, {})).toEqual([])
    // Words with no time are never taken: the console sends them up.
    expect(texts(held({ 'draft:a': 'mine' }, {}), { 'draft:a': { v: 'theirs', ts: 900 } })).toEqual([])
  })
  it('are a note as well whose base alone is replaced', () => {
    expect(texts(held({ [note]: 'my edit', [base]: 'A' }, { [note]: 300, [base]: 100 }), { [base]: { v: 'B', ts: 200 } })).toEqual(['my edit'])
  })
  it('are all that have a time when the server does not say', () => {
    expect(texts(held({ 'draft:a': 'one', 'draft:b': 'no time', [note]: 'my edit', [base]: 'A' }, { 'draft:a': 1, [note]: 1, [base]: 1 }), null)).toEqual(['one', 'my edit'])
  })

  const lines = (...names: string[]): Line[] => names.map((key) => ({ kind: 'local', key }) as Line)
  const setUp = (): { h: Host; dir: string; files(): string[] } => {
    const dir = folder()
    oweCheck(dir, 'http://localhost:3456', lines('draft:a', 'walnut.attachments:draft:a'))
    oweCheck(dir, 'http://localhost:3456', lines('draft:b'))
    oweCheck(dir, 'http://localhost:3457', lines('draft:a'))
    return { h: { dir, store: null, log: () => {} } as unknown as Host, dir, files: () => (fs.existsSync(otherVersions(dir)) ? fs.readdirSync(otherVersions(dir)).map((f) => fs.readFileSync(path.join(otherVersions(dir), f), 'utf8')).sort() : []) }
  }
  const both = [held({ 'draft:a': 'one', 'draft:b': 'two' }, { 'draft:a': 1, 'draft:b': 1 }), held({ 'draft:a': 'elsewhere' }, { 'draft:a': 1 }, 'http://localhost:3457')]

  it('are files, and the person is told; another port has its own server', async () => {
    const { h, dir, files } = setUp()
    expect(readMoveState(dir).unasked).toEqual({ 'http://localhost:3456': ['draft:a', 'draft:b'], 'http://localhost:3457': ['draft:a'] })
    expect(await askServer(h, both, 3456, async () => ({ 'draft:a': { v: null, ts: 2 } }))).toEqual([both[1]])
    expect(files()).toEqual(['one'])
    expect(readMoveState(dir)).toEqual({ unasked: { 'http://localhost:3457': ['draft:a'] } })
    const notice = toTell(h, null)!
    expect([notice.kind, notice.message]).toEqual(['other-versions', '1 unsent draft was kept as text files.'])
    notice.seen!()
    expect(toTell(h, null)).toBeNull()
  })
  it('are files also when the server does not say, told as copies', async () => {
    const { h, files } = setUp()
    await askServer(h, both, 3456, async () => null)
    expect(files()).toEqual(['one', 'two'])
    expect(toTell(h, null)).toMatchObject({ kind: 'copies', message: '2 unsent drafts were also copied to text files.' })
    keepAsides(h.dir, [{ label: 'draft:c', text: 'three' }])
    const notice = toTell(h, NOT_KEPT)!
    expect([notice.kind, notice.detail.includes('1 unsent draft was kept'), notice.detail.includes('2 unsent drafts were also copied')]).toEqual(['not-kept', true, true])
  })
  it('with no room for a file, the server is asked again at the next start', async () => {
    const { h, dir } = setUp()
    fs.writeFileSync(otherVersions(dir), 'in the way')
    await expect(askServer(h, both, 3456, async () => ({ 'draft:a': { v: null, ts: 2 } }))).rejects.toThrow()
    expect(Object.keys(readMoveState(dir).unasked!)).toHaveLength(2)
  })
})

it('a damaged export is known to be missing until another is there, whatever start looks', () => {
  const dir = folder()
  fs.writeFileSync(exportFile(dir), 'x')
  const said: string[] = []
  for (let i = 0; i < 2; i++) expect(lastExport(dir, (e) => { said.push(e) })).toEqual({ e: null, damaged: true })
  expect(said).toHaveLength(1)
  fs.copyFileSync(FIXTURE, exportFile(dir))
  expect(lastExport(dir, () => {})).toMatchObject({ damaged: false, e: { from: expect.any(String) } })
})

it('the old store is known to have changed by its database files, not by a look at it', () => {
  const store = path.join(folder(), 'store')
  expect(storeSign(store)).toBeNull()
  const place = path.join(store, 'WebsiteData/Default/x/x')
  for (const d of ['LocalStorage', 'IndexedDB/y', 'CacheStorage']) fs.mkdirSync(path.join(place, d), { recursive: true })
  expect(storeSign(store)).toBe('')
  fs.writeFileSync(path.join(place, 'LocalStorage/localstorage.sqlite3'), 'rows')
  const first = storeSign(store)
  expect(first).toContain('localstorage.sqlite3 4 ')
  for (const f of ['LocalStorage/localstorage.sqlite3-shm', 'CacheStorage/z']) fs.writeFileSync(path.join(place, f), 'x')
  expect(storeSign(store)).toBe(first)
  fs.writeFileSync(path.join(place, 'LocalStorage/localstorage.sqlite3-wal'), 'one more row')
  const second = storeSign(store)
  expect(second).not.toBe(first)
  fs.writeFileSync(path.join(place, 'IndexedDB/y/IndexedDB.sqlite3'), 'rows')
  expect(storeSign(store)).not.toBe(second)
})

it('what is left behind is named by kind and place, never by its words', () => {
  const name = (e: Record<string, unknown>): string => nameOf({ at: 'http://localhost:3456', kind: 'local', value: 'secret words', ...e } as Parameters<typeof nameOf>[0])
  expect(name({ key: 'draft:session:abc' })).toBe('unsent words (session:abc), at localhost:3456')
  expect(name({ key: 'open-walnut-diff-review:abc' })).toBe('review comments abc, at localhost:3456')
  expect(name({ key: 'open-walnut-theme' })).toBe('the setting open-walnut-theme, at localhost:3456')
  expect(name({ kind: 'record', name: 'walnut-file-drafts', key: 'local /a/b.md' })).toBe('unsaved text of the file local /a/b.md, at localhost:3456')
  expect(name({ kind: 'unreadable', what: 'an entry of made-up', why: 'secret words' })).toBe('an entry of made-up, at localhost:3456')
})
