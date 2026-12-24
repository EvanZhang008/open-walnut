/**
 * Standing lines (src/core/hints/standing-lines.ts): a notice's fixed sentence goes whole once per
 * conversation, then as its short form, whole again after a compaction and every
 * STANDING_FULL_EVERY messages; a fork's hook statement never stands for it.
 */
import { describe, expect, it } from 'vitest'
import { STANDING_FULL_EVERY, standingLine, standingLineKeys, swapStandingLines, withoutStandingLines } from '../../../src/core/hints/standing-lines.js'
import { advanceHintState } from '../../../src/core/hints/hint-send.js'
import { LIVE_STATE_CLOSE, LIVE_STATE_CLOSE_SHORT, pushBody } from '../../../src/core/sessions/status-riding.js'
import { threadRecheckBody } from '../../../src/core/org/thread-recheck.js'
import { UNSEEN_HEAD, UNSEEN_HEAD_SHORT } from '../../../src/core/org/thread-unseen-ask.js'
import { THREADS_WRITE_END, THREADS_WRITE_END_SHORT } from '../../../src/lib/turn-end-marker.js'
import type { SessionHintState } from '../../../src/core/types.js'

type Rec = { hintState?: SessionHintState; lastCompactUuid?: string; lastCompactAt?: string; inPlaceRewinds?: never[] }
const NOW = Date.parse('2026-12-24T10:00:00Z')
/** One message through the send path's two steps: swap, then record what went whole. */
function send(rec: Rec, message: string, i = 0): string {
  const swap = swapStandingLines(message, rec)
  rec.hintState = advanceHintState(rec.hintState, rec, swap.told, { now: NOW + i * 1000 })
  return swap.text
}

describe('standing lines', () => {
  const note = pushBody(['- "Prune the hedge" (t-1): Working.'])

  it('the status note closes with a registered sentence, so a reworded close cannot slip past the swap', () => {
    expect(standingLineKeys()).toContain('status-live-state')
    expect(note.endsWith(LIVE_STATE_CLOSE)).toBe(true)
    const withAsks = pushBody(['- "Prune the hedge" (t-1): Working.'], ['- th-1: which saw?'])
    expect(swapStandingLines(withAsks, { hintState: { sends: 3, told: { 'line:status-live-state': { send: 3, hash: 'whole', at: '' } } } }).text).toContain('nothing above asks you to act.')
    expect(swapStandingLines(withAsks, { hintState: { sends: 3, told: { 'line:status-live-state': { send: 3, hash: 'whole', at: '' } } } }).text).not.toContain(LIVE_STATE_CLOSE.slice(0, 60))
  })

  it('whole on the first notice, short after it, whole again every STANDING_FULL_EVERY messages', () => {
    const rec: Rec = {}
    const got = Array.from({ length: STANDING_FULL_EVERY * 2 + 1 }, (_, i) => send(rec, note, i).endsWith(LIVE_STATE_CLOSE))
    expect(got.map((whole, i) => (whole ? i : -1)).filter((i) => i >= 0)).toEqual([0, STANDING_FULL_EVERY, STANDING_FULL_EVERY * 2])
    expect(send(rec, note)).toBe(note.replace(LIVE_STATE_CLOSE, LIVE_STATE_CLOSE_SHORT))
  })

  it('whole again after the conversation was compacted, and never short on a fork\'s word', () => {
    const rec: Rec = { lastCompactUuid: 'c0', lastCompactAt: new Date(NOW - 3_600_000).toISOString() }
    expect(send(rec, note)).toContain(LIVE_STATE_CLOSE)
    expect(send(rec, note)).toContain(LIVE_STATE_CLOSE_SHORT)
    Object.assign(rec, { lastCompactUuid: 'c1', lastCompactAt: new Date(NOW).toISOString() })
    expect(send(rec, note)).toContain(LIVE_STATE_CLOSE)
    // A fork's hooks state it (no boundary of the session's near): what the conversation held stands.
    rec.hintState = advanceHintState(rec.hintState, rec, { 'line:status-live-state': 'whole' }, { now: NOW + 3_600_000, byHook: true, count: false })
    expect(send(rec, note)).toContain(LIVE_STATE_CLOSE_SHORT)
    // A session never told, whose only word is a fork's: whole.
    const fresh: Rec = { lastCompactUuid: 'c0', lastCompactAt: new Date(NOW - 3_600_000).toISOString() }
    fresh.hintState = advanceHintState(undefined, fresh, { 'line:status-live-state': 'whole' }, { now: NOW, byHook: true, count: false })
    expect(send(fresh, note)).toContain(LIVE_STATE_CLOSE)
  })

  it('the threads reminder: its two fixed sentences go whole once, then short, beside another reason\'s head too', () => {
    const thread = { id: 'th-0a0a0a0a', title: 'Hedge', state: 'working', messages: [], createdAt: '', updatedAt: '' } as never
    const overdue = [{ thread, overdue: { why: 'open', since: '2026-12-24T01:00:00Z' } }] as never
    const extra = [{ reason: 'unseen', text: '- th-0b0b0b0b "Saw": 3 replies he has not read.' }] as never
    for (const due of [[] as never, overdue]) {
      const rec: Rec = {}
      const body = `<note>\n${threadRecheckBody(due, NOW, extra)}</note>`
      expect(send(rec, body)).toBe(body)
      const next = send(rec, body)
      expect(next).toBe(body.replace(UNSEEN_HEAD, UNSEEN_HEAD_SHORT).replace(THREADS_WRITE_END, THREADS_WRITE_END_SHORT))
      expect(next).not.toContain(UNSEEN_HEAD)
      expect(next).not.toContain(THREADS_WRITE_END)
    }
  })

  it('no record, an unregistered sentence, and a message without one are left as they are', () => {
    expect(swapStandingLines(note, null)).toEqual({ text: note, told: {} })
    expect(swapStandingLines('Nothing fixed here.', {})).toEqual({ text: 'Nothing fixed here.', told: {} })
  })

  it('whole again after an in-place rewind and in a new conversation under the same record', () => {
    const rec: Rec = {}
    send(rec, note)
    expect(send(rec, note)).toContain(LIVE_STATE_CLOSE_SHORT)
    rec.inPlaceRewinds = [{} as never]
    expect(send(rec, note)).toContain(LIVE_STATE_CLOSE)
    expect(send(rec, note)).toContain(LIVE_STATE_CLOSE_SHORT)
    // A resume into a new conversation, a migration, a plan executed with a compaction: the record drops them.
    rec.hintState = withoutStandingLines({ ...rec.hintState!, told: { ...rec.hintState!.told, 'role-rules': { send: 1, hash: 'x', at: '' } } })
    expect(Object.keys(rec.hintState!.told)).toEqual(['role-rules'])
    expect(send(rec, note)).toContain(LIVE_STATE_CLOSE)
  })

  it('words that quote the sentence inside a line stay as written', () => {
    const rec: Rec = {}
    send(rec, note)
    const quoted = `The note ends with "${LIVE_STATE_CLOSE}" every time.`
    expect(send(rec, quoted)).toBe(quoted)
  })

  it('a short form must be shorter than its sentence', () => {
    expect(() => standingLine('bad', 'short', 'longer than it')).toThrow()
  })
})
