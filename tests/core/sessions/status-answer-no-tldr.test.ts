/**
 * threads_explicit_open: a thread's one line (`latest`) is its TL;DR, the node's own to write
 * (thread_create, thread_update tldr, its reply's own line). The status question Walnut asks after a
 * turn writes none, nor the card's words: it moves the state alone (src/core/sessions/status-thread-line.ts stateOnlyLine).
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
import { emptyThreads, fileMessage, setAnswers, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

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

/** One thread of his question, its answer under his message (nothing of his waits), no words on its card yet. */
function answeredNoWords(): ThreadsFile {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'why are there holes in the lettuce?', via: 'chat', at: at(0) }).file
  const id = f.threads[0]!.id
  f = updateThread(f, id, { title: 'Lettuce holes', state: 'working', latest: TLDR }, BY, at(1)).file
  return setAnswers(f, new Map([[f.threads[0]!.messages[0]!.id, { text: 'Beer traps are set around the bed.', at: at(1) }]])).file
}

describe('the status answer writes no thread\'s one line, nor its card\'s words', () => {
  it('answered on a card with nothing to read: its words reach neither the one line nor the card', () => {
    const f = answeredNoWords()
    const id = f.threads[0]!.id
    const say = [{ id, title: 'Lettuce holes', state: 'answered' as const, progress: INVENTED }]
    // Off, the case is real: the words go on the card.
    on(false)
    expect(JSON.stringify(planThreadWrites(f, say, [], {}, true, OP).writes)).toContain(INVENTED)
    on(true)
    const plan = planThreadWrites(f, say, [], {}, true, OP)
    expect(JSON.stringify(plan.writes)).not.toContain(INVENTED)
    // Nothing it planned to write is told as written when it wrote nothing.
    for (const o of plan.outcomes) if (o.why === 'written') expect(plan.writes.some((w) => w.id === o.id)).toBe(true)
  })

  for (const state of ['working', 'answered'] as const) {
    it(`${state}: none of twelve threads takes its words as its TL;DR`, () => {
      on(true)
      const f = twelve()
      const plan = planThreadWrites(f, lines(f, state), [], {}, true, OP)
      // Off, the same answer writes that line on every one of them: the case is real.
      // (answered: his question waits with no answer under it, so a line writes nothing either way: answerInReply)
      on(false)
      if (state === 'working') expect(planThreadWrites(f, lines(f, state), [], {}, true, OP).writes.filter((w) => w.patch.latest === INVENTED).length).toBe(12)
      on(true)
      expect(JSON.stringify(plan.writes)).not.toContain(INVENTED)
      for (const o of plan.outcomes) if (o.why === 'written') expect(plan.writes.some((w) => w.id === o.id)).toBe(true)
    })
  }
  it('a reply\'s own card lines still write it', () => {
    on(true)
    const f = twelve()
    const plan = planThreadWrites(f, [{ id: f.threads[0]!.id, title: 'Bed 0', state: 'working', latest: 'Traps set; check them at dusk.' }], [], {}, false, OP)
    expect(plan.writes.some((w) => w.patch.latest === 'Traps set; check them at dusk.')).toBe(true)
  })
  it('a thread with no TL;DR yet takes its first card line\'s latest= as its TL;DR (e7d47ac7 rq-aeeccb3e4def)', () => {
    on(true)
    let f = fileMessage(emptyThreads('lead-1'), { text: 'why are there holes in the cabbage?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    f = updateThread(f, id, { title: 'Cabbage holes', state: 'working' }, BY, at(1)).file
    expect(f.threads[0]!.latest).toBeUndefined()
    const plan = planThreadWrites(f, [{ id, title: 'Cabbage holes', state: 'answered', latest: 'Cabbage holes: beer traps set.' }], [], {}, false, OP)
    const w = plan.writes.find((x) => x.id === id)
    expect(w?.patch.latest).toBe('Cabbage holes: beer traps set.')
    expect(updateThread(f, id, w!.patch, BY, at(4), undefined, { line: true }).thread.latest).toBe('Cabbage holes: beer traps set.')
  })
  it('off: a status answer writes it as before', () => {
    on(false)
    const f = twelve()
    const plan = planThreadWrites(f, lines(f, 'working').slice(0, 1), [], {}, true, OP)
    expect(plan.writes.some((w) => w.patch.latest === INVENTED)).toBe(true)
  })
})
