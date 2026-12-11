/**
 * A card open in his list when its answer is on its way stays open (threads_fold_by_state with
 * threads_card_stream; web/src/components/org/thread-fold.tsx useThreadFold,
 * thread-fold-default.ts inTurn, asked by the one fold itself). 2026-12-11, measured on a deployed build: a thread its node opened
 * (answered, no message of his) stood open; he followed it up, the stored card turned Working and the
 * live head read working too, so the rule's default for Working folded it to its one line for 12.5 s
 * while its words were written, and the card below moved up 421 px.
 *
 * The class: the word's default fold, applied again when the turn that answers the card changes its
 * word. The one fold every card kind folds through asks whether the card's answer is on its way (the
 * guard is in tests/web/thread-fold-by-state.test.ts, 'every kind of thread card folds through the one fold').
 *
 * Fails when:
 *  - a card drawn open before the turn is folded by its word's default during the turn, or after it
 *    while its word stays the turn's (kept as his Show is kept, until the card changes its word);
 *  - a card drawn folded before the turn opens by itself in it, or his own fold in it does not hold;
 *  - with no turn, a word change no longer brings the default back (today's rule);
 *  - a card in a turn leaves the group it was drawn in (his filed follow-up made it Working, a
 *    folded group: it left his sight for the whole write), or one not in a turn is held (keepTurnGroups);
 *  - inTurn misreads a card: live words, or a message of his with no answer, is a turn; a closed card,
 *    a letter or an answered message is not.
 * Mounted for real (linkedom + the web app's own React) over a stub localStorage.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { ThreadBadge } from '../../web/src/components/org/thread-badge'
import { inTurn } from '../../web/src/components/org/thread-fold-default'

const store = new Map<string, string>()
vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimental: (id: string) => id === 'threads_fold_by_state',
  useExperimentalFlags: () => ({}),
  experimentalOn: () => false,
}))

const { useThreadFold } = await import('../../web/src/components/org/thread-fold')
const { OPENED } = await import('../../web/src/components/actions/AskFold')
const { viewKey } = await import('../../web/src/utils/view-memory')
const { drawnAt, keepTurnGroups, useTurnGroups } = await import('../../web/src/components/org/turn-groups')

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  store.clear()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  delete (globalThis as { localStorage?: unknown }).localStorage
})

const badge = (group: ThreadBadge['group']): ThreadBadge => ({ group, label: group, dot: '' })
const READ = badge('read')
const WORKING = badge('working')
/** The card: in a turn, a message of his on it waits for its answer (its live words are tested through inTurn below). */
const ASK = { id: 'tm-1', text: 'Is the bean row tied?', at: '2026-12-11T09:00:00.000Z' }
const card = (turn: boolean) => ({ id: 't1', heldAsk: undefined, ask_id: undefined, messages: turn ? [ASK] : [] }) as unknown as Parameters<typeof useThreadFold>[0]
type TF = ReturnType<typeof useThreadFold>
let got: TF
const Probe = ({ b, turn }: { b: ThreadBadge; turn: boolean }) => { got = useThreadFold(card(turn), b, true); return null }
const at = async (b: ThreadBadge, turn: boolean): Promise<TF> => { await act(async () => { root!.render(h(Probe, { b, turn })) }); return got }
const run = async (f: () => void) => { await act(async () => { f() }) }
const OPEN = viewKey('ask-fold', `org-thread${OPENED}`)
const openedKept = (): unknown => (JSON.parse(store.get(OPEN) ?? '[]') as Array<[string, unknown]>).find(([id]) => id === 't1')?.[1]

describe('useThreadFold while the card\'s answer is on its way', () => {
  it('open before the turn: its word turning Working in the turn keeps it open, and past the turn while the word stays', async () => {
    expect((await at(READ, false)).folded).toBe(false)
    // His follow-up is filed and the words are written: the word is Working, the card stays open.
    expect(await at(WORKING, true)).toMatchObject({ folded: false, byDefault: false })
    // Kept as his Show is kept, for the word it has now.
    expect(openedKept()).toBe('working||')
    // The turn ends with the card still Working (a reply that goes on): still open.
    expect((await at(WORKING, false)).folded).toBe(false)
    // Its answer lands for him: open by its word.
    expect((await at(READ, false)).folded).toBe(false)
  })

  it('folded before the turn: it stays one line in it, never opening by itself', async () => {
    expect(await at(WORKING, false)).toMatchObject({ folded: true, byDefault: true })
    expect((await at(WORKING, true)).folded).toBe(true)
    expect(openedKept()).toBeUndefined()
  })

  it('his own fold in the turn holds', async () => {
    await at(READ, false)
    await at(WORKING, true)
    await run(got.fold)
    expect((await at(WORKING, true)).folded).toBe(true)
  })

  it('with no turn, a change of its word brings the default back, as before', async () => {
    expect((await at(READ, false)).folded).toBe(false)
    expect((await at(WORKING, false)).folded).toBe(true)
  })
})

