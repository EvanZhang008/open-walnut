/**
 * The voice-reply hint rides every message the person says in voice mode, so it stays under
 * 1 KB, and it keeps the three things the spoken answer depends on (2026-12-21, the user, by
 * voice: with voice mode on, his question must be answered in what is read aloud; a reply had
 * only said the answer was in a page).
 */
import { describe, expect, it } from 'vitest'
import { VOICE_REPLY_ACKED_TEXT, VOICE_REPLY_TEXT, trailingVoiceBlockAt, voiceReplyBlock, voiceReplyBlocks } from '../../../src/core/sessions/voice-reply'
import { spokenPart } from '../../../src/core/tts/spoken-text'

/** The most the block may cost on one voice message. */
const MAX_BLOCK_BYTES = 1024

describe('voice-reply hint', () => {
  it('stays under 1 KB as a block', () => {
    const bytes = Buffer.byteLength(voiceReplyBlock(), 'utf8')
    expect(bytes).toBeLessThanOrEqual(MAX_BLOCK_BYTES)
    expect(bytes).toBeGreaterThan(400)
  })

  it('asks for the answer itself, says only that part is heard, and names the line the reader cuts at', () => {
    expect(VOICE_REPLY_TEXT).toContain('answer what they asked')
    expect(VOICE_REPLY_TEXT).toContain('They hear only this part')
    expect(VOICE_REPLY_TEXT).toContain('never just say the answer is on screen or in a page')
    expect(VOICE_REPLY_TEXT).toContain('a line that holds only ---')
  })

  it('when Walnut says the first sentence, the session is told not to, and all else is the same', () => {
    expect(VOICE_REPLY_ACKED_TEXT).toContain('do not write that sentence')
    expect(VOICE_REPLY_ACKED_TEXT).not.toContain('first write one short sentence')
    expect(VOICE_REPLY_ACKED_TEXT.slice(-600)).toBe(VOICE_REPLY_TEXT.slice(-600))
    expect(Buffer.byteLength(VOICE_REPLY_ACKED_TEXT, 'utf8')).toBeLessThanOrEqual(MAX_BLOCK_BYTES - 80)
  })

  it('the block of the build before is still known as Walnut\'s: a companion or a host updated later sends it', () => {
    const before = voiceReplyBlocks()
    expect(before).toHaveLength(4)
    expect(before[2]).toContain('said the way you would say it to them in a conversation: one to three')
    expect(before.slice(2).join()).not.toContain('voice_settings')
    for (const block of before) expect(trailingVoiceBlockAt(`Hello.\n\n${block}`)).toBe(8)
  })

  it('the line it names is the line the reader cuts at', () => {
    const part = spokenPart('It passed.\n\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |')
    expect(part.cutAtRule).toBe(true)
    expect(part.head.trim()).toBe('It passed.')
  })
})
