/**
 * "Left by him" (web/src/components/org/thread-left.ts, the node store in useOrgThreads.ts): his own
 * action on a thread card takes it out of his sight at once, a failed write brings it back with the
 * reason, a read that raced his action draws nothing back, news after his action shows, and a mark
 * the server never overtakes ends after LEFT_HOLD_MS with a log line.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { listedForHim } from '../../src/core/org/thread-view'
import { threadGroupOf } from '../../src/core/org/thread-groups'

const api = vi.hoisted(() => ({ pending: [] as Array<{ resolve: (v: unknown) => void }>, patches: [] as Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> }))
vi.mock('@/api/org-threads', () => ({
  fetchOrgThreads: () => new Promise((resolve) => { api.pending.push({ resolve }) }),
  patchOrgThread: () => new Promise((resolve, reject) => { api.patches.push({ resolve, reject }) }),
  splitOrgThread: async () => undefined,
  forgetHeldThreads: () => undefined,
}))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }))
vi.mock('@/contexts/TasksContext', () => ({ useTaskStoreActions: () => null }))
const logged = vi.hoisted(() => [] as Array<[string, string]>)
vi.mock('@/utils/log', () => ({ log: { info: (s: string, m: string) => { logged.push([s, m]) }, warn: () => {}, error: () => {}, debug: () => {} } }))
const flags = vi.hoisted(() => new Set<string>(['threads_leave_at_once']))
vi.mock('@/hooks/useExperimental', () => ({ useExperimental: (id: string) => flags.has(id), experimentalOn: (id: string) => flags.has(id), experimentOnAt: () => undefined }))

const { useOrgThreads, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
const { sendsFrom } = await import('../../web/src/components/org/thread-box-reply')
const { askedNow } = await import('../../web/src/components/org/kept-question')
const { useLeaveCard } = await import('../../web/src/components/org/useLeaveCard')
const { LEFT_HOLD_MS, drawLeft, leftMark, overtaken, patchLeaves } = await import('../../web/src/components/org/thread-left')
const { movesBetween, placesOf } = await import('../../web/src/components/org/thread-moves')

const NODE = 'lead-node-1'
const ID = 'th-left01'
const T0 = '2026-12-01T08:00:00.000Z'
const answered = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: ID, title: 'Fence check', state: 'answered', reply: 'The fence is fine.', replyAt: T0,
  messages: [{ id: 'tm-1', at: '2026-12-01T07:59:00.000Z', text: 'How is the fence?', via: 'chat', answer: { at: T0, text: 'The fence is fine.' } }],
  createdAt: '2026-12-01T07:59:00.000Z', updatedAt: T0, ...over,
} as unknown as OrgThread)

let root: ReturnType<typeof createRoot> | undefined
let s: ReturnType<typeof useOrgThreads>
function Surface() { s = useOrgThreads(NODE, true); return null }
const answer = async (list: OrgThread[]) => { await act(async () => { api.pending.shift()!.resolve(list); await vi.advanceTimersByTimeAsync(0) }) }
const row = () => s.threads?.find((t) => t.id === ID)
const shown = () => listedForHim(s.threads ?? [], Date.parse('2026-12-01T08:01:00.000Z')).some((t) => t.id === ID)

/** A card at work whose one answer (a reply's part: words for him) he has not read: drawn in For your information, that answer with its own Acknowledge. */
const atWork = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-hose', title: 'Hose reel', state: 'working', createdAt: '2026-12-01T07:50:00.000Z', updatedAt: T0,
  messages: [{ id: 'tm-hose', at: '2026-12-01T07:50:00.000Z', text: 'Is the hose reel fixed?', via: 'chat', answer: { at: T0, text: 'The reel is fixed: a new washer is in.', part: true } }], ...over,
} as unknown as OrgThread)
const READS = ['threads']
/** The group a thread is drawn in among `rows`, as the lists group them. */
const groupIn = (rows: readonly OrgThread[], id: string) => {
  const now = Date.parse('2026-12-01T08:01:00.000Z')
  const t = rows.find((x) => x.id === id)!
  return threadGroupOf(t, listedForHim(rows, now).some((x) => x.id === id), now)
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  vi.useFakeTimers()
  // A page draws frames: a press's write waits for one (utils/write-after-paint.ts).
  Object.assign(globalThis, { requestAnimationFrame: (f: () => void) => setTimeout(f, 0) })
  vi.setSystemTime(Date.parse('2026-12-01T08:01:00.000Z'))
  api.pending = []
  api.patches = []
  logged.length = 0
  resetOrgThreadsForTest()
  root = createRoot(document.createElement('div'))
  await act(async () => { root!.render(createElement(Surface)) })
  await answer([answered()])
})
afterEach(async () => {
  await act(async () => { root?.unmount() })
  root = undefined
  vi.useRealTimers()
})

