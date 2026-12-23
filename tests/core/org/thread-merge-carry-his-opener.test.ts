/**
 * A merge carries the moving card's first post with its summary when the summary does not say it:
 * that post has no other place once the card is gone (only his messages move with a merge, a first
 * post never does). His own first post is read from the start (thread-view.ts hisOpener), and "while
 * unread" alone then dropped his original request at every merge of a thread he opened himself.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { carriedSummaryOf, mergeCarryOf } from '../../../src/core/org/thread-merge-carry'
import type { OrgThread } from '../../../src/core/org/threads-model'

const at = (min: number) => new Date(Date.UTC(2026, 11, 9, 9, min)).toISOString()
const REQUEST = 'Please check whether the quince needs staking before the storm.'
const moving = (by: string, more: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-0000000c9e01', title: 'The quince', titled: true, state: 'answered', createdAt: at(0), updatedAt: at(10), by, messages: [],
  opener: { text: REQUEST, at: at(0), from: 'node', by }, reply: 'Staked with two posts and a soft tie.', replyAt: at(10), reply_by: 'task:garden', ...more,
}) as OrgThread
const kept = (): OrgThread => ({
  id: 'th-0000000c9e02', title: 'Storm work', titled: true, state: 'answered', createdAt: at(1), updatedAt: at(5), by: 'task:garden', messages: [],
  reply: 'The cold frames are weighted down.', replyAt: at(5), reply_by: 'task:garden',
}) as OrgThread

describe('his opening words at a merge', () => {
  it.each([['he wrote it (read from the start)', 'human'], ['the node wrote it (unread)', 'task:garden']])('the first post is carried when %s', (_, by) => {
    const from = moving(by)
    const plan = mergeCarryOf(from, kept())!
    const said = carriedSummaryOf(from, kept(), plan)
    expect(JSON.stringify([plan.under, said]), 'the first post is among the words the kept card holds').toContain(REQUEST)
  })

  it('his own first post is carried as words he has read: it raises nothing and marks nothing unread', () => {
    // The moving card's summary read too: nothing on it is news.
    const from = moving('human', { entriesRead: { description: at(10) } })
    const plan = mergeCarryOf(from, { ...kept(), entriesRead: { description: at(5) } } as OrgThread)!
    expect(plan.raises).toBe(false)
    expect(plan.underUnread).toBe(false)
    expect(JSON.stringify([plan.under, carriedSummaryOf(from, kept(), plan)])).toContain(REQUEST)
  })

  it('a first post the summary already says is not carried twice', () => {
    const from = moving('human', { reply: `${REQUEST} Done: staked.` })
    const plan = mergeCarryOf(from, kept())!
    const all = JSON.stringify([plan.under, carriedSummaryOf(from, kept(), plan)])
    expect(all.split(REQUEST).length - 1).toBe(1)
  })
})
