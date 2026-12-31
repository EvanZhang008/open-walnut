/**
 * The voice-reply hint rides every message the person says in voice mode, so it stays under
 * 1 KB, and it keeps the three things the spoken answer depends on. With voice mode on, the part
 * read aloud must itself answer the question (2026-12-21: a reply had only said the answer was in
 * a page).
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
    expect(VOICE_REPLY_TEXT).toContain('They hear only this and may not see a screen')
    expect(VOICE_REPLY_TEXT).toContain('put all they need in it, never a pointer to a page or screen')
    expect(VOICE_REPLY_TEXT).toContain('a line that holds only ---')
  })

  it('stays short by default, and has a text they ask to hear written whole in the part that is read', () => {
    expect(VOICE_REPLY_TEXT).toContain('usually one to three short sentences')
    expect(VOICE_REPLY_TEXT).toContain('Asked to read a text out, write it all there to its last word, without --- lines.')
  })

  it('asks for the first words at once, and before any tool call: nothing else says one while the session works', () => {
    expect(VOICE_REPLY_TEXT).toContain('Write your first words at once')
    expect(VOICE_REPLY_TEXT).toContain('before any tool call')
    expect(VOICE_REPLY_TEXT).not.toContain('do not write that sentence')
  })

  it('the block of the build before is still known as Walnut\'s: a companion or a host updated later sends it', () => {
    const before = voiceReplyBlocks()
    expect(new Set(before).size).toBe(6)
    expect(before[1]).toContain('Write your first words at once')
    expect(before[1]).toContain('Put everything else after it, below a line that holds only ---. ')
    expect(before.slice(1).join()).not.toContain('Asked to read a text out')
    expect(before[2]).toContain('first write one short sentence in the language they spoke, before any tool call')
    expect(before[3]).toContain('do not write that sentence')
    expect(before[4]).toContain('said the way you would say it to them in a conversation: one to three')
    expect(before.slice(4).join()).not.toContain('voice_settings')
    for (const block of before) expect(trailingVoiceBlockAt(`Hello.\n\n${block}`)).toBe(8)
  })

  it('the line it names is the line the reader cuts at', () => {
    const part = spokenPart('It passed.\n\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |')
    expect(part.cutAtRule).toBe(true)
    expect(part.head.trim()).toBe('It passed.')
  })
})
