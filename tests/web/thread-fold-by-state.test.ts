/**
 * Every thread card folds, and the quiet ones start folded (experiment threads_fold_by_state;
 * web/src/components/org/thread-fold-default.ts, thread-fold.tsx, actions/AskFold.tsx). A card
 * starts open when it needs him or is his to review; one that reads Working, Waiting, Acknowledged
 * or the rest starts as its one line, a Waiting card with a reply he has not read too. His Show or
 * fold wins and is kept for the card's signature; a fold stored by an older build keeps folding.
 *
 * Fails when:
 *  - a word threadBadge can give has no stated default (a new group, a new `stands`, a new return in
 *    threadBadge), or a word starts the wrong way;
 *  - his Show or fold is not kept, a stored old-style fold no longer folds, his Show is kept where an
 *    older client reads the fold, or a new signature keeps either choice;
 *  - a kind of thread card draws no fold, or folds through anything but useThreadFold.
 * Mounted for real (linkedom + the web app's own React), since the drops run in effects, on the
 * real view memory over a stub localStorage, so what is stored is what a browser would keep.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { FOR_INFO_LABEL, THREAD_GROUPS } from '../../src/core/org/thread-groups.js'
import type { ThreadBadge } from '../../web/src/components/org/thread-badge'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import { TRIAGE_LABEL } from '../../web/src/components/org/thread-triage'
import { CARD_STARTS, cardStartsFolded, cardWord, foldGroupOf, type CardWord } from '../../web/src/components/org/thread-fold-default'
import { NOW, threadShapes } from '../core/org/thread-shapes'

// The browser's storage, as text per key, the way view-memory keeps it.
const store = new Map<string, string>()
let byStateOn = false
vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimental: (id: string) => id === 'threads_fold_by_state' && byStateOn,
  useExperimentalFlags: () => ({}),
  // The switches thread-badge.ts reads at its import (reads-nothing, done-kind, at-work): off.
  experimentalOn: () => false,
}))

const { useAskFold, OPENED } = await import('../../web/src/components/actions/AskFold')
const { viewKey } = await import('../../web/src/utils/view-memory')
const { useThreadFold } = await import('../../web/src/components/org/thread-fold')

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8')

const badge = (group: ThreadBadge['group'], extra: Partial<ThreadBadge> = {}): ThreadBadge => ({ group, label: group, dot: '', ...extra })

describe('each word a card shows starts open or folded', () => {
  it('Needs you, the review group and Pending triage start open; the quiet words start folded', () => {
    const open: CardWord[] = ['needs', 'read', 'triage']
    for (const [w, start] of Object.entries(CARD_STARTS)) expect(start, w).toBe(open.includes(w as CardWord) ? 'open' : 'folded')
    expect(cardStartsFolded(badge('needs'))).toBe(false)
    expect(cardStartsFolded(badge('read', { label: FOR_INFO_LABEL }))).toBe(false)
    expect(cardStartsFolded(badge('working', { label: TRIAGE_LABEL }))).toBe(false)
    for (const g of ['working', 'waiting', 'known', 'finished', 'done', 'archived'] as const) expect(cardStartsFolded(badge(g)), g).toBe(true)
  })

  it('a card drawn for him for an unread reply reads its work\'s word and starts folded, its choice kept under that word', () => {
    const waiting = badge('read', { label: 'Waiting', stands: 'waiting' })
    const working = badge('read', { label: 'Working', stands: 'working' })
    expect(cardWord(waiting)).toBe('waiting-unread')
    expect(cardWord(working)).toBe('working-unread')
    expect(cardStartsFolded(waiting)).toBe(true)
    expect(cardStartsFolded(working)).toBe(true)
    // News on a Waiting card keeps his choice: the same group as the Waiting card it was.
    expect(foldGroupOf(waiting)).toBe(foldGroupOf(badge('waiting')))
    // Its result in: the review group's default applies.
    expect(foldGroupOf(badge('read'))).toBe('read')
  })

  it('a card in Pending triage or with an approval waiting on it starts open whatever its word', () => {
    expect(cardStartsFolded(badge('known'), { triage: true })).toBe(false)
    expect(cardStartsFolded(badge('waiting'), { approval: true })).toBe(false)
    expect(cardStartsFolded(badge('waiting'), {})).toBe(true)
  })

  it('every word threadBadge can give has a stated default (guard)', () => {
    // Every group, and every group a card drawn for him keeps (StandsGroup), read from the source.
    for (const g of THREAD_GROUPS) expect(CARD_STARTS[g], g).toMatch(/^(open|folded)$/)
    const groups = read('src/core/org/thread-groups.ts')
    const stands = /export type StandsGroup = ([^;]+);/.exec(groups)![1].split('|').map((x) => x.trim().replace(/'/g, ''))
    expect(stands.length).toBeGreaterThan(0)
    for (const s of stands) expect(CARD_STARTS[`${s}-unread` as CardWord], s).toMatch(/^(open|folded)$/)
    // threadBadge's returns, one per kind of word: a new one must be added to cardWord and CARD_STARTS.
    const src = read('web/src/components/org/thread-badge.ts')
    const body = src.slice(src.indexOf('export function threadBadge('))
    const returns = [...body.slice(0, body.indexOf('\n}\n')).matchAll(/return \{([^}]*)\}/g)].map((m) => m[1])
    expect(returns.map((r) => (/stands/.test(r) ? 'stands' : /TRIAGE_LABEL/.test(r) ? 'triage' : /FOR_INFO_LABEL/.test(r) ? 'for-info' : /groupLabel\(group\)/.test(r) ? 'group' : `unknown: ${r}`)))
      .toEqual(['stands', 'triage', 'for-info', 'group'])
    // No other word: every CARD_STARTS key is a group, a `-unread` of a stands group, or triage.
    expect(Object.keys(CARD_STARTS).sort()).toEqual([...THREAD_GROUPS, ...stands.map((s) => `${s}-unread`), 'triage'].sort())
  })

  it('every thread shape\'s badge, its own and as a task\'s below, has a word with a default', () => {
    const all = threadShapes()
    expect(all.length).toBeGreaterThan(100)
    for (const { t, listed, name } of all) {
      for (const shape of [t, { ...t, owner: { task_id: 'task-below', title: 'Trays' } }]) {
        const b = threadBadge(shape as typeof t, listed, NOW)
        expect(CARD_STARTS[cardWord(b)], name).toMatch(/^(open|folded)$/)
      }
    }
  })
})

type Fold = ReturnType<typeof useAskFold>
let last: Fold
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
const run = async (f: () => void) => { await act(async () => { f() }) }

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
})
const mount = () => {
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
}
const unmount = async () => { if (root) { await act(async () => { root!.unmount() }); root = null } }
beforeEach(() => {
  store.clear()
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }
  byStateOn = false
  mount()
})
afterEach(async () => {
  await unmount()
  document.body.innerHTML = ''
  delete (globalThis as { localStorage?: unknown }).localStorage
})
/** The page loaded again (or another client's write read afresh): nothing of it is on screen. */
const reload = async () => { await unmount(); mount() }

