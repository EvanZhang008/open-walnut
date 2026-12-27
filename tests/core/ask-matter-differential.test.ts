/**
 * matterIndex (src/core/ask-matter.ts) answers as the one it replaced did, on seeded random boards
 * and after every write to them.
 *
 * 2026-12-23: it was made whole on every new task list, with a key list and a map entry per task of
 * the board. It now keeps each frozen row's keys with the row, the ids that can be a key with the
 * board's tree shape, and reads a task through the list's shared id map. A key kept past the write
 * that changed it would tie an ask to the wrong matter, or leave a repeat unfound.
 *
 * `before` is the old implementation, word for word. The boards hold what it treats apart: keys more
 * open tasks hold than MAX_KEY_HOLDERS, tasks with more keys of their own than MAX_OWN_MATTERS,
 * closed tasks, ids that are no key, two rows with one id. The writes: tags, phase, title, a task
 * added, removed, given another id, moved. Lists are frozen as the store hands them out, and every
 * few steps one that is not, changed in place and grown.
 */
import { describe, expect, it } from 'vitest'
import { MAX_KEY_HOLDERS, MAX_OWN_MATTERS, allMatterKeysOfTask, askMatter, matterIndex } from '../../src/core/ask-matter.js'
import type { Task } from '../../src/core/types.js'

const KEY_RE = /^(?=[^\d]*\d)[a-z0-9][a-z0-9_.#/-]{4,}$/
const matterKeysOfTask = (t: Task) => { const keys = allMatterKeysOfTask(t); return keys.length <= MAX_OWN_MATTERS ? keys : [] }
function before(everything: readonly Task[]) {
  const holders = new Map<string, number>()
  const isOpen = (t: Task) => t.phase !== 'COMPLETE' && t.status !== 'done'
  for (const t of everything) if (isOpen(t)) for (const k of matterKeysOfTask(t)) holders.set(k, (holders.get(k) ?? 0) + 1)
  const wide = (k: string) => (holders.get(k) ?? 0) > MAX_KEY_HOLDERS
  const known = new Set<string>()
  const own = new Map<string, string[]>()
  const ids = new Set<string>()
  for (const t of everything) {
    const id = t.id.toLowerCase()
    if (KEY_RE.test(id)) ids.add(id)
    own.set(t.id, [...matterKeysOfTask(t).filter((k) => !wide(k)), ...(KEY_RE.test(id) ? [id] : [])])
    for (const k of allMatterKeysOfTask(t)) if (!wide(k)) known.add(k)
    if (KEY_RE.test(id)) known.add(id)
  }
  return { known, own: (id: string) => own.get(id) ?? [], isTaskId: (k: string) => ids.has(k) }
}

/** mulberry32: the same run from the same seed. */
function rng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return { int: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p }
}
type Rng = ReturnType<typeof rng>

/** Few enough tickets that some are held by more than MAX_KEY_HOLDERS open tasks. */
const TICKETS = Array.from({ length: 24 }, (_, i) => `TKT-${1100 + i}`)
const tag = (r: Rng): string => {
  const id = TICKETS[Math.min(r.int(TICKETS.length), r.int(TICKETS.length))]!
  const forms = [`ticket:${id}`, `issue:${id.toLowerCase()}`, `ticket:https://tickets.example.com/${id}`, `pr:https://example.com/org/app/pull/${r.int(9) + 1}`, `topic:${id}`, 'ticket:soon', 'orchard']
  return forms[r.int(forms.length)]!
}
const tags = (r: Rng): string[] | undefined =>
  r.chance(0.35) ? undefined : Array.from({ length: r.chance(0.12) ? MAX_OWN_MATTERS + 4 : r.int(4) }, () => tag(r))

let seq = 0
const newId = (r: Rng): string => { seq++; return r.chance(0.2) ? `plain-${'abcdefgh'[seq % 8]}` : r.chance(0.3) ? `Orchard-${seq}` : `row${seq}-0000` }
const row = (r: Rng): Task => {
  const done = r.chance(0.3)
  return { id: newId(r), title: `Row ${seq}`, project: 'Orchard', phase: done ? 'COMPLETE' : 'IN_PROGRESS', status: done && r.chance(0.7) ? 'done' : 'todo', created_at: '2026-12-01T00:00:00.000Z', updated_at: '2026-12-01T00:00:00.000Z', tags: tags(r) } as unknown as Task
}
/** As the store's cache freezes a row: its tags too. */
const freezeRow = (t: Task): Task => { if (t.tags) Object.freeze(t.tags); return Object.freeze(t) }

