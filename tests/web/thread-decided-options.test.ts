/**
 * A decision he answered stays on its card as he answered it (web/src/components/org/thread-decided.ts), its options
 * with it, whichever item holds it: a letter, a Board choice (2026-12-24: once the next question came, their options
 * went and left an empty grey box, and came back 62 px tall when he picked on it). The thread's own options keep the
 * same rule in ThreadOptions. Real React on a DOM; invented garden words.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement } from '../../web/node_modules/react/index.js'

const FLAGS: Record<string, boolean> = { threads_one_card: true }
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => FLAGS, useExperimental: (k: string) => !!FLAGS[k], experimentalOn: (k: string) => !!FLAGS[k],
}))
const ACTIONS = [{ id: 'gravel', label: 'Lay gravel', recommended: true }, { id: 'bark', label: 'Lay bark' }]
let letters: { letters: unknown[] } = { letters: [] }
vi.mock('../../web/src/components/inbox/letter-store', () => ({
  getLetterSnapshot: () => letters, loadLetters: async () => {}, subscribeLetters: () => () => {}, patchLetter: () => {},
}))
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.IS_REACT_ACT_ENVIRONMENT = true
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { DecidedPick } = await import('../../web/src/components/org/card-field-slot')
const { ThreadChoiceAnswer } = await import('../../web/src/components/org/ThreadChoiceAnswer')
const { ThreadLetterAnswer } = await import('../../web/src/components/org/ThreadLetterAnswer')
const { RowWords } = await import('../../web/src/components/org/card-live-words')

const base = { id: 'th-basil0000001', title: 'What do we lay on the path?', state: 'needs', messages: [], updatedAt: '2026-12-24T10:00:00.000Z' }
const KINDS = [
  ['a Board choice', ThreadChoiceAnswer, { ...base, choice: { board: 'task-basil', id: 'path', options: ACTIONS.map((a) => ({ value: a.id, label: a.label })), recommended: 'gravel' } }],
  ['a letter', ThreadLetterAnswer, { ...base, letter: { id: 'lt-basil-1', task: 'task-basil', options: ACTIONS } }],
] as const

let host: HTMLElement
let root: { render: (n: unknown) => void; unmount: () => void }
beforeEach(() => { host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) })
afterEach(async () => { await act(async () => { root.unmount() }) })
/** The letter as the inbox holds it: waiting, or written back on. */
const open = (on: boolean) => { letters = { letters: [{ id: 'lt-basil-1', type: 'action_required', createdAt: 1, sender: { taskId: 'task-basil' }, actions: ACTIONS, thread: on ? [] : [{ from: 'human', text: 'Which costs less?', at: 2 }] }] } }
const options = () => [...host.querySelectorAll('[data-testid="org-answer-option"]')].map((b) => ({ label: b.textContent, off: b.hasAttribute('disabled'), chosen: b.hasAttribute('data-chosen') }))

describe('the options of a decision he answered, once the thread is past it', () => {
  it.each(KINDS)('%s: they stay, take no press, and the one he picked is marked', async (_name, Answer, t) => {
    const draw = (past?: string | null) => act(async () => { root.render(createElement(MemoryRouter as never, null, createElement(DecidedPick.Provider, { value: past === undefined ? undefined : { past: true, ...(past ? { pick: past } : {}) } }, createElement(Answer as never, { t })))) })
    open(true)
    await draw(undefined)
    expect(options()).toEqual([{ label: 'Lay gravel', off: false, chosen: false }, { label: 'Lay bark', off: false, chosen: false }])
    open(false)
    await draw(null)
    expect(options(), 'answered in his own words').toEqual([{ label: 'Lay gravel', off: true, chosen: false }, { label: 'Lay bark', off: true, chosen: false }])
    await draw('Lay bark')
    expect(options(), 'he picked one').toEqual([{ label: 'Lay gravel', off: true, chosen: false }, { label: 'Lay bark', off: true, chosen: true }])
  })
})

describe('the options of a decision he made, on a card drawn anew', () => {
  it('each says its detail, the recommended one and his pick are marked, and one with no detail is its name alone', async () => {
    const chose = { options: [{ label: 'Lay gravel', id: 'gravel', recommended: true }, { label: 'Lay bark', id: 'bark', detail: 'Soft, and gone in two years' }], pick: 'Lay bark' }
    await act(async () => { root.render(createElement(MemoryRouter as never, null, createElement(RowWords as never, { t: base, text: 'The path is dug.', source: undefined, chose }))) })
    expect(options()).toEqual([{ label: 'Lay gravel', off: true, chosen: false }, { label: 'Lay bark', off: true, chosen: true }])
    const said = [...host.querySelectorAll('[data-testid="org-thread-decided-options"] button')].map((b) => [b.getAttribute('data-detail'), b.getAttribute('data-recommended')])
    expect(said).toEqual([[null, 'true'], ['Soft, and gone in two years', null]])
  })
})
