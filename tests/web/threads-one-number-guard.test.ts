/**
 * Guard: "still needs him" is ONE number on the Threads page (2026-12-23, a first-use walk: the tab
 * read "Threads 20", the filter "All 21" and the bar "15 to acknowledge" on one screen; after ten
 * cards were read, 10, 20 and 5). The number is made in one place, the sweep's count
 * (src/core/org/thread-sweep.ts sweepCount, `needs`), a greyed card is never in it, and the tab, the
 * filter's chips, the heads of the two groups for him and the bar all read it
 * (web/src/components/org/thread-needs-him.ts).
 *
 *  1. The rule, over every kind of card at once (each state, with and without a served status, the
 *     node's own and a task's below, read and unread, greyed whole or in part): the chips' All is the
 *     number, the other chips add up to it, the two heads for him and the cards outside them add up
 *     to it, the bar's three lists add up to it, and a card greyed whole is out of all of them.
 *     The two keys of the bar over lighter cards ("2 to decide", "8 to acknowledge": useLightBar.ts, 2026-12-27)
 *     count something else on purpose and say so in their words: the messages those very cards hold for him.
 *     Together they are every answer he has not acted on, by the one status rule, and never fewer than the
 *     cards; the tab, the rail and the chips go on saying the number of cards.
 *  2. The class: every file of the Threads page that reads the number is listed here with what it
 *     shows, and each place named above reads it through thread-needs-him.ts. A new reader, or a
 *     place that goes back to counting its own cards, fails until it is listed.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead, sharedAnswers, type ViewMessage } from '../../src/core/org/thread-view'
import { FOR_HIM_GROUPS, THREAD_GROUPS, drawnGroups, groupThreads } from '../../src/core/org/thread-groups'
import type { OrgThread } from '../../web/src/api/org-threads'
import { callsNamed } from '../helpers/source-calls'

vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: () => true, experimentalOn: () => true, experimentOnAt: () => undefined }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { needsAmong, needsHim, needsHimOfRows } = await import('../../web/src/components/org/thread-needs-him')
const { heldBy, pageSweep } = await import('../../web/src/components/org/thread-sweep-page-model')
const { lightCount } = await import('../../web/src/components/org/useLightBar')
const { messageStatus, statusItemsOf } = await import('../../src/core/org/thread-status5')
const { ORIGIN_ALL, originChoices } = await import('../../web/src/components/org/thread-origin')
const { serverShows } = await import('../../web/src/components/org/thread-group-folds')
const { threadLists } = await import('../../web/src/components/org/useThreadLists')

const ROOT = join(__dirname, '..', '..')
const ORG = join(ROOT, 'web', 'src', 'components', 'org')
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const Q = '2026-12-14T09:00:00.000Z'
const A = '2026-12-14T09:05:00.000Z'

beforeAll(() => { setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => '2026-11-01T00:00:00.000Z') })
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

type Msg = ViewMessage
const ask = (id: string, text: string, answer?: string, more: Partial<Msg> = {}): Msg => ({ id, at: Q, text, via: 'chat', readsNothing: true, ...(answer ? { answer: { text: answer, at: A, part: true } } : {}), ...more })
const OWNERS = [undefined, { task_id: 'task-trays', title: 'Order the seed trays' }, { task_id: 'task-nets', title: 'Mend the bird nets' }]
const SERVED = [undefined, 'decide', 'read', 'wip', 'wait', 'done']
/** What a card holds: an answer he has not read, one he has, a decision alone, a decision beside an unread answer. */
const BODIES: Record<string, (id: string) => Partial<OrgThread>> = {
  unread: (id) => ({ messages: [ask(`tm-${id}`, 'Did the seeds arrive?', 'Yes, three packets of beans.')] }),
  read: (id) => ({ messages: [ask(`tm-${id}`, 'Is the heater on?', 'It is on, set to 12 degrees.', { readAt: A })] }),
  decision: (id) => ({ messages: [ask(`tm-${id}`, 'Plan the heater for winter')], reply: 'Gas or electric for the heater?', replyAt: A, replyIs: 'reply', needsAt: A } as Partial<OrgThread>),
  'decision, unread': (id) => ({ messages: [ask(`tm-${id}`, 'Plan the heater for winter'), ask(`tm-${id}-b`, 'Can the trailer reach the gate?', 'Yes, the lane is wide enough.')], reply: 'Gas or electric for the heater?', replyAt: A, replyIs: 'reply', needsAt: A } as Partial<OrgThread>),
}

