/**
 * The threads reminder wakes a node for one thing (2026-12-23, the user: one reminder for "he wrote and got
 * no answer", no pile of nags): a message of his with no reply. A working thread with nothing new of his on
 * it never does, however long it sits and whatever the node writes on it (2026-11-23, the org reflection:
 * 51 notices in one night, 57 of their 64 lines a working thread the user could not see).
 */
import { describe, it, expect } from 'vitest'
import { REPLY_DUE_MS } from '../../../src/core/org/thread-view.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { wakingTriggers, type TriggerFact } from '../../../src/core/user-status-sync.js'
import { threadsDueRecheck } from '../../../src/core/org/thread-recheck.js'

const T0 = Date.parse('2026-11-23T04:00:00Z')
const MIN = 60_000
const iso = (ms: number) => new Date(T0 + ms).toISOString()

/** A working thread: his ask, the node's answer he already read, then only the node's own writes. */
function quiet(over: Partial<OrgThread> = {}): OrgThread {
  return {
    id: 'th-374c86860fce', title: 'Fix the land queue', state: 'working', by: 'task:node', createdAt: iso(0), updatedAt: iso(5 * MIN),
    messages: [{ id: 'tm-000000000001', at: iso(0), text: 'land it please', via: 'chat', answer: { at: iso(MIN), text: 'Queued; it goes tonight.' }, readAt: iso(2 * MIN) }],
    ...over,
  } as OrgThread
}

describe('what the reminder wakes a node for', () => {
  it('his message with no reply, past the reply clock; never a working thread he was answered on, nor an answer he has not read', () => {
    const now = T0 + 5 * MIN + REPLY_DUE_MS
    const unanswered = quiet({ id: 'th-aaaaaaaaaaa1', messages: [{ id: 'tm-000000000002', at: iso(0), text: 'and the phone?', via: 'chat' }] } as Partial<OrgThread>)
    const unseen = quiet({ id: 'th-aaaaaaaaaaa2', messages: [{ id: 'tm-000000000003', at: iso(0), text: 'status?', via: 'chat', answer: { at: iso(MIN), text: 'Half done.' } }] } as Partial<OrgThread>)
    for (const later of [0, 8 * 60 * MIN, 48 * 60 * MIN]) {
      expect(threadsDueRecheck([unanswered, unseen, quiet()], now + later).map((d) => d.thread.id), `+${later}`).toEqual(['th-aaaaaaaaaaa1'])
    }
  })

  it('once per stretch: reminded, it is due again only after he writes, never after what the node writes', () => {
    const t = quiet({ messages: [{ id: 'tm-000000000005', at: iso(0), text: 'and the phone?', via: 'chat' }] } as Partial<OrgThread>)
    const at = 5 * MIN + REPLY_DUE_MS
    const reminded = { ...t, recheck: { since: iso(5 * MIN), at: iso(at), why: 'reply' as const } }
    expect(threadsDueRecheck([reminded], T0 + at + 10 * 60 * MIN)).toEqual([])
    // A write of the node's that answers nothing: it was told, and he has nothing new to say.
    const wrote = { ...reminded, updatedAt: iso(at + 5 * MIN) }
    expect(threadsDueRecheck([wrote], T0 + at + 5 * MIN + REPLY_DUE_MS)).toEqual([])
    const again = { ...wrote, messages: [...t.messages, { id: 'tm-000000000006', at: iso(at + 10 * MIN), text: 'and the tablet?', via: 'chat' }] } as OrgThread
    expect(threadsDueRecheck([again], T0 + at + 10 * MIN + REPLY_DUE_MS)).toHaveLength(1)
  })
})

describe('only what will really wake the node counts (user-status-sync.ts wakingTriggers)', () => {
  const task = { recheck_watch: [], phase_changed_at: iso(30 * MIN), status_report: undefined } as never
  const awake = (list: TriggerFact[], workEndedMs: number | undefined, anyRunning = false) => wakingTriggers(task, list, { anyRunning, workEndedMs }).map((t) => t.id)

  it('an outside watch counts; an own-work watch only while its work is in flight; a spent one-shot does not', () => {
    const outside: TriggerFact = { id: 'trg-review', name: 'review', fires: 0 }
    // The Mac queue's own-work watch: armed until the task completes, its last check after the work ended said idle.
    const idleOwn: TriggerFact = { id: 'trg-queue', name: 'queue', ownWork: true, lastCheck: { idle: true, atMs: T0 + 20 * MIN } }
    const busyOwn: TriggerFact = { id: 'trg-queue2', name: 'queue', ownWork: true }
    // Fired once at 10 min; a turn took it (the phase moved at 30 min) and no report spoke since.
    const spent: TriggerFact = { id: 'trg-once', name: 'once', fires: 1, firedAtMs: T0 + 10 * MIN }
    expect(awake([outside, idleOwn, busyOwn, spent], T0 + 10 * MIN)).toEqual(['trg-review', 'trg-queue2'])
    // While a turn runs a one-shot still stands; an idle mark from before the work ended does not count.
    expect(awake([spent], T0, true)).toEqual(['trg-once'])
    expect(awake([idleOwn], T0 + 25 * MIN)).toEqual(['trg-queue'])
  })
})
