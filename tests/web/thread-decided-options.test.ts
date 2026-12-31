/**
 * An answered decision stays on its card as it was answered (web/src/components/org/thread-decided.ts), its options
 * with it, whichever item holds it: a letter or a Board choice. The options must stay drawn when the next question
 * comes, or the card shows an empty box and changes height on a pick. The thread's own options keep the same rule
 * in ThreadOptions. Real React on a DOM; invented garden words.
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
const { ChangePickContext, DecidedOptions } = await import('../../web/src/components/org/decided-parts')
const { sendsFrom } = await import('../../web/src/components/org/thread-box-reply')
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

// A card must not repeat its title as the question under it. Only exact text counts as a repeat: a likeness test would hide "March 5" under a title of March 3.
describe('the question of a decision he answered, under the title of its card', () => {
  const said = async (title: string, decided: string, text: string) => {
    const chose = { options: [{ label: 'Yes' }, { label: 'No' }], pick: 'Yes' }
    await act(async () => { root.render(createElement(MemoryRouter as never, null, createElement(RowWords as never, { t: { ...base, title }, text, source: undefined, decided, chose }))) })
    return host.textContent!
  }
  const MARCH = (day: number) => `Plant the bean seedlings outside on March ${day}?`

  it('is left out only when it is the title\'s own text, and any other is drawn, however alike', async () => {
    const same = await said(MARCH(3), MARCH(3), 'It froze on the third.')
    expect([same.includes(MARCH(3)), same.includes('It froze on the third.'), same.includes('Yes')]).toEqual([false, true, true])
    const other = await said(MARCH(3), MARCH(5), 'It froze on the third.')
    expect([other.includes(MARCH(5)), other.includes('It froze on the third.')]).toEqual([true, true])
    expect(await said('Lay the front garden?', 'Lay the back garden?', 'The turf is here.')).toContain('Lay the back garden?')
  })

  it('words that are only the title are not said under it either', async () => {
    const only = await said(MARCH(3), MARCH(3), MARCH(3))
    expect([only.includes(MARCH(3)), only.includes('Yes')]).toEqual([false, true])
  })
})

describe('a pick he can still change', () => {
  const CHANGE = { re: 'tm-0ba511000001', replies: ['A1'] }
  const draw = (chose: object, send: unknown) => act(async () => { root.render(createElement(ChangePickContext.Provider, { value: send as never }, createElement(DecidedOptions, { chose: chose as never }))) })
  const press = (label: string) => act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === label)!.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
  const chose = { options: [{ label: 'Lay gravel' }, { label: 'Lay bark' }], pick: 'Lay gravel' }

  it('another option is marked from his press, sent once to the decision; the picked one sends nothing', async () => {
    const send = vi.fn(async () => true)
    await draw({ ...chose, change: CHANGE }, send)
    expect(options()).toEqual([{ label: 'Lay gravel', off: false, chosen: true }, { label: 'Lay bark', off: false, chosen: false }])
    await press('Lay gravel')
    expect(send).not.toHaveBeenCalled()
    await press('Lay bark')
    expect(send.mock.calls).toEqual([[CHANGE, 'Lay bark', 'Lay gravel']])
    expect(options().map((o) => o.chosen)).toEqual([false, true])
    // The agent wrote: they take no press.
    await draw({ ...chose, pick: 'Lay bark' }, send)
    expect(options()).toEqual([{ label: 'Lay gravel', off: true, chosen: false }, { label: 'Lay bark', off: true, chosen: true }])
  })
  // A press made while an earlier change is still being sent must be queued and marked: an option that looks pressable may not ignore a press silently.
  it('two quick changes: his last press is marked at once, stays marked as the first is filed, and is the one that goes last', async () => {
    const three = { ...chose, options: [...chose.options, { label: 'Lay slate' }] }
    const sent: string[] = [], done: Array<(ok: boolean) => void> = []
    const { pick } = sendsFrom({} as never, { id: 'th-basil0000002' } as never, (text) => { sent.push(text); return new Promise<boolean>((r) => { done.push(r) }) })
    await draw({ ...three, change: CHANGE }, pick)
    await press('Lay bark')
    await press('Lay slate')
    expect(options().filter((o) => o.chosen).map((o) => o.label)).toEqual(['Lay slate'])
    expect(sent, 'one at a time, in the order he pressed them').toEqual(['Lay bark'])
    // The thread says bark for a moment: his last press is still the one marked.
    await draw({ ...three, pick: 'Lay bark', change: CHANGE }, pick)
    expect(options().filter((o) => o.chosen).map((o) => o.label)).toEqual(['Lay slate'])
    await act(async () => { done[0]!(true) })
    expect(sent).toEqual(['Lay bark', 'Lay slate'])
    await act(async () => { done[1]!(true) })
    await draw({ ...three, pick: 'Lay slate', change: CHANGE }, pick)
    expect(options().filter((o) => o.chosen).map((o) => o.label)).toEqual(['Lay slate'])
    expect(sent, 'told once').toHaveLength(2)
    expect(host.querySelector('[data-testid="org-thread-ask-failed"]')).toBeNull()
  })

  it('one that did not go puts his pick back and says so', async () => {
    await draw({ ...chose, change: CHANGE }, async () => { throw new Error('offline') })
    await press('Lay bark')
    expect(options().map((o) => o.chosen)).toEqual([true, false])
    expect(host.textContent).toContain('Not sent. Try again.')
  })
  it('a card that sends nothing (the chat\'s) offers no change', async () => {
    await draw({ ...chose, change: CHANGE }, null)
    expect(options().map((o) => o.off)).toEqual([true, true])
  })
})
