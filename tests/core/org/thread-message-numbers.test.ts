/**
 * Per-thread message numbers and ids (experiment threads_requests; src/core/org/thread-message-numbers.ts,
 * run last in thread-requests-write.ts withRequests): every message of a thread, his and the node's,
 * numbered from 1 in that thread, never reused (a delete, a merge out), a thread written before
 * numbered once oldest first, each reply a stable rp- id, who wrote what a write filed, the reply's
 * TL;DR from the line written with it, his box words' reply-to, and what a door sets by id.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, ThreadMessage, ThreadsFile } from '../../../src/core/org/threads-model.js'
import type { ThreadReply } from '../../../src/core/org/thread-requests.js'
import { FIRST_MARKS, withRequests, type WithRequestsOpts } from '../../../src/core/org/thread-requests-write.js'
import type { ItemStamps } from '../../../src/core/org/thread-message-numbers.js'

/** A reply's id: `rp-<its thread's id after th->-<its number>` (thread-message-numbers.ts REPLY_ID_RE). */
const REPLY_ID_RE = /^rp-[\w-]{3,80}-\d{1,9}$/

const NODE = 'node-garden'
const T0 = Date.parse('2026-12-08T08:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })
const msg = (id: string, min: number, text: string, extra: Partial<ThreadMessage> = {}): ThreadMessage => ({ id, at: at(min), text, via: 'chat', ...extra })
const thread = (id: string, min: number, messages: ThreadMessage[], extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Bed ${id}`, state: 'working', messages, createdAt: at(min), updatedAt: at(min), ...extra,
} as OrgThread)
const put = (f: ThreadsFile, t: OrgThread): ThreadsFile => ({ ...f, threads: f.threads.some((x) => x.id === t.id) ? f.threads.map((x) => (x.id === t.id ? t : x)) : [...f.threads, t] })
const get = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!
const withAnswer = (t: OrgThread, id: string, text: string, min: number): OrgThread =>
  ({ ...t, state: 'answered', messages: t.messages.map((m) => (m.id === id ? { ...m, answer: { text, at: at(min) } } : m)) })
const add = (t: OrgThread, m: ThreadMessage, extra: Partial<OrgThread> = {}): OrgThread => ({ ...t, messages: [...t.messages, m], updatedAt: m.at, by: 'human', ...extra })

/** One write at minute `min`: `change` turns the file before into the file after; the layer runs on the pair. */
function write(before: ThreadsFile, change: (f: ThreadsFile) => ThreadsFile, min: number, more: Partial<WithRequestsOpts> = {}): ThreadsFile {
  return withRequests(before, change(before), { node: NODE, marks: FIRST_MARKS, at: at(min), ...more }).file
}
/** A thread's items in thread order: [kind, n] for his messages ('m') and the node's replies ('r'). */
function items(t: OrgThread): Array<{ kind: 'm' | 'r'; n?: number; id?: string; at: string; rec: ThreadMessage | ThreadReply }> {
  const out: ReturnType<typeof items> = []
  for (const r of t.opener?.replies ?? []) out.push({ kind: 'r', n: r.n, id: r.id, at: r.at, rec: r })
  for (const m of t.messages) {
    out.push({ kind: 'm', n: m.n, id: m.id, at: m.at, rec: m })
    for (const r of m.replies ?? []) out.push({ kind: 'r', n: r.n, id: r.id, at: r.at, rec: r })
  }
  return out
}
const numbers = (t: OrgThread) => items(t).map((x) => `${x.kind}${x.n}`)
const replies = (t: OrgThread) => items(t).filter((x) => x.kind === 'r').map((x) => x.rec as ThreadReply)

const A = 'th-aaaaaa000001'
const B = 'th-bbbbbb000001'

/** Thread A: his question, its answer, his follow-up, its answer, each written in its own write. */
function conversation(): ThreadsFile {
  let f = write(file([]), (x) => put(x, thread(A, 1, [msg('tm-a00001', 1, 'When do the tulips go in?')], { by: 'human' })), 1)
  f = write(f, (x) => put(x, withAnswer(get(x, A), 'tm-a00001', 'October, before the ground freezes.', 2)), 2)
  f = write(f, (x) => put(x, add(get(x, A), msg('tm-a00002', 3, 'How deep?'))), 3)
  f = write(f, (x) => put(x, withAnswer(get(x, A), 'tm-a00002', 'Three times the bulb\'s height.', 4)), 4)
  return f
}

describe('numbers per thread', () => {
  it('start at 1 in each thread, his and the node\'s together, in the order they were said', () => {
    let f = conversation()
    f = write(f, (x) => put(x, thread(B, 5, [msg('tm-b00001', 5, 'Is the hose drained?')], { by: 'human' })), 5)
    expect(numbers(get(f, A))).toEqual(['m1', 'r2', 'm3', 'r4'])
    expect(get(f, A).nextN).toBe(5)
    expect(numbers(get(f, B))).toEqual(['m1'])
    expect(get(f, B).nextN).toBe(2)
  })

  it('are never given again: a reply deleted, a message gone, the next one takes the mark', () => {
    let f = conversation()
    // A door drops the last message and its reply (a hand edit, the replies' cap): the mark stays.
    f = write(f, (x) => put(x, { ...get(x, A), messages: get(x, A).messages.slice(0, 1) }), 6)
    expect(numbers(get(f, A))).toEqual(['m1', 'r2'])
    expect(get(f, A).nextN).toBe(5)
    f = write(f, (x) => put(x, add(get(x, A), msg('tm-a00003', 7, 'And the crocuses?'))), 7)
    expect(numbers(get(f, A))).toEqual(['m1', 'r2', 'm5'])
    // A door that rebuilt the thread without its mark still never goes back below it.
    f = write(f, (x) => { const { nextN: _gone, ...rest } = get(x, A); return put(x, add(rest as OrgThread, msg('tm-a00004', 8, 'Mulch them?'))) }, 8)
    expect(numbers(get(f, A))).toEqual(['m1', 'r2', 'm5', 'm6'])
  })

  it('each reply has an rp- id, unique on the node, kept through a later write that rewrites the reply', () => {
    let f = conversation()
    f = write(f, (x) => put(x, thread(B, 5, [msg('tm-b00001', 5, 'Is the hose drained?')], { by: 'human' })), 5)
    f = write(f, (x) => put(x, withAnswer(get(x, B), 'tm-b00001', 'Yes, coiled in the shed.', 6)), 6)
    const all = [...replies(get(f, A)), ...replies(get(f, B))]
    for (const r of all) expect(r.id).toMatch(REPLY_ID_RE)
    expect(new Set(all.map((r) => r.id)).size).toBe(all.length)
    const id = replies(get(f, B))[0]!.id
    // The node corrects its answer (the same answer, its words rewritten): the same reply, its id and number kept.
    f = write(f, (x) => put(x, withAnswer(get(x, B), 'tm-b00001', 'Yes, drained and coiled in the shed.', 6)), 7)
    const now = replies(get(f, B))
    expect(now.map((r) => [r.id, r.n])).toEqual([[id, 2]])
    expect(now[0]!.text).toContain('drained and coiled')
  })

  it('a second pass changes nothing', () => {
    const f = conversation()
    const again = withRequests(f, f, { node: NODE, marks: FIRST_MARKS, at: at(50) })
    expect(again.file).toBe(f)
  })
})

describe('a thread written before the switch', () => {
  it('is numbered once at its next write, oldest first (a first post, his words and the answers together); a second pass changes nothing', () => {
    // As an older build left it: no request numbers, no message numbers, the answers on his messages.
    const old = thread(A, 0, [
      msg('tm-a00011', 10, 'Which roses take clay?', { answer: { text: 'Rugosas and albas.', at: at(12) } }),
      msg('tm-a00012', 20, 'And for shade?', { answer: { text: 'Alba Maxima.', at: at(25) } }),
    ], { state: 'answered', opener: { text: 'The rose order came in.', at: at(5), from: 'task', by: 'agent' } as OrgThread['opener'] })
    const raw = file([old])
    const once = withRequests(raw, raw, { node: NODE, marks: FIRST_MARKS, at: at(60) }).file
    const t = get(once, A)
    expect(numbers(t)).toEqual(['r1', 'm2', 'r3', 'm4', 'r5'])
    expect(items(t).map((x) => x.at)).toEqual([...items(t).map((x) => x.at)].sort())
    expect(t.nextN).toBe(6)
    // Back-filled words say no writer: nobody knows who wrote them, so nothing is guessed.
    for (const x of items(t)) expect((x.rec as { by?: string }).by).toBeUndefined()
    const twice = withRequests(once, once, { node: NODE, marks: FIRST_MARKS, at: at(61) })
    expect(twice.file).toBe(once)
  })
})

describe('what a write files says who wrote it, and its line', () => {
  it('his message by him, the answer slot by the node, a summary by its writer; the reply filed with a new one line takes it as its TL;DR', () => {
    let f = conversation()
    const t = get(f, A)
    expect(t.messages[0]!.by).toBe('human')
    expect(replies(t).map((r) => r.by)).toEqual([`task:${NODE}`, `task:${NODE}`])
    f = write(f, (x) => put(x, { ...get(x, A), reply: 'Plant in October, 15 cm deep.', replyAt: at(9), reply_by: 'task:node-bulbs', latest: 'Tulips: October, 15 cm', updatedAt: at(9), by: 'task:node-bulbs', state: 'answered' } as OrgThread), 9)
    const summary = replies(get(f, A)).find((r) => r.from === 'summary')!
    expect(summary).toMatchObject({ by: 'task:node-bulbs', tldr: 'Tulips: October, 15 cm', n: 5 })
    // A later write that leaves the line as it is gives no reply a TL;DR.
    f = write(f, (x) => put(x, withAnswer(add(get(x, A), msg('tm-a00005', 10, 'Water after?')), 'tm-a00005', 'Once, well.', 11)), 11)
    expect(replies(get(f, A)).at(-1)!.tldr).toBeUndefined()
  })

  it('his words typed in a card\'s box reply to the reply that box named, else the newest it showed, else his message', () => {
    let f = conversation()
    const first = replies(get(f, A))[0]!
    f = write(f, (x) => put(x, add(get(x, A), msg('tm-a00006', 10, 'Even in clay?', { re: 'tm-a00001', reReplies: [first.name] } as Partial<ThreadMessage>))), 10)
    expect(get(f, A).messages.at(-1)!.replyTo).toEqual({ thread: A, id: first.id })
    f = write(f, (x) => put(x, thread(B, 11, [msg('tm-b00011', 11, 'Hose?')], { by: 'human' })), 11)
    f = write(f, (x) => put(x, add(get(x, B), msg('tm-b00012', 12, 'Still there?', { re: 'tm-b00011' } as Partial<ThreadMessage>))), 12)
    expect(get(f, B).messages.at(-1)!.replyTo).toEqual({ thread: B, id: 'tm-b00011' })
  })
})

describe('what a door sets by id', () => {
  const stamps = (s: Omit<ItemStamps, 'thread' | 'by'>): ItemStamps => ({ thread: A, by: 'human', ...s })

  it('a reply\'s TL;DR, reply-to and snooze, a message\'s reply-to, the artifacts; null takes each off', () => {
    let f = conversation()
    const [r1, r2] = replies(get(f, A))
    f = write(f, (x) => x, 20, { items: stamps({
      replies: [{ id: r2!.id!, tldr: 'Three bulbs deep', replyTo: { thread: A, id: 'tm-a00002' }, snooze: { until: at(30) } }],
      messages: [{ id: 'tm-a00002', replyTo: { thread: A, id: r1!.id! } }],
      artifacts: [{ kind: 'link', ref: 'https://example.org/tulips', title: 'Planting chart' }, { kind: 'cr', ref: 'CR-0001' }],
    }) })
    let t = get(f, A)
    expect(replies(t)[1]).toMatchObject({ tldr: 'Three bulbs deep', replyTo: { thread: A, id: 'tm-a00002' }, snoozed: { until: at(30), at: at(20), by: 'human' } })
    expect(t.messages[1]!.replyTo).toEqual({ thread: A, id: r1!.id })
    expect(t.artifacts).toEqual([{ kind: 'link', ref: 'https://example.org/tulips', title: 'Planting chart' }, { kind: 'cr', ref: 'CR-0001' }])
    // Numbers move nothing: a stamp is no new message.
    expect(numbers(t)).toEqual(['m1', 'r2', 'm3', 'r4'])
    f = write(f, (x) => x, 21, { items: stamps({ replies: [{ id: r2!.id!, tldr: null, replyTo: null, snooze: null }], messages: [{ id: 'tm-a00002', replyTo: null }], artifacts: null }) })
    t = get(f, A)
    expect(replies(t)[1]!.tldr).toBeUndefined()
    expect(replies(t)[1]!.replyTo).toBeUndefined()
    expect(replies(t)[1]!.snoozed).toBeUndefined()
    expect(t.messages[1]!.replyTo).toBeUndefined()
    expect(t.artifacts).toBeUndefined()
  })

  it('a malformed field (a hand edit, a bad sync) is dropped and numbered again, never thrown on', () => {
    const f = conversation()
    const bad = { ...get(f, A), messages: get(f, A).messages.map((m, i) => (i === 1 ? { ...m, n: -3, replyTo: { thread: 'nope', id: 7 }, was: 'x' } : m)) } as unknown as OrgThread
    const t = get(withRequests(f, put(f, bad), { node: NODE, marks: FIRST_MARKS, at: at(30) }).file, A)
    expect(t.messages[1]!.n).toBe(5)
    expect(t.messages[1]!.replyTo).toBeUndefined()
    expect(t.messages[1]!.was).toBeUndefined()
  })
})
