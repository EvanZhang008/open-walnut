/**
 * Class guard: a node's close of a thread that is closed already frees nothing it carries from the
 * rules of a write on a closed thread (threads-model.ts updateThread; thread-closed-by.ts).
 *
 * 2026-12-17: a finished close (close with close_why) of a thread closed already was first refused
 * with a hint that offered the same call, then made a no-op; a review found that the fields beside
 * it (reply, state, latest, ask, options) were then written on a card he had closed himself, on one
 * Walnut settled over a day ago and on one moved away, because each rule that keeps such a card
 * unwritten asked only "does the call name no close".
 *
 * Every closer (thread-closed-by.ts CLOSED_BY) has a fixture here, and every field the model counts
 * as writing the card (its `writesCard` line, read from the source) is walked on each: with the
 * finished close beside it the outcome is the outcome of the same field with no close, refusal for
 * refusal and thread for thread. A new closer or a new card field fails here until it is walked.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as model from '../../../src/core/org/threads-model.js'
import { CLOSED_BY, closedBy, closeStillOpens, type ClosedBy } from '../../../src/core/org/thread-closed-by.js'
import { forgetNodeCloses, setNodeCloses } from '../../../src/core/org/thread-node-close.js'

const ROOT = path.resolve(__dirname, '../../..')
const at = (min: number) => new Date(Date.UTC(2026, 11, 10, 9, min, 0)).toISOString()
/** The write under test: three days after the thread's last word. */
const NOW = at(3 * 24 * 60)
const by = 'task:lead' as const
const ID = 'th-aaaaaa'

const base = (extra: Partial<model.OrgThread>): model.ThreadsFile => ({ version: 1, taskId: 'lead', threads: [{
  id: ID, title: 'Rosemary spot', state: 'answered', createdAt: at(0), updatedAt: at(5), by,
  messages: [{ id: 'tm-aaaaaa', at: at(0), text: 'Where should the rosemary go?', via: 'chat', answer: { text: 'A pot on the step.', at: at(5) } }],
  ...extra,
}, {
  id: 'th-bbbbbb', title: 'Herb bed', state: 'answered', createdAt: at(0), updatedAt: at(5), by,
  messages: [{ id: 'tm-bbbbbb', at: at(0), text: 'Is the herb bed dug?', via: 'chat', answer: { text: 'Dug and raked.', at: at(5) } }],
}] })

const HOUR_AGO = new Date(Date.parse(NOW) - 3600_000).toISOString()
const LONG_AGO = at(10)

/** A closed thread per closer; `soft`: a close a later write of the node's would undo, which the finished close replaces. */
const CLOSED: ReadonlyArray<{ name: string; kind: ClosedBy; soft?: true; thread: Partial<model.OrgThread> }> = [
  { name: 'he acknowledged it', kind: 'him', thread: { closed: { how: 'acked', at: LONG_AGO, by: 'human' } } },
  { name: 'he dropped it', kind: 'him', thread: { closed: { how: 'dropped', at: LONG_AGO, by: 'human' } } },
  { name: 'a node closed it on his word', kind: 'him', thread: { closed: { how: 'acked', at: LONG_AGO, by, onHisWord: true } } },
  { name: 'Walnut settled it over a day ago', kind: 'walnut', thread: { closed: { how: 'acked', at: LONG_AGO, by: 'agent', settled: 'chat' } } },
  { name: 'Walnut settled it an hour ago', kind: 'walnut', soft: true, thread: { closed: { how: 'acked', at: HOUR_AGO, by: 'agent', settled: 'chat' } } },
  { name: 'the node dropped it itself', kind: 'session', thread: { closed: { how: 'dropped', at: LONG_AGO, by, told: true } } },
  { name: 'the node closed it as finished', kind: 'session', thread: { closed: { how: 'acked', at: LONG_AGO, by, why: 'Potted.' } } },
  { name: 'another node closed it', kind: 'session', thread: { closed: { how: 'acked', at: LONG_AGO, by: 'task:other' } } },
  { name: 'closed for him by a reaction of his elsewhere', kind: 'session', soft: true, thread: { closed: { how: 'acked', at: LONG_AGO, by: 'human', reacted: true } } },
  { name: 'it moved to another node', kind: 'gone', thread: { closed: { how: 'acked', at: LONG_AGO, by: 'agent' }, movedTo: { task: 'orchard', title: 'Orchard', at: LONG_AGO } as model.OrgThread['movedTo'] } },
  { name: 'it was merged into another thread', kind: 'gone', thread: { closed: { how: 'acked', at: LONG_AGO, by: 'agent' }, mergedInto: { id: 'th-bbbbbb', title: 'Herb bed', at: LONG_AGO } as model.OrgThread['mergedInto'] } },
]