describe('his own action on a card', () => {
  it('takes it out of his sight at once, before the server answers', async () => {
    expect(shown()).toBe(true)
    await act(async () => { s.leave!(ID, 'follow-up', 'Check it again', 'card-1') })
    // Its cards go in this frame (isLeft); the lists draw it working a frame later.
    expect(s.isLeft!(ID, 'card-1')).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(row()?.state).toBe('working')
    expect(row()?.left?.how).toBe('follow-up')
    expect(shown()).toBe(false)
  })

  it('a failed write brings the card back as it was, with the reason', async () => {
    let settle: ReturnType<NonNullable<typeof s.leave>> = () => {}
    await act(async () => { settle = s.leave!(ID, 'follow-up', 'Check it again') })
    await act(async () => { settle(false) })
    expect(row()?.state).toBe('answered')
    expect(row()?.left).toBeUndefined()
    expect(shown()).toBe(true)
    expect(s.failureOf!(ID)).toMatchObject({ how: 'follow-up', why: expect.stringMatching(/Not sent/) })
    // His next action on it clears the reason.
    await act(async () => { s.leave!(ID, 'follow-up', 'Once more') })
    expect(s.failureOf!(ID)).toBeNull()
  })

  it('a read that raced his action (the server\'s row still as he saw it) draws nothing back', async () => {
    let settle: ReturnType<NonNullable<typeof s.leave>> = () => {}
    await act(async () => { settle = s.leave!(ID, 'reply', 'The small one') })
    await act(async () => { settle(true) })
    // Every read out now answers with the row from before his message was filed.
    while (api.pending.length) await answer([answered({ updatedAt: '2026-12-01T08:00:30.000Z' })])
    expect(shown()).toBe(false)
  })

  it('news after his action shows: the server\'s newer row wins', async () => {
    let settle: ReturnType<NonNullable<typeof s.leave>> = () => {}
    await act(async () => { settle = s.leave!(ID, 'follow-up', 'Check it again') })
    await act(async () => { settle(true) })
    const later = '2026-12-01T08:00:50.000Z'
    const news = answered({
      reply: 'Checked again: one post is loose.', replyAt: later, updatedAt: later,
      messages: [...answered().messages, { id: 'tm-2', at: '2026-12-01T08:00:40.000Z', text: 'Check it again', via: 'follow-up', answer: { at: later, text: 'Checked again: one post is loose.' } }],
    } as Partial<OrgThread>)
    while (api.pending.length) await answer([news])
    expect(row()?.left).toBeUndefined()
    expect(row()?.reply).toBe('Checked again: one post is loose.')
    expect(shown()).toBe(true)
  })

  it('a mark the server never overtakes ends after LEFT_HOLD_MS, and says so in the log', async () => {
    let settle: ReturnType<NonNullable<typeof s.leave>> = () => {}
    await act(async () => { settle = s.leave!(ID, 'follow-up', 'Check it again') })
    await act(async () => { settle(true) })
    while (api.pending.length) await answer([answered()])
    expect(shown()).toBe(false)
    await act(async () => { await vi.advanceTimersByTimeAsync(LEFT_HOLD_MS + 100) })
    expect(shown()).toBe(true)
    expect(logged.some(([, m]) => /server wins/.test(m))).toBe(true)
  })

  it('an Acknowledge goes through the same mark, and a refused one comes back', async () => {
    let done: Promise<boolean> = Promise.resolve(true)
    await act(async () => { done = s.update(ID, { close: 'acked' }, 'card-1') })
    expect(s.isLeft!(ID, 'card-1')).toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(20) })
    expect(row()?.left?.how).toBe('ack')
    expect(shown()).toBe(false)
    await act(async () => { api.patches.shift()!.reject(new Error('refused')); await done })
    expect(shown()).toBe(true)
    expect(row()?.left).toBeUndefined()
    expect(s.isLeft!(ID, 'card-1')).toBe(false)
  })

  // 2026-12-05, a live recording: the answer grey, the whole card grey about 340 ms later (the
  // server's answer moved it), gone after about 4.1 s, two report rows.
  it('the one answer that kept a card at work in For your information, read alone, takes the card through the same mark at once; a refused one puts it back', async () => {
    for (const f of READS) flags.add(f)
    let t2: ReturnType<typeof useOrgThreads> | undefined
    function Other() { t2 = useOrgThreads('lead-node-2', true); return null }
    const r2 = createRoot(document.createElement('div'))
    try {
      await act(async () => { r2.render(createElement(Other)) })
      await answer([atWork()])
      expect(groupIn(t2!.threads ?? [], 'th-hose'), 'in For your information for its unread answer').toBe('read')
      let done: Promise<boolean> = Promise.resolve(true)
      await act(async () => { done = t2!.update('th-hose', { ack_answers: [{ id: 'tm-hose', at: T0 }] }, 'card-h') })
      expect(t2!.isLeft!('th-hose', 'card-h'), 'the card goes in the frame of his click').toBe(true)
      await act(async () => { await vi.advanceTimersByTimeAsync(20) })
      expect(t2!.threads?.find((t) => t.id === 'th-hose')?.left?.how).toBe('ack')
      expect(groupIn(t2!.threads ?? [], 'th-hose'), 'drawn where the server files it').toBe('working')
      await act(async () => { api.patches.shift()!.reject(new Error('refused')); await done })
      expect(groupIn(t2!.threads ?? [], 'th-hose'), 'refused: back in For your information').toBe('read')
      expect(t2!.threads?.find((t) => t.id === 'th-hose')?.left).toBeUndefined()
      expect(t2!.isLeft!('th-hose', 'card-h')).toBe(false)
    } finally {
      await act(async () => { r2.unmount() })
      for (const f of READS) flags.delete(f)
    }
  })

  it('an earlier action whose write fails after a newer one began leaves the newer one\'s mark (Follow up, then Acknowledge)', async () => {
    let settle: ReturnType<NonNullable<typeof s.leave>> = () => {}
    await act(async () => { settle = s.leave!(ID, 'follow-up', 'Check it again', 'card-1') })
    await act(async () => { void s.update(ID, { close: 'acked' }, 'card-2'); await vi.advanceTimersByTimeAsync(20) })
    expect(row()?.left?.how).toBe('ack')
    await act(async () => { settle(false) })
    expect(row()?.left?.how).toBe('ack')
    expect(shown()).toBe(false)
    expect(s.failureOf!(ID), 'the earlier failure does not show on a card his newer action took away').toBeNull()
  })

  it('an earlier Acknowledge whose write fails after a newer Follow up began leaves the Follow up\'s mark', async () => {
    let done: Promise<boolean> = Promise.resolve(true)
    await act(async () => { done = s.update(ID, { close: 'acked' }, 'card-1'); await vi.advanceTimersByTimeAsync(20) })
    await act(async () => { s.leave!(ID, 'follow-up', 'Check it again', 'card-2'); await vi.advanceTimersByTimeAsync(20) })
    expect(row()?.left?.how).toBe('follow-up')
    await act(async () => { api.patches.shift()!.reject(new Error('refused')); await done })
    expect(row()?.left?.how).toBe('follow-up')
    expect(shown()).toBe(false)
  })
})

