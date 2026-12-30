/**
 * The user's word on a card moves it; a message that only came right after the last one does not.
 * Otherwise a Need you card that was just read would turn Working and leave the Threads view when
 * the next chat message is on another subject.
 *
 * The class: every way fileMessage files his message into an open thread. No message joins a thread
 * for its timing any more (the agent alone files his messages); his own word on that thread (a
 * Follow up on it, his reply on a closed card) makes it the node's turn, and a bare reaction is filed
 * as his read of the answer.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { emptyThreads, fileMessage, SAME_CONVERSATION_MS, setAnswers, updateThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const T0 = Date.now() - 60 * 60_000
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'task:lead-1' as const

/** His question, answered in the chat and on its card, read at once: a card in his sight. */
function readCard(state: 'answered' | 'needs'): { f: ThreadsFile; id: string } {
  let f = fileMessage(emptyThreads('lead-1'), { text: 'can the seed list tell us when a packet is too old?', via: 'chat', at: at(0), joinRecent: SAME_CONVERSATION_MS }).file
  const id = f.threads[0].id
  f = setAnswers(f, new Map([[f.threads[0].messages[0].id, { text: 'Yes: the seed list shows the year on each packet.', at: at(1) }]])).file
  f = updateThread(f, id, state === 'needs'
    ? { state: 'needs', reply: 'Add a colour code to the seed list? I recommend not to.', user_kind: 'user_own', user_kind_why: 'it changes how the seed list looks', options: [{ label: 'No colours', recommended: true }, { label: 'Add them' }] }
    : { state: 'answered', reply: 'The seed list already shows the year on each packet.' }, NODE, at(1)).file
  return { f, id }
}

describe('his word on a card moves it; timing alone files nothing into it', () => {
  it('a chat message right after his last one joins no card: the card he sees stays as it was', () => {
    for (const state of ['answered', 'needs'] as const) {
      const { f, id } = readCard(state)
      const before = f.threads[0]
      const r = fileMessage(f, { text: 'and what is a lighthouse model made of?', via: 'chat', at: at(2), joinRecent: SAME_CONVERSATION_MS })
      expect(r.thread.id).not.toBe(id)
      expect(r.joined).toBeUndefined()
      const t = r.file.threads.find((x) => x.id === id)!
      expect(t.state).toBe(state)
      expect(t.options).toEqual(before.options)
      expect(t.messages).toHaveLength(before.messages.length)
    }
  })

  it('his Follow up on the card itself is his word on it: the node\'s turn, as before', () => {
    for (const state of ['answered', 'needs'] as const) {
      const { f, id } = readCard(state)
      const r = fileMessage(f, { text: 'ok, and the herb list too?', via: 'follow-up', threadId: id, at: at(2) })
      expect(r.file.threads[0].state).toBe('working')
      expect(r.file.threads[0].options).toBeUndefined()
    }
  })

  it('every way fileMessage files into an open thread is classified here', () => {
    // The kinds it reports (FileMessageResult.joined) and the named Follow up: a new one fails this.
    const src = readFileSync(path.resolve(__dirname, '../../../src/core/org/threads-model.ts'), 'utf8')
    const kinds = (/joined\?: ([^;]+);/.exec(src.slice(src.indexOf('export interface FileMessageResult')))![1]).split('|').map((k) => k.trim().replace(/'/g, '')).sort()
    const MOVES: Record<string, string> = {
      reaction: 'his read of the newest answer (a bare ok), never a turn for the node',
      reopened: 'his reply on a closed thread, whoever closed it and however long ago: open again, the node\'s turn',
    }
    expect(kinds).toEqual(Object.keys(MOVES).sort())
  })
})
