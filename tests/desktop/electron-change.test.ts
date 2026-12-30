/**
 * Going back to the previous Mac app (desktop/electron/src/server/change.ts): the words are kept before the
 * swap starts, for ten seconds at most, and a failure stops it and says why. The menu's whole way runs in
 * the real app in tests/e2e/browser/electron-server.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const asked: Array<{ message: string; detail: string }> = []
let answer = 1
const electron = vi.hoisted(() => () => ({ dialog: { showMessageBox: async (box: { message: string; detail: string }) => { asked.push(box); return { response: answer } } }, shell: { openExternal: async () => {} } }))
vi.mock('electron', electron)
// The same package where it is installed for the app (a machine that builds it).
vi.mock('../../desktop/electron/node_modules/electron/index.js', electron)
vi.mock('../../desktop/electron/src/shell-state', () => ({ log: () => {} }))
const { startChange, KEEP_WORDS_MS } = await import('../../desktop/electron/src/server/change')

const STATE = { enabled: true, status: 'up-to-date', currentVersion: '1.0.0', otherEdition: { edition: 'swift', available: true, step: 'downloaded' } }
type Said = { accepted?: boolean; completed?: boolean; failed?: boolean; why?: string }
function change(keepWords: () => Promise<void>, state: object | null = STATE, said: (op: string) => Said = () => ({})) {
  const ops: string[] = []
  const made = startChange({
    run: async (op) => { ops.push(op); return { state: state as never, accepted: true, completed: false, failed: false, ...said(op) } },
    state: () => state as never, windows: () => [], asking: () => null, unsaved: async () => false, releasePage: async (v) => { ops.push(`page ${v}`); return null }, yes: false,
    keepWords: async () => { ops.push('keep'); await keepWords() },
  })
  return { swap: made.swap, menu: () => (made.menu()[0].click as () => void)(), ops }
}

beforeEach(() => { asked.length = 0; answer = 1; vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('the swap to the previous Mac app', () => {
  it('starts once the words are kept', async () => {
    const c = change(async () => {})
    expect(await c.swap()).toMatchObject({ accepted: true })
    expect(c.ops).toEqual(['keep', 'changeEdition'])
    expect(asked).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops when they cannot be, and says why', async () => {
    const c = change(async () => { throw new Error('The disk is full.') })
    expect(await c.swap()).toMatchObject({ accepted: false, failed: false, cancelled: true })
    expect(c.ops).toEqual(['keep', 'getState'])
    expect(asked).toHaveLength(1)
    expect(asked[0].detail).toContain('The disk is full.')
  })

  it('waits ten seconds at most, and the person can go on without them', async () => {
    answer = 0
    const c = change(() => new Promise(() => {}))
    const done = c.swap()
    await vi.advanceTimersByTimeAsync(KEEP_WORDS_MS - 1)
    expect(c.ops).toEqual(['keep'])
    await vi.advanceTimersByTimeAsync(1)
    await done
    expect(asked[0].detail).toContain('longer than ten seconds')
    expect(c.ops).toEqual(['keep', 'changeEdition'])
  })
})

describe('the menu item, when the previous Mac app cannot be had', () => {
  /** What the last question said, once nothing more happens. */
  async function pressed(c: { menu(): void }): Promise<string> {
    c.menu()
    await vi.advanceTimersByTimeAsync(60_000)
    return asked.at(-1)?.detail ?? ''
  }
  const found = (otherEdition: object | null, more: object = {}) => ({ ...STATE, otherEdition, ...more })

  it.each([
    ['updates are off', { enabled: false, disabledReason: 'Updates are off here.', otherEdition: null }, 'Updates are off here.'],
    ['this macOS is too old', found({ edition: 'swift', available: false, minMacos: '12.0' }), 'It needs macOS 12.0 or later.'],
    ['both releases were asked', found({ edition: 'swift', available: false }), 'Neither the newest release nor the one this app came from has it'],
    ['the releases page did not answer', found(null, { status: 'error', message: 'Could not reach the update server.' }), 'Could not reach the update server.'],
    ['nothing answered yet: nobody is blamed', found(null), 'could not find out yet'],
  ])('%s', async (_what, state, says) => {
    const c = change(async () => {}, state)
    expect(await pressed(c)).toContain(says)
    // By hand is the way that is left: the words are where the other app looks before the person is told of it.
    expect(asked).toHaveLength(1)
    expect(asked[0].detail).toContain('Your unsent words are kept for it.')
    expect(c.ops.at(-1)).toBe('keep')
  })

  it('says so when the words could not be kept, and shows the page of the release this app came from', async () => {
    answer = 0
    const c = change(async () => { throw new Error('The disk is full.') }, found(null))
    expect(await pressed(c)).toContain('they could not be kept for it. The disk is full.')
    expect(c.ops.at(-1)).toBe('page 1.0.0')
  })

  it('a step that is refused after "Go Back" says why', async () => {
    answer = 0
    const no = change(async () => {}, found({ edition: 'swift', available: true }), (op) => (op === 'downloadEdition' ? { accepted: false, why: 'Walnut is downloading.' } : {}))
    expect(await pressed(no)).toContain('Walnut is downloading.')
    const late = change(async () => {}, STATE, (op) => (op === 'changeEdition' ? { accepted: false } : {}))
    expect(await pressed(late)).toContain('busy with an update')
  })
})
