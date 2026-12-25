/**
 * The groups of a Threads list fold as cards do (experiment threads_fold_by_state;
 * web/src/components/org/thread-group-folds.ts, useThreadListFolds.ts, OrgThreadsByState.tsx,
 * ThreadTriageGroup.tsx). Needs you comes first and starts open, every other group
 * follows folded, and Pending triage comes last, folded too. Every group folds by its head, his
 * choice is kept (per node or per task), and a folded head keeps its count and the unread dot.
 *
 * Fails when:
 *  - a group of src/core/org/thread-groups.ts (or Watching, Pending triage) has no place in the
 *    order, is placed twice, or Pending triage is not last;
 *  - a group other than Needs you starts open, or his fold or opening is not kept
 *    over a reload, or the two layers mix (a card brought into view, or a message he sends, writes
 *    his kept choice);
 *  - a folded group no longer says what it holds: its count (his unfiled messages counted in
 *    Pending triage) and the dot when something in it is for him;
 *  - with the switch off the groups are drawn in another order, or Needs you and Done fold.
 * Mounted for real (linkedom + the web app's own React) on the real view memory over a stub
 * localStorage. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { FOLDED_GROUPS, FOR_HIM_GROUPS, THREAD_GROUPS, drawnGroups, type ThreadGroup } from '../../src/core/org/thread-groups.js'

const store = new Map<string, string>()
let foldsOn = false
vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimental: (id: string) => id === 'threads_fold_by_state' && foldsOn,
  useExperimentalFlags: () => ({}),
  experimentalOn: () => false,
}))

const { FOLD_ORDER, foldChoice, foldShown, groupHasNews, namesUnder, replyUnreadOn, serverShows, startsOpen, withName, withNames } = await import('../../web/src/components/org/thread-group-folds')
const { useThreadListFolds } = await import('../../web/src/components/org/useThreadListFolds')
const { OrgThreadsByState } = await import('../../web/src/components/org/OrgThreadsByState')
const { ThreadTriageGroup } = await import('../../web/src/components/org/ThreadTriageGroup')
type Folds = ReturnType<typeof useThreadListFolds>

describe('the order and the defaults', () => {
  it('every group has one place: the two for him first, Watching and the rest in their old order, Pending triage last', () => {
    expect(FOLD_ORDER.slice(0, 2)).toEqual(['needs', 'read'])
    expect(FOLD_ORDER.at(-1)).toBe('triage')
    // Enumerated from the server's groups: a new one fails here until it has a place.
    const names = [...THREAD_GROUPS, 'watching', 'triage']
    for (const n of names) expect(FOLD_ORDER.filter((x) => x === n).length, n).toBe(1)
    expect(FOLD_ORDER.length).toBe(names.length)
    // The groups below the two keep the order they had (FOLDED_GROUPS), Watching ahead of them.
    expect(FOLD_ORDER.slice(2, -1)).toEqual(['watching', ...FOLDED_GROUPS])
  })

  it('Needs you, that took in what he has to read, comes up folded only when he had folded both; from his next fold on it keeps its own', () => {
    const shut = (...names: string[]) => ({ opened: new Set<string>(), shut: new Set(names) })
    expect(foldShown(shut('needs'), 'needs'), 'Needs you folded, the other open').toBe(true)
    expect(foldShown(shut('read'), 'needs'), 'the other folded, Needs you open').toBe(true)
    expect(foldShown(shut('needs', 'read'), 'needs'), 'both folded').toBe(false)
    expect(withNames([], namesUnder('needs'), true)).toEqual(['needs', 'read'])
    expect(withNames(['needs', 'read', 'triage'], namesUnder('needs'), false)).toEqual(['triage'])
    const same = ['needs', 'read']
    expect(withNames(same, namesUnder('needs'), true)).toBe(same)
    for (const n of [...FOLDED_GROUPS, 'watching', 'triage']) expect(namesUnder(n), n).toEqual([n])
  })

  it('only what is for him starts open', () => {
    for (const n of FOLD_ORDER) expect(startsOpen(n), n).toBe((FOR_HIM_GROUPS as readonly string[]).includes(n))
  })

  it('his choice wins over the default, either way', () => {
    const none = { opened: new Set<string>(), shut: new Set<string>() }
    expect(foldChoice(none, 'needs')).toBeUndefined()
    expect(foldShown(none, 'needs')).toBe(true)
    expect(foldShown(none, 'working')).toBe(false)
    expect(foldShown({ opened: new Set<string>(), shut: new Set(['needs', 'read']) }, 'needs')).toBe(false)
    expect(foldShown({ opened: new Set(['working']), shut: new Set<string>() }, 'working')).toBe(true)
    // A memory an older build kept (opened names only) still reads.
    expect(foldShown({ opened: new Set(['triage']) }, 'triage')).toBe(true)
    expect(withName(['a'], 'b', true)).toEqual(['a', 'b'])
    expect(withName(['a', 'b'], 'a', false)).toEqual(['b'])
  })

  // 2026-12-25: the count, the head and the dot each read their own marks; the status the server serves is the one word.
  it('with the status served, the dot and a folded row\'s unread mark follow the word at the card\'s head', async () => {
    const { setReplyIsCard } = await import('../../src/core/org/reply-is-card-switch')
    const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
    setReplyIsCard(true); setReadsNothingRead(() => true)
    try {
      const at = '2026-12-14T09:05:00.000Z'
      const answered = (thread?: string) => ({ id: 'th-0a0000000001', title: 'Bean poles', state: 'working', messages: [{ id: 'tm-0a0000000001', at: '2026-12-14T09:00:00.000Z', text: 'Are they up?', via: 'follow-up', answer: { text: 'Up, and tied.', at, part: true } }], ...(thread ? { status5: { thread, messages: {}, boxes: {} } } : {}) }) as never
      const bare = (thread: string) => ({ id: 'th-0a0000000002', title: 'Pea nets', state: 'working', messages: [], status5: { thread, messages: {}, boxes: {} } }) as never
      const now = Date.parse('2026-12-14T12:00:00.000Z'), shown = () => true
      // None served: the reply he has not read says it, as before.
      expect([groupHasNews('watching', [answered()], now, shown), replyUnreadOn(answered(), now)]).toEqual([true, true])
      for (const s of ['decide', 'read']) {
        expect(groupHasNews('watching', [answered(s)], now, shown), s).toBe(true)
        expect(groupHasNews('watching', [bare(s)], now, shown), `${s}, with no reply of his unread`).toBe(true)
        expect(replyUnreadOn(answered(s), now), s).toBe(true)
        expect(replyUnreadOn(bare(s), now), `${s}: no reply to name`).toBe(false)
      }
      for (const s of ['wip', 'wait', 'done']) {
        expect(groupHasNews('watching', [answered(s)], now, shown), s).toBe(false)
        expect(replyUnreadOn(answered(s), now), s).toBe(false)
      }
    } finally { setReplyIsCard(false); setReadsNothingRead(() => false) }
  })
  it('a finished thread counts for nothing by the old marks alone: with his acts as the record its status says whether it is his', async () => {
    const { setDoneKindRead, setStatusReads } = await import('../../src/core/org/thread-groups')
    const t = { id: 'th-0a0000000003', state: 'answered', doneAt: '2026-12-14T09:05:00.000Z', messages: [] } as never
    setDoneKindRead(() => ({ counts: true, group: true }))
    try {
      expect(serverShows(t, true)).toBe(false)
      setStatusReads(() => true)
      expect(serverShows(t, true), 'listed: its status asks him').toBe(true)
      expect(serverShows(t, false)).toBe(false)
    } finally { setStatusReads(() => false); setDoneKindRead(() => ({ counts: false, group: false })) }
  })

  it('a folded group has news when it holds a card the server shows him: any in the two for him, an unread reply elsewhere', () => {
    const t = { id: 'th-garden-1' } as never
    const shown = () => true
    expect(groupHasNews('needs', [t], 0, shown)).toBe(true)
    expect(groupHasNews('read', [], 0, shown)).toBe(false)
    expect(groupHasNews('working', [t], 0, shown, () => false)).toBe(false)
    expect(groupHasNews('waiting', [t], 0, shown, () => true)).toBe(true)
    expect(groupHasNews('triage', [t], 0, shown, () => false)).toBe(false)
  })

  it('a card the server does not show him never lights a head, an unread answer on it included (the phone reads `shown`)', () => {
    const t = { id: 'th-garden-2' } as never
    const hidden = () => false
    for (const g of ['done', 'known', 'finished', 'waiting', 'needs', 'read'] as const) expect(groupHasNews(g, [t], 0, hidden, () => true), g).toBe(false)
    // The server's rule (org-threads-v1.ts `shown`): his own thread when his view lists it; one of a task below always.
    const own = { state: 'answered', messages: [] } as never
    expect(serverShows(own, true)).toBe(true)
    expect(serverShows(own, false)).toBe(false)
    expect(serverShows({ state: 'working', messages: [], owner: { task_id: 'task-below', title: 'Beds' } } as never, false)).toBe(true)
  })
})

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let folds: Folds
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.requestAnimationFrame = (f: () => void) => setTimeout(f, 0)
  g.cancelAnimationFrame = (id: number) => clearTimeout(id)
  g.IS_REACT_ACT_ENVIRONMENT = true
  // A head opened brings itself into view (OrgThreadsByState): linkedom lays nothing out.
  ;(dom as unknown as { HTMLElement: { prototype: { scrollIntoView?: () => void } } }).HTMLElement.prototype.scrollIntoView = () => undefined
})
const mount = () => { const host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) }
const unmount = async () => { if (root) { await act(async () => { root!.unmount() }); root = null } }
const reload = async () => { await unmount(); document.body.innerHTML = ''; mount() }
beforeEach(() => {
  store.clear()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }
  foldsOn = false
  mount()
})
afterEach(async () => {
  await unmount()
  document.body.innerHTML = ''
  delete (globalThis as { localStorage?: unknown }).localStorage
})

const thread = (id: string, state = 'working') => ({ id, title: `Water the ${id}`, state, updatedAt: '2026-12-01T10:00:00Z', messages: [] }) as never
/** A thread in every group but Archived, as the list draws them: what he decides and what he reads under Needs you. */
const GROUPS = drawnGroups(Object.fromEntries(THREAD_GROUPS.map((g) => [g, g === 'archived' ? [] : [thread(`${g}-1`)]])) as Record<ThreadGroup, never[]>)

