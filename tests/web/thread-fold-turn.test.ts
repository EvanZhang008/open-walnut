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
 *  - a card its word folded stays one line while the reply to a message of his is written on it, or
 *    folds under him at its end rather than at his press on it or its word's next change;
 *  - a folded card opens for its session's own writing, no message of his waiting on it;
 *  - his own fold in the turn or before it does not hold, or words of his waiting in a held card fold with it;
 *  - with no turn, a word change no longer brings the default back (today's rule);
 *  - a card in a turn leaves the group it was drawn in (his filed follow-up made it Working, a
 *    folded group: it left his sight for the whole write), or one not in a turn is held (keepTurnGroups);
 *  - an open card folds at the swap when the answer ends in a word that starts folded (Waiting with an
 *    unread reply, Acknowledged, Done), or the hold hangs on whether his message filed or "running"
 *    came first (2026-12-12 review F1, F2), or is kept over a reload as if it were his Show;
 *  - the head's latest line's room goes at the swap rather than at his next input in a list or the
 *    node's next change of the card, or a card's group is let go of by itself after its turn
 *    (useTurnGroups); or either is let go at a press's start (before its click lands), by an input
 *    inside that card, or by his own Acknowledge; or a card keeps the room when its words went with no
 *    stored write (an error, his stop); or a card the node closes after answering waits for his input
 *    to leave its old group; or a place that draws the thread folded ends another place's hold
 *    (2026-12-12 review 2: findings 1 to 4);
 *  - inTurn misreads a card: its live words, or his message waiting while the session runs a turn, is
 *    a turn; his message waiting with no turn running (his Follow up keeps its Replied stay and
 *    leaves, task-threads-groups.spec.ts), a letter, an answered message or a closed card is not.
 * Mounted for real (linkedom + the web app's own React) over a stub localStorage.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { ThreadBadge } from '../../web/src/components/org/thread-badge'
import { NO_STAYS, type AckStays } from '../../web/src/components/org/ack-stay'
import { inTurn, keptMarkOf, keptStep } from '../../web/src/components/org/thread-fold-default'

const store = new Map<string, string>()
/** The page's switches: threads_card_stream in force for the room's cases (cardStreamIn reads them). */
const STREAM_ON = { threads_kept_by_walnut: true, threads_reply_tag: true, threads_one_matter: true, threads_reply_is_card: true, threads_card_stream: true }
const page = vi.hoisted(() => ({ flags: {} as Record<string, boolean>, running: false }))
/** The page's frames, run by hand: what lets go "the frame after" a press runs only at flush(). */
const frames: Array<() => void> = []
const flush = () => { for (const f of frames.splice(0)) f() }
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
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { OPENED } = await import('../../web/src/components/actions/AskFold')
const { viewKey } = await import('../../web/src/utils/view-memory')
const { drawnAt, keepTurnGroups, useTurnGroups } = await import('../../web/src/components/org/turn-groups')
const { CardStreamContext, LiveStore } = await import('../../web/src/components/org/card-stream')
const { NONE } = await import('../../web/src/components/org/card-stream-model')
/** The live store the fold's cards read (none by default): the room's cases draw a real swap through it. */
let fctx: { sid?: string; store?: InstanceType<typeof LiveStore> } = {}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = (f: () => void) => frames.push(f)
  g.cancelAnimationFrame = (n: number) => { if (n > 0) frames[n - 1] = () => {} }
})
beforeEach(() => {
  inList = true
  stay = NO_STAYS
  store.clear()
  forgetTurnHolds()
  page.flags = {}
  page.running = false
  frames.length = 0
  fctx = {}
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    // The words he wrote for a question are found by listing the keys (utils/drafts.ts draftKeysWith).
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() { return store.size },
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
/** The turn's lines stored before its answer (2026-12-18): answered with a latest line, his message not yet answered (a later Threads read files that). */
const linesFirst = { ...asked, state: 'answered', latest: 'Tied at the top.', latest_at: '2026-12-11T09:02:00.000Z', updatedAt: '2026-12-11T09:02:00.000Z' } as unknown as Thread
/** Then the answer filed under his message on a later read, the lines as they were. */
const filedAfter = { ...answered, latest: 'Tied at the top.', latest_at: '2026-12-11T09:02:00.000Z', updatedAt: '2026-12-11T09:02:10.000Z' } as unknown as Thread
/** The node's next change of the card: a new latest line. */
const nodeNews = { ...filedAfter, latest: 'Canes tied, peas next.', latest_at: '2026-12-11T09:04:00.000Z', updatedAt: '2026-12-11T09:04:00.000Z' } as unknown as Thread
type TF = ReturnType<typeof useThreadFold>
let got: TF
/** `latest`: the stored card's head draws a latest line of its own (OrgThreads hands it on); the room's cases model one that does. */
/** Whether the probe's card is drawn in a Threads list (OrgThreads passes `inList` there): every case but G1's. */
let inList = true
/** The cards his press holds in their list's stay. */
let stay: AckStays = NO_STAYS
const Probe = ({ b, turn, th, latest }: { b: ThreadBadge; turn: boolean; th: Thread; latest: boolean }) => { got = useThreadFold(th, b, true, { live: turn, sid: 's1', latest, inList, place: { stay: true } }); return null }
const at = async (b: ThreadBadge, turn: boolean, th: Thread = card, latest = true): Promise<TF> => { await act(async () => { root!.render(h(AckStaysStoreContext.Provider, { value: { get: () => stay, subscribe: () => () => {} } }, h(CardStreamContext.Provider, { value: fctx }, h(Probe, { b, turn, th, latest })))) }); return got }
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

  // 2026-12-22: the session opens the card for his chat itself, Working from the start, so the answer to
  // the question he just asked was one line reading "Writing" until it ended.
  it('folded by its word, or first drawn then: the reply to his message opens it, and its end never folds it', async () => {
    for (const first of [false, true]) {
      if (!first) expect(await at(WORKING, false, asked)).toMatchObject({ folded: true, byDefault: true })
      expect((await at(WORKING, true, asked)).folded, `first drawn with its words: ${first}`).toBe(false)
      expect(openedKept(), 'never stored as a Show of his').toBeUndefined()
      // The turn's lines first, its answer on a later read.
      for (const [b, th] of [[badge('waiting'), linesFirst], [ENDS.waiting, answered], [ENDS.waiting, answered]] as const) expect((await at(b, false, th)).folded).toBe(false)
      expect((await at(ENDS.done, false, answered)).folded, 'its word changed again').toBe(true)
      await reload()
    }
  })

  it('a session\'s own writing on a folded card, nothing of his waiting, leaves it one line', async () => {
    for (const th of [card, { ...answered, state: 'working' } as Thread, { ...asked, messages: [{ ...asked.messages[0], via: 'letter' }] } as unknown as Thread]) {
      expect((await at(WORKING, false, th)).folded).toBe(true)
      for (const live of [true, true, false, true, false]) expect((await at(WORKING, live, th)).folded).toBe(true)
      await reload()
    }
  })

  it('opened by the reply, it folds once his press has read it and its stay ends', async () => {
    stay = NO_STAYS
    expect((await at(WORKING, true, asked)).folded).toBe(false)
    expect((await at(ENDS.waiting, false, answered)).folded).toBe(false)
    stay = { ...NO_STAYS, stays: new Map([['t1', {}]]) } as unknown as AckStays
    expect((await at(badge('waiting'), false, answered)).folded, 'never under his press').toBe(false)
    stay = NO_STAYS
    expect((await at(badge('waiting'), false, answered)).folded).toBe(true)
  })

  it('words of his waiting in its field keep it open when its word changes again', async () => {
    for (const key of ['draft:thread-follow:t1', 'draft:thread-follow:t1:decision']) {
      expect((await at(WORKING, true, asked)).folded).toBe(false)
      expect((await at(ENDS.waiting, false, answered)).folded).toBe(false)
      store.set(key, 'And the peas?')
      for (const b of [ENDS.done, ENDS.done]) expect((await at(b, false, answered)).folded, key).toBe(false)
      store.delete(key)
      await reload()
    }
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

  it('his own fold before the turn stays through it and its end', async () => {
    expect((await at(WORKING, false, asked)).folded).toBe(true)
    await run(got.show)
    await run(got.fold)
    expect((await at(WORKING, true, asked)).folded).toBe(true)
    expect((await at(WORKING, false, asked)).folded).toBe(true)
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

/** The turn's live words of card t1 in a real store: being written, then done (their end line came). */
const liveWords = () => {
  const store = new LiveStore()
  store.begin(Date.parse('2026-12-11T09:01:30.000Z'))
  fctx = { sid: 's1', store }
  return {
    writing: () => run(() => store.put(new Map([['t1', { thread: 't1', words: 'Tied at', writing: true }]]))),
    done: () => run(() => store.put(new Map([['t1', { thread: 't1', words: 'Tied at the top.', writing: false }]]))),
    gone: () => run(() => store.put(NONE)),
  }
}
/** A Threads list with cards t1 (the held one, a button in it) and t2: returns each card's button. */
const listOf = () => {
  const l = document.createElement('div'); l.setAttribute('data-testid', 'org-threads')
  const cardEl = (id: string) => { const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread'); li.setAttribute('data-thread-id', id); const b = document.createElement('button'); li.appendChild(b); l.appendChild(li); return b }
  const own = cardEl('t1'), other = cardEl('t2')
  document.body.appendChild(l)
  return { own, other, list: l }
}
const fire = (el: Element, type: string) => run(() => { const W = el.ownerDocument.defaultView as unknown as { Event: typeof Event }; el.dispatchEvent(new W.Event(type, { bubbles: true })) })
/** His press: its start, its end, then the frame after it. */
const pressOn = async (el: Element) => { await fire(el, 'pointerdown'); await fire(el, 'pointerup'); await run(flush) }
/** The swap: the stored answer, with no latest line of its own, takes the live words' place. */
const swapped = async () => {
  const w = liveWords()
  await at(READ, false)
  await w.writing()
  expect((await at(WORKING, true, asked)).room).toBe(true)
  await w.done()
  expect((await at(WORKING, false, answered)).room).toBe(true)
  return w
}

describe('the head\'s latest line keeps its room past the turn, until his next input', () => {
  it('kept through the swap, let go by his wheel in a Threads list, never by input outside one', async () => {
    page.flags = STREAM_ON
    await swapped()
    expect((await at(WORKING, false, answered)).room).toBe(true)
    // A press outside every Threads list is not his reading of it.
    const out = document.createElement('p')
    document.body.appendChild(out)
    await pressOn(out)
    expect((await at(WORKING, false, answered)).room).toBe(true)
    await fire(listOf().list, 'wheel')
    expect((await at(WORKING, false, answered)).room).toBe(false)
  })

  it('a press lets go at its end and the frame after, never at its start (finding 1)', async () => {
    page.flags = STREAM_ON
    await swapped()
    const { other } = listOf()
    await fire(other, 'pointerdown')
    expect((await at(WORKING, false, answered)).room).toBe(true)
    await fire(other, 'pointerup')
    // The click lands in this task: nothing moved yet.
    expect((await at(WORKING, false, answered)).room).toBe(true)
    await run(flush)
    expect((await at(WORKING, false, answered)).room).toBe(false)
  })

  it('a key lets go when it comes up, never as it goes down', async () => {
    page.flags = STREAM_ON
    await swapped()
    const { other } = listOf()
    await fire(other, 'keydown')
    expect((await at(WORKING, false, answered)).room).toBe(true)
    await fire(other, 'keyup')
    expect((await at(WORKING, false, answered)).room).toBe(false)
  })

  it('an input inside the held card lets nothing of it go; one in another card does (decision 2)', async () => {
    page.flags = STREAM_ON
    await swapped()
    const { own, other } = listOf()
    await pressOn(own)
    await fire(own, 'keydown')
    await fire(own, 'keyup')
    await fire(own, 'wheel')
    expect((await at(WORKING, false, answered)).room).toBe(true)
    await pressOn(other)
    expect((await at(WORKING, false, answered)).room).toBe(false)
  })

  it('his own Acknowledge keeps the room; the node\'s next change lets it go (decision 3)', async () => {
    page.flags = STREAM_ON
    await swapped()
    // His press writes the card: its answer read, his close, a later updatedAt. Not the node's change.
    const read = { ...answered, messages: answered.messages.map((m) => ({ ...m, readAt: '2026-12-11T09:03:00.000Z' })), closed: { how: 'acked', at: '2026-12-11T09:03:00.000Z', by: 'human' }, updatedAt: '2026-12-11T09:03:00.000Z' } as unknown as Thread
    expect((await at(WORKING, false, read)).room).toBe(true)
    // The node writes a new latest line on it.
    const news = { ...answered, latest: 'Canes tied, peas next.', latest_at: '2026-12-11T09:04:00.000Z', updatedAt: '2026-12-11T09:04:00.000Z' } as unknown as Thread
    expect((await at(WORKING, false, news)).room).toBe(false)
  })

  it('the turn\'s lines stored before its answer: the answer filed on a later read keeps the room, the node\'s next change lets it go (2026-12-18)', async () => {
    page.flags = STREAM_ON
    const w = liveWords()
    await at(READ, false)
    await w.writing()
    expect((await at(WORKING, true, asked)).room).toBe(true)
    await w.done()
    // The live words stand while his message has no answer (card-stream-model.ts storedTookOver).
    expect((await at(WORKING, true, linesFirst)).room).toBe(true)
    expect((await at(WORKING, false, filedAfter)).room).toBe(true)
    expect((await at(WORKING, false, filedAfter)).room).toBe(true)
    expect((await at(WORKING, false, nodeNews)).room).toBe(false)
  })

  it('a turn whose words go with no stored write (an error, his stop) keeps no room (decision 4)', async () => {
    page.flags = STREAM_ON
    const w = liveWords()
    await at(READ, false)
    await w.writing()
    expect((await at(WORKING, true, asked)).room).toBe(true)
    // The error: the words go at once, the stored card is still the Working one.
    await w.gone()
    expect((await at(WORKING, false, asked)).room).toBe(false)
    expect((await at(WORKING, false, asked)).room).toBe(false)
  })

  it('words done whose answer is not stored yet keep the room only while they stand', async () => {
    page.flags = STREAM_ON
    const w = liveWords()
    await at(READ, false)
    await w.writing()
    await at(WORKING, true, asked)
    await w.done()
    // Still the live card (no stored answer yet): its words stand.
    expect((await at(WORKING, true, asked)).room).toBe(true)
    // END_WAIT_MS later they are dropped, nothing stored.
    await w.gone()
    expect((await at(WORKING, false, asked)).room).toBe(false)
  })

  it('his message waiting with no turn running keeps no room (the room is the turn\'s, as the groups read it)', async () => {
    page.flags = STREAM_ON
    await at(READ, false)
    expect((await at(WORKING, false, asked)).room).toBe(false)
  })
})

describe('the room keeps a latest line the head drew before the turn, and only that', () => {
  it('a head with no latest line of its own gains none at his press, in the turn or past it (2026-12-12: 21 px above the decision box he typed in)', async () => {
    page.flags = STREAM_ON
    const w = liveWords()
    await at(READ, false, card, false)
    // His message filed while the session runs: the turn, before any word of it.
    page.running = true
    expect((await at(WORKING, false, asked, false)).room).toBe(false)
    await w.writing()
    expect((await at(WORKING, true, asked, false)).room).toBe(false)
    await w.done()
    page.running = false
    expect((await at(WORKING, false, answered, false)).room).toBe(false)
  })

  it('a head that drew one keeps its room through the turn, also when the stored answer ends with none', async () => {
    page.flags = STREAM_ON
    const w = liveWords()
    await at(READ, false, card, true)
    await w.writing()
    expect((await at(WORKING, true, asked, true)).room).toBe(true)
    await w.done()
    // The end line wrote no latest line: the room the head had is kept, so the head moves nothing.
    expect((await at(WORKING, false, answered, false)).room).toBe(true)
  })
})

/** The stored answer writes a latest line of its own (the decision spec's answer does). */
const answeredLine = { ...answered, latest: 'A hard frost is likely on Friday night', latest_at: '2026-12-11T09:02:00.000Z' } as unknown as Thread
/** His second message on the same card, filed while the room is still kept: the stored latest line stays on it. */
const askedAgain = { ...answeredLine, state: 'working', messages: [...(answeredLine as unknown as { messages: unknown[] }).messages, { id: 'tm-2', text: 'Shall I fleece the beans?', at: '2026-12-11T09:05:00.000Z' }], updatedAt: '2026-12-11T09:05:00.000Z' } as unknown as Thread
const answeredAgain = { ...askedAgain, state: 'answered', messages: (askedAgain as unknown as { messages: Array<Record<string, unknown>> }).messages.map((m) => (m.id === 'tm-2' ? { ...m, answer: { text: 'Yes, fleece them.', at: '2026-12-11T09:06:00.000Z' } } : m)), updatedAt: '2026-12-11T09:06:00.000Z' } as unknown as Thread
/**
 * The head's latest row as OrgThreads draws it (`headLatest && !latestHeld ? line : room && room`):
 * 1 when a line or its room is drawn, 0 when neither. `line`: the head has a latest line of its own
 * then (the live head draws none in the turn, card-live-thread.ts liveHeadOf).
 */
const rows = (f: TF, line: boolean): number => ((line && !f.latestHeld) || f.room ? 1 : 0)

describe('the head\'s latest line is drawn, or not, as it was when the turn began, while the card is kept', () => {
  it('a head with none: no row at his press, none at the swap though the answer brings a line, the line drawn at the release (review F2)', async () => {
    page.flags = STREAM_ON
    const w = liveWords()
    expect(rows(await at(READ, false, card, false), false)).toBe(0)
    page.running = true
    expect(rows(await at(WORKING, false, asked, false), false)).toBe(0)
    await w.writing()
    expect(rows(await at(WORKING, true, asked, false), false)).toBe(0)
    await w.done()
    page.running = false
    // The swap: the stored answer brings a latest line; it is held undrawn, so the head moves nothing.
    expect(rows(await at(READ, false, answeredLine, true), true)).toBe(0)
    expect(rows(await at(READ, false, answeredLine, true), true)).toBe(0)
    // His next input in a Threads list outside the card: the line is drawn then.
    await fire(listOf().list, 'wheel')
    const f = await at(READ, false, answeredLine, true)
    expect(f.latestHeld).toBe(false)
    expect(rows(f, true)).toBe(1)
  })

  it('a head with one: its room in the turn, the stored line in its place at the swap (unchanged)', async () => {
    page.flags = STREAM_ON
    const w = liveWords()
    expect(rows(await at(READ, false, card, true), true)).toBe(1)
    await w.writing()
    expect(rows(await at(WORKING, true, asked, true), false)).toBe(1)
    await w.done()
    expect(rows(await at(READ, false, answeredLine, true), true)).toBe(1)
    await fire(listOf().list, 'wheel')
    expect(rows(await at(READ, false, answeredLine, true), true)).toBe(1)
  })

  for (const before of [false, true]) {
    it(`a second turn while the card is kept reads what the head draws then (${before ? 'a line' : 'none'} before the first): it moves nothing (review F1)`, async () => {
      page.flags = STREAM_ON
      const w = liveWords()
      await at(READ, false, card, before)
      await w.writing()
      await at(WORKING, true, asked, before)
      await w.done()
      const drawn = rows(await at(READ, false, answeredLine, true), true)
      // His reply in the same card: his message and "running" in one render, so the room is never let go between the turns.
      // Its words not live yet, the head draws askedAgain's stored line (liveHeadOf), held or not (review G4).
      const w2 = liveWords()
      page.running = true
      expect(rows(await at(WORKING, false, askedAgain, true), true)).toBe(drawn)
      await w2.writing()
      expect(rows(await at(WORKING, true, askedAgain, true), false)).toBe(drawn)
      await w2.done()
      page.running = false
      expect(rows(await at(READ, false, answeredAgain, true), true)).toBe(drawn)
      await fire(listOf().list, 'wheel')
      expect(rows(await at(READ, false, answeredAgain, true), true)).toBe(1)
    })
  }

  it('a card outside a Threads list (the compact card above a chat) holds no line: drawn at each swap, over two turns in a row with no input of his (review G1)', async () => {
    inList = false
    page.flags = STREAM_ON
    const w = liveWords()
    expect(rows(await at(READ, false, card, false), false)).toBe(0)
    page.running = true
    expect(rows(await at(WORKING, false, asked, false), false)).toBe(0)
    await w.writing()
    expect(rows(await at(WORKING, true, asked, false), false)).toBe(0)
    await w.done()
    page.running = false
    // The swap: the stored answer's line is drawn at once, as nothing there could let a held line go.
    let f = await at(READ, false, answeredLine, true)
    expect(f.latestHeld).toBe(false)
    expect(rows(f, true)).toBe(1)
    // A second turn with no input of his between: the room the drawn line had is kept through it.
    const w2 = liveWords()
    page.running = true
    expect(rows(await at(WORKING, false, askedAgain, true), true)).toBe(1)
    await w2.writing()
    expect(rows(await at(WORKING, true, askedAgain, true), false)).toBe(1)
    await w2.done()
    page.running = false
    f = await at(READ, false, answeredAgain, true)
    expect(f.latestHeld).toBe(false)
    expect(rows(f, true)).toBe(1)
  })

  it('a card drawn folded holds nothing: its row\'s line is its only news', async () => {
    page.flags = STREAM_ON
    const w = liveWords()
    await at(READ, false, card, false)
    await w.writing()
    await at(WORKING, true, asked, false)
    // His fold in the turn: the swap leaves it folded (as above), its row drawing the stored line.
    await run(got.fold)
    expect((await at(WORKING, true, asked, false)).folded).toBe(true)
    await w.done()
    const f = await at(ENDS.waiting, false, answeredLine, true)
    expect(f.folded).toBe(true)
    expect(f.latestHeld).toBe(false)
  })
})

describe('two places drawing one thread: only his fold ends the hold (finding 4)', () => {
  let a: TF | null = null
  let b: TF | null = null
  const A = ({ bd, turn, th }: { bd: ThreadBadge; turn: boolean; th: Thread }) => { a = useThreadFold(th, bd, true, { live: turn }); return null }
  const B = ({ bd, turn, th }: { bd: ThreadBadge; turn: boolean; th: Thread }) => { b = useThreadFold(th, bd, true, { live: turn }); return null }
  const both = (bd: ThreadBadge, turn: boolean, th: Thread, withA: boolean) => act(async () => { root!.render(h('div', null, h(B, { bd, turn, th }), withA ? h(A, { bd, turn, th }) : null)) })
  it('a place that draws it folded in the turn leaves the open place its hold through the swap', async () => {
    await both(READ, false, card, false)
    expect(b!.folded).toBe(false)
    // The other place first draws it in the turn, folded by its word: it was never open there.
    await both(WORKING, false, asked, true)
    await both(WORKING, false, asked, true)
    expect(a!.folded).toBe(true)
    expect(b!.folded).toBe(false)
    // The reply to his message opens it there too.
    await both(WORKING, true, asked, true)
    expect([a!.folded, b!.folded]).toEqual([false, false])
    await both(ENDS.waiting, false, answered, true)
    expect(b!.folded).toBe(false)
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
    // Holding words are no answer (a hand-off's line): his message still waits, so the turn counts.
    expect(inTurn({ state: W, messages: [m({ answer: { text: 'Passed to the fence task.', at: '2026-12-11T09:05:00.000Z', interim: true, part: true } })] }, false, true)).toBe(true)
    expect(inTurn({ closed: { at: '2026-12-11T10:00:00.000Z' }, messages: [m()] }, true, true)).toBe(false)
  })
})

describe('keptStep: what lets a card kept past its turn go', () => {
  it('the answer to his message that waited at the mark is the turn\'s own write: re-marked once, then the node\'s next change lets go', () => {
    const kept = keptMarkOf(linesFirst as never)
    expect(keptStep(kept, linesFirst as never)).toBe(kept)
    const after = keptStep(kept, filedAfter as never)
    expect(after).toBe(keptMarkOf(filedAfter as never))
    expect(keptStep(after!, filedAfter as never)).toBe(after)
    expect(keptStep(after!, nodeNews as never)).toBeNull()
  })
  it('a close lets go even while his message waited; with nothing of his waiting at the mark, any node change lets go', () => {
    const closed = { ...linesFirst, closed: { how: 'acked', at: '2026-12-11T09:03:00.000Z', by: 'node' } }
    expect(keptStep(keptMarkOf(linesFirst as never), closed as never)).toBeNull()
    expect(keptStep(keptMarkOf(filedAfter as never), nodeNews as never)).toBeNull()
  })
  it('while his message still waits nothing lets go, as nodeChanged reads it', () => {
    const more = { ...linesFirst, latest: 'Half tied.', latest_at: '2026-12-11T09:03:00.000Z' }
    const kept = keptMarkOf(linesFirst as never)
    expect(keptStep(kept, more as never)).toBe(kept)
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

  /** Beans' turn, then its end with the stored card Working: held in Read, drawn by the store in Working. */
  const endedWorking = async () => {
    ctx = {}
    await draw({ read: [peas, beans(card)] }, [peas, beans(card)])
    page.running = true
    await draw({ read: [peas], working: [beans(asked)] }, [peas, beans(asked)])
    page.running = false
    const ended = { ...answered, state: 'working' } as unknown as Thread
    expect(await draw({ read: [peas], working: [beans(ended)] }, [peas, beans(ended)])).toEqual({ read: ['peas', 'beans'] })
    return ended
  }

  it('a press in another card lets the held card go at its end, the frame after; one inside the held card never (findings 1, decision 2)', async () => {
    const ended = await endedWorking()
    const { own, other } = listOf()
    own.parentElement!.setAttribute('data-thread-id', 'beans')
    await pressOn(own)
    expect(await draw({ read: [peas], working: [beans(ended)] }, [peas, beans(ended)])).toEqual({ read: ['peas', 'beans'] })
    await fire(other, 'pointerdown')
    expect(await draw({ read: [peas], working: [beans(ended)] }, [peas, beans(ended)])).toEqual({ read: ['peas', 'beans'] })
    await fire(other, 'pointerup')
    await run(flush)
    expect(await draw({ read: [peas], working: [beans(ended)] }, [peas, beans(ended)])).toEqual({ read: ['peas'], working: ['beans'] })
  })

  it('his own Acknowledge keeps it in place; the node closing it after its answer moves it at once (decision 3)', async () => {
    const ended = await endedWorking()
    const read = { ...ended, messages: ended.messages.map((m) => ({ ...m, readAt: '2026-12-11T09:03:00.000Z' })), updatedAt: '2026-12-11T09:03:00.000Z' } as unknown as Thread
    expect(await draw({ read: [peas], working: [beans(read)] }, [peas, beans(read)])).toEqual({ read: ['peas', 'beans'] })
    const closed = { ...read, closed: { how: 'acked', at: '2026-12-11T09:04:00.000Z', by: 'node', why: 'The canes are tied.' } } as unknown as Thread
    expect(await draw({ read: [peas], done: [beans(closed)] }, [peas, beans(closed)])).toEqual({ read: ['peas'], done: ['beans'] })
  })

  it('the turn\'s lines stored before its answer: the answer filed on a later read holds the card where it was drawn; his input, or the node\'s next change, lets it go (2026-12-18)', async () => {
    const turn = async () => {
      ctx = {}
      await draw({ read: [peas, beans(card)] }, [peas, beans(card)])
      page.running = true
      await draw({ read: [peas], working: [beans(asked)] }, [peas, beans(asked)])
      page.running = false
      expect(await draw({ read: [peas], working: [beans(linesFirst)] }, [peas, beans(linesFirst)])).toEqual({ read: ['peas', 'beans'] })
      expect(await draw({ read: [peas], done: [beans(filedAfter)] }, [peas, beans(filedAfter)])).toEqual({ read: ['peas', 'beans'] })
      expect(await draw({ read: [peas], done: [beans(filedAfter)] }, [peas, beans(filedAfter)])).toEqual({ read: ['peas', 'beans'] })
    }
    await turn()
    expect(await draw({ read: [peas], done: [beans(nodeNews)] }, [peas, beans(nodeNews)])).toEqual({ read: ['peas'], done: ['beans'] })
    await act(async () => { root!.unmount() })
    root = createRoot(document.body.appendChild(document.createElement('div')))
    await turn()
    await wheel()
    expect(await draw({ read: [peas], done: [beans(filedAfter)] }, [peas, beans(filedAfter)])).toEqual({ read: ['peas'], done: ['beans'] })
  })

  it('live cards off (no session named): his message waiting holds no card, the list draws the stored groups', async () => {
    ctx = {}
    await draw({ read: [peas, beans(card)] }, [peas, beans(card)])
    expect(await draw({ read: [peas], working: [beans(asked)] }, [peas, beans(asked)])).toEqual({ read: ['peas'], working: ['beans'] })
  })

  it('his message filed before his session is seen running keeps the card where it was drawn, through the turn (2026-12-23: it went into the folded Working group, gone for the whole write)', async () => {
    ctx = { sid: 's-1' }
    await draw({ read: [peas, beans(card)] }, [peas, beans(card)])
    // The read that files his message comes first, "running" 150 ms later.
    expect(await draw({ read: [peas], working: [beans(asked)] }, [peas, beans(asked)])).toEqual({ read: ['peas', 'beans'] })
    expect(await draw({ read: [peas], working: [beans(asked)] }, [peas, beans(asked)])).toEqual({ read: ['peas', 'beans'] })
    page.running = true
    expect(await draw({ read: [peas], working: [beans(asked)] }, [peas, beans(asked)])).toEqual({ read: ['peas', 'beans'] })
    page.running = false
    expect(await draw({ read: [peas, beans(answered)] }, [peas, beans(answered)])).toEqual({ read: ['peas', 'beans'] })
  })

  it('no turn comes (its session is stopped): his next input in a list lets the card go to Working, and it stays there', async () => {
    ctx = { sid: 's-1' }
    await draw({ read: [peas, beans(card)] }, [peas, beans(card)])
    expect(await draw({ read: [peas], working: [beans(asked)] }, [peas, beans(asked)])).toEqual({ read: ['peas', 'beans'] })
    await wheel()
    for (let i = 0; i < 2; i++) expect(await draw({ read: [peas], working: [beans(asked)] }, [peas, beans(asked)])).toEqual({ read: ['peas'], working: ['beans'] })
  })

  it('a card first drawn with his message waiting is held nowhere: a page opened then draws the stored groups', async () => {
    ctx = { sid: 's-1' }
    expect(await draw({ working: [beans(asked)] }, [beans(asked)])).toEqual({ working: ['beans'] })
    const parked = { ...asked, state: 'waiting' } as unknown as Thread
    expect(await draw({ waiting: [beans(parked)] }, [beans(parked)])).toEqual({ waiting: ['beans'] })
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

