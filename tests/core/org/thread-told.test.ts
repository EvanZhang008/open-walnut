/**
 * A reply that only tells how the work goes ("OK, on it") is an `update` marked `told`, acknowledged from its own time
 * (src/core/org/thread-requests.ts ThreadReply `told`). Stores, hosts and phones of before 2026-12-24 call it `working`:
 * it is read so in one place, every write leaves the new shape, and nothing he sees, reads or owes changes with it.
 * Invented garden data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { actedOn, hisOwnAct, normalizeRequestFields, requestsOf, stillHis, TOLD, validReplies, type RequestThread } from '../../../src/core/org/thread-requests.js'
import { withRequests } from '../../../src/core/org/thread-requests-write.js'
import { normalizeThreads } from '../../../src/core/org/threads-model.js'
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import { saidOfLines, saidOfPatch } from '../../../src/core/org/reply-said.js'
import { seeded } from '../../helpers/made-up-threads.js'

const T0 = Date.parse('2026-11-10T09:00:00.000Z')
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NOW = T0 + 90 * 24 * 60 * 60_000
type Reply = Record<string, any>
type Thread = Record<string, any>
const old = { name: 'A1', id: 'rp-00000000a001', at: at(0), filedAt: at(0), kind: 'working', text: 'Digging the north bed now.', from: 'summary' }
const told = { ...old, kind: 'update', told: true, acted: { at: at(0), how: 'told' } }

const thread = (over: Thread = {}): Thread => ({ id: 'th-00000000a001', title: 'North bed', titled: true, state: 'working', by: 'human', createdAt: at(0), updatedAt: at(0), messages: [{ id: 'tm-00000000a001', at: at(0), text: 'Is it dug?', via: 'chat' }], ...over })
const write = (t: Thread, next: Thread, min: number, o: object = {}): Thread => {
  const cur = { version: 1, taskId: 'garden', threads: [t] }
  return structuredClone(withRequests(cur as never, { ...cur, threads: [{ ...next, updatedAt: at(min) }] } as never, { node: 'garden', marks: { req: 1, thread: 1 }, at: at(min), ...o }).file.threads[0]!)
}
const repliesOf = (t: Thread): Reply[] => [t.opener, ...t.messages].flatMap((m) => m?.replies ?? [])
const says = (t: Thread) => repliesOf(t).map((r) => [r.kind, r.told, r.acted?.how])
/** The file as the build before stored it. */
const asBefore = (t: Thread): Thread => {
  const head = (h: Thread) => ({ ...h, ...(h.replies ? { replies: h.replies.map((r: Reply) => { if (!r.told) return r; const { told: _t, acted, ...rest } = r; return { ...rest, kind: 'working', ...(acted.how === 'told' ? {} : { acted }) } }) } : {}) })
  return { ...t, ...(t.opener ? { opener: head(t.opener) } : {}), messages: t.messages.map(head) }
}
/** A file's thread as the store reads it. */
const read = (t: Thread): Thread => normalizeThreads({ version: 1, taskId: 'garden', threads: [structuredClone(t)] }, 'garden').threads[0]! as unknown as Thread
const stable = (x: any): any => (Array.isArray(x) ? x.map(stable) : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, stable(x[k])])) : x)

const switches = (on: boolean) => { for (const set of []) set(on) }
afterEach(() => switches(false))

describe('a reply as an older build kept it', () => {
  it('working is an update that only tells, acknowledged at its own time', () => {
    expect(validReplies([old])).toEqual([told])
    expect(normalizeRequestFields({ req: 1, round: 'A', replies: [old] } as never)).toEqual({ req: 1, round: 'A', replies: [told] })
  })
  it('an act on it stays', () => {
    const acted = { at: at(5), how: 'ack' as const }
    expect(validReplies([{ ...old, acted }])).toEqual([{ ...told, acted }])
  })
  it('one already in the new shape is the same object, so a read rewrites nothing', () => {
    const now = [told, { ...told, name: 'A2', acted: { at: at(5), how: 'ack' } }, { ...old, name: 'A3', kind: 'update' }]
    validReplies(now).forEach((r, i) => expect(r).toBe(now[i]))
  })
  it('the mark and its act stand together or not at all', () => {
    const { acted: _a, ...bare } = told, { told: _t, ...unmarked } = told
    expect(validReplies([bare, { ...told, acted: { at: 'soon', how: 'told' } }])).toEqual([told, told])
    expect(validReplies([unmarked, { ...told, kind: 'answer' }]).map((r) => [r.kind, r.told, r.acted])).toEqual([['update', undefined, undefined], ['answer', undefined, undefined]])
  })
  it('is no act of his, and leaves an act of his still to come', () => {
    expect([hisOwnAct('told'), actedOn(told as never), actedOn({ acted: { at: at(1), how: 'ack' } })]).toEqual([false, undefined, { at: at(1), how: 'ack' }])
  })
  it('leaves the thread what it was: nothing to read, his question at work', () => {
    const t = thread({ messages: [{ ...thread().messages[0], req: 1, round: 'A', replies: [old] }] }) as unknown as RequestThread & Status5Thread
    expect(stillHis(t)).toBe(false)
    expect(requestsOf(t).map((r) => r.status)).toEqual(['working'])
    expect(status5Of(t, NOW)).toMatchObject({ thread: 'wip', messages: { [old.id]: 'acknowledged' } })
  })
})

