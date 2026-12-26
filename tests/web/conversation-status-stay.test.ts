/**
 * A press never moves or resizes a card during its stay (experiment threads_conversation_status,
 * web/src/components/org/ConversationStatus.tsx useConversations), with real React on a DOM.
 *
 * Fails when a status word of a card (its head's, or any box's) comes, goes or changes between the
 * render before his press and any render while his stay on the card holds: his press is itself a
 * write, and it can file the thread's first numbered requests (a thread that drew no status words)
 * or mark its replies read. Each word is a row of the card, so one that comes or goes resizes it
 * (2026-12-18: 16 to 47 px on four browser stay walks). Fails too when the words do not follow the
 * thread once the stay ends, or once news made the card live again with only its place held (the hold
 * must be a hold, never a mask), when any part of web/src reads a
 * thread's conversations other than through that one hook, or when a card decides its Description row
 * (thread-description.ts cardDescriptionOf: a summary his press read becomes a row above the boxes,
 * on a formal thread) or the boxes behind its Load earlier (a box his press read hides there and the
 * row comes in above the box he pressed: 32 px on the leave-stay walks 1, 2 and 5) without holding them
 * the same way (useStayHeld).
 * Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_conversation_status', experimentalOn: () => false }))

const { ConversationWord, ConversationWordKept, useConversations, useHeadBadge, useHeadStatus, useStayHeld, useStayLive } = await import('../../web/src/components/org/ConversationStatus')
const { liveHeadOf } = await import('../../web/src/components/org/card-live-thread')
const { STATUS_LOOK, boxStatusOf } = await import('../../web/src/components/org/conversation-status')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { NO_STAYS, placeAfterUndo, placeOf, stayAcked, stayBoxes, stayChose } = await import('../../web/src/components/org/ack-stay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
type Thread = import('../../web/src/api/org-threads').OrgThread
type AckStays = import('../../web/src/components/org/ack-stay').AckStays
type ThreadReply = import('../../src/core/org/thread-requests').ThreadReply

const T0 = Date.parse('2026-12-18T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const reply = (name: string, min: number, kind: ThreadReply['kind'], text: string, more: Partial<ThreadReply> = {}): ThreadReply =>
  ({ name, at: iso(min), filedAt: iso(min), kind, text, from: 'answer', ...more })
const read = (min: number) => ({ acted: { at: iso(min), how: 'ack' as const } })
const thread = (messages: unknown[], more: Record<string, unknown> = {}): Thread =>
  ({ id: 'th-beans0000001', title: 'Runner beans', state: 'needs', createdAt: iso(-120), updatedAt: iso(-5), messages, ...more }) as unknown as Thread

/** One list's store of its greyed set, told a new set as the list's commit does (ack-stay-store.tsx). */
function listStore() {
  let now: AckStays = NO_STAYS
  const subs = new Set<() => void>()
  return { store: { get: () => now, subscribe: (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn) } } }, set: (m: AckStays) => { now = m; for (const fn of [...subs]) fn() } }
}

/** A card's status words as every card draws them: its head's word (useHeadBadge) and each box's (boxStatusOf), one row each. */
function Card({ t }: { t: Thread }) {
  const c = useConversations(t)
  const badge = useHeadBadge({ group: 'needs' as const, label: 'Needs you', dot: 'red' }, c)
  return h('li', { 'data-testid': 'org-thread' },
    h('span', { 'data-testid': 'head-word' }, badge.label),
    ...t.messages.map((m) => h('div', { key: m.id, 'data-box': m.id }, c ? h(ConversationWord, { ...boxStatusOf(c, { key: m.id, messages: [{ id: m.id }] })!, now: T0 }) : null)))
}

let doc: Document
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let list: ReturnType<typeof listStore>
const draw = async (t: Thread) => { await act(async () => { root!.render(h(AckStaysStoreContext.Provider, { value: list.store }, h(Card, { t }))) }) }
const setStays = async (m: AckStays) => { await act(async () => { list.set(m) }) }
/** What the card draws of its status: the head's word, then each box's word by its box (a box with none draws no row). */
const words = () => [doc.querySelector('[data-testid="head-word"]')?.textContent ?? '', ...[...doc.querySelectorAll('[data-box]')].flatMap((b) => { const w = b.querySelector('[data-testid="org-conversation-status"]'); return w ? [`${b.getAttribute('data-box')} ${w.getAttribute('data-status')}`] : [] })]

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
})
beforeEach(() => {
  list = listStore()
  const el = doc.createElement('div')
  doc.body.appendChild(el)
  root = createRoot(el as unknown as Element) as never
})
afterEach(() => { act(() => root?.unmount()); root = null; doc.body.innerHTML = '' })

