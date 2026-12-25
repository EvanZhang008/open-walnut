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
 *  - a kind of thread card draws no fold, or folds through anything but useThreadFold, or a new way
 *    folds a card by its word, or groups the cards, without asking whether its answer is on its way
 *    (inTurn, turn-groups.ts; 2026-12-11);
 *  - with threads_holding_ack in force, a card drawn in the results group or Needs you starts folded by
 *    its word (2026-12-08, the user, paraphrased: what is for him to act on is open by default), or his
 *    own fold of such a card is not kept, or it holds over new unread words that arrived after it
 *    (2026-12-08, the lead's ruling: new words are new content for him, the card opens again).
 * Mounted for real (linkedom + the web app's own React), since the drops run in effects, on the
 * real view memory over a stub localStorage, so what is stored is what a browser would keep.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { THREAD_GROUPS } from '../../src/core/org/thread-groups.js'
import { STATUS5_WORDS } from '../../src/core/org/thread-status5.js'
import type { ThreadBadge } from '../../web/src/components/org/thread-badge'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import { TRIAGE_LABEL } from '../../web/src/components/org/thread-triage'
import { CARD_STARTS, OPEN_GROUPS, cardStartsFolded, cardWord, foldGroupOf, unreadNewsOf, NEWS_MAX, type CardWord } from '../../web/src/components/org/thread-fold-default'
import { setHoldingAckRead } from '../../src/core/org/thread-view'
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

const { useAskFold, OPENED, FOLD_NEWS, NEWS_SEP } = await import('../../web/src/components/actions/AskFold')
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
    expect(cardStartsFolded(badge('read', { label: STATUS5_WORDS.read }))).toBe(false)
    expect(cardStartsFolded(badge('working', { label: TRIAGE_LABEL }))).toBe(false)
    for (const g of ['working', 'waiting', 'known', 'finished', 'done', 'archived'] as const) expect(cardStartsFolded(badge(g)), g).toBe(true)
  })

  it('a card drawn for him for an unread reply reads its work\'s word and starts folded, its choice kept under that word', () => {
    const waiting = badge('read', { label: 'Snoozed', stands: 'waiting' })
    const working = badge('read', { label: 'WIP', stands: 'working' })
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

  it('in a list that keeps a pressed card open for its stay, a card his press holds starts open; one it does not hold keeps its word', () => {
    // `held` is read by the card from its list's store (thread-fold.tsx), never handed down by the list.
    expect(cardStartsFolded(badge('working'), { stay: true }, true)).toBe(false)
    expect(cardStartsFolded(badge('working'), { stay: true }, false)).toBe(true)
    // A place that keeps no stay open: his press changes nothing of the fold's start.
    expect(cardStartsFolded(badge('working'), {}, true)).toBe(true)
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
    expect(returns.map((r) => (/stands/.test(r) ? 'stands' : /TRIAGE_LABEL/.test(r) ? 'triage' : /groupLabel\(group\)/.test(r) ? 'group' : /label: went,/.test(r) ? 'went' : `unknown: ${r}`)))
      // Merged or Moved in place of Done: it starts as its group does.
      .toEqual(['stands', 'triage', 'went', 'group'])
    expect(cardWord({ group: 'done', label: 'Merged', dot: 'is-done', went: true })).toBe('done')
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

describe('threads_holding_ack in force: where he must act, a card starts open whatever its word', () => {
  const MOMENT = '2026-12-01T00:00:00.000Z'
  afterEach(() => { setHoldingAckRead(() => undefined) })
  // Every word a card can show, as the badge that shows it, drawn in each group it can be drawn in.
  const words = (): Array<{ w: CardWord; b: ThreadBadge }> => (Object.keys(CARD_STARTS) as CardWord[]).flatMap((w) => {
    if (w === 'triage') return THREAD_GROUPS.map((g) => ({ w, b: badge(g, { label: TRIAGE_LABEL }) }))
    if (w.endsWith('-unread')) return THREAD_GROUPS.map((g) => ({ w, b: badge(g, { stands: w.replace('-unread', '') as ThreadBadge['stands'] }) }))
    return [{ w, b: badge(w as ThreadBadge['group']) }]
  })

  it('every word crossed with the group it is drawn in: open in the results group and Needs you, its word\'s default elsewhere; off, as before', () => {
    expect([...OPEN_GROUPS].sort()).toEqual(['needs', 'read'])
    const cases = words()
    expect(cases.length).toBeGreaterThan(30)
    for (const { w, b } of cases) expect(cardStartsFolded(b), `off ${w} in ${b.group}`).toBe(CARD_STARTS[w] === 'folded' && b.label !== TRIAGE_LABEL)
    setHoldingAckRead(() => MOMENT)
    for (const { w, b } of cases) {
      const want = OPEN_GROUPS.includes(b.group) ? false : CARD_STARTS[w] === 'folded' && b.label !== TRIAGE_LABEL
      expect(cardStartsFolded(b), `on ${w} in ${b.group}`).toBe(want)
    }
  })

  it('every thread shape drawn in the results group or Needs you starts open (its own badge and as a task\'s below)', () => {
    setHoldingAckRead(() => MOMENT)
    let seen = 0
    for (const { t, listed, name } of threadShapes()) {
      for (const shape of [t, { ...t, owner: { task_id: 'task-below', title: 'Trays' } }]) {
        const b = threadBadge(shape as typeof t, listed, NOW)
        if (!OPEN_GROUPS.includes(b.group)) continue
        seen++
        expect(cardStartsFolded(b), name).toBe(false)
      }
    }
    expect(seen).toBeGreaterThan(10)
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
  const t = { id: 't1', heldAsk: undefined, ask_id: undefined, messages: [] } as unknown as Parameters<typeof useThreadFold>[0]
  type TF = ReturnType<typeof useThreadFold>
  let got: TF
  const Probe = ({ b, focused, place, on = true }: { b: ThreadBadge; focused?: boolean; place?: { triage?: boolean; approval?: boolean }; on?: boolean }) => { got = useThreadFold(t, b, on, { focused, place }); return null }
  const at = async (b: ThreadBadge, more: { focused?: boolean; place?: { triage?: boolean; approval?: boolean }; on?: boolean } = {}): Promise<TF> => { await act(async () => { root!.render(h(Probe, { b, ...more })) }); return got }
  const waitingUnread = badge('read', { label: 'Snoozed', stands: 'waiting' })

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

  it('his own × folds a card the link opened while its mark still stands, and the next link opens it again', async () => {
    byStateOn = true
    await run((await at(badge('waiting'), { focused: true })).fold)
    expect((await at(badge('waiting'), { focused: true })).folded).toBe(true)
    // The mark goes: his fold holds. Another link to it opens it.
    expect((await at(badge('waiting'))).folded).toBe(true)
    expect((await at(badge('waiting'), { focused: true })).folded).toBe(false)
  })

  it('a place where the card does not fold (the top of a chat) never folds it', async () => {
    byStateOn = true
    expect((await at(badge('waiting'), { on: false })).folded).toBe(false)
  })
})

describe('threads_holding_ack in force: his fold holds for what the card showed, new words open it again', () => {
  type TF = ReturnType<typeof useThreadFold>
  let got: TF
  const T0 = '2026-12-09T09:00:00.000Z'
  const at1 = '2026-12-09T09:01:00.000Z'
  const at2 = '2026-12-09T10:01:00.000Z'
  const q = (id: string, when: string, answer?: Record<string, unknown>, readAt?: string) => ({ id, at: when, text: `ask ${id}`, via: 'chat', readsNothing: true, ...(answer ? { answer } : {}), ...(readAt ? { readAt } : {}) })
  const card = (messages: unknown[]) => ({ id: 't1', title: 'The north bed', state: 'working', createdAt: T0, updatedAt: T0, messages }) as unknown as Parameters<typeof useThreadFold>[0]
  const held = (when: string) => ({ text: 'The beds are dug; the compost comes Friday.', at: when, part: true, interim: true })
  const one = card([q('tm-a1', T0, held(at1))])
  const two = card([q('tm-a1', T0, held(at1)), q('tm-a2', '2026-12-09T10:00:00.000Z', held(at2))])
  const twoFirstRead = card([q('tm-a1', T0, held(at1), at1), q('tm-a2', '2026-12-09T10:00:00.000Z', held(at2))])
  const oneRead = card([q('tm-a1', T0, held(at1), at1)])
  // An unread answer whose words carry an OLDER time than the ones his fold covered (a turn end heard late).
  const oneAndOlder = card([q('tm-a0', '2026-12-09T08:00:00.000Z', held('2026-12-09T08:30:00.000Z')), q('tm-a1', T0, held(at1))])
  const keptOf = (t: Parameters<typeof useThreadFold>[0]) => `working||${FOLD_NEWS}${unreadNewsOf(t)}`
  const Probe = ({ t }: { t: Parameters<typeof useThreadFold>[0] }) => { got = useThreadFold(t, threadBadge(t as never, true, Date.parse('2026-12-09T12:00:00.000Z')), true); return null }
  const view = async (t: Parameters<typeof useThreadFold>[0]): Promise<TF> => { await act(async () => { root!.render(h(Probe, { t })) }); return got }
  beforeEach(async () => {
    byStateOn = true
    setHoldingAckRead(() => '2026-12-01T00:00:00.000Z')
    const { setReplyIsCard } = await import('../../src/core/org/reply-is-card-switch')
    const { setReplyTag } = await import('../../src/core/org/reply-card-switch')
    const { setOneMatter } = await import('../../src/core/org/one-matter-switch')
    const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
    setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true)
  })
  afterEach(async () => {
    setHoldingAckRead(() => undefined)
    const { setReplyIsCard } = await import('../../src/core/org/reply-is-card-switch')
    const { setReplyTag } = await import('../../src/core/org/reply-card-switch')
    const { setOneMatter } = await import('../../src/core/org/one-matter-switch')
    const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
    setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false)
  })

  it('the news his fold covers is the set of unread words on the card, one short token each, no time (unreadNewsOf)', () => {
    const toks = (t: Parameters<typeof useThreadFold>[0]) => unreadNewsOf(t).split(NEWS_SEP).filter(Boolean)
    expect(toks(one)).toHaveLength(1)
    expect(toks(two)).toHaveLength(2)
    expect(toks(two)).toEqual(expect.arrayContaining(toks(one)))
    expect(toks(twoFirstRead)).toHaveLength(1)
    expect(toks(twoFirstRead)).not.toEqual(toks(one))
    expect(unreadNewsOf(oneRead)).toBe('')
    for (const t of [one, two]) expect(unreadNewsOf(t)).not.toMatch(/:|2026/)
    // A new answer to the same message is new words: a new token.
    expect(unreadNewsOf(card([q('tm-a1', T0, held(at2))]))).not.toBe(unreadNewsOf(one))
  })

  it('the kept set is capped under 300 characters; past the cap the oldest unread words are not named, so they open the card (the safe side)', () => {
    const many = card(Array.from({ length: NEWS_MAX + 15 }, (_, i) => q(`tm-m${i}`, T0, held(new Date(Date.parse(at1) + i * 60_000).toISOString()))))
    const news = unreadNewsOf(many)
    expect(news.split(NEWS_SEP)).toHaveLength(NEWS_MAX)
    expect(keptOf(many).length).toBeLessThan(300)
  })

  it('he folds a card in the results group; new unread words arrive: it opens again, open by default', async () => {
    expect((await view(one)).folded).toBe(false)
    await run(got.fold)
    expect(kept(FOLD)).toBe(keptOf(one))
    expect((await view(one)).folded).toBe(true)
    expect(await view(two)).toMatchObject({ folded: false, byDefault: false })
    expect(kept(FOLD)).toBeUndefined()
  })

  it('unread words with an OLDER time than the ones his fold covered still open it: the fold covers a set, not a time', async () => {
    await view(one)
    await run(got.fold)
    expect((await view(one)).folded).toBe(true)
    expect(await view(oneAndOlder)).toMatchObject({ folded: false, byDefault: false })
    expect(kept(FOLD)).toBeUndefined()
  })

  it('his fold, read where the news part is not read (the switch off, another tab): still folded, the kept value not cleared', async () => {
    await view(one)
    await run(got.fold)
    const was = kept(FOLD)
    expect(was).toBe(keptOf(one))
    setHoldingAckRead(() => undefined)
    expect(await view(one)).toMatchObject({ folded: true, byDefault: false })
    expect(await view(two)).toMatchObject({ folded: true, byDefault: false })
    expect(kept(FOLD)).toBe(was)
    // The switch on again: the fold still covers what it covered.
    setHoldingAckRead(() => '2026-12-01T00:00:00.000Z')
    expect((await view(one)).folded).toBe(true)
  })

  it('he folds it, the page loads again, nothing new: still folded', async () => {
    await view(one)
    await run(got.fold)
    await reload()
    expect(await view(one)).toMatchObject({ folded: true, byDefault: false })
  })

  it('he folds it, then his own Acknowledge reads one of its boxes: still folded', async () => {
    await view(two)
    await run(got.fold)
    expect(await view(twoFirstRead)).toMatchObject({ folded: true, byDefault: false })
    // What is kept now covers what is left unread (the set shrank), so only words outside it open it.
    expect(kept(FOLD)).toBe(keptOf(twoFirstRead))
    await reload()
    expect((await view(twoFirstRead)).folded).toBe(true)
  })

  it('a fold kept by the last build (its news a time) covers what the card shows now, and is kept with the set from then on', async () => {
    keep(FOLD, `working||${FOLD_NEWS}${at1}`)
    expect(await view(two)).toMatchObject({ folded: true, byDefault: false })
    expect(kept(FOLD)).toBe(keptOf(two))
    await reload()
    expect((await view(two)).folded).toBe(true)
    expect((await view(card([...(two as unknown as { messages: unknown[] }).messages, q('tm-a3', T0, held(at1))]))).folded).toBe(false)
  })

  it('a fold kept before this change (no news with it) covers everything on the card now, until the next new words', async () => {
    keep(FOLD, 'working||')
    expect(await view(one)).toMatchObject({ folded: true, byDefault: false })
    expect(kept(FOLD)).toBe(keptOf(one))
    await reload()
    expect((await view(one)).folded).toBe(true)
    expect((await view(two)).folded).toBe(false)
  })

  it('switch off: the fold is kept as before, by its signature alone', async () => {
    setHoldingAckRead(() => undefined)
    await view(one)
    await run(got.fold)
    expect(kept(FOLD)).toBe('working||')
    expect((await view(two)).folded).toBe(true)
  })
})

describe('every kind of thread card folds through the one fold', () => {
  const ORG = 'web/src/components/org'
  const cards = fs.readdirSync(path.join(ROOT, ORG)).filter((f) => /\.tsx$/.test(f))
    .map((f) => `${ORG}/${f}`).filter((f) => /<li\b[^>]*data-testid="org-thread"/.test(read(f)))
  const web = (dir: string): string[] => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? web(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))

  it('each card kind calls useThreadFold with its badge, draws its × and its folded line', () => {
    expect(cards).toEqual(expect.arrayContaining([`${ORG}/OrgThreads.tsx`, `${ORG}/PoppedThreadCard.tsx`, `${ORG}/MergedThreadRow.tsx`, `${ORG}/thread-fold.tsx`]))
    for (const f of cards.filter((x) => !x.endsWith('/thread-fold.tsx'))) {
      const src = read(f)
      expect(src, f).toMatch(/useThreadFold\((?:t|stored), badge, /)
      // Show opens the card through the fold, keeping the focus in the card it opens (ack-stay-focus.ts pressKeepingFocus).
      expect(src, f).toMatch(/<ThreadFoldedItem t=\{(?:t|stored)\} badge=\{badge\} onShow=\{\(\) => pressKeepingFocus\(fold\.show\)\}/)
      expect(src, f).toMatch(/org-thread-close/)
    }
  })

  // 2026-12-11 (tests/web/thread-fold-turn.test.ts): a card open when its answer started being written
  // folded by its new word's default. The one fold asks whether the card's answer is on its way, and
  // nothing else folds a card by its word.
  it('the one fold asks whether the card\'s answer is on its way (inTurn), and only it reads the default', () => {
    const fold = read(`${ORG}/thread-fold.tsx`)
    // The fold holds from his message filed, running or not (2026-12-12 review F2); the head's room is the turn's, as the groups read it.
    expect(fold).toMatch(/const holding = inTurn\(t, live, true\)/)
    expect(fold).toMatch(/const running = useSessionRunning\(sid\);\n\s*const roomNow = cardStreamIn\(useExperimentalFlags\(\)\) && inTurn\(t, live, running\)/)
    // The own card keeps its live height past the swap (a Watching copy passes its own ref).
    expect(read(`${ORG}/OrgThreads.tsx`)).toMatch(/<li ref=\{copy \? copy\.setNodeRef : fold\.cardRef\}/)
    // One field of the status, so a card never draws again for every status write of a turn.
    for (const f of [`${ORG}/thread-fold.tsx`, `${ORG}/turn-groups.ts`]) expect(read(f), f).not.toMatch(/\buseSessionStatus\(/)
    // Opened by the reply to a message of his, never by the session's own writing; else held as it was drawn before (2026-12-22).
    expect(fold).toMatch(/const opens = answersHim\(t, live\) && !seen;/)
    expect(fold).toMatch(/byDefault && \(opens \|\| sticks \|\| \(holding \? !was : /)
    // The hold lives in the page's memory, never as his Show (2026-12-12 review: kept over a reload as if he had opened it).
    expect(fold).not.toMatch(/\bkept\) show\(\)/)
    // A card kind that reads its live words (useLiveFor) hands them to its fold.
    for (const f of cards.filter((x) => /\buseLiveFor\(/.test(read(x)))) expect(read(f), f).toMatch(/useThreadFold\([^;]*live: !!\w+, sid: \w+/)
    expect(web('web/src').filter((f) => /\bcardStartsFolded\(/.test(read(f))).sort()).toEqual([`${ORG}/thread-fold-default.ts`, `${ORG}/thread-fold.tsx`])
    expect(web('web/src').filter((f) => /<ThreadFoldedItem\b/.test(read(f)) && !/useThreadFold\(/.test(read(f)))).toEqual([])
    // Nor does its group hide it: the list's groups keep a card in a turn where it was drawn (turn-groups.ts),
    // with the places his stay holds kept inside them (holdStayPlaces).
    expect(read(`${ORG}/OrgThreads.tsx`)).toMatch(/const allGroups = useTurnGroups\(useMemo\(\(\) => \(byState \? (?:holdWritten\()?(?:holdStayPlaces\()?drawnGroups\(groupThreads\(/)
    // No other file groups threads (the top bar's Working count went with threads_each_question, 2026-12-19).
    // But the count of the cards that need him, which draws none: its groups are read for a number alone, where no list of the node is drawn (needsHimOfRows).
    expect(web('web/src').filter((f) => /\bgroupThreads\(/.test(read(f)) && !/\buseTurnGroups\(/.test(read(f)))).toEqual([`${ORG}/thread-needs-him.ts`])
    const count = read(`${ORG}/thread-needs-him.ts`)
    expect(count.match(/\bgroupThreads\(/g)).toHaveLength(1)
    expect(count).toMatch(/export function needsHimOfRows\(rows: readonly OrgThread\[\], now: number\): string\[\] \{(?:(?!\n\})[\s\S])*\bgroupThreads\(/)
    expect(count).toMatch(/const counted = on && drawn === undefined \? rows : null;/)
    expect(count.match(/(?<!function )\bneedsHimOfRows\(/g)).toHaveLength(1)
    expect(count).toMatch(/\(rows \? needsHimOfRows\(rows, now\)\.length : null\)/)
    expect(count.match(/\bcountAt\((?!rows:)/g)).toEqual(['countAt('])
  })

  it('no file but thread-fold.tsx keeps a thread card\'s fold', () => {
    const keepers = web('web/src').filter((f) => /useAskFold\('org-thread'/.test(read(f)))
    expect(keepers).toEqual([`${ORG}/thread-fold.tsx`])
  })

  it('the list tells each card where it is drawn (Pending triage, an approval waiting on it, a stay of his press holding it)', () => {
    expect(read(`${ORG}/OrgThreads.tsx`)).toMatch(/foldPlace=\{\{ triage: triageIds\.has\(t\.id\), approval: waiting\.has\(t\.id\), stay: true \}\}/)
    // Whether his press holds the card the card reads itself, from the store its data-ack-stay reads (tests/web/ack-stay-one-source.test.ts).
    expect(read(`${ORG}/thread-fold.tsx`)).toMatch(/useAckStaysOf\(\(m\) => m\.stays\.has\(t\.id\)\)[\s\S]*cardStartsFolded\(badge, place, pressHeld, below \?/)
  })
})
