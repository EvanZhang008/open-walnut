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
 *   - the ratchet: every map the daemon, the offline host and its journal store keep (read from
 *     the source) is listed in DAEMON_HOME_FOLD_STATE / OFFLINE_HOST_STATE / JOURNAL_STORE_STATE,
 *     and the code (comments left out) of the fold handles each listed as folded, so a new
 *     per-home state cannot be left behind by a fold.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createWalnutScope } from '../../src/providers/walnut-scope-core.js'
import { createOfflineHost, OFFLINE_HOST_STATE } from '../../src/providers/offline-host-core.js'
import { createJournalMigration, JOURNAL_STORE_STATE, JOURNAL_V2_DRAINS } from '../../src/providers/offline-journal-core.js'
import { DAEMON_HOME_FOLD_STATE } from '../../src/providers/daemon-home-fold.js'
import { cleanupJournalDirs, journalHost, journalStore, journalTmpDir, jslice, keyOf as pathKey, SID_A, SID_B, TASK_B } from '../helpers/offline-journal-harness.js'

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
  it('a record written under `from` is drained from `to` exactly once, in order, its op id kept; per op id the highest rev stays', () => {
    const { jdir, scope, clock } = fixture()
    const d = daemonAt(jdir, scope, clock)
    d.host.configure(jslice({ home: HOME_A }))
    // The Walnut's own records under its first home; the new home wrote two of the same op ids, one at a higher rev, one at a lower.
    expect(d.journal.append(HOME_A, { kind: 'settings', sid: SID, effort: 'low' }, { opId: 'op-keepa001', rev: 2 })).toMatchObject({ ok: true })
    expect(d.journal.append(HOME_A, { kind: 'settings', sid: SID, effort: 'medium' }, { opId: 'op-shared00' })).toMatchObject({ ok: true })
    expect(d.journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'high' }, { opId: 'op-fromb001' })).toMatchObject({ ok: true })
    expect(d.journal.append(HOME_B, { kind: 'stop', sid: SID, stopRequestId: 'st-1', requestedAt: '2026-11-30T10:00:00Z' }, { opId: 'op-fromb002' })).toMatchObject({ ok: true })
    expect(d.journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'max' }, { opId: 'op-shared00', rev: 2 })).toMatchObject({ ok: true })
    expect(d.journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'xhigh' }, { opId: 'op-keepa001' })).toMatchObject({ ok: true })
    declare(scope)
    expect(d.host.foldHome(HOME_B, HOME_A)).toMatchObject({ moved: 3, skipped: 1 })
    // A second fold (every connect declares the move again) changes nothing.
    expect(d.host.foldHome(HOME_B, HOME_A)).toMatchObject({ moved: 0, skipped: 0 })
    const drained = drainAll(d.host, scope.canonical(HOME_B))
    expect(drained.map((r) => r.opId)).toEqual(['op-keepa001', 'op-fromb001', 'op-fromb002', 'op-shared00'])
    expect(drained.map((r) => r.effort ?? r.kind)).toEqual(['low', 'high', 'stop', 'max'])
    // `from`'s own file is acked and set aside: no journal on disk names no Walnut.
    expect(fs.readdirSync(jdir).filter((n) => /^journal-.*\.(ndjson|state\.json)$/.test(n)).sort()).toEqual([`journal-${pathKey(HOME_A)}.ndjson`, `journal-${pathKey(HOME_A)}.state.json`])
    const aside = fs.readFileSync(path.join(jdir, `journal-${pathKey(HOME_B)}.ndjson.folded`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(aside.at(-1)).toMatchObject({ ack: [1, 2, 3, 4] })

    // A restart: the records are the Walnut's, once, and nothing is folded again.
    d.journal.close()
    const again = daemonAt(jdir, scope, clock)
    createJournalMigration({ path, journal: again.journal, dir: jdir, legacyDirs: [], log: () => {} }).boot()
    expect(drainAll(again.host, HOME_A).map((r) => r.opId)).toEqual(['op-keepa001', 'op-fromb001', 'op-fromb002', 'op-shared00'])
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

  it('a call naming `from` after the fold reads the Walnut\'s one view: a settle made through it is never written back', () => {
    const { jdir, scope, clock } = fixture()
    const d = daemonAt(jdir, scope, clock)
    d.host.configure(jslice({ home: HOME_A }))
    // `from` wrote before the move reached the daemon, so it has a view of its own.
    expect(d.journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'high' }, { opId: 'op-fromb001' })).toMatchObject({ ok: true })
    d.journal.state(HOME_A).rows['rq-abc123'] = { id: 'rq-abc123', status: 'pending', toSessionId: SID }
    d.journal.persist(HOME_A)
    declare(scope)
    expect(d.host.foldHome(HOME_B, HOME_A)).toMatchObject({ moved: 1 })
    // A reply in flight across the fold settles its row under the name it started with.
    const viaB = d.journal.state(HOME_B)
    expect(viaB).toBe(d.journal.state(HOME_A))
    expect(d.journal.homes()).toEqual([HOME_A])
    expect(d.journal.records(HOME_B).map((r) => r.opId)).toEqual(['op-fromb001'])
    ;(viaB.rows['rq-abc123'] as { status: string }).status = 'replied'
    d.journal.persist(HOME_B)
    d.journal.persist(HOME_A)
    const st = JSON.parse(fs.readFileSync(path.join(jdir, `journal-${pathKey(HOME_A)}.state.json`), 'utf8')) as { rows: Record<string, { status: string }> }
    expect(st.rows['rq-abc123']!.status).toBe('replied')
    // A write under `from` lands in the Walnut's one journal too.
    expect(d.journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'low' }, { opId: 'op-late0001' })).toMatchObject({ ok: true })
    expect(drainAll(d.host, HOME_A).map((r) => r.opId)).toEqual(['op-fromb001', 'op-late0001'])
  })

  it('a state write that fails: `from` stays unacked, `to`\'s next write saves the folded ids, and the sweep finishes the fold once', () => {
    const { jdir, scope, clock } = fixture()
    const broken = { writes: 0 }
    const aState = `journal-${pathKey(HOME_A)}.state.json`
    const failing = {
      ...fs,
      openSync: ((p: fs.PathLike, ...rest: unknown[]) => {
        if (broken.writes > 0 && String(p).includes(aState) && broken.writes--) throw Object.assign(new Error('EIO: disk refused the write'), { code: 'EIO' })
        return (fs.openSync as (...a: unknown[]) => number)(p, ...rest)
      }) as typeof fs.openSync,
    } as typeof fs
    const journal = journalStore(jdir, clock, { fs: failing, keyOf: scope.keyOf, pathKeyOf: pathKey, canonicalHome: scope.canonical })
    const made = journalHost(jdir, clock, { journal: { keyOf: scope.keyOf } })
    const host = createOfflineHost({ ...made.deps, journal, keyOf: scope.keyOf, canonical: scope.canonical })
    host.configure(jslice({ home: HOME_A }))
    expect(journal.append(HOME_A, { kind: 'settings', sid: SID, effort: 'low' }, { opId: 'op-owna0001' })).toMatchObject({ ok: true })
    expect(journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'high' }, { opId: 'op-fromb001' })).toMatchObject({ ok: true })
    declare(scope)
    const foldedOnDisk = () => (fs.existsSync(path.join(jdir, aState)) ? (JSON.parse(fs.readFileSync(path.join(jdir, aState), 'utf8')) as { foldedIn?: string[] }).foldedIn ?? [] : [])
    broken.writes = 1
    expect(host.foldHome(HOME_B, HOME_A).error).toBeTruthy()
    expect(fs.existsSync(path.join(jdir, `journal-${pathKey(HOME_B)}.ndjson`)), 'from is not acked or set aside').toBe(true)
    expect(foldedOnDisk()).toEqual([])
    // The record is in `to` and drains; the drain's state write saves the folded ids before any ack.
    const drained = drainAll(host, HOME_A)
    expect(drained.map((r) => r.opId)).toEqual(['op-owna0001', 'op-fromb001'])
    expect(foldedOnDisk()).toEqual(['op-fromb001'])
    expect(host.ack(HOME_A, { seqs: drained.map((r) => r.seq) })).toMatchObject({ remaining: 0 })
    // The minute sweep finishes the fold: nothing comes back, and a sweep with nothing to do counts nothing.
    expect(journal.foldAliased()).toEqual({ files: 1, moved: 0 })
    expect(journal.foldAliased()).toEqual({ files: 0, moved: 0 })
    expect(drainAll(host, HOME_A)).toEqual([])
    expect(fs.existsSync(path.join(jdir, `journal-${pathKey(HOME_B)}.ndjson.folded`))).toBe(true)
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

