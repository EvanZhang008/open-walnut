/**
 * Guard: every write of a node's threads passes the requests layer (experiment threads_requests;
 * src/core/org/thread-requests-write.ts withRequests), because it sits in the one funnel
 * (threads-store.ts mutateThreads): the database write (threads-sync.ts dbMutateThreads) has no caller
 * outside it, the JSON write is the one updateJsonFile there, and the funnel runs the layer on the file
 * the write left. A new door that wrote threads another way would number nothing and file no reply:
 * this fails first. Also: the fields an older build reads back. Its normalizer spreads a message, a
 * first post and a thread whole, so the requests' fields ride through its rewrite untouched.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'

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

describe('the requests layer sits in the one threads write', () => {
  it('the database write is called only by the funnel', () => {
    const callers = sources('src').filter((p) => p !== path.join('src', 'core', 'org', 'threads-sync.ts') && /\bdbMutateThreads\(/.test(read(p)))
    expect(callers).toEqual([path.join('src', 'core', 'org', 'threads-store.ts')])
  })

  it('the funnel writes the JSON file once and runs the layer on what the write left', () => {
    const store = read('src/core/org/threads-store.ts')
    expect(store.match(/\bupdateJsonFile</g)?.length).toBe(1)
    const fn = store.slice(store.indexOf('async function mutateThreads<R>('), store.indexOf('export async function rememberRefusedJoin('))
    expect(fn).toMatch(/withRequests\(read, made,/)
    expect(fn).toMatch(/dbMutateThreads\(taskId, step,/)
    expect(fn).toMatch(/updateJsonFile<unknown>\(file, null, \(raw\) => step\(/)
  })
})

/**
 * A write that brings another node's records into a file (a move in or out, the messages a move
 * copies) tells the layer so (`{ move: ... }`): its numbers stay that node's and nothing of it is
 * filed as new words. The layer also finds a thread moved in by its new movedFrom, but a door that
 * brought records with no movedFrom would be missed (review round 3): every such door is here.
 * Elsewhere these helpers only build a trial file that is never written.
 */
const MOVERS = /\b(?:moveThreadIn|moveThreadOut|relocateThreadOut|addMovedMessages|mergeMovedCopy)\)?\(/
const TRIALS = ['src/core/org/thread-audit-rules.ts', 'src/core/org/thread-tree-merge.ts']
describe('every door that brings another node\'s records says it moves', () => {
  it('in the store, each write that calls a move helper passes `move`; no other file writes one', () => {
    const files = sources('src').filter((p) => !p.endsWith(path.join('org', 'threads-model.ts')) && MOVERS.test(read(p))).sort()
    expect(files).toEqual([...TRIALS.map((p) => path.join(...p.split('/'))), path.join('src', 'core', 'org', 'threads-store.ts')].sort())
    for (const trial of TRIALS) expect(read(trial), trial).not.toMatch(/\bmutateThreads\(|writeThreads\(/)
    const store = read('src/core/org/threads-store.ts')
    const writes = store.split(/(?=\bawait mutateThreads\(|\breturn mutateThreads\(|= mutateThreads\()/).slice(1)
    let movers = 0
    for (const w of writes) {
      const body = w.slice(0, w.search(/\n\s*\}, \{|\n\s*\}\);|\n\s*\}\)\n/) + 40)
      if (!MOVERS.test(body)) continue
      movers++
      expect(body, body.slice(0, 160)).toMatch(/\}, \{ move: /)
    }
    expect(movers).toBeGreaterThanOrEqual(3)
  })
})

describe('an older build reads the fields back as it found them', () => {
  it('a rewrite through the normalizer keeps numbers, rounds, replies, reactions', () => {
    const reply = { name: 'A1', at: '2026-12-08T08:05:00.000Z', filedAt: '2026-12-08T08:05:01.000Z', kind: 'answer', text: 'Mulch with straw.', from: 'answer', for: [3], acted: { at: '2026-12-08T09:00:00.000Z', how: 'ack' } }
    const raw = {
      version: 1, taskId: 'node-garden', threads: [{
        id: 'th-abcabc000001', title: 'Strawberry bed', state: 'answered', tno: 4, createdAt: '2026-12-08T08:00:00.000Z', updatedAt: '2026-12-08T08:05:00.000Z',
        opener: { text: 'The frost alarm fired.', at: '2026-12-08T07:00:00.000Z', from: 'trigger', by: 'agent', req: 2, round: 'A', replies: [] },
        messages: [
          { id: 'tm-abc001', at: '2026-12-08T08:00:00.000Z', text: 'Mulch the strawberries?', via: 'chat', req: 4, reqNode: 'node-other', round: 'B', replies: [reply] },
          { id: 'tm-abc002', at: '2026-12-08T09:00:00.000Z', text: 'ok, thanks', via: 'chat', reactsTo: { req: 4, reqNode: 'node-other' } },
        ],
      }],
    }
    const back = JSON.parse(JSON.stringify(normalizeThreads(JSON.parse(JSON.stringify(raw)), 'node-garden')))
    const t = back.threads[0]
    expect(t.tno).toBe(4)
    expect(t.opener).toMatchObject({ req: 2, round: 'A', replies: [] })
    expect(t.messages[0]).toMatchObject({ req: 4, reqNode: 'node-other', round: 'B', replies: [reply] })
    expect(t.messages[1].reactsTo).toEqual({ req: 4, reqNode: 'node-other' })
  })
})
