/**
 * The writes behind "one subject is one thread":
 * - a bare reaction ("Done") goes to the thread of the node's newest answer, never a new thread,
 *   because it has no subject of its own and would split one subject over several threads;
 * - a node's summary may name a path or a phrase from the person's message: it is written as given.
 */
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, SAME_CONVERSATION_MS, updateThread } from '../../../src/core/org/threads-model.js'

const T0 = Date.UTC(2026, 0, 5, 6, 0)
const at = (ms: number) => new Date(T0 + ms).toISOString()
const MIN = 60_000
const NODE = 'task:node-1' as const

function answered() {
  const asked = fileMessage(emptyThreads('n'), { text: 'where is the seed list task?', via: 'chat', at: at(0) })
  const file = updateThread(asked.file, asked.thread.id, { state: 'answered', reply: 'The seed list work is task "Spring seed list": 3 of 5 beds done.' }, NODE, at(5 * MIN)).file
  return { file, id: asked.thread.id }
}

describe('what he writes in the chat with no card named', () => {
  it('an ok goes on no card by itself, whichever the node wrote last: it is his own message, and no card moves', () => {
    const { file, id } = answered()
    const asked = fileMessage(file, { text: 'also water the beds by the garden shed', via: 'chat', at: at(60 * MIN) })
    const onIt = updateThread(asked.file, asked.thread.id, { state: 'working', reply: 'Watering the beds by the garden shed now: about 10 minutes.' }, NODE, at(61 * MIN)).file
    for (const [before, text] of [[file, 'Done'], [file, 'thanks'], [onIt, 'ok']] as const) {
      const r = fileMessage(before, { text, via: 'chat', at: at(70 * MIN), joinRecent: SAME_CONVERSATION_MS })
      expect([r.created, r.joined, r.message.act], text).toEqual([true, undefined, undefined])
      for (const t of before.threads) expect(r.file.threads.find((x) => x.id === t.id), text).toEqual(t)
    }
    expect(onIt.threads.map((t) => t.id)).toContain(id)
  })

  it('a message with a subject of its own is still a new thread', () => {
    const { file } = answered()
    const r = fileMessage(file, { text: 'also check the label colors', via: 'chat', at: at(60 * MIN), joinRecent: SAME_CONVERSATION_MS })
    expect(r.created).toBe(true)
  })

  it('with no answer before it, it is its own thread too', () => {
    const asked = fileMessage(emptyThreads('n'), { text: 'where is the seed list task?', via: 'chat', at: at(0) })
    const r = fileMessage(asked.file, { text: 'thanks', via: 'chat', at: at(60 * MIN), joinRecent: SAME_CONVERSATION_MS })
    expect(r.created).toBe(true)
  })

})

describe('a summary that quotes the message', () => {
  it('is written as given: a path from the message given back as proof, a phrase from the message', () => {
    const { file, id } = answered()
    const asked = fileMessage(file, { text: 'fix the bug in the shelf page where the ribbon overlaps the border text, look at /tmp/shots/shelf-overlap-border-ribbon-2026-01-05.png please', via: 'follow-up', threadId: id, at: at(80 * MIN) })
    expect(() => updateThread(asked.file, id, { reply: 'Fixed the overlap: /tmp/shots/shelf-overlap-border-ribbon-2026-01-05.png now shows the ribbon below the border.' }, NODE, at(90 * MIN))).not.toThrow()
    expect(() => updateThread(asked.file, id, { reply: 'Fixed the shelf page where the ribbon overlaps the border text: a CSS z-index, live now.' }, NODE, at(90 * MIN))).not.toThrow()
  })
})
