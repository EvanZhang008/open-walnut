/**
 * A reply that only tells how the work goes, as the next build stores it (`told`), is read by this one as `working`
 * (src/core/org/thread-requests.ts validReplies): going back to this build brings nothing back to him unread.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { normalizeRequestFields, stillHis, validReplies, type RequestThread } from '../../../src/core/org/thread-requests.js'
import { status5Of, type Status5Thread } from '../../../src/core/org/thread-status5.js'

const AT = '2026-11-10T09:00:00.000Z'
const told = { name: 'A1', id: 'rp-00000000a001', at: AT, filedAt: AT, kind: 'update', text: 'Digging the north bed now.', from: 'summary', told: true, acted: { at: AT, how: 'told' } }

describe('a reply stored as told', () => {
  it('is holding words here, with no act on it', () => {
    const { told: _told, acted: _acted, ...rest } = told
    expect(validReplies([told])).toEqual([{ ...rest, kind: 'working' }])
  })

  it('is read so from a stored message', () => {
    expect(normalizeRequestFields({ req: 1, round: 'A', replies: [told] } as never).replies!.map((r) => [r.kind, r.acted])).toEqual([['working', undefined]])
  })

  it('keeps an act of his own', () => {
    const acted = { at: '2026-11-10T10:00:00.000Z', how: 'ack' }
    expect(validReplies([{ ...told, acted }])).toMatchObject([{ kind: 'working', acted }])
  })

  it('leaves the thread what it was: nothing to read, his question at work', () => {
    const thread = (reply: object) => ({ id: 'th-00000000a001', title: 'North bed', state: 'working', createdAt: AT, updatedAt: AT, messages: [{ id: 'tm-00000000a001', at: AT, text: 'Is it dug?', via: 'chat', req: 1, round: 'A', replies: validReplies([reply]) }] })
    const [was, now] = [{ ...told, kind: 'working', told: undefined, acted: undefined }, told].map(thread)
    expect(stillHis(now as unknown as RequestThread)).toBe(false)
    expect(status5Of(now as unknown as Status5Thread, Date.parse(AT))).toEqual(status5Of(was as unknown as Status5Thread, Date.parse(AT)))
  })
})
