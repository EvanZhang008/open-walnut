/**
 * Guard: on the Threads list (web/src/components/org/OrgThreads.tsx) his Follow up and his Snooze grey the card in place for the whole stay and
 * let it go only when the stay ends, as his Acknowledge does (2026-12-10: a card that was acted on
 * keeps its place, greyed, so the list does not jump). Both lists that draw thread cards hold every
 * press through the one option of the stay keeper (useAckStay `every`), never a second path.
 *
 * Read from the source: every file of web/src that names useAckStay in its code (comments and strings
 * left out) is classed below, every such name is a direct call imported under its own name (an alias,
 * a re-export or the hook passed on as a value fails here), and each Threads list passes
 * `every: true`; a new caller fails here until it is classed. Then the two keys `every` adds
 * are played with real React on a DOM and the timer on fake clocks, through the store's leave
 * (threads_leave_at_once) and without it, with the option as the list passes it and without it (so the
 * case shows what the option does). Snooze's Undo brings the card back live. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import { parseHTML } from 'linkedom'
import { createElement, act, useContext } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { blankCommentsAndLiterals } from '../helpers/source-literals'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))

const { useAckStay, AckUndoContext } = await import('../../web/src/components/org/useAckStay')
const { ACK_STAY_MS, approvalBox, boxGreyed, cardGreyed, newsShows } = await import('../../web/src/components/org/ack-stay')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread
type AckStayList = import('../../web/src/components/org/useAckStay').AckStayList
type AckStayOpts = import('../../web/src/components/org/useAckStay').AckStayOpts

/** Every caller of useAckStay: whether it is a Threads list (each one holds every press) and why not. */
const CALLERS: Record<string, { list: true } | { list: false; why: string }> = {
  'web/src/components/org/OrgThreads.tsx': { list: true },
  'web/src/components/actions/SessionActionStrip.tsx': { list: false, why: 'the one card above a chat, not a Threads list' },
  'web/src/components/org/ThreadRefCard.tsx': { list: false, why: 'one decision under the chat card that names its thread, not a Threads list' },
}

/** `src` as code only: comments and every string, template and pattern blanked, each index kept. */
function codeOnly(src: string): string {
  return blankCommentsAndLiterals(src)
}
/** The text between the `(` at `open` and its matching `)`. */
function argsAt(code: string, open: number): string {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if ('([{'.includes(code[i]!)) depth++
    else if (')]}'.includes(code[i]!) && --depth === 0) return code.slice(open + 1, i)
  }
  throw new Error('unclosed call')
}
interface Use { f: string; calls: string[]; others: string[] }
/** Every file of web/src (but the hook's own) that names useAckStay in code: its calls' arguments, and every other use of the name (import lines aside). */
function usesOf(files: readonly string[]): Use[] {
  return files.flatMap((f) => {
    const code = codeOnly(fs.readFileSync(f, 'utf8'))
    if (!/\buseAckStay\b/.test(code)) return []
    // Import declarations aside: what they bring in under its own name is checked at the call.
    const body = code.replace(/\bimport\s+(?:type\s+)?\{[^}]*\}\s*from\s*/g, (m) => (/\buseAckStay\s+as\b/.test(m) ? m : ' '.repeat(m.length)))
    const calls: string[] = []
    const others: string[] = []
    for (const m of body.matchAll(/\buseAckStay\b(\s*\()?/g)) {
      if (m[1]) calls.push(argsAt(body, m.index! + m[0].length - 1))
      else others.push(body.slice(Math.max(0, m.index! - 30), m.index! + 40).replace(/\s+/g, ' '))
    }
    return [{ f, calls, others }]
  })
}

