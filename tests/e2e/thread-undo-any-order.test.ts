/**
 * The guard of the class: whatever the AI merged, split, moved and noted, and whatever he wrote and
 * acknowledged in between, every Undo pressed in any order gives back what was there. Random changes over
 * three threads on two tasks, through the routes his page and a session call; then every Undo the lists
 * offer, in a random order, until none is left. Then each message, reply, number, reply-to, read mark and
 * decision is there once, in the thread it began in, and each thread has its own summary.
 *
 * The seeds are fixed, so a red run runs again the same way; the failing seed and its steps are in the message.
 * What's real: server, task store, threads store, routes. Mocked: constants. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-undo-any'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { UndoableChange } from '../../src/core/org/thread-undoable.js'

let base = ''
const T0 = Date.now()
const iso = (minAgo: number) => new Date(T0 - minAgo * 60_000).toISOString()
interface Node { id: string; sid: string }

/** A random source of its own for each seed (mulberry32). */
function dice(seed: number): (n: number) => number {
  let a = seed * 0x9e3779b1
  return (n) => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n) }
}

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, sid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${p.startsWith('/api') ? p : `/api/v1${p}`}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

let made = 0
async function node(title: string): Promise<Node> {
  made += 1
  const id = (await addTask({ title, project: 'Orchard', parent_task_id: (await ensureProjectLead('Orchard')).id } as never)).task.id
  const sid = `${String(made).padStart(8, '0')}-eeee-4fff-8aaa-bbbbbbbbbbbb`
  await createSessionRecord(sid, id, 'Orchard', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'idle' } as never)
  await updateTaskRaw(id, { session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}

/** Three messages of his, each answered, one of them read; the third thread waits on his decision, the second has a first post. */
const thread = (id: string, title: string, k: number): OrgThread => ({
  id, title, titled: true, state: k === 2 ? 'needs' : 'answered', createdAt: iso(300 - k), updatedAt: iso(60),
  messages: [1, 2, 3].map((i) => ({ id: `tm-${id.slice(3)}0${i}`, at: iso(300 - k - i * 20), text: `${title}, question ${i}`, via: 'chat', readsNothing: true, answer: { text: `${title}, answer ${i}`, at: iso(295 - k - i * 20) }, ...(i === 1 ? { readAt: iso(200) } : {}) })),
  reply: `${title}: where it stands.`, replyAt: iso(70 + k), reply_by: 'agent', latest: `${title} so far`, latest_at: iso(70 + k),
  ...(k === 1 ? { opener: { text: `${title}, the first post.`, at: iso(320), from: 'node', by: 'agent' } } : {}),
  ...(k === 2 ? { ask: `${title}: grey or red?`, options: [{ label: 'Grey' }, { label: 'Red' }], askId: `ak-0000${id.slice(3)}`, needsAt: iso(65) } : {}),
}) as unknown as OrgThread

type AnyMsg = { id?: string; n?: number; at?: string; text: string; readAt?: string; replyTo?: unknown; replies?: AnyMsg[]; acted?: { how: string }; from?: string }
/** Every message of `t` by id: its number, words and reply-to, and what he read of it. The first post's copy among its replies is the post itself. */
function told(t: OrgThread): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const put = (x: AnyMsg, under: string) => { const key = x.id ?? 'opener'; out[key] = out[key] ? 'TWICE' : { n: x.n, text: x.text, under, at: x.at, from: x.from, replyTo: x.replyTo ?? null } }
  const o = t.opener as AnyMsg | undefined
  if (o) { put(o, ''); for (const r of o.replies ?? []) if (r.from !== 'opener') put(r, 'opener') }
  for (const m of t.messages as unknown as AnyMsg[]) { put(m, ''); for (const r of m.replies ?? []) put(r, m.id!) }
  return out
}
/** What he had read on `t`: his messages' read marks, and the replies he acted on. */
const read = (t: OrgThread): string[] => (t.messages as unknown as AnyMsg[]).flatMap((m) => [...(m.readAt ? [m.id!] : []), ...(m.replies ?? []).flatMap((r) => (r.acted ? [r.id!] : []))])
const face = (t: OrgThread) => ({ title: t.title, reply: t.reply, latest: t.latest, opener: t.opener?.text, ask: t.ask, askId: t.askId, options: t.options })

