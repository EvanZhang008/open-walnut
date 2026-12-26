/**
 * Any task writes any thread, whoever holds it (2026-12-19, the user: "No just keep it simple every
 * task can change the thread status"; 2026-12-21: no rule of its own keeps a write off another
 * task's thread), on a real server with only the CLI faked (src/core/org/card-line-below.ts,
 * reply-card-stop.ts, routes/org-threads-v1.ts thread_update, thread-tree-merge.ts mergeAcrossNodes).
 *
 * A task's reply holds card lines for threads of another task that is neither above nor below it:
 *   - a state line for an open thread there is written there, by the writer, on a card waiting on
 *     his decision too, at the Stop check and at the turn's end;
 *   - a line for an id no node holds is `gone`, as before;
 * and the writer's thread_update closes that other task's thread as finished with close_why. Also: a
 * close and a merge on his words by line, his words read where he wrote them (the writer's chat); a
 * merge by thread_update on the holder, and into a thread of another node (the thread moves there
 * first); a supersedes of the other task's decision waiting on him; a line on an id merged there; the
 * holder hearing what was written, and its next line on a thread the writer closed reading who closed it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-card-line-any-holder'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file plays the session's CLI itself, so the server's runner takes no row here (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return { ...real, markProcessing: (async () => []) as typeof real.markProcessing }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { threadsKeptNow } from '../../src/core/org/threads-kept.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { nodeClosesNow } from '../../src/core/org/thread-node-close.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../src/core/org/reply-card.js'
import { resetCardNudges } from '../../src/core/org/reply-card-stop.js'
import { resetCarded } from '../../src/core/sessions/status-thread-carded.js'
import { executeOp } from '../../src/ops/executor.js'
import { ridingLine } from '../../src/core/sessions/status-riding.js'
import { holderToldKey } from '../../src/core/org/thread-holder-told.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'
import '../../src/ops/index.js'

const SID = '55555555-5555-6666-7777-0000000a11e1'
let base = ''
let taskId = ''
let otherId = ''
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

const OWN = 'th-a11e0001'
const PUMP = 'th-a11e0002'
const PADS = 'th-a11e0003'
const NOBODY = 'th-a11e00ff'
const KETTLE = 'th-a11e0004'
const LILY1 = 'th-a11e0005'
const LILY2 = 'th-a11e0006'
const REED1 = 'th-a11e0007'
const REED2 = 'th-a11e0008'
const BEDS = 'th-a11e0009'
const FERN = 'th-a11e000a'
const SID2 = '55555555-5555-6666-7777-0000000a11e2'
const CLOSE_WORDS = 'the kettle pond card is done now, close it'
const COMBINE_WORDS = 'lily pads one and two are one subject, combine them'
const MOSS = 'th-a11e000b'
const HEDGE = 'th-a11e000c'
const THIRD_WORDS = 'the pond moss and the orchard hedge moss are one subject, combine them'
let thirdId = ''

/** The writer's own thread, nothing of his unanswered on it. */
const own = (): OrgThread[] => [
  { id: OWN, title: 'Compost heap', titled: true, state: 'working', reply: 'Turning it weekly.', replyAt: ago(30), createdAt: ago(40), updatedAt: ago(30), by: 'task:x',
    messages: [{ id: 'tm-a11e0001', at: ago(40), text: 'How often should the heap be turned?', via: 'chat', answer: { text: 'Weekly in summer.', at: ago(30) } },
      // His words about the other task's threads, said in this task's chat.
      { id: 'tm-a11e0011', at: ago(3), text: CLOSE_WORDS, via: 'chat' },
      { id: 'tm-a11e0012', at: ago(2), text: COMBINE_WORDS, via: 'chat' },
      { id: 'tm-a11e0013', at: ago(1), text: THIRD_WORDS, via: 'chat' }] },
] as OrgThread[]

const plain = (id: string, title: string, text: string, n: number): OrgThread => ({ id, title, titled: true, state: 'working', reply: `Looking at the ${title.toLowerCase()}.`, replyAt: ago(30), createdAt: ago(50), updatedAt: ago(30), by: 'task:y',
  messages: [{ id: `tm-a11e00${20 + n}`, at: ago(50), text, via: 'chat', answer: { text: 'Looking.', at: ago(30) } }] }) as OrgThread

