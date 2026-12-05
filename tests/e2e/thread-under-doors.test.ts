/**
 * His second question about an open thread's matter gets a home at every door (experiment
 * threads_layers, src/core/org/thread-under.ts): a branch row under that thread, never a merge and
 * never a second card. On a real server, the real card-line path (tests/helpers/reply-card-flow.ts):
 * he types, the CLI takes the line, the Stop hook asks, the turn ends.
 *
 *   1. a plain line for his second question: the Stop hold names three outcomes; the reply's
 *      under="..." places it under the open thread, its own state kept, its mark gone; with no Stop
 *      check that turn the judge's fourth word BRANCH neither merges it nor keeps it apart, and hands
 *      it to Walnut's own grouping at once;
 *   2. the parent waits on his decision: a merge into it is refused with the branch offered, and the
 *      line's under places it there; the decision stays on its card;
 *   3. an under the store refuses (no such thread) holds the turn with the store's own words;
 *   4. the thread check never tells or merges a parent and its branch (Walnut's own merge on), and
 *      reads them as before with the switch off;
 *   5. a node's merge_into carries the moving card's summary with threads_merge_lossless on, and
 *      its merged record keeps who opened it;
 *   6. switch off: the hold names two outcomes, a line's under is no attribute, nothing hangs anywhere.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the card lines,
 * the thread check's pass. Mocked: constants, the daemon file reader, the CLI, the model's reads.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-under-doors', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// Walnut's own grouping reads nothing on an ephemeral server: the hand-off to it is what is watched here.
const turnPlaced = vi.hoisted(() => [] as Array<{ taskId: string; ids: string[] }>)
vi.mock('../../src/core/org/thread-layers-auto.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/org/thread-layers-auto.js')>()),
  noteTurnPlaced: async (taskId: string, ids: readonly string[]) => { turnPlaced.push({ taskId, ids: [...ids] }) },
}))

import { fileThreadMessage, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { mergeLosslessNow, oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { setAuditJudgeOverride, setAuditReadOverride } from '../../src/core/org/thread-audit.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { log } from '../../src/logging/index.js'
import { cliTakesAndAnswers, filedUnder, flow, setTag, say, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000b0a7'
/** The watch rows each placement of a thread his message opened writes (tomorrow's audit counts them). */
const placedRows = (): Array<Record<string, unknown>> => vi.mocked(log.task.info).mock.calls.filter(([m]) => m === 'one matter: placed').map(([, d]) => d as Record<string, unknown>)

async function switches(layers: boolean, more: Record<string, boolean> = {}): Promise<void> {
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_matter: true, threads_layers: layers, ...more })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true); expect(threadsLayersNow()).toBe(layers) }, { timeout: 5000 })
}
const threadsOf = async (taskId = flow.taskId) => (await readThreads(taskId)).threads
const thread = async (id: string, taskId = flow.taskId) => (await threadsOf(taskId)).find((t) => t.id === id)!
const openIds = async () => (await threadsOf()).filter((t) => !t.closed && !t.mergedInto && !t.movedTo).map((t) => t.id)
async function asks(text: string) { await say(text); const rows = await cliTakesAndAnswers(); return { rows, id: filedUnder(rows[0]) } }
const settled = (id: string) => vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 200 })
const line = (id: string, more = '') => `<walnut-card thread="${id}" state="answered"${more}/>`
/** A thread_update as the node's own session sends it (its session id names it). */
async function nodeUpdate(taskId: string, id: string, body: Record<string, unknown>, sid = SID): Promise<{ status: number; json: Record<string, any> }> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${taskId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': sid }, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, any> }
}

let hull = ''

beforeAll(async () => {
  _resetOrgEnabledForTesting(true)
  vi.spyOn(log.task, 'info')
  await startFlow({ sid: SID, title: 'Boatyard helper', project: 'Boatyard' })
  await switches(true)
  const { rows, id } = await asks('How should I sand the dinghy hull before painting it?')
  hull = id
  const reply = `Start at 80 grit, finish at 220, and wipe it down.\n\n${line(hull, ' title="Dinghy hull sanding"')}`
  expect((await stopHook(reply)).decision).toBeUndefined()
  await turnEnds(rows, reply)
  await settled(hull)
}, 60_000)
afterAll(async () => {
  setAuditJudgeOverride(null)
  setAuditReadOverride('propose', null)
  setAuditReadOverride('merge', null)
  _resetOrgEnabledForTesting()
  await stopFlow()
})

