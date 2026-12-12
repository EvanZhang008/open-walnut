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
 *  - an open card folds at the swap when the answer ends in a word that starts folded (Waiting with an
 *    unread reply, Acknowledged, Done), or the hold hangs on whether his message filed or "running"
 *    came first (2026-12-12 review F1, F2), or is kept over a reload as if it were his Show;
 *  - the head's latest line's room goes at the swap rather than at his next input in a list or the
 *    card's next stored change, or a card's group is let go of by itself after its turn (useTurnGroups);
 *  - inTurn misreads a card: its live words, or his message waiting while the session runs a turn, is
 *    a turn; his message waiting with no turn running (his Follow up keeps its Followed up stay and
 *    leaves, task-threads-groups.spec.ts), a letter, an answered message or a closed card is not.
 * Mounted for real (linkedom + the web app's own React) over a stub localStorage.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { ThreadBadge } from '../../web/src/components/org/thread-badge'
import { inTurn } from '../../web/src/components/org/thread-fold-default'

const store = new Map<string, string>()
/** The page's switches: threads_card_stream in force for the room's cases (cardStreamIn reads them). */
const STREAM_ON = { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true }
const page = vi.hoisted(() => ({ flags: {} as Record<string, boolean>, running: false }))
vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimental: (id: string) => id === 'threads_fold_by_state',
  useExperimentalFlags: () => page.flags,
  experimentalOn: () => false,
}))
// Whether the card's session runs a turn: the channel "running" comes by, apart from the thread record.
vi.mock('../../web/src/hooks/useSessionStatus', () => ({
  useSessionStatusOf: (_sid: unknown, select: (s: unknown) => unknown) => select(page.running ? { process_status: 'running' } : null),
}))

const { useThreadFold, forgetTurnHolds } = await import('../../web/src/components/org/thread-fold')
const { OPENED } = await import('../../web/src/components/actions/AskFold')
const { viewKey } = await import('../../web/src/utils/view-memory')
const { drawnAt, keepTurnGroups, useTurnGroups } = await import('../../web/src/components/org/turn-groups')
const { CardStreamContext, LiveStore } = await import('../../web/src/components/org/card-stream')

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
  forgetTurnHolds()
  page.flags = {}
  page.running = false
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

const badge = (group: ThreadBadge['group'], stands?: ThreadBadge['stands']): ThreadBadge => ({ group, label: group, dot: '', ...(stands ? { stands } : {}) })
const READ = badge('read')
const WORKING = badge('working')
/** The words the turn can end on that start folded: Waiting with a reply he has not read, Acknowledged, Done. */
const ENDS = { waiting: badge('read', 'waiting'), acknowledged: badge('known'), done: badge('done') } as const
type Thread = Parameters<typeof useThreadFold>[0]
/** The card: in a turn its live words are being written (`live`, as OrgThreads hands useLiveFor's read on). */
const card = { id: 't1', heldAsk: undefined, ask_id: undefined, messages: [], updatedAt: '2026-12-11T09:00:00.000Z' } as unknown as Thread
/** The same card after his follow-up is filed: Working, his message on it waiting for its answer. */
const asked = { ...card, state: 'working', messages: [{ id: 'tm-1', text: 'Are the bean canes tied?', at: '2026-12-11T09:01:00.000Z' }], updatedAt: '2026-12-11T09:01:00.000Z' } as unknown as Thread
/** The stored answer: his message answered, the card written again. */
const answered = { ...card, state: 'answered', messages: [{ id: 'tm-1', text: 'Are the bean canes tied?', at: '2026-12-11T09:01:00.000Z', answer: { text: 'Tied at the top.', at: '2026-12-11T09:02:00.000Z' } }], updatedAt: '2026-12-11T09:02:00.000Z' } as unknown as Thread
type TF = ReturnType<typeof useThreadFold>
let got: TF
const Probe = ({ b, turn, th }: { b: ThreadBadge; turn: boolean; th: Thread }) => { got = useThreadFold(th, b, true, { live: turn, sid: 's1' }); return null }
const at = async (b: ThreadBadge, turn: boolean, th: Thread = card): Promise<TF> => { await act(async () => { root!.render(h(Probe, { b, turn, th })) }); return got }
const run = async (f: () => void) => { await act(async () => { f() }) }
/** A reload: the page's memory goes, what is stored stays. */
const reload = async () => {
  await act(async () => { root!.unmount() })
  forgetTurnHolds()
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
}
const OPEN = viewKey('ask-fold', `org-thread${OPENED}`)
const openedKept = (): unknown => (JSON.parse(store.get(OPEN) ?? '[]') as Array<[string, unknown]>).find(([id]) => id === 't1')?.[1]

