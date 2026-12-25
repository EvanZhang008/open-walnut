/**
 * Threads nest without limit, and no write makes a cycle (his design, 2026-12-22; before it, one
 * level: tests of 2026-12-02, when C under A and A under B, then B merged into C, wrote A->C and C->A).
 *
 * The class: every place in src/ that writes a thread's `branchOf`. Each is found from the source
 * (WRITERS lists them; a new one fails here until it is listed and driven below), and each writer is
 * driven into the two cases: a chain (what is below a thread goes with it, each link as it was
 * written) and a cycle (only the link that would close one is dropped or refused, saying why).
 * Plus a grouping parent's life, and the read's cost: linear in the threads, whatever the depth.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { acyclic, branchesAfterMerge, branchesAfterUnmerge, branchFor, nameParent, parentsKept, renameParent, splitBranch, WALNUT_PLACES, withBranch, type ThreadBranchOf } from '../../../src/core/org/thread-layers.js'
import { threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import { isGroupThread, layerTree, linesOf, openSubCards, rootParents, threadParents, withOpenSubCards } from '../../../src/core/org/thread-layers-view.js'
import { applyAutoPlans } from '../../../src/core/org/thread-layers-auto-rules.js'
import { unmergeThread } from '../../../src/core/org/thread-unmerge.js'
import { CLOSED_KEEP_MS, CLOSED_KEPT, mergeThreads, normalizeThreads, splitThreadMessage, sweepClosed, threadIdNow, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const AT = '2026-12-02T10:00:00.000Z'
let n = 0
const id = () => `th-${(++n).toString(16).padStart(12, '0')}`
const thread = (title: string, extra: Partial<OrgThread> = {}): OrgThread => ({
  id: id(), title, state: 'working', createdAt: AT, updatedAt: AT, by: 'human',
  messages: [{ id: `tm-${(++n).toString(16).padStart(12, '0')}`, at: AT, text: `${title}?`, via: 'chat' }], ...extra,
})
const under = (p: { id: string; title?: string }, by = 'human'): ThreadBranchOf => ({ id: p.id, ...(p.title ? { name: p.title } : {}), by, at: AT, via: 'moved' })
const file = (threads: OrgThread[]): ThreadsFile => ({ version: 1, taskId: 'orchard-lead', threads })
const parentOf = (f: ThreadsFile | OrgThread[], tid: string) => ('threads' in f ? f.threads : f).find((t) => t.id === tid)?.branchOf?.id
/** The chain above a thread as stored, nearest first; fails on a cycle. */
function chain(f: ThreadsFile | OrgThread[], tid: string): string[] {
  const out: string[] = []
  for (let p = parentOf(f, tid); p; p = parentOf(f, p)) {
    if (p === tid || out.includes(p)) throw new Error(`a cycle at ${p}: ${out.join(' > ')}`)
    out.push(p)
  }
  return out
}
/** No link of the file is in a cycle. */
const noCycle = (threads: OrgThread[]) => { for (const t of threads) chain(threads, t.id); return true }

afterEach(() => { threadsLayersFlag.forget() })

/**
 * Every file of src/ that writes `branchOf` (an object key or a spread of it), with what it writes.
 * Reads (`t.branchOf?.id`) are not writes.
 */
const WRITERS: Record<string, string> = {
  'src/core/org/thread-layers.ts': 'the writers themselves: acyclic, withBranch, nameParent, renameParent, branchesAfterMerge, branchesAfterUnmerge, splitBranch, parentsKept (none leaves a cycle; withBranch takes who wrote it on every call and records his no, hisNo)',
  'src/core/org/threads-model.ts': 'normalizeThread keeps a stored parent whole; a moved thread and its pointer keep the parent they had (no new link)',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.ts$/.test(e.name)) out.push(p.split(path.sep).join('/'))
  }
  return out
}
/** A write of branchOf in a line of code: `branchOf: ...` as a key, `branchOf =`, or `.branchOf = `. */
const WRITE = /(?<![.?\w])branchOf\s*:(?!\s*_)|\bbranchOf\s*=(?!=)/