/** The list as OrgThreads draws it: the groups, a stand-in Watching, Pending triage with `pending` unfiled messages. */
function List({ pending = 0 }: { pending?: number }) {
  folds = useThreadListFolds('lead-orchard', undefined, pending)
  const pendingCards: ReactNode = pending ? Array.from({ length: pending }, (_, i) => h('li', { key: i, 'data-testid': 'threads-only-pending' })) : undefined
  const triage = h(ThreadTriageGroup, { count: 1, pending: pendingCards, open: folds.triage.open, onOpen: folds.triage.set, ...(folds.foldsOn ? { inside: { pending, news: false } } : {}), children: h('li', { 'data-testid': 'org-thread' }) })
  const watching = h('section', { 'data-testid': 'org-thread-group', 'data-group': 'watching', 'data-open': String(folds.watching?.open ?? true) })
  return h(OrgThreadsByState, { groups: GROUPS, shown: folds.shown, foldsOn: folds.foldsOn, newsOf: (g: string, list: readonly never[]) => groupHasNews(g as never, list, 0, () => true, () => false), onOpen: folds.openFold, card: (t: { id: string }) => h('li', { key: t.id, 'data-testid': 'org-thread', 'data-thread-id': t.id }), name: 'Orchard', triage, watching })
}
const draw = async (pending = 0) => { await act(async () => { root!.render(h(List, { pending })) }) }
const sections = () => [...document.querySelectorAll<HTMLElement>('section[data-testid="org-thread-group"]')].map((s) => `${s.dataset.group}:${s.dataset.open}`)
const head = (g: string) => document.querySelector<HTMLButtonElement>(`section[data-group="${g}"] button[data-testid="org-thread-group-head"]`)