/** Source with its comments removed: a name a comment mentions is not code that handles it. */
function code(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1')
}

/**
 * The containers a scope keeps at one indent (two spaces: a factory's top level; none: a module's),
 * read from its source: a Map, Set or WeakMap, an object or array literal, or a map declared empty
 * for later. Upper-case names are constants.
 */
function stateOf(body: string, indent: string): string[] {
  const decl = new RegExp(`^${indent}(?:const|let) (\\w+)(?::[^=\\n]+)? = (?:new (?:Map|Set|WeakMap)\\b|\\{\\}|\\[\\])`, 'gm')
  const later = new RegExp(`^${indent}let (\\w+): (?:Map|Set|WeakMap|Record)<[^=\\n]*(?:= (?:null|undefined))?$`, 'gm')
  const names = [...body.matchAll(decl), ...body.matchAll(later)].map((m) => m[1]!)
  return [...new Set(names)].filter((n) => !/^[A-Z0-9_]+$/.test(n))
}

function slice(file: string, start: string, end: string): string {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8')
  const from = src.indexOf(start)
  const to = src.indexOf(end, from + start.length)
  expect(from, `${start} in ${file}`).toBeGreaterThan(-1)
  expect(to, `${end} in ${file}`).toBeGreaterThan(from)
  return src.slice(from, to)
}

