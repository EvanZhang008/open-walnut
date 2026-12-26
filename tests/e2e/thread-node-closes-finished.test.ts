/**
 * A node closes its own finished thread with its reason, on a real server (experiment
 * threads_node_closes_finished, src/core/org/thread-node-close.ts):
 *
 *   Herb VP (a session) answers his question on its Threads, he never reacts.
 *   1. off: its close is refused (not_reacted), as before;
 *   2. on: a close with no reason is refused and names close_why; with close_why it closes, the
 *      Threads API shows it closed with its reason, drawn in Done, and nothing of his marked read;
 *   3. a thread waiting on his decision, and one with his question still unanswered, are refused
 *      and stay open;
 *   4. what thread_get reads as answered with none unanswered closes (2026-12-16: old cards were
 *      refused while the read said answered, 0 unanswered), and what it counts as unanswered is
 *      refused naming the message and the call that answers it, which then lets the close through;
 *   5. his question with only holding words, the summary written after it (one message, and six),
 *      reads 0 unanswered and closes with nothing written but the close; a summary from before his
 *      question still leaves it owed and refused;
 *   6. a thread hanging under another one closes the same way, however it was hung there, its parent
 *      untouched; his decision and his unanswered question are refused under a parent too.
 *
 * What's real: server, bus, task store, threads store, the thread routes. Mocked: constants, the
 * daemon (MockDaemon), the CLI.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-node-closes'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { ensureMainTask, ensureProjectLead } from '../../src/core/org/org-store.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { nodeClosesNow } from '../../src/core/org/thread-node-close.js'
import { threadGroupOf } from '../../src/core/org/thread-groups.js'
import { threadsLayersNow } from '../../src/core/org/thread-layers.js'
import { BRANCH_VIAS } from '../../src/core/org/thread-layers-view.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { executeOp } from '../../src/ops/index.js'
import { threadRow } from '../../src/ops/org-answer-shapes.js'

let server: Server
let daemon: MockDaemon
let port: number
let vp: { taskId: string; sid: string }
const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p.startsWith('/api/') ? '' : '/api/v1'}${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

async function nodeCloses(on: boolean): Promise<void> {
  expect((await api('PUT', '/api/config', { experimental: { threads_node_closes_finished: on } })).status).toBe(200)
  await vi.waitFor(() => { expect(nodeClosesNow()).toBe(on) }, { timeout: 30_000, interval: 100 })
}

/** His question on the VP's Threads, as Walnut files what he types, and the VP's answer on its card. */
async function answeredThread(text: string, answer: string): Promise<OrgThread> {
  const filed = await api<{ thread: OrgThread }>('POST', `/tasks/${vp.taskId}/threads`, { text })
  expect(filed.status).toBeLessThan(300)
  const r = await api<{ thread: OrgThread }>('PATCH', `/tasks/${vp.taskId}/threads/${filed.json.thread.id}`, { reply: answer, state: 'answered' }, vp.sid)
  expect(r.status, JSON.stringify(r.json)).toBe(200)
  expect(r.json.thread.state).toBe('answered')
  return r.json.thread
}