describe('what a write stores', () => {
  const asked = write(thread({ messages: [] }), thread(), 1)
  const answer = (t: Thread, a: object, min: number, o?: object) => write(t, { ...t, messages: t.messages.map((m: Thread) => ({ ...m, answer: { at: at(min), part: true, sid: 's-1', ...a } })) }, min, o)

  it('words a line held as wip only tell, short or long; a hand-off whose turn said nothing is news, and a result is unread', () => {
    expect(says(answer(asked, { text: 'OK, on it.', interim: true }, 2))).toEqual([['update', true, 'told']])
    expect(says(answer(asked, { text: 'The bed is half dug. '.repeat(8).trim(), interim: true }, 2))).toEqual([['update', true, 'told']])
    expect(says(answer(asked, { text: 'OK, on it.', interim: true, handedTo: [] }, 2))).toEqual([['update', undefined, undefined]])
    expect(says(answer(asked, { text: 'It is dug.' }, 2))).toEqual([['answer', undefined, undefined]])
  })
  it('a slot stored before replies had numbers stays as it was read; one written by the write that numbers it is told or news by its own word', () => {
    const slot = (text: string, more = {}) => ({ answer: { text, at: at(1), interim: true, part: true, ...more } })
    const put = (s: object) => thread({ messages: [{ ...thread().messages[0], ...s }] })
    const LONG = 'The north bed is dug and the soil is black down to the clay; '.repeat(3)
    const was = (s: object) => says(write(put(s), put(s), 5))
    expect([was(slot('On it.')), was(slot(LONG))]).toEqual([[['update', true, 'told']], [['update', undefined, undefined]]])
    // The old cut to the character: 120 told, 119 signs with three emoji (122 in length) did not.
    expect([was(slot('a'.repeat(120))), was(slot('\u{1F331}'.repeat(3) + 'a'.repeat(116)))]).toEqual([[['update', true, 'told']], [['update', undefined, undefined]]])
    const now = (s: object) => says(write(thread(), put(s), 5))
    expect([now(slot('On it.')), now(slot(LONG))]).toEqual([[['update', true, 'told']], [['update', true, 'told']]])
    expect([now(slot('It is dug.', { handedTo: [] })), now({ answer: { text: 'Yes.', at: at(1) } })]).toEqual([[['update', undefined, undefined]], [['answer', undefined, undefined]]])
  })
  it('a summary whose write says nothing of it is his to read, however short', () => {
    expect(says(write(asked, { ...asked, reply: 'Digging now.', replyAt: at(2), reply_by: 'agent' }, 2))).toEqual([['update', undefined, undefined]])
  })
  it("words of a line at work are news, and only told when it says nothing for him; a state write of Walnut's own only tells", () => {
    switches(true)
    expect((['working', 'waiting'] as const).map((state) => saidOfLines([{ thread: asked.id, state, nothing: true } as never])[0])).toEqual([{ thread: asked.id, ...TOLD }, { thread: asked.id, ...TOLD }])
    expect((['working', 'waiting'] as const).map((state) => saidOfLines([{ thread: asked.id, state } as never])[0])).toEqual([{ thread: asked.id, kind: 'update' }, { thread: asked.id, kind: 'update' }])
    expect(saidOfPatch(asked.id, { state: 'pending' })).toEqual([{ thread: asked.id, ...TOLD }])
    expect(saidOfPatch(asked.id, { state: 'pending', news: true })).toEqual([{ thread: asked.id, kind: 'update', op: true }])
    const long = 'The bed is half dug, and the rest waits for the roots to come out of the clay at the far end, as we said it would last week.'
    const line = (tag: object) => says(write(asked, { ...asked, reply: long, replyAt: at(2), reply_by: 'agent' }, 2, { said: saidOfLines([{ thread: asked.id, ...tag } as never]) }))
    expect(line({ state: 'working', nothing: true })).toEqual([['update', true, 'told']])
    expect(line({ state: 'working' })).toEqual([['update', undefined, undefined]])
  })
  it('the same turn read again keeps what its line said when it was stored: told words stay told; the same words in a later turn are news', () => {
    switches(true)
    const words = 'Nine plums froze.', wip = (nothing: boolean) => saidOfLines([{ thread: asked.id, state: 'working', ...(nothing ? { nothing: true } : {}) } as never])
    const first = write(asked, { ...asked, reply: words, replyAt: at(2), reply_by: 'agent' }, 2, { said: wip(true) })
    expect(says(first)).toEqual([['update', true, 'told']])
    expect(says(answer(first, { text: words, interim: true, part: true } as never, 2, { said: wip(false) } as never))).toEqual([['update', true, 'told']])
    expect(says(write(first, { ...first, reply: words, replyAt: at(2), reply_by: 'agent' }, 9, { said: wip(false), spoke: new Set([asked.id]) } as never))).toEqual([['update', true, 'told']])
  })
  it('the words that grew into the result are his to read', () => {
    const first = answer(asked, { text: 'The bed is dug.', interim: true }, 2)
    expect(says(first)).toEqual([['update', true, 'told']])
    expect(says(answer(first, { text: 'The bed is dug. The roots are out too.' }, 3))).toEqual([['answer', undefined, undefined]])
  })
  it('his Acknowledge takes the place of the mark, and it still only tells', () => {
    const t = answer(asked, { text: 'OK, on it.', interim: true }, 2)
    expect(says(write(t, t, 3, { acts: { thread: t.id, seen: [], replies: [{ req: 1, name: 'A1' }] } }))).toEqual([['update', true, 'ack']])
  })
})