/** The code (no comments) of the function `name` at `indent`, up to the next function at that level. */
function fnCode(file: string, name: string, indent: string): string {
  return code(slice(file, `\n${indent}function ${name}(`, `\n${indent}function `))
}

describe('a same-host message handed over across a fold is delivered once', () => {
  const MID = 'qm-host-call7'
  const PAYLOAD = { name: 'task_send', args: { to: TASK_B, text: 'hi', messageId: MID } }
  const PEER = { kind: 'send', online: true, fromSessionId: SID_A, toSessionId: SID_B, toTaskId: TASK_B, text: '<walnut-message kind="peer-note">hi</walnut-message>', dupText: 'hi', messageId: MID, opId: 'op-online-1' }

  /** The hand-off opened under `from` (the gateway's `ended` callback keeps that name), then the fold. */
  function handedOverThenFolded(deliver: (sid: string) => Promise<{ ok: true }>) {
    const { jdir, scope, clock } = fixture()
    const journal = journalStore(jdir, clock, { keyOf: scope.keyOf, pathKeyOf: pathKey, canonicalHome: scope.canonical })
    const made = journalHost(jdir, clock, { journal: { keyOf: scope.keyOf } })
    const host = createOfflineHost({ ...made.deps, journal, keyOf: scope.keyOf, canonical: scope.canonical, pendingPrompt: () => null, deliver: async (sid: string) => deliver(sid) })
    host.configure(jslice({ home: HOME_A }))
    host.configure(jslice({ home: HOME_B, hash: 'b' }))
    expect(host.openOnline(HOME_B, { ...PAYLOAD })).toBe(true)
    declare(scope)
    host.foldHome(HOME_B, HOME_A)
    return host
  }

  it('the hand-off ends under `from` first: it is relayed to the leader, and the follower\'s later write is refused', async () => {
    const here: string[] = []
    const host = handedOverThenFolded(async (sid) => { here.push(sid); return { ok: true } })
    // null: the gateway relays the message to the leader (its one delivery).
    expect(await host.endOnline(HOME_B, { ...PAYLOAD })).toBeNull()
    const late = await host.handleFollowerPeer(HOME_A, { ...PEER })
    expect(late.ok && (late.result as { delivered?: unknown }).delivered === true, JSON.stringify(late)).toBe(false)
    expect(here).toEqual([])
  })

  it('the follower writes it first: the hand-off\'s end under `from` waits for that write and answers from it, never relaying', async () => {
    const here: string[] = []
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => { release = r })
    const host = handedOverThenFolded(async (sid) => { here.push(sid); await gate; return { ok: true } })
    const writing = host.handleFollowerPeer(HOME_A, { ...PEER })
    await new Promise((r) => setTimeout(r, 0))
    const ended = host.endOnline(HOME_B, { ...PAYLOAD })
    release()
    expect(await writing).toMatchObject({ ok: true })
    const answer = await ended
    expect(answer, 'answered from the write here: the gateway relays nothing').not.toBeNull()
    expect(answer).toMatchObject({ ok: true })
    expect(here).toEqual([SID_B])
  })
})