/** Every kind of card on one node. */
function everyCard(): OrgThread[] {
  const out: OrgThread[] = []
  let n = 0
  for (const state of ['new', 'working', 'needs', 'answered', 'pending']) for (const [, body] of Object.entries(BODIES)) for (const owner of OWNERS) for (const served of SERVED) {
    const id = `th-${String(++n).padStart(12, '0')}`
    out.push({ id, title: `Bed ${n}`, state, createdAt: Q, updatedAt: A, by: 'task:node', ...body(id), ...(owner ? { owner } : {}), ...(served ? { status5: { thread: served, messages: {} } } : {}) } as unknown as OrgThread)
  }
  return out
}

/** What the list hands the count for `rows`, with `stays` the cards his presses hold. */
function drawnOf(rows: readonly OrgThread[], stays: Parameters<typeof heldBy>[0] = new Map()) {
  const { listedIds, triageIds } = threadLists(rows, NOW, new Set())
  const groups = drawnGroups(groupThreads(rows.filter((t) => !triageIds.has(t.id)), NOW))
  return { groups, rows, held: heldBy(stays), shown: (t: OrgThread) => serverShows(t, listedIds.has(t.id)), shared: sharedAnswers(rows), triage: triageIds }
}

describe('one number of the cards that still need him', () => {
  it('every place reads the same cards: the tab, the chips, the two heads for him and the bar', () => {
    const rows = everyCard()
    const d = drawnOf(rows)
    const needs = needsHim(d, NOW)
    expect(needs.length).toBeGreaterThan(10)
    expect(new Set(needs).size, 'each card once').toBe(needs.length)
    // The tab with no list drawn reads the same cards from the rows alone.
    expect(needsHimOfRows(rows, NOW)).toEqual(needs)
    // The chips: All is the number, the chips after it are its parts.
    const chips = originChoices(rows, new Set(needs))!
    expect(chips.find((c) => c.id === ORIGIN_ALL)!.count).toBe(needs.length)
    expect(chips.filter((c) => c.id !== ORIGIN_ALL).reduce((n, c) => n + c.count, 0)).toBe(needs.length)
    expect(chips.filter((c) => c.id !== ORIGIN_ALL).every((c) => c.count > 0), 'the made-up cards put some under every chip').toBe(true)
    // The heads: each group counts its cards of the number, and every card of the number is in one group.
    const set = new Set(needs)
    expect(THREAD_GROUPS.reduce((n, g) => n + needsAmong(d.groups[g], set), 0)).toBe(needs.length)
    expect(FOR_HIM_GROUPS.reduce((n, g) => n + needsAmong(d.groups[g], set), 0)).toBeGreaterThan(0)
    // The bar: its three lists are these cards, each in one of them, so its words add up to the number.
    const { count } = pageSweep(d, '2026-12-14T08:00:00.000Z', NOW)
    expect([...count.decisions, ...count.recent, ...count.older].sort()).toEqual([...needs].sort())
    expect(count.needs).toEqual(needs)
    for (const part of [count.decisions, count.recent]) expect(part.length).toBeGreaterThan(0)
  })

  it('a card greyed whole after his press is out of the number in every place, a decision too; one greyed in part stays', () => {
    const rows = everyCard()
    const before = needsHim(drawnOf(rows), NOW)
    const decisions = new Set(pageSweep(drawnOf(rows), undefined, NOW).count.decisions)
    const toRead = before.filter((id) => !decisions.has(id))
    const whole = toRead.slice(0, 10), part = toRead.slice(10, 13), decided = [...decisions].slice(0, 2)
    expect(whole.length).toBe(10)
    const stays = new Map([...whole, ...decided].map((id) => [id, { whole: true, boxes: new Set<string>() }] as const))
    for (const id of part) stays.set(id, { whole: false, boxes: new Set() } as never)
    const d = drawnOf(rows, stays)
    const after = needsHim(d, NOW)
    for (const id of whole) expect(after).not.toContain(id)
    for (const id of decided) expect(after).not.toContain(id)
    // Ten cards read: every place falls by ten or more (a card held in part counts only while words on it are unseen), never by one.
    expect(after.length).toBeLessThanOrEqual(before.length - 10)
    expect(originChoices(rows, new Set(after))!.find((c) => c.id === ORIGIN_ALL)!.count).toBe(after.length)
    const { count } = pageSweep(d, undefined, NOW)
    expect([...count.decisions, ...count.recent, ...count.older].sort()).toEqual([...after].sort())
  })

  it('a card that comes in two rows, its node\'s own and a task\'s below, is one card on the chips', () => {
    const own = { id: 'th-00000000feed', title: 'Pea nets', state: 'answered', createdAt: Q, updatedAt: A, ...BODIES.unread!('th-00000000feed') } as unknown as OrgThread
    const chips = originChoices([own, { ...own, owner: OWNERS[1] } as unknown as OrgThread], new Set([own.id]))!
    expect(chips.map((c) => c.count)).toEqual([1, 1, 0])
  })

  it('a thread moved to a task below is one card: the closed pointer it left here, under the same id, adds nothing to a chip', () => {
    const below = { id: 'th-00000000beef', title: 'Bean poles', state: 'needs', createdAt: Q, updatedAt: A, owner: OWNERS[1], ...BODIES.decision!('th-00000000beef') } as unknown as OrgThread
    const pointer = { id: below.id, title: below.title, state: 'answered', createdAt: Q, updatedAt: A, closed: { by: 'node', at: A }, messages: [] } as unknown as OrgThread
    const chips = originChoices([pointer, below], new Set([below.id]))!
    expect(chips.map((c) => [c.id, c.count])).toEqual([[ORIGIN_ALL, 1], ['own', 0], [OWNERS[1]!.task_id, 1]])
  })
})

