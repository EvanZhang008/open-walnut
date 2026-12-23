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
import { branchesAfterMerge, branchesAfterUnmerge, branchFor, nameParent, oneLevel, renameParent, splitBranch, WALNUT_PLACES, withBranch, type ThreadBranchOf } from '../../../src/core/org/thread-layers.js'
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
  'src/core/org/thread-layers.ts': 'the writers themselves: oneLevel, withBranch, nameParent, renameParent, branchesAfterMerge, branchesAfterUnmerge, splitBranch (each ends one level deep; withBranch takes who wrote it on every call and records his no, hisNo)',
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

  it('branchesAfterUnmerge hangs the merged thread\'s branches under it again, one level even when the kept thread got a parent since', () => {
    const [a, b, x, p] = [thread('merged'), thread('kept'), thread('branch'), thread('parent')]
    // Before the merge x hung under a; the merge hung it under b; the merge taken back: under a again.
    const out = branchesAfterUnmerge([a, b, { ...x, branchOf: under(b) }], a.id, b.id, new Set([x.id]))
    expect(parentOf(out, x.id)).toBe(a.id)
    expect(flat(out)).toBe(true)
    // A branch hung under b since the merge stays there, and a thread no longer under b is left alone.
    const since = branchesAfterUnmerge([a, { ...b, branchOf: under(p) }, { ...x, branchOf: under(p) }, p], a.id, b.id, new Set([x.id]))
    expect(parentOf(since, x.id)).toBe(p.id)
    expect(flat(since)).toBe(true)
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
  /**
   * The work threadParents does, counted, never timed (a clock reads slow under load): every field it
   * reads off a thread, through a Proxy. A quadratic read (each thread scanning the others) reads the
   * others' fields once per thread, so the count grows with the square of the threads.
   */
  const reads = (threads: OrgThread[]) => {
    let count = 0
    const counted = threads.map((t) => new Proxy(t, { get(target, key, receiver) { count++; return Reflect.get(target, key, receiver) } }))
    threadParents(counted)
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
    'src/core/org/threads-store.ts': 'patchThread: the Undo of a take-out puts Walnut\'s placement back as it was (the route takes via walnut only with by Walnut)',
  }
  it('only the listed holders use Walnut\'s key', () => {
    const found = walk('src').filter((f) => fs.readFileSync(f, 'utf8').split('\n').some((l) => !/^\s*(\/\/|\*)/.test(l) && /\bWALNUT_PLACES\b/.test(l)))
    expect(found.sort(), 'a new writer of Walnut\'s own parents: go through applyAutoPlans (thread-layers-auto-rules.ts), which keeps one level and his no').toEqual(Object.keys(KEY_HOLDERS).sort())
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
    const named = nameParent(file([a, c, d]), 'Orchard', [c.id], 'human', AT, 'moved', 'tp-bbbbbbbbbbbb').file
    expect(named.threads.find((t) => t.id === c.id)?.branchRefused?.apart).toContain(a.id)
    for (const by of ['agent', 'task:orchard-lead'] as const) expect(withBranch(file([a, c, d]), c.id, null, { by, at: AT }).threads.find((t) => t.id === c.id)?.branchRefused).toBeUndefined()
    // He moved it under a parent (one Walnut named, say), then took that back: no no he never said.
    const mine = thread('Ladders', { branchOf: { id: 'tp-cccccccccccc', name: 'Orchard', by: 'human', at: AT, via: 'moved' } })
    const walnuts = thread('Pears', { branchOf: { id: 'tp-cccccccccccc', name: 'Orchard', by: 'agent', at: AT, via: 'walnut' } })
    expect(withBranch(file([mine, walnuts]), mine.id, null, { by: 'human', at: AT }).threads.find((t) => t.id === mine.id)?.branchRefused).toBeUndefined()
  })

  it('Walnut\'s writer places none of a refused, a final, or a parent thread, and keeps one level', () => {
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
    expect(flat(r.file.threads)).toBe(true)
    // Under a branch: on its root.
    const r2 = applyAutoPlans(f, [{ under: said.id, threads: [x.id], why: '' }], AT)
    expect(parentOf(r2.file, x.id)).toBe(b.id)
    expect(flat(r2.file.threads)).toBe(true)
  })
})