/** A value for each field the model counts as writing the card. */
const CARD_FIELDS: Record<string, model.ThreadPatch> = {
  state: { state: 'working' },
  reply: { reply: 'The rosemary is in a clay pot on the south step and was watered in.' },
  latest: { latest: 'Potted and watered in.' },
  ask: { ask: 'Which pot does the rosemary get?' },
  options: { options: [{ label: 'The clay pot', recommended: true }, { label: 'The glazed pot' }] as model.ThreadPatch['options'] },
}
/** What else a call may carry beside a close: no card field, so it is read by the rules of a closed thread too. */
const OTHER_FIELDS: Record<string, model.ThreadPatch> = {
  title: { title: 'Rosemary pot' },
}
const FIELDS = { ...CARD_FIELDS, ...OTHER_FIELDS }
const WHY = 'The rosemary is potted.'

type Outcome = { refused: string } | { thread: model.OrgThread; wrote: boolean }
function outcome(file: model.ThreadsFile, patch: model.ThreadPatch): Outcome {
  try {
    const r = model.updateThread(file, ID, patch, by, NOW)
    return { thread: r.thread, wrote: r.file !== file }
  } catch (e) {
    return { refused: String((e as { code?: unknown }).code) }
  }
}

afterEach(() => forgetNodeCloses())

