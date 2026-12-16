/**
 * The marks on the thread cards a Threads view's search found
 * (web/src/components/org/threads-found-marks.ts), its pure parts: what a card is searched for,
 * whether its text holds one of those words, and what each hit shows from what the pass read of it.
 * A card that shows its match has no line; one that shows none has the line; a hit whose card draws
 * nothing shows nothing; where the document cannot paint, every drawn card keeps its line. That the
 * words are painted on the cards in a browser is tests/e2e/browser/threads-view-search-found.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { CARD_CHROME, HL_THREADS_FOUND, foundHitMark, foundNeedles, holdsNeedle, sameFoundMarks, type FoundHitMark } from '@/components/org/threads-found-marks'
import { highlightFamily } from '@/utils/highlight-rules'

describe('the marks on found thread cards', () => {
  it('searches a card for the words a hit row marks, else for the query whole', () => {
    expect(foundNeedles('  Gritty   SOIL gritty ')).toEqual(['gritty', 'soil'])
    // One letter is no word of a row's mark: the card is searched for it whole.
    expect(foundNeedles(' G ')).toEqual(['g'])
    // A one-letter word beside a real one is left out, as on a row.
    expect(foundNeedles('a mulch')).toEqual(['mulch'])
    expect(foundNeedles('   ')).toEqual([])
  })

  it('finds a word in a card\'s text in any case, anywhere in a word', () => {
    expect(holdsNeedle('Thyme wants a sunny corner with Gritty soil.', ['gritty'])).toBe(true)
    expect(holdsNeedle('Mulch it with gravel, not bark.', ['gritty', 'gravel'])).toBe(true)
    expect(holdsNeedle('Mulch it with gravel, not bark.', ['gritty'])).toBe(false)
    expect(holdsNeedle('Mulch it with gravel.', [])).toBe(false)
    expect(holdsNeedle('', ['gritty'])).toBe(false)
  })

  it('shows the line only above a card that shows none of the words, and nothing for a card not drawn', () => {
    // Drawn, its visible text holds a word, the document paints: marked on the card, no line.
    expect(foundHitMark(true, true, true)).toBeUndefined()
    // Drawn, the match is in a message under its folded Conversation: the line.
    expect(foundHitMark(true, false, true)).toBe('why')
    // He just took the card away: it draws nothing, so neither does its line.
    expect(foundHitMark(false, false, true)).toBe('gone')
    expect(foundHitMark(false, true, true)).toBe('gone')
    // No Custom Highlight API: nothing is painted, so the line is what shows the match.
    expect(foundHitMark(true, true, false)).toBe('why')
  })

  it('reads two passes as the same only when every hit has the same mark', () => {
    const m = (e: Array<[string, FoundHitMark]>) => new Map(e)
    expect(sameFoundMarks(m([]), m([]))).toBe(true)
    expect(sameFoundMarks(m([['a/1', 'why']]), m([['a/1', 'why']]))).toBe(true)
    expect(sameFoundMarks(m([['a/1', 'why']]), m([['a/1', 'gone']]))).toBe(false)
    expect(sameFoundMarks(m([['a/1', 'why']]), m([['a/2', 'why']]))).toBe(false)
    expect(sameFoundMarks(m([['a/1', 'why']]), m([]))).toBe(false)
  })

  it('paints under a name of its own family, so its rule is installed with it and with nothing else', () => {
    expect(highlightFamily(HL_THREADS_FOUND)).toBe(HL_THREADS_FOUND)
  })

  // A search for "task" found every card by its header ("You asked this task"): the marks read a
  // card's own words, never its labels and keys.
  it('leaves a card\'s labels and keys out of its words, by classes the cards still draw', () => {
    const chrome = CARD_CHROME.split(',').map((c) => c.trim())
    // Where it came from and when, its state word, and its keys are never its words.
    expect(chrome).toEqual(expect.arrayContaining(['.org-thread-meta', '.org-thread-state', '.org-thread-actions', '.btn']))
    // Each is a class a card draws today: a renamed one must be renamed here too, or its words count again.
    const dirs = ['web/src/components/org', 'web/src/components/actions']
    const source = dirs.flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.tsx')).map((f) => readFileSync(join(d, f), 'utf8'))).join('\n')
    for (const c of chrome) expect(source, c).toMatch(new RegExp(`\\b${c.slice(1)}\\b`))
  })
})
