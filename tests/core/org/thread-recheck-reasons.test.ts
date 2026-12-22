/**
 * The lines of the thread reminder's note that are not overdue ones (src/core/org/thread-recheck.ts
 * NOTE_REASONS): one entry per reason, each behind its own switch.
 *
 * Covered: every reason of the table has its switch, its due rule, its line, its mark and its words
 * for the note's head and envelope (a new entry fails until it has them); a note with such lines and
 * overdue ones, a thread that owes him an answer keeping its overdue line, the cap of eight; and with
 * no such line the note is what it was before the table, byte for byte. That a listed task's own
 * progress names no thread is held on a real server: tests/e2e/thread-listed-task-quiet.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { EXPERIMENTAL_FEATURES, keepsOwnSwitch } from '../../../src/core/experimental.js'
import { buildWalnutMessage } from '../../../src/core/peers/walnut-message-tag.js'
import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import {
  NOTE_REASONS, noteNames, threadRecheckBody, threadRecheckMessage, threadsDueRecheck,
  type NoteLine, type NoteReasonContext,
} from '../../../src/core/org/thread-recheck.js'
import { THREADS_WRITE_END } from '../../../src/lib/turn-end-marker.js'

const T0 = Date.parse('2026-12-10T08:00:00Z')
const MIN = 60_000
const H = 60 * MIN
const NOW = T0 + 4 * H
const iso = (ms: number) => new Date(T0 + ms).toISOString()
const LEAD = { id: 'lead-orchard' }

afterEach(() => setThreadsKept(false))

/** Answered and handed to the trellis task, last written an hour after T0; he read the answer. */
const answered = (n: number, over: Partial<OrgThread> = {}): OrgThread => ({
  id: `th-trellis0${n}`, title: `Trellis row ${n}`, titled: true, state: 'answered', tasks: [`task-row-${n}`], by: `task:${LEAD.id}`,
  messages: [{ id: `tm-trellis0${n}01`, at: iso(0), text: `build trellis row ${n}`, via: 'chat', answer: { text: 'The row task builds it.', at: iso(MIN) }, readAt: iso(2 * MIN) }],
  reply: 'The row task builds it.', replyAt: iso(H), createdAt: iso(0), updatedAt: iso(H), ...over,
}) as OrgThread
/** His message with no reply since T0. */
const unanswered = (id: string, title: string): OrgThread => ({
  id, title, titled: true, state: 'new', by: 'human', createdAt: iso(0), updatedAt: iso(0),
  messages: [{ id: `tm-${id.slice(3)}`, at: iso(0), text: 'did the seedlings get water?', via: 'chat' }],
}) as OrgThread
/** Answered and read, then he asked again two hours after T0 and got no reply. */
const askedAgain = (n: number): OrgThread => ({
  ...answered(n), state: 'working',
  messages: [...answered(n).messages, { id: `tm-trellis0${n}02`, at: iso(2 * H), text: 'and the netting?', via: 'chat' }],
}) as OrgThread
/** His question holds only the node's holding words; the thread was set aside as handed on. */
const ctx: NoteReasonContext = { node: LEAD, nowMs: NOW }

describe('every reason of the note', () => {
  const entries = Object.entries(NOTE_REASONS)

  it('has a switch that is its own experiment, off by default and on with Threads (in the Threads set)', () => {
    expect(entries.map(([name]) => name)).toEqual(['unseen'])
    for (const [name, reason] of entries) {
      const feature = EXPERIMENTAL_FEATURES.find((f) => f.id === reason.switch)
      expect(feature, name).toBeTruthy()
      expect(feature!.default, name).toBe(false)
      expect((feature as { inThreadsSet?: boolean }).inThreadsSet, name).toBe(true)
      expect(keepsOwnSwitch(reason.switch), name).toBe(false)
    }
  })

  it.each(entries)('%s has a due rule, a line, a mark, and words for the note\'s head and envelope', (_name, reason) => {
    expect(typeof reason.due).toBe('function')
    expect(typeof reason.line).toBe('function')
    expect(typeof reason.mark).toBe('function')
    expect(reason.head.trim().length).toBeGreaterThan(20)
    expect(reason.about.trim().length).toBeGreaterThan(10)
    // Its due rule answers null for a thread it does not name, so the note is unchanged for it.
    expect(reason.due(unanswered('th-water00001', 'Water the seedlings'), ctx)).toBeNull()
  })
})

