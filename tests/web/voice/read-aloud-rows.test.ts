/** Which of the session's words were read aloud, for the chat to keep on screen (web/src/voice/read-aloud-rows.ts). */
import { describe, expect, it } from 'vitest'
import { saidByVoice } from '../../../web/src/voice/read-aloud-rows'

describe('a message said in voice mode', () => {
  it('is known by its hint, saved or still on its way; a typed one is not', () => {
    expect(saidByVoice({ hints: [{ kind: 'where-things-stand' }, { kind: 'voice-reply' }] })).toBe(true)
    expect(saidByVoice({ requestedHints: { 'voice-reply': {} } })).toBe(true)
    expect(saidByVoice({ hints: [{ kind: 'question' }], requestedHints: {} })).toBe(false)
    expect(saidByVoice({})).toBe(false)
  })
})
