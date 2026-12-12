/**
 * A done line the Done check read `handed`, or one under holding words, closes nothing (review r2 of the
 * holding-words fix, B1 and M2; the task owner, 2026-12-12): the check says the work is not done, so the
 * card stays as it was and the session is told (nothing_to_read). Before, the close went on and its
 * fallback, applied when the store refuses the close (he pinned it, he wrote and has not reacted), read
 * answered with the handed words: the QA failure again. src/core/sessions/status-thread-line.ts
 * readablePlan and planThreadWrites. Invented workshop data.
 */
import { describe, it, expect } from 'vitest'
import { emptyThreads, fileMessage, openThread, setAnswers, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { planThreadWrites, type StatusThreadLine } from '../../../src/core/sessions/status-thread-line.js'

const at = (m: number) => new Date(Date.UTC(2026, 11, 12, 12, m)).toISOString()
const NODE = 'task:kitchen-9' as const
const HANDED = 'The hardware store run is queued for the afternoon slot.'

/** A card the task opened itself, answered once and back at work. */
function nodeCard(): { f: ThreadsFile; id: string } {
  const r = openThread(emptyThreads('kitchen-9'), { title: 'Shelf screws', text: 'Looking for longer screws', from: 'node', state: 'answered', reply: 'Earlier: the wall is plasterboard, brackets into studs.' }, NODE, at(1))
  return { f: updateThread(r.file, r.thread.id, { state: 'working' }, NODE, at(2), { sid: 's1' }).file, id: r.thread.id }
}

const doneLine = (f: ThreadsFile, id: string, progress: string, doneHeld: boolean): StatusThreadLine => {
  const t = f.threads.find((x) => x.id === id)!
  return { id, title: t.title, state: 'done', progress, ...(doneHeld ? { doneHeld: true as const } : {}), upTo: t.messages[t.messages.length - 1]?.id ?? '' }
}

describe('a done line that holds the work closes nothing', () => {
  it('read handed by the Done check: no close and no fallback answered with its words; nothing_to_read', () => {
    const { f, id } = nodeCard()
    const p = planThreadWrites(f, [doneLine(f, id, HANDED, true)], [], {}, false)
    expect(p.writes).toEqual([])
    expect(p.outcomes).toEqual([{ id, why: 'nothing_to_read', news: true }])
  })

  it('under holding words: no close either; nothing_to_read', () => {
    const { f, id } = nodeCard()
    const p = planThreadWrites(f, [doneLine(f, id, 'On it, will report back.', false)], [], {}, false)
    expect(p.writes).toEqual([])
    expect(p.outcomes.map((o) => o.why)).toEqual(['nothing_to_read'])
  })

  it('a done line with a result still closes, its fallback answered with those words (the door stays open)', () => {
    const { f, id } = nodeCard()
    const words = 'Bought two boxes of 80 mm screws; the brackets are up.'
    const p = planThreadWrites(f, [doneLine(f, id, words, false)], [], {}, false)
    expect(p.writes).toHaveLength(1)
    expect(p.writes[0]!.patch.close).toBe('dropped')
    expect(p.writes[0]!.fallback?.reply).toBe(words)
  })

  it.each(['working', 'answered'] as const)('his request on a %s card, read handed: nothing written, nothing_to_read', (state) => {
    let f = fileMessage(emptyThreads('kitchen-9'), { text: 'can you plan the kitchen shelves?', via: 'chat', at: at(0) }).file
    const id = f.threads[0]!.id
    f = setAnswers(f, new Map([[f.threads[0]!.messages[0]!.id, { text: 'On it.', at: at(1) }]])).file
    f = updateThread(f, id, { title: 'Kitchen shelves', state, reply: 'Wall is plasterboard; brackets go into the studs at 40 and 80 cm.' }, NODE, at(2), { sid: 's1' }).file
    const p = planThreadWrites(f, [doneLine(f, id, HANDED, true)], [], {}, false)
    expect(p.writes).toEqual([])
    expect(p.outcomes.map((o) => o.why)).toEqual(['nothing_to_read'])
  })
})
