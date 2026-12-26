/**
 * A merge keeps the moving card's first post as a message of the kept card (thread-message-numbers.ts
 * carryFirstPosts): it has no other place once the card is gone. His own first post is read from the start (thread-view.ts hisOpener), and "while
 * unread" alone then dropped his original request at every merge of a thread he opened himself.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { mergeStored, messagesOn, numbered } from '../../helpers/numbered-threads'
import { mergeCarryOf } from '../../../src/core/org/thread-merge-carry'
import type { OrgThread, ThreadsFile } from '../../../src/core/org/threads-model'

const at = (min: number) => new Date(Date.UTC(2026, 11, 9, 9, min)).toISOString()
const REQUEST = 'Please check whether the quince needs staking before the storm.'
const moving = (by: string, more: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-0000000c9e01', title: 'The quince', titled: true, state: 'answered', createdAt: at(0), updatedAt: at(10), by, messages: [],
  opener: { text: REQUEST, at: at(0), from: 'node', by }, reply: 'Staked with two posts and a soft tie.', replyAt: at(10), reply_by: 'task:garden', ...more,
}) as OrgThread
const kept = (): OrgThread => ({
  id: 'th-0000000c9e02', title: 'Storm work', titled: true, state: 'answered', createdAt: at(1), updatedAt: at(5), by: 'task:garden', messages: [], opener: { text: 'The storm comes on Friday.', at: at(1), from: 'node', by: 'task:garden' },
  reply: 'The cold frames are weighted down.', replyAt: at(5), reply_by: 'task:garden',
}) as OrgThread

const NOW = at(30)
/** The two merged as stored; `read`: he had read all of both. */
const merge = (from: OrgThread, into: OrgThread, read = false) =>
  mergeStored(numbered({ version: 1, taskId: 'garden', threads: [from, into] } as ThreadsFile, NOW, read ? { [from.id]: NOW, [into.id]: NOW } : {}), from.id, into.id, 'task:garden', NOW).thread

describe('his opening words at a merge', () => {
  it.each([['he wrote it (read from the start)', 'human', 'acknowledged'], ['the node wrote it (unread)', 'task:garden', 'read']])('the first post is a message of the kept card, once, when %s', (_, by, status) => {
    expect(messagesOn(merge(moving(by), kept()), NOW).filter(([w]) => w.includes(REQUEST))).toEqual([[REQUEST, status]])
  })

  it('his own first post is carried as words he has read: it raises nothing and marks nothing unread', () => {
    // The moving card's summary read too: nothing on it is news.
    const from = moving('human', { entriesRead: { description: at(10) } }), into = { ...kept(), entriesRead: { opener: at(1), description: at(5) } } as OrgThread
    expect(mergeCarryOf(from, into)!.raises).toBe(false)
    expect(messagesOn(merge(from, into, true), NOW).filter(([, status]) => status !== 'acknowledged')).toEqual([])
  })

  it('a first post the summary already says is still one message, the summary another', () => {
    const said = `${REQUEST} Done: staked.`
    expect(messagesOn(merge(moving('human', { reply: said }), kept()), NOW).filter(([w]) => w.includes(REQUEST)).map(([w]) => w).sort()).toEqual([REQUEST, said].sort())
  })
})