// His question on the decision, and an answer he has not read: the card waits on him.
const before = [
  { id: 'tm-beans00001', at: iso(-40), text: 'How deep for the beans?', via: 'chat', answer: { text: 'Two inches.', at: iso(-30) } },
  { id: 'tm-beans00002', at: iso(-20), text: 'And the canes, how tall?', via: 'chat' },
]

describe('his press holds every status word of the card for its stay', () => {
  it('a thread with no numbered requests: his press files them; no word comes while the stay holds, they come at its end', async () => {
    const legacy = thread(before, { ask: 'Bamboo canes or hazel poles?', options: [{ id: 'o-1', label: 'Bamboo' }, { id: 'o-2', label: 'Hazel' }] })
    await draw(legacy)
    const atPress = words()
    expect(atPress, 'before his press: no request data, no box word, the list\'s head word').toEqual(['Needs you'])
    // His reply on the decision: the list greys the card (stayChose), then the server's row comes numbered.
    await setStays(stayChose(NO_STAYS, legacy, T0, 'Replied', false))
    expect(words(), 'at his press').toEqual(atPress)
    const filed = thread([
      { ...before[0], req: 1, round: 'A', replies: [reply('A1', -30, 'answer', 'Two inches.', read(1))] },
      { ...before[1], req: 2, round: 'B', replies: [] },
      { id: 'tm-beans00003', at: iso(1), text: 'Bamboo, they are cheaper.', via: 'chat', req: 3, round: 'C', replies: [] },
    ], { state: 'working', tno: 4 })
    await draw(filed)
    expect(words(), 'during the stay: the words as before his press').toEqual(atPress)
    // The stay ends: the card is drawn from its stored row, its words with it.
    await setStays(NO_STAYS)
    expect(words(), 'after the stay: the thread\'s own words').toEqual(['WIP', 'tm-beans00001 done', 'tm-beans00002 working', 'tm-beans00003 working'])
  })

  it('a numbered thread: his Acknowledge marks its answer read; no word changes while the stay holds', async () => {
    const asks = thread([
      { ...before[0], req: 1, round: 'A', replies: [reply('A1', -30, 'answer', 'Two inches.')] },
      { ...before[1], req: 2, round: 'B', replies: [reply('B1', -10, 'ask', 'Six feet or eight?', { from: 'ask', options: ['6', '8'] })] },
    ], { tno: 3 })
    await draw(asks)
    const atPress = words()
    expect(atPress).toEqual(['Needs you', 'tm-beans00001 fyi', 'tm-beans00002 needs'])
    // His Acknowledge greys the card whole (stayAcked); the server's row has the answer read and the decision taken back.
    await setStays(stayAcked(NO_STAYS, asks, T0))
    await draw(thread([
      { ...before[0], req: 1, round: 'A', replies: [reply('A1', -30, 'answer', 'Two inches.', read(1))] },
      { ...before[1], req: 2, round: 'B', replies: [reply('B1', -10, 'ask', 'Six feet or eight?', { from: 'ask', options: ['6', '8'] })] },
    ], { tno: 3, state: 'working' }))
    expect(words(), 'during the stay').toEqual(atPress)
    await setStays(NO_STAYS)
    expect(words(), 'after the stay').toEqual(['WIP', 'tm-beans00001 done', 'tm-beans00002 working'])
  })

  it('an answer that ends the grey ends the hold, though the card keeps its place: never "Needs you" for a decision set aside', async () => {
    const asks = thread([{ ...before[1], req: 1, round: 'A', replies: [reply('A1', -10, 'ask', 'Six feet or eight?', { from: 'ask', options: ['6', '8'] })] }], { tno: 2 })
    await draw(asks)
    expect(words()).toEqual(['Needs you', 'tm-beans00002 needs'])
    const greyed = stayChose(NO_STAYS, asks, T0, 'Replied', false)
    await setStays(greyed)
    // His question on the decision, answered: its decision no longer stands (thread-return.ts), the answer is news.
    const answered = thread([
      asks.messages[0],
      { id: 'tm-beans00003', at: iso(1), text: 'Why eight?', via: 'follow-up', req: 2, round: 'B', replies: [reply('B1', 2, 'answer', 'They grow past seven.')], answer: { text: 'They grow past seven.', at: iso(2) } },
    ], { tno: 3, state: 'answered', replyAt: iso(2), updatedAt: iso(2) })
    const place = { ...greyed, stays: new Map([[asks.id, placeOf(answered, greyed.stays.get(asks.id)!)]]) }
    await setStays(place)
    await draw(answered)
    expect(words(), 'live again, its place held').toEqual(['Needs you', 'tm-beans00002 working', 'tm-beans00003 fyi'])
    // After his Undo the card stands as it was before his press.
    await setStays(NO_STAYS)
    await draw(asks)
    const undone = stayAcked(NO_STAYS, asks, T0)
    await setStays(placeAfterUndo(undone, NO_STAYS, asks.id))
    await draw(answered)
    expect(words().slice(0, 2), 'after his Undo').toEqual(['Needs you', 'tm-beans00002 needs'])
  })

  it('the stay and the server\'s row in one commit still draw the words before his press', async () => {
    const asks = thread([{ ...before[0], req: 1, round: 'A', replies: [reply('A1', -30, 'answer', 'Two inches.')] }], { tno: 2, state: 'answered' })
    await draw(asks)
    const atPress = words()
    expect(atPress).toEqual(['Needs you', 'tm-beans00001 fyi'])
    await act(async () => {
      list.set(stayAcked(NO_STAYS, asks, T0))
      root!.render(h(AckStaysStoreContext.Provider, { value: list.store }, h(Card, { t: thread([{ ...before[0], req: 1, round: 'A', replies: [reply('A1', -30, 'answer', 'Two inches.', read(1))] }], { tno: 2, state: 'answered' }) })))
    })
    expect(words()).toEqual(atPress)
  })
})