/** The other task's threads: one open, one waiting on his decision. */
const others = (): OrgThread[] => [
  { id: PUMP, title: 'Pond pump', titled: true, state: 'working', reply: 'Cleaning the filter.', replyAt: ago(20), createdAt: ago(50), updatedAt: ago(20), by: 'task:y',
    messages: [{ id: 'tm-a11e0002', at: ago(50), text: 'Is the pond pump running?', via: 'chat', answer: { text: 'Its filter is clogged: cleaning it.', at: ago(20) } }] },
  { id: PADS, title: 'Lily pads', titled: true, state: 'needs', ask: 'Thin the lily pads now or in spring?', reply: 'They cover most of the pond. I recommend now: the fish need light.',
    options: [{ id: 'o1', label: 'Now', recommended: true }, { id: 'o2', label: 'In spring' }], user_kind: 'user_own', user_kind_why: 'He tends the pond himself.',
    needsAt: ago(10), replyAt: ago(10), createdAt: ago(60), updatedAt: ago(10), by: 'task:y',
    messages: [{ id: 'tm-a11e0003', at: ago(60), text: 'Should the lily pads be thinned?', via: 'chat', answer: { text: 'Asking you below.', at: ago(10) } }] },
  plain(KETTLE, 'Kettle pond', 'Is the kettle pond still leaking?', 1),
  plain(LILY1, 'Lily pads one', 'How are the lily pads by the bridge?', 2),
  plain(LILY2, 'Lily pads two', 'And the lily pads by the reeds?', 3),
  plain(REED1, 'Reed bed', 'Do the reeds need cutting?', 4),
  plain(REED2, 'Reed cutting', 'When should the reeds be cut?', 5),
  plain(FERN, 'Fern bank', 'Should the ferns by the bank be moved?', 6),
  plain(MOSS, 'Pond moss', 'Is the moss on the pond stones a problem?', 7),
  { id: BEDS, title: 'Marsh beds', titled: true, state: 'needs', ask: 'Dig the marsh beds now or in spring?', reply: 'The marsh beds are waterlogged. I recommend spring: the soil is too wet now.',
    options: [{ id: 'o1', label: 'Spring', recommended: true }, { id: 'o2', label: 'Now' }], user_kind: 'user_own', user_kind_why: 'He digs the beds himself.',
    needsAt: ago(10), replyAt: ago(10), createdAt: ago(60), updatedAt: ago(10), by: 'task:y',
    messages: [{ id: 'tm-a11e0009', at: ago(60), text: 'When should the marsh beds be dug?', via: 'chat', answer: { text: 'Asking you below.', at: ago(10) } }] },
] as OrgThread[]

async function setFlags(): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: true, threads_node_closes_finished: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(threadsKeptNow()).toBe(true); expect(replyTagNow()).toBe(true); expect(nodeClosesNow()).toBe(true) }, { timeout: 5000 })
}

