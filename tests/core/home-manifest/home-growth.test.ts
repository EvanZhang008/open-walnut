/**
 * Guard: every store under the data home says what stops it from growing for ever. The manifest
 * (src/core/home-manifest/) lists the stores, and its source ratchet fails on a place no entry
 * names; this one fails on an entry that has no growth statement (growth/types.ts says which to
 * write), on a statement about a store that is gone, and on a limit that was removed from the code.
 *
 * What it cannot see: whether a limit is big or small, and whether the code that uses it still
 * runs. It proves only that the limit is there and is used.
 */
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { homeEntries } from '../../../src/core/home-manifest/index.js'
import { loadSources, type SourceSet } from '../../helpers/source-files.js'
import { CACHE_LEDGERS } from './growth/cache-ledgers.js'
import { clockFault, growthFaults, openListFaults, pointerFault, type EntryLike, type SourceLike } from './growth/check.js'
import { COPIES_AND_SCRATCH } from './growth/copies-and-scratch.js'
import { CORE_STORES } from './growth/core-stores.js'
import { LOCAL_AND_NESTED } from './growth/local-and-nested.js'
import { MACHINE_STORES } from './growth/machine-stores.js'
import { capped, fixed, kept, open, type GrowthTable } from './growth/types.js'

/**
 * Stores that grow today with no limit. This list only shrinks: a store that gets a limit leaves
 * it, and no store joins it. Each line of the tables says what writes the store and how it grows.
 */
const OPEN: readonly string[] = [
  'sessions-dir', 'session-queue', 'session-audit', 'user-asks', 'source-task-claims', 'op-calls', 'kept-asks',
  'credential-originals', 'org-reflection', 'human-inbox', 'artifacts', 'cron-jobs', 'cron-state', 'cron-audit',
  'routine-state', 'triggers', 'router', 'host-exec-grants', 'plugin-data', 'frequent-dirs', 'session-channel',
  'code-server', 'obsidian-search', 'smart-env', 'cache.leader-takeover', 'cache.send-queue',
  'cache.cloud-chat-lanes', 'cache.transcripts', 'tmp.usage-budgets', 'local.usage-watch', 'local.spawn-journal',
  'local.acp-runtimes', 'local.demo-session-ownership', 'org.threads-backup', 'artifacts.backup',
]

/** Where the shared rounds start: `[file, what it must call]`. A limit in a list nobody runs would pass the check of the tables. */
const CLOCKS: readonly (readonly [string, string])[] = [
  ['src/core/home-limits.ts', 'walkDaily'], ['src/core/task-dir-sweep.ts', 'limitHomeStoresQuietly'], ['src/core/task-dir-sweep.ts', 'limitHomeStores'], ['src/web/server.ts', 'limitHomeStores'],
  ['src/providers/daemon-standalone.ts', 'limitHostExecLogs'], ['src/providers/daemon-standalone.ts', 'limitLogs'],
  ['src/providers/host-exec-core.ts', 'limitRunLogs'], ['src/providers/host-exec-core.ts', 'cutAudit'],
]

const TABLES: readonly GrowthTable[] = [CORE_STORES, MACHINE_STORES, CACHE_LEDGERS, COPIES_AND_SCRATCH, LOCAL_AND_NESTED]
const ALL: GrowthTable = Object.assign({}, ...TABLES)

describe('what limits the growth of each store in the data home', () => {
  let src: SourceSet
  beforeAll(async () => { src = await loadSources(path.resolve(import.meta.dirname, '../../..'), ['src']) })

  it('every store says it, and every limit named is still in the code', () => {
    expect(growthFaults(homeEntries(), ALL, src)).toEqual([])
  })

  it('the clocks still run the limits', () => {
    expect(CLOCKS.map(([file, symbol]) => clockFault(src, file, symbol)).filter(Boolean)).toEqual([])
  })

  it('the stores with no limit only get fewer', () => {
    expect(openListFaults(ALL, OPEN)).toEqual([])
  })

  it('no store has two statements', () => {
    const ids = TABLES.flatMap((t) => Object.keys(t))
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([])
  })
})