const close = (id: string, body: Record<string, unknown>) => api<{ thread?: OrgThread; error?: string; code?: string; message?: string }>('PATCH', `/tasks/${vp.taskId}/threads/${id}`, body, vp.sid)
const stored = async (id: string) => (await readThreads(vp.taskId)).threads.find((t) => t.id === id)!
type Kept = { text: string; at: string; answer?: { text: string; at: string }; replies?: Array<{ text: string; at: string; acted?: { at: string; how: string } }> }
const acts = (t: OrgThread) => (t.messages as Kept[]).flatMap((m) => (m.replies ?? []).map((r) => r.acted))
/** Every reply he has not acted on, acknowledged by him while the card stays open (as the store holds it): an answer he has not read keeps its card open (2026-12-26). */
async function hisAck(id: string): Promise<void> {
  const acted = { at: new Date().toISOString(), how: 'ack' }
  await writeThreadsFor(vp.taskId, (cur) => ({ out: null, file: { ...cur, threads: cur.threads.map((t) => (t.id !== id ? t : { ...t, messages: (t.messages as Kept[]).map((m) => ({ ...m, ...(m.replies ? { replies: m.replies.map((r) => (r.acted ? r : { ...r, acted })) } : {}) })) } as unknown as OrgThread)) } }))
}
const words = (t: OrgThread) => (t.messages as Kept[]).map((m) => [m.text, m.at, m.answer?.text, m.answer?.at, ...(m.replies ?? []).flatMap((r) => [r.text, r.at])])

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  daemon.setCliCommand(MOCK_CLI)
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  await ensureMainTask()
  const lead = await ensureProjectLead('Herbs')
  const sid = (await sessionRunner.startSession({ taskId: lead.id, cwd: WALNUT_HOME, message: 'Ready', project: 'Herbs', preassignedSessionId: randomUUID() })).claudeSessionId
  await untilSessionSettled(sid)
  vp = { taskId: lead.id, sid }
}, 150_000)

