/**
 * A home that becomes another's alias (a declared move, walnut-scope-core.ts) hands everything
 * the offline host keeps under it to the Walnut's home: offline-host-core.ts foldHome. 2026-11-30:
 * foldHome moved only the host copy, and a record journaled under the new home before its declared
 * move reached the daemon sat in a file no drain names (the leader's drain names the first home),
 * so it was never replayed; after a restart the boot load could not even name its Walnut.
 *
 * Two parts:
 *   - the fold itself, on real files: a record written under `from` is drained from `to` exactly
 *     once (a record `to` holds under the same op id stays once), across a second fold, a restart,
 *     and a crash between writing `to` and acking `from`;
 *   - the ratchet: every map the offline host and its journal store keep (read from the source)
 *     is listed in OFFLINE_HOST_STATE / JOURNAL_STORE_STATE, and each listed as folded is named
 *     in its foldHome, so a new per-home state cannot be left behind by a fold.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createWalnutScope } from '../../src/providers/walnut-scope-core.js'
import { createOfflineHost, OFFLINE_HOST_STATE } from '../../src/providers/offline-host-core.js'
import { createJournalMigration, JOURNAL_STORE_STATE, JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'
import { cleanupJournalDirs, journalHost, journalStore, journalTmpDir, jslice, keyOf as pathKey } from '../helpers/offline-journal-harness.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const W = 'a'.repeat(32)
const HOME_A = '/fixture/marina-home'
const HOME_B = '/fixture/new-box/marina-home'
const SID = 'cccccccc-3333-4333-8333-333333333333'
const SID_STARTED = 'dddddddd-4444-4444-8444-444444444444'

afterEach(() => cleanupJournalDirs())

/** A daemon's journal and offline host over `jdir`, keyed by a walnut scope (the daemon's wiring). */
function daemonAt(jdir: string, scope: ReturnType<typeof createWalnutScope>, clock: { now: number }) {
  const journal = journalStore(jdir, clock, { keyOf: scope.keyOf, pathKeyOf: pathKey, canonicalHome: scope.canonical })
  const made = journalHost(jdir, clock, { journal: { keyOf: scope.keyOf } })
  const host = createOfflineHost({ ...made.deps, journal, keyOf: scope.keyOf, canonical: scope.canonical })
  return { journal, host }
}

function fixture() {
  const jdir = journalTmpDir('home-fold-')
  const aliasFile = path.join(jdir, '..', `homes-${path.basename(jdir)}.json`)
  const scope = createWalnutScope({ path, fs, keyOf: pathKey, aliasFile: () => aliasFile, now: () => 1_000 })
  const clock = { now: Date.parse('2026-11-30T10:00:00Z') }
  return { jdir, scope, clock }
}

/** The declared move that makes HOME_B an alias of HOME_A (the Walnut's record is under HOME_A). */
function declare(scope: ReturnType<typeof createWalnutScope>): void {
  expect(scope.declareMove({ home: HOME_B, movedFrom: HOME_A, walnutId: W, recordIdOf: (h) => (h === HOME_A ? W : null) })).toMatchObject({ moved: true, aliased: true })
}

/** Every record the leader's drain of `home` hands out, until none is left. */
function drainAll(host: ReturnType<typeof createOfflineHost>, home: string) {
  return host.drain(home, JOURNAL_V2_DRAINS).records as unknown as Array<{ seq: number; opId: string; kind: string; effort?: string }>
}

