/**
 * What a host's sessions wrote to their Threads while the leader is away, shown over the host's copy
 * (replica/threads-overlay.ts), and how long it stands (replica/overlay.ts threadWrites): from the
 * journal until the copy's first whole round after the leader took it, with no read in between that
 * goes back to the state before it.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SLOW_WATCH_MS, createOverlay, watchMaxAgeMs, type PendingReply } from '../../src/replica/overlay.js'
import { foldHeldThreadWrites, withHeldThreadWrites, type HeldThreadWrite } from '../../src/replica/threads-overlay.js'
import { emptyThreads, openThread } from '../../src/core/org/threads-model.js'
import type { ThreadsFile } from '../../src/core/org/thread-types.js'

const TASK = 'task-acme-1', ONE = 'th-111111111111', TWO = 'th-222222222222', MADE = 'th-aaaaaaaaaaaa'
const T0 = Date.parse('2026-12-29T08:00:00.000Z')
const copy = (): ThreadsFile => {
  let f = openThread(emptyThreads(TASK), { title: 'Which hall', text: 'The halls to look at', from: 'node', state: 'working', id: ONE }, `task:${TASK}`, new Date(T0).toISOString()).file
  f = openThread(f, { title: 'Caterer', text: 'Who cooks', from: 'node', state: 'working', id: TWO }, `task:${TASK}`, new Date(T0).toISOString()).file
  return f
}
let seq = 0
const write = (op: string, args: Record<string, unknown>, more: Partial<HeldThreadWrite> = {}): HeldThreadWrite =>
  ({ opId: `held-${++seq}`, seq, at: T0 + 60_000 + seq * 1_000, op, args, forTask: TASK, callerSid: 's-1', state: 'pending', ...more })
const thread = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)

describe('the held writes over the copy', () => {
  it('an update shows its words, line, title and state on its thread, marked; the others stay as copied', () => {
    const base = copy()
    const r = foldHeldThreadWrites(base, [write('thread_update', { id: ONE, reply: 'The north hall is free.', tldr: 'North hall', title: 'The hall', state: 'done' })])
    expect(thread(r.file, ONE)).toMatchObject({ title: 'The hall', reply: 'The north hall is free.', latest: 'North hall', state: 'answered' })
    expect([...r.pending]).toEqual([ONE])
    expect(r.unshown).toEqual([])
    expect(thread(r.file, TWO)).toEqual(thread(base, TWO))
    // The copy itself is never changed.
    expect(thread(base, ONE)!.reply).toBeUndefined()
  })

  it('a thread made here is there under its id, and a later update of it lands on it', () => {
    const r = foldHeldThreadWrites(copy(), [
      write('thread_create', { title: 'Parking', text: 'Where the guests park', from: 'node', state: 'wip' }, { newThread: MADE }),
      write('thread_update', { id: MADE, reply: 'The lot behind the hall has 40 places.' }),
    ])
    expect(r.file.threads.filter((t) => t.id === MADE)).toHaveLength(1)
    expect(thread(r.file, MADE)).toMatchObject({ title: 'Parking', state: 'answered', reply: 'The lot behind the hall has 40 places.' })
    expect([...r.pending]).toEqual([MADE])
    expect(r.unshown).toEqual([])
  })

  it('the Request a thread made here starts has its title there; for his chat it is told apart', () => {
    const request = { title: 'Find a place to park', about: 'Guests come by car' }
    const r = foldHeldThreadWrites(copy(), [write('thread_create', { title: 'Parking', text: 'Where the guests park', from: 'node', state: 'wip', request }, { newThread: MADE })])
    expect(thread(r.file, MADE)!.opener).toMatchObject({ asks: request.title, asksAbout: request.about })
    expect(r.unshown).toEqual([])
    const chat = foldHeldThreadWrites(copy(), [write('thread_create', { title: 'Parking', from: 'chat', tldr: 'Asked today', request }, { newThread: MADE })])
    expect(chat.unshown).toMatchObject([{ thread: MADE, fields: ['request'] }])
  })

  it('one opened for his chat needs only its title', () => {
    const r = foldHeldThreadWrites(copy(), [write('thread_create', { title: 'Parking', from: 'chat', tldr: 'Asked today' }, { newThread: MADE })])
    expect(thread(r.file, MADE)).toMatchObject({ title: 'Parking', state: 'working', latest: 'Asked today' })
  })

  it.each([
    ['a close', 'thread_update', { id: ONE, close: 'dropped', close_why: 'No longer wanted' }, { thread: ONE, words: 'No longer wanted', fields: ['close', 'close_why'] }],
    ['a snooze', 'thread_update', { id: ONE, snooze: '2026-12-30T08:00:00.000Z' }, { thread: ONE, fields: ['snooze'] }],
    ['a merge', 'thread_update', { id: ONE, merge_into: TWO }, { thread: ONE, to: TWO, fields: ['merge_into'] }],
    ['a split', 'thread_split', { id: ONE, title: 'The seed list' }, { thread: ONE, words: 'The seed list' }],
    ['a filing', 'thread_file', { text: 'Please book it' }, { words: 'Please book it' }],
    ['a move', 'thread_move', { id: ONE, to: 'task-acme-2' }, { thread: ONE, to: 'task-acme-2' }],
    ['a thread the host gave no id', 'thread_create', { title: 'Parking', text: 'Where they park', from: 'node' }, { words: 'Where they park' }],
    ['an update of a thread this copy does not hold', 'thread_update', { id: 'th-999999999999', reply: 'Done there' }, { thread: 'th-999999999999', words: 'Done there' }],
    ['a write the store would refuse', 'thread_create', { title: 'Parking', text: 'Which lot?', from: 'node', state: 'needs' }, { thread: MADE, words: 'Which lot?' }, { newThread: MADE }],
  ] as const)('%s is listed with its op, time and words, and changes no thread', (_label, op, args, want, more = {}) => {
    const base = copy()
    const w = write(op, { ...args }, more)
    const r = foldHeldThreadWrites(base, [w])
    expect(r.unshown).toEqual([{ op, at: new Date(w.at).toISOString(), ...want }])
    expect(r.file.threads).toEqual(base.threads)
    expect(r.pending.size).toBe(0)
  })

  it('a write whose one part cannot be shown shows the rest, and lists that part', () => {
    const r = foldHeldThreadWrites(copy(), [write('thread_update', { id: ONE, reply: 'The north hall is free.', user_words: 'take the north one' })])
    expect(thread(r.file, ONE)!.reply).toBe('The north hall is free.')
    expect(r.unshown).toMatchObject([{ op: 'thread_update', thread: ONE, fields: ['user_words'] }])
  })

  it('a copy that holds the writes the leader took is left as it is', () => {
    const took = { state: 'awaiting' as const }
    const writes = [
      write('thread_create', { title: 'Parking', text: 'Where the guests park', from: 'node', state: 'wip' }, { newThread: MADE, ...took }),
      write('thread_update', { id: MADE, reply: 'First word.' }, took), write('thread_update', { id: MADE, reply: 'The lot has 40 places.', state: 'done' }, took),
    ]
    const taken = foldHeldThreadWrites(copy(), writes).file
    const again = foldHeldThreadWrites(taken, writes)
    expect(again.file).toBe(taken)
    expect(again.pending.size).toBe(0)
    expect(again.unshown).toEqual([])
  })

  it('a state the copy had before hides no result written before it: every held write is in view', () => {
    // The copy reads working: the last write says no more than it did, the one before it is news.
    const wip = foldHeldThreadWrites(copy(), [write('thread_update', { id: ONE, reply: 'The result.', state: 'done' }), write('thread_update', { id: ONE, state: 'wip', needs: 'nothing' })])
    expect(thread(wip.file, ONE)).toMatchObject({ reply: 'The result.', state: 'working' })
    expect([...wip.pending]).toEqual([ONE])
    // A close with its words, then the title it has already.
    const closed = foldHeldThreadWrites(copy(), [write('thread_update', { id: ONE, reply: 'The result.', close: 'dropped' }), write('thread_update', { id: ONE, title: 'Which hall' })])
    expect(thread(closed.file, ONE)!.reply).toBe('The result.')
    expect(closed.unshown).toMatchObject([{ op: 'thread_update', thread: ONE, fields: ['close'] }])
    // The leader took both, and the copy is from before them: the same.
    const taken = foldHeldThreadWrites(copy(), [write('thread_update', { id: ONE, reply: 'The result.', state: 'done' }, { state: 'awaiting' }), write('thread_update', { id: ONE, state: 'wip', needs: 'nothing' }, { state: 'awaiting' })])
    expect(thread(taken.file, ONE)!.reply).toBe('The result.')
  })

  it('of the writes the leader took, those the copy holds go, one by one; one still in the journal stays marked', () => {
    const first = write('thread_update', { id: ONE, reply: 'First.' }, { state: 'awaiting' }), second = write('thread_update', { id: ONE, reply: 'Second.' }, { state: 'awaiting' })
    const between = foldHeldThreadWrites(copy(), [first]).file
    const r = foldHeldThreadWrites(between, [first, second])
    expect(thread(r.file, ONE)!.reply).toBe('Second.')
    expect(r.unshown).toEqual([])
    const both = foldHeldThreadWrites(r.file, [first, second])
    expect(both.file).toBe(r.file)
    expect(both.pending.size).toBe(0)
    expect([...foldHeldThreadWrites(r.file, [first, { ...second, state: 'pending' }]).pending]).toEqual([ONE])
  })

  it('the words of an earlier held write under a later one are listed, whoever wrote them', () => {
    const one = write('thread_update', { id: ONE, reply: 'The lot has 40 places.' }), two = write('thread_update', { id: ONE, reply: 'Five are for vans.', state: 'done' }, { forTask: 'task-acme-2', callerSid: 's-2' })
    const r = foldHeldThreadWrites(copy(), [one, two])
    expect(thread(r.file, ONE)!.reply).toBe('Five are for vans.')
    expect(r.unshown).toEqual([{ op: 'thread_update', at: new Date(one.at).toISOString(), thread: ONE, words: 'The lot has 40 places.', fields: ['reply'] }])
    // The same for a thread opened here with a summary; a write with no words hides none.
    const opened = foldHeldThreadWrites(copy(), [write('thread_create', { title: 'Parking', from: 'node', state: 'wip', reply: 'Looking.' }, { newThread: MADE }), write('thread_update', { id: MADE, tldr: 'Soon' })])
    expect(opened.unshown).toEqual([])
    expect(thread(opened.file, MADE)).toMatchObject({ reply: 'Looking.', latest: 'Soon' })
  })

  it('a call\'s other names are read as the op reads them', () => {
    const r = foldHeldThreadWrites(copy(), [
      write('thread_create', { title: 'Parking', from: 'node', state: 'wip', summary: 'Found it' }, { newThread: MADE }),
      write('thread_update', { thread_id: ONE, summary: 'The north hall is free.' }),
    ])
    expect(thread(r.file, MADE)!.reply).toBe('Found it')
    expect(thread(r.file, ONE)!.reply).toBe('The north hall is free.')
    expect(r.unshown).toEqual([])
  })

  it('a write of another task whose id starts the same is not this one\'s; one whose task no record says is listed', () => {
    const r = withHeldThreadWrites(copy(), [
      write('thread_create', { title: 'Parking', text: 'Where they park', from: 'node', state: 'wip' }, { forTask: 'task-acme', newThread: MADE }),
      write('thread_split', { id: 'th-999999999999', title: 'The seed list' }, { forTask: undefined }),
    ])
    expect(thread(r.file, MADE)).toBeUndefined()
    expect(r.unshown).toMatchObject([{ op: 'thread_split', words: 'The seed list' }])
  })

  it('answers the same object while neither the copy nor its writes changed', () => {
    const base = copy(), writes = [write('thread_update', { id: ONE, reply: 'Free.' })]
    const first = withHeldThreadWrites(base, writes)
    expect(withHeldThreadWrites(base, [...writes])).toBe(first)
    expect(withHeldThreadWrites(base, [...writes, write('thread_update', { id: TWO, reply: 'Booked.' })])).not.toBe(first)
    // Another task's writes are not this node's.
    expect(withHeldThreadWrites(base, [write('thread_update', { id: 'th-999999999999', reply: 'x' }, { forTask: 'task-acme-2' })]).file).toBe(base)
  })
})

describe('how long a held write stands', () => {
  const record = (n: number, op: string, args: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    ({ seq: n, at: T0 + n * 1_000, kind: 'op', op, args, callerSid: 's-1', opId: `held-${n}`, held: true, forTask: TASK, ...more })

  function make(file?: string) {
    const s = { now: T0 + 100_000, reply: { records: [], nextSeq: 1 } as PendingReply, asOf: T0 as number | null | undefined }
    const o = createOverlay({ fetchPending: async () => s.reply, now: () => s.now, threadsAsOf: () => s.asOf, ...(file ? { file } : {}) })
    return { s, o, ops: () => o.threadWrites().map((w) => `${w.op}:${w.state}`) }
  }

  it('from the journal until the first whole round of the copy after the leader took it', async () => {
    const { s, o, ops } = make()
    s.reply = { records: [record(1, 'thread_create', { title: 'Parking' }, { newThread: MADE }), record(2, 'thread_update', { id: MADE, reply: 'x' })], nextSeq: 3 }
    await o.refresh()
    expect(o.threadWrites()).toMatchObject([{ op: 'thread_create', newThread: MADE, forTask: TASK, callerSid: 's-1' }, { op: 'thread_update' }])
    // The leader took them: gone from the journal, and still shown.
    s.reply = { records: [], nextSeq: 3, leaderOffsetMs: 5_000 }
    await o.refresh()
    expect(ops()).toEqual(['thread_create:awaiting', 'thread_update:awaiting'])
    // A round built before the ack, on the leader's clock, may lack them.
    s.asOf = s.now + 5_000
    expect(ops()).toHaveLength(2)
    s.asOf = s.now + 5_001
    expect(ops()).toEqual([])
    await o.refresh()
    expect(ops()).toEqual([])
  })

  it('a round that began after the leader took it ends it, though this host heard of the ack only later', async () => {
    const { s, o, ops } = make()
    s.reply = { records: [record(1, 'thread_update', { id: ONE, close: 'acked' }), record(2, 'thread_move', { id: TWO, to: 'task-acme-2' })], nextSeq: 3 }
    await o.refresh()
    // Taken (one refused, one run) at 5 s, copied by a round of 6 s; this host asks at 20 s. The leader's clock is 1 s ahead.
    const at = s.now
    s.asOf = at + 1_000 + 6_000
    s.now = at + 20_000
    s.reply = { records: [], nextSeq: 3, leaderOffsetMs: 1_000, leaderAckAt: at + 1_000 + 5_000 }
    await o.refresh()
    expect(ops()).toEqual([])
  })

  it('a round from before the ack never ends it, nor does an ack from before the write', async () => {
    for (const [asOf, ackAt] of [[4_000, 5_000], [6_000, -200_000]]) {
      const { s, o, ops } = make()
      s.reply = { records: [record(1, 'thread_update', { id: ONE, reply: 'x' })], nextSeq: 2 }
      await o.refresh()
      const at = s.now
      s.asOf = at + asOf!
      s.now = at + 20_000
      s.reply = { records: [], nextSeq: 2, leaderOffsetMs: 0, leaderAckAt: at + ackAt! }
      await o.refresh()
      expect(ops(), String(ackAt)).toEqual(['thread_update:awaiting'])
    }
  })

  it('it waits as long as the leader sleeps, over a start of this host too', async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'threads-overlay-'))
    try {
      const { s, o, ops } = make(path.join(dir, 'overlay.json'))
      s.reply = { records: [record(1, 'thread_update', { id: ONE, reply: 'x' })], nextSeq: 2 }
      await o.refresh()
      s.reply = { records: [], nextSeq: 2 }
      await o.refresh()
      s.now += 9 * 60 * 60_000
      await o.refresh()
      expect(ops()).toEqual(['thread_update:awaiting'])
      await vi.waitFor(() => expect(fs.existsSync(path.join(dir, 'overlay.json'))).toBe(true))
      // The start: what the copy is, is not known yet, and ends nothing.
      const again = make(path.join(dir, 'overlay.json'))
      again.s.now = s.now + 60_000
      again.s.asOf = undefined
      again.s.reply = { records: [], nextSeq: 2 }
      await again.o.refresh()
      expect(again.ops()).toEqual(['thread_update:awaiting'])
      again.s.asOf = again.s.now
      expect(again.ops()).toEqual([])
      o.close(); again.o.close()
    } finally { await fsp.rm(dir, { recursive: true, force: true }) }
  })

  it('alone, one that waits for its copy is looked at slowly', () => {
    const w = { state: 'awaiting' as const, record: { kind: 'op', op: 'thread_update', held: true, forTask: TASK } }
    expect(watchMaxAgeMs([w], true)).toBe(SLOW_WATCH_MS)
    expect(watchMaxAgeMs([w], false)).toBe(SLOW_WATCH_MS)
    expect(watchMaxAgeMs([w, { ...w, state: 'pending' }], true)).toBe(0)
  })

  it('a read right after a write shows it: it asks again, and joins no ask that began before', async () => {
    const answers: Array<(r: PendingReply) => void> = []
    const o = createOverlay({ fetchPending: () => new Promise((resolve) => { answers.push(resolve) }), now: () => T0, threadsAsOf: () => T0 })
    // Another reader's ask is under way when the write lands and its writer reads.
    void o.refresh()
    const read = o.refreshNow()
    answers[0]!({ records: [], nextSeq: 1 })
    await new Promise((r) => setImmediate(r))
    expect(answers).toHaveLength(2)
    answers[1]!({ records: [record(1, 'thread_update', { id: ONE, reply: 'x' })], nextSeq: 2 })
    await read
    expect(o.threadWrites()).toHaveLength(1)
    // And once more at once: a fresh answer of a moment ago is not enough.
    void o.refreshNow()
    await new Promise((r) => setImmediate(r))
    expect(answers).toHaveLength(3)
  })

  it('a host that keeps no threads copy waits for none', async () => {
    const { s, o, ops } = make()
    s.asOf = null
    s.reply = { records: [record(1, 'thread_update', { id: ONE, reply: 'x' })], nextSeq: 2 }
    await o.refresh()
    expect(ops()).toEqual(['thread_update:pending'])
    s.reply = { records: [], nextSeq: 2 }
    await o.refresh()
    expect(ops()).toEqual([])
    expect(o.entries()).toEqual([])
  })

  it('holds no copy row: the copy takes every round while the writes wait', async () => {
    const { s, o } = make()
    s.reply = { records: [record(1, 'thread_update', { id: ONE, reply: 'x' })], nextSeq: 2 }
    await o.refresh()
    expect(o.heldKeys('tasks').size + o.heldKeys('boards').size).toBe(0)
    expect(o.watching('threads')).toEqual([])
  })
})
