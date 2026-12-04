/**
 * A record lettered into the leader's conflict log keeps no person's chat words
 * (src/core/offline-merge/words-at-rest.ts): the companion's `session-send-direct` and the host's
 * `delivery` and `resume` carry them; their length stays, every other field and kind as it was.
 */
import { describe, it, expect } from 'vitest'
import { WORDS_FIELDS, withoutChatWords } from '../../../src/core/offline-merge/words-at-rest.js'
import { APPLIED_V2_KINDS } from '../../../src/core/offline-merge/apply-v2.js'

describe('words at rest', () => {
  it('a chat message\'s words become their length; the rest stays', () => {
    expect(withoutChatWords({ kind: 'session-send-direct', seq: 3, sessionId: 's1', messageId: 'qm-1', text: 'water the beans', how: 'direct' }))
      .toEqual({ kind: 'session-send-direct', seq: 3, sessionId: 's1', messageId: 'qm-1', textChars: 15, how: 'direct' })
    expect(withoutChatWords({ kind: 'delivery', seq: 1, toSessionId: 's1', fromSessionId: '', messageId: 'qm-2', words: 'and the roses', threadId: 'th-0a1b2c3d4e5f' }))
      .toEqual({ kind: 'delivery', seq: 1, toSessionId: 's1', fromSessionId: '', messageId: 'qm-2', wordsChars: 13, threadId: 'th-0a1b2c3d4e5f' })
    expect(withoutChatWords({ kind: 'resume', seq: 2, sid: 's1', messageId: 'qm-3', words: 'start again' })).toEqual({ kind: 'resume', seq: 2, sid: 's1', messageId: 'qm-3', wordsChars: 11 })
  })

  it('other kinds, and a record with no words, are attached as they are', () => {
    const note = { kind: 'note', seq: 4, path: 'garden.md', text: 'the change the letter gives back' }
    expect(withoutChatWords(note)).toBe(note)
    const old = { kind: 'delivery', seq: 5, toSessionId: 's1', fromSessionId: '', messageId: 'qm-4' }
    expect(withoutChatWords(old)).toBe(old)
    expect(withoutChatWords(null)).toBe(null)
  })

  it('names every chat-message kind the leader drains', () => {
    expect(APPLIED_V2_KINDS).toContain('session-send-direct')
    expect(Object.keys(WORDS_FIELDS).sort()).toEqual(['delivery', 'resume', 'session-send-direct'])
  })
})