describe('his second question about an open thread\'s matter', () => {
  it('1. the hold names three outcomes, and the reply\'s under="..." places it under that thread', async () => {
    const { rows, id } = await asks('How many coats does the keel need?')
    const plain = `Three on the keel, two above the waterline.\n\n${line(id, ' title="Keel coats"')}`
    const held = await stopHook(plain)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`${hull} "Dinghy hull sanding"`)
    expect(held.reason).toContain(`an objection to or correction of your answer): <walnut-card thread="${id}" merge="th-..."/>`)
    expect(held.reason).toContain(`A separate question of it (a second decision or piece of work): <walnut-card thread="${id}" state="answered" under="th-..."/>`)
    expect(held.reason).toContain('Another matter (another thing, a person, a story):')
    expect(held.reason).toContain('which saw to buy goes under it')
    const placed = `Three on the keel, two above the waterline.\n\n${line(id, ` title="Keel coats" under="${hull}"`)}`
    const again = await stopHook(placed)
    expect(again.decision, again.reason).toBeUndefined()
    await turnEnds(rows, placed)
    await vi.waitFor(async () => expect((await thread(id)).branchOf?.id).toBe(hull), { timeout: 20_000, interval: 200 })
    const t = await thread(id)
    expect(t.branchOf).toMatchObject({ by: `task:${flow.taskId}`, via: 'said' })
    expect(t.forNow).toBeUndefined()
    expect(t.state).toBe('answered')
    // Two threads, one card of the matter: nothing merged, nothing kept apart.
    expect((await openIds()).sort()).toEqual([hull, id].sort())
    expect((await thread(hull)).messages).toHaveLength(1)
    expect(t.apart).toBeUndefined()
    // One row: the session placed it as a branch, under that thread.
    expect(placedRows().filter((r) => r.provisional === id)).toEqual([expect.objectContaining({ by: 'session', how: 'branch', parent: hull, writer: `task:${flow.taskId}` })])
  }, 90_000)

  it('1b. no Stop check that turn, the judge reads BRANCH: never merged, never kept apart, handed to the grouping at once', async () => {
    const asked: string[] = []
    setAuditReadOverride('join', async (input) => { asked.push(input); return [...input.matchAll(/^(\d+)\. A:/gm)].map(([, i]) => `${i} BRANCH: a follow-up of the hull job`).join('\n') })
    try {
      const { rows, id } = await asks('Should the waterline tape come off wet or dry?')
      await turnEnds(rows, `Dry, or the edge lifts.\n\n${line(id, ' title="Waterline tape"')}`)
      await settled(id)
      await vi.waitFor(() => expect(placedRows().some((r) => r.provisional === id && r.verdict === 'branch')).toBe(true), { timeout: 15_000, interval: 200 })
      expect(asked.join('\n')).toContain('SAME|BRANCH|DIFFERENT|UNSURE')
      const t = await thread(id)
      expect(t.mergedInto).toBeUndefined()
      expect(t.apart).toBeUndefined()
      // Its mark went in the write that handed it to Walnut's own grouping's read (thread-layers-auto.ts noteTurnPlaced).
      await vi.waitFor(() => expect(turnPlaced.some((p) => p.taskId === flow.taskId && p.ids.includes(id))).toBe(true), { timeout: 5000 })
    } finally { setAuditReadOverride('join', null) }
  }, 90_000)

  it('2. the parent waits on his decision: a merge is refused with the branch offered, and under places it; the decision stays', async () => {
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === hull ? { ...t, state: 'needs' as const, ask: 'White or blue for the hull?', options: [{ label: 'White' }, { label: 'Blue' }] } : t)) }, out: undefined }))
    const { rows, id } = await asks('Does the primer need a full day to dry?')
    const plain = `A full day in this cold.\n\n${line(id, ' title="Primer drying"')}`
    const held = await stopHook(plain)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`${hull} "Dinghy hull sanding" (waits on his decision: under only)`)
    const merged = await stopHook(`A full day in this cold.\n\n<walnut-card thread="${id}" merge="${hull}"/>`)
    expect(merged.decision).toBe('block')
    expect(merged.reason).toContain(`hang ${id} under it (under="${hull}" on its line, or branch_of)`)
    const placed = `A full day in this cold.\n\n${line(id, ` title="Primer drying" under="${hull}"`)}`
    await turnEnds(rows, placed)
    await vi.waitFor(async () => expect((await thread(id)).branchOf?.id).toBe(hull), { timeout: 20_000, interval: 200 })
    const parent = await thread(hull)
    expect(parent.state).toBe('needs')
    expect(parent.ask).toBe('White or blue for the hull?')
    expect(parent.messages).toHaveLength(1)
    await settled(id)
  }, 90_000)

  it('3. an under the store refuses holds the turn with its own words', async () => {
    const { rows, id } = await asks('Should the trailer rollers be greased too?')
    const bad = `Yes, once a season.\n\n${line(id, ' title="Trailer rollers" under="th-0000000000ab"')}`
    const held = await stopHook(bad)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain(`${id} was not put under another thread: No thread th-0000000000ab on this node`)
    const apart = `Yes, once a season.\n\n${line(id, ' title="Trailer rollers" apart="the trailer, not the hull paint job"')}`
    await turnEnds(rows, apart)
    await settled(id)
    expect((await thread(id)).branchOf).toBeUndefined()
    expect((await thread(id)).apart?.reason).toBe('the trailer, not the hull paint job')
  }, 90_000)
})