describe('the note', () => {
  const water = unanswered('th-water00001', 'Water the seedlings')
  const overdue = () => threadsDueRecheck([water], NOW)
  const OVERDUE_LINE = '- th-water00001 "Water the seedlings": his last message (4 hours ago) has no reply on this thread (state new). Answer it now: thread_update with the summary and answered or needs, or pending if it only went to a team.'
  const OVERDUE_HEAD = 'These threads are due a check. Answer missing replies; an unchanged ask is not a reason to remind him again.'
  const line = (n: number): NoteLine => ({ thread: answered(n), reason: 'unseen', fact: {}, text: `- th-trellis0${n} unseen` })

  it('with no line of another reason is what it was before the table, byte for byte', () => {
    expect(overdue()).toHaveLength(1)
    const body = `${OVERDUE_HEAD}\n${OVERDUE_LINE}\n${THREADS_WRITE_END}`
    expect(threadRecheckBody(overdue(), NOW)).toBe(body)
    expect(threadRecheckBody(overdue(), NOW, [])).toBe(body)
    const envelope = buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut: threads', outcome: 'threads-overdue', note: 'threads with no reply for too long' }, body })
    expect(threadRecheckMessage(overdue(), NOW)).toBe(envelope)
    expect(threadRecheckMessage(overdue(), NOW, [])).toBe(envelope)
  })

  it('with Walnut keeping the threads, the two overdue lines still say the status question in the same words', () => {
    setThreadsKept(true)
    expect(threadRecheckBody(overdue(), NOW)).toContain('(state new). Answer it now; its line (in Walnut\'s status question) sets its summary and state (waiting if a team has it); a decision for him is thread_update into needs.')
    const quiet = { ...answered(5), state: 'working', updatedAt: iso(5 * MIN) } as OrgThread
    const due = threadsDueRecheck([quiet], NOW)
    expect(due).toHaveLength(1)
    expect(threadRecheckBody(due, NOW)).toContain('he does not see it. Give it a line in Walnut\'s status question: answered with the result, waiting if a team has it, or done.')
  })

  it('a thread that owes him an answer keeps its overdue line in the note: another reason\'s line on it waits, unmarked', () => {
    const asked = askedAgain(4)
    const due = threadsDueRecheck([asked], NOW)
    expect(due[0].overdue.unanswered).toBe(true)
    const other: NoteLine = { thread: asked, reason: 'unseen', fact: {}, text: '- th-trellis04 unseen' }
    const names = noteNames(due, [other])
    expect(names.lines).toEqual([])
    expect(names.shown).toEqual(due)
    expect(names.woke).toEqual(due)
  })

  it('names eight threads at most, the other reasons\' lines first; an overdue thread past the cap waits unmarked for the next pass', () => {
    const extra = Array.from({ length: 6 }, (_, i) => line(i + 1))
    const many = Array.from({ length: 5 }, (_, i) => unanswered(`th-water0000${i + 1}`, `Bed ${i + 1}`))
    const due = threadsDueRecheck(many, NOW)
    expect(due).toHaveLength(5)
    const names = noteNames(due, extra)
    expect(names.lines).toHaveLength(6)
    expect(names.shown.map((d) => d.thread.id)).toEqual(['th-water00001', 'th-water00002'])
    expect(names.woke).toEqual(names.shown)
    expect(threadRecheckBody(names.shown, NOW, names.lines).split('\n').filter((l) => l.startsWith('- th-'))).toHaveLength(8)
    // More lines than the note holds: eight of them, no overdue line, the rest next pass.
    const nine = noteNames(due, Array.from({ length: 9 }, (_, i) => line(i + 1)))
    expect(nine.lines).toHaveLength(8)
    expect(nine.shown).toEqual([])
    expect(nine.woke).toEqual([])
    // Nothing of another reason: the overdue threads as they were.
    expect(noteNames(due, [])).toEqual({ lines: [], shown: due, woke: due })
  })
})
