/**
 * The writes behind "one subject is one thread":
 * - a bare reaction ("Done") goes to the thread of the node's newest answer, never a new thread,
 *   because it has no subject of its own and would split one subject over several threads;
 * - a node's summary may name a path or a phrase from the person's message: it is written as given.
 */
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, isPlainReaction, SAME_CONVERSATION_MS, updateThread } from '../../../src/core/org/threads-model.js'

const T0 = Date.UTC(2026, 0, 5, 6, 0)
const at = (ms: number) => new Date(T0 + ms).toISOString()
const MIN = 60_000
const NODE = 'task:node-1' as const

function answered() {
  const asked = fileMessage(emptyThreads('n'), { text: 'where is the seed list task?', via: 'chat', at: at(0) })
  const file = updateThread(asked.file, asked.thread.id, { state: 'answered', reply: 'The seed list work is task "Spring seed list": 3 of 5 beds done.' }, NODE, at(5 * MIN)).file
  return { file, id: asked.thread.id }
}

describe('a bare reaction', () => {
  it('goes under the thread of the newest answer, an hour later too', () => {
    const { file, id } = answered()
    const r = fileMessage(file, { text: 'Done', via: 'chat', at: at(60 * MIN), joinRecent: SAME_CONVERSATION_MS })
    expect(r.created).toBe(false)
    expect(r.thread.id).toBe(id)
    expect(r.file.threads).toHaveLength(1)
  })

  it('goes to the thread of the newest word of the node whatever its state, and moves no state', () => {
    const { file, id: older } = answered()
    // A later ask, answered "on it" (working): the "ok" is about that one, not the older answered thread, which is already read.
    const read = updateThread(file, older, { known: 'all' }, 'human', at(59 * MIN)).file
    const asked = fileMessage(read, { text: 'also water the beds by the garden shed', via: 'chat', at: at(60 * MIN) })
    const onIt = updateThread(asked.file, asked.thread.id, { state: 'working', reply: 'Watering the beds by the garden shed now: about 10 minutes.' }, NODE, at(61 * MIN)).file
    const r = fileMessage(onIt, { text: 'ok', via: 'chat', at: at(70 * MIN), joinRecent: SAME_CONVERSATION_MS })
    expect(r.thread.id).toBe(asked.thread.id)
    expect(r.thread.state).toBe('working')
    expect(r.file.threads.find((t) => t.id === older)!.state).toBe('answered')
    // On an answered thread a plain reaction keeps it answered (and in sight until it is acknowledged).
    const done = fileMessage(file, { text: 'thanks', via: 'chat', at: at(70 * MIN), joinRecent: SAME_CONVERSATION_MS })
    expect(done.thread.id).toBe(older)
    expect(done.thread.state).toBe('answered')
  })

  it('a message with a subject of its own is still a new thread', () => {
    const { file } = answered()
    const r = fileMessage(file, { text: 'also check the label colors', via: 'chat', at: at(60 * MIN), joinRecent: SAME_CONVERSATION_MS })
    expect(r.created).toBe(true)
  })

  it('with no answer to react to, it is its own thread', () => {
    const asked = fileMessage(emptyThreads('n'), { text: 'where is the seed list task?', via: 'chat', at: at(0) })
    const r = fileMessage(asked.file, { text: 'thanks', via: 'chat', at: at(60 * MIN), joinRecent: SAME_CONVERSATION_MS })
    expect(r.created).toBe(true)
  })

  it.each(['Done', 'ok, thanks', 'Thanks!', '\u597d\u7684', '\u6536\u5230\uff0c\u8c22\u8c22', '\ud83d\udc4d'])('reads %s as a bare reaction', (text) => {
    expect(isPlainReaction(text)).toBe(true)
  })
  it.each(['Done? not yet', 'ok but why is it slow', 'thanks, now do the back side'])('reads %s as more than a reaction', (text) => {
    expect(isPlainReaction(text)).toBe(false)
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
