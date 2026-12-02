/**
 * Threads under a parent stay one level deep on disk, and no write makes a cycle (2026-12-02 review:
 * C under A, then A under B stored C->A->B; merging B into C wrote A->C and C->A).
 *
 * The class: every place in src/ that writes a thread's `branchOf`. Each is found from the source
 * (WRITERS lists them; a new one fails here until it is listed and driven below), and each writer is
 * driven into the two cases: a chain (a thread with branches goes under a new parent: its branches go
 * with it, to the new root) and a cycle (a branch whose parent would be itself loses its parent).
 * Plus the read's cost: threadParents is linear in the threads.
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { branchesAfterMerge, branchFor, nameParent, oneLevel, renameParent, splitBranch, withBranch, type ThreadBranchOf } from '../../../src/core/org/thread-layers.js'
import { threadsLayersFlag } from '../../../src/core/org/thread-layers-switch.js'
import { threadParents } from '../../../src/core/org/thread-layers-view.js'
import { applyAutoPlans } from '../../../src/core/org/thread-layers-auto-rules.js'
import { mergeThreads, splitThreadMessage, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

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
/** No stored parent has a parent of its own, and nothing hangs under itself. */
function flat(threads: OrgThread[]): boolean {
  const byId = new Map(threads.map((t) => [t.id, t]))
  return threads.every((t) => !t.branchOf || (t.branchOf.id !== t.id && !byId.get(t.branchOf.id)?.branchOf))
}

afterEach(() => { threadsLayersFlag.forget() })

/**
 * Every file of src/ that writes `branchOf` (an object key or a spread of it), with what it writes.
 * Reads (`t.branchOf?.id`) are not writes.
 */
