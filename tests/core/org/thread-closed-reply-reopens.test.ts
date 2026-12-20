/**
 * His reply on a closed card opens that card again, whoever closed it and however long ago
 * (src/core/org/threads-model.ts fileMessage, 2026-12-19: a thread is one request of his, and a reply
 * on a closed one once opened a new `follows` thread unless he closed it within 10 minutes or Walnut
 * settled it). A card merged away takes his words where it lives now; one moved to another node is
 * never opened here (the send path hands it on: thread-capture.ts). Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { fileMessage, type OrgThread, type ThreadClosed, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const AT = '2026-12-01T08:00:00.000Z'
/** Nine days after the card was closed: far past any window the old rule had. */
const LATER = '2026-12-10T08:00:00.000Z'

function bed(id: string, closed?: ThreadClosed, more: Partial<OrgThread> = {}): OrgThread {
  return {
    id, title: `Bed ${id.slice(-2)}`, titled: true, state: 'answered', createdAt: AT, updatedAt: AT, by: 'task:garden',
    messages: [{ id: `tm-${id.slice(3)}0000`, at: AT, text: 'How deep is the bed?', via: 'chat', sid: 's1', answer: { text: 'Two spades.', at: AT, sid: 's1' } }],
    ...(closed ? { closed } : {}), ...more,
  }
}
const file = (...threads: OrgThread[]): ThreadsFile => ({ taskId: 'garden', threads } as ThreadsFile)
const reply = (threadId: string, via: 'follow-up' | 'chat' = 'follow-up') =>
  ({ text: 'And the north bed?', via, threadId, at: LATER, newThreadId: 'th-new0001' } as const)

const CLOSERS: Array<[string, ThreadClosed]> = [
  ['he closed it himself, days ago', { how: 'acked', at: AT, by: 'human' }],
  ['Walnut settled it', { how: 'acked', at: AT, by: 'agent', settled: 'chat' }],
  ['its session closed it', { how: 'acked', at: AT, by: 'task:garden' }],
  ['Walnut dropped it', { how: 'dropped', at: AT, by: 'agent' }],
]

describe('his reply on a closed card opens that card again', () => {
  for (const [who, closed] of CLOSERS) {
    it(`whoever closed it: ${who}`, () => {
      const r = fileMessage(file(bed('th-ab01', closed, { doneAt: AT, lineState: 'done' } as Partial<OrgThread>)), reply('th-ab01'))
      expect(r.created).toBe(false)
      expect(r.joined).toBe('reopened')
      expect(r.thread.id).toBe('th-ab01')
      expect(r.thread.closed).toBeUndefined()
      expect(r.thread.follows).toBeUndefined()
      // The close's done mark and the status answer's state mark go with it.
      expect((r.thread as OrgThread & { doneAt?: string }).doneAt).toBeUndefined()
      expect((r.thread as OrgThread & { lineState?: string }).lineState).toBeUndefined()
      expect(r.thread.state).toBe('working')
      expect(r.thread.messages.at(-1)?.text).toBe('And the north bed?')
      expect(r.file.threads.filter((t) => !t.closed)).toHaveLength(1)
    })
  }

  it('his answer from the closed card (a chat message naming it) opens it too', () => {
    const r = fileMessage(file(bed('th-ab02', { how: 'acked', at: AT, by: 'human' })), reply('th-ab02', 'chat'))
    expect(r.joined).toBe('reopened')
    expect(r.thread.id).toBe('th-ab02')
    expect(r.thread.closed).toBeUndefined()
  })

  it('a card merged away takes it where it lives now, never a new thread', () => {
    const into = bed('th-ab03', undefined, { was: ['th-ab04'] } as Partial<OrgThread>)
    const gone = bed('th-ab04', { how: 'dropped', at: AT, by: 'task:garden' }, { mergedInto: { id: 'th-ab03', title: 'Bed 03', at: AT, by: 'task:garden' } } as Partial<OrgThread>)
    const r = fileMessage(file(into, gone), reply('th-ab04'))
    expect(r.created).toBe(false)
    expect(r.thread.id).toBe('th-ab03')
    expect(r.thread.messages.at(-1)?.text).toBe('And the north bed?')
    // Never opened again (the record itself may be swept: a closed record is kept a week).
    expect(r.file.threads.find((t) => t.id === 'th-ab04' && !t.closed)).toBeUndefined()
  })

  it('a card moved to another node is never opened here', () => {
    const moved = bed('th-ab05', { how: 'dropped', at: AT, by: 'task:garden' }, { movedTo: { task: 'orchard', title: 'Orchard', at: AT } } as Partial<OrgThread>)
    const r = fileMessage(file(moved), reply('th-ab05'))
    expect(r.joined).toBeUndefined()
    expect(r.file.threads.find((t) => t.id === 'th-ab05' && !t.closed)).toBeUndefined()
  })
})