/** One made-up life of a thread: a list of writes, each from the thread as it stands. */
function life(random: () => number): Array<(t: Thread, min: number) => { next: Thread; o?: object }> {
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]!
  const LINES = ['OK, on it.', 'Looking now.', 'On it: three beds.', 'The pear trees along the wall are tied to the new wires, and the ladder is back in the shed for the winter.', 'Two of the wires snapped, so the short row waits for a new roll.', 'The gate at the north end closes on its own again.']
  const words = () => Array.from({ length: pick([1, 1, 2, 3]) }, () => pick(LINES)).join('\n\n')
  return Array.from({ length: 6 + Math.floor(random() * 14) }, (_, k) => {
    const x = random(), a = words(), b = pick([a, `${a}\n\n${words()}`, words()]), state = pick(['working', 'answered', 'pending', 'working']), interim = random() < 0.5, sid = pick(['s-1', 's-2'])
    const line = random() < 0.6 ? { state: pick(['working', 'waiting', 'answered', 'done']), ...(random() < 0.2 ? { update: true } : {}), ...(random() < 0.15 ? { replaces: { req: 1 } } : {}) } : null
    const which = random(), names = random()
    return (t: Thread, min: number) => {
      const o = { turn: { sid, at: at(min), row: `r-${k}` }, ...(line ? { said: saidOfLines([{ thread: t.id, ...line } as never]) } : {}) }
      const slot = (j: number, text: string) => t.messages.map((m: Thread, i: number) => (i === j ? { ...m, answer: { text, at: at(min), part: true, sid, ...(interim ? { interim: true } : {}) } } : m))
      const summary = (text: string) => ({ reply: text, replyAt: at(min), reply_by: 'agent', reply_sid: sid })
      const last = t.messages.length - 1
      if (x < 0.2) return { next: { ...t, state: 'working', messages: [...t.messages, { id: `tm-${String(k).padStart(12, '0')}`, at: at(min), text: `Question ${k}?`, via: 'chat' }] } }
      if (x < 0.4) return { next: { ...t, state: interim ? 'working' : state, messages: slot(last, a), ...summary(b) }, o }
      if (x < 0.55) return { next: { ...t, state, messages: slot(Math.floor(which * (last + 1)), a) }, o }
      if (x < 0.75) return { next: { ...t, state, ...summary(b) }, o }
      if (x < 0.82) return { next: { ...t, state: 'needs', needsAt: at(min), ask: 'Thick or thin?', askId: `ask-${String(k).padStart(12, '0')}`, options: [{ id: 'a', label: 'Thick' }, { id: 'b', label: 'Thin' }] }, o }
      if (x < 0.92) return { next: t, o: { acts: { thread: t.id, seen: [], replies: requestsOf(t as never).flatMap((r) => r.replies.filter((_, i) => (i + names * 10) % 2 < 1).map((r2) => ({ req: r.no!, name: r2.name }))) } } }
      return { next: { ...t, state } }
    }
  })
}

describe('made-up threads, write after write', () => {
  it.each([[false, 3], [true, 4]])('the file as the build before keeps it reads the same after every write (the lines read: %s)', (lines, seed) => {
    switches(lines)
    const random = seeded(seed)
    let tolds = 0
    for (let i = 0; i < 150; i++) {
      let t = write(thread({ messages: [], ...(i % 3 ? {} : { opener: { text: 'The bed is due.', at: at(0), from: 'node', by: 'agent' } }) }), thread(i % 3 ? {} : { opener: { text: 'The bed is due.', at: at(0), from: 'node', by: 'agent' } }), 1)
      let min = 1
      for (const step of life(random)) {
        min += 1 + Math.floor(random() * 40)
        const { next, o } = step(t, min)
        const now = read(write(t, next, min, o))
        expect(stable(read(asBefore(now)))).toEqual(stable(now))
        for (const r of repliesOf(now)) expect([r.kind !== 'working', r.told === true, r.told === true && r.kind !== 'update']).toEqual([true, !!r.acted && r.told === true, false])
        t = now
        tolds += repliesOf(now).filter((r) => r.told).length
      }
    }
    expect(tolds).toBeGreaterThan(500)
  })
})