describe('every Threads list holds every press of his', () => {
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []))
  const uses = usesOf(files('web/src').filter((f) => !f.endsWith('/useAckStay.tsx')))
  it('every file that names the hook is classed', () => {
    // The Threads list (OrgThreads.tsx) and the card above a chat (SessionActionStrip.tsx).
    expect(uses.flatMap((u) => u.calls).length).toBeGreaterThan(1)
    expect(uses.map((u) => u.f).sort(), 'a new file names useAckStay: class it in CALLERS').toEqual(Object.keys(CALLERS).sort())
  })
  // Round 2's live Undo reached the Threads list too, where main's rule keeps the grey till the server answers
  // (thread-ack-stays.spec.ts "Clear all while his Undo is on its way"; ack-stay-clear-out.test.ts plays both).
  it('no list passes liveUndo (the Threads list keeps the grey till the server answers his Undo)', () => {
    const live = uses.filter((u) => u.calls.some((args) => /\bliveUndo\b/.test(args))).map((u) => u.f)
    expect(live).toEqual([])
  })
  it('every use of the name is a direct call under its own name (no alias, re-export or hook passed on)', () => {
    for (const u of uses) expect(u.others, `${u.f}: useAckStay used other than as a call`).toEqual([])
  })
  it('each Threads list passes every: true (its Follow up and Snooze grey in place too)', () => {
    for (const u of uses) {
      if (!CALLERS[u.f]?.list) continue
      expect(u.calls.length, `${u.f}: calls the hook`).toBeGreaterThan(0)
      for (const args of u.calls) expect(/\{[^}]*\bevery:\s*true\b/.test(args), `${u.f}: useAckStay(${args.slice(0, 80)}...) must pass every: true`).toBe(true)
    }
  })
  it('the reader finds calls written any way, and flags an alias or a value', () => {
    const at = (src: string) => {
      const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/ack-stay-guard-`)
      const f = `${dir}/x.tsx`
      fs.writeFileSync(f, src)
      try { return usesOf([f])[0] } finally { fs.rmSync(dir, { recursive: true, force: true }) }
    }
    expect(at("import { useAckStay } from './useAckStay'\nconst s = useAckStay(g, k, { every: true, seen: (t) => f(t) }).state\n")?.calls).toEqual(['g, k, { every: true, seen: (t) => f(t) }'])
    expect(at("import { useAckStay } from './useAckStay'\nconst x = wrap(useAckStay(g, k))\n")?.calls).toEqual(['g, k'])
    expect(at("import { useAckStay as useStay } from './useAckStay'\nuseStay(g, k)\n")?.others.length).toBe(1)
    expect(at("export { useAckStay } from './useAckStay'\n")?.others.length).toBe(1)
    expect(at("import * as S from './useAckStay'\nconst h = S.useAckStay\n")?.others.length).toBe(1)
    // A path or a comment naming it is no use of the hook.
    expect(at("import type { AckStayList } from './useAckStay' // useAckStay\n")).toBeUndefined()
  })
})

const T0 = Date.parse('2026-12-10T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'node-orchard'
/** The node's own thread waiting on him, one answer he has not read: as the Threads list draws it in Needs you. */
function needs(id: string, title: string, min: number): Thread {
  return {
    id, title, state: 'needs', createdAt: iso(-60), updatedAt: iso(min), needsAt: iso(min), ask: `Prune the ${title} now?`,
    messages: [{ id: `tm-${id.slice(3, 11)}`, at: iso(-40), text: `How is the ${title}?`, via: 'chat', answer: { text: `The ${title} has two dead limbs.`, at: iso(min) } }],
  } as unknown as Thread
}
/** `t` with its answer read: nothing on it is left unread by him. */
const read = (t: Thread): Thread => ({ ...t, messages: t.messages.map((m) => ({ ...m, readAt: iso(-1) })) }) as unknown as Thread
/** As the server files the press: his Follow up makes it the node's turn; his Snooze puts it aside. */
function filed(t: Thread, how: 'follow-up' | 'snooze'): Thread {
  return {
    ...t, state: how === 'snooze' ? t.state : 'working', updatedAt: iso(1),
    ...(how === 'snooze' ? { snoozed: { until: iso(600), at: iso(1), by: 'human' } } : { needsAt: undefined, messages: [...t.messages, { id: 'tm-0f0his01', at: iso(1), text: 'Did the frost get the buds?', via: 'follow-up' }] }),
  } as unknown as Thread
}

interface Key { how: 'follow-up' | 'snooze'; run: (s: State, t: Thread) => Promise<unknown> }
const KEYS: readonly Key[] = [
  // As useLeaveCard.ts sends his Follow up that names no box: the store's leave when it has one (threads_leave_at_once), else the
  // list's hold. The server reads the whole card with it, its unread answer too, so the card greys whole. One that names a box: below.
  { how: 'follow-up', run: async (s, t) => { if (s.leave) { s.leave(t.id, 'follow-up', 'Did the frost get the buds?', 'card-1')(true, undefined); return } s.hold?.(t.id, 'follow-up', 'Did the frost get the buds?')?.(true) } },
  { how: 'snooze', run: (s, t) => s.update(t.id, { snooze: iso(600) }, 'card-1') },
]

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let out: AckStayList | null = null
let undo: ((id: string, ackId?: string) => void) | null = null
const update = vi.fn(async () => true)
const heard = vi.fn()
const leave = vi.fn(() => () => {})
function Undo() { undo = useContext(AckUndoContext); return null }
function Harness({ given, opts }: { given: State; opts: AckStayOpts | undefined }) {
  out = useAckStay(given, NODE, opts)
  return out.provide(createElement(Undo, null)) as never
}
const stateOf = (threads: Thread[], atOnce: boolean): State => ({ threads, error: null, update, split: async () => true, heard, ...(atOnce ? { leave } : {}) }) as unknown as State
async function draw(threads: Thread[], atOnce: boolean, opts: AckStayOpts | undefined): Promise<void> {
  await act(async () => { root!.render(createElement(Harness, { given: stateOf(threads, atOnce), opts })) })
}
const drawn = (id: string) => out!.state.threads!.find((t) => t.id === id)!
/** The option as the Threads list passes it (OrgThreads.tsx; its `seen` is the cards it drew open). */
const LIST: AckStayOpts = { every: true, seen: () => true }
/** The node's own thread at work, every answer on it read: nothing on it waits for him but an approval. */
function working(id: string, title: string): Thread {
  return {
    id, title, state: 'working', createdAt: iso(-60), updatedAt: iso(-5),
    messages: [{ id: `tm-${id.slice(3, 11)}`, at: iso(-40), text: `Water the ${title}?`, via: 'chat', readAt: iso(-5), answer: { text: `Watering the ${title} now.`, at: iso(-6), readAt: iso(-5) } }],
  } as unknown as Thread
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  update.mockClear()
  heard.mockClear()
  leave.mockClear()
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
  document.body.innerHTML = ''
})

for (const atOnce of [true, false]) {
  describe(`the Threads list, ${atOnce ? 'through the store\'s leave' : 'the list\'s hold'}`, () => {
    it.each(KEYS.map((k) => [k.how, k] as const))('%s greys the card in place, drawn as at his press, till the stay ends', async (_how, key) => {
      const pear = needs('th-pear0000001', 'pear tree', -10)
      const rows = [needs('th-apple000001', 'apple tree', -5), pear, needs('th-plum0000001', 'plum tree', -20)]
      const mid = rows[1]!
      await draw(rows, atOnce, LIST)
      await act(async () => { await key.run(out!.state, mid) })
      // The server files it: the node's turn, or put aside till later.
      await draw([rows[0]!, filed(mid, key.how), rows[2]!], atOnce, LIST)
      expect(cardGreyed(out!.greyed, mid.id), 'greyed in place').toBe(true)
      // Drawn as at his press: in Needs you, not put aside, so no group takes it away meanwhile.
      expect(drawn(mid.id).state).toBe('needs')
      expect(drawn(mid.id).snoozed).toBeUndefined()
      expect(out!.state.threads!.map((t) => t.id), 'in its place').toEqual(rows.map((t) => t.id))
      // Never handed to the store to take away in his frame.
      for (const c of [...update.mock.calls, ...leave.mock.calls] as unknown[][]) if (c[0] === mid.id) expect(c.includes('card-1'), `${key.how}: the card is not passed on`).toBe(false)
      await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS - 1_000) })
      expect(cardGreyed(out!.greyed, mid.id), 'still greyed near the end of the stay').toBe(true)
      await act(async () => { vi.advanceTimersByTime(2_000) })
      // The stay ended: drawn as the server filed it, so the list lets it go.
      expect(cardGreyed(out!.greyed, mid.id)).toBe(false)
      expect(key.how === 'snooze' ? !!drawn(mid.id).snoozed : drawn(mid.id).state === 'working', 'drawn as filed once the stay ends').toBe(true)
    })
    it.each(KEYS.map((k) => [k.how, k] as const))('without the option, %s is not held (what `every` adds)', async (_how, key) => {
      const rows = [needs('th-apple000001', 'apple tree', -5), needs('th-pear0000001', 'pear tree', -10)]
      await draw(rows, atOnce, { seen: () => true })
      await act(async () => { await key.run(out!.state, rows[1]!) })
      expect(cardGreyed(out!.greyed, rows[1]!.id)).toBe(false)
    })
  })
}

describe('his line in the field of a card with an answer he has not read', () => {
  it('names that answer\'s box and greys it alone: the card stands where it was, its decision still his', async () => {
    const rows = [needs('th-apple000001', 'apple tree', -5), needs('th-pear0000001', 'pear tree', -10)]
    const mid = rows[1]!, box = mid.messages[0]!.id
    await draw(rows, true, LIST)
    await act(async () => { out!.state.heard(mid.id, undefined, 'Did the frost get the buds?', { re: box, seen: { id: box, at: iso(-10) }, key: box } as never) })
    await draw([rows[0]!, { ...filed(mid, 'follow-up'), state: 'needs', needsAt: iso(-10) } as Thread], true, LIST)
    expect(cardGreyed(out!.greyed, mid.id)).toBe(false)
    expect(boxGreyed(out!.greyed, mid.id, box)).toBe(true)
    expect(boxGreyed(out!.greyed, mid.id, 'decision')).toBe(false)
    expect(out!.state.threads!.map((t) => t.id), 'in its place').toEqual(rows.map((t) => t.id))
  })
})

describe('his Undo of a Snooze on the Threads list', () => {
  it('takes the snooze off and puts the card back live in its place', async () => {
    const rows = [needs('th-apple000001', 'apple tree', -5), needs('th-pear0000001', 'pear tree', -10)]
    await draw(rows, true, LIST)
    await act(async () => { await out!.state.update(rows[1]!.id, { snooze: iso(600) }, 'card-1') })
    await draw([rows[0]!, filed(rows[1]!, 'snooze')], true, LIST)
    expect(cardGreyed(out!.greyed, rows[1]!.id)).toBe(true)
    update.mockClear()
    await act(async () => { undo!(rows[1]!.id); await Promise.resolve() })
    // The server gave no time of its own (an older one): the time he sent names the Snooze taken back.
    expect(update).toHaveBeenCalledWith(rows[1]!.id, { snooze: '', snooze_undo: iso(600) }, undefined, { undo: true })
    expect(cardGreyed(out!.greyed, rows[1]!.id), 'live again').toBe(false)
    expect(out!.state.threads!.map((t) => t.id)).toEqual(rows.map((t) => t.id))
  })
})

describe('his Undo names the Snooze it takes back (snooze_undo), his Unsnooze never', () => {
  const rows = [needs('th-apple000001', 'apple tree', -5), needs('th-pear0000001', 'pear tree', -10)]
  const pear = rows[1]!
  /** The store's write as the server answers it: the thread put aside to `until`. */
  const answers = (until: string) => (async (_id: string, _patch: object, _card?: string, opts?: { saved?: (t: Thread) => void }) => { opts?.saved?.({ ...pear, snoozed: { until, at: iso(1), by: 'human' } } as unknown as Thread); return true }) as never
  it('by the time the server answered, not the one he sent', async () => {
    await draw(rows, true, LIST)
    update.mockImplementationOnce(answers(iso(605)))
    await act(async () => { await out!.state.update(pear.id, { snooze: iso(600) }, 'card-1') })
    update.mockClear()
    await act(async () => { undo!(pear.id); await Promise.resolve() })
    expect(update).toHaveBeenCalledWith(pear.id, { snooze: '', snooze_undo: iso(605) }, undefined, { undo: true })
  })
  it('pressed while his Snooze is still out: it waits, then names the answered time', async () => {
    await draw(rows, true, LIST)
    let land = () => {}
    const out1 = new Promise<void>((r) => { land = r })
    update.mockImplementationOnce((async (...a: unknown[]) => { await out1; return (answers(iso(605)) as unknown as (...x: unknown[]) => Promise<boolean>)(...a) }) as never)
    await act(async () => { void out!.state.update(pear.id, { snooze: iso(600) }, 'card-1'); await Promise.resolve() })
    update.mockClear()
    await act(async () => { undo!(pear.id); await Promise.resolve() })
    expect(update).not.toHaveBeenCalled()
    await act(async () => { land(); await vi.advanceTimersByTimeAsync(0) })
    expect(update).toHaveBeenCalledWith(pear.id, { snooze: '', snooze_undo: iso(605) }, undefined, { undo: true })
  })
  it('his Unsnooze goes as he sent it', async () => {
    await draw([rows[0]!, filed(pear, 'snooze')], true, LIST)
    await act(async () => { await out!.state.update(pear.id, { snooze: '' }, 'card-1') })
    expect(update.mock.calls.at(-1)!.slice(0, 2)).toEqual([pear.id, { snooze: '' }])
  })
})

describe('his Undo of a new time on a card snoozed already (review M1)', () => {
  it('puts the snooze it had back, never takes the snooze off', async () => {
    const pear = { ...needs('th-pear0000001', 'pear tree', -10), snoozed: { until: iso(300), at: iso(-8), by: 'human' } } as unknown as Thread
    const rows = [needs('th-apple000001', 'apple tree', -5), pear]
    await draw(rows, true, LIST)
    await act(async () => { await out!.state.update(pear.id, { snooze: iso(600) }, 'card-1') })
    await draw([rows[0]!, { ...pear, snoozed: { until: iso(600), at: iso(1), by: 'human' } } as unknown as Thread], true, LIST)
    expect(cardGreyed(out!.greyed, pear.id)).toBe(true)
    update.mockClear()
    await act(async () => { undo!(pear.id); await Promise.resolve() })
    expect(update).toHaveBeenCalledWith(pear.id, { snooze: iso(300), snooze_undo: iso(600) }, undefined, { undo: true })
    expect(update).toHaveBeenCalledTimes(1)
    expect(cardGreyed(out!.greyed, pear.id), 'live again').toBe(false)
  })
})

describe('a folded group\'s news dot on a card he pressed (review M2)', () => {
  it('stays dark while the card is greyed, and lights at once when news ends its grey', async () => {
    const rows = [needs('th-apple000001', 'apple tree', -5), read(needs('th-pear0000001', 'pear tree', -10))]
    const pear = rows[1]!
    await draw(rows, false, LIST)
    await act(async () => { await KEYS[0]!.run(out!.state, pear) })
    const asked = filed(pear, 'follow-up')
    await draw([rows[0]!, asked], false, LIST)
    expect(newsShows(out!.greyed, pear.id), 'greyed: filed on the server already, no news').toBe(false)
    // The node answers his Follow up: news on the card.
    const answered = { ...asked, state: 'answered', updatedAt: iso(2), messages: asked.messages.map((m, i) => (i === asked.messages.length - 1 ? { ...m, answer: { text: 'The frost spared the buds.', at: iso(2) } } : m)) } as unknown as Thread
    await draw([rows[0]!, answered], false, LIST)
    expect(out!.greyed.stays.has(pear.id), 'its place still held till the timer').toBe(true)
    expect(cardGreyed(out!.greyed, pear.id)).toBe(false)
    expect(newsShows(out!.greyed, pear.id), 'drawn live: its news lights the dot now').toBe(true)
  })
  it('the Threads list\'s folded groups read it so', () => {
    const line = codeOnly(fs.readFileSync('web/src/components/org/OrgThreads.tsx', 'utf8')).split('\n').find((l) => /\bconst newsOf\b/.test(l)) ?? ''
    expect(line, 'newsOf reads newsShows').toMatch(/\bnewsShows\(greyed, t\.id\)/)
    expect(line, 'never every stay (a place-only stay is drawn live)').not.toMatch(/greyed\.stays\.has/)
  })
})

describe('his Approve or Deny on the Threads list: one rule with the new screen (the lead, 2026-12-10 15:00Z)', () => {
  const vine = working('th-vine0000001', 'grape vine')
  it('the last thing on the card his: the card greys whole in place, drawn as at his press, and leaves when the stay ends', async () => {
    await draw([vine], false, LIST)
    for (const [how, id] of [['approve', 'ap-vine000001'], ['deny', 'ap-vine000002']] as const) {
      await act(async () => { out!.state.approved!(vine.id, how, id, false)!(true) })
      expect(cardGreyed(out!.greyed, vine.id), `${how}: greyed whole`).toBe(true)
      await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 1_000) })
      expect(out!.greyed.stays.has(vine.id), `${how}: let go when the stay ends`).toBe(false)
    }
  })
  it('another approval on the card still waiting: only that approval greys, the card still his', async () => {
    await draw([vine], false, LIST)
    await act(async () => { out!.state.approved!(vine.id, 'approve', 'ap-vine000001', true) })
    expect(boxGreyed(out!.greyed, vine.id, approvalBox('ap-vine000001')), 'the approval greyed').toBe(true)
    expect(cardGreyed(out!.greyed, vine.id), 'the card still his').toBe(false)
    // His Follow up on it then greys it whole.
    await act(async () => { out!.state.hold!(vine.id, 'follow-up', 'Prune the vine too?') })
    expect(cardGreyed(out!.greyed, vine.id), 'his Follow up greys it whole').toBe(true)
  })
  it('an answer on the card he has not read, or its decision, still his: only that approval greys', async () => {
    const unread = { ...vine, messages: vine.messages.map((m) => ({ ...m, readAt: undefined })) } as unknown as Thread
    const decides = { ...vine, state: 'needs', needsAt: iso(-5), ask: 'Which trellis?', options: [{ id: 'o-oak', label: 'Oak' }, { id: 'o-ash', label: 'Ash' }] } as unknown as Thread
    for (const t of [unread, decides]) {
      await draw([t], false, LIST)
      await act(async () => { out!.state.approved!(t.id, 'deny', 'ap-vine000003', false) })
      expect(boxGreyed(out!.greyed, t.id, approvalBox('ap-vine000003'))).toBe(true)
      expect(cardGreyed(out!.greyed, t.id)).toBe(false)
      await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 1_000) })
    }
  })
})