beforeAll(async () => {
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  // As installed with Request and response: there a question stays on its card when the message it was asked under goes.
  expect((await api('PUT', '/api/config', { experimental: { threads_requests: true, threads_pop_up: true, threads_request_response: true } })).status).toBe(200)
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

async function play(seed: number): Promise<void> {
  const roll = dice(seed)
  const pick = <T,>(xs: readonly T[]): T => xs[roll(xs.length)]!
  const [beds, shed] = [await node(`Beds ${seed}`), await node(`Shed ${seed}`)]
  const tasks = [beds, shed]
  const hex = (k: number) => `th-${seed.toString(16).padStart(4, '0')}0${k}`
  const ids = [0, 1, 2].map(hex)
  const write = async (at: Node, threads: OrgThread[]) => { const dir = path.join(WALNUT_HOME, 'org', 'threads'); await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(dir, `${at.id}.json`), JSON.stringify({ version: 1, taskId: at.id, threads })) }
  await write(beds, [thread(ids[0]!, 'Compost', 0), thread(ids[1]!, 'Fence', 1)])
  await write(shed, [thread(ids[2]!, 'Gravel', 2)])
  const live = async (at: Node) => (await readThreads(at.id)).threads.filter((t) => !t.closed && !t.movedTo && !t.mergedInto)
  const all = async () => (await Promise.all(tasks.map(async (at) => (await live(at)).map((t) => ({ at, t }))))).flat()
  // One word on each thread, so every message has its number before the first change; one of them a reply to another.
  for (const at of tasks) for (const t of await live(at)) expect((await api('PATCH', `/tasks/${at.id}/threads/${t.id}`, { title: `${t.title} now` }, at.sid)).status).toBe(200)
  const start = new Map((await all()).map(({ at, t }) => [t.id, { at: at.id, told: told(t), read: read(t), face: face(t) }]))
  const steps: string[] = [], his = new Map<string, { on: string; text: string }>(), acked = new Set<string>()
  const say = (what: string, r: { status: number; json: unknown }) => { steps.push(`${what} -> ${r.status}${r.status >= 300 ? ` ${JSON.stringify(r.json).slice(0, 160)}` : ''}`); return r.status < 300 }

  for (let i = 0; i < 9; i++) {
    const cards = await all()
    const { at, t } = pick(cards)
    const other = pick(cards.filter((c) => c.t.id !== t.id).concat(cards.length > 1 ? [] : [{ at, t }]))
    const m = pick(t.messages as unknown as AnyMsg[])
    const what = roll(12)
    if (what < 5) say(`merge ${t.id} into ${other.t.id}`, await api('PATCH', `/tasks/${at.id}/threads/${t.id}`, { merge_into: other.t.id, left_open: roll(2) ? 'none' : `Still open in ${t.title}, step ${i}.` }, at.sid))
    else if (what < 7 && m) say(`split ${m.id} out of ${t.id}`, await api('POST', `/tasks/${at.id}/threads/${t.id}/split`, { message: m.id }, at.sid))
    else if (what < 9 && m && other.at.id === at.id) say(`take ${m.id} from ${t.id} to ${other.t.id}`, await api('POST', `/tasks/${at.id}/threads/${t.id}/split`, { message: m.id, merge_into: other.t.id }, at.sid))
    else if (what === 9) say(`move ${t.id}`, await api('POST', `/tasks/${at.id}/threads/${t.id}/move`, { to: tasks.find((x) => x.id !== at.id)!.id }, at.sid))
    else if (what === 10 && t.state !== 'needs') {
      const text = `His word at step ${i}`
      if (say(`he writes on ${t.id}`, await api('POST', `/tasks/${at.id}/threads`, { text, thread: t.id }))) his.set(text, { on: t.id, text })
    } else {
      const names = (t.messages as unknown as Array<AnyMsg & { req?: number; reqNode?: string }>).flatMap((x) => (x.req === undefined ? [] : (x.replies ?? []).filter((r) => !r.acted && (r as { kind?: string }).kind !== 'ask').map((r) => ({ id: r.id!, req: x.req!, ...(x.reqNode ? { node: x.reqNode } : {}), name: (r as { name?: string }).name! }))))
      const one = names.length ? pick(names) : null
      if (one) { const { id, ...n } = one; if (say(`he acknowledges ${id} on ${t.id}`, await api('PATCH', `/tasks/${at.id}/threads/${t.id}`, { ack_replies: [n] }))) acked.add(id) }
    }
  }

  // Every Undo the lists offer, in a random order; one that waits for another is pressed again after it.
  for (let left = 80, stuck = 0; left > 0; left--) {
    const offers = (await Promise.all(tasks.map(async (at) => (await api<{ threads: Array<OrgThread & { undoable?: UndoableChange[] }> }>('GET', `/tasks/${at.id}/threads`)).json.threads
      .flatMap((t) => (t.undoable ?? []).filter((c) => c.kind !== 'group' && c.kind !== 'out').map((c) => ({ at, id: t.id, c })))))).flat()
    if (!offers.length) {
      // A card split out that his Acknowledge closed offers its Undo once it is open again (thread-undoable.ts): he reopens it.
      const shut = (await Promise.all(tasks.map(async (at) => (await readThreads(at.id)).threads.filter((t) => t.closed && t.splitFrom && !t.mergedInto && !t.movedTo && !ids.includes(t.id)).map((t) => ({ at, t }))))).flat()[0]
      if (!shut) break
      expect(say(`he reopens ${shut.t.id}`, await api('PATCH', `/tasks/${shut.at.id}/threads/${shut.t.id}`, { reopen: true })), steps.join('\n')).toBe(true)
      continue
    }
    expect(stuck, `every Undo left is refused\n${steps.join('\n')}`).toBeLessThan(40)
    const { at, id, c } = pick(offers)
    const r = await api<{ error?: { message?: string } }>('POST', `/tasks/${at.id}/threads/${id}/undo`, { kind: c.kind, at: c.at, ...(c.thread ? { thread: c.thread } : {}) })
    stuck = say(`undo ${c.kind} ${c.thread ?? ''} on ${id}`, r) ? 0 : stuck + 1
    // The thread the words go back to was closed by his Acknowledge: he does as the sentence says.
    if (r.json.error?.message?.includes('Reopen it first')) for (const x of tasks) for (const t of (await readThreads(x.id)).threads) if (t.closed && !t.mergedInto && !t.movedTo && r.json.error.message.startsWith(`"${t.title}"`)) say(`he reopens ${t.id}`, await api('PATCH', `/tasks/${x.id}/threads/${t.id}`, { reopen: true }))
  }

  const story = `seed ${seed}\n${steps.join('\n')}`
  const end = new Map((await Promise.all(tasks.map(async (at) => (await readThreads(at.id)).threads.filter((t) => !t.movedTo && !t.mergedInto).map((t) => [t.id, { at: at.id, t }] as const)))).flat())
  expect([...end.keys()].sort(), story).toEqual([...ids].sort())
  const saidNow = [...end.values()].flatMap(({ t }) => t.messages.map((m) => ({ on: t.id, text: m.text })))
  for (const w of his.values()) {
    const now = saidNow.filter((x) => x.text === w.text)
    expect(now.length, `his "${w.text}" once\n${story}`).toBe(1)
    if (ids.includes(w.on)) expect(now[0], story).toEqual(w)
  }
  for (const [id, was] of start) {
    const { at, t } = end.get(id)!
    expect(at, story).toBe(was.at)
    const now = told(t)
    for (const [m, x] of Object.entries(was.told)) expect(now[m], `${m} of ${id}\n${story}`).toEqual(x)
    // Nothing of another thread is here, but his own later words.
    expect(Object.fromEntries(Object.entries(now).filter(([m, x]) => !(m in was.told) && !(x as { text?: string }).text?.startsWith('His word'))), `nothing else on ${id}\n${story}`).toEqual({})
    expect(face(t), story).toEqual(was.face)
    const seen = new Set(read(t))
    for (const m of [...was.read, ...[...acked].filter((r) => r in was.told)]) expect(seen.has(m), `${m} of ${id} stays read\n${story}`).toBe(true)
  }
}

describe('every Undo, in any order', () => {
  // The later ones each found a fault of an Undo; UNDO_FROM and UNDO_SEEDS run a longer range by hand.
  const seeds = process.env.UNDO_SEEDS ? Array.from({ length: Number(process.env.UNDO_SEEDS) }, (_, i) => i + Number(process.env.UNDO_FROM ?? 1)) : [1, 2, 3, 4, 18, 50, 223, 257, 314, 434, 571, 579, 1001, 1037, 1039, 1063, 1073, 2038, 2109, 2195, 7034]
  const only = (process.env.UNDO_SEED ?? '').split(',').filter(Boolean).map(Number)
  for (const seed of only.length ? only : seeds) it(`gives back what was there (seed ${seed})`, () => play(seed), 60_000)
})
