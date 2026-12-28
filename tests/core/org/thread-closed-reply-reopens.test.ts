/**
 * His reply on a closed card opens that card again, whoever closed it and however long ago
 * (src/core/org/threads-model.ts fileMessage, 2026-12-19: a thread is one request of his, and a reply
 * on a closed one once opened a new `follows` thread unless he closed it within 10 minutes or Walnut
 * settled it). A card merged away takes his words where it lives now; one moved to another node is
 * never opened here (the send path hands it on: thread-capture.ts). Invented garden data.
 */
import { describe, it, expect } from 'vitest'
import { fileMessage, type OrgThread, type ThreadClosed, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { settleLetterThread } from '../../../src/core/org/letter-thread-model.js'
import { userWordsOf } from '../../../src/core/org/thread-row-words.js'
import { planThreadWrites, type StatusThreadLine } from '../../../src/core/sessions/status-thread-line.js'

const AT = '2026-12-01T08:00:00.000Z'
/** Nine days after the card was closed: far past any window the old rule had. */
const LATER = '2026-12-10T08:00:00.000Z'

/** He read its one answer: an unread one keeps a card open (thread-status5.ts holdsForHim). */
const seen = (t: OrgThread): OrgThread => ({ ...t, messages: t.messages.map((m) => ({ ...m, readAt: AT })) })
function bed(id: string, closed?: ThreadClosed, more: Partial<OrgThread> = {}): OrgThread {
  return {
    id, title: `Bed ${id.slice(-2)}`, titled: true, state: 'answered', createdAt: AT, updatedAt: AT, by: 'task:garden',
    messages: [{ id: `tm-${id.slice(3)}0000`, at: AT, text: 'How deep is the bed?', via: 'chat', sid: 's1', answer: { text: 'Two spades.', at: AT, sid: 's1' } }],
    ...(closed ? { closed } : {}), ...more,
  }
}
const file = (...threads: OrgThread[]): ThreadsFile => ({ taskId: 'garden', threads } as ThreadsFile)
const reply = (threadId: string, via: 'follow-up' | 'chat' = 'follow-up') =>
  ({ text: 'And the north bed?', via, threadId, at: LATER, newThreadId: 'th-0e0001' } as const)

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
    // An hour after the move, so the moved record is still kept (a closed record goes after its week).
    const r = fileMessage(file(moved), { ...reply('th-ab05'), at: '2026-12-01T09:00:00.000Z' })
    expect(r.joined).toBeUndefined()
    expect(r.file.threads.find((t) => t.id === 'th-ab05' && !t.closed)).toBeUndefined()
    // Where his words went here (review 2026-12-20 C16): a thread of their own that follows the moved one,
    // never the moved record (the send path hands his reply on to where it lives: thread-capture.ts).
    expect(r.created).toBe(true)
    expect(r.thread.id).toBe('th-0e0001')
    expect(r.thread.follows).toBe('th-ab05')
    expect(r.thread.messages.map((m) => m.text)).toEqual(['And the north bed?'])
    expect(r.file.threads.find((t) => t.id === 'th-ab05')?.messages).toHaveLength(1)
  })

  // His typed answer to a letter makes two writes with no order between them: the letter settles its thread, and his
  // words are filed there. On 2026-12-20 (review B5) the words filed second left it closed, so the order decided
  // whether he saw it closed or working (2026-12-22, main CI). Words he typed are the session's to work on: open and
  // working in both orders, on the letter's own thread, with no new card beside it.
  for (const [how, outcome] of [
    ['his words alone', { kind: 'his', words: 'You wrote back: "Yes, and water them first."' }],
    ['a button pick with a note', { kind: 'his', words: 'You answered: Yes (Yes, and water them first.)' }],
  ] as const) {
    it(`${how}: the letter's thread is open and working, the letter settled first or his words filed first`, () => {
      const waiting = seen(bed('th-ab06', undefined, { state: 'needs', ask: 'Plant the beds now?', letter: { id: 'lt-garden1', task: 'garden', options: [{ id: 'yes', label: 'Yes' }] } } as Partial<OrgThread>))
      const settle = (f: ThreadsFile) => settleLetterThread(f, 'th-ab06', outcome, '2026-12-01T08:01:00.000Z')
      const words = (f: ThreadsFile) => fileMessage(f, { text: 'Yes, and water them first.', via: 'letter', threadId: 'th-ab06', at: '2026-12-01T08:01:00.000Z', newThreadId: 'th-0e0002' })
      const settled = settle(file(waiting))!
      expect(settled.thread.closed).toMatchObject({ how: 'acked', by: 'human' })
      const settleFirst = words(settled.file).file
      const filed = words(file(waiting)).file
      const wordsFirst = settle(filed)?.file ?? filed
      for (const end of [settleFirst, wordsFirst]) {
        expect(end.threads.map((t) => t.id)).toEqual(['th-ab06'])
        const t = end.threads[0]!
        expect(t.closed).toBeUndefined()
        expect(t.state).toBe('working')
        expect(t.messages.at(-1)?.text).toBe('Yes, and water them first.')
      }
    })
  }

  it('a bare button pick settles the letter\'s thread, and files no words that would open it', () => {
    const waiting = seen(bed('th-ab06', undefined, { state: 'needs', ask: 'Plant the beds now?', letter: { id: 'lt-garden1', task: 'garden', options: [{ id: 'yes', label: 'Yes' }] } } as Partial<OrgThread>))
    expect(settleLetterThread(file(waiting), 'th-ab06', { kind: 'his', words: 'You answered: Yes' }, AT)!.thread).toMatchObject({ state: 'answered', closed: { how: 'acked', by: 'human' } })
    const pick = (note: string) => `[Letter reply] Your user answered a letter you sent them.\n---letter-answer-abc123---\nletter: lt-garden1\nsubject: Beds\nanswer: Yes${note}\n---letter-answer-abc123--- (end of letter answer)`
    expect(userWordsOf(pick(''), { inChat: false })).toBeNull()
    expect(userWordsOf(pick('\nnote: Water them first.'), { inChat: false })?.text).toBe('Water them first.')
  })

  // Review 2026-12-20 C11: the turn's own done line, read before his reply came, must not close the card
  // his reply opened again (status-thread-line.ts movedSince: the line names the last message it read).
  it('a done line of the same turn, read before his reply, closes nothing his reply opened again', () => {
    const closed = bed('th-ab07', { how: 'acked', at: AT, by: 'task:garden' })
    const stale: StatusThreadLine = { id: 'th-ab07', title: closed.title, state: 'done', progress: 'Two spades deep.', upTo: closed.messages.at(-1)!.id }
    const r = fileMessage(file(closed), reply('th-ab07'))
    expect(r.joined).toBe('reopened')
    for (const side of [false, true]) {
      const plan = planThreadWrites(r.file, [stale], [], {}, side)
      expect(plan.outcomes.map((o) => o.why), String(side)).toEqual(['he_wrote_since'])
      expect(plan.writes).toEqual([])
    }
  })
})