describe('the head of a card with only read messages greyed (threads_keys_below off: this file\'s switches)', () => {
  const answered = [{ ...before[0], req: 1, round: 'A', replies: [{ ...reply('A1', -30, 'answer', 'Two inches.'), id: 'rp-beans00000a' }, { ...reply('A2', -25, 'answer', 'Rows a foot apart.'), id: 'rp-beans00000b' }] }]
  const NOW5 = Date.parse(iso(5))
  const served = (t: Thread): Thread => ({ ...t, status5: status5Of(t as never, NOW5) }) as unknown as Thread
  const Head = ({ t }: { t: Thread }) => h('span', { 'data-testid': 'head-word' }, useHeadStatus(t, null)?.status ?? '')
  const show = async (t: Thread) => { await act(async () => { root!.render(h(AckStaysStoreContext.Provider, { value: list.store }, h(Head, { t }))) }) }
  const word = () => doc.querySelector('[data-testid="head-word"]')?.textContent

  // 2026-12-24, thread-leave-stay.spec.ts walk 2: the box under it said Need you to decide.
  it('a decision asked since his press is said at once: the rest of the card is live', async () => {
    const t = served(thread(answered, { state: 'answered', tno: 2, reply: 'Rows a foot apart.', replyAt: iso(-25) }))
    await show(t)
    expect(word()).toBe('read')
    await setStays(stayBoxes(NO_STAYS, t, ['description'], T0, false, { description: iso(-25) }))
    expect(word(), 'another message is still his').toBe('read')
    const ask = { ...reply('A3', 4, 'ask', 'Bamboo canes or hazel poles?', { options: ['Bamboo', 'Hazel'] } as Partial<ThreadReply>), id: 'rp-beans00000c' }
    const asks = served(thread([{ ...answered[0]!, replies: [...answered[0]!.replies, ask] }], { state: 'needs', tno: 2, reply: 'Bamboo canes or hazel poles?', replyAt: iso(4), options: [{ id: 'o-1', label: 'Bamboo' }, { id: 'o-2', label: 'Hazel' }] }))
    await show(asks)
    expect(word()).toBe('decide')
  })

  it('a decision he answered keeps the word it had at his press', async () => {
    const t = served(thread(answered, { state: 'needs', tno: 2, options: [{ id: 'o-1', label: 'Bamboo' }, { id: 'o-2', label: 'Hazel' }], heldAsk: { id: 'ask-1' } }))
    await show(t)
    expect(word()).toBe('decide')
    await setStays(stayChose(NO_STAYS, t, T0, 'Replied', true, 'Bamboo'))
    await show(served(thread(answered, { state: 'working', tno: 2 })))
    expect(word()).toBe('decide')
  })
})