describe('his Undo of his Snooze (WriteOpts undo)', () => {
  // The row his Snooze left (a thread of a task below as the server filed it: its owner gone), then his
  // Undo, which the server answers with the thread popped up again. Drawn as answered, the card keeps
  // its owner, so it is never drawn anew as another kind of card until the next read (QA 2026-12-10 r5).
  const OWNER = { task_id: 'tk-greenhouse01', title: 'Greenhouse shelves' }
  const filed = () => answered({ state: 'waiting', snoozed: { until: '2026-12-01T10:00:00.000Z', at: T0, by: 'human' } } as Partial<OrgThread>)
  const back = () => answered({ state: 'needs', owner: OWNER } as Partial<OrgThread>)
  const write = async (patch: { snooze: string }, thread: OrgThread, opts?: { undo: true }) => {
    let done: Promise<boolean> = Promise.resolve(false)
    // A Snooze to a time takes the card at once: its write goes a frame later (afterPaint).
    await act(async () => { done = s.update(ID, patch, undefined, opts); await vi.advanceTimersByTimeAsync(20) })
    await act(async () => { api.patches.shift()!.resolve({ thread }); await done })
  }
  const undoWith = async (opts?: { undo: true }) => {
    // His Snooze, filed, and the read after it: the row as the server filed it.
    await write({ snooze: '2026-12-01T10:00:00.000Z' }, filed())
    while (api.pending.length) await answer([filed()])
    expect(row()?.owner).toBeUndefined()
    await write({ snooze: '' }, back(), opts)
  }
  it('draws the thread as the server answered it, before any read', async () => {
    await undoWith({ undo: true })
    expect(row()?.owner).toEqual(OWNER)
    expect(row()?.state).toBe('needs')
    expect(row()?.snoozed).toBeUndefined()
  })
  it('a Snooze write that is no Undo keeps its patch over the row it had', async () => {
    await undoWith()
    expect(row()?.owner).toBeUndefined()
  })
})

