/**
 * One decision shows once: a request the node put in needs and a card of the node's own that asks the same
 * task's pick must not both show on Main. A card named in `supersedes` asks the user nothing any more: its
 * question ends, marked with the card that asks it now, and not a word on it is written over. It closes when
 * nothing on it still waits for the user, and otherwise stays open with what does, so that an unread
 * numbered answer is never closed over. src/core/org/thread-supersede.ts
 * ownNeedsThreads, closeReplaced, setAsideNamed; src/core/org/thread-ended.ts askedNowOn.
 *
 * A card named as replaced may be no ask of the writer's own, such as a task's card that names its
 * lead's card. Dropping that id silently would leave both cards asking, so namedVerdict classifies
 * every state and every place: a named card either steps aside, asks nothing already, or the
 * write is refused by name; never a fourth outcome.
 */
import { describe, expect, it } from 'vitest'
import { closeReplaced, namedRefusal, namedVerdict, otherAsksWords, ownNeedsThreads, setAsideNamed, tookNothingOff } from '../../../src/core/org/thread-supersede.js'
import { askedNowOn, heldWhy, holdsHim, HOLDS, replacedLine } from '../../../src/core/org/thread-ended.js'
import { threadStatus, type Status5Thread } from '../../../src/core/org/thread-status5.js'
import { THREAD_STATES, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { named } from '../../../src/core/org/which-message-name.js'

const NOW = Date.parse('2026-11-24T12:00:00Z')
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString()
const LEAD = 'lead-1'
const BY = `task:${LEAD}` as const
const FENCE = 't-fence'

const ANSWER = 'Larch or oak: I will ask you. Larch is a third cheaper.'
const QUESTION = 'Order larch or oak posts? I recommend larch.'
/** The node's answer to his request, as a numbered reply: he read it, unless `over` says else; null, no answer. */
const answer = (over: Record<string, unknown> | null = {}) => (over ? [{ name: 'A1', text: ANSWER, at: ago(69), filedAt: ago(69), kind: 'answer', from: 'answer', acted: { at: ago(65), how: 'ack' }, ...over }] : [])
const ASKED = { name: 'A2', text: QUESTION, at: ago(60), filedAt: ago(60), kind: 'ask', from: 'ask', ask: 'Larch or oak posts?', options: ['Larch', 'Oak'] }
const request = (over: Record<string, unknown> | null = {}) => ({ id: 'tm-his0001', at: ago(70), text: 'which posts should we order?', via: 'chat', req: 1, round: 'A',
  ...(over ? { answer: { text: ANSWER, at: ago(69) } } : {}), replies: [...answer(over), ASKED] })
/** What a reply of the node's on a card can be to him: the reply, and whether it keeps a replaced card open. */
const REPLIES: Array<[string, Record<string, unknown> | null, boolean]> = [
  ['unread', { acted: undefined }, true],
  ['snoozed until later', { acted: undefined, snoozed: { until: ago(-60), at: ago(30), by: 'human' } }, true],
  ['one that only tells how the work goes', { kind: 'update', told: true, acted: { at: ago(69), how: 'told' } }, false],
  ['read', {}, false],
]
/** His request, which the node put in needs for the fence task's pick; its answer before that, read. */
const his = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-his00001', title: 'Fence posts', titled: true, state: 'needs', tasks: [FENCE], needsAt: ago(60),
  messages: [request()],
  reply: QUESTION, replyAt: ago(60), createdAt: ago(70), updatedAt: ago(60), by: BY,
  options: [{ label: 'Larch (recommended)', recommended: true }, { label: 'Oak' }], ...over,
}) as OrgThread
/** The node's own card asking the same pick. */
const own = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-own00001', title: 'Orchard fence: larch or oak posts?', titled: true, state: 'needs', tasks: [FENCE], needsAt: ago(50),
  messages: [], opener: { by: BY, from: 'task', at: ago(50), text: 'Order larch posts?' },
  reply: 'Order larch posts for the orchard fence? I recommend it: a third cheaper than oak.', replyAt: ago(50), createdAt: ago(50), updatedAt: ago(50), by: BY, ...over,
}) as OrgThread
const file = (...threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: LEAD, threads: threads.map((t) => named(t)) } as ThreadsFile)
/** The question on `t`, ended as replaced by `now`, nothing else of it changed. */
const endedOn = (t: OrgThread, now: string) => {
  expect(askedNowOn(t)).toBe(now)
  expect((t.messages[0] as unknown as { replies: object[] }).replies.at(-1)).toEqual({ ...ASKED, acted: { at: ago(0), how: 'legacy' }, replacedBy: now })
  expect(t).toMatchObject({ reply: QUESTION, replyAt: ago(60) })
  expect(t.options).toBeUndefined()
}

