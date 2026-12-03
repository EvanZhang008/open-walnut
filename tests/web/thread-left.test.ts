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

const api = vi.hoisted(() => ({ pending: [] as Array<{ resolve: (v: unknown) => void }>, patches: [] as Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> }))
vi.mock('@/api/org-threads', () => ({
  fetchOrgThreads: () => new Promise((resolve) => { api.pending.push({ resolve }) }),
  patchOrgThread: () => new Promise((resolve, reject) => { api.patches.push({ resolve, reject }) }),
  splitOrgThread: async () => undefined,
}))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: () => {} }))
vi.mock('@/contexts/TasksContext', () => ({ useTaskStoreActions: () => null }))
const logged = vi.hoisted(() => [] as Array<[string, string]>)
vi.mock('@/utils/log', () => ({ log: { info: (s: string, m: string) => { logged.push([s, m]) }, warn: () => {}, error: () => {}, debug: () => {} } }))
const flags = vi.hoisted(() => new Set<string>(['threads_leave_at_once']))
vi.mock('@/hooks/useExperimental', () => ({ useExperimental: (id: string) => flags.has(id) }))

const { useOrgThreads, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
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

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  vi.useFakeTimers()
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