describe('thread-left, pure', () => {
  it('only a close or a snooze to a time takes a card out', () => {
    expect(patchLeaves({ close: 'acked' })).toBe('ack')
    expect(patchLeaves({ snooze: '2026-12-02T08:00:00.000Z' })).toBe('snooze')
    expect(patchLeaves({ snooze: '' })).toBeNull()
    expect(patchLeaves({ watch: true })).toBeNull()
    expect(patchLeaves({ reopen: true })).toBeNull()
  })
  it('"Acknowledge all" takes the card out only when it reads every entry left on an answered card (review round 2, S1)', () => {
    const two = {
      id: 'th-pond', state: 'answered', title: 'Pond', createdAt: '2026-12-01T07:50:00.000Z', updatedAt: '2026-12-01T07:55:00.000Z',
      messages: [
        { id: 'tm-aaaaaa', at: '2026-12-01T07:50:00.000Z', text: 'How deep?', answer: { text: 'About 1.2 metres.', at: '2026-12-01T07:51:00.000Z', part: true } },
        { id: 'tm-bbbbbb', at: '2026-12-01T07:52:00.000Z', text: 'And the liner?', readsNothing: true, answer: { text: 'A 1 mm liner.', at: '2026-12-01T07:53:00.000Z', part: true } },
      ],
    } as unknown as OrgThread
    const both = [{ id: 'tm-aaaaaa', at: '2026-12-01T07:51:00.000Z' }, { id: 'tm-bbbbbb', at: '2026-12-01T07:53:00.000Z' }]
    expect(patchLeaves({ ack_answers: both }, two)).toBe('ack')
    expect(patchLeaves({ ack_answers: both.slice(0, 1) }, two)).toBeNull()
    expect(patchLeaves({ ack_answers: both })).toBeNull()
  })
  it('one answer read alone takes its card only when that takes the card from where it is drawn', () => {
    for (const f of READS) flags.add(f)
    try {
      const one = [{ id: 'tm-hose', at: T0 }]
      // The one unread answer that kept a card at work in For your information: it moves to Working.
      expect(patchLeaves({ ack_answers: one }, atWork(), [atWork()])).toBe('ack')
      // Another unread answer on it keeps it there: only that answer goes.
      const two = atWork({ messages: [...atWork().messages, { id: 'tm-hose2', at: '2026-12-01T07:55:00.000Z', text: 'And the tap?', via: 'chat', answer: { at: T0, text: 'The tap is new as well.', part: true } }] } as Partial<OrgThread>)
      expect(patchLeaves({ ack_answers: one }, two, [two])).toBeNull()
      // A card waiting on his decision stays in Needs you.
      const needs = atWork({ state: 'needs' } as Partial<OrgThread>)
      expect(patchLeaves({ ack_answers: one }, needs, [needs])).toBeNull()
      // One his Acknowledge cannot read (an id the card does not answer): nothing leaves.
      expect(patchLeaves({ ack_answers: [{ id: 'tm-none', at: T0 }] }, atWork(), [atWork()])).toBeNull()
    } finally {
      for (const f of READS) flags.delete(f)
    }
  })
  it('a row still as he saw it keeps its mark; a changed or missing one is overtaken', () => {
    const m = leftMark(answered(), 'follow-up', (t) => ({ ...t, state: 'working' }), Date.parse('2026-12-01T08:01:00.000Z'))
    const marks = new Map([[ID, m]])
    expect(overtaken(marks, [answered({ updatedAt: '2026-12-01T08:00:59.000Z' })])).toEqual([])
    expect(overtaken(marks, [answered({ replyAt: '2026-12-01T08:00:59.000Z' })])).toEqual([ID])
    expect(overtaken(marks, [])).toEqual([ID])
    expect(drawLeft([answered()], marks, Date.parse('2026-12-01T08:01:01.000Z'))[0]!.state).toBe('working')
    expect(drawLeft([answered()], marks, Date.parse('2026-12-01T08:01:00.000Z') + LEFT_HOLD_MS)[0]!.state).toBe('answered')
  })
  it('a card he took away leaves no "Moved to" line, as his Acknowledge never did', () => {
    const was = placesOf({ needs: [answered()], read: [], working: [] } as never)
    const now = placesOf({ needs: [], read: [], working: [{ ...answered(), state: 'working', left: { how: 'reply', at: '2026-12-01T08:01:00.000Z' } }] } as never)
    expect(movesBetween(was, now, new Set(['needs', 'read']) as never)).toEqual([])
    const node = placesOf({ needs: [], read: [], working: [{ ...answered(), state: 'working' }] } as never)
    expect(movesBetween(was, node, new Set(['needs', 'read']) as never)).toHaveLength(1)
  })
})