describe('the two keys of the bar over lighter cards: the answers of the same cards', () => {
  const keysOf = (rows: readonly OrgThread[], stays: Parameters<typeof heldBy>[0] = new Map()) => lightCount({ sweep: pageSweep(drawnOf(rows, stays), undefined, NOW), rows, stays, now: NOW })
  /** Every message of a card that is his to act on, by the one status rule. */
  const his = (t: OrgThread) => statusItemsOf(t as never).map((x) => messageStatus(x.item, NOW)).filter((s) => s === 'decide' || s === 'read')

  it('their sum is every answer he has not acted on, a long one as one; to decide and to acknowledge are told apart', () => {
    const rows = everyCard().map((t) => ({ ...t, status5: undefined })) as OrgThread[]
    const cards = new Set(needsHim(drawnOf(rows), NOW)), keys = keysOf(rows)
    const all = rows.filter((t) => cards.has(t.id)).map((t) => his(t))
    expect(keys.decide).toBe(all.reduce((n, a) => n + a.filter((s) => s === 'decide').length, 0))
    // A card kept in the number by its state alone has no message with a status: it is one to acknowledge, so its card is never counted by neither key.
    expect(keys.decide + keys.read).toBe(all.reduce((n, a) => n + Math.max(1, a.length), 0))
    expect(keys.decide).toBeGreaterThan(0)
    expect(keys.decide + keys.read, 'a card with a question and an unread answer holds two').toBeGreaterThan(cards.size)
    const long = { ...rows[0]!, id: 'th-00000000f00d', state: 'answered', messages: [ask('tm-long', 'What is the plan for the season?', Array.from({ length: 80 }, (_, i) => `Row ${i + 1}: sown in the second week.`).join('\n\n'))] } as unknown as OrgThread
    expect(keysOf([long])).toMatchObject({ decide: 0, read: 1 })
  })

  it('they go through the very cards of the number, each with something for one of the keys', () => {
    const rows = everyCard(), keys = keysOf(rows)
    expect(keys.cards).toEqual(needsHim(drawnOf(rows), NOW))
    for (const id of keys.cards) expect(keys.have.decide.has(id) || keys.have.read.has(id), id).toBe(true)
    for (const id of [...keys.have.decide.keys(), ...keys.have.read.keys()]) expect(keys.cards).toContain(id)
  })

  it('his Acknowledge takes one answer off at once; a card greyed whole takes all of its own', () => {
    const two = { id: 'th-00000000cafe', title: 'Pea nets', state: 'answered', createdAt: Q, updatedAt: A, messages: [ask('tm-one', 'Are the nets up?', 'Up on both rows.'), ask('tm-two', 'Is the gate mended?', 'It shuts again.')] } as unknown as OrgThread
    expect(keysOf([two])).toMatchObject({ decide: 0, read: 2 })
    expect(keysOf([two], new Map([[two.id, { whole: false, boxes: new Set(['tm-one']) }]]) as never)).toMatchObject({ decide: 0, read: 1 })
    expect(keysOf([two], new Map([[two.id, { whole: true, boxes: new Set() }]]) as never)).toMatchObject({ decide: 0, read: 0, cards: [] })
  })
})