describe('the sweep\'s fold: a copy refused as contested is left as it is, and a failing fold backs off', () => {
  const HOME_C = '/fixture/third-box/marina-home'

  it('a contested copy\'s journal is never folded into the Walnut\'s, and it is told once', () => {
    const { jdir, scope, clock } = fixture()
    const logs: Array<{ level: string; msg: string }> = []
    const journal = journalStore(jdir, clock, { keyOf: scope.keyOf, pathKeyOf: pathKey, canonicalHome: scope.canonical, refusedCopy: scope.refusedCopy, log: (level, msg) => { logs.push({ level, msg }) } })
    const made = journalHost(jdir, clock, { journal: { keyOf: scope.keyOf } })
    const host = createOfflineHost({ ...made.deps, journal, keyOf: scope.keyOf, canonical: scope.canonical })
    host.configure(jslice({ home: HOME_A }))
    expect(journal.append(HOME_C, { kind: 'settings', sid: SID, effort: 'high' }, { opId: 'op-copyc001' })).toMatchObject({ ok: true })
    declare(scope)
    // A second copy declares the same former home while the Walnut is at HOME_B now: refused for good.
    expect(scope.declareMove({ home: HOME_C, movedFrom: HOME_A, walnutId: W, recordIdOf: (h) => (h === HOME_A ? W : null) })).toEqual({ moved: false, why: 'contested' })
    expect(scope.refusedCopy(HOME_C)).toBe(true)
    expect(scope.refusedCopy(HOME_B)).toBe(false)
    expect(journal.foldAliased()).toEqual({ files: 0, moved: 0 })
    expect(journal.foldAliased()).toEqual({ files: 0, moved: 0 })
    expect(drainAll(host, HOME_A)).toEqual([])
    expect(fs.existsSync(path.join(jdir, `journal-${pathKey(HOME_C)}.ndjson`))).toBe(true)
    expect(logs.filter((l) => /refused as contested/.test(l.msg))).toHaveLength(1)
  })

  it('a fold that keeps failing waits longer each time and logs its error once', () => {
    const { jdir, scope, clock } = fixture()
    const broken = { on: true }
    const aState = `journal-${pathKey(HOME_A)}.state.json`
    const failing = {
      ...fs,
      openSync: ((p: fs.PathLike, ...rest: unknown[]) => {
        if (broken.on && String(p).includes(aState)) throw Object.assign(new Error('EIO: disk refused the write'), { code: 'EIO' })
        return (fs.openSync as (...a: unknown[]) => number)(p, ...rest)
      }) as typeof fs.openSync,
    } as typeof fs
    const errors: string[] = []
    const journal = journalStore(jdir, clock, { fs: failing, keyOf: scope.keyOf, pathKeyOf: pathKey, canonicalHome: scope.canonical, log: (level, msg) => { if (level === 'error' && /not folded/.test(msg)) errors.push(msg) } })
    expect(journal.append(HOME_B, { kind: 'settings', sid: SID, effort: 'high' }, { opId: 'op-fromb001' })).toMatchObject({ ok: true })
    declare(scope)
    journal.close()
    // The daemon restarted: only the sweep folds now.
    const again = journalStore(jdir, clock, { fs: failing, keyOf: scope.keyOf, pathKeyOf: pathKey, canonicalHome: scope.canonical, log: (level, msg) => { if (level === 'error' && /not folded/.test(msg)) errors.push(msg) } })
    expect(again.foldAliased()).toEqual({ files: 0, moved: 0 })
    expect(errors).toHaveLength(1)
    // Within the wait nothing is tried; after it, the same failure is not logged again.
    clock.now += 30_000
    again.foldAliased()
    clock.now += 60_000
    again.foldAliased()
    clock.now += 3 * 60_000
    again.foldAliased()
    expect(errors).toHaveLength(1)
    broken.on = false
    clock.now += 60 * 60_000
    // The failed try had put the record in `to` already: this one finds it there, acks `from` and sets it aside.
    expect(again.foldAliased()).toEqual({ files: 1, moved: 0 })
    expect(again.records(HOME_A).map((r) => r.opId)).toEqual(['op-fromb001'])
    expect(again.foldAliased()).toEqual({ files: 0, moved: 0 })
  })
})