const FOLD = viewKey('ask-fold', 'org-thread')
const OPEN = viewKey('ask-fold', `org-thread${OPENED}`)
/** What `key` stores for thread t1, undefined when it holds no pair for it. */
const kept = (key: string): unknown => (JSON.parse(store.get(key) ?? '[]') as Array<[string, unknown]>).find(([id]) => id === 't1')?.[1]
const keep = (key: string, v: string) => store.set(key, JSON.stringify([['t1', v]]))

describe('useAskFold with a default', () => {
  const Probe = ({ sig, starts }: { sig: string; starts?: boolean }) => { last = useAskFold('org-thread', 't1', sig, undefined, starts); return null }
  const at = async (sig: string, starts?: boolean): Promise<Fold> => { await act(async () => { root!.render(h(Probe, { sig, starts })) }); return last }

  it('a card that starts folded is folded with nothing stored; Show opens it and is kept for its signature', async () => {
    const f = await at('waiting||', true)
    expect(f).toMatchObject({ folded: true, byDefault: true })
    expect(store.size).toBe(0)
    await run(f.show)
    expect(kept(OPEN)).toBe('waiting||')
    // The fold's own value keeps its one meaning, and his Show writes nothing there.
    expect(store.has(FOLD)).toBe(false)
    expect((await at('waiting||', true)).folded).toBe(false)
  })

  it('his × on a card that starts open folds it, kept; on one he opened, it folds and his Show is dropped', async () => {
    await run((await at('needs||', false)).fold)
    expect(kept(FOLD)).toBe('needs||')
    expect(await at('needs||', false)).toMatchObject({ folded: true, byDefault: false })
    await run((await at('waiting||', true)).show)
    expect(kept(FOLD)).toBeUndefined()
    await run((await at('waiting||', true)).fold)
    expect(kept(FOLD)).toBe('waiting||')
    expect(kept(OPEN)).toBeUndefined()
    expect(await at('waiting||', true)).toMatchObject({ folded: true, byDefault: false })
  })

  it('a fold stored by an older build still folds, with the rule on or off', async () => {
    keep(FOLD, 'needs||')
    expect(await at('needs||', false)).toMatchObject({ folded: true, byDefault: false })
    expect((await at('needs||')).folded).toBe(true)
  })

  it('a new signature drops his choice either way, and the new word\'s default applies', async () => {
    await run((await at('waiting||', true)).show)
    // It comes to need him: open by its default, his Show for Waiting dropped.
    expect((await at('needs|ask-1|', false)).folded).toBe(false)
    expect(kept(OPEN)).toBeUndefined()
    // Back in Waiting: folded again.
    expect((await at('waiting||', true)).folded).toBe(true)
    await run((await at('needs|ask-1|', false)).fold)
    expect((await at('waiting||', true))).toMatchObject({ folded: true, byDefault: true })
    expect(kept(FOLD)).toBeUndefined()
  })

  it('with no default (every other place, the rule off) it never reads or writes the opened choice', async () => {
    // A Show the new build kept: the rule off, it opens nothing and is left alone.
    keep(OPEN, 'waiting||')
    keep(FOLD, 'waiting||')
    expect(await at('waiting||')).toMatchObject({ folded: true, byDefault: false })
    await run(last.show)
    expect((await at('waiting||')).folded).toBe(false)
    await run((await at('waiting||')).fold)
    expect((await at('waiting||')).folded).toBe(true)
    expect(store.get(OPEN)).toBe(JSON.stringify([['t1', 'waiting||']]))
  })

  it('an opened choice an older client cannot see leaves its fold alone: the older client\'s value is only the fold', async () => {
    // His Show on the new build, then the older client's × on the same card (it writes the fold only).
    await run((await at('waiting||', true)).show)
    await reload()
    keep(FOLD, 'waiting||')
    expect(await at('waiting||', true)).toMatchObject({ folded: true, byDefault: false })
  })
})