describe('his answer to a question the card keeps open beside another', () => {
  const m = (n: number) => `tm-00000000000${n}`, r = (n: number) => `rp-00000000000${n}`, at = (min: number) => new Date(Date.parse(T0) - (60 - min) * 60_000).toISOString()
  const says = (n: number, name: string, over: object = {}) => ({ id: r(n), name, kind: 'answer', from: 'answer', at: at(n), filedAt: at(n), text: `Row ${n} is dug.`, ...over })
  const asks = (n: number, name: string, askId: string, ask: string, over: object = {}) => says(n, name, { kind: 'ask', askId, ask, text: ask, options: ['Yes', 'No'], ...over })
  /** One Request: an update, the older question and the newer one the thread itself waits on. */
  const beds = (over: object = {}): OrgThread => ({
    id: 'th-beds', title: 'Garden beds', state: 'needs', ask: 'Lock the gate?', askId: 'ask-gate1', needsAt: at(3), options: [{ label: 'Yes' }, { label: 'No' }], createdAt: at(0), updatedAt: at(3), drawn_to: at(3),
    messages: [{ id: m(1), at: at(0), text: 'How are the beds?', via: 'chat', req: 1, round: 'A', ownAnswer: true, replies: [says(1, 'A1', over), asks(2, 'A2', 'ask-fence1', 'Paint the fence?', { undecided: true, keptOpen: at(3) }), asks(3, 'A3', 'ask-gate1', 'Lock the gate?')] }],
  } as unknown as OrgThread)
  const acts = () => (s.threads!.find((t) => t.id === 'th-beds')!.messages[0] as unknown as { replies: Array<{ acted?: { how: string } }> }).replies.map((x) => x.acted?.how ?? 'waits')
  let went: (ok: boolean) => void, named: unknown
  const press = async () => {
    let leave: ReturnType<typeof useLeaveCard>
    const Card = () => { leave = useLeaveCard(s, 'th-beds'); return null }
    const card = createRoot(document.createElement('div'))
    await act(async () => { card.render(createElement(Card)) })
    let sent: Promise<boolean>
    // As the card sends it: the question it keeps open, by its own box (kept-question.ts), through the one door of a card's words.
    const t = s.threads!.find((x) => x.id === 'th-beds')!, asked = askedNow(t, true).find((x) => x.ask === 'Paint the fence?') as unknown as { kept: { box: { re: string } } }
    await act(async () => { sent = sendsFrom(leave, t, (_text, _images, box) => new Promise((resolve) => { named = box; went = resolve })).answer(asked.kept.box as never, 'Yes') })
    expect(named).toMatchObject({ re: m(1), replies: ['A2'], drewTo: at(3) })
    return { ended: async (ok: boolean) => { await act(async () => { went(ok); await sent }); await act(async () => { card.unmount() }) } }
  }
  beforeEach(async () => { await act(async () => { void s.heard('th-beds') }); await answer([beds()]) })

  it('reads the rest of its Request at his press, also over a read that comes before the server has it, ends the question he answered, and leaves the other', async () => {
    expect(acts()).toEqual(['waits', 'waits', 'waits'])
    const sent = await press()
    expect(acts()).toEqual(['reply', 'choice', 'waits'])
    await act(async () => { s.heard('th-other') })
    await answer([beds()])
    expect(acts(), 'the server\'s row from before his answer').toEqual(['reply', 'choice', 'waits'])
    await sent.ended(true)
    expect(acts(), 'taken: read until the server\'s row says so').toEqual(['reply', 'choice', 'waits'])
  })

  it('leaves what came after the card was drawn for him unread', async () => {
    const late = beds()
    ;(late.messages[0] as unknown as { replies: object[] }).replies.push(says(4, 'A4', { at: at(5), filedAt: at(5) }))
    await act(async () => { s.heard('th-other') })
    await answer([late])
    await press()
    expect(acts()).toEqual(['reply', 'choice', 'waits', 'waits'])
  })

  it('takes that back when it did not go', async () => {
    const sent = await press()
    await sent.ended(false)
    expect(acts()).toEqual(['waits', 'waits', 'waits'])
  })
})
