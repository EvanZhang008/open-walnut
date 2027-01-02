/**
 * Undo of his pick on the lighter card (web/src/components/org/pick-undo.tsx): it stands in the decision's seat while the pick can be
 * taken back, never on today's card, and a refusal is said. What he sent with the pick is in the question's own field again, its
 * pictures too, before what that field holds. Invented garden data; the page's own parts, over linkedom.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

let light = true
vi.mock('../../web/src/components/org/light-card', async (orig) => ({ ...await orig<object>(), useLightCard: () => light }))

let mod: typeof import('../../web/src/components/org/pick-undo')
let keys: typeof import('../../web/src/components/org/decision-ack-key')
const store = new Map<string, string>()
beforeAll(async () => {
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>')
  const localStorage = { get length() { return store.size }, key: (i: number) => [...store.keys()][i] ?? null, getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } }
  Object.assign(globalThis, { window, document, localStorage, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  Object.assign(window, { localStorage })
  mod = await import('../../web/src/components/org/pick-undo')
  keys = await import('../../web/src/components/org/decision-ack-key')
})
beforeEach(() => { store.clear(); light = true })
let root: ReturnType<typeof createRoot> | null = null
afterEach(async () => { await act(async () => { root?.unmount() }); root = null })

const draw = async (askId: string | undefined, unpick: ((askId: string) => Promise<string | null>) | null) => {
  root ??= createRoot(document.getElementById('root')!)
  await act(async () => { root!.render(createElement(mod.UnpickContext.Provider, { value: unpick }, createElement(mod.PickUndo, { askId, draft: 'draft:f' }))) })
}
const key = () => document.querySelector<HTMLButtonElement>('[data-testid=thread-ack-stay-undo]')

describe('where it stands', () => {
  it('while his pick can be taken back, and only on the lighter card', async () => {
    const unpick = vi.fn(async () => null)
    await draw('ask-a', unpick)
    expect(key()?.textContent).toBe('Undo')
    await act(async () => { key()!.click() })
    expect(unpick).toHaveBeenCalledWith('ask-a', 'draft:f')
    await draw(undefined, unpick)
    expect(key()).toBeNull()
    light = false
    await draw('ask-a', unpick)
    expect(key()).toBeNull()
    light = true
    await draw('ask-a', null)
    expect(key()).toBeNull()
  })
  it('in the seat of the row, where it has one', async () => {
    const seats: Array<object | null> = []
    root = createRoot(document.getElementById('root')!)
    await act(async () => { root!.render(createElement(keys.DecisionAckPlace.Provider, { value: (s: object | null) => { seats.push(s) } }, createElement(mod.UnpickContext.Provider, { value: async () => null }, createElement(mod.PickUndo, { askId: 'ask-a' })))) })
    expect(seats.at(-1)).toMatchObject({ undo: expect.any(Function) })
    expect(key()).toBeNull()
  })
  it('two presses are one, and a refusal stays said once the key is gone', async () => {
    let end!: (why: string | null) => void
    const unpick = vi.fn(() => new Promise<string | null>((r) => { end = r }))
    await draw('ask-a', unpick)
    await act(async () => { key()!.click(); key()!.click() })
    expect(unpick).toHaveBeenCalledTimes(1)
    await draw(undefined, unpick)
    await act(async () => { end(mod.PICK_STANDS) })
    expect(document.querySelector('[role=alert]')?.textContent).toBe(mod.PICK_STANDS)
  })
})

describe('what he sent with it', () => {
  const field = 'draft:thread-follow:th-1:decision:x', pictures = () => JSON.parse(store.get(`walnut.attachments:${field}`) ?? '[]') as Array<{ name: string; image: { url: string } }>
  it('his words alone, never the option, and his pictures', () => {
    mod.wordsBackWith([{ pick: 'Oak', text: 'Oak\n\nBut only the seat.', images: ['/srv/images/a b.png'] }], field)
    expect(store.get(field)).toBe('But only the seat.')
    expect(pictures()).toMatchObject([{ name: 'a b.png', image: { url: '/api/images/a%20b.png' } }])
  })
  it('a pick alone leaves the field as it is', () => {
    store.set(field, 'begun since')
    mod.wordsBackWith([{ pick: 'Oak', text: 'Oak' }, { pick: 'Pine', text: 'Pine' }], field)
    expect(store.get(field)).toBe('begun since')
    expect(pictures()).toEqual([])
  })
  it('before what the field holds, nothing lost', () => {
    store.set(field, 'begun since')
    mod.wordsBackWith([{ pick: 'Oak', text: 'Oak\n\nBut only the seat.' }], field)
    expect(store.get(field)).toBe('But only the seat.\n\nbegun since')
  })
})

describe('the drawing he takes it back in', () => {
  const back = { at: '2027-01-01T10:05:00.000Z', state: 'dropped', withdrawn: true }
  const said = (id: string, delivery?: object) => ({ id, at: '2027-01-01T10:00:00.000Z', text: 'Oak', via: 'chat', ...(delivery ? { delivery } : {}) })
  it('words its question said come in with the next drawing; words drawn as his, and those taken back before, stay', async () => {
    const { takenBackHere } = await import('../../web/src/components/org/request-stands'), { heldNow } = await import('../../web/src/components/org/drawn-open')
    const held = heldNow(), t = (...messages: object[]) => ({ id: 'th-1', messages }) as never
    const left = (h: typeof held, ...ms: Array<{ id: string }>) => { const out = takenBackHere(h, t(...ms)); return ms.filter((m) => out(m as never)).map((m) => m.id) }
    // He picked: the question says it, so nobody asks of the message itself.
    takenBackHere(held, t(said('tm-old', back), said('tm-drawn'), said('tm-pick')))(said('tm-drawn') as never)
    expect(left(held, said('tm-old', back), said('tm-drawn', back), said('tm-pick', back))).toEqual(['tm-pick'])
    expect(left(heldNow(), said('tm-old', back), said('tm-drawn', back), said('tm-pick', back))).toEqual([])
  })
})

it('the agent wrote while its words wait behind "New": what is drawn still has his pick, and nothing to take it back', async () => {
  const { drawnOf, knownOf, readOn } = await import('../../web/src/components/org/news-later'), { pickStands } = await import('../../web/src/components/org/pick-change')
  const at = (min: number) => `2027-01-01T10:${String(min).padStart(2, '0')}:00.000Z`, asked = { id: 'rp-1', name: 'A1', at: at(1), filedAt: at(1), kind: 'ask', from: 'ask', placed: true, text: 'Both fit.', ask: 'Which gate?', askId: 'ask-1', options: ['Oak', 'Larch'], acted: { at: at(5), how: 'choice' } }
  const pick = { id: 'tm-2', at: at(5), text: 'Oak', via: 'chat', answers: { ask_id: 'ask-1' }, took: { state: 'needs', ask: 'Which gate?', askId: 'ask-1', options: ['Oak', 'Larch'] } }
  const t = (more: object[], row: object) => ({ id: 'th-1', title: 'A garden gate', state: 'working', createdAt: at(0), updatedAt: at(5), messages: [{ id: 'tm-1', at: at(0), text: 'The gate is rotten', via: 'chat', readsNothing: true, req: 1, round: 'A', asks: 'Pick a gate', replies: [asked, ...more] }, pick], ...row }) as never
  const before = t([], {}), had = knownOf(before), now = Date.parse(at(9))
  expect(pickStands(before, 'ask-1')).toBe(false)
  readOn(had, t([{ id: 'rp-2', name: 'A2', at: at(7), filedAt: at(7), kind: 'answer', from: 'answer', placed: true, text: 'The oak gate is ordered.' }], { reply: 'The oak gate is ordered.', replyAt: at(7), updatedAt: at(7) }), () => true, now)
  const drawn = drawnOf(had, now)
  expect(JSON.stringify(drawn)).not.toContain('is ordered')
  expect(pickStands(drawn, 'ask-1')).toBe(true)
})
