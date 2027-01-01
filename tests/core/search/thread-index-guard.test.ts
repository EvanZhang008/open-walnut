/**
 * Guard: every way of writing a node's threads reaches the search index (experiment threads_search).
 * The index listens to org/threads-written.ts, which the one threads write (threads-store.ts
 * mutateThreads) tells once its write is stored. So the guard reads the source: the database write
 * and the JSON write have no door outside the funnel (the funnel guard says the same for the
 * requests layer), the funnel tells the listeners after both, every other write of the threads
 * database (a closed parent marked) runs beside a funnel write of the same node, and the search wiring
 * listens. A new door that wrote threads another way would leave the index stale: this fails first.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(__dirname, '../../..')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')
function sources(dir: string): string[] {
  const out: string[] = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) out.push(...sources(p))
    else if (p.endsWith('.ts')) out.push(p)
  }
  return out
}
const STORE = path.join('src', 'core', 'org', 'threads-store.ts')
const SYNC = path.join('src', 'core', 'org', 'threads-sync.ts')
/**
 * threads-sync.ts's exported database functions that only read. Every other `db*` export is a write.
 * dbPrefetchFileChecks only sends a read's file stats ahead (read-scope.ts); a change it finds is read in by dbReadThreads.
 */
const DB_READS = ['dbStoredNode', 'dbReadThreads', 'dbThreadNodes', 'dbThreadsVersion', 'dbPrefetchFileChecks']
const dbWrites = (sync: string): string[] =>
  [...sync.matchAll(/export (?:async )?function (db\w+)\(/g)].map((m) => m[1]).filter((n) => !DB_READS.includes(n))

describe('every threads write reaches the search index', () => {
  it('the funnel tells the listeners after its database or JSON write', () => {
    const store = read(STORE)
    const fn = store.slice(store.indexOf('async function mutateThreads<R>('), store.indexOf('export async function writeThreadsFor'))
    // A statement of its own line (a commented-out call does not count). Only a write of a turn's marks
    // alone skips it (WriteOpts.marksOnly: `moved` is set when anything else changed; the index reads no mark).
    const written = fn.search(/\n {2}if \(!marks \|\| marks\.moved\) noteThreadsWritten\(taskId\);\n/)
    expect(written).toBeGreaterThan(0)
    expect(fn).toContain('const marks = opts.marksOnly;')
    expect(fn).toMatch(/if \(marks\) marks\.moved = !onlyMarksMoved\(read, made\);/)
    expect(written).toBeGreaterThan(fn.indexOf('dbMutateThreads(taskId, step,'))
    expect(written).toBeGreaterThan(fn.indexOf('updateJsonFile<unknown>(file, null'))
  })

  it('no file but the store calls a write of the threads database, and the store writes JSON once', () => {
    const sync = read(SYNC)
    const writes = dbWrites(sync)
    expect(writes).toContain('dbMutateThreads')
    expect(writes).toContain('dbMarkParents')
    for (const name of writes) {
      const callers = sources('src').filter((p) => p !== SYNC && new RegExp(`\\b${name}\\(`).test(read(p)))
      expect(callers, name).toEqual([STORE])
    }
    // mutateThreads, and rewriteThreads (the one change of the whole store): both tell every listener of a write.
    // The third puts read marks on older cards, once (OLD_READS, thread-old-reads.ts): a write of marks alone tells nobody, as in the funnel.
    expect(read(STORE).match(/\bupdateJsonFile</g)?.length).toBe(3)
    const marks = read(STORE).slice(read(STORE).indexOf('const OLD_READS: OldReadsStore = {'), read(STORE).indexOf('const oldReadsFirst ='))
    expect(marks.match(/\bwithOldReads\(/g)?.length).toBe(2)
    expect(marks.match(/\bupdateJsonFile</g)?.length).toBe(1)
    expect(marks.match(/\bdbPutOnThreads\(/g)?.length).toBe(1)
    expect(read(STORE).match(/\n  (?:if \(.*\) )?noteThreadsWritten\(taskId\);/g)?.length).toBe(2)
  })

  it('a database write outside the funnel runs beside a funnel write of the same node', () => {
    const store = read(STORE)
    const sync = read(SYNC)
    const writes = dbWrites(sync).filter((n) => n !== 'dbMutateThreads' && n !== 'dbPutOnThreads')
    expect(store.match(/\bdbPutOnThreads\(/g)?.length, 'marks alone, held above').toBe(1)
    expect(writes.length).toBeGreaterThan(0)
    for (const name of writes) {
      for (const at of [...store.matchAll(new RegExp(`\\b${name}\\(`, 'g'))].map((m) => m.index!)) {
        const fnStart = store.lastIndexOf('\nexport async function ', at)
        const fnEnd = store.indexOf('\nexport ', at)
        expect(store.slice(fnStart, fnEnd), name).toMatch(name === 'dbRewriteNode' ? /\bnoteThreadsWritten\(taskId\)/ : /\bmutateThreads\(taskId,/)
      }
    }
  })

  it('the search wiring listens to every write and sweeps at start, into the thread index alone', () => {
    const wiring = read('src/core/search/wiring.ts')
    expect(wiring).toMatch(/startThreadIndexing\(bus\)/)
    expect(wiring).toMatch(/await sweepThreads\(true\)/)
    expect(wiring).toMatch(/threads\.stop\(\)/)
    const indexing = read('src/core/search/thread-index.ts')
    expect(indexing).toMatch(/onThreadsWritten\(\(node\) => queue\.enqueue\(node, 'sync'\)\)/)
    // Every write of a thread document goes to the thread index.
    expect(indexing).toMatch(/const index = getThreadSearchIndex\(\);\n\s+await syncThreadNodes\(index,/)
    expect(indexing).toMatch(/const index = getThreadSearchIndex\(\);\n\s+return await sweepThreadDocs\(index,/)
    // The full build of the shared index carries no thread.
    expect(read('src/core/search/build.ts')).not.toMatch(/thread/i)
  })

  it('thread vectors are embedded by the shared walk at the end of its pass, at its pacing, before the model is released', () => {
    const indexing = read('src/core/search/thread-index.ts')
    const live = indexing.slice(indexing.indexOf('export function startThreadIndexing('))
    // No write, sync or sweep starts an embed of its own: only the walk's call does.
    expect(live.match(/backfillThreadVectors\(/g)?.length).toBe(1)
    expect(live.slice(live.indexOf('dispatch:'), live.indexOf('onError:'))).not.toMatch(/backfill/i)
    expect(live.slice(live.indexOf('const sweep = '), live.indexOf('const backfill = '))).not.toMatch(/backfill/i)
    // The walk's drained branch hands its own pacing to the thread backfill, then releases the passage worker.
    const wiring = read('src/core/search/wiring.ts')
    const drained = wiring.slice(wiring.indexOf('vectorPass.passDrained();'))
    const call = drained.indexOf('await threads.backfill(threadPace)')
    expect(call).toBeGreaterThan(0)
    expect(drained.indexOf('index.releasePassageWorker()')).toBeGreaterThan(call)
    // Nothing paces the thread batches with a fixed number of its own.
    expect(indexing).not.toMatch(/THREAD_VEC_PAUSE_MS/)
  })

  it('no source but the thread indexing writes a thread document, and none names the shared index for one', () => {
    const writers = sources('src').filter((p) => /\bthreadToDocs\(/.test(read(p)))
      .filter((p) => p !== path.join('src', 'core', 'search', 'thread-docs.ts'))
    expect(writers).toEqual([path.join('src', 'core', 'search', 'thread-index.ts')])
    expect(read('src/core/search/wiring.ts')).not.toMatch(/\bthread: \{ weight/)
    // The search's thread lane reads the thread index.
    const searchSrc = read('src/core/search.ts')
    expect(searchSrc).toMatch(/threadSearchLane\(normalizedQuery/)
    expect(searchSrc).not.toMatch(/hybridLane\(\['thread'\]\)/)
  })
})