describe('a second card for one task\'s decision', () => {
  it('his request the node put in needs for that task counts as its open ask', () => {
    const others = ownNeedsThreads(file(his()), LEAD, undefined, undefined, undefined, [FENCE])
    expect(others.map((o) => o.id)).toEqual(['th-his00001'])
    expect(otherAsksWords('th-new000001', others)).toContain('"supersedes":["th-his00001"]')
  })

  it('not for another task, a closed or moved card, a card not in needs, a writer from below, or a card a task below opened', () => {
    expect(ownNeedsThreads(file(his()), LEAD, undefined, undefined, undefined, ['t-gate'])).toEqual([])
    expect(ownNeedsThreads(file(his({ closed: { how: 'acked', at: ago(5), by: 'human' } })), LEAD, undefined, undefined, undefined, [FENCE])).toEqual([])
    expect(ownNeedsThreads(file(his({ movedTo: { taskId: 't-x', threadId: 'th-x', at: ago(5) } } as never)), LEAD, undefined, undefined, undefined, [FENCE])).toEqual([])
    expect(ownNeedsThreads(file(his({ state: 'answered' })), LEAD, undefined, undefined, undefined, [FENCE])).toEqual([])
    expect(ownNeedsThreads(file(his()), 't-below', undefined, undefined, undefined, [FENCE])).toEqual([])
    // A task below asked it on the node's Threads: its own ask, never the node's to replace (review 2026-11-24).
    expect(ownNeedsThreads(file(his({ opener: { by: 'task:t-below', from: 'task', at: ago(60), text: 'x' } } as never)), LEAD, undefined, undefined, undefined, [FENCE])).toEqual([])
    // The node itself as the shared task is no task of the decision.
    expect(ownNeedsThreads(file(his({ tasks: [LEAD] })), LEAD, undefined, undefined, undefined, [LEAD])).toEqual([])
  })

  it('named as replaced, it closes: its question marked with the card that asks now, no buttons, its words as they were', () => {
    const before = his({ reply_sid: 'old-sid', reply_host: 'old-host' } as never)
    const r = closeReplaced(file(before, own()), 'th-his00001', 'th-own00001', BY, ago(0))
    expect(r.out).toBe('closed')
    const t = r.file.threads[0]!
    expect(t.closed).toMatchObject({ how: 'dropped', by: BY, told: true })
    endedOn(t, 'th-own00001')
    expect(t).toMatchObject({ reply_sid: 'old-sid', reply_host: 'old-host' })
    expect(r.changed).toEqual({ kind: 'updated', threadId: 'th-his00001' })
    expect(closeReplaced(r.file, 'th-his00001', 'th-own00001', BY, ago(0))).toMatchObject({ out: 'gone' })
    // He answered it meanwhile (it waits on him no more): left as it is.
    expect(closeReplaced(file(his({ state: 'working' }), own()), 'th-his00001', 'x', BY, ago(0)).out).toBe('gone')
  })

  it.each(REPLIES)('an answer on it that is %s', (_what, over, stays) => {
    const r = closeReplaced(file(his({ messages: [request(over)] as never }), own()), 'th-his00001', 'th-own00001', BY, ago(0))
    const t = r.file.threads[0]!
    expect(r.out).toBe(stays ? 'aside' : 'closed')
    expect(!!t.closed).toBe(!stays)
    endedOn(t, 'th-own00001')
    expect((t.messages[0] as unknown as { replies: object[] }).replies[0]).toEqual(answer(over)[0])
    // The one status rule says where it goes on: his to read, or later.
    if (stays) expect(threadStatus(t as unknown as Status5Thread, NOW)).toBe(over?.snoozed ? 'wait' : 'read')
  })

  it('words that came with the question stay his to read once it ends', () => {
    const said = { ...ASKED, from: 'answer' }
    const r = closeReplaced(file(his({ messages: [{ ...request(), replies: [...answer(), said] }] as never }), own()), 'th-his00001', 'th-own00001', BY, ago(0))
    expect(r.out).toBe('aside')
    expect(askedNowOn(r.file.threads[0]!)).toBe('th-own00001')
    expect(threadStatus(r.file.threads[0]! as unknown as Status5Thread, NOW)).toBe('read')
  })

  it('judged on the file inside the lock: something of his on it keeps it open, its question ended', () => {
    const word = his({ messages: [request(), { id: 'tm-his0002', at: ago(10), text: 'and the gate?', via: 'chat' }] as never })
    const coming = his({ messages: [request(), { id: 'tm-his0003', at: ago(1), text: 'oak after all', via: 'chat', delivery: { state: 'pending', at: ago(1) } }] as never })
    for (const [name, t] of [['his word unanswered', word], ['his reply on its way', coming]] as const) {
      const r = closeReplaced(file(t, own()), 'th-his00001', 'th-own00001', BY, ago(0))
      expect(r.out, name).toBe('aside')
      endedOn(r.file.threads[0]!, 'th-own00001')
      expect(threadStatus(r.file.threads[0]! as unknown as Status5Thread, NOW), `${name}: still owed`).toBe('wip')
    }
    // Its own letter, settled just before, holds it no more.
    const lettered = his({ letter: { id: 'lt-1', task: LEAD } } as never)
    expect(closeReplaced(file(lettered, own()), 'th-his00001', 'x', BY, ago(0)).out).toBe('aside')
    expect(closeReplaced(file(lettered, own()), 'th-his00001', 'x', BY, ago(0), new Set(['letter'] as const)).out).toBe('closed')
  })

  it('a card replaced once that asks another question since: the old mark says nothing of the new one, ended or not', () => {
    const t = closeReplaced(file(his({ messages: [request({ acted: undefined })] as never }), own()), 'th-his00001', 'th-own00001', BY, ago(30)).file.threads[0]!
    expect(askedNowOn(t)).toBe('th-own00001')
    const since = (over: object) => {
      const m = t.messages[0] as unknown as { replies: object[] }
      const asked = { name: 'A3', text: 'And the gate: hinges or a slide?', at: ago(20), filedAt: ago(20), kind: 'ask', from: 'answer', ask: 'Hinges or a slide?', options: ['Hinges', 'A slide'], ...over }
      return { ...t, messages: [{ ...m, replies: [...m.replies, asked] }] } as unknown as OrgThread
    }
    expect(askedNowOn(since({}))).toBeUndefined()
    // One that came with words is an answer once it ended.
    expect(askedNowOn(since({ kind: 'answer' }))).toBeUndefined()
    expect(askedNowOn(since({ replacedBy: 'th-gate0001' }))).toBe('th-gate0001')
  })

  it('a card replaced before 2026-12-25 says it in its summary, in either language; words of a node that point at a card do not', () => {
    const left = (reply: string) => his({ state: 'answered', options: undefined, reply })
    expect(askedNowOn(left(replacedLine({ id: 'th-own00001', title: 'Orchard fence: larch or oak posts?' })))).toBe('th-own00001')
    expect(askedNowOn(left(replacedLine({ id: 'th-own00001', title: '\u56f4\u680f\u6728\u6869' })))).toBe('th-own00001')
    expect(askedNowOn(left('Please pick on the new card (th-own00001).'))).toBeUndefined()
    expect(askedNowOn(his())).toBeUndefined()
  })
})

