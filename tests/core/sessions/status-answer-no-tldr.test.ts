/**
 * threads_explicit_open: a thread's one line (`latest`) is its TL;DR, the node's own to write
 * (thread_create, thread_update tldr, its reply's own line). The status question Walnut asks after a
 * turn writes none, whatever its answer says (src/core/sessions/status-thread-line.ts withoutTldr).
 * QA 2026-12-18, six real-session runs: the answer's words put a reason the reply never gave under
 * eight cards' subjects, and one run wrote one unrelated line on 12 threads. A reply's own card lines
 * still write it. Off: a status answer writes the line as before. Invented garden data.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-status-answer-no-tldr'))

import { setThreadsKept } from '../../../src/core/org/threads-kept.js'
import { setReplyTag } from '../../../src/core/org/reply-card-switch.js'
import { setReplyIsCard } from '../../../src/core/org/reply-is-card-switch.js'
import { setOneMatter } from '../../../src/core/org/thread-one-matter.js'
import { setAgentFiles, setChatFirst, setExplicitOpen } from '../../../src/core/org/thread-agent-files-switch.js'
import { planThreadWrites } from '../../../src/core/sessions/status-thread-line.js'
import { emptyThreads, fileMessage, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 11, 18, 9, min)).toISOString()
const BY = 'task:lead-1' as const
const OP = { sid: 'lead-session', since: at(3) }
const TLDR = 'Slug holes in the lettuce: traps set.'
const INVENTED = 'Slugs made the holes; beer traps are set'
function on(explicit: boolean) { setThreadsKept(true); setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setAgentFiles(true); setChatFirst(true); setExplicitOpen(explicit) }
afterEach(() => { setThreadsKept(false); setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setAgentFiles(false); setChatFirst(false); setExplicitOpen(false) })

/** Twelve open threads of his questions, each with its own one line. */
function twelve(): ThreadsFile {
  let f = emptyThreads('lead-1')
  for (let i = 0; i < 12; i++) {
    f = fileMessage(f, { text: `what about bed ${i}?`, via: 'chat', at: at(i % 3) }).file
    const id = f.threads[f.threads.length - 1]!.id
    f = updateThread(f, id, { title: `Bed ${i}`, state: 'working', latest: `${TLDR} (${i})` }, BY, at(2)).file
  }
  return f
}
const lines = (f: ThreadsFile, state: 'working' | 'answered') => f.threads.map((t) => ({ id: t.id, title: t.title, state, progress: INVENTED }))

describe('the status answer writes no thread\'s one line', () => {
  for (const state of ['working', 'answered'] as const) {
    it(`${state}: none of twelve threads takes its words as its TL;DR`, () => {
      on(true)
      const f = twelve()
      const plan = planThreadWrites(f, lines(f, state), [], {}, true, OP)
      // Off, the same answer writes that line on every one of them: the case is real.
      // (an answered line with nothing under his message writes nothing either way: answeredReadable)
      on(false)
      if (state === 'working') expect(planThreadWrites(f, lines(f, state), [], {}, true, OP).writes.filter((w) => w.patch.latest === INVENTED).length).toBe(12)
      on(true)
      for (const w of plan.writes) {
        expect(w.patch.latest, w.id).toBeUndefined()
        expect(w.fallback?.latest, w.id).toBeUndefined()
      }
    })
  }
  it('a reply\'s own card lines still write it', () => {
    on(true)
    const f = twelve()
    const plan = planThreadWrites(f, [{ id: f.threads[0]!.id, title: 'Bed 0', state: 'working', latest: 'Traps set; check them at dusk.' }], [], {}, false, OP)
    expect(plan.writes.some((w) => w.patch.latest === 'Traps set; check them at dusk.')).toBe(true)
  })
  it('off: a status answer writes it as before', () => {
    on(false)
    const f = twelve()
    const plan = planThreadWrites(f, lines(f, 'working').slice(0, 1), [], {}, true, OP)
    expect(plan.writes.some((w) => w.patch.latest === INVENTED)).toBe(true)
  })
})
