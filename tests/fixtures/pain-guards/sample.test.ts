/** A fixture for tests/scripts/pain-guards.test.ts: the guard runner finds and runs this test by its title. */
import { describe, it, expect } from 'vitest'

describe('pain guards fixture', () => {
  it('passes for the guard runner', () => {
    expect(1 + 1).toBe(2)
  })

  // Table tests: the report holds the titles filled in, and a long string cut short ('a moored boat…').
  it.each([['skiff', 3]])('%s rows, %s oars', (_boat, oars) => {
    expect(oars).toBe(3)
  })
  const BOATS = [
    { label: 'a moored boat with a long name that runs past the cut', n: 2 },
    { label: 'short', n: 2 },
    { label: "don't stop the boat when the river runs high", n: 2 },
    { label: 'two sister rows that share a long opening, the first', n: 2 },
    { label: 'two sister rows that share a long opening, the second', n: 2 },
    { label: 'a row with a\ttab in its value', n: 2 },
  ]
  it.each(BOATS)('$label', ({ n }) => {
    expect(n).toBe(2)
  })
  it('the dock shows Sending…', () => {
    expect(true).toBe(true)
  })
})