describe('useStayHeld: any part the switch adds, as drawn before his press', () => {
  it('a Description row that would come in at his press waits for the stay\'s end', async () => {
    const t = thread(before)
    function Row({ d }: { d: string | null }) {
      const shown = useStayHeld(t.id, d)
      return shown ? h('div', { 'data-testid': 'org-thread-description-row' }, shown) : h('span')
    }
    const rows = () => doc.querySelectorAll('[data-testid="org-thread-description-row"]').length
    const put = async (d: string | null) => { await act(async () => { root!.render(h(AckStaysStoreContext.Provider, { value: list.store }, h(Row, { d }))) }) }
    await put(null)
    expect(rows(), 'before his press').toBe(0)
    await setStays(stayAcked(NO_STAYS, t, T0))
    await put('Two inches deep, canes at six feet.')
    expect(rows(), 'during the stay').toBe(0)
    await setStays(NO_STAYS)
    expect(rows(), 'after the stay').toBe(1)
  })
})

describe('useStayLive: his reply on the decision holds the head\'s state for its stay', () => {
  it('the turn his reply starts writes words at once: the head keeps its state as at his press, Working only once the stay ends', async () => {
    const t = thread(before)
    function Head({ live }: { live: object | null }) {
      return h('span', { 'data-testid': 'head-state' }, liveHeadOf(t, useStayLive(t.id, live)).state)
    }
    const state = () => doc.querySelector('[data-testid="head-state"]')?.textContent ?? ''
    const put = async (live: object | null) => { await act(async () => { root!.render(h(AckStaysStoreContext.Provider, { value: list.store }, h(Head, { live }))) }) }
    const words = { writing: true, at: iso(1), seen: 1 }
    await put(null)
    expect(state(), 'before his press').toBe('needs')
    // Another box still waits for him: only the decision box greys (owed), the card drawn as at his reply.
    await setStays(stayChose(NO_STAYS, t, T0, 'Replied', true))
    await put(words)
    expect(state(), 'his reply\'s turn writes during the stay').toBe('needs')
    await setStays(stayChose(NO_STAYS, t, T0, 'Replied', false))
    expect(state(), 'greyed whole by his reply').toBe('needs')
    // His Acknowledge starts no turn: a live answer on such a card reads as it always did.
    await setStays(stayAcked(NO_STAYS, t, T0))
    expect(state(), 'a stay that is no reply of his').toBe('working')
    await setStays(NO_STAYS)
    expect(state(), 'after the stay: the live word').toBe('working')
  })
})

describe('a formal thread\'s Load earlier during his stay', () => {
  it('the boxes draw the row above the box he pressed only if it was there at his press (thread-card-boxes.tsx)', () => {
    const src = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/org/thread-card-boxes.tsx'), 'utf8')
    expect(src).toMatch(/const topRowAtPress = useStayHeld\(t\.id, hidden\.length > 0\)/)
    expect(src).toMatch(/const earlierRow = hidden\.length > 0 && !compact && !inPlace && \(!atTop \|\| topRowAtPress\)/)
  })
})

