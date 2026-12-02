/**
 * A card's latest line is counted the way the card lays text out (src/lib/thread-latest.ts;
 * experiment threads_reply_is_card): a wide character counts 2, every other 1, and a line over the
 * cap is cut with an ellipsis that counts 1. Invented garden data; CJK only as \u escapes.
 */
import { describe, it, expect } from 'vitest'
import { cutToWidth, firstSentenceLatest, LATEST_MAX, latestFits, widthUnits } from '../../src/lib/thread-latest.js'

// "orchard fence" in Chinese, four wide characters.
const CJK4 = '\u679c\u56ed\u7bf1\u7b06'

describe('the latest line width', () => {
  it('counts a letter or digit 1 and a CJK character 2', () => {
    expect(widthUnits('Gate 2')).toBe(6)
    expect(widthUnits(CJK4)).toBe(8)
    expect(widthUnits(`Result: ${CJK4}`)).toBe(16)
  })

  it('a line at the cap fits; one over it is cut to the cap with an ellipsis, never mid character', () => {
    const atCap = 'x'.repeat(LATEST_MAX)
    expect(latestFits(atCap)).toBe(true)
    expect(cutToWidth(atCap)).toBe(atCap)
    const long = 'Result: the fence posts go in on Monday and the gate swings inward over the narrow path'
    expect(latestFits(long)).toBe(false)
    const cut = cutToWidth(long)
    expect(widthUnits(cut)).toBeLessThanOrEqual(LATEST_MAX)
    expect(cut.endsWith('\u2026')).toBe(true)
    const wide = CJK4.repeat(10)
    const wideCut = cutToWidth(wide)
    expect(widthUnits(wideCut)).toBeLessThanOrEqual(LATEST_MAX)
    expect(wideCut.slice(0, -1)).toBe(CJK4.repeat(10).slice(0, wideCut.length - 1))
  })

  it('with no latest line, the first sentence of the description stands in, markdown and tables skipped', () => {
    expect(firstSentenceLatest('**Two metres** keeps the deer out. The posts go in Monday.')).toBe('Two metres keeps the deer out.')
    expect(firstSentenceLatest('| Case | Height |\n|---|---|\n| Deer | 2 m |\n\nDeer need the taller fence.')).toBe('Deer need the taller fence.')
    expect(firstSentenceLatest('```\ncode\n```\n# Heading\nWords after.')).toBe('Heading')
    expect(firstSentenceLatest(undefined)).toBe('')
  })
})
