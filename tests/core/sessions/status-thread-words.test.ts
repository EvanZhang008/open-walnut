/**
 * A status line's words are written as given; no check filters an agent's text by the words it
 * contains. The state the line gives decides what happens to the card; its words are the writer's,
 * also when they point elsewhere, ask the user something or repeat the user's own words. Until
 * 2026-12-23 such a line was dropped, and a card kept an older result.
 * src/core/sessions/status-threads.ts planThreadWrites.
 */
import { describe, expect, it } from 'vitest'
import { planThreadWrites } from '../../../src/core/sessions/status-threads.js'
import { emptyThreads, fileMessage, setAnswers, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (min: number) => new Date(Date.UTC(2026, 10, 24, 12, min)).toISOString()
const HIS = 'how tall should the orchard fence be?'
const WORDS = [
  'Two metres keeps the deer out; the posts are ordered.',
  'Already told you in the chat.',
  'This card was replaced by the newer one; please pick there.',
  'Do you want the posts in oak or in chestnut?',
  HIS,
]

/** His request, answered at 1. */
function asked(): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads('lead-1'), { text: HIS, via: 'chat', at: at(0) }).file
  const id = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Two metres keeps the deer out.', at: at(1) }]])).file
  f = updateThread(f, id, { title: 'Orchard fence', state: 'answered', reply: 'Two metres.' }, 'task:lead-1', at(1)).file
  return { f, id }
}

describe('a line\'s words', () => {
  it('are the card\'s summary, whatever they say, in the state the line gives', () => {
    const { f, id } = asked()
    for (const progress of WORDS) {
      const { writes } = planThreadWrites(f, [{ id, title: 'x', state: 'answered', progress }], [])
      expect(writes.find((w) => w.id === id)?.patch.reply, progress).toBe(progress)
    }
  })

  it('go with the close of a request he reacted to, and open a new subject', () => {
    const { f, id } = asked()
    for (const progress of WORDS) {
      const close = planThreadWrites(f, [{ id, title: 'x', state: 'done', progress }], [], { seen: [{ id }] }).writes.find((w) => w.patch.close)
      expect(close?.patch, progress).toEqual({ close: 'acked', reply: progress, line_done: true })
      expect(planThreadWrites(emptyThreads('lead-1'), [], [{ title: 'Spring seed order', state: 'working', progress }]).opens[0].text).toBe(progress)
    }
  })
})