describe('ratchet: every per-home state says what a home fold does with it', () => {
  const RULE = 'A map the daemon, the offline host or its journal store keeps must be listed in DAEMON_HOME_FOLD_STATE (daemon-home-fold.ts), OFFLINE_HOST_STATE (offline-host-core.ts) or JOURNAL_STORE_STATE (offline-journal-core.ts): folded when it is keyed by a home, else why it stays.'
  const named = (body: string, name: string) => new RegExp(`\\b${name}\\b`).test(body)

  it('the offline host: each map is listed, and the code of foldHome handles each folded one', () => {
    const maps = stateOf(slice('src/providers/offline-host-core.ts', 'export function createOfflineHostCore(', '\nexport function createOfflineHost('), '  ')
    expect(maps.length).toBeGreaterThan(10)
    // The journal store is the host's per-home state too (`const journal = deps.journal!`).
    expect([...maps, 'journal'].sort(), RULE).toEqual(Object.keys(OFFLINE_HOST_STATE).sort())
    const body = fnCode('src/providers/offline-host-core.ts', 'foldHome', '  ')
    for (const [name, what] of Object.entries(OFFLINE_HOST_STATE)) {
      if ('fold' in what) expect(named(body, name), `${name} is folded: the code of foldHome must handle it. ${RULE}`).toBe(true)
    }
  })

  it('the journal store: each map is listed, and the code of foldHome handles its journals', () => {
    const maps = stateOf(slice('src/providers/offline-journal-core.ts', 'export function createOfflineJournal(', '\nexport type OfflineJournal '), '  ')
    expect(maps.sort(), RULE).toEqual(Object.keys(JOURNAL_STORE_STATE).sort())
    const body = fnCode('src/providers/offline-journal-core.ts', 'foldHome', '  ')
    for (const [name, what] of Object.entries(JOURNAL_STORE_STATE)) {
      if ('fold' in what) expect(named(body, name), `${name} is folded: the code of foldHome must handle it. ${RULE}`).toBe(true)
    }
  })

  it('the daemon: each module map is listed, and foldAliasedHome (or a fold it calls) handles each folded one', () => {
    const daemon = 'src/providers/daemon-standalone.ts'
    const maps = stateOf(fs.readFileSync(path.join(ROOT, daemon), 'utf8'), '')
    expect(maps.length).toBeGreaterThan(15)
    expect(maps.sort(), RULE).toEqual(Object.keys(DAEMON_HOME_FOLD_STATE).sort())
    const fold = fnCode(daemon, 'foldAliasedHome', '')
    const calls = ['foldTriggerScope', 'foldHooks', 'foldBridgeLink'].filter((f) => named(fold, f))
    expect(calls, 'foldAliasedHome calls its folds').toEqual(['foldTriggerScope', 'foldHooks', 'foldBridgeLink'])
    const body = [fold, ...calls.map((f) => fnCode(daemon, f, ''))].join('\n')
    for (const [name, what] of Object.entries(DAEMON_HOME_FOLD_STATE)) {
      if ('fold' in what) expect(named(body, name), `${name} is folded: foldAliasedHome must handle it. ${RULE}`).toBe(true)
    }
    expect(fold).toContain('offlineHost.foldHome(from, to)')
  })

  it('the journal store knows each home\'s own key, and the sweep finishes a fold cut short', () => {
    const daemon = fs.readFileSync(path.join(ROOT, 'src/providers/daemon-standalone.ts'), 'utf8')
    expect(daemon).toContain('pathKeyOf: walnutScope.pathKeyOf')
    const hostJournal = code(fs.readFileSync(path.join(ROOT, 'src/providers/host-journal-core.ts'), 'utf8'))
    expect(hostJournal).toContain('canonicalHome: deps.canonical')
    expect(hostJournal).toContain('store.foldAliased(names)')
  })
})
