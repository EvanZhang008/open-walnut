/**
 * The title a kept thread takes once other questions merged into it (src/core/org/thread-one-reply.ts
 * titledForAll). "One reply, one card" (mergeOneReply, threads_each_question) was removed on
 * 2026-12-19: only the agent files his messages. Pure.
 */
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, setAnswers, updateThread, type OrgThread, type ThreadAnswer, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { titledForAll } from '../../../src/core/org/thread-one-reply.js'

const NODE = 'orchard-one-reply-node'
const BY = `task:${NODE}` as const
const T0 = Date.now() - 60 * 60_000
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()

const Q_PAINT = 'What paint does the shed door need, and how many coats?'
const Q_HINGE = 'Does the top hinge need oil as well?'
const Q_ORDER = 'Which goes on first, the primer or the gloss?'
const R_PAINT = 'The shed door takes exterior gloss over one coat of primer: two coats of gloss, sanded lightly in between.'

const ask = (f: ThreadsFile, text: string, sec: number) => fileMessage(f, { text, via: 'chat', at: at(sec) })
const line = (f: ThreadsFile, id: string, patch: Parameters<typeof updateThread>[2], sec: number) => updateThread(f, id, patch, BY, at(sec), undefined, { line: true }).file
const answered = (f: ThreadsFile, id: string, title: string, sec: number) => line(f, id, { state: 'answered', title }, sec)
const reply = (text: string, sec: number): ThreadAnswer => ({ text, at: at(sec) })
const thread = (f: ThreadsFile, id: string): OrgThread => f.threads.find((t) => t.id === id)!

/** His first question, answered; then two more within a minute, each a thread of its own. */
function three() {
  const a = ask(emptyThreads(NODE), Q_PAINT, 0)
  let f = setAnswers(a.file, new Map([[a.message.id, reply(R_PAINT, 26)]])).file
  f = answered(f, a.thread.id, 'Shed door: which paint, how many coats', 27)
  const b = ask(f, Q_HINGE, 53)
  const c = ask(b.file, Q_ORDER, 67)
  return { f: c.file, paint: a.thread.id, hinge: b.thread.id, order: c.thread.id }
}
/** The node's lines: both read answered, titled, no summary. */
const lines = (s: ReturnType<typeof three>, f = s.f) => answered(answered(f, s.hinge, 'Top hinge needs oil first', 103), s.order, 'Paint order: primer, then gloss', 103)

describe('the kept thread\'s title', () => {
  it('names every question, the node\'s own only when it wrote each; one title for two that say the same', () => {
    const s = three()
    const f = lines(s)
    const a = thread(f, s.hinge)
    const b = thread(f, s.order)
    expect(thread(titledForAll(f, [a, { ...b, titled: undefined }]), s.hinge).titled).toBeUndefined()
    expect(titledForAll(f, [a, { ...b, title: ` ${a.title.toUpperCase()} ` }])).toBe(f)
    expect(titledForAll(f, [a])).toBe(f)
  })
})
