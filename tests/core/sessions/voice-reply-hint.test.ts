/**
 * The voice-reply hint rides every message the person says in voice mode, so it stays under
 * 1 KB, and it keeps the three things the spoken answer depends on (2026-12-21, the user, by
 * voice: with voice mode on, his question must be answered in what is read aloud; a reply had
 * only said the answer was in a page).
 */
import { describe, expect, it } from 'vitest'
import { VOICE_REPLY_TEXT, trailingVoiceBlockAt, voiceReplyBlock, voiceReplyBlocks } from '../../../src/core/sessions/voice-reply'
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

  it('asks for the first words at once, and before any tool call: nothing else says one while the session works', () => {
    expect(VOICE_REPLY_TEXT).toContain('Write your first words at once')
    expect(VOICE_REPLY_TEXT).toContain('before any tool call')
    expect(VOICE_REPLY_TEXT).not.toContain('do not write that sentence')
  })

  it('the block of the build before is still known as Walnut\'s: a companion or a host updated later sends it', () => {
    const before = voiceReplyBlocks()
    expect(new Set(before).size).toBe(5)
    expect(before[1]).toContain('first write one short sentence in the language they spoke, before any tool call')
    expect(before[2]).toContain('do not write that sentence')
    expect(before[3]).toContain('said the way you would say it to them in a conversation: one to three')
    expect(before.slice(3).join()).not.toContain('voice_settings')
    for (const block of before) expect(trailingVoiceBlockAt(`Hello.\n\n${block}`)).toBe(8)
  })

  it('the line it names is the line the reader cuts at', () => {
    const part = spokenPart('It passed.\n\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |')
    expect(part.cutAtRule).toBe(true)
    expect(part.head.trim()).toBe('It passed.')
  })
})