describe('source guard: every place that shows the number reads the one count', () => {
  const src = (file: string) => readFileSync(join(ORG, file), 'utf8')
  /** Each file of the Threads page that reads the number, and what it shows of it. */
  const READERS: Record<string, string> = {
    'thread-needs-him.ts': 'reads the sweep\'s count for every place below (needsHim), says the drawn list\'s number for the tab',
    'thread-sweep-page-model.ts': 'the count of one drawn list (pageSweep): leaves a greyed card out, and the next card of it',
    'useThreadSweep.ts': 'the bar at the top: "16 need you", and the card its press goes to',
    'useLightBar.ts': 'the lighter bar\'s two keys, "2 to decide" and "8 to acknowledge": what those cards hold for him, by the message (sweepAsks), never a number of cards',
    'OrgThreads.tsx': 'the list: hands the cards of the number to the filter\'s chips and the group heads',
    'OrgThreadsByState.tsx': 'the heads of Needs you and For your information: their cards of the number',
    'ThreadGroupHead.tsx': 'draws a head\'s number',
    'OrgNodeDetail.tsx': 'the Threads tab\'s number, and the header\'s "N threads" beside it',
  }
  const READS = /\bneedsHim(?:OfRows)?\(|\buseNeedsHim(?:Count)?\(|\bneedsAmong\(|\b(?:count|all)\.needs\b|\bneeds=\{needs\}/

  it('every reader of the number is listed with what it shows', () => {
    const found = readdirSync(ORG).filter((f) => /\.tsx?$/.test(f) && READS.test(src(f))).sort()
    expect(found).toEqual(Object.keys(READERS).sort())
  })

  it('the number is made once: only sweepCount fills it, only pageSweep takes greyed cards out', () => {
    const core = readFileSync(join(ROOT, 'src', 'core', 'org', 'thread-sweep.ts'), 'utf8')
    expect(core.match(/\.needs\.push\(/g)).toHaveLength(1)
    expect(core).toMatch(/if \(!decides && !counted\) continue;\s*out\.needs\.push\(c\.t\.id\);\s*if \(decides\) out\.decisions\.push/)
    const makers = readdirSync(ORG).filter((f) => /\.tsx?$/.test(f) && /\bneeds: (?!\[\])[^,;]*(?:\.filter\(|live\()/.test(src(f))).sort()
    // By conversation the page draws conversations, and the number over it is theirs (time-needs.ts, asked by each one's red dot too).
    expect(makers).toEqual(['thread-sweep-page-model.ts', 'time-needs.ts'])
    // The readers of the count's field are the sweep itself (the bar) and thread-needs-him.ts: every other file asks the latter.
    expect(readdirSync(ORG).filter((f) => /\.tsx?$/.test(f) && /\bcount\.needs\b/.test(src(f))).sort()).toEqual(['thread-needs-him.ts', 'thread-sweep-page-model.ts', 'useLightBar.ts', 'useThreadSweep.ts'])
    // The two keys have no rule of their own: what is his is the one status rule's to say, with his presses as the cards take them.
    expect(core).toMatch(/export function sweepAsks\([^)]*\): SweepAsks \{\s*const asks = items\.filter\(\(x\) => messageStatus\(x\.item, now\) === 'decide'\);\s*const reads = items\.filter\(\(x\) => messageStatus\(x\.item, now\) === 'read'\);/)
    expect(src('useLightBar.ts')).toMatch(/asks = t \? asksLeft\(t, /)
    expect(src('thread-pressed.ts')).toMatch(/export const asksLeft = .*=> sweepAsks\(itemsLeft\(held, pressed, now\)\.items, now\);/)
  })

  it('the tab, the header pill, the chips and the two heads read it; the bar\'s words are made of the same count', () => {
    const node = src('OrgNodeDetail.tsx')
    expect(node).toMatch(/const needsCount = useNeedsHimCount\(threadsId, threads\.threads\)/)
    expect(node).toMatch(/const threadsCount = needsCount \?\? threadsCounted\?\.shown \?\? 0/)
    expect(node).toMatch(/threadsCount=\{threadsCount\}/)
    expect(node).toMatch(/threads=\{threadsTab \? threadsPill : undefined\}/)
    // Only the list in the rail, the one under the tab, says the tab's number: a list of the same node on another page holds other presses.
    expect(src('thread-needs-him.ts')).toMatch(/if \(!node \|\| n === undefined \|\| place !== 'org-rail'\) return undefined;/)
    // The tab draws the number it is given, nothing of its own.
    expect(src('OrgTaskRail.tsx')).toMatch(/<span className="org-top-count"[^>]*>\{threadsCount\}<\/span>/)
    const list = src('OrgThreads.tsx')
    expect(list).toMatch(/const needs = useNeedsHim\(\{ node: owner\?\.id, place, rows: given\.threads, groups: allGroups, stays: greyed\.stays, listed: listedIds, triage: triageIds, shared, now: clock \}\)/)
    expect(list).toMatch(/useThreadOrigin\(foldNode, byPlace \? null : all, needs \?\? forHimIds\)/)
    expect(list).toMatch(/useThreadPlaces\(foldNode, name, placeViewer\(owner\), all, needs \?\? forHimIds\)/)
    expect(list).toMatch(/<OrgThreadsByState [^\n]*\bneeds=\{needs\}/)
    // The bar reads the same rows, stays and groups through the same count (the filter's pick applied to the groups).
    // The Time view draws no groups, so nothing holds them: the bar counts the same ones, unheld.
    // Read whole: what else the bar is given may stand between these.
    const sweeps = callsNamed(list, ['useThreadSweep'], 'OrgThreads.tsx')
    expect(sweeps).toHaveLength(1)
    for (const given of ['time: timeNeeds,', 'node: owner?.id,', 'rows: given.threads,', 'groups: time ? inGroups : hold.groups,', 'stays: greyed.stays,', 'listed: listedIds,', 'triage: triageIds,', ' shared,', 'root: rootRef,', 'now: clock,']) expect(sweeps[0]).toContain(given)
    // The Time view draws no groups; its count is still made of them (the filter's pick of the same allGroups).
    expect(list).toMatch(/const inGroups = useMemo\(\(\) => \(allGroups \? origin\.onlyGroups\(allGroups\) : null\)/)
    expect(src('useThreadSweep.ts')).toMatch(/pageSweep\(\{ groups, rows, held: heldBy\(stays\), shown: \(t\) => serverShows\(t, listed\.has\(t\.id\)\), shared, triage \}, since, now\)/)
    expect(src('thread-needs-him.ts')).toMatch(/needsHim\(\{ groups, rows, held: heldBy\(stays\), shown: \(t\) => serverShows\(t, listed\.has\(t\.id\)\), shared, triage \}, now\)/)
    const heads = src('OrgThreadsByState.tsx')
    // A head counts its group's own cards: in the Tree the relatives a family brought there are left out of it and said after it (countedIn).
    expect(heads).toMatch(/const \{ own, related \} = countedIn\(list, relatives\);/)
    expect(heads).toMatch(/needs && FOR_HIM_GROUPS\.includes\(g\) \? \{ needs: needsAmong\(own, needs\) \} : \{\}/)
    expect(heads.match(/count=\{own\.length\} cards=\{own\} \{\.\.\.counted\} related=\{related\}/g)).toHaveLength(2)
    expect(src('ThreadGroupHead.tsx')).toMatch(/data-testid="org-thread-group-count">\{needs \?\? count - greyed\}</)
  })
})