describe('class guard: a close of a thread that is closed already frees no write from the rules of a closed thread', () => {
  it('every closer has a closed thread here, and each is the closer it says', () => {
    expect([...new Set(CLOSED.map((c) => c.kind))].sort()).toEqual([...CLOSED_BY].sort())
    for (const c of CLOSED) {
      const t = base(c.thread).threads[0]!
      expect(closedBy(t), c.name).toBe(c.kind)
      expect(closeStillOpens(t, Date.parse(NOW)), c.name).toBe(!!c.soft)
    }
  })

  it('every field the model counts as writing the card is walked', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/org/threads-model.ts'), 'utf-8')
    const line = /const writesCard = ([^;]+);/.exec(src)
    expect(line, 'the writesCard line of updateThread').not.toBeNull()
    const named = [...line![1]!.matchAll(/patch\.(\w+)/g)].map((m) => m[1]!)
    expect([...new Set(named)].sort()).toEqual(Object.keys(CARD_FIELDS).sort())
  })

  const hard = CLOSED.filter((c) => !c.soft)
  const cases = hard.flatMap((c) => Object.keys(FIELDS).map((f) => [c.name, f, c] as const))

  it.each(hard.map((c) => [c.name, c] as const))('%s: a finished close alone writes nothing and refuses nothing', (_n, c) => {
    setNodeCloses(true)
    for (const how of ['acked', 'dropped'] as const) {
      const file = base(c.thread)
      const r = outcome(file, { close: how, close_why: WHY })
      expect(r).toEqual({ thread: file.threads[0], wrote: false })
      // His words quoted beside it close nothing either.
      expect(outcome(file, { close: how, close_why: WHY, user_words: 'please close the rosemary thread' })).toEqual({ thread: file.threads[0], wrote: false })
    }
  })

  it.each(cases)('%s, %s: beside a finished close it meets what it meets with no close', (_n, field, c) => {
    setNodeCloses(true)
    const alone = outcome(base(c.thread), FIELDS[field]!)
    for (const how of ['acked', 'dropped'] as const) {
      expect(outcome(base(c.thread), { ...FIELDS[field]!, close: how, close_why: WHY }), `${c.name}: ${field} with close ${how}`).toEqual(alone)
    }
  })

  it.each(cases)('%s, %s: beside a close that closes nothing (the same close again) a refused write stays refused', (_n, field, c) => {
    for (const door of [true, false]) {
      setNodeCloses(door)
      const alone = outcome(base(c.thread), FIELDS[field]!)
      if (!('refused' in alone) || alone.refused !== 'thread_closed') continue
      const how = c.thread.closed!.how
      expect(outcome(base(c.thread), { ...FIELDS[field]!, close: how }), `${c.name}: ${field} with close ${how}, door ${door}`).toEqual(alone)
      // With close_why too: off, it means nothing; on, the call is read as one with no close.
      expect(outcome(base(c.thread), { ...FIELDS[field]!, close: how, close_why: WHY }), `${c.name}: ${field} with close ${how} and close_why, door ${door}`).toEqual(alone)
    }
  })

  it('what he closed and what Walnut settled over a day ago take no card field at all, with a close or without, the switch on or off', () => {
    // Review round 2 (2026-12-17): with the switch off, close_why means nothing, yet a call that carried it was
    // read as a real close and its words were written on a card he had closed.
    for (const door of [true, false]) {
      setNodeCloses(door)
      for (const c of hard.filter((x) => x.kind === 'him' || x.kind === 'walnut')) {
        const same = c.thread.closed!.how
        for (const field of Object.keys(CARD_FIELDS).filter((k) => k !== 'latest')) {
          const f = CARD_FIELDS[field]!
          for (const patch of [f, { ...f, close: same }, { ...f, close: same, close_why: WHY }]) {
            expect(outcome(base(c.thread), patch), `${c.name}, door ${door}: ${JSON.stringify(Object.keys(patch))}`).toEqual({ refused: 'thread_closed' })
          }
        }
      }
    }
  })

  it('a TL;DR alone, or beside a finished close, is the closed card\'s own label: written, his close kept, nothing reopened or moved', () => {
    // The closed card's TL;DR goes on whoever closed it (thread-latest-write.ts closedLabelOnly); a finished close of
    // a thread closed already is read as no close at all, so the same TL;DR beside it is that label write too.
    setNodeCloses(true)
    for (const c of hard.filter((x) => x.kind === 'him' || x.kind === 'walnut')) {
      for (const patch of [CARD_FIELDS.latest!, { ...CARD_FIELDS.latest!, close: c.thread.closed!.how, close_why: WHY }]) {
        const r = outcome(base(c.thread), patch)
        expect(r, `${c.name}: ${JSON.stringify(Object.keys(patch))}`).toMatchObject({ wrote: true, thread: { latest: 'Potted and watered in.', latest_at: NOW, closed: c.thread.closed, state: 'answered', updatedAt: at(5) } })
      }
    }
  })

  it('a card he closed takes no card field beside a close of another kind either, his words quoted or not', () => {
    // A close of another kind is a real close: with his words quoted it would put the node's close in the place of his.
    for (const door of [true, false]) {
      setNodeCloses(door)
      for (const c of hard.filter((x) => x.kind === 'him')) {
        const other = c.thread.closed!.how === 'acked' ? 'dropped' as const : 'acked' as const
        for (const field of Object.keys(CARD_FIELDS)) {
          const f = CARD_FIELDS[field]!
          for (const patch of [{ ...f, close: other }, { ...f, close: other, user_words: 'Where should the rosemary go?' }, { ...f, close: other, close_why: WHY }, { ...f, close: other, close_why: WHY, user_words: 'Where should the rosemary go?' }]) {
            // A finished close (close_why, door on) of a thread closed already is read as no close: a TL;DR beside it is
            // the closed card's own label, as alone (the case above), his close kept.
            const label = door && field === 'latest' && 'close_why' in patch
            const r = outcome(base(c.thread), patch)
            if (label) expect(r, `${c.name}, door ${door}: ${JSON.stringify(Object.keys(patch))}`).toMatchObject({ wrote: true, thread: { latest: 'Potted and watered in.', closed: c.thread.closed } })
            else expect(r, `${c.name}, door ${door}: ${JSON.stringify(Object.keys(patch))}`).toEqual({ refused: 'thread_closed' })
          }
        }
      }
    }
  })

  it.each(CLOSED.filter((c) => c.soft).map((c) => [c.name, c] as const))('%s: the finished close replaces a close the node\'s next write would undo', (_n, c) => {
    setNodeCloses(true)
    const r = outcome(base(c.thread), { close: 'acked', close_why: WHY })
    expect('thread' in r && r.thread.closed).toEqual({ how: 'acked', at: NOW, by, why: WHY, unread: [] })
    // Now it is the node's own close: the same call again changes nothing.
    const file = { ...base(c.thread), threads: [(r as { thread: model.OrgThread }).thread, base({}).threads[1]!] }
    expect(outcome(file, { close: 'acked', close_why: WHY })).toEqual({ thread: file.threads[0], wrote: false })
    // With the switch off it is the close it was: held to his reaction as before.
    setNodeCloses(false)
    const off = outcome(base(c.thread), { close: 'dropped', close_why: WHY })
    expect('refused' in off ? off.refused : 'thread' in off && off.thread.closed?.why).not.toBe(WHY)
  })

  it('a close with a reopen or a watch is refused as it is on any thread, so a close carries neither past his close', () => {
    setNodeCloses(true)
    for (const c of CLOSED) {
      expect(outcome(base(c.thread), { reopen: true, close: 'acked', close_why: WHY }), c.name).toEqual({ refused: 'bad_input' })
      expect(outcome(base(c.thread), { watch: true, close: 'acked', close_why: WHY }), c.name).toEqual({ refused: 'bad_input' })
    }
  })

  it('an empty close_why is refused on a closed thread as on an open one', () => {
    setNodeCloses(true)
    expect(outcome(base({}), { close: 'acked', close_why: '  ' })).toEqual({ refused: 'bad_input' })
    for (const c of CLOSED) expect(outcome(base(c.thread), { close: 'acked', close_why: '  ' }), c.name).toEqual({ refused: 'bad_input' })
  })
})