describe('useThreadFold', () => {
  const t = { id: 't1', heldAsk: undefined, ask_id: undefined } as unknown as Parameters<typeof useThreadFold>[0]
  type TF = ReturnType<typeof useThreadFold>
  let got: TF
  const Probe = ({ b, focused, place, on = true }: { b: ThreadBadge; focused?: boolean; place?: { triage?: boolean; approval?: boolean }; on?: boolean }) => { got = useThreadFold(t, b, on, { focused, place }); return null }
  const at = async (b: ThreadBadge, more: { focused?: boolean; place?: { triage?: boolean; approval?: boolean }; on?: boolean } = {}): Promise<TF> => { await act(async () => { root!.render(h(Probe, { b, ...more })) }); return got }
  const waitingUnread = badge('read', { label: 'Waiting', stands: 'waiting' })

  it('off: every card starts open and the signature is its group, as before', async () => {
    expect((await at(waitingUnread)).folded).toBe(false)
    await run(got.fold)
    expect(kept(FOLD)).toBe('read||')
    expect(store.has(OPEN)).toBe(false)
  })

  it('on: a Waiting card with an unread reply starts folded; a Needs you and a review card start open', async () => {
    byStateOn = true
    expect(await at(waitingUnread)).toMatchObject({ folded: true, byDefault: true, byState: true })
    expect((await at(badge('needs'))).folded).toBe(false)
    expect((await at(badge('read'))).folded).toBe(false)
    expect((await at(badge('waiting'), { place: { approval: true } })).folded).toBe(false)
  })

  it('on: news on a Waiting card keeps his choice; a card that comes to need him opens, and one back in Waiting folds', async () => {
    byStateOn = true
    await run((await at(badge('waiting'))).show)
    expect(kept(OPEN)).toBe('waiting||')
    // A reply he has not read arrives: still the Waiting word, still open.
    expect((await at(waitingUnread)).folded).toBe(false)
    // It needs him: open by itself; then back to Waiting: folded.
    expect((await at(badge('needs'))).folded).toBe(false)
    expect((await at(badge('waiting'))).folded).toBe(true)
  })

  it('on: a card opened from a chat\'s thread link opens, and stays open', async () => {
    byStateOn = true
    expect((await at(badge('waiting'), { focused: true })).folded).toBe(false)
    expect(kept(OPEN)).toBe('waiting||')
    expect((await at(badge('waiting'))).folded).toBe(false)
  })

  it('a place where the card does not fold (the top of a chat) never folds it', async () => {
    byStateOn = true
    expect((await at(badge('waiting'), { on: false })).folded).toBe(false)
  })
})

describe('every kind of thread card folds through the one fold', () => {
  const ORG = 'web/src/components/org'
  const cards = fs.readdirSync(path.join(ROOT, ORG)).filter((f) => /\.tsx$/.test(f))
    .map((f) => `${ORG}/${f}`).filter((f) => /<li\b[^>]*data-testid="org-thread"/.test(read(f)))

  it('each card kind calls useThreadFold with its badge, draws its × and its folded line', () => {
    expect(cards).toEqual(expect.arrayContaining([`${ORG}/OrgThreads.tsx`, `${ORG}/PoppedThreadCard.tsx`, `${ORG}/MergedThreadRow.tsx`, `${ORG}/thread-fold.tsx`]))
    for (const f of cards.filter((x) => !x.endsWith('/thread-fold.tsx'))) {
      const src = read(f)
      expect(src, f).toMatch(/useThreadFold\(t, badge, /)
      expect(src, f).toMatch(/<ThreadFoldedItem t=\{t\} badge=\{badge\} onShow=\{fold\.show\}/)
      expect(src, f).toMatch(/org-thread-close/)
    }
  })

  it('no file but thread-fold.tsx keeps a thread card\'s fold', () => {
    const web = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
      .flatMap((e) => (e.isDirectory() ? web(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
    const keepers = web('web/src').filter((f) => /useAskFold\('org-thread'/.test(read(f)))
    expect(keepers).toEqual([`${ORG}/thread-fold.tsx`])
  })

  it('the list tells each card where it is drawn (Pending triage, an approval waiting on it)', () => {
    expect(read(`${ORG}/OrgThreads.tsx`)).toMatch(/foldPlace=\{\{ triage: triageIds\.has\(t\.id\), approval: waiting\.has\(t\.id\) \}\}/)
  })
})