const WRITERS: Record<string, string> = {
  'src/core/org/thread-layers.ts': 'the writers themselves: oneLevel, withBranch, nameParent, renameParent, branchesAfterMerge, splitBranch (each ends one level deep; withBranch takes who wrote it on every call and records his no, hisNo)',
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

describe('every writer of branchOf keeps one level and makes no cycle', () => {
  it('the writers are the listed ones', () => {
    const found = walk('src').filter((f) => fs.readFileSync(f, 'utf8').split('\n').some((l) => !/^\s*(\/\/|\*)/.test(l) && WRITE.test(l.replace(/'[^']*'|`[^`]*`/g, ''))))
    expect(found.sort(), 'a new writer of branchOf: list it in WRITERS and drive it below').toEqual(Object.keys(WRITERS).sort())
  })

  it('oneLevel: a chain hangs on its root, a cycle loses its parent, a cycle above a branch leaves it under the cycle\'s member', () => {
    const a = thread('Apple trees'); const b = thread('Pear trees'); const c = thread('Prune the apples')
    // C under A, A under B: an older chain.
    const chain = oneLevel([{ ...a, branchOf: under(b) }, b, { ...c, branchOf: under(a) }])
    expect(parentOf(chain, c.id)).toBe(b.id)
    expect(chain.find((t) => t.id === c.id)?.branchOf?.name).toBe('Pear trees')
    expect(flat(chain)).toBe(true)
    // A and C under each other.
    const cyc = oneLevel([{ ...a, branchOf: under(c) }, { ...c, branchOf: under(a) }])
    expect(cyc.every((t) => !t.branchOf)).toBe(true)
    // X under A, A and B under each other: A and B lose theirs, X stays under A.
    const x = thread('Ladders')
    const above = oneLevel([{ ...x, branchOf: under(a) }, { ...a, branchOf: under(b) }, { ...b, branchOf: under(a) }])
    expect(parentOf(above, x.id)).toBe(a.id)
    expect(flat(above)).toBe(true)
    // Nothing to change: the same array.
    const same = [a, { ...c, branchOf: under(a) }]
    expect(oneLevel(same)).toBe(same)
  })

  it('withBranch (a move, the store\'s patch and open): a thread with branches takes them to its new root', () => {
    const a = thread('Apple trees'); const b = thread('Pear trees'); const c = thread('Prune the apples', { branchOf: under(a) })
    const f = withBranch(file([a, b, c]), a.id, branchFor(file([a, b, c]), a.id, { id: b.id, via: 'moved' }, 'human', AT), { by: 'human', at: AT })
    expect(parentOf(f, a.id)).toBe(b.id)
    expect(parentOf(f, c.id)).toBe(b.id)
    expect(flat(f.threads)).toBe(true)
    // The review's case, then the merge: no cycle.
    const merged = mergeThreads(f, b.id, c.id, 'human', AT).file
    expect(flat(merged.threads)).toBe(true)
    expect(parentOf(merged, a.id)).toBe(c.id)
    expect(parentOf(merged, c.id)).toBeUndefined()
  })

  it('branchesAfterMerge on an older chain (C->A->B on disk), merging B into C: no cycle', () => {
    const a = thread('Apple trees'); const b = thread('Pear trees'); const c = thread('Prune the apples')
    const out = branchesAfterMerge([{ ...a, branchOf: under(b) }, b, { ...c, branchOf: under(a) }], b.id, c.id)
    expect(flat(out)).toBe(true)
    expect(parentOf(out, a.id)).toBe(c.id)
    expect(parentOf(out, c.id)).toBeUndefined()
  })

  it('nameParent: a thread with branches under a named parent takes them along; renameParent keeps one level', () => {
    const a = thread('Apple trees'); const c = thread('Prune the apples', { branchOf: under(a) })
    const r = nameParent(file([a, c]), 'Orchard', [a.id], 'human', AT, 'moved', 'tp-aaaaaaaaaaaa')
    expect(parentOf(r.file, c.id)).toBe('tp-aaaaaaaaaaaa')
    expect(r.file.threads.find((t) => t.id === c.id)?.branchOf?.name).toBe('Orchard')
    expect(flat(r.file.threads)).toBe(true)
    // Its own branch under its own name would be a cycle: none is written.
    const again = nameParent(r.file, 'Orchard', [a.id, c.id], 'human', AT, 'moved', 'tp-aaaaaaaaaaaa')
    expect(flat(again.file.threads)).toBe(true)
    const renamed = renameParent(r.file, 'tp-aaaaaaaaaaaa', 'The orchard', 'human', AT)
    expect(flat(renamed.threads)).toBe(true)
  })

  it('splitBranch: the split thread hangs under its source\'s root, never under a branch', () => {
    threadsLayersFlag.set(true)
    const a = thread('Apple trees'); const c = thread('Prune the apples', { branchOf: under(a) })
    c.messages.push({ id: 'tm-0000000000ff', at: AT, text: 'and the cherry tree?', via: 'chat' })
    const r = splitThreadMessage(file([a, c]), c.id, 'tm-0000000000ff', 'human', AT)
    const f = splitBranch(r.file, r.thread.id, c.id, 'human', AT)
    expect(parentOf(f, r.thread.id)).toBe(a.id)
    expect(flat(f.threads)).toBe(true)
  })

  it('branchFor refuses a closed parent, named or reached through one of its branches', () => {
    const a = thread('Apple trees', { closed: { how: 'acked', at: AT, by: 'human' } }); const c = thread('Prune the apples', { branchOf: under(a) }); const x = thread('Ladders')
    expect(() => branchFor(file([a, c, x]), x.id, { id: a.id, via: 'moved' }, 'human', AT)).toThrow(/closed/)
    expect(() => branchFor(file([a, c, x]), x.id, { id: c.id, via: 'moved' }, 'human', AT)).toThrow(/closed/)
    // A split's source may be closed: it still came out of it.
    expect(branchFor(file([a, c, x]), x.id, { id: c.id, via: 'split' }, 'human', AT)?.id).toBe(a.id)
  })
})

describe('the read is linear in the threads', () => {
  /** Many threads under many named parents: the shape that was quadratic. */
  function orchard(count: number): OrgThread[] {
    return Array.from({ length: count }, (_, i) => thread(`Tree ${i}`, { branchOf: { id: `tp-${(i % 200).toString(16).padStart(12, '0')}`, name: `Row ${i % 200}`, by: 'human', at: AT } }))
  }
  const best = (threads: OrgThread[]) => {
    let ms = Infinity
    for (let i = 0; i < 5; i++) { const t0 = performance.now(); threadParents(threads); ms = Math.min(ms, performance.now() - t0) }
    return ms
  }
  it('eight times the threads take far less than sixty-four times as long (quadratic would)', () => {
    const small = orchard(1_000)
    const big = orchard(8_000)
    best(small) // warm
    const ratio = best(big) / Math.max(best(small), 0.05)
    expect(ratio).toBeLessThan(24)
    // And 8,000 threads read well inside a frame's budget on any machine.
    expect(best(big)).toBeLessThan(100)
  })
})

/**
 * His no is final (rule 10, experiment threads_layers_auto): every writer that moves a thread off its
 * parent by his hand records it on the thread, and Walnut's own writer (applyAutoPlans, the one place
 * `via` walnut is written) never places a thread he took out, nor one whose parent a session, he or a
 * split gave it, nor one that is a parent itself.
 */
describe('his no is final, and Walnut writes its parents in one place', () => {
  /** A write of Walnut's own `via`: the literal, or the constant that holds it. */
  const AUTO_WRITE = /\bvia:\s*(?:'walnut'|AUTO_VIA)\b/
  it('only applyAutoPlans writes via walnut', () => {
    const found = walk('src').filter((f) => fs.readFileSync(f, 'utf8').split('\n').some((l) => !/^\s*(\/\/|\*)/.test(l) && AUTO_WRITE.test(l)))
    expect(found, 'a new writer of Walnut\'s own parents: go through applyAutoPlans (thread-layers-auto-rules.ts), which keeps one level and his no').toEqual(['src/core/org/thread-layers-auto-rules.ts'])
  })

  it('withBranch and nameParent by his hand record his no; Walnut\'s and a session\'s writes do not', () => {
    const a = thread('Apple trees'); const c = thread('Prune the apples', { branchOf: under(a) }); const d = thread('Pick the apples', { branchOf: under(a) })
    const out = withBranch(file([a, c, d]), c.id, null, { by: 'human', at: AT })
    expect(out.threads.find((t) => t.id === c.id)?.branchRefused?.apart.sort()).toEqual([a.id, d.id].sort())
    const named = nameParent(file([a, c, d]), 'Orchard', [c.id], 'human', AT, 'moved', 'tp-bbbbbbbbbbbb').file
    expect(named.threads.find((t) => t.id === c.id)?.branchRefused?.apart).toContain(a.id)
    for (const by of ['agent', 'task:orchard-lead'] as const) expect(withBranch(file([a, c, d]), c.id, null, { by, at: AT }).threads.find((t) => t.id === c.id)?.branchRefused).toBeUndefined()
  })

  it('Walnut\'s writer places none of a refused, a final, or a parent thread, and keeps one level', () => {
    const a = thread('Apple trees'); const b = thread('Pear trees')
    const refused = thread('Ladders', { branchRefused: { at: AT, apart: [] } })
    const said = thread('Prune the pears', { branchOf: { ...under(b), via: 'said' } })
    const split = thread('Pick the pears', { branchOf: { ...under(b), via: 'split' } })
    const x = thread('Water the trees')
    const f = file([a, b, refused, said, split, x])
    const r = applyAutoPlans(f, [{ under: a.id, threads: [refused.id, said.id, split.id, b.id, x.id], why: '' }], AT)
    // b is a parent (said and split hang under it); only x goes, under a.
    expect(r.placed).toEqual([{ parent: a.id, threads: [x.id] }])
    expect(flat(r.file.threads)).toBe(true)
    // Under a branch: on its root.
    const r2 = applyAutoPlans(f, [{ under: said.id, threads: [x.id], why: '' }], AT)
    expect(parentOf(r2.file, x.id)).toBe(b.id)
    expect(flat(r2.file.threads)).toBe(true)
  })
})