describe('a card named as replaced that is no ask of the writer\'s own', () => {
  const TASK = 't-task'
  const WRITER = `task:${TASK}` as const
  /** The lead's card for the subject it handed to the task. */
  const leads = (over: Partial<OrgThread> = {}): OrgThread => his({ id: 'th-lead0001', tasks: [TASK], ...over })
  const at = (own: boolean, below: boolean) => ({ own, below, node: LEAD })
  // Another node's write never settles his pending decision (review 2026-12-19): a card that is not the writer's is refused as `waits`.
  const PLACES = [
    { name: 'the writer\'s own Threads', where: at(true, false), over: { tasks: [] }, mine: true },
    { name: 'a node below the writer', where: at(false, true), over: { tasks: [] }, mine: true },
    { name: 'a card that names the writer and no other task', where: at(false, false), over: { tasks: [TASK, LEAD] }, mine: true },
    { name: 'a card pointed at the writer', where: at(false, false), over: { tasks: [], askOwner: { task: TASK, at: ago(9), by: BY } }, mine: true },
    { name: 'a card the writer opened there', where: at(false, false), over: { tasks: [], opener: { by: WRITER, from: 'task', at: ago(9), text: 'x' } }, mine: true },
    { name: 'a card that names another task too', where: at(false, false), over: { tasks: [TASK, 't-other'] }, mine: false },
    { name: 'another task\'s card', where: at(false, false), over: { tasks: ['t-other'] }, mine: false },
  ] as const
  /** Everything that can still be his on a card (thread-ended.ts heldWhy), one fixture per reason. */
  const WATCHED = { watched: { at: ago(5), by: 'human' } } as never as Partial<OrgThread>
  const HELD: Record<Exclude<NonNullable<ReturnType<typeof heldWhy>>, 'acknowledged' | 'watch'>, Partial<OrgThread>> = {
    letter: { letter: { id: 'lt-other001', task: 't-other' } } as never,
    ask: { reportAsk: { id: 'ask-1', at: ago(5) } } as never,
    choice: { choice: { id: 'c-1' } } as never,
    delivery: { messages: [{ id: 'tm-way00001', at: ago(2), text: 'go with larch', via: 'chat', delivery: { state: 'pending', at: ago(2) } }] } as never,
    word: { messages: [{ id: 'tm-word0001', at: ago(2), text: 'wait, which wood did the neighbours use?', via: 'chat' }] } as never,
  }

  it('every state in every place has one of two outcomes, and only a card that waits on him is touched', () => {
    const seen = new Set<string>()
    for (const p of PLACES) {
      for (const state of THREAD_STATES) {
        const v = namedVerdict(leads({ state, ...(p.over as Partial<OrgThread>) }), TASK, NOW)
        seen.add(v.verdict)
        // Whichever node holds it (2026-12-21): a card waiting on him steps aside for the new one.
        if (state !== 'needs') expect(v, `${p.name}, ${state}`).toEqual({ verdict: 'nothing' })
        else expect(v, `${p.name}, ${state}`).toEqual({ verdict: 'replace' })
      }
      // Closed or moved, whatever its state: it asks him nothing.
      expect(namedVerdict(leads({ closed: { how: 'acked', at: ago(5), by: 'human' }, ...(p.over as Partial<OrgThread>) }), TASK, NOW).verdict).toBe('nothing')
      expect(namedVerdict(leads({ movedTo: { taskId: 't-x', threadId: 'th-x', at: ago(5) }, ...(p.over as Partial<OrgThread>) } as never), TASK, NOW).verdict).toBe('nothing')
    }
    expect([...seen].sort()).toEqual(['nothing', 'replace'])
  })

  it('a card with something of his on it is never taken off, whoever names it: every reason heldWhy knows is refused by its name', () => {
    // The fixtures cover every reason: a new one in thread-ended.ts fails here until it is decided.
    const fixture = (why: string) => leads(HELD[why as keyof typeof HELD])
    for (const why of Object.keys(HELD)) expect(heldWhy(fixture(why), NOW), why).toBe(why)
    // "acknowledged" is the one reason with no fixture: only a pending card is in Acknowledged, and a
    // pending card asks him nothing, so naming it is "nothing" before anything is weighed.
    // His watch is the other: a watched card steps aside open and stays in his Watching (next test).
    expect(Object.keys(HELD).sort()).toEqual(['delivery', 'word', ...Object.keys(HOLDS)].sort())
    for (const why of Object.keys(HELD)) {
      for (const p of PLACES.filter((x) => x.mine)) {
        const t = leads({ ...(p.over as Partial<OrgThread>), ...HELD[why as keyof typeof HELD] })
        expect(namedVerdict(t, TASK, NOW), `${why}, ${p.name}`).toEqual({ verdict: 'refuse', why })
        expect(setAsideNamed(file(t), t.id, 'x', WRITER, ago(0)), `${why}, ${p.name}`).toMatchObject({ out: 'held', why })
      }
    }
  })

  it('a card he watches steps aside open and keeps his watch, unless something else of his is on it too', () => {
    expect(heldWhy(leads(WATCHED), NOW)).toBe('watch')
    expect(namedVerdict(leads(WATCHED), TASK, NOW)).toEqual({ verdict: 'replace' })
    const r = setAsideNamed(file(leads(WATCHED)), 'th-lead0001', 'th-task0001', WRITER, ago(0))
    expect(r.out).toBe('aside')
    expect(r.file.threads[0]).toMatchObject({ state: 'answered', ...WATCHED })
    expect(r.file.threads[0]!.closed).toBeUndefined()
    endedOn(r.file.threads[0]!, 'th-task0001')
    const both = leads({ ...WATCHED, ...HELD.word })
    expect(namedVerdict(both, TASK, NOW)).toEqual({ verdict: 'refuse', why: 'word' })
    expect(setAsideNamed(file(both), 'th-lead0001', 'x', WRITER, ago(0))).toMatchObject({ out: 'held', why: 'word' })
  })

  it('a card that shows a task\'s own question waits on him whatever state it stores', () => {
    for (const state of ['working', 'pending'] as const) {
      expect(namedVerdict(leads({ state, reportAsk: { id: 'ask-1', at: ago(5) } } as never), TASK, NOW)).toEqual({ verdict: 'refuse', why: 'ask' })
    }
  })

  it('taken off, it closes: its question marked with the card that asks now, no pointer left, its conversation kept', () => {
    const r = setAsideNamed(file(leads({ askOwner: { task: TASK, at: ago(9), by: BY } } as never)), 'th-lead0001', 'th-task0001', WRITER, ago(0))
    expect(r.out).toBe('closed')
    expect(r.changed).toEqual({ kind: 'updated', threadId: 'th-lead0001' })
    const t = r.file.threads[0]!
    expect(t).toMatchObject({ closed: { how: 'dropped', by: WRITER, told: true } })
    endedOn(t, 'th-task0001')
    expect(t.askOwner).toBeUndefined()
    expect(t.messages).toHaveLength(1)
    expect(holdsHim(t, NOW)).toBe(false)
  })

  it.each([...REPLIES, ['none', null, false] as (typeof REPLIES)[number]])('taken off with an answer on it that is %s', (what, over, stays) => {
    // No answer at all: a card the node opened itself, so no word of his is left without one.
    const t = what === 'none' ? leads({ messages: [], opener: { by: BY, from: 'node', at: ago(60), text: QUESTION, req: 1, round: 'A', replies: [ASKED] } } as never) : leads({ messages: [request(over)] as never })
    const r = setAsideNamed(file(t), 'th-lead0001', 'th-task0001', WRITER, ago(0))
    expect(r.out).toBe(stays ? 'aside' : 'closed')
    expect(!!r.file.threads[0]!.closed).toBe(!stays)
    expect(askedNowOn(r.file.threads[0]!)).toBe('th-task0001')
    expect(r.file.threads[0]!.reply).toBe(QUESTION)
  })

  it('a card that no longer waits on him is left as it is', () => {
    for (const over of [{ state: 'answered' }, { state: 'pending' }, { closed: { how: 'acked', at: ago(5), by: 'human' } }] as Array<Partial<OrgThread>>) {
      const f = file(leads(over))
      const r = setAsideNamed(f, 'th-lead0001', 'x', WRITER, ago(0))
      expect(r.out).toBe('gone')
      expect(r.file).toBe(f)
    }
    expect(setAsideNamed(file(), 'th-lead0001', 'x', WRITER, ago(0)).out).toBe('gone')
  })

  it('a refusal names the id, the reason and the way on', () => {
    const where = { node: LEAD, nodeTitle: 'Orchard lead', title: 'Fence posts' }
    expect(namedRefusal('th-lead0001', 'word', where)).toMatch(/supersedes names th-lead0001.*waits on the user on "Orchard lead" \(lead-1\) as "Fence posts".*a word of his on it has no answer yet.*task_send lead-1/)
  })

  it('ids that took nothing off are said, those that did are not', () => {
    expect(tookNothingOff(['th-lead0001', 'th-none0001', 'lt-none0001'], [{ id: 'th-lead0001' }], true)).toMatch(/took nothing off for th-none0001, lt-none0001: .*answer him there first/)
    expect(tookNothingOff(['th-lead0001'], [], false)).toBe('supersedes took nothing off for th-lead0001: this thread asks the user nothing.')
    expect(tookNothingOff(['th-lead0001'], [{ id: 'th-lead0001' }], true)).toBeUndefined()
    expect(tookNothingOff(undefined, [], true)).toBeUndefined()
  })
})
