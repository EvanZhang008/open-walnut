/**
 * Only the chat agent files the user's messages; Walnut only proposes (src/core/org/thread-agent-files.ts),
 * because a second filing step in Walnut could override a correct placement by the agent. The joins that
 * must respect this:
 *   - the timing join (threads-model.ts fileMessage): a remark a minute after the previous message;
 *   - none for what his words say: an "ok, thanks" goes to no card he did not name.
 * The source guard for the class: tests/core/org/thread-followup-joins-doors-guard.test.ts. Garden data.
 */
import { describe, expect, it } from 'vitest'
import { emptyThreads, fileMessage, SAME_CONVERSATION_MS, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'
import { hasHisMessage } from '../../../src/core/org/thread-agent-files.js'

const TASK = 'garden-agent-files'
const NODE = `task:${TASK}` as const
const T0 = Date.parse('2030-01-01T09:00:00.000Z')
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString()
const chat = (f: ThreadsFile, text: string, sec: number) => fileMessage(f, { text, via: 'chat', at: at(sec), joinRecent: SAME_CONVERSATION_MS })
const find = (f: ThreadsFile, id: string) => f.threads.find((t) => t.id === id)!

const COMPOST = 'which compost suits the balcony tomatoes?'
const TOMATO = 'also fix the tomato label'


describe('hasHisMessage', () => {
  it('a thread holding a message of his, or one his message opened', () => {
    const his = { messages: [{ id: 'tm-1', at: at(0), text: 'x', via: 'chat' as const }] }
    expect(hasHisMessage(his)).toBe(true)
    expect(hasHisMessage({ messages: [] })).toBe(false)
    expect(hasHisMessage({ messages: [], opened: { by: 'him' } as OrgThread['opened'] })).toBe(true)
  })
})

describe('no timing join: a remark a minute after his question', () => {
  /** His compost question, then, 60 s later, a remark on another subject that asks nothing. */
  const walk = () => {
    const q = chat(emptyThreads(TASK), COMPOST, 0)
    return { q, r: chat(q.file, TOMATO, 60) }
  }

  it('the remark gets its own thread, for the agent to place', () => {
    const { q, r } = walk()
    expect(r.created).toBe(true)
    expect(r.joined).toBeUndefined()
    expect(r.thread.id).not.toBe(q.thread.id)
    expect(r.thread.messages.map((m) => m.text)).toEqual([TOMATO])
    expect(find(r.file, q.thread.id).messages.map((m) => m.text)).toEqual([COMPOST])
  })

  it('his Follow up on a card still goes to that card', () => {
    const { q } = walk()
    const fu = fileMessage(q.file, { text: TOMATO, via: 'follow-up', threadId: q.thread.id, at: at(60) })
    expect(fu.thread.id).toBe(q.thread.id)
    expect(fu.created).toBe(false)
  })
})