/** One write, as the store makes it: a new object in the row's place. */
function write(r: Rng, rows: Task[]): string {
  const i = r.int(rows.length)
  const set = (extra: Partial<Task>) => { rows[i] = { ...rows[i]!, ...extra } }
  switch (r.int(8)) {
    case 0: case 1: set({ tags: tags(r) }); return 'tags'
    case 2: set(rows[i]!.phase === 'COMPLETE' ? { phase: 'IN_PROGRESS', status: 'todo' } as Partial<Task> : { phase: 'COMPLETE', status: 'done' } as Partial<Task>); return 'phase'
    case 3: set({ title: `Renamed ${seq++}` }); return 'title'
    case 4: rows.push(row(r)); return 'added'
    case 5: if (rows.length > 20) rows.splice(i, 1); return 'removed'
    case 6: set({ id: r.chance(0.3) ? rows[r.int(rows.length)]!.id : newId(r) }); return 'another id'
    default: { const [t] = rows.splice(i, 1); rows.push(t!); return 'moved' }
  }
}

const seen = { wide: 0, manyOwn: 0, closed: 0, named: 0 }
function same(everything: readonly Task[], label: string): void {
  const now = matterIndex(everything), was = before(everything)
  const words = [...TICKETS.map((k) => k.toLowerCase()), 'tkt-9999', 'soon', '', ...everything.map((t) => t.id), ...everything.map((t) => t.id.toLowerCase()), ...everything.flatMap((t) => allMatterKeysOfTask(t))]
  const read = (index: typeof was | typeof now) => ({
    known: words.filter((k) => index.known.has(k)), any: index.known.size > 0,
    ids: words.filter((k) => index.isTaskId(k)),
    own: [...everything.map((t) => t.id), 'no-such-0000'].map((id) => index.own(id)),
    asks: everything.slice(0, 12).map((t, i) => [...askMatter(t.id, `About ${TICKETS[i]} and ${everything[everything.length - 1 - i]!.id}`, index)]),
  })
  const a = read(now), b = read(was)
  expect(a, label).toEqual(b)
  seen.wide += TICKETS.filter((k) => everything.some((t) => allMatterKeysOfTask(t).includes(k.toLowerCase())) && !was.known.has(k.toLowerCase())).length
  seen.manyOwn += everything.filter((t) => allMatterKeysOfTask(t).length > MAX_OWN_MATTERS).length
  seen.closed += everything.filter((t) => t.phase === 'COMPLETE' && t.tags?.length).length
  seen.named += b.asks.filter((k) => k.length > 1).length
}

describe('matterIndex against the one it replaced', () => {
  for (const seed of [11, 12, 13, 14]) {
    it(`seed ${seed}: the same answers after every write`, () => {
      const r = rng(seed)
      const rows = Array.from({ length: 60 }, () => freezeRow(row(r)))
      same(Object.freeze([...rows]), 'the first board')
      for (let step = 0; step < 120; step++) {
        const what = write(r, rows)
        for (let i = 0; i < rows.length; i++) freezeRow(rows[i]!)
        same(Object.freeze([...rows]), `step ${step}: ${what}`)
        if (step % 10) continue
        // A list that can still change: its rows edited in place, then grown.
        const open = rows.map((t) => ({ ...t, ...(t.tags ? { tags: [...t.tags] } : {}) }))
        same(open, `step ${step}: a list not frozen`)
        open[r.int(open.length)]!.tags = tags(r)
        open[r.int(open.length)] = row(r)
        same(open, `step ${step}: that list changed in place`)
        open.push(row(r))
        same(open, `step ${step}: that list grown`)
      }
    })
  }

  it('an empty board knows no key', () => { same(Object.freeze([]), 'empty') })

  it('the boards held what the index treats apart', () => {
    for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(20)
  })
})
