/**
 * A card that owes him an answer never reads finished (threads_reply_is_card, the last item of
 * review round 3): an answered card with a question of his on holding words and an answer he has not
 * read is drawn in Done's group with the to-review word, never "Done" (thread-badge.ts threadBadge,
 * the fact owesAnswer in core/org/thread-done-kind.ts). After his Acknowledge the store sets it
 * working, and the badge follows the state. Data written with the switch off holds no holding words,
 * and its badge is as before. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { THREAD_GROUP_LABELS, FOR_INFO_LABEL, threadGroupOf } from '../../src/core/org/thread-groups.js'
import { listedForHim } from '../../src/core/org/thread-view.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { doneKind } from '../../src/core/org/thread-done-kind.js'
import { threadBadge } from '../../web/src/components/org/thread-badge'

const NOW = Date.parse('2026-12-03T12:00:00.000Z')
const at = (min: number) => new Date(NOW - 60 * 60_000 + min * 60_000).toISOString()
const HELD = { text: 'Checking the farm shop now.', at: at(3), part: true, interim: true }
function card(held: boolean, state = 'answered', q2Read = false): OrgThread {
  return {
    id: 'th-000000c00001', title: 'Hinge pins', titled: true, createdAt: at(0), updatedAt: at(12), state, reply: 'The farm shop has them.', replyAt: at(12), replyIs: 'reply',
    messages: [
      { id: 'tm-c00001', at: at(1), text: 'How long are the hinge pins?', via: 'chat', answer: held ? HELD : { text: 'Ten centimetres.', at: at(3), part: true } },
      { id: 'tm-c00002', at: at(10), text: 'Where do we get them?', via: 'chat', answer: { text: 'The farm shop has them.', at: at(12), part: true }, ...(q2Read ? { readAt: at(20) } : {}) },
    ],
  } as unknown as OrgThread
}
const listed = (t: OrgThread) => listedForHim([t], NOW).includes(t)
const badge = (t: OrgThread) => threadBadge(t, listed(t), NOW)

describe('a card that owes him an answer never reads finished', () => {
  it('before his Acknowledge: Done\'s group, the to-review word, never "Done"', () => {
    const t = card(true)
    expect(threadGroupOf(t, listed(t), NOW)).toBe('read')
    expect(badge(t).label).toBe(FOR_INFO_LABEL)
    expect(badge(t).label).not.toBe('Done')
  })

  it('after it (the store set working): the working word, from the state alone', () => {
    const t = card(true, 'working', true)
    expect(badge(t)).toMatchObject({ group: 'working', label: THREAD_GROUP_LABELS.working })
  })

  it('a decision his question set aside (Not decided yet): never "Done", nor when the node said done on it', () => {
    for (const doneAt of [undefined, at(13)]) {
      const t = { ...card(false), askAfterAnswer: { patch: { state: 'needs', ask: 'Which hinge?' }, by: 'task:garden', at: at(12), for: 'tm-c00002' }, ...(doneAt ? { doneAt } : {}) } as unknown as OrgThread
      expect(doneKind(t)).toBe(false)
      expect(badge(t)).toMatchObject({ group: 'read', label: FOR_INFO_LABEL })
    }
  })

  it('a card that owes nothing reads as before', () => {
    const t = card(false)
    expect(badge(t)).toMatchObject({ group: 'read', label: THREAD_GROUP_LABELS.read })
  })
})