describe('foldHome: what was journaled under the new home before its declared move is the Walnut\'s', () => {
  it('a record written under `from` is drained from `to` exactly once, in order, its op id kept', () => {
    const { jdir, scope, clock } = fixture()
    const d = daemonAt(jdir, scope, clock)
    d.host.configure(jslice({ home: HOME_A }))
    // The Walnut's own record under its first home, and one the new home wrote with the same op id.
    expect(d.journal.append(HOME_A, { kind: 'settings', sid: SID, effort: 'low' }, { opId: 'op-shared00' })).toMatchObject({ ok: true })
    expect(d.journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'high' }, { opId: 'op-fromb001' })).toMatchObject({ ok: true })
    expect(d.journal.append(HOME_B, { kind: 'stop', sid: SID, stopRequestId: 'st-1', requestedAt: '2026-11-30T10:00:00Z' }, { opId: 'op-fromb002' })).toMatchObject({ ok: true })
    expect(d.journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'max' }, { opId: 'op-shared00' })).toMatchObject({ ok: true })
    declare(scope)
    expect(d.host.foldHome(HOME_B, HOME_A)).toMatchObject({ moved: 2, skipped: 1 })
    // A second fold (every connect declares the move again) changes nothing.
    expect(d.host.foldHome(HOME_B, HOME_A)).toMatchObject({ moved: 0, skipped: 0 })
    const drained = drainAll(d.host, scope.canonical(HOME_B))
    expect(drained.map((r) => r.opId)).toEqual(['op-shared00', 'op-fromb001', 'op-fromb002'])
    expect(drained.map((r) => r.effort ?? r.kind)).toEqual(['low', 'high', 'stop'])
    // `from`'s own file is acked and set aside: no journal on disk names no Walnut.
    expect(fs.readdirSync(jdir).filter((n) => /^journal-.*\.(ndjson|state\.json)$/.test(n)).sort()).toEqual([`journal-${pathKey(HOME_A)}.ndjson`, `journal-${pathKey(HOME_A)}.state.json`])
    const aside = fs.readFileSync(path.join(jdir, `journal-${pathKey(HOME_B)}.ndjson.folded`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(aside.at(-1)).toMatchObject({ ack: [1, 2, 3] })

    // A restart: the records are the Walnut's, once, and nothing is folded again.
    d.journal.close()
    const again = daemonAt(jdir, scope, clock)
    createJournalMigration({ path, journal: again.journal, dir: jdir, legacyDirs: [], log: () => {} }).boot()
    expect(drainAll(again.host, HOME_A).map((r) => r.opId)).toEqual(['op-shared00', 'op-fromb001', 'op-fromb002'])
  })

  it('a crash after `to` took the records and before `from` acked them: the boot fold never brings back what the leader acked', () => {
    const { jdir, scope, clock } = fixture()
    const d = daemonAt(jdir, scope, clock)
    d.host.configure(jslice({ home: HOME_A }))
    expect(d.journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'high' }, { opId: 'op-fromb001' })).toMatchObject({ ok: true })
    const bFiles = [`journal-${pathKey(HOME_B)}.ndjson`, `journal-${pathKey(HOME_B)}.state.json`]
    const before = bFiles.map((n) => (fs.existsSync(path.join(jdir, n)) ? fs.readFileSync(path.join(jdir, n)) : null))
    expect(before[0], 'from\'s journal is on disk').not.toBeNull()
    declare(scope)
    expect(d.host.foldHome(HOME_B, HOME_A)).toMatchObject({ moved: 1 })
    // The crash: `from`'s files as they were before its ack and set-aside.
    bFiles.forEach((n, i) => {
      fs.rmSync(path.join(jdir, `${n}.folded`), { force: true })
      const was = before[i]
      if (was) fs.writeFileSync(path.join(jdir, n), was)
    })
    // The leader drained and acked the folded record meanwhile.
    const drained = drainAll(d.host, HOME_A)
    expect(drained.map((r) => r.opId)).toEqual(['op-fromb001'])
    expect(d.host.ack(HOME_A, { seqs: drained.map((r) => r.seq) })).toMatchObject({ remaining: 0 })
    d.journal.close()
    // The restart's boot fold finishes `from`'s file and replays nothing twice.
    const again = daemonAt(jdir, scope, clock)
    createJournalMigration({ path, journal: again.journal, dir: jdir, legacyDirs: [], log: () => {} }).boot()
    expect(drainAll(again.host, HOME_A)).toEqual([])
    expect(fs.existsSync(path.join(jdir, bFiles[0]!)), 'from\'s file is set aside by the boot fold').toBe(false)
  })

  it('a record left under `from` by a fold that never ran is folded at the next boot', () => {
    const { jdir, scope, clock } = fixture()
    const d = daemonAt(jdir, scope, clock)
    d.host.configure(jslice({ home: HOME_A }))
    expect(d.journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'high' }, { opId: 'op-fromb001' })).toMatchObject({ ok: true })
    // The alias is kept, the daemon stops before its fold.
    declare(scope)
    d.journal.close()
    const again = daemonAt(jdir, scope, clock)
    createJournalMigration({ path, journal: again.journal, dir: jdir, legacyDirs: [], log: () => {} }).boot()
    expect(drainAll(again.host, HOME_A).map((r) => r.opId)).toEqual(['op-fromb001'])
  })

  it('a session started here for `from` and acked (known only to the overlay) is the Walnut\'s', () => {
    const { jdir, scope, clock } = fixture()
    const d = daemonAt(jdir, scope, clock)
    d.host.configure(jslice({ home: HOME_A }))
    d.host.configure(jslice({ home: HOME_B, hash: 'b', sessions: [] }))
    expect(d.journal.append(HOME_B, { kind: 'session', sid: SID_STARTED, taskId: 'mtaskccc-0003', title: 'Started here' })).toMatchObject({ ok: true })
    expect(d.host.knowsSession(HOME_B, SID_STARTED)).toBe(true)
    const drained = drainAll(d.host, HOME_B)
    d.host.ack(HOME_B, { seqs: drained.map((r) => r.seq) })
    declare(scope)
    d.host.foldHome(HOME_B, HOME_A)
    expect(d.host.ownerOf(SID_STARTED)).toBe(HOME_A)
    expect(d.host.knowsSession(HOME_A, SID_STARTED)).toBe(true)
  })
})