describe('useThreadFold while the card\'s answer is on its way', () => {
  it('open before the turn: its word turning Working in the turn keeps it open, and past the turn while the word stays', async () => {
    expect((await at(READ, false)).folded).toBe(false)
    // His follow-up is filed and the words are written: the word is Working, the card stays open.
    expect(await at(WORKING, true)).toMatchObject({ folded: false, byDefault: false })
    // Held by the page, never stored as a Show of his.
    expect(openedKept()).toBeUndefined()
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

describe('the hold through the swap: whatever word the answer ends in', () => {
  for (const [end, b] of Object.entries(ENDS)) {
    it(`a turn that ends ${end}: the open card stays open at the swap, until its word changes again`, async () => {
      expect((await at(READ, false)).folded).toBe(false)
      expect((await at(WORKING, true, asked)).folded).toBe(false)
      // The swap: the stored answer takes the live words' place, its word one that starts folded.
      expect(await at(b, false, answered)).toMatchObject({ folded: false, byDefault: false })
      expect((await at(b, false, answered)).folded).toBe(false)
      expect(openedKept()).toBeUndefined()
      // Its next word after the turn brings the rule back.
      const next = end === 'acknowledged' ? ENDS.done : ENDS.acknowledged
      expect((await at(next, false, answered)).folded).toBe(true)
    })
  }

  it('after a reload a card the hold opened follows its word\'s rule again', async () => {
    await at(READ, false)
    await at(WORKING, true, asked)
    expect((await at(ENDS.waiting, false, answered)).folded).toBe(false)
    await reload()
    expect(await at(ENDS.waiting, false, answered)).toMatchObject({ folded: true, byDefault: true })
  })

  it('his own fold in the turn lets the hold go: the swap leaves it folded', async () => {
    await at(READ, false)
    await at(WORKING, true, asked)
    await run(got.fold)
    expect((await at(WORKING, true, asked)).folded).toBe(true)
    expect((await at(ENDS.waiting, false, answered)).folded).toBe(true)
  })

  it('a card folded before the turn stays one line through it and its end', async () => {
    expect((await at(ENDS.acknowledged, false)).folded).toBe(true)
    expect((await at(WORKING, true, asked)).folded).toBe(true)
    expect((await at(ENDS.waiting, false, answered)).folded).toBe(true)
  })
})

describe('the hold does not hang on which comes first, his message filed or "running"', () => {
  it('the record first, then running: never folded', async () => {
    await at(READ, false)
    // His message filed turns the card Working; its session runs nothing yet.
    expect((await at(WORKING, false, asked)).folded).toBe(false)
    page.running = true
    expect((await at(WORKING, false, asked)).folded).toBe(false)
    expect((await at(WORKING, true, asked)).folded).toBe(false)
    page.running = false
    expect((await at(ENDS.waiting, false, answered)).folded).toBe(false)
  })

  it('running first, then the record: never folded', async () => {
    await at(READ, false)
    page.running = true
    expect((await at(READ, false)).folded).toBe(false)
    expect((await at(WORKING, false, asked)).folded).toBe(false)
    expect((await at(WORKING, true, asked)).folded).toBe(false)
    page.running = false
    expect((await at(ENDS.acknowledged, false, answered)).folded).toBe(false)
  })

  it('his message queued to a stopped session that starts later: never folded', async () => {
    await at(READ, false)
    for (let i = 0; i < 3; i++) expect((await at(WORKING, false, asked)).folded).toBe(false)
    page.running = true
    expect((await at(WORKING, true, asked)).folded).toBe(false)
    page.running = false
    expect((await at(ENDS.done, false, answered)).folded).toBe(false)
  })
})

describe('the head\'s latest line keeps its room past the turn, until his next input', () => {
  const list = () => { const l = document.createElement('div'); l.setAttribute('data-testid', 'org-threads'); const row = document.createElement('span'); l.appendChild(row); document.body.appendChild(l); return row }
  const press = (el: Element, type = 'pointerdown') => run(() => { const W = el.ownerDocument.defaultView as unknown as { Event: typeof Event }; el.dispatchEvent(new W.Event(type, { bubbles: true })) })
  it('kept through the swap, let go by his press in a Threads list', async () => {
    page.flags = STREAM_ON
    expect((await at(READ, false)).room).toBe(false)
    expect((await at(WORKING, true, asked)).room).toBe(true)
    // The swap: a stored answer that writes no latest line of its own.
    expect((await at(WORKING, false, answered)).room).toBe(true)
    expect((await at(WORKING, false, answered)).room).toBe(true)
    // A press outside every Threads list is not his reading of it.
    const out = document.createElement('p')
    document.body.appendChild(out)
    await press(out)
    expect((await at(WORKING, false, answered)).room).toBe(true)
    await press(list(), 'wheel')
    expect((await at(WORKING, false, answered)).room).toBe(false)
  })

  it('kept through the swap, let go by the card\'s next stored change', async () => {
    page.flags = STREAM_ON
    await at(READ, false)
    await at(WORKING, true, asked)
    expect((await at(WORKING, false, answered)).room).toBe(true)
    expect((await at(WORKING, false, { ...answered, updatedAt: '2026-12-11T09:03:00.000Z' })).room).toBe(false)
  })

  it('his message waiting with no turn running keeps no room (the room is the turn\'s, as the groups read it)', async () => {
    page.flags = STREAM_ON
    await at(READ, false)
    expect((await at(WORKING, false, asked)).room).toBe(false)
  })
})

describe('inTurn: whether a card\'s answer is on its way', () => {
  const W = 'working'
  const m = (extra: Record<string, unknown> = {}) => ({ id: 'tm-1', text: 'Is the bean row tied?', at: '2026-12-11T09:00:00.000Z', ...extra })
  it('its live words being written, or a message of his waiting while the session runs a turn, is a turn', () => {
    expect(inTurn({ messages: [] }, true)).toBe(true)
    expect(inTurn({ state: W, messages: [m()] }, false, true)).toBe(true)
    // A card his message is on but whose summary answered him (answered) is not in the turn.
    expect(inTurn({ state: 'answered', messages: [m()] }, false, true)).toBe(false)
  })
  it('his message waiting with no turn running, a letter, an answered message, or a closed card, is not', () => {
    expect(inTurn({ state: W, messages: [m()] }, false, false)).toBe(false)
    expect(inTurn({ state: W, messages: [m({ via: 'letter' })] }, false, true)).toBe(false)
    expect(inTurn({ state: W, messages: [m({ answer: { text: 'Tied.', at: '2026-12-11T09:05:00.000Z' } })] }, false, true)).toBe(false)
    expect(inTurn({ closed: { at: '2026-12-11T10:00:00.000Z' }, messages: [m()] }, true, true)).toBe(false)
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

describe('useTurnGroups: the same live input as the fold, and a card let go of only at his input', () => {
  const none = () => ({ needs: [], read: [], working: [], waiting: [], known: [], finished: [], done: [], archived: [] }) as Record<string, Thread[]>
  const peas = { ...card, id: 'peas' } as unknown as Thread
  const beans = (th: Thread) => ({ ...th, id: 'beans' }) as unknown as Thread
  const groupsOf = (g: Record<string, Thread[]>) => ({ ...none(), ...g }) as never
  let shown: Record<string, Thread[]> | null = null
  let ctx: { sid?: string; store?: InstanceType<typeof LiveStore> } = {}
  const G = ({ g, all }: { g: Record<string, Thread[]>; all: Thread[] }) => { shown = useTurnGroups(groupsOf(g), all) as never; return null }
  const draw = async (g: Record<string, Thread[]>, all: Thread[]) => {
    await act(async () => { root!.render(h(CardStreamContext.Provider, { value: ctx }, h(G, { g, all }))) })
    return Object.fromEntries(Object.entries(shown!).filter(([, l]) => l.length).map(([k, l]) => [k, l.map((x) => x.id)]))
  }
  const wheel = () => run(() => {
    const l = document.createElement('div'); l.setAttribute('data-testid', 'org-threads'); document.body.appendChild(l)
    const W = l.ownerDocument.defaultView as unknown as { Event: typeof Event }
    l.dispatchEvent(new W.Event('wheel', { bubbles: true }))
  })

  it('a reply that ends Working keeps the card where it was drawn past the turn, until his next input in a list', async () => {
    ctx = {}
    expect(await draw({ read: [peas, beans(card)] }, [peas, beans(card)])).toEqual({ read: ['peas', 'beans'] })
    page.running = true
    expect(await draw({ read: [peas], working: [beans(asked)] }, [peas, beans(asked)])).toEqual({ read: ['peas', 'beans'] })
    // The turn ends, its stored card Working: nothing moves by itself.
    page.running = false
    const ended = { ...answered, state: 'working' } as unknown as Thread
    expect(await draw({ read: [peas], working: [beans(ended)] }, [peas, beans(ended)])).toEqual({ read: ['peas', 'beans'] })
    expect(await draw({ read: [peas], working: [beans(ended)] }, [peas, beans(ended)])).toEqual({ read: ['peas', 'beans'] })
    await wheel()
    expect(await draw({ read: [peas], working: [beans(ended)] }, [peas, beans(ended)])).toEqual({ read: ['peas'], working: ['beans'] })
  })

  it('a merged thread is in its turn by the live words of the thread it was (`was`), as the fold reads them', async () => {
    const store = new LiveStore()
    store.begin(Date.parse('2026-12-11T09:01:30.000Z'))
    store.put(new Map([['old-beans', { thread: 'old-beans', words: 'Tied at', writing: true }]]))
    ctx = { sid: 's1', store }
    const merged = { ...beans(asked), was: ['old-beans'] } as unknown as Thread
    expect(await draw({ read: [peas, beans(card)] }, [peas, beans(card)])).toEqual({ read: ['peas', 'beans'] })
    expect(await draw({ read: [peas], working: [merged] }, [peas, merged])).toEqual({ read: ['peas', 'beans'] })
  })
})