describe('the switch on: every group folds, Pending triage last', () => {
  it('draws Needs you open and every other group folded, in the order', async () => {
    foldsOn = true
    await draw()
    const want = FOLD_ORDER.filter((n) => n !== 'archived' && n !== 'read').map((n) => `${n}:${startsOpen(n)}`)
    expect(sections()).toEqual(want)
    // Every head folds, Needs you too.
    for (const n of FOLD_ORDER.filter((x) => x !== 'archived' && x !== 'read' && x !== 'watching')) expect(head(n), n).not.toBeNull()
    expect(document.querySelectorAll('section[data-group="working"] [data-testid="org-thread"]').length).toBe(0)
  })

  it('his fold of Needs you and his opening of Working are kept over a reload, per node', async () => {
    foldsOn = true
    await draw()
    await act(async () => { head('needs')!.click() })
    await act(async () => { head('working')!.click() })
    expect(sections().slice(0, 2)).toEqual(['needs:false', 'watching:false'])
    expect(sections()).toContain('working:true')
    await reload()
    await draw()
    expect(sections().slice(0, 2)).toEqual(['needs:false', 'watching:false'])
    expect(sections()).toContain('working:true')
    // Folded, Needs you says what it holds: its count and the dot.
    const needs = document.querySelector('section[data-group="needs"]')!
    expect(needs.querySelector('[data-testid="org-thread-group-count"]')!.textContent).toBe('2')
    expect(needs.querySelector('[data-testid="org-thread-group-unread"]')).not.toBeNull()
  })

  it('a fold he left on Needs you while the other group stood open does not hide what he has to read: it comes up open, and his next fold is kept', async () => {
    foldsOn = true
    await draw()
    await act(async () => { head('needs')!.click() })
    // As the build with two groups kept it: Needs you folded, the results open.
    const kept = [...store].filter(([, v]) => v.includes('"needs","read"'))
    expect(kept).toHaveLength(1)
    store.set(kept[0]![0], kept[0]![1].replace('"needs","read"', '"needs"'))
    await reload()
    await draw()
    expect(sections()[0]).toBe('needs:true')
    await act(async () => { head('needs')!.click() })
    await reload()
    await draw()
    expect(sections()[0]).toBe('needs:false')
    await act(async () => { head('needs')!.click() })
    await reload()
    await draw()
    expect(sections()[0]).toBe('needs:true')
  })

  it('a card brought into view opens its group for the visit only, never his kept choice', async () => {
    foldsOn = true
    await draw()
    await act(async () => { folds.openFold('waiting', true, false) })
    expect(sections()).toContain('waiting:true')
    await reload()
    await draw()
    expect(sections()).toContain('waiting:false')
  })

  it('Pending triage folded counts his unfiled messages; one he sends opens it for the visit, his choice unchanged', async () => {
    foldsOn = true
    await draw(0)
    expect(sections().at(-1)).toBe('triage:false')
    const before = new Map(store)
    await draw(1)
    expect(sections().at(-1)).toBe('triage:true')
    expect(document.querySelectorAll('section[data-group="triage"] [data-testid="threads-only-pending"]').length).toBe(1)
    expect(new Map(store)).toEqual(before)
    // He folds it: kept; the count says both the thread and his message.
    await act(async () => { head('triage')!.click() })
    expect(document.querySelector('section[data-group="triage"] [data-testid="org-thread-group-count"]')!.textContent).toBe('2')
    expect(document.querySelectorAll('[data-testid="threads-only-pending"]').length).toBe(0)
    await reload()
    await draw(0)
    expect(sections().at(-1)).toBe('triage:false')
  })
})

describe('the switch off: as before', () => {
  it('Watching, Needs you with no fold, Pending triage, then the folded groups', async () => {
    await draw()
    expect(sections()).toEqual(['watching:true', 'needs:true', 'triage:false', ...FOLDED_GROUPS.filter((g) => g !== 'archived').map((g) => `${g}:false`)])
    expect(head('needs')).toBeNull()
    expect(document.querySelector('[data-testid="org-thread-group-unread"]')).toBeNull()
    // An opened group is plain state of the visit: a reload folds it again.
    await act(async () => { head('working')!.click() })
    expect(sections()).toContain('working:true')
    await reload()
    await draw()
    expect(sections()).toContain('working:false')
  })

  it('his unfiled messages stand above Pending triage\'s fold, which a send does not open', async () => {
    await draw(1)
    expect(sections()).toContain('triage:false')
    expect(document.querySelectorAll('[data-testid="threads-only-pending"]').length).toBe(1)
    expect(document.querySelector('section[data-group="triage"] [data-testid="org-thread-group-count"]')!.textContent).toBe('1')
  })
})
