/**
 * The node's own word on a thread comes first and always wins over Walnut's placing under parents
 * (experiment threads_layers_auto, src/core/org/thread-layers-auto.ts; 2026-12-02 review). On a
 * real server, the real card-line path (tests/helpers/reply-card-flow.ts): he types, the CLI takes
 * the line, the turn ends.
 *
 *   1. the thread his message opens waits for the turn that answers it: no read while the turn
 *      runs; the turn left it its own (no line placed it), so it is read after, and placed;
 *   2. the turn keeps it apart (apart="..."): never read, never placed, by either read;
 *   3. a thread Walnut placed that the turn keeps apart loses that parent, and the no is kept;
 *   4. a session that takes a thread Walnut placed out, or puts it under another, records the no:
 *      the next group read does not place it again;
 *   5. only a person's Undo holds Walnut's key: a session's `branch_was` naming Walnut, at the route
 *      or at the store, is written as the session's own placement and never clears his no.
 * What's real: server, routes, task and threads stores, the send path, the turn end, the card lines.
 * Mocked: constants, the daemon file reader, the CLI, and the thread check's model (its seams).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-layers-auto-node-word'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { patchThread, readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { oneMatterNow } from '../../src/core/org/thread-one-matter.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { groupAllNodes } from '../../src/core/org/thread-layers-auto.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cliTakes, filedUnder, flow, setTag, say, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f0b2'
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
async function asks(text: string) { await say(text); const rows = await cliTakes(); return { rows, id: filedUnder(rows[0]) } }
const settled = (id: string) => vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 100 })

/** The model's stand-ins: a file read puts any pear question under the pear thread; the group read groups every pear thread under it. */
const calls: Array<{ read: string; input: string }> = []
const noOf = (input: string, title: string) => new RegExp(`T(\\d+) \\(opened[^\\n]*\\n  Title: ${title}`).exec(input)?.[1]
const newTitle = (input: string) => /NEW \(opened[^\n]*\n {2}Title: (.*)/.exec(input)?.[1] ?? ''
let pear = ''
const PEAR = 'Pear tree winter cut'

beforeAll(async () => {
  process.env.WALNUT_LAYERS_AUTO_SETTLE_MS = '20'
  process.env.WALNUT_FOR_NOW_JUDGE_MS = '1500'
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Orchard' })
  await setTag(true, { threads_kept_by_walnut: true, threads_reminder: true, threads_each_question: true, threads_one_matter: true, threads_layers: true, threads_layers_auto: true })
  await vi.waitFor(() => { expect(oneMatterNow()).toBe(true) }, { timeout: 5000 })
  setAuditReadOverride('file', async (input) => {
    calls.push({ read: 'file', input })
    return `{"under":${/pear/i.test(newTitle(input)) ? noOf(input, PEAR) ?? 'null' : 'null'},"why":"stub"}`
  })
  setAuditReadOverride('group', async (input) => {
    calls.push({ read: 'group', input })
    const nos = [...input.matchAll(/T(\d+) \(opened[^\n]*\n {2}Title: ([^\n]*)/g)].filter((m) => /pear/i.test(m[2]!)).map((m) => m[1])
    return `{"groups":[{"threads":[${nos.join(',')}],"root":${noOf(input, PEAR)},"name":null,"why":"stub"}]}`
  })
  // The turn end's judge: unsure, so a thread no line placed stays its own.
  setAuditReadOverride('join', async (input) => [...input.matchAll(/^(\d+)\. A: /gm)].map(([, n]) => `${n} UNSURE: not sure`).join('\n'))
  const { rows, id } = await asks('How far back should I cut the pear tree this winter?')
  pear = id
  const reply = `About a third of last year's growth.\n\n<walnut-card thread="${pear}" state="answered" title="${PEAR}"/>`
  await turnEnds(rows, reply)
  await settled(pear)
}, 60_000)
afterAll(async () => {
  for (const r of ['file', 'group', 'join'] as const) setAuditReadOverride(r, null)
  delete process.env.WALNUT_LAYERS_AUTO_SETTLE_MS
  delete process.env.WALNUT_FOR_NOW_JUDGE_MS
  await stopFlow()
})

describe('the node\'s word comes first', () => {
  it('1. a thread his message opened is read only after the turn that answers it, then placed', async () => {
    const { rows, id } = await asks('Which saw for the pear tree branches?')
    expect((await thread(id)).forNow).toBeTruthy()
    // The turn runs: Walnut does not read it yet.
    await new Promise((r) => setTimeout(r, 300))
    expect(calls.filter((c) => c.read === 'file')).toEqual([])
    await turnEnds(rows, `A fine-toothed pruning saw.\n\n<walnut-card thread="${id}" state="answered" title="Pear tree saw"/>`)
    await vi.waitFor(async () => expect((await thread(id)).branchOf).toMatchObject({ id: pear, by: 'agent', via: 'walnut' }), { timeout: 20_000, interval: 100 })
    expect(calls.filter((c) => c.read === 'file').map((c) => newTitle(c.input))).toEqual(['Pear tree saw', 'Pear tree saw', 'Pear tree saw'])
    expect((await thread(id)).layersRead).toBeTruthy()
  }, 60_000)

  it('2. the turn keeps it apart: neither read places it', async () => {
    const before = calls.length
    const { rows, id } = await asks('Who first grew pear trees in Europe?')
    await turnEnds(rows, `Probably the Greeks.\n\n<walnut-card thread="${id}" state="answered" title="Pear tree history" apart="the history of pear trees, not the winter cut"/>`)
    await settled(id)
    expect((await thread(id)).apart?.reason).toBe('the history of pear trees, not the winter cut')
    await new Promise((r) => setTimeout(r, 300))
    expect(calls.slice(before).filter((c) => c.read === 'file')).toEqual([])
    // A thread no read judged yet (written straight to the store) makes the set new: the group read
    // sees the kept-apart one beside the pear thread, the stand-in groups every pear thread, and only the new one goes.
    const at = new Date().toISOString()
    const mulch: OrgThread = { id: 'th-0000000a11c4', title: 'Pear tree mulch', state: 'answered', createdAt: at, updatedAt: at, by: 'human', messages: [{ id: 'tm-0000000a11c4', at, text: 'Mulch for the pear tree?', via: 'chat' }], reply: 'Bark mulch.' }
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, mulch] }, out: null }))
    await groupAllNodes()
    expect(calls.slice(before).some((c) => c.read === 'group' && c.input.includes('Pear tree history'))).toBe(true)
    expect((await thread(mulch.id)).branchOf).toMatchObject({ id: pear, via: 'walnut' })
    expect((await thread(id)).branchOf).toBeUndefined()
  }, 60_000)

  it('3. a thread Walnut placed that the turn keeps apart loses that parent, and the no is kept', async () => {
    const { rows, id } = await asks('When does the sap rise in the pear tree?')
    // As an older build would have done: Walnut placed it while the turn ran.
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, branchOf: { id: pear, name: PEAR, by: 'agent', at: new Date().toISOString(), via: 'walnut' as const } } : t)) }, out: null }))
    await turnEnds(rows, `In early spring.\n\n<walnut-card thread="${id}" state="answered" title="Pear sap" apart="when sap rises in general, not the cut"/>`)
    await settled(id)
    const t = await thread(id)
    expect(t.apart).toBeTruthy()
    expect(t.branchOf).toBeUndefined()
    expect(t.branchRefused?.apart).toContain(pear)
  }, 60_000)

  it('4. a session\'s take-out, or its move elsewhere, of a thread Walnut placed is final too', async () => {
    const saw = (await threads()).find((t) => t.title === 'Pear tree saw')!
    expect(saw.branchOf?.via).toBe('walnut')
    // Untracked (by agent, the same writer name as Walnut's): still a no.
    await patchThread(flow.taskId, saw.id, { branch_of: '' }, 'agent')
    const out = await thread(saw.id)
    expect(out.branchOf).toBeUndefined()
    expect(out.branchRefused?.apart).toContain(pear)
    // A new thread makes the set new; the group read groups every pear thread, and the saw stays out.
    const { rows, id } = await asks('Should I seal the pear tree cuts?')
    await turnEnds(rows, `Not needed on small cuts.\n\n<walnut-card thread="${id}" state="answered" title="Pear cut sealing"/>`)
    await vi.waitFor(async () => expect((await thread(id)).branchOf?.via).toBe('walnut'), { timeout: 20_000, interval: 100 })
    // His session puts the sealing thread under another thread of its own: the no of the pear parent is kept.
    const other = (await threads()).find((t) => t.title === 'Pear tree history')!
    await patchThread(flow.taskId, id, { branch_of: other.id }, `task:${flow.taskId}`)
    const moved = await thread(id)
    expect(moved.branchOf).toMatchObject({ id: other.id, via: 'said' })
    expect(moved.branchRefused?.apart).toContain(pear)
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((t: OrgThread) => { const { layersRead: _r, ...rest } = t; return rest as OrgThread }) }, out: null }))
    await groupAllNodes()
    expect((await thread(saw.id)).branchOf).toBeUndefined()
    expect((await thread(id)).branchOf?.id).toBe(other.id)
  }, 60_000)

  it('5. a session\'s branch_was naming Walnut is its own placement and never clears his no; a person\'s Undo is Walnut\'s', async () => {
    const at = new Date().toISOString()
    const row: OrgThread = { id: 'th-0000000b0a75', title: 'Pear tree ladder', state: 'answered', createdAt: at, updatedAt: at, by: 'human', messages: [{ id: 'tm-0000000b0a75', at, text: 'Which ladder for the pear tree?', via: 'chat' }], reply: 'A tripod ladder.', branchOf: { id: pear, name: PEAR, by: 'agent', at, via: 'walnut' } }
    await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, row] }, out: null }))
    // He takes Walnut's row out: his no names the pear thread.
    await patchThread(flow.taskId, row.id, { branch_of: '' }, 'human')
    expect((await thread(row.id)).branchRefused?.apart).toContain(pear)
    const walnutWas = { by: 'agent', at, via: 'walnut' }
    // The node's session sends the Undo's body through the route: refused by nobody, written as its own.
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${row.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify({ branch_of: pear, branch_was: walnutWas }) })
    expect(res.status, await res.clone().text()).toBe(200)
    const bySession = await thread(row.id)
    expect(bySession.branchOf).toMatchObject({ id: pear, by: `task:${flow.taskId}`, via: 'said' })
    expect(bySession.branchRefused?.apart).toContain(pear)
    // The same at the store, by an untracked caller (the writer name Walnut's own placements carry).
    await patchThread(flow.taskId, row.id, { branch_of: '' }, 'agent')
    await patchThread(flow.taskId, row.id, { branch_of: pear, branch_was: walnutWas as never }, 'agent')
    expect((await thread(row.id)).branchOf).toMatchObject({ id: pear, by: 'agent', via: 'said' })
    expect((await thread(row.id)).branchRefused?.apart).toContain(pear)
    // His own Undo of taking Walnut's row out: Walnut's placement back, his no of it gone.
    await patchThread(flow.taskId, row.id, { branch_of: '' }, 'human')
    const back = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${row.id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ branch_of: pear, branch_was: walnutWas }) })
    expect(back.status, await back.clone().text()).toBe(200)
    const undone = await thread(row.id)
    expect(undone.branchOf).toMatchObject({ id: pear, by: 'agent', via: 'walnut' })
    expect(undone.branchRefused?.apart ?? []).not.toContain(pear)
  }, 60_000)
})