/** The maps a factory keeps at its top level (two-space indent), read from its source. */
function factoryMaps(file: string, start: string, end: string): string[] {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
  const from = src.indexOf(start)
  const to = src.indexOf(end, from)
  expect(from, `${start} in ${file}`).toBeGreaterThan(-1)
  expect(to, `${end} in ${file}`).toBeGreaterThan(from)
  const body = src.slice(from, to)
  return [...body.matchAll(/^ {2}(?:const|let) (\w+)(?::[^=\n]+)? = new (?:Map|Set|WeakMap)\b/gm)].map((m) => m[1]!)
}

/** The body of a factory's `function foldHome`, up to the next function at its level. */
function foldBody(file: string): string {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
  const at = src.indexOf('\n  function foldHome(')
  expect(at, `foldHome in ${file}`).toBeGreaterThan(-1)
  const next = src.indexOf('\n  function ', at + 10)
  return src.slice(at, next)
}

describe('ratchet: every per-home state says what a home fold does with it', () => {
  const RULE = 'A map the offline host or its journal store keeps must be listed in OFFLINE_HOST_STATE (offline-host-core.ts) or JOURNAL_STORE_STATE (offline-journal-core.ts): folded by foldHome when it is keyed by a home, else why it stays.'

  it('the offline host: each map is listed, and each folded one is named in foldHome', () => {
    const maps = factoryMaps('src/providers/offline-host-core.ts', 'export function createOfflineHostCore(', '\nexport function createOfflineHost(')
    expect(maps.length).toBeGreaterThan(10)
    // The journal store is the host's per-home state too (`const journal = deps.journal!`).
    expect([...maps, 'journal'].sort(), RULE).toEqual(Object.keys(OFFLINE_HOST_STATE).sort())
    const body = foldBody('src/providers/offline-host-core.ts')
    for (const [name, what] of Object.entries(OFFLINE_HOST_STATE)) {
      if ('fold' in what) expect(body, `${name} is folded: foldHome must name it. ${RULE}`).toMatch(new RegExp(`\\b${name}\\b`))
    }
  })

  it('the journal store: each map is listed, and its journals are folded', () => {
    const maps = factoryMaps('src/providers/offline-journal-core.ts', 'export function createOfflineJournal(', '\nexport type OfflineJournal ')
    expect(maps.sort(), RULE).toEqual(Object.keys(JOURNAL_STORE_STATE).sort())
    const body = foldBody('src/providers/offline-journal-core.ts')
    for (const [name, what] of Object.entries(JOURNAL_STORE_STATE)) {
      if ('fold' in what) expect(body, `${name} is folded: foldHome must name it. ${RULE}`).toMatch(new RegExp(`\\b${name}\\b`))
    }
  })

  it('the daemon folds the offline host when a declared move makes an alias, and its journal store knows each home\'s own key', () => {
    const daemon = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-standalone.ts'), 'utf8')
    expect(daemon).toContain('offlineHost.foldHome(from, to)')
    expect(daemon).toContain('pathKeyOf: walnutScope.pathKeyOf')
    const hostJournal = fs.readFileSync(path.join(ROOT, 'src/providers/host-journal-core.ts'), 'utf8')
    expect(hostJournal).toContain('canonicalHome: deps.canonical')
  })
})
