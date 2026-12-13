/**
 * The turn's messages its end hook carries (src/core/session-hooks/derive/session.ts noteReply,
 * OnTurnCompletePayload.replies): every main-lane message of the turn the user saw, whole with its
 * card lines, handed once at the turn's end. threads_reply_is_card reads them for a card with no
 * words of its own (src/core/org/reply-card-earlier.ts; review round 1b: one record, not two).
 * Invented garden data.
 */
import { describe, it, expect, vi } from 'vitest'
import { EventNames } from '../../../src/core/event-bus.js'
import { deriveSessionHookPoints, dropSentBackReplies, noteTurnReply, peekTurnWindow, REPLY_MAX_CHARS, REPLIES_MAX } from '../../../src/core/session-hooks/derive/session.js'
import { REPLY_PART_MAX } from '../../../src/core/org/reply-part.js'

const SID = '5e55104a-0000-4000-8000-00000000b001'
const LINE = '<walnut-card thread="th-aaaaaaaaaaaa" state="answered"/>'

function session() {
  const states = new Map()
  const run = (name: string, data: Record<string, unknown> = {}) => deriveSessionHookPoints({ name, data: { sessionId: SID, ...data } } as never, states, vi.fn())
  const words = (delta: string, msgId: string, more: Record<string, unknown> = {}) => run(EventNames.SESSION_TEXT_DELTA, { delta, msgId, ...more })
  const take = (rowIds: string[], timestamp: number) => deriveSessionHookPoints({ name: EventNames.SESSION_USER_LINE, data: { sessionId: SID, uuid: 'u', rowIds }, timestamp } as never, states, vi.fn())
  const peek = () => peekTurnWindow(states.get(SID))
  const end = () => (run(EventNames.SESSION_RESULT, { result: 'done', isError: false, turnGen: 1 }).find((p) => p.hookPoint === 'onTurnComplete')?.extraPayload as { replies?: string[] } | undefined)?.replies
  return { run, words, take, peek, end }
}

describe('the turn\'s messages at its end', () => {
  it('each message whole by its id, pieces joined, card lines where they stood', () => {
    const s = session()
    s.words('Fence: the posts ', 'm1')
    s.words(`are in.\n\n${LINE}`, 'm1')
    s.words('Seeds: Friday.', 'm2')
    expect(s.end()).toEqual([`Fence: the posts are in.\n\n${LINE}`, 'Seeds: Friday.'])
  })

  it('handed once: the next turn starts with none', () => {
    const s = session()
    s.words('Fence: posts in.', 'm1')
    expect(s.end()).toHaveLength(1)
    expect(s.end()).toEqual([])
  })

  it('a replayed delta (a reconnect) and a subagent\'s lane are not the user\'s reading', () => {
    const s = session()
    s.words('Fence: posts in.', 'm1')
    s.words('Fence: posts in.', 'm1', { replayed: true })
    s.words('A subagent says hello.', 'm2', { parentToolUseId: 'tu-1' })
    expect(s.end()).toEqual(['Fence: posts in.'])
  })

  it('a reply the language check sent back is dropped; its rewrite stays', () => {
    const s = session()
    s.words('Held back for its language.', 'm1')
    s.run(EventNames.SESSION_REPLY_SENT_BACK, { msgIds: ['m1'] })
    s.words(`Fence: posts in.\n${LINE}`, 'm2')
    expect(s.end()).toEqual([`Fence: posts in.\n${LINE}`])
  })

  it('a message holds a whole reply part and its lines; one past the cap keeps its head', () => {
    expect(REPLY_MAX_CHARS).toBeGreaterThanOrEqual(REPLY_PART_MAX + 2000)
    const s = session()
    const part = 'p'.repeat(REPLY_PART_MAX)
    s.words(part, 'm1')
    s.words(`\n\n${LINE}`, 'm1')
    expect(s.end()).toEqual([`${part}\n\n${LINE}`])
    const t = session()
    t.words('x'.repeat(REPLY_MAX_CHARS + 50), 'm1')
    expect(t.end()![0].length).toBe(REPLY_MAX_CHARS)
  })

  it('at most REPLIES_MAX messages: the oldest goes first', () => {
    const s = session()
    for (let i = 0; i <= REPLIES_MAX; i++) s.words(`Words ${i}.`, `m${i}`)
    const got = s.end()!
    expect(got).toHaveLength(REPLIES_MAX)
    expect(got[0]).toBe('Words 1.')
  })

  it('one window for the hooks and the runner (noteTurnReply): main lane only, bounded in count and size, sent-back ids dropped', () => {
    let m: Map<string, string> | undefined
    expect(noteTurnReply(m, { delta: 'x', parentToolUseId: 'toolu-1' }), 'a helper\'s lane is not his reading').toBeUndefined()
    expect(noteTurnReply(m, { delta: 'x', replayed: true })).toBeUndefined()
    for (let i = 0; i < 200; i++) m = noteTurnReply(m, { delta: `Row ${i}. `, msgId: `m${i}` })
    expect(m!.size).toBe(REPLIES_MAX)
    m = noteTurnReply(m, { delta: 'y'.repeat(REPLY_MAX_CHARS + 50), msgId: 'm199' })
    expect(m!.get('m199')!.length).toBe(REPLY_MAX_CHARS)
    dropSentBackReplies(m, ['m199', 7])
    expect(m!.has('m199')).toBe(false)
  })

  it('the window keeps the order of its messages against the lines the CLI took, read without taking, emptied with the turn (derive/turn-marks.ts)', () => {
    const s = session()
    const t0 = Date.now() - 60_000
    s.take(['qm-first'], t0)
    s.words('Fence: posts in.', 'm1')
    s.words(' And the gate.', 'm1')
    s.take(['qm-mid'], t0 + 1000)
    s.words(`Seeds: Friday.\n${LINE}`, 'm2')
    const win = s.peek()
    expect(win.messages).toEqual([{ text: 'Fence: posts in. And the gate.', seq: 2 }, { text: `Seeds: Friday.\n${LINE}`, seq: 4 }])
    expect(win.takes).toEqual([{ rowIds: ['qm-first'], seq: 1, at: t0 }, { rowIds: ['qm-mid'], seq: 3, at: t0 + 1000 }])
    expect(win.openedAt).toBe(t0)
    // Read, never taken: the turn's end still gets every message.
    expect(s.end()).toHaveLength(2)
    expect(s.peek()).toEqual({ messages: [], takes: [] })
  })
})
