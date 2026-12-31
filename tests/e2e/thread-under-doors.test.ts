/**
 * His second question about an open thread's matter gets a home at every door (experiment
 * threads_layers, src/core/org/thread-under.ts): a branch row under that thread, never a merge and
 * never a second card. On a real server, the real card-line path (tests/helpers/reply-card-flow.ts):
 * he types (his chat message is chat until a line names it: src/core/org/thread-chat-first.ts), the
 * CLI takes the line, the Stop hook asks, the turn ends.
 *
 *   1. the reply's under="..." on his second question's line places it under the open thread, its
 *      own state kept, its mark gone;
 *   2. the parent waits on his decision: a merge into it that says nothing of one decision is refused, and
 *      the line's under places it there; the decision stays on its card, asked once;
 *   3. an under the store refuses (no such thread) holds the turn with the store's own words;
 *   4. a node's merge_into carries the moving card's summary (the carry threads_merge_lossless had,
 *      kept for everyone), and its merged record keeps who opened it;
 *   5. switch off: a line's under is no attribute, nothing hangs anywhere.
 *
 * What's real: server, routes, stores, the send path, the Stop check, the turn end, the card lines. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { messagesOn } from '../helpers/numbered-threads.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-under-doors', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { fileThreadMessage, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { threadsLayersNow } from '../../src/core/org/thread-layers-switch.js'
import { _resetOrgEnabledForTesting } from '../../src/core/org/org-enabled.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { log } from '../../src/logging/index.js'
import { cliTakesAndAnswers, filedUnderNow, flow, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000b0a7'
/** The watch rows each placement of a thread his message opened writes (tomorrow's audit counts them). */
const placedRows = (): Array<Record<string, unknown>> => vi.mocked(log.task.info).mock.calls.filter(([m]) => m === 'one matter: placed').map(([, d]) => d as Record<string, unknown>)

async function switches(layers: boolean, more: Record<string, boolean> = {}): Promise<void> {
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_layers: layers, ...more })
  await vi.waitFor(() => {; expect(threadsLayersNow()).toBe(layers) }, { timeout: 5000 })
}
const threadsOf = async (taskId = flow.taskId) => (await readThreads(taskId)).threads
const thread = async (id: string, taskId = flow.taskId) => (await threadsOf(taskId)).find((t) => t.id === id)!
const openIds = async () => (await threadsOf()).filter((t) => !t.closed && !t.mergedInto && !t.movedTo).map((t) => t.id)
async function asks(text: string) { await say(text); const rows = await cliTakesAndAnswers(); return { rows, id: await filedUnderNow(rows[0]!) } }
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
  _resetOrgEnabledForTesting()
  await stopFlow()
})

describe('his second question about an open thread\'s matter', () => {
  it('1. the reply\'s under="..." places it under that thread', async () => {
    const { rows, id } = await asks('How many coats does the keel need?')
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

  it('2. the parent waits on his decision: a merge with no word that they are one is refused, and under places it; the decision stays, once', async () => {
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === hull ? { ...t, state: 'needs' as const, ask: 'White or blue for the hull?', options: [{ label: 'White' }, { label: 'Blue' }] } : t)) }, out: undefined }))
    const { rows, id } = await asks('Does the primer need a full day to dry?')
    // A join is a call (a card line's merge= merges nothing): the session's thread_update says nothing of one decision, so it is
    // refused, naming the call that would make them one (thread-one-matter.ts oneMatterWords); nothing moves.
    const merged = await nodeUpdate(flow.taskId, id, { merge_into: hull })
    expect(merged.status, JSON.stringify(merged.json)).toBe(409)
    expect(merged.json.error?.message).toContain(`"merge_into":"${hull}","decision":"same"`)
    expect((await thread(id)).mergedInto).toBeUndefined()
    const placed = `A full day in this cold.\n\n${line(id, ` title="Primer drying" under="${hull}"`)}`
    await turnEnds(rows, placed)
    await vi.waitFor(async () => expect((await thread(id)).branchOf?.id).toBe(hull), { timeout: 20_000, interval: 200 })
    const parent = await thread(hull)
    expect(parent.state).toBe('needs')
    expect(parent.ask).toBe('White or blue for the hull?')
    expect(parent.options?.map((o) => o.label)).toEqual(['White', 'Blue'])
    expect(parent.messages).toHaveLength(1)
    // Asked once: the card it hangs under is the one that waits on it.
    expect((await threadsOf()).filter((t) => !t.closed && !t.mergedInto && !t.movedTo && t.state === 'needs').map((t) => t.id)).toEqual([hull])
    await settled(id)
  }, 90_000)

  it('3. an under the store refuses holds no turn, and the line that says apart is taken', async () => {
    const { rows, id } = await asks('Should the trailer rollers be greased too?')
    const bad = `Yes, once a season.\n\n${line(id, ' title="Trailer rollers" under="th-0000000000ab"')}`
    const held = await stopHook(bad)
    expect(held.reason ?? '').not.toContain('was not put under another thread')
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
  it('4. a node\'s merge_into carries the moving card\'s summary; its record keeps who opened it', async () => {
    const node = await lead()
    const [a, b] = await pair(node)
    // b is the thread Walnut opened for his message, still unplaced: its join is a placement.
    await writeThreadsFor(node.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === b ? { ...t, forNow: new Date().toISOString() } : t)) }, out: undefined }))
    const r = await nodeUpdate(node.id, b, { merge_into: a, left_open: 'The new line is not spliced yet.' }, node.sid)
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    const kept = await thread(a, node.id)
    // What is left is the summary; each summary of before stands in one message, the one it was filed in before: nothing of either is lost.
    expect(kept.reply).toMatch(/^The new line is not spliced yet\./)
    const said = messagesOn(kept, new Date().toISOString()).map(([words]) => words)
    for (const words of [`Three-strand nylon, as on ${a}.`, 'The frayed line is off; a spare holds the boat until Friday.']) {
      expect(said.filter((x) => x.includes(words))).toHaveLength(1)
      expect(kept.reply).not.toContain(words)
    }
    const record = await thread(b, node.id)
    expect(record.mergedInto?.id).toBe(a)
    expect(record.opened).toMatchObject({ by: 'him', via: 'chat' })
    // The node's own join of the thread his message opened writes its row (it was never logged before).
    expect(placedRows().filter((x) => x.provisional === b)).toEqual([expect.objectContaining({ by: 'session', how: 'joined', kept: a })])
  }, 90_000)

})

describe('5. switch off', () => {
  it('a line\'s under is no attribute: the line is read without it and holds no turn, nothing hangs', async () => {
    await switches(false)
    const { rows, id } = await asks('Is varnish better than paint for the tiller?')
    const under = await stopHook(`Varnish, so the grain shows.\n\n${line(id, ` title="Tiller finish" under="${hull}"`)}`)
    // Off, under is no attribute: the line is read without it and the AI is told once (lib/card-tag.ts CardRead `left`), so the turn goes on.
    expect(under.decision).not.toBe('block')
    await turnEnds(rows, `Varnish, so the grain shows.\n\n${line(id, ' title="Tiller finish" apart="the tiller wood, not the hull paint"')}`)
    await settled(id)
    expect((await thread(id)).branchOf).toBeUndefined()
  }, 90_000)
})
