/** The letters a refused close left him, when the inbox cannot be read (src/core/sessions/hold-places.ts quietLetters): the hold asks them. */
import { afterEach, expect, it, vi } from 'vitest'

const read = vi.fn()
vi.mock('../../src/core/sessions/letter-pointer.js', () => ({ readPointedLetters: read, letterStillAsks: (l: { open?: boolean }) => !!l.open }))
vi.mock('../../src/core/human-inbox/letter-threads.js', () => ({ lettersOnCards: async () => undefined }))
const { quietLetters } = await import('../../src/core/sessions/hold-places.js')

const task = { id: 't-1', result_report: { owed: { items: ['Answer the letter "Pears"'], ask: '', at: '', by: '', places: { 'Answer the letter "Pears"': { letter: 'lt-1' } } } } } as never
afterEach(() => read.mockReset())

it('a read that fails leaves the letter with the hold, never with no one', async () => {
  read.mockRejectedValue(new Error('the inbox is locked'))
  expect([...await quietLetters([task], new Map())]).toEqual(['lt-1'])
})
it('one his own list shows is not asked twice, whatever the read does', async () => {
  read.mockRejectedValue(new Error('the inbox is locked'))
  expect([...await quietLetters([task], new Map([['t-1', [{ id: 'lt-1' }]]]))]).toEqual([])
})
it('one that is over is asked by nobody', async () => {
  read.mockResolvedValue(() => ({ open: false }))
  expect([...await quietLetters([task], new Map())]).toEqual([])
})