afterAll(async () => {
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon?.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('a node closes its own finished thread', () => {
  it('off: the close of an answer he never reacted to is refused, as before', async () => {
    await nodeCloses(false)
    const t = await answeredThread('Which basil survives a cold balcony?', 'Thai basil, potted, moved indoors under 10 C; two pots ordered.')
    const r = await close(t.id, { close: 'acked', close_why: 'The pots came and are on the sill.' })
    expect(r.status).toBe(409)
    expect(r.json).toMatchObject({ error: { code: 'no_answer' } })
    expect((await stored(t.id)).closed).toBeUndefined()
  }, 60_000)

  it('on: refused while he has not read the answer; acknowledged, it closes with its reason into Done', async () => {
    await nodeCloses(true)
    const t = await answeredThread('Do the mint cuttings need a cover?', 'No cover: a jar of water on the sill roots them in ten days.')
    for (const more of [{}, { close_why: 'The cuttings rooted and are potted.' }]) {
      const refused = await close(t.id, { close: 'acked', ...more })
      expect([refused.status, refused.json]).toMatchObject([409, { error: { code: 'no_answer' } }])
    }
    expect((await stored(t.id)).closed).toBeUndefined()
    await hisAck(t.id)
    const before = await stored(t.id)
    const r = await close(t.id, { close: 'acked', close_why: 'The cuttings rooted and are potted.' })
    expect(r.status, JSON.stringify(r.json)).toBe(200)
    const listed = (await api<{ threads: OrgThread[] }>('GET', `/tasks/${vp.taskId}/threads`)).json.threads.find((x) => x.id === t.id)!
    expect(listed.closed).toMatchObject({ how: 'acked', by: `task:${vp.taskId}`, why: 'The cuttings rooted and are potted.' })
    // The Done group is not drawn here (the server): Closed, never back in For your information.
    expect(threadGroupOf(listed as never, false)).toBe('done')
    // His own Acknowledge stays his, and every word is as it was.
    const after = await stored(t.id)
    expect(acts(after)).toEqual(acts(before))
    expect(acts(after).map((a) => a?.how)).toEqual(acts(after).map(() => 'ack'))
    expect(words(after)).toEqual(words(before))
  }, 60_000)

  it('on: a thread waiting on his decision, and one with his question unanswered, are refused and stay open', async () => {
    await nodeCloses(true)
    const t = await answeredThread('Should the rosemary go in the bed or a pot?', 'A pot: the bed stays wet all winter.')
    // His decision waiting on the card (written as the store holds one, without the ask checks).
    await writeThreadsFor(vp.taskId, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id === t.id ? { ...x, state: 'needs' as const, options: [{ id: 'o1', label: 'Pot' }, { id: 'o2', label: 'Bed' }] } : x)) }, out: null }))
    const needs = await close(t.id, { close: 'dropped', close_why: 'No longer needed.' })
    expect(needs.status).toBe(409)
    expect(JSON.stringify(needs.json)).toContain('waits on his decision')
    expect((await stored(t.id)).closed).toBeUndefined()

    const asked = await api<{ thread: OrgThread }>('POST', `/tasks/${vp.taskId}/threads`, { text: 'How often should the thyme be watered?' })
    const open = await close(asked.json.thread.id, { close: 'acked', close_why: 'Watering is on the schedule.' })
    expect(open.status).toBe(409)
    expect(JSON.stringify(open.json)).toContain('no answer yet')
    expect((await stored(asked.json.thread.id)).closed).toBeUndefined()
  }, 60_000)

  it('on: the read and the close agree; a refusal names the message and the call that answers it', async () => {
    await nodeCloses(true)
    const node = `task:${vp.taskId}` as const
    const T = Date.now() - 5 * 86_400_000
    const iso = (sec: number) => new Date(T + sec * 1000).toISOString()
    const card = (id: string, messages: unknown[], extra: Record<string, unknown> = {}) => ({
      id, title: 'Pea rows', state: 'answered', createdAt: iso(0), updatedAt: iso(300), by: node,
      reply: 'Sow the peas in March, two rows 40 cm apart; the netting is up.', replyAt: iso(300), reply_by: node, messages, ...extra,
    })
    const said = (id: string, sec: number, text: string, answer?: Record<string, unknown>) => ({ id, at: iso(sec), text, via: 'chat', ...(answer ? { answer: { at: iso(sec + 20), text: 'Two rows, 40 cm apart.', ...answer } } : {}) })
    const shapes = [
      // Holding words under an older question, the node's summary written past them.
      card('th-0e2e0c0c0c01', [said('tm-0e2e0c000001', 0, 'When do the peas go in?', { interim: true, text: 'Checking the frost dates now.', at: iso(10) }), said('tm-0e2e0c000002', 60, 'How far apart are the rows?', {})]),
      // A decision a task once asked, the thread answered since.
      card('th-0e2e0c0c0c02', [said('tm-0e2e0c000003', 0, 'Netting or canes for the peas?', {})], { askOwner: { task: 'task-canes', at: iso(30), ask: 'Netting or canes?' } }),
      // A question sent while a turn ran, its answer filed under the one before it, the summary older.
      card('th-0e2e0c0c0c03', [said('tm-0e2e0c000004', 0, 'Which pea variety climbs best?', { at: iso(60) }), said('tm-0e2e0c000005', 30, 'And will they need watering daily?')], { replyAt: iso(-60) }),
    ]
    await writeThreadsFor(vp.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...(shapes as unknown as OrgThread[])] }, out: null }))
    const read = async (id: string) => {
      const out = await executeOp('thread_get', { id }, { apiBase: `http://127.0.0.1:${port}`, origin: '__local__', callerMode: 'session', callerSid: vp.sid })
      expect(out.ok, JSON.stringify(out)).toBe(true)
      return String((out.result as { outcome?: string }).outcome)
    }
    for (const id of ['th-0e2e0c0c0c01', 'th-0e2e0c0c0c02']) {
      expect(await read(id)).not.toContain('with no answer yet')
      await hisAck(id)
      const r = await close(id, { close: 'acked', close_why: 'Sown and netted.' })
      expect(r.status, `${id} ${JSON.stringify(r.json)}`).toBe(200)
      expect((await stored(id)).closed).toMatchObject({ how: 'acked', why: 'Sown and netted.' })
    }
    const owed = 'th-0e2e0c0c0c03'
    expect(await read(owed)).toContain('1 with no answer yet')
    const refused = await close(owed, { close: 'acked', close_why: 'Sown and netted.' })
    expect(refused.status).toBe(409)
    const words = JSON.stringify(refused.json)
    expect(words).toContain('tm-0e2e0c000005')
    expect(words).toContain('state\\":\\"done')
    expect((await stored(owed)).closed).toBeUndefined()
    // The call it names: a summary after his question answers it; then the close goes through.
    expect((await close(owed, { reply: 'Water every other day until they flower.', state: 'answered' })).status).toBe(200)
    expect(await read(owed)).not.toContain('with no answer yet')
    await hisAck(owed)
    expect((await close(owed, { close: 'acked', close_why: 'Sown and netted.' })).status).toBe(200)
  }, 60_000)

  it('on: his question with only holding words, the summary rewritten after it, reads answered and closes with nothing else written', async () => {
    // 2026-12-16: three answered cards, each summary written after his message, read 1, 6 and 2
    // unanswered and were refused "only your holding words"; the call the refusal named would have put
    // a card he had read back in his unread.
    await nodeCloses(true)
    const node = `task:${vp.taskId}` as const
    const T = Date.now() - 6 * 86_400_000
    const iso = (sec: number) => new Date(T + sec * 1000).toISOString()
    const RESULT = 'Sow the peas in March, two rows 40 cm apart; the netting is up.'
    const held = (id: string, sec: number, text: string, after = 10) => ({ id, at: iso(sec), text, via: 'chat', answer: { at: iso(sec + after), text: `Checking bed ${id.slice(-2)} now.`, part: true, interim: true } })
    // The summary as a turn's status line writes it (its time is the line's), after his messages.
    const card = (id: string, messages: unknown[], replyAt: number) => ({
      id, title: 'Pea rows', state: 'answered', createdAt: iso(0), updatedAt: iso(replyAt), by: node,
      reply: RESULT, replyAt: iso(replyAt), reply_by: node, lineReplyAt: iso(replyAt), messages,
    })
    const one = card('th-0e2e0d0d0d01', [held('tm-0e2e0d000001', 0, 'When do the peas go in?')], 300)
    const six = card('th-0e2e0d0d0d02', [0, 1, 2, 3, 4, 5].map((i) => held(`tm-0e2e0d00001${i}`, i * 600, `Which bed takes row ${i + 1}?`)), 4_000)
    // Still owed: holding words, and the summary from before his question.
    const before = card('th-0e2e0d0d0d03', [held('tm-0e2e0d000021', 600, 'Is the compost ready to spread?')], 300)
    await writeThreadsFor(vp.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...([one, six, before] as unknown as OrgThread[])] }, out: null }))
    const listed = async (id: string) => (await api<{ threads: Array<OrgThread & { unread?: unknown }> }>('GET', `/tasks/${vp.taskId}/threads`)).json.threads.find((x) => x.id === id)!
    const read = async (id: string) => {
      const out = await executeOp('thread_get', { id }, { apiBase: `http://127.0.0.1:${port}`, origin: '__local__', callerMode: 'session', callerSid: vp.sid })
      expect(out.ok, JSON.stringify(out)).toBe(true)
      return String((out.result as { outcome?: string }).outcome)
    }
    for (const id of [one.id, six.id]) {
      const view = await listed(id)
      expect(threadRow(view as never).unanswered, id).toBe(0)
      expect(await read(id)).not.toContain('with no answer yet')
      await hisAck(id)
      const was = await stored(id)
      const r = await close(id, { close: 'acked', close_why: 'Sown and netted.' })
      expect(r.status, `${id} ${JSON.stringify(r.json)}`).toBe(200)
      const after = await stored(id)
      expect(after.closed).toMatchObject({ how: 'acked', why: 'Sown and netted.' })
      // Nothing but the close and what it handled: his messages, the summary and its time as they were; no reaction.
      expect(words(after)).toEqual(words(was))
      // The holding words only told him (or were numbered as read); none is left to read, and the close changed none.
      expect(acts(after).every((a) => ['told', 'legacy', 'ack'].includes(a?.how ?? ''))).toBe(true)
      expect({ reply: after.reply, replyAt: after.replyAt, reply_by: after.reply_by }).toEqual({ reply: was.reply, replyAt: was.replyAt, reply_by: was.reply_by })
      expect(after.known).toBeUndefined()
      expect(after.reactedAt).toBeUndefined()
      // Never back in his unread: the card's unread entries as they were.
      expect((await listed(id)).unread ?? []).toEqual(view.unread ?? [])
    }
    expect(threadRow((await listed(before.id)) as never).unanswered).toBe(1)
    expect(await read(before.id)).toContain('1 with no answer yet')
    const refused = await close(before.id, { close: 'acked', close_why: 'Compost spread.' })
    expect(refused.status).toBe(409)
    expect(JSON.stringify(refused.json)).toContain('tm-0e2e0d000021')
    expect((await stored(before.id)).closed).toBeUndefined()
  }, 60_000)

  it('on: a thread hanging under another closes as a plain one does, however it was hung there', async () => {
    // 2026-12-17: a node reported its finished close refused (not_reacted) on a sub-thread while the
    // same call closed its plain threads. Not reproduced on any switch set, so the rule is held here:
    // every way a thread hangs under a parent (BRANCH_VIAS, read from the source) takes the finished
    // close through the op, the parent stays as it was, and what protects him is still refused.
    await nodeCloses(true)
    expect((await api('PUT', '/api/config', { experimental: { threads_layers: true, threads_branch_keeps_parent: true } })).status).toBe(200)
    await vi.waitFor(() => { expect(threadsLayersNow()).toBe(true) }, { timeout: 30_000, interval: 100 })
    const node = `task:${vp.taskId}` as const
    const T = Date.now() - 4 * 86_400_000
    const iso = (sec: number) => new Date(T + sec * 1000).toISOString()
    const op = (args: Record<string, unknown>) => executeOp('thread_update', args, { apiBase: `http://127.0.0.1:${port}`, origin: '__local__', callerMode: 'session', callerSid: vp.sid })
    const WHY = 'The canes are tied in.'
    const who: Record<string, string> = { said: node, split: node, moved: 'human', walnut: 'agent' }
    expect(Object.keys(who).sort()).toEqual([...BRANCH_VIAS].sort())
    let n = 0
    /** A parent still at work and a thread under it, answered with nothing owed; `sub` changes the thread under it. */
    const pair = async (branch: Record<string, unknown>, sub: Record<string, unknown> = {}) => {
      n += 1
      const parent = { id: `th-0e2e0f0f0a${n.toString(16).padStart(2, '0')}`, title: `Orchard rows ${n}`, state: 'working', createdAt: iso(0), updatedAt: iso(30), by: node,
        messages: [{ id: `tm-0e2e0f0a00${n.toString(16).padStart(2, '0')}`, at: iso(0), text: `Plan the orchard rows of bed ${n}.`, via: 'chat', answer: { at: iso(30), text: 'Drawing the rows now.', interim: true } }] }
      const under = { id: `th-0e2e0f0f0b${n.toString(16).padStart(2, '0')}`, title: `Trellis canes ${n}`, state: 'answered', createdAt: iso(100), updatedAt: iso(300), by: node,
        reply: 'Two more canes hold the trellis; they are tied in.', replyAt: iso(300), reply_by: node,
        messages: [{ id: `tm-0e2e0f0b00${n.toString(16).padStart(2, '0')}`, at: iso(100), text: `How many canes does trellis ${n} need?`, via: 'chat', answer: { at: iso(120), text: 'Two more canes.' } }],
        branchOf: { id: parent.id, at: iso(310), ...branch }, ...sub }
      await writeThreadsFor(vp.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...([parent, under] as unknown as OrgThread[])] }, out: null }))
      return { parent: parent.id, under: under.id }
    }
    for (const via of BRANCH_VIAS) {
      const made = await pair({ via, by: who[via] })
      await hisAck(made.under)
      const out = await op({ id: made.under, close: 'acked', close_why: WHY })
      expect(out.ok, `hung by ${via}: ${JSON.stringify(out)}`).toBe(true)
      expect((await stored(made.under)).closed, via).toMatchObject({ how: 'acked', by: node, why: WHY })
      const parent = await stored(made.parent)
      expect({ closed: parent.closed, state: parent.state }, via).toEqual({ closed: undefined, state: 'working' })
    }
    // Hung there through the op itself, on a thread filed and answered through the routes.
    const root = await api<{ thread: OrgThread }>('POST', `/tasks/${vp.taskId}/threads`, { text: 'Plan the whole herb bed by the south wall.' })
    const sub = await answeredThread('Which mint goes at the edge of the herb bed?', 'Spearmint, in a sunk pot so it cannot spread.')
    const hung = await op({ id: sub.id, branch_of: root.json.thread.id })
    expect(hung.ok, JSON.stringify(hung)).toBe(true)
    expect((await stored(sub.id)).branchOf?.id).toBe(root.json.thread.id)
    await hisAck(sub.id)
    const closed = await op({ id: sub.id, close: 'acked', close_why: 'The mint is potted.' })
    expect(closed.ok, JSON.stringify(closed)).toBe(true)
    expect((await stored(sub.id)).closed).toMatchObject({ how: 'acked', why: 'The mint is potted.' })
    expect(JSON.stringify(closed)).not.toContain('was closed already')
    // The reported call, as it turned out (read by shape on the record): the thread was closed already,
    // another way, and still read answered. Closing it again refuses nothing and writes nothing; the
    // receipt says it was closed already, by whom and how, and that this reason was not kept.
    const again = await op({ id: sub.id, close: 'dropped', close_why: 'No longer needed.' })
    expect(again.ok, JSON.stringify(again)).toBe(true)
    expect(JSON.stringify(again)).toContain(`was closed already (acked, by ${node}`)
    expect(JSON.stringify(again)).toContain('this call closed nothing and its close_why was not kept')
    expect((await stored(sub.id)).closed).toMatchObject({ how: 'acked', why: 'The mint is potted.' })
    // Words sent beside such a close go by the rules of a closed thread: on one he closed himself, refused.
    const his = await answeredThread('Is the mint watered?', 'Watered this morning.')
    expect((await api('PATCH', `/tasks/${vp.taskId}/threads/${his.id}`, { close: 'acked' })).status).toBe(200)
    const onHis = await op({ id: his.id, close: 'acked', close_why: 'The mint is watered.', reply: 'The mint was watered this morning and again at dusk.' })
    expect(onHis.ok).toBe(false)
    expect(String((onHis as { message?: string }).message)).toContain('the user closed it himself')
    expect((await stored(his.id)).closed).toMatchObject({ how: 'acked', by: 'human' })
    expect((await stored(his.id)).reply).not.toContain('at dusk')
    // What protects him holds under a parent too: his decision, and his question with no answer.
    const needs = await pair({ via: 'said', by: node }, { state: 'needs', options: [{ id: 'o1', label: 'Canes' }, { id: 'o2', label: 'Netting' }] })
    const waits = await op({ id: needs.under, close: 'dropped', close_why: WHY })
    expect(waits.ok).toBe(false)
    expect(String((waits as { message?: string }).message)).toContain('waits on his decision')
    const owed = await pair({ via: 'said', by: node }, { replyAt: iso(50), messages: [{ id: 'tm-0e2e0f0c0001', at: iso(100), text: 'How many canes does the last trellis need?', via: 'chat' }] })
    const unanswered = await op({ id: owed.under, close: 'acked', close_why: WHY })
    expect(unanswered.ok).toBe(false)
    expect(String((unanswered as { message?: string }).message)).toContain('no answer yet')
    for (const id of [needs.under, owed.under]) expect((await stored(id)).closed, id).toBeUndefined()
  }, 90_000)
})