describe('the check itself, on made-up stores', () => {
  const entry = (id: string, cls: EntryLike['class'] = 'machine'): EntryLike => ({ id, class: cls })
  const source = (files: Record<string, string>): SourceLike => ({ files: Object.keys(files), text: (f) => files[f]! })
  const SWEPT = {
    'src/a/ledger.ts': 'export function pruneLedger(): void {}\nconst KEEP = 5\nrows.slice(-KEEP)\n',
    'src/a/boot.ts': 'import { pruneLedger } from \'./ledger.js\'\npruneLedger()\n',
  }
  const limited = { 'cache.new': capped('src/a/ledger.ts', 'pruneLedger', 'old rows go at each start') }

  it('a clock that only declares or names a limit runs it no more', () => {
    const src = source({ 'a.ts': 'function cut() {}\n// cut()\n', 'b.ts': 'function cut() {}\nvoid cut()\n' })
    expect(clockFault(src, 'a.ts', 'cut')).toContain('a.ts calls cut no more')
    expect([clockFault(src, 'b.ts', 'cut'), clockFault(src, 'gone.ts', 'cut')]).toEqual([null, expect.stringContaining('gone.ts')])
  })

  it('a new store with no statement fails, by its id and with what to write', () => {
    const faults = growthFaults([entry('cache.new')], {}, source({}))
    expect(faults).toHaveLength(1)
    expect(faults[0]).toMatch(/^cache\.new: nobody said what stops it.*fixed\(.*capped\(.*kept\(/)
    // A rebuildable store is not told it may be kept.
    expect(growthFaults([entry('cache.new', 'rebuildable')], {}, source({}))[0]).not.toContain('kept(')
  })

  it('a store with a true statement passes', () => {
    expect(growthFaults([entry('cache.new')], { 'cache.new': fixed('one stamp') }, source({}))).toEqual([])
    expect(growthFaults([entry('cache.new')], limited, source(SWEPT))).toEqual([])
  })

  it('an empty statement, a statement of a store that is gone, and a kept rebuildable store fail', () => {
    expect(growthFaults([entry('cache.new')], { 'cache.new': fixed(' ') }, source({}))).toEqual([expect.stringContaining('has no words')])
    expect(growthFaults([], { 'cache.old': fixed('one stamp') }, source({}))).toEqual([expect.stringMatching(/^cache\.old: no such entry/)])
    expect(growthFaults([entry('cache.new', 'rebuildable')], { 'cache.new': kept('nice to have') }, source({}))).toEqual([expect.stringContaining('cannot be kept')])
  })

  it('a limit whose file, declaration or last use is gone fails', () => {
    const faultOf = (files: Record<string, string>) => growthFaults([entry('cache.new')], limited, source(files))
    expect(faultOf({})).toEqual([expect.stringMatching(/^cache\.new: its limit is gone \(src\/a\/ledger\.ts is gone\)/)])
    // Named in a comment only.
    expect(faultOf({ ...SWEPT, 'src/a/ledger.ts': '// pruneLedger went away\nexport const x = 1\n' })).toEqual([expect.stringContaining('no longer declares pruneLedger')])
    // Still imported, never called.
    expect(faultOf({ ...SWEPT, 'src/a/boot.ts': 'import { pruneLedger } from \'./ledger.js\'\n' })).toEqual([expect.stringContaining('nothing uses pruneLedger')])
    // Another module's function of the same name.
    expect(faultOf({ ...SWEPT, 'src/a/boot.ts': 'import { pruneLedger } from \'./other.js\'\npruneLedger()\n' })).toEqual([expect.stringContaining('nothing uses pruneLedger')])
  })

  it('a constant used where it is declared and a method called from elsewhere resolve', () => {
    expect(pointerFault(source(SWEPT), 'src/a/ledger.ts', 'KEEP')).toBeNull()
    const store = { 'src/a/store.ts': 'export class Store {\n  async trim(now: number): Promise<void> {\n  }\n}\n' }
    expect(pointerFault(source({ ...store, 'src/a/run.ts': 'const { Store } = await import(\'./store.js\')\nnew Store().trim(1)\n' }), 'src/a/store.ts', 'trim')).toBeNull()
    expect(pointerFault(source(store), 'src/a/store.ts', 'trim')).toContain('nothing uses trim')
  })

  it('the list of stores with no limit may lose one and never gain one', () => {
    const table: GrowthTable = { a: open('a row a session'), b: fixed('one stamp') }
    expect(openListFaults(table, ['a'])).toEqual([])
    expect(openListFaults(table, [])).toEqual([expect.stringMatching(/^a: a store with no limit may not be added/)])
    expect(openListFaults(table, ['a', 'b'])).toEqual([expect.stringMatching(/^b: it is open no more/)])
  })
})
