/**
 * The node's own word on a thread comes first and always wins over Walnut's placing under parents
 * (experiment threads_layers_auto, src/core/org/thread-layers-auto.ts; 2026-12-02 review). On a
 * real server, the real card-line path (tests/helpers/reply-card-flow.ts): he types, the CLI takes
 * the line, the turn ends.
 *
 *   1. a thread Walnut placed that the turn keeps apart loses that parent, and the no is kept;
 *   2. only a person's Undo holds Walnut's key: a session's `branch_was` naming Walnut, at the route
 *      or at the store, is written as the session's own placement and never clears his no.
 * Walnut never places a thread holding his words by its own read (thread-agent-files.ts holdsHisWords,
 * since 2026-12-19 for everyone), so the cases of its reads placing a thread his message opened are gone.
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
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { cliTakes, filedUnderNow, flow, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-00000000f0b2'
const threads = async () => (await readThreads(flow.taskId)).threads
const thread = async (id: string) => (await threads()).find((t) => t.id === id)!
async function asks(text: string) { await say(text); const rows = await cliTakes(); return { rows, id: await filedUnderNow(rows[0]!) } }
const settled = (id: string) => vi.waitFor(async () => expect((await thread(id)).forNow).toBeUndefined(), { timeout: 20_000, interval: 100 })

/** The model's stand-ins: a file read puts any pear question under the pear thread; the group read groups every pear thread under it. */
const calls: Array<{ read: string; input: string }> = []
const noOf = (input: string, title: string) => new RegExp(`T(\\d+) \\(opened[^\\n]*\\n  Title: ${title}`).exec(input)?.[1]
const newTitle = (input: string) => /NEW \(opened[^\n]*\n {2}Title: (.*)/.exec(input)?.[1] ?? ''
let pear = ''
const PEAR = 'Pear tree winter cut'

beforeAll(async () => {
  process.env.WALNUT_LAYERS_AUTO_SETTLE_MS = '20'
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Orchard' })
  await setTag(true, { threads_kept_by_walnut: true, threads_one_matter: true, threads_layers: true, threads_layers_auto: true })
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
  const { rows, id } = await asks('How far back should I cut the pear tree this winter?')
  pear = id
  const reply = `About a third of last year's growth.\n\n<walnut-card thread="${pear}" state="answered" title="${PEAR}"/>`
  await turnEnds(rows, reply)
  await settled(pear)
}, 60_000)
afterAll(async () => {
  for (const r of ['file', 'group'] as const) setAuditReadOverride(r, null)
  delete process.env.WALNUT_LAYERS_AUTO_SETTLE_MS
  await stopFlow()
})

describe('the node\'s word comes first', () => {
  it('1. a thread Walnut placed that the turn keeps apart loses that parent, and the no is kept', async () => {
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

  it('2. a session\'s branch_was naming Walnut is its own placement and never clears his no; a person\'s Undo is Walnut\'s', async () => {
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
