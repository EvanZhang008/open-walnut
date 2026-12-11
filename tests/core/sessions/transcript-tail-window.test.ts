/**
 * The growing tail read's own rules (src/core/sessions/transcript-tail-window.ts), on rows built in
 * the test. The route-level cases, through the companion's transcript route, are in
 * tests/web/routes/companion-whale-transcript-pages.test.ts.
 */
import { describe, expect, it } from 'vitest'
import { readTailWindowPage, tailPageBounds, windowCut, type TailRead } from '../../../src/core/sessions/transcript-tail-window.js'
import type { TranscriptRow } from '../../../src/core/sessions/transcript-from-jsonl.js'

const ts = (i: number) => new Date(Date.UTC(2026, 11, 11, 2, 0, i)).toISOString()
const rows = (from: number, to: number): TranscriptRow[] =>
  Array.from({ length: to - from }, (_, k) => ({ role: k % 2 ? 'assistant' : 'user', text: `row ${from + k}`, timestamp: ts(from + k) }))

describe('the page bounds of a tail window', () => {
  it('a poll whose window starts before `since` has reached it, also when the page starts at the window\'s first row', () => {
    const r = rows(100, 112)
    expect(tailPageBounds(r, { since: ts(105) }).full).toBe(true)
    // The window starts after `since`: rows between may be missing, read on.
    expect(tailPageBounds(r, { since: ts(90) }).full).toBe(false)
  })

  it('an older page holds only rows strictly older than the cursor', () => {
    const b = tailPageBounds(rows(0, 100), { before: ts(60), visible: 10 })
    expect(b.end).toBe(60)
    expect(b.end - b.start).toBe(10)
    expect(b.full).toBe(true)
  })
})

describe('the growing read', () => {
  const steps = [1, 2, 3]

  it('a larger window that fails leaves the page to the one read before it', async () => {
    const read = async (n: number): Promise<TailRead | null> => {
      if (n > 1) throw new Error('bridge request timed out')
      return { rows: rows(100, 110), cut: true }
    }
    const page = await readTailWindowPage('s', { visible: 50 }, read, steps)
    expect(page?.messages.map((m) => m.text).at(-1)).toBe('row 109')
    expect(page?.truncated).toBe(true)
  })

  it('a file with no lines is read once', async () => {
    const reads: number[] = []
    expect(await readTailWindowPage('s', { visible: 20 }, async (n) => { reads.push(n); return null }, steps)).toBeNull()
    expect(reads).toEqual([1])
  })

  it('the first window failing is the read\'s failure', async () => {
    await expect(readTailWindowPage('s', {}, async () => { throw new Error('refused') }, steps)).rejects.toThrow('refused')
  })

  it('a window that held no whole line (its newest line larger than it) grows instead of ending the read', async () => {
    const read = async (n: number): Promise<TailRead | null> => (n === 1 ? { rows: [], cut: true } : { rows: rows(0, 5), cut: false })
    const page = await readTailWindowPage('s', { visible: 20 }, read, steps)
    expect(page?.messages).toHaveLength(5)
    expect(page?.truncated).toBe(false)
  })

  it('stops growing past its time budget and answers from what it read', async () => {
    let clock = 0
    const read = async (): Promise<TailRead | null> => { clock += 9_000; return { rows: rows(0, 4), cut: true } }
    const reads: number[] = []
    const page = await readTailWindowPage('s', { visible: 50 }, async (n) => { reads.push(n); return read() }, steps, () => clock)
    expect(reads).toEqual([1])
    expect(page?.messages).toHaveLength(4)
  })

  it('a daemon from before `cut` is judged from the size it sent', () => {
    expect(windowCut('x'.repeat(600), undefined, 1000)).toBe(true)
    expect(windowCut('x'.repeat(100), undefined, 1000)).toBe(false)
    expect(windowCut('x'.repeat(100), true, 1000)).toBe(true)
  })
})