describe('one door to a thread\'s conversations', () => {
  it('nothing in web/src computes them but useConversations (so every card holds them for its stay)', () => {
    const web = path.resolve(__dirname, '../../web/src')
    const hits: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.(ts|tsx)$/.test(e.name) && /\bconversationsOf\(/.test(fs.readFileSync(p, 'utf8'))) hits.push(path.relative(web, p))
      }
    }
    walk(web)
    // The Time view makes the items of a whole list, not a card: its keeper holds what he looks at (ThreadTimeList.tsx useKept).
    expect(hits.sort()).toEqual(['components/org/ConversationStatus.tsx', 'components/org/conversation-status.ts', 'components/org/thread-time-model.ts'])
  })

  it('the most urgent status below a thread is picked in one place, for a row of the Tree alone: no list, count or chat card reads it', () => {
    const web = path.resolve(__dirname, '../../web/src')
    const reads: string[] = []
    const asks: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { walk(p); continue }
        if (!/\.(ts|tsx)$/.test(e.name)) continue
        const code = fs.readFileSync(p, 'utf8')
        if (/\btreeStatus\b/.test(code)) reads.push(path.relative(web, p))
        if (/\btreeBadgeOf\(/.test(code)) asks.push(path.relative(web, p))
      }
    }
    walk(web)
    expect(reads).toEqual(['components/org/conversation-status.ts'])
    expect(asks.sort()).toEqual(['components/org/conversation-status.ts', 'components/org/thread-fold.tsx'])
    expect(fs.readFileSync(path.join(web, 'components/org/thread-fold.tsx'), 'utf8')).toMatch(/const rolls = !!row &&/)
  })

  it('a word that waits on him has the room of the one his press leaves in its place, so the time after it never moves', async () => {
    const waits = (Object.keys(STATUS_LOOK) as Array<keyof typeof STATUS_LOOK>).filter((k) => STATUS_LOOK[k].tone === 'error')
    expect(waits.length).toBeGreaterThan(1)
    const room = async (status: keyof typeof STATUS_LOOK) => {
      await act(async () => { root!.render(h(AckStaysStoreContext.Provider, { value: list.store }, h(ConversationWordKept, { id: 'th-beans0000001', s: { status }, now: T0 }))) })
      return doc.querySelector('.org-thread-state-stay')?.getAttribute('data-was') ?? doc.querySelector('[data-testid="org-conversation-status"]')?.textContent
    }
    const after = STATUS_LOOK.acknowledged.word
    for (const k of waits) expect(await room(k), k).toBe(after.length > STATUS_LOOK[k].word.length ? after : STATUS_LOOK[k].word)
    expect(await room('acknowledged')).toBe(after)
  })

  it('a word that came during a stay keeps its room too: put aside, then answered, the time beside it stands (2026-12-26, 81 px)', async () => {
    const list = listStore(), t = thread([])
    const says = async (s: Parameters<typeof ConversationWordKept>[0]['s']) => {
      await act(async () => { root!.render(h(AckStaysStoreContext.Provider, { value: list.store }, h(ConversationWordKept, { id: t.id, s, now: T0 }))) })
      const el = doc.querySelector('.org-conversation-status')!
      return el.querySelector('.org-thread-state-stay')?.getAttribute('data-was') ?? el.textContent!
    }
    const asks = await says({ status: 'decide' })
    await act(async () => { list.set(stayChose(NO_STAYS, t, T0, 'Replied', true)) })
    const aside = await says({ status: 'wait', until: iso(10) } as never)
    expect(aside.length).toBeGreaterThan(asks.length)
    expect(await says({ status: 'decide' }), 'the server took the end of his Snooze away').toBe(aside)
    expect(await says(null)).toBe(aside)
    await act(async () => { list.set(NO_STAYS) })
    expect(await says({ status: 'decide' }), 'the stay over: its own').toBe(asks)
  })

  it('every card that decides its Description row holds it for his stay (useStayHeld on the same line)', () => {
    const web = path.resolve(__dirname, '../../web/src')
    const bare: string[] = []
    let sites = 0
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx$/.test(e.name)) fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
          if (!/\bcardDescriptionOf\(/.test(line) || /^\s*(\*|\/\/)/.test(line)) return
          sites += 1
          if (!/useStayHeld\(/.test(line)) bare.push(`${path.relative(web, p)}:${i + 1}`)
        })
      }
    }
    walk(web)
    expect(sites, 'the cards that decide a Description (OrgThreads.tsx, PoppedThreadCard.tsx)').toBeGreaterThanOrEqual(2)
    expect(bare).toEqual([])
  })
})
