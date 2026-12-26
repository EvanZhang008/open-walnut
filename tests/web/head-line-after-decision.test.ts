/**
 * The line under a card's title never asks what he has decided (2026-12-26: "Pick a day for the van" stood there after he had
 * picked the day). The node's line stands until he decides, and again once the node writes one after that
 * (src/core/org/thread-line-over.ts); in between the card says what he chose, or, where he answered in words, its next words of its own.
 */
import { describe, expect, it } from 'vitest'
import { updateThread, type OrgThread } from '../../src/core/org/threads-model'
import { headTldrOf, type CardDrawn, type HeadThread } from '../../web/src/components/org/thread-tldr'

const at = (h: number) => `2026-12-20T${String(h).padStart(2, '0')}:00:00.000Z`
const NOTHING = [] as unknown as CardDrawn
const ABOUT = 'Order the plants in as few trips as we can.'
const thread = (acted: object | null, more: object = {}): HeadThread => ({
  id: 'th-van', title: 'The plant order', state: acted ? 'answered' : 'needs', latest: 'Pick a day for the van', latest_at: at(8), description: ABOUT,
  ...(acted ? {} : { ask: 'Which day does the van come?' }),
  messages: [{ id: 'm1', at: at(7), text: 'order the plants', replies: [{ name: 'A1', kind: 'ask', from: 'ask', at: at(8), filedAt: at(8), text: 'The van is free on two days.', ask: 'Which day does the van come?', ...(acted ? { acted } : {}) }] }],
  ...more,
}) as never
const line = (t: HeadThread) => headTldrOf(t, { drawn: NOTHING })

describe('the line under a card\'s title', () => {
  it('is the node\'s own while the question waits', () => expect(line(thread(null))).toBe('Pick a day for the van'))
  it('says what he chose once he has', () => {
    const acted = { how: 'choice', at: at(9), pick: { label: 'On Monday' } }
    expect(line(thread(acted))).toBe('Chose On Monday')
    expect(line(thread(acted, { latest_at: undefined })), 'a line whose time is not known stands as it did').toBe('Pick a day for the van')
    expect(line(thread(acted, { latest: undefined, latest_at: undefined, description: undefined })), 'never a title alone').toBe('Chose On Monday')
    expect(line(thread(acted, { state: 'needs', ask: 'Who opens the gate?' })), 'the next question is in its own box').toBe('Chose On Monday')
  })
  it('asks him nothing he has answered in his own words', () => {
    const acted = { how: 'reply', at: at(9), ended: true }
    expect(line(thread(acted))).toBe(ABOUT)
    expect(line(thread(acted, { description: undefined, ask: 'Which day does the van come?' })), 'nor by the question the thread still keeps').toBeNull()
  })
  it('is the node\'s own again once it writes one after his decision', () => {
    expect(line(thread({ how: 'choice', at: at(9) }, { latest: 'The van comes on Monday', latest_at: at(10) }))).toBe('The van comes on Monday')
  })
  it('stays as it was when he only acknowledged', () => {
    const read = thread(null, { state: 'answered', ask: undefined }) as { messages: Array<{ replies: object[] }> }
    read.messages[0]!.replies = [{ name: 'A1', kind: 'answer', at: at(8), text: 'Done.', acted: { how: 'ack', at: at(9) } }]
    expect(line(read as never)).toBe('Pick a day for the van')
  })
})

describe('the node\'s next words, with no line of their own', () => {
  const after = (acted: object | null, latest_at = at(8)) => updateThread({ version: 1, taskId: 'node', threads: [{ ...thread(acted), createdAt: at(6), latest_at }] } as never, 'th-van', { reply: 'The van is booked for Monday at nine.', state: 'answered' } as never, 'agent', at(10)).file.threads[0] as OrgThread
  const chose = { how: 'choice', at: at(9), pick: { label: 'On Monday' } }
  it('take the line that asks what he has decided off the card for good', () => expect(after(chose).latest).toBeUndefined())
  it('leave one written after his decision', () => expect(after(chose, '2026-12-20T09:30:00.000Z').latest).toBe('Pick a day for the van'))
  it('leave one of a thread with nothing decided', () => {
    const open = updateThread({ version: 1, taskId: 'node', threads: [{ ...thread(null), createdAt: at(6), state: 'answered', ask: undefined, messages: [{ id: 'm1', at: at(7), text: 'order the plants' }] }] } as never, 'th-van', { reply: 'All of it fits in one van.', state: 'answered' } as never, 'agent', at(10)).file.threads[0] as OrgThread
    expect(open.latest).toBe('Pick a day for the van')
  })
})
