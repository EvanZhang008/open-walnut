/** A write nobody pressed for (web/src/api/test-run.ts passiveWritesAllowed): never under automation unless a spec opts in, each write by its own key. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { passiveWritesAllowed } from '../../web/src/api/test-run'

afterEach(() => vi.unstubAllGlobals())

const KEY = 'walnut.time.allowAutomation'
const store = (items: Record<string, string>) => ({ getItem: (k: string) => items[k] ?? null })

describe('passiveWritesAllowed', () => {
  it('a person\'s window writes; an automated one only with that write\'s own opt-in set', () => {
    vi.stubGlobal('navigator', { webdriver: false })
    expect(passiveWritesAllowed(KEY)).toBe(true)
    vi.stubGlobal('navigator', { webdriver: true })
    vi.stubGlobal('localStorage', store({}))
    expect(passiveWritesAllowed(KEY)).toBe(false)
    vi.stubGlobal('localStorage', store({ [KEY]: '1' }))
    expect(passiveWritesAllowed(KEY)).toBe(true)
    vi.stubGlobal('localStorage', store({ 'walnut.other.allowAutomation': '1' }))
    expect(passiveWritesAllowed(KEY)).toBe(false)
  })
  it('storage that cannot be read is no opt-in', () => {
    vi.stubGlobal('navigator', { webdriver: true })
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') } })
    expect(passiveWritesAllowed(KEY)).toBe(false)
  })
})
