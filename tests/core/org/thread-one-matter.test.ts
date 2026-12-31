/**
 * One matter, one card (experiment threads_card_check, its own switch): the one function that reads a card being
 * made against the open cards of its matter (same, different, unsure, no answer in time, no card to
 * read), which cards it reads, the earlier result kept under a decision asked on a card, and the
 * new-decision rule. Invented garden data (the merge's carry: thread-one-matter-merge.test.ts).
 */
import { describe, expect, it } from 'vitest'
import { marked } from 'marked'
import { withEarlier, withoutEarlier, EARLIER_MAX } from '../../../src/core/org/thread-one-matter.js'
import { returnLack } from '../../../src/core/org/thread-return.js'
import { updateThread, THREAD_REPLY_MAX, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const NOW = Date.parse('2026-11-30T12:00:00Z')
const H = 3_600_000
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const card = (id: string, extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Card ${id}`, state: 'answered', createdAt: at(10 * H), updatedAt: at(H), reply: 'The greenhouse vents open again since the new motor went in.', replyAt: at(H),
  messages: [{ id: `tm-${id.slice(3)}`, at: at(10 * H), text: 'The vents stay shut at noon.', via: 'chat', answer: { text: 'The motor was replaced.', at: at(9 * H) } }], ...extra,
} as OrgThread)
const NODE = 'node-garden'
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: NODE, threads })


describe('the earlier note a merge writes', () => {
  it('a table in it stays a table: its lines are kept, whole or cut, in one note, and what comes after it is no row of it', () => {
    const table = 'Two motors were tried.\n\n| Motor | Hours |\n| --- | --- |\n| Old | 12 |\n| New | 90 |\n\nThe new one runs cooler.'
    const note = (w: string) => w.split('**Earlier on this card:** ')[1]!
    expect(note(withEarlier('Pick: A or B.', table, THREAD_REPLY_MAX))).toBe(table.replace(/\n\n/g, '\n \n'))
    const drawn = marked.parse(note(withEarlier('Pick: A or B.', table, THREAD_REPLY_MAX))) as string
    expect([drawn.match(/<tr>/g)?.length, /<p>The new one runs cooler\.<\/p>/.test(drawn)]).toEqual([3, true])
    const long = note(withEarlier('Pick: A or B.', `${table}\n\n${'More on it. '.repeat(60)}`, THREAD_REPLY_MAX))
    expect(long.startsWith('Two motors were tried.\n \n| Motor | Hours |\n| --- | --- |\n| Old | 12 |')).toBe(true)
    expect([long.length <= EARLIER_MAX, long.endsWith('\u2026'), long.includes('\n\n')]).toEqual([true, true, false])
  })
  it('keeps it as one short note, cut first, never twice', () => {
    const s = withEarlier('Pick the vent motor: A or B.', 'The old motor failed twice this week.', THREAD_REPLY_MAX)
    expect(s).toBe('Pick the vent motor: A or B.\n\n**Earlier on this card:** The old motor failed twice this week.')
    expect(withEarlier(s, 'Another result.', THREAD_REPLY_MAX)).toBe('Pick the vent motor: A or B.\n\n**Earlier on this card:** Another result.')
    expect(withoutEarlier(s)).toBe('Pick the vent motor: A or B.')
    expect(withEarlier('Pick: A or B. The old motor failed twice this week.', 'The old motor failed twice this week.', THREAD_REPLY_MAX)).not.toContain('Earlier')
    const long = withEarlier('x'.repeat(100), 'y'.repeat(2000), THREAD_REPLY_MAX)
    expect(long.length).toBeLessThanOrEqual(100 + 40 + EARLIER_MAX)
    expect(withEarlier('z'.repeat(THREAD_REPLY_MAX - 10), 'kept?', THREAD_REPLY_MAX)).toBe('z'.repeat(THREAD_REPLY_MAX - 10))
  })
})

describe('new words over a result he has not read', () => {
  it('a decision or a new result is written alone: the older one stands as a reply of its own (thread-reply-note-store.test.ts)', () => {
    const unread = () => card('th-u1', { messages: [], reply: 'The greenhouse vents open again since the new motor went in.', replyAt: at(H) })
    const words = 'The vent timer is set to open at 11:00.'
    for (const by of ['task:node-garden', 'task:node-shed'] as const) expect(updateThread(file([unread()]), 'th-u1', { state: 'answered', reply: words }, by, at(0)).thread.reply).toBe(words)
    const ask = { state: 'needs', ask: 'Which vent motor do we order?', reply: 'Order motor A: it is quieter and in stock.', options: [{ label: 'Motor A', recommended: true, detail: 'I order motor A from the supplier today' }, { label: 'Motor B', detail: 'I order motor B; it arrives in May' }], user_kind: 'spending', user_kind_why: 'It spends his money on a new motor for the greenhouse.' } as const
    expect(updateThread(file([unread()]), 'th-u1', ask as never, 'task:node-garden', at(0)).thread).toMatchObject({ state: 'needs', reply: ask.reply })
  })
})

describe('a new decision about the matter is asked on its card', () => {
  const asked = card('th-k1', { needsAt: at(5 * H), options: undefined, messages: [{ id: 'tm-k1', at: at(4 * H), text: 'Go with the cheaper one.', via: 'chat' }] as OrgThread['messages'] })
  const patch = { state: 'needs' as const, ask: 'Which seed tray size?', since_you_wrote: 'Ordered the cheaper motor.', decision: 'new' as const }
  it('a new decision on a card that asked before is its own card, as today', () => {
    expect(returnLack(asked, patch, 'task:node-garden', true)).toBe('new')
    expect(returnLack(asked, patch, 'task:node-garden', true)).toBe('new')
  })
  it('a card that asked him before takes no new decision; his words since may be only a follow-up', () => {
    expect(returnLack(asked, patch, 'task:node-garden', true)).toBe('new')
    // A follow-up question on a card still waiting on him: the decision he was asked is never rewritten.
    const followed = card('th-k2', { needsAt: at(5 * H), state: 'working', messages: [{ id: 'tm-k2', at: at(4 * H), text: 'Which one is quieter?', via: 'follow-up' }] as OrgThread['messages'] })
    expect(returnLack(followed, patch, 'task:node-garden', true)).toBe('new')
    // A card that never asked him takes it (its result kept under the question, above).
    expect(returnLack(card('th-k3'), patch, 'task:node-garden', true)).toBeNull()
  })
  // Never written over: it is stored beside the one that waits (two-questions-one-request.test.ts), but a letter's own buttons answer the letter alone.
  it('another decision goes on the card of one still waiting on him, unless that one is a letter with live buttons', () => {
    const waiting = { ...asked, state: 'needs' as const, options: [{ id: 'o1', label: 'Larch' }, { id: 'o2', label: 'Oak' }] } as OrgThread
    const other = { ...patch, options: [{ label: 'Small' }, { label: 'Large' }] } as never
    expect(returnLack(waiting, other, 'task:node-garden', false)).toBeNull()
    const letter = { id: 'lt-seed-tray', task: 'node-garden', options: [{ id: 'o1', label: 'Larch' }, { id: 'o2', label: 'Oak' }] }
    expect(returnLack({ ...waiting, letter } as OrgThread, other, 'task:node-garden', false)).toBe('new')
  })
})