describe('every writer of branchOf keeps the depth and makes no cycle', () => {
  it('the writers are the listed ones', () => {
    const found = walk('src').filter((f) => fs.readFileSync(f, 'utf8').split('\n').some((l) => !/^\s*(\/\/|\*)/.test(l) && WRITE.test(l.replace(/'[^']*'|`[^`]*`/g, ''))))
    expect(found.sort(), 'a new writer of branchOf: list it in WRITERS and drive it below').toEqual(Object.keys(WRITERS).sort())
  })

  it('acyclic: a chain is kept as it is, and of a cycle only the newest link goes', () => {
    const a = thread('Apple trees'); const b = thread('Pear trees'); const c = thread('Prune the apples'); const x = thread('Ladders')
    const deep = [{ ...a, branchOf: under(b) }, b, { ...c, branchOf: under(a) }, { ...x, branchOf: under(c) }]
    expect(acyclic(deep), 'nothing to change: the same array').toBe(deep)
    expect(chain(deep, x.id)).toEqual([c.id, a.id, b.id])
    // X under A, A under B, B under C, C under A, the last one written later: only that link goes.
    const later = { ...under(a), at: '2026-12-02T11:00:00.000Z' }
    for (const order of [[0, 1, 2, 3], [3, 2, 1, 0], [2, 0, 3, 1]]) {
      const cyc = [{ ...x, branchOf: under(a) }, { ...a, branchOf: under(b) }, { ...b, branchOf: under(c) }, { ...c, branchOf: later }]
      const out = acyclic(order.map((i) => cyc[i]!))
      expect(parentOf(out, c.id)).toBeUndefined()
      expect(chain(out, x.id)).toEqual([a.id, b.id, c.id])
    }
    // Under itself (hand-edited): nothing.
    expect(parentOf(acyclic([{ ...a, branchOf: under(a) }]), a.id)).toBeUndefined()
  })

  it('withBranch (a move, the store\'s patch and open): what is below a thread goes with it, at any depth', () => {
    const all = Array.from({ length: 30 }, (_, i) => thread(`Bed ${i}`))
    let f = file(all)
    // Bed 1 under bed 0, bed 2 under bed 1, ... thirty levels, written from the bottom up.
    for (let i = all.length - 1; i > 0; i--) f = withBranch(f, all[i]!.id, branchFor(f, all[i]!.id, { id: all[i - 1]!.id, via: 'moved' }, 'human', AT), { by: 'human', at: AT })
    expect(chain(f, all[29]!.id)).toEqual(all.slice(0, 29).reverse().map((t) => t.id))
    // Bed 10 moves up under bed 2: everything below it follows, every other link as it was.
    f = withBranch(f, all[10]!.id, branchFor(f, all[10]!.id, { id: all[2]!.id, via: 'moved' }, 'human', AT), { by: 'human', at: AT })
    expect(chain(f, all[12]!.id)).toEqual([all[11]!.id, all[10]!.id, all[2]!.id, all[1]!.id, all[0]!.id])
    expect(chain(f, all[9]!.id)).toHaveLength(9)
  })

  it('branchFor refuses a move under itself or under anything below it, naming why, and writes nothing', () => {
    const a = thread('Apple trees'); const b = thread('Prune the apples', { branchOf: under(a) }); const c = thread('Ladders', { branchOf: under(b) }); const d = thread('Ladder feet', { branchOf: under(c) })
    const f = file([a, b, c, d])
    const move = (id: string, to: string) => () => branchFor(f, id, { id: to, via: 'moved' }, 'human', AT)
    expect(move(a.id, a.id)).toThrow(/cannot hang under itself/)
    expect(move(a.id, b.id)).toThrow(`${b.id} hangs under ${a.id} already: a thread never hangs under its own branch`)
    expect(move(a.id, d.id)).toThrow(`${d.id} hangs under ${a.id} already (through ${c.id}, ${b.id})`)
    // Up, across and down elsewhere are all fine.
    expect(move(d.id, a.id)()?.id).toBe(a.id)
    expect(move(b.id, a.id)()?.id).toBe(a.id)
  })

  it('branchesAfterMerge: the branches follow, and a thread merged into one below it leaves it its place', () => {
    const top = thread('Orchard'); const b = thread('Pear trees', { branchOf: under(top) }); const a = thread('Apple trees', { branchOf: under(b) }); const c = thread('Prune the apples', { branchOf: under(a) }); const d = thread('Ladders', { branchOf: under(b) })
    const f = file([top, b, a, c, d])
    // Into a sibling's place: B's branches under D, D where it was... below B, so it takes B's place.
    const intoD = mergeThreads(f, b.id, d.id, 'human', AT).file
    expect(parentOf(intoD, d.id)).toBe(top.id)
    expect(chain(intoD, c.id)).toEqual([a.id, d.id, top.id])
    // Into the deepest one: C is the parent now, A under it, nothing under itself and nothing left out.
    const intoC = mergeThreads(f, b.id, c.id, 'human', AT).file
    expect(parentOf(intoC, c.id)).toBe(top.id)
    expect(chain(intoC, a.id)).toEqual([c.id, top.id])
    expect(chain(intoC, d.id)).toEqual([c.id, top.id])
    // Into its parent: it stays where it is.
    const up = mergeThreads(f, a.id, b.id, 'human', AT).file
    expect(chain(up, c.id)).toEqual([b.id, top.id])
    // The review's case of 2026-12-02 on disk (C->A->B, B a top), B into C.
    const old = branchesAfterMerge([{ ...a, branchOf: under(b) }, thread('x'), { ...b, branchOf: undefined } as OrgThread, { ...c, branchOf: under(a) }], { id: b.id }, c.id)
    expect(noCycle(old)).toBe(true)
    expect(parentOf(old, a.id)).toBe(c.id)
    expect(parentOf(old, c.id)).toBeUndefined()
  })

  it('branchesAfterUnmerge: the merged thread\'s branches hang under it again, at their own depth, and no cycle is left', () => {
    const [a, b, x, p] = [thread('merged'), thread('kept'), thread('branch'), thread('parent')]
    const deep = thread('under the branch', { branchOf: under(x) })
    // Before the merge x hung under a, a under p; the merge hung x under b; taken back: under a again, with what is below it.
    const out = branchesAfterUnmerge([{ ...a, branchOf: under(p) }, b, { ...x, branchOf: under(b) }, p, deep], a.id, b.id, new Set([x.id]))
    expect(chain(out, deep.id)).toEqual([x.id, a.id, p.id])
    // A thread no longer under b is left alone, and b keeps the parent it got since.
    const since = branchesAfterUnmerge([a, { ...b, branchOf: under(p) }, { ...x, branchOf: under(p) }, p], a.id, b.id, new Set([x.id]))
    expect([parentOf(since, x.id), parentOf(since, b.id)]).toEqual([p.id, p.id])
    // Its parent was put under its branch since: the newest of those links goes, the others stand.
    const ring = branchesAfterUnmerge([{ ...a, branchOf: under(p) }, b, { ...x, branchOf: under(b) }, { ...p, branchOf: { ...under(x), at: '2026-12-03T10:00:00.000Z' } }], a.id, b.id, new Set([x.id]))
    expect(noCycle(ring)).toBe(true)
    expect(chain(ring, x.id)).toEqual([a.id, p.id])
  })

  it('a merge taken back gives every thread its own place in the tree again, whichever level it went into', () => {
    const top = thread('Garden'); const b = thread('Pear trees', { branchOf: under(top) }); const a = thread('Apple trees', { branchOf: under(b) }); const c = thread('Prune the apples', { branchOf: under(a) }); const d = thread('Ladders', { branchOf: under(top) })
    const f = file([top, b, a, c, d])
    const links = (x: ThreadsFile) => Object.fromEntries([top, b, a, c, d].map((t) => [t.title, parentOf(x, t.id)]))
    for (const [from, into] of [[b, c], [b, a], [a, b], [b, d], [top, c]] as const) {
      const merged = mergeThreads(f, from.id, into.id, 'human', AT, { undo: true }).file
      expect(noCycle(merged.threads)).toBe(true)
      expect(links(unmergeThread(merged, into.id, from.id, 'human', AT)!.file), `${from.title} into ${into.title}`).toEqual(links(f))
    }
  })

  it('a merge taken back after its parent was merged too hangs the thread under that parent as it is named now', () => {
    const p = thread('Pear trees'); const q = thread('Fruit'); const c = thread('Prune the pears', { branchOf: under(p) }); const k = thread('Ladders')
    let f = mergeThreads(file([p, q, c, k]), c.id, k.id, 'human', AT, { undo: true }).file
    f = mergeThreads(f, p.id, q.id, 'human', AT, { undo: true }).file
    expect(parentOf(unmergeThread(f, k.id, c.id, 'human', AT)!.file, c.id)).toBe(q.id)
    // Its parent went into the thread it comes out of: under that one.
    f = mergeThreads(mergeThreads(file([p, q, c, k]), c.id, k.id, 'human', AT, { undo: true }).file, p.id, k.id, 'human', AT, { undo: true }).file
    expect(parentOf(unmergeThread(f, k.id, c.id, 'human', AT)!.file, c.id)).toBe(k.id)
  })

  it('nameParent: the threads take what is below them along; renameParent renames its thread and every branch', () => {
    const a = thread('Apple trees'); const c = thread('Prune the apples', { branchOf: under(a) })
    const r = nameParent(file([a, c]), 'Orchard', [a.id], 'human', AT, 'moved', 'th-aaaaaaaaaaaa')
    expect(chain(r.file, c.id)).toEqual([a.id, 'th-aaaaaaaaaaaa'])
    // A thread and its own branch, both named: each hangs right under it.
    const both = nameParent(file([a, c]), 'Orchard', [a.id, c.id], 'human', AT, 'moved', 'th-aaaaaaaaaaaa')
    expect(chain(both.file, c.id)).toEqual(['th-aaaaaaaaaaaa'])
    const renamed = renameParent(r.file, r.parent.id, 'The orchard', 'human', AT)
    expect(renamed.parent).toEqual({ id: r.parent.id, name: 'The orchard' })
    expect(renamed.file.threads.find((t) => t.id === r.parent.id)?.title).toBe('The orchard')
    expect(renamed.file.threads.find((t) => t.id === a.id)?.branchOf?.name).toBe('The orchard')
    expect(chain(renamed.file, c.id)).toEqual([a.id, r.parent.id])
    expect(() => renameParent(r.file, a.id, 'x', 'human', AT)).toThrow(/takes its title with thread_update/)
    expect(() => renameParent(r.file, 'tp-0000000000ff', 'x', 'human', AT)).toThrow(/No named parent/)
    // The grouping parent is a thread like any other: it goes under a parent, and never under its own branch.
    const top = thread('Garden')
    const withTop = { ...r.file, threads: [...r.file.threads, top] }
    expect(branchFor(withTop, r.parent.id, { id: top.id, via: 'said' }, 'agent', AT)?.id).toBe(top.id)
    expect(() => branchFor(withTop, r.parent.id, { id: c.id, via: 'said' }, 'agent', AT)).toThrow(/hangs under th-aaaaaaaaaaaa already/)
  })

  it('splitBranch: the split thread hangs under its source, a branch too', () => {
    threadsLayersFlag.set(true)
    const a = thread('Apple trees'); const c = thread('Prune the apples', { branchOf: under(a) })
    c.messages.push({ id: 'tm-0000000000ff', at: AT, text: 'and the cherry tree?', via: 'chat' })
    const r = splitThreadMessage(file([a, c]), c.id, 'tm-0000000000ff', 'human', AT)
    expect(chain(splitBranch(r.file, r.thread.id, c.id, 'human', AT), r.thread.id)).toEqual([c.id, a.id])
  })

  it('branchFor refuses a closed parent; an open one under a closed one takes it, and so does one that only groups', () => {
    const a = thread('Apple trees', { closed: { how: 'acked', at: AT, by: 'human' } }); const c = thread('Prune the apples', { branchOf: under(a) }); const x = thread('Ladders')
    const f = file([a, c, x])
    expect(() => branchFor(f, x.id, { id: a.id, via: 'moved' }, 'human', AT)).toThrow(/closed/)
    expect(branchFor(f, x.id, { id: c.id, via: 'moved' }, 'human', AT)?.id).toBe(c.id)
    // His Undo puts it back where it was, closed or not.
    expect(branchFor(f, x.id, { id: a.id, via: 'moved', back: true }, 'human', AT)?.id).toBe(a.id)
    // A split's source may be closed: it still came out of it.
    expect(branchFor(f, x.id, { id: a.id, via: 'split' }, 'human', AT)?.id).toBe(a.id)
    const g = nameParent(file([c, x]), 'Orchard', [c.id], 'agent', AT, 'said')
    expect(branchFor(g.file, x.id, { id: g.parent.id, via: 'said' }, 'agent', AT)?.id).toBe(g.parent.id)
  })
})

describe('a parent that only groups', () => {
  const LATER = '2026-12-05T10:00:00.000Z'
  const past = new Date(Date.parse(LATER) + CLOSED_KEEP_MS + 60_000).toISOString()

  it('is a closed thread with no message, and is kept while a thread is under it, then for a closed thread\'s week', () => {
    const a = thread('Apple trees'); const b = thread('Pear trees')
    const r = nameParent(file([a, b]), 'Orchard', [a.id, b.id], 'agent', AT, 'said')
    let f = parentsKept(r.file, true, AT)
    const group = () => f.threads.find((t) => t.id === r.parent.id)
    expect(isGroupThread(group()!)).toBe(true)
    expect(group()).toMatchObject({ title: 'Orchard', holds: true, closed: { how: 'acked' } })
    expect(sweepClosed(f, past).dropped).toBe(0)
    expect(normalizeThreads(JSON.parse(JSON.stringify(f)), 'orchard-lead').threads.find((t) => t.id === r.parent.id)).toEqual(group())
    // The first leaves, then the last: it stays, Done, and its week runs from then.
    f = parentsKept(withBranch(f, a.id, null, { by: 'agent', at: LATER }), true, LATER)
    expect(group()?.holds).toBe(true)
    f = parentsKept(withBranch(f, b.id, null, { by: 'agent', at: LATER }), true, LATER)
    expect(group()).toMatchObject({ closed: { at: AT }, heldUntil: LATER })
    expect(group()?.holds).toBeUndefined()
    expect(sweepClosed(f, LATER).dropped).toBe(0)
    expect(sweepClosed(f, past).dropped).toBe(1)
  })

  it('a closed thread in the middle of a chain is kept past its week too, its own close time unchanged', () => {
    const top = thread('Garden'); const mid = thread('Orchard', { branchOf: under(top), closed: { how: 'acked', at: AT, by: 'human' } }); const leaf = thread('Apple trees', { branchOf: under(mid) })
    const f = parentsKept(file([top, mid, leaf]), true, LATER)
    expect(sweepClosed(f, past).dropped).toBe(0)
    expect(f.threads.find((t) => t.id === mid.id)?.closed?.at).toBe(AT)
    expect(parentsKept(f, true, LATER), 'nothing to change: the same file').toBe(f)
    // Switch off, or not read yet at a boot: a write then never takes the mark, so nothing is deleted for good.
    expect(parentsKept(f, false, LATER)).toBe(f)
    // No mark stored (a copy an older release wrote): the links say it, in every write's own prune too.
    const unmarked = file([top, mid, leaf])
    expect(sweepClosed(unmarked, past).dropped).toBe(0)
    expect(splitThreadMessage(parentsKept(file([{ ...top, messages: [...top.messages, { ...leaf.messages[0]!, id: 'tm-0000000000ff', text: 'And the pears?' }] }, mid, leaf]), false, past), top.id, 'tm-0000000000ff', 'human', past).file.threads.some((t) => t.id === mid.id)).toBe(true)
    // Nothing under it any more: a full week from then, its own close time as it was; put back under it, the mark is as it was.
    const past8 = new Date(Date.parse(LATER) + CLOSED_KEEP_MS - 60_000).toISOString()
    const freed = parentsKept(withBranch(f, leaf.id, null, { by: 'human', at: LATER }), true, LATER)
    expect(freed.threads.find((t) => t.id === mid.id)).toMatchObject({ closed: { at: AT }, heldUntil: LATER })
    expect([sweepClosed(freed, past8).dropped, sweepClosed(freed, past).dropped]).toEqual([0, 1])
    const back = parentsKept(withBranch(freed, leaf.id, branchFor(freed, leaf.id, { id: mid.id, via: 'moved', back: true }, 'human', AT), { by: 'human', at: LATER }), true, past8)
    expect(back.threads.find((t) => t.id === mid.id)).toEqual(f.threads.find((t) => t.id === mid.id))
    // The cap of closed threads takes none freed this week.
    const many = Array.from({ length: CLOSED_KEPT + 5 }, (_, i) => thread(`Seed packet ${i}`, { closed: { how: 'acked', at: LATER, by: 'human' } }))
    expect(sweepClosed({ ...freed, threads: [...freed.threads, ...many] }, LATER).file.threads.some((t) => t.id === mid.id)).toBe(true)
  })

  it('a named parent from before (a name on its branches) becomes its thread at the next write, its old id still naming it', () => {
    const tp = 'tp-aaaaaaaaaaaa'
    const link = (at: string, name: string): ThreadBranchOf => ({ id: tp, name, by: 'task:orchard-lead', at, via: 'said' })
    const a = thread('Apple trees', { branchOf: link(AT, 'Fruit') }); const b = thread('Pear trees', { branchOf: link(LATER, 'Orchard') }); const c = thread('Ladders', { branchOf: under(a) })
    expect(parentsKept(file([a, b, c]), false, LATER).threads, 'switch off: as today').toHaveLength(3)
    const f = parentsKept(file([a, b, c]), true, LATER)
    const g = f.threads.find((t) => t.group)!
    expect(g).toMatchObject({ title: 'Orchard', was: [tp], holds: true })
    expect(threadIdNow(f, tp)).toBe(g.id)
    expect(chain(f, c.id)).toEqual([a.id, g.id])
    expect(f.threads.find((t) => t.id === b.id)?.branchOf).toEqual({ ...link(LATER, 'Orchard'), id: g.id })
    // A write that still says the old id goes under it.
    const x = thread('Water the trees')
    expect(branchFor({ threads: [...f.threads, x] }, x.id, { id: tp, via: 'said' }, 'agent', LATER)?.id).toBe(g.id)
    expect(renameParent(f, tp, 'The orchard', 'agent', LATER).parent.id).toBe(g.id)
    expect(parentsKept(f, true, LATER)).toBe(f)
    // A merge from before, taken back, brings the old id again: the same thread, never a second one.
    const again = parentsKept({ ...f, threads: [...f.threads, { ...x, branchOf: link(AT, 'Fruit') }] }, true, LATER)
    expect([again.threads.filter((t) => t.group).length, parentOf(again, x.id)]).toEqual([1, g.id])
  })
})

describe('the read is linear in the threads', () => {
  /** Many threads under many named parents: the shape that was quadratic. */
  function orchard(count: number): OrgThread[] {
    return Array.from({ length: count }, (_, i) => thread(`Tree ${i}`, { branchOf: { id: `tp-${(i % 200).toString(16).padStart(12, '0')}`, name: `Row ${i % 200}`, by: 'human', at: AT } }))
  }
  /**
   * The work threadParents does, counted, never timed (a clock reads slow under load): every field it
   * reads off a thread, through a Proxy. A quadratic read (each thread scanning the others) reads the
   * others' fields once per thread, so the count grows with the square of the threads.
   */
  const reads = (threads: OrgThread[], read: (ts: OrgThread[]) => unknown = threadParents) => {
    let count = 0
    const counted = threads.map((t) => new Proxy(t, { get(target, key, receiver) { count++; return Reflect.get(target, key, receiver) } }))
    read(counted)
    return count
  }
  it('eight times the threads read eight times the fields (quadratic would read sixty-four times)', () => {
    const small = reads(orchard(1_000))
    const big = reads(orchard(8_000))
    expect(small).toBeGreaterThan(1_000)
    // Linear: the same fields per thread at both sizes, within a small constant for the shared names.
    expect(big / small).toBeLessThan(9)
    expect(big / small).toBeGreaterThan(7)
  })
  it('one chain as deep as the list is long costs what as many threads side by side do (a walk per thread would read them all again)', () => {
    const line = (count: number) => { const ts = Array.from({ length: count }, (_, i) => thread(`Step ${i}`)); return ts.map((t, i) => (i ? { ...t, branchOf: under(ts[i - 1]!) } : t)) }
    for (const read of [threadParents, rootParents, layerTree] as Array<(ts: OrgThread[]) => unknown>) {
      const [small, big] = [reads(line(500), read), reads(line(4_000), read)]
      expect(big / small).toBeLessThan(9)
    }
    const deep = line(4_000)
    expect(rootParents(deep).get(deep[3_999]!.id)?.id).toBe(deep[0]!.id)
  })
})

describe('what is read of one thread is its own line of the tree', () => {
  const top = thread('Garden'); const mid = thread('Orchard', { branchOf: under(top) }); const leaf = thread('Apple trees', { branchOf: under(mid) }); const twig = thread('Prune the apples', { branchOf: under(leaf) })
  const beside = thread('Ladders', { branchOf: under(top) }); const other = thread('Fence')
  const all = [other, twig, beside, top, leaf, mid]
  it('linesOf: everything above it and below it, in the list\'s order, none of what is beside it', () => {
    expect(linesOf(all, [leaf.id]).map((t) => t.title)).toEqual(['Prune the apples', 'Garden', 'Apple trees', 'Orchard'])
    expect(linesOf(all, [top.id])).toEqual(all.filter((t) => t !== other))
    expect(linesOf(all, [beside.id, leaf.id])).toEqual(all.filter((t) => t !== other))
    expect(linesOf(all, [other.id, 'th-0000000000fe'])).toEqual([other])
    const a = thread('A'); const b = thread('B', { branchOf: under(a) }); const ring = [{ ...a, branchOf: under(b) }, b]
    expect(linesOf(ring, [b.id]), 'a cycle on disk ends').toEqual(ring)
  })
  it('openSubCards: the open threads at any depth, through a closed one', () => {
    const shut = { how: 'acked', at: AT, by: 'human' } as const
    const f = all.map((t) => (t === mid || t === leaf ? { ...t, closed: shut } : t))
    expect(openSubCards(f, top.id).sort()).toEqual([beside.id, twig.id].sort())
    expect(openSubCards(f, mid.id)).toEqual([twig.id])
    expect(openSubCards(f, twig.id)).toEqual([])
    // Read once for a whole pass: the same answer for every thread.
    expect([...withOpenSubCards(f)].sort()).toEqual(f.filter((t) => openSubCards(f, t.id).length).map((t) => t.id).sort())
  })
})

/**
 * His no is final (rule 10, experiment threads_layers_auto): every writer that moves a thread off its
 * parent by his hand, or off a parent Walnut placed by anyone's, records it on the thread, and
 * Walnut's own writer (applyAutoPlans) never places a thread he took out, nor one whose parent a
 * session, he or a split gave it, nor one that is a parent itself. A parent that reads as Walnut's
 * is written only with Walnut's key (WALNUT_PLACES): every writer of branchOf ends in withBranch or
 * is listed in WRITERS above, withBranch refuses such a parent without the key however it is spelled,
 * and the key's holders are listed here.
 */
describe('his no is final, and Walnut writes its parents in one place', () => {
  /** Who holds Walnut's key, and why. A new holder fails here until it is listed. */
  const KEY_HOLDERS: Record<string, string> = {
    'src/core/org/thread-layers.ts': 'the key itself, and withBranch and nameParent, which ask for it',
    'src/core/org/thread-layers-auto-rules.ts': 'applyAutoPlans: Walnut\'s one writer of its own parents',
    'src/core/org/thread-change-undo.ts': 'regrouped: his Undo of a move puts back the parent Walnut had given the thread before it, as Walnut\'s (by him alone)',
    'src/core/org/threads-store.ts': 'patchThread: the Undo of a take-out puts Walnut\'s placement back as it was (the route takes via walnut only with by Walnut)',
  }
  it('only the listed holders use Walnut\'s key', () => {
    const found = walk('src').filter((f) => fs.readFileSync(f, 'utf8').split('\n').some((l) => !/^\s*(\/\/|\*)/.test(l) && /\bWALNUT_PLACES\b/.test(l)))
    expect(found.sort(), 'a new writer of Walnut\'s own parents: go through applyAutoPlans (thread-layers-auto-rules.ts), which places at depth 1 and keeps his no').toEqual(Object.keys(KEY_HOLDERS).sort())
  })

  it('a parent that reads as Walnut\'s is refused without the key, however it is spelled', () => {
    const a = thread('Apple trees'); const c = thread('Prune the apples')
    const spelled = ['wal' + 'nut'].join('') as ThreadBranchOf['via']
    for (const branch of [
      { id: a.id, by: 'agent', at: AT, via: spelled },
      // No via, by Walnut: reads as Walnut's (an older version's copy), so it needs the key too.
      { id: a.id, by: 'agent', at: AT },
      { id: a.id, by: 'human', at: AT, via: spelled },
    ] as ThreadBranchOf[]) {
      expect(() => withBranch(file([a, c]), c.id, branch, { by: 'agent', at: AT }), JSON.stringify(branch)).toThrow(/Only Walnut's own reading/)
      expect(withBranch(file([a, c]), c.id, branch, { by: 'agent', at: AT, walnut: WALNUT_PLACES }).threads.find((t) => t.id === c.id)?.branchOf?.id).toBe(a.id)
    }
    expect(() => nameParent(file([a, c]), 'Orchard', [c.id], 'agent', AT, spelled)).toThrow(/Only Walnut's own reading/)
    // A session's own parent needs no key.
    expect(withBranch(file([a, c]), c.id, { id: a.id, by: 'agent', at: AT, via: 'said' }, { by: 'agent', at: AT }).threads.find((t) => t.id === c.id)?.branchOf?.via).toBe('said')
  })

  it('his take-out of a parent someone else gave it records his no; his Undo of his own move, and a session\'s take-out of a parent not Walnut\'s, do not', () => {
    const said = (p: { id: string }): ThreadBranchOf => ({ id: p.id, by: 'task:orchard-lead', at: AT, via: 'said' })
    const a = thread('Apple trees'); const c = thread('Prune the apples', { branchOf: said(a) }); const d = thread('Pick the apples', { branchOf: said(a) })
    const out = withBranch(file([a, c, d]), c.id, null, { by: 'human', at: AT })
    expect(out.threads.find((t) => t.id === c.id)?.branchRefused?.apart.sort()).toEqual([a.id, d.id].sort())
    const named = nameParent(file([a, c, d]), 'Orchard', [c.id], 'human', AT, 'moved', 'th-bbbbbbbbbbbb').file
    expect(named.threads.find((t) => t.id === c.id)?.branchRefused?.apart).toContain(a.id)
    for (const by of ['agent', 'task:orchard-lead'] as const) expect(withBranch(file([a, c, d]), c.id, null, { by, at: AT }).threads.find((t) => t.id === c.id)?.branchRefused).toBeUndefined()
    // He moved it under a parent (one Walnut named, say), then took that back: no no he never said.
    const mine = thread('Ladders', { branchOf: { id: 'tp-cccccccccccc', name: 'Orchard', by: 'human', at: AT, via: 'moved' } })
    const walnuts = thread('Pears', { branchOf: { id: 'tp-cccccccccccc', name: 'Orchard', by: 'agent', at: AT, via: 'walnut' } })
    expect(withBranch(file([mine, walnuts]), mine.id, null, { by: 'human', at: AT }).threads.find((t) => t.id === mine.id)?.branchRefused).toBeUndefined()
  })

  it('Walnut\'s writer places none of a refused, a final, or a parent thread, and always at depth 1', () => {
    // The node's own subjects, no words of his (a thread of his words is placed by the agent alone: mayAutoPlace).
    const own = { messages: [] }
    const a = thread('Apple trees', own); const b = thread('Pear trees', own)
    const refused = thread('Ladders', { ...own, branchRefused: { at: AT, apart: [] } })
    const said = thread('Prune the pears', { ...own, branchOf: { ...under(b), via: 'said' } })
    const split = thread('Pick the pears', { ...own, branchOf: { ...under(b), via: 'split' } })
    const x = thread('Water the trees', own)
    const f = file([a, b, refused, said, split, x])
    const r = applyAutoPlans(f, [{ under: a.id, threads: [refused.id, said.id, split.id, b.id, x.id], why: '' }], AT)
    // b is a parent (said and split hang under it); only x goes, under a.
    expect(r.placed).toEqual([{ parent: a.id, threads: [x.id] }])
    expect(chain(r.file, x.id)).toEqual([a.id])
    // Under a branch: on its root.
    const r2 = applyAutoPlans(f, [{ under: said.id, threads: [x.id], why: '' }], AT)
    expect(chain(r2.file, x.id)).toEqual([b.id])
    // Under a thread three levels down, and into a parent that only groups: right under the top each time.
    const deep = thread('Loppers', { branchOf: { ...under(said), via: 'said' } })
    expect(chain(applyAutoPlans({ ...f, threads: [...f.threads, deep] }, [{ under: b.id, threads: [x.id], why: '' }], AT).file, x.id)).toEqual([b.id])
    const y = thread('Rake the leaves', own)
    const g = applyAutoPlans(file([x, y, refused]), [{ name: 'Orchard', threads: [x.id, y.id], why: '' }], AT)
    const z = thread('Net the cherries', own)
    const more = applyAutoPlans({ ...g.file, threads: [...g.file.threads, z] }, [{ under: g.placed[0]!.parent, threads: [z.id], why: '' }], AT)
    expect(chain(more.file, z.id)).toEqual([g.placed[0]!.parent])
  })
})