describe('Walnut\'s own doors know the layer', () => {
  let n = 0
  async function lead(): Promise<{ id: string; sid: string }> {
    const t = (await addTask({ title: `Yard VP ${++n}`, project: `YardProj${n}`, source: 'local', org_role: 'lead' } as never)).task
    const sid = `5e55104a-0000-4000-8000-0000000c${String(n).padStart(4, '0')}`
    await createSessionRecord(sid, t.id, `YardProj${n}`, undefined, { initialProcessStatus: 'idle' })
    return { id: t.id, sid }
  }
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
  /** A parent card and a card naming it, both answered with a summary. */
  async function pair(node: { id: string }): Promise<[string, string]> {
    const a = (await fileThreadMessage(node.id, { text: 'the mooring line on the east dock is frayed', via: 'chat', at: ago(120) })).thread.id
    const b = (await fileThreadMessage(node.id, { text: 'the new mooring line wants a stronger rope', via: 'chat', at: ago(60) })).thread.id
    await writeThreadsFor(node.id, (cur) => ({
      file: {
        ...cur, threads: cur.threads.map((t) => (t.id === a || t.id === b ? {
          ...t, forNow: undefined, titled: true, state: 'answered' as const, replyAt: ago(t.id === a ? 50 : 40),
          ...(t.id === a ? { title: 'East dock mooring line', reply: 'The frayed line is off; a spare holds the boat until Friday.' } : { title: 'Rope for the mooring line', reply: `Three-strand nylon, as on ${a}.` }),
          messages: t.messages.map((m) => ({ ...m, answer: { text: 'Looked at it.', at: ago(45) } })),
        } : t)),
      }, out: undefined,
    }))
    return [a, b]
  }
  const judged: string[] = []

  beforeAll(() => {
    setAuditReadOverride('propose', async () => '')
    setAuditJudgeOverride(async (input) => { judged.push(input); return [...input.matchAll(/^(\d+)\. A:/gm)].map(([, i]) => `${i} SAME: one mooring line, told twice`).join('\n') })
    setAuditReadOverride('merge', async () => '1 MERGE: nothing lost as one card')
  })

  it('4. a parent and its branch are never told as a repeat, nor merged by Walnut; off, as before', async () => {
    await switches(true, { threads_audit: true, threads_auto_merge: true })
    const node = await lead()
    const [a, b] = await pair(node)
    expect((await nodeUpdate(node.id, b, { branch_of: a }, node.sid)).status).toBe(200)
    expect((await thread(b, node.id)).branchOf?.id).toBe(a)
    judged.length = 0
    const run = await (await fetch(`${flow.base}/api/v1/thread-audit/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: node.id }) })).json() as Record<string, any>
    expect(run.ran).toBe(true)
    expect(run.merged ?? 0).toBe(0)
    expect((run.told ?? []).filter((f: { kind: string }) => f.kind === 'repeat')).toEqual([])
    expect(judged.join('\n')).not.toContain('Title: Rope for the mooring line')
    expect(ridingLine(node.sid, 'thread-audit') ?? '').not.toContain('repeat:')
    expect((await threadsOf(node.id)).filter((t) => !t.closed).map((t) => t.id).sort()).toEqual([a, b].sort())

    // Off: the same pair is read and merged as before.
    await switches(false, { threads_audit: true, threads_auto_merge: true })
    const off = await (await fetch(`${flow.base}/api/v1/thread-audit/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: node.id }) })).json() as Record<string, any>
    expect(off.merged).toBe(1)
    await switches(true)
  }, 90_000)

  it('5. a node\'s merge_into carries the moving card\'s summary with threads_merge_lossless on; its record keeps who opened it', async () => {
    await switches(true, { threads_merge_lossless: true })
    await vi.waitFor(() => expect(mergeLosslessNow()).toBe(true), { timeout: 5000 })
    const node = await lead()
    const [a, b] = await pair(node)
    // b is the thread Walnut opened for his message, still unplaced: its join is a placement.
    await writeThreadsFor(node.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === b ? { ...t, forNow: new Date().toISOString() } : t)) }, out: undefined }))
    const r = await nodeUpdate(node.id, b, { merge_into: a }, node.sid)
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    const kept = await thread(a, node.id)
    // The newer summary on top, the older under it: nothing of either is lost.
    expect(kept.reply).toContain(`Three-strand nylon, as on ${a}.`)
    expect(kept.reply).toContain('The frayed line is off; a spare holds the boat until Friday.')
    const record = await thread(b, node.id)
    expect(record.mergedInto?.id).toBe(a)
    expect(record.opened).toMatchObject({ by: 'him', via: 'chat' })
    // The node's own join of the thread his message opened writes its row (it was never logged before).
    expect(placedRows().filter((x) => x.provisional === b)).toEqual([expect.objectContaining({ by: 'session', how: 'joined', kept: a })])

    // Off: the kept card's summary alone, as before.
    await switches(true, { threads_merge_lossless: false })
    await vi.waitFor(() => expect(mergeLosslessNow()).toBe(false), { timeout: 5000 })
    const other = await lead()
    const [c, d] = await pair(other)
    expect((await nodeUpdate(other.id, d, { merge_into: c }, other.sid)).status).toBe(200)
    expect((await thread(c, other.id)).reply).toBe('The frayed line is off; a spare holds the boat until Friday.')
  }, 90_000)
})

describe('6. switch off', () => {
  it('the hold names two outcomes, a line\'s under is refused, nothing hangs', async () => {
    await switches(false)
    const { rows, id } = await asks('Is varnish better than paint for the tiller?')
    const plain = `Varnish, so the grain shows.\n\n${line(id, ' title="Tiller finish"')}`
    const held = await stopHook(plain)
    expect(held.decision).toBe('block')
    expect(held.reason).toContain('join it:')
    expect(held.reason).not.toContain('under=')
    const under = await stopHook(`Varnish, so the grain shows.\n\n${line(id, ` title="Tiller finish" under="${hull}"`)}`)
    expect(under.decision).toBe('block')
    // Off, under is no attribute: refused in the words it had before the switch existed.
    expect(under.reason).toContain('"under" is no attribute of a card line (thread, state, title, summary, merge, seen, ask, options, kind, why, since, decision, words, apart)')
    await turnEnds(rows, `Varnish, so the grain shows.\n\n${line(id, ' title="Tiller finish" apart="the tiller wood, not the hull paint"')}`)
    await settled(id)
    expect((await thread(id)).branchOf).toBeUndefined()
  }, 90_000)
})