async function stop(tail: string): Promise<{ decision?: string; reason?: string }> {
  const r = await executeOp('open_items', { hook: 'stop', last_lines: tail }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { decision?: string; reason?: string } }).result
}
const on = async (node: string, id: string) => (await readThreads(node)).threads.find((t) => t.id === id)!
const fresh = () => { resetCardNudges(); resetHeldCards(); resetCarded() }

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Garden VP', project: 'Garden' })).task.id
  await updateTaskRaw(taskId, { phase: 'IN_PROGRESS', session_id: SID, org_role: 'lead' }, { source: 'test' })
  await createSessionRecord(SID, taskId, 'Garden', '/repo/garden', { title: 'Garden VP' })
  await updateSessionRecord(SID, { process_status: 'idle' })
  // Another project's task: neither above nor below the writer.
  otherId = (await addTask({ title: 'Pond VP', project: 'Pond' })).task.id
  await updateTaskRaw(otherId, { phase: 'IN_PROGRESS', session_id: SID2, org_role: 'lead' }, { source: 'test' })
  await createSessionRecord(SID2, otherId, 'Pond', '/repo/pond', { title: 'Pond VP' })
  await updateSessionRecord(SID2, { process_status: 'idle' })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${taskId}.json`), JSON.stringify({ version: 1, taskId, threads: own() }))
  await fs.writeFile(path.join(dir, `${otherId}.json`), JSON.stringify({ version: 1, taskId: otherId, threads: others() }))
  // A third project's task, for a merge whose two threads live on two nodes, neither of them the writer.
  thirdId = (await addTask({ title: 'Orchard VP', project: 'Orchard' })).task.id
  await updateTaskRaw(thirdId, { phase: 'IN_PROGRESS', org_role: 'lead' }, { source: 'test' })
  await fs.writeFile(path.join(dir, `${thirdId}.json`), JSON.stringify({ version: 1, taskId: thirdId, threads: [plain(HEDGE, 'Hedge moss', 'Should the moss under the orchard hedge go?', 8)] }))
  await setFlags()
}, 30_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await settleStatusQuestion(SID, 10_000)
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a task writes a thread another, unrelated task holds', () => {
  const pumpLine = `The pump runs again: the filter was cleaned and the flow is back to full.\n\n<walnut-card thread="${PUMP}" state="answered"/>`
  const bedsLine = `He picked spring for the marsh beds: the soil is too wet now.\n\n<walnut-card thread="${BEDS}" state="answered"/>`
  const nobodyLine = `<walnut-card thread="${NOBODY}" state="working"/>`

  it('the Stop check holds back none of them: the turn\'s end writes or refuses each', async () => {
    fresh()
    const held = await stop(`x\n${pumpLine}\n${bedsLine}\n${nobodyLine}\n<walnut-card thread="${OWN}" state="needs" ask="Turn it weekly?"/>`)
    expect(held.reason ?? '').not.toContain(NOBODY)
    expect(held.reason ?? '').not.toContain(PUMP)
    expect(held.reason ?? '').not.toContain(BEDS)
  })

  it('at the turn\'s end both lines are written there by the writer, the card waiting on him moved as the line says; the unknown id is gone', async () => {
    fresh()
    const task = await getTask(taskId) as Task
    const done = await applyReplyCards({ task, sessionId: SID, reply: `${pumpLine}\n\n${bedsLine}\n${nobodyLine}` })
    const pump = await on(otherId, PUMP)
    expect(pump).toMatchObject({ state: 'answered', reply: 'The pump runs again: the filter was cleaned and the flow is back to full.' })
    expect(await on(otherId, BEDS)).toMatchObject({ state: 'answered', reply: 'He picked spring for the marsh beds: the soil is too wet now.' })
    const why = Object.fromEntries(done.refused.map((r) => [r.thread, r.reason]))
    expect(why[NOBODY]).toMatch(/is no thread Walnut holds/)
    expect(why[PUMP]).toBeUndefined()
    expect(why[BEDS]).toBeUndefined()
    // Nothing was written on the writer's own Threads for them.
    expect((await readThreads(taskId)).threads.map((t) => t.id)).toEqual([OWN])
  })

  it('the writer\'s thread_update closes that task\'s thread as finished, with close_why', async () => {
    const close = () => executeOp('thread_update', { id: PUMP, close: 'acked', close_why: 'The pump runs again; nothing is left to decide.' }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    // The answers he has not read keep it open for every writer; acknowledged by him, it closes.
    expect((await close()).ok).toBe(false)
    await writeThreadsFor(otherId, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id !== PUMP ? t : { ...t, messages: t.messages.map((m) => ({ ...m, ...(m.replies ? { replies: m.replies.map((x) => (x.acted ? x : { ...x, acted: { at: new Date().toISOString(), how: 'ack' } })) } : {}) })) } as never)) } }))
    const r = await close()
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect((await on(otherId, PUMP)).closed).toMatchObject({ how: 'acked', by: `task:${taskId}`, why: 'The pump runs again; nothing is left to decide.' })
    // His pending decision is not closed that way: the rule holds for every writer.
    const no = await executeOp('thread_update', { id: PADS, close: 'acked', close_why: 'Thinned.' }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(no.ok).toBe(false)
    expect((await on(otherId, PADS)).closed).toBeUndefined()
  })

  it('the holder hears what the writer did, and its next wip line on the thread the writer closed is that card\'s latest line, the close kept', async () => {
    expect(ridingLine(SID2, holderToldKey(PUMP))).toContain(`wrote your thread ${PUMP} "Pond pump"`)
    fresh()
    const other = await getTask(otherId) as Task
    const done = await applyReplyCards({ task: other, sessionId: SID2, reply: `<walnut-card thread="${PUMP}" state="working" summary="Checking the pump again."/>` })
    expect(done.refused.filter((r) => r.thread === PUMP)).toEqual([])
    expect(await on(otherId, PUMP)).toMatchObject({ closed: { by: `task:${taskId}`, why: expect.stringContaining('The pump runs again') }, latest: 'Checking the pump again.' })
  })

  it('a close on his words by line: his words, said in the writer\'s chat, close the other task\'s thread', async () => {
    fresh()
    const task = await getTask(taskId) as Task
    const line = `<walnut-card thread="${KETTLE}" state="done" words="${CLOSE_WORDS}"/>`
    expect(JSON.stringify(await stop(`x\n${line}`))).not.toContain('was not closed')
    const done = await applyReplyCards({ task, sessionId: SID, reply: `Closed.\n\n${line}` })
    expect(done.refused.filter((r) => r.thread === KETTLE)).toEqual([])
    const kettle = await on(otherId, KETTLE)
    expect(kettle.closed).toMatchObject({ how: 'acked', by: `task:${taskId}` })
    expect(kettle.messages.some((m) => m.text === CLOSE_WORDS)).toBe(true)
    expect(ridingLine(SID2, holderToldKey(KETTLE))).toContain('closed it')
  })

  it('a merge on his words by line goes on the holder, and a line on the merged id writes the thread it went into', async () => {
    fresh()
    const task = await getTask(taskId) as Task
    const done = await applyReplyCards({ task, sessionId: SID, reply: `Joined.\n\n<walnut-card thread="${LILY1}" merge="${LILY2}" words="${COMBINE_WORDS}"/>` })
    expect(done.refused.filter((r) => r.thread === LILY1)).toEqual([])
    expect((await on(otherId, LILY1)).mergedInto?.id).toBe(LILY2)
    fresh()
    await applyReplyCards({ task, sessionId: SID, reply: `Thinning the pads by the bridge and by the reeds together.\n\n<walnut-card thread="${LILY1}" state="working" latest="Thinning both together"/>` })
    // A working line on another task's thread is no news by its own word: its state and TL;DR are written, its words are not.
    expect(await on(otherId, LILY2)).toMatchObject({ state: 'working', latest: 'Thinning both together', reply: 'Looking at the lily pads two.' })
  })

  it('a merge by thread_update goes on the holder, and into a thread of another node too: the thread moves there first', async () => {
    const call = (args: Record<string, unknown>) => executeOp('thread_update', args, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    const r = await call({ id: REED1, merge_into: REED2, left_open: 'none' })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect((await on(otherId, REED1)).mergedInto?.id).toBe(REED2)
    expect((await readThreads(taskId)).threads.some((t) => t.id === REED2)).toBe(false)
    const across = await call({ id: FERN, merge_into: OWN, left_open: 'none' })
    expect(across.ok, JSON.stringify(across)).toBe(true)
    expect((await on(taskId, OWN)).messages.map((m) => m.text)).toContain('Should the ferns by the bank be moved?')
    expect((await on(otherId, FERN)).movedTo?.task).toBe(taskId)
  })

  // Review 2026-12-21: three nodes. The writer merges a thread of one task into a thread of another on his words,
  // said in the writer's chat: the merge lands there, and his words go with it, read where he wrote them.
  it('a merge on his words of one task\'s thread into a third task\'s: it lands there, his words with it', async () => {
    const r = await executeOp('thread_update', { id: MOSS, merge_into: HEDGE, left_open: 'none', user_words: THIRD_WORDS }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const hedge = await on(thirdId, HEDGE)
    expect(hedge.messages.map((m) => m.text)).toEqual(expect.arrayContaining(['Is the moss on the pond stones a problem?', THIRD_WORDS]))
    expect((await on(otherId, MOSS)).movedTo?.task).toBe(thirdId)
  })

  it('a supersedes of the other task\'s decision waiting on him steps it aside: the new card asks the decision', async () => {
    const r = await executeOp('thread_create', {
      title: 'Lily pads: thin them now?', from: 'task', text: 'Thin the lily pads now? I recommend it: the fish need light.',
      reply: 'Thin the lily pads now rather than in spring? I recommend now: they cover most of the pond and the fish need light. Once you pick, I thin them this week or put it down for spring.',
      options: [{ label: 'Now', recommended: true }, { label: 'In spring' }], user_kind: 'user_own', user_kind_why: 'He tends the pond himself.',
      separate_reason: 'Asked by the garden task, which now owns the pond work.', supersedes: [PADS],
    }, { apiBase: `${base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect((await on(otherId, PADS)).state).not.toBe('needs')
  })
})