describe('inTurn: whether a card\'s answer is on its way', () => {
  const m = (extra: Record<string, unknown> = {}) => ({ id: 'tm-1', text: 'Is the bean row tied?', at: '2026-12-11T09:00:00.000Z', ...extra })
  it('live words, or a message of his with no answer, is a turn', () => {
    expect(inTurn({ messages: [] }, true)).toBe(true)
    expect(inTurn({ messages: [m()] }, false)).toBe(true)
  })
  it('a closed card, a letter, or an answered message is not', () => {
    expect(inTurn({ messages: [] }, false)).toBe(false)
    expect(inTurn({ closed: { at: '2026-12-11T10:00:00.000Z' }, messages: [m()] }, true)).toBe(false)
    expect(inTurn({ messages: [m({ via: 'letter' })] }, false)).toBe(false)
    expect(inTurn({ messages: [m({ answer: { text: 'Tied.', at: '2026-12-11T09:05:00.000Z' } })] }, false)).toBe(false)
  })
})

describe('keepTurnGroups: a card in a turn stays in the group it was drawn in', () => {
  const none = () => ({ needs: [], read: [], working: [], waiting: [], known: [], finished: [], done: [], archived: [] }) as Record<string, Array<{ id: string }>>
  const groups = (g: Record<string, string[]>) => { const out = none(); for (const [k, ids] of Object.entries(g)) out[k] = ids.map((id) => ({ id })); return out as never }
  const ids = (g: Record<string, Array<{ id: string }>>) => Object.fromEntries(Object.entries(g).filter(([, l]) => l.length).map(([k, l]) => [k, l.map((x) => x.id)]))
  it('his follow-up filed moves the card he reads to Working: in its turn it stays where it was drawn, at its index', () => {
    const before = groups({ read: ['peas', 'beans', 'leeks'] })
    const now = groups({ read: ['peas', 'leeks'], working: ['beans'] })
    expect(ids(keepTurnGroups(now, drawnAt(before), new Set(['beans'])))).toEqual({ read: ['peas', 'beans', 'leeks'] })
  })
  it('a card not in a turn moves as the store says, and one drawn nowhere before goes where the store puts it', () => {
    const now = groups({ read: ['peas'], working: ['beans', 'kale'] })
    expect(keepTurnGroups(now, drawnAt(groups({ read: ['peas', 'beans'] })), new Set())).toBe(now)
    expect(keepTurnGroups(now, drawnAt(groups({ read: ['peas'] })), new Set(['kale']))).toBe(now)
  })
})

describe('useTurnGroups: the list keeps a card in a turn where it was drawn, over the commits', () => {
  type G = Parameters<typeof useTurnGroups>[0]
  const th = (id: string, turn: boolean) => ({ id, messages: turn ? [{ id: `tm-${id}`, text: 'Tied yet?', at: '2026-12-11T09:00:00.000Z' }] : [] })
  const none = { needs: [], read: [], working: [], waiting: [], known: [], finished: [], done: [], archived: [] }
  let drawn: G = null
  const Lists = ({ groups, all }: { groups: G; all: unknown[] }) => { drawn = useTurnGroups(groups, all as never); return null }
  const show = async (groups: Record<string, unknown[]>, all: unknown[]) => { await act(async () => { root!.render(h(Lists, { groups: { ...none, ...groups } as never, all })) }); return drawn! }
  it('drawn in For your information, then Working with his follow-up waiting: still in For your information; its answer in: as the store says', async () => {
    const peas = th('peas', false)
    await show({ read: [peas, th('beans', false)] }, [peas, th('beans', false)])
    const inTurnNow = await show({ read: [peas], working: [th('beans', true)] }, [peas, th('beans', true)])
    expect(inTurnNow.read.map((t) => t.id)).toEqual(['peas', 'beans'])
    expect(inTurnNow.working).toEqual([])
    const after = await show({ working: [th('beans', false)], read: [peas] }, [peas, th('beans', false)])
    expect(after.working.map((t) => t.id)).toEqual(['beans'])
  })
})
