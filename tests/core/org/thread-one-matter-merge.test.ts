/**
 * One matter, one card (experiment threads_one_matter), entrance 3: Walnut's own merge carries the
 * moving card's words onto the kept card, each as a message of its own, and a merge that loses nothing of his needs no second
 * read (thread-audit-merge.ts losesNothing). Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { mergeStored, messagesOn, numbered } from '../../helpers/numbered-threads.js'
import { losesNothing } from '../../../src/core/org/thread-audit-merge.js'
import { mergeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const NOW = Date.parse('2026-11-30T12:00:00Z')
const H = 3_600_000
const at = (msAgo: number) => new Date(NOW - msAgo).toISOString()
const card = (id: string, extra: Partial<OrgThread> = {}): OrgThread => ({
  id, title: `Card ${id}`, state: 'answered', createdAt: at(10 * H), updatedAt: at(H), reply: 'The greenhouse vents open again since the new motor went in.', replyAt: at(H),
  messages: [{ id: `tm-${id.slice(3)}`, at: at(10 * H), text: 'The vents stay shut at noon.', via: 'chat', answer: { text: 'The motor was replaced.', at: at(9 * H) } }], ...extra,
} as OrgThread)
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'node-garden', threads })

describe('Walnut\'s merge carries the moving card\'s summary', () => {
  const into = card('th-m1', { reply: 'The vents open again.', replyAt: at(5 * H) })
  const from = card('th-m2', { reply: 'The vent motor is under warranty until May.', replyAt: at(1.5 * H), messages: [{ id: 'tm-m2', at: at(3 * H), text: 'Is the motor under warranty?', via: 'chat', answer: { text: 'Yes, until May.', at: at(2 * H) } }] as OrgThread['messages'] })
  it('a caller that asks for no carry loses the moving card\'s summary; unset, a merge that is not his own carries it', () => {
    const r = mergeThreads(file([into, from]), 'th-m2', 'th-m1', 'agent', at(0), { carry: false })
    expect(r.thread.reply).toBe('The vents open again.')
    expect(mergeThreads(file([into, from]), 'th-m2', 'th-m1', 'agent', at(0)).thread.reply).toBe('The vent motor is under warranty until May.')
    // His own merge changes no summary unless asked.
    expect(mergeThreads(file([into, from]), 'th-m2', 'th-m1', 'human', at(0)).thread.reply).toBe('The vents open again.')
  })
  it('with carry the newer summary is the card\'s, at its time; the older one is a message on it, whoever merges', () => {
    const r = mergeStored(file([into, from]), 'th-m2', 'th-m1', 'agent', at(0), { carry: true })
    expect(r.thread.reply).toBe('The vent motor is under warranty until May.')
    expect(r.thread.replyAt).toBe(from.replyAt)
    for (const merged of [r, mergeStored(file([into, from]), 'th-m2', 'th-m1', 'human', at(0))]) {
      const words = messagesOn(merged.thread, at(0))
      for (const x of ['The vents open again.', 'The vent motor is under warranty until May.']) expect(words.filter(([w]) => w === x), x).toEqual([[x, 'read']])
    }
    const older = mergeStored(file([{ ...into, replyAt: at(H) }, from]), 'th-m2', 'th-m1', 'agent', at(0), { carry: true })
    expect(older.thread.reply).toBe('The vents open again.')
  })
  it('a merge loses nothing only when every message of both is still on the card as it was', () => {
    // As stored: a card with no numbers yet is refused, his newer message on the other card would read its answer.
    expect(losesNothing(from, into, NOW, false)).toBe(false)
    const [into5, from5] = numbered(file([into, from]), at(0)).threads as [OrgThread, OrgThread]
    expect(losesNothing(from5, into5, NOW, false)).toBe(true)
    // A question of his still without its answer, or a decision.
    expect(losesNothing({ ...from5, messages: [{ id: 'tm-m3', at: at(H), text: 'And the vents?', via: 'chat' }] as OrgThread['messages'] }, into5, NOW, false)).toBe(false)
    expect(losesNothing({ ...from5, state: 'needs' }, into5, NOW, false)).toBe(false)
    // Of any length.
    expect(losesNothing({ ...from5, reply: 'w'.repeat(1990), replyAt: at(1) }, into5, NOW, false)).toBe(true)
  })
  it('a merge across two nodes never goes by rule: its words leave the node he wrote to, so the second read decides', () => {
    expect(losesNothing(from, into, NOW, true)).toBe(false)
  })
})
