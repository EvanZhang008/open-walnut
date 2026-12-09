/**
 * Sub-threads on the new Threads screen, the model (web/src/components/org/request-view-tree-model.ts):
 * the tree is the top-level threads with their branches (one level, as stored), a named parent heads its
 * branches, a closed thread on its own is kept (folded by the view), a parent no longer here leaves its branch at the
 * top; a page lists its branches and the ones started from a request; Branch out is offered on a
 * later request only. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { branchableRequest, branchesOf, branchResult, closedAlone, isBranchStored, movedOutOf, namedParent, parentsHere, requestHome, shownName, startedAt, startedFrom, threadTree } from '../../web/src/components/org/request-view-tree-model'
import { BRANCH_OUT } from '../../src/core/org/box-ref'
import { entriesOf } from '../../web/src/components/org/request-view-model'
import type { OrgThread } from '../../web/src/api/org-threads'

const at = (min: number) => new Date(Date.parse('2026-12-09T12:00:00Z') - min * 60_000).toISOString()
let n = 0
function thread(id: string, title: string, more: Partial<OrgThread> & { tno?: number } = {}): OrgThread {
  n++
  return {
    id, title, state: 'answered', createdAt: at(600 - n), updatedAt: at(100 - n),
    messages: [{ id: `tm-${id.slice(3)}01`, at: at(500), text: `${title}?`, via: 'chat', req: n, round: 'A', replies: [] }],
    ...more,
  } as unknown as OrgThread
}
const under = (id: string, from?: { req: number; name?: string }) => ({ branchOf: { id, by: 'human', at: at(10), via: 'split' as const, ...(from ? { from } : {}) } })

describe('the tree', () => {
  const plan = thread('th-aaaaaa000001', 'Garden 2027 plan')
  const roses = thread('th-aaaaaa000002', 'Rose bed makeover', under('th-aaaaaa000001'))
  const water = thread('th-aaaaaa000003', 'Irrigation', under('th-aaaaaa000001', { req: 1, name: 'A1' }))
  const shed = { ...thread('th-aaaaaa000004', 'Tool shed'), messages: [{ id: 'tm-aaaa000401', at: at(5), text: 'Clear the tool shed?', via: 'chat', req: 40, round: 'A', replies: [] }] } as unknown as OrgThread
  const oldDone = thread('th-aaaaaa000005', 'Last year\'s bulbs', { closed: { by: 'human', at: at(50) } })
  const named1 = thread('th-aaaaaa000006', 'Hedge height', { branchOf: { id: 'tp-abcdef123456', name: 'Boundary', by: 'agent', at: at(5), via: 'said' } })
  const orphan = thread('th-aaaaaa000007', 'Frost cover', under('th-ffffff999999'))
  const all = [plan, roses, water, shed, oldDone, named1, orphan]

  it('draws each top-level thread with its branches, oldest branch first; a named parent heads its own; a closed thread alone is kept, marked to fold', () => {
    const tree = threadTree(all, true)
    // Newest change for him first (his words on the shed came last), then by id; the named parent after the threads.
    const shown = tree.filter((x) => !closedAlone(x))
    expect(shown.map((x) => [x.id, x.branches.map((b) => b.id)])).toEqual([
      ['th-aaaaaa000004', []],
      ['th-aaaaaa000001', ['th-aaaaaa000002', 'th-aaaaaa000003']],
      ['th-aaaaaa000007', []],
      ['tp-abcdef123456', ['th-aaaaaa000006']],
    ])
    expect(tree.filter(closedAlone).map((x) => x.id), 'kept, and the view folds it under Closed').toEqual(['th-aaaaaa000005'])
    expect(shown[3]!.t).toBeUndefined()
    expect(shown[3]!.title).toBe('Boundary')
  })

  it('a thread Walnut placed under a parent is a sub-thread by its stored parent with threads_layers_auto off too (no Branch out key), though drawn at the top', () => {
    const placed = thread('th-aaaaaa000008', 'Bulb depth', { branchOf: { id: 'th-aaaaaa000001', by: 'walnut', at: at(5), via: 'walnut' } } as never)
    const list = [plan, placed]
    expect(parentsHere(list, false).has(placed.id), 'drawn at the top with auto off').toBe(false)
    expect(isBranchStored(list, placed.id), 'the server refuses a Branch out there: no key').toBe(true)
    expect(isBranchStored(list, plan.id)).toBe(false)
    expect(isBranchStored(all, named1.id), 'a named parent with no name line counts too').toBe(true)
  })

  it('names each sub-thread\'s parent here, and none for a parent that is no longer here', () => {
    const p = parentsHere(all, true)
    expect(p.get('th-aaaaaa000002')).toMatchObject({ id: 'th-aaaaaa000001', title: 'Garden 2027 plan', named: false })
    expect(p.get('th-aaaaaa000006')).toMatchObject({ id: 'tp-abcdef123456', title: 'Boundary', named: true })
    expect(p.has('th-aaaaaa000007')).toBe(false)
    expect(p.has('th-aaaaaa000001')).toBe(false)
  })

  it('a page lists its branches, and under a request the ones he started from its replies', () => {
    expect(branchesOf(all, 'th-aaaaaa000001', true).map((t) => t.id)).toEqual(['th-aaaaaa000002', 'th-aaaaaa000003'])
    expect(startedFrom(water)).toEqual({ req: 1, name: 'A1' })
    const [first] = entriesOf(plan)
    expect(startedAt(branchesOf(all, 'th-aaaaaa000001', true), { r: { ...first!.r, no: 1 } }).map((t) => t.id)).toEqual(['th-aaaaaa000003'])
  })

  it('leaves out a merged or moved copy', () => {
    const merged = thread('th-aaaaaa000008', 'Old roses', { ...under('th-aaaaaa000001'), mergedInto: { id: 'th-aaaaaa000002', title: 'x', at: at(1), by: 'human' } } as never)
    expect(branchesOf([...all, merged], 'th-aaaaaa000001', true).map((t) => t.id)).toEqual(['th-aaaaaa000002', 'th-aaaaaa000003'])
  })
})

describe('Branch out on a request', () => {
  it('is offered on a later numbered request of an open thread, never on the first', () => {
    const t = {
      ...thread('th-bbbbbb000001', 'Compost'),
      messages: [
        { id: 'tm-bbbb0001', at: at(90), text: 'How much compost?', via: 'chat', req: 11, round: 'A', replies: [] },
        { id: 'tm-bbbb0002', at: at(60), text: 'Which supplier?', via: 'chat', req: 12, round: 'B', replies: [] },
      ],
    } as unknown as OrgThread
    const [first, second] = entriesOf(t)
    expect(branchableRequest(first!, false)).toBe(false)
    expect(branchableRequest(second!, false)).toBe(true)
    expect(branchableRequest(entriesOf({ ...t, closed: { by: 'human', at: at(1) } } as OrgThread)[1]!, false)).toBe(false)
  })

  it('is not offered in a sub-thread: one level is stored, so it would hang on the root', () => {
    const t = {
      ...thread('th-bbbbbb000002', 'Compost'),
      messages: [
        { id: 'tm-bbbb0011', at: at(90), text: 'How much compost?', via: 'chat', req: 21, round: 'A', replies: [] },
        { id: 'tm-bbbb0012', at: at(60), text: 'Which supplier?', via: 'chat', req: 22, round: 'B', replies: [] },
      ],
    } as unknown as OrgThread
    expect(branchableRequest(entriesOf(t)[1]!, true)).toBe(false)
  })

  it('is not offered where the server refuses it: a follow-up that goes with it holds a decision still waiting on him', () => {
    const t = {
      ...thread('th-bbbbbb000003', 'Compost'),
      messages: [
        { id: 'tm-bbbb0021', at: at(90), text: 'How much compost?', via: 'chat', req: 31, round: 'A', replies: [] },
        { id: 'tm-bbbb0022', at: at(60), text: 'Which supplier?', via: 'chat', req: 32, round: 'B', replies: [{ name: 'B1', at: at(59), filedAt: at(59), kind: 'answer', text: 'Two near you.', from: 'answer' }] },
        { id: 'tm-bbbb0023', at: at(50), text: 'Which is cheaper?', via: 'chat', req: 33, round: 'C', re: 'tm-bbbb0022', replies: [{ name: 'C1', at: at(49), filedAt: at(49), kind: 'ask', text: 'Pick one: Acme or Birch?', from: 'answer' }] },
      ],
    } as unknown as OrgThread
    const second = entriesOf(t).find((e) => e.r.no === 32)!
    expect(second.r.status, 'the request itself waits on nothing').not.toBe('needs')
    expect(branchableRequest(second, false)).toBe(false)
  })
})

describe('a Branch out from one reply card', () => {
  const plan = thread('th-cccccc000001', 'Seed order')
  const reply = (name: string) => ({ name, at: at(5), filedAt: at(5), kind: 'answer', text: name, from: 'answer' })

  it('starts from the reply the card shows: a fold\'s newest, a corrected reply\'s newest', () => {
    expect(shownName({ kind: 'compact', name: 'A(1,2,3)', replies: [reply('A1'), reply('A2'), reply('A3')] } as never)).toBe('A3')
    expect(shownName({ kind: 'reply', name: 'A2', reply: reply('A2'), earlier: [reply('A1')] } as never)).toBe('A2')
  })

  it('came to what THIS send made, found by its id: the sub-thread holding his words, else his words kept here as a reply, else nothing yet', () => {
    const e = { t: plan }
    const words = (id: string, key: string) => ({ id, at: at(1), text: 'Seed trays?', via: 'chat', key, re: plan.messages[0]!.id, reReplies: [BRANCH_OUT, 'A1'] })
    expect(branchResult([plan], e, 'qm-mine')).toBeNull()
    const made = { ...thread('th-cccccc000002', 'Seed trays', under(plan.id, { req: 7, name: 'A1' })), messages: [words('tm-cccc000201', 'qm-mine')] } as unknown as OrgThread
    expect(branchResult([plan, made], e, 'qm-mine')).toEqual({ made })
    // Another window's Branch out from the same reply: its sub-thread is not this send's result.
    const theirs = { ...thread('th-cccccc000003', 'Seed trays too', under(plan.id, { req: 7, name: 'A1' })), messages: [words('tm-cccc000301', 'qm-theirs')] } as unknown as OrgThread
    expect(branchResult([plan, theirs], e, 'qm-mine'), 'another send: not this one').toBeNull()
    const stayedTheirs = { ...plan, messages: [...plan.messages, words('tm-cccc000198', 'qm-theirs')] } as unknown as OrgThread
    expect(branchResult([stayedTheirs], { t: stayedTheirs }, 'qm-mine'), 'another send kept as a reply: not this one').toBeNull()
    const stayed = { ...plan, messages: [...plan.messages, words('tm-cccc000199', 'qm-mine')] } as unknown as OrgThread
    expect(branchResult([stayed], { t: stayed }, 'qm-mine')).toEqual({ replyOnly: true })
    expect(branchResult([plan, made], e, null), 'no id came back: not known').toBeNull()
  })
})

describe('where a link to a request goes', () => {
  it('to the thread the request is in now, when it moved', () => {
    const a = thread('th-dddddd000001', 'Pond')
    const moved = { ...thread('th-dddddd000002', 'Pond pump', under('th-dddddd000001')), messages: [{ id: 'tm-dddd000201', at: at(3), text: 'Which pump?', via: 'chat', req: 77, round: 'B', replies: [] }] } as unknown as OrgThread
    expect(requestHome([a, moved], a.id, 77)).toBe(moved.id)
    expect(requestHome([a, moved], a.id, 999), 'found nowhere: the thread named').toBe(a.id)
    const no = entriesOf(a)[0]!.r.no!
    expect(requestHome([a, moved], a.id, no)).toBe(a.id)
  })

  it('a request moved out by a Branch out leaves its number and sub-thread on the parent; one started from a reply does not', () => {
    const pump = { ...thread('th-dddddd000003', 'Pond pump', under('th-dddddd000001')), messages: [{ id: 'tm-dddd000301', at: at(3), text: 'Which pump?', via: 'chat', req: 78, round: 'B', replies: [] }] } as unknown as OrgThread
    const fish = thread('th-dddddd000004', 'Fish', under('th-dddddd000001', { req: 1, name: 'A1' }))
    expect(movedOutOf([pump, fish]).map((m) => [m.no, m.to.id])).toEqual([[78, pump.id]])
  })

  it('a named parent has a page of its own: found in the tree by its id', () => {
    const hedge = thread('th-dddddd000005', 'Hedge', { branchOf: { id: 'tp-abcdef654321', name: 'Boundary', by: 'agent', at: at(5), via: 'said' } })
    const tree = threadTree([hedge], true)
    expect(namedParent(tree, 'tp-abcdef654321')?.branches.map((b) => b.id)).toEqual([hedge.id])
    expect(namedParent(tree, hedge.id)).toBeUndefined()
  })
})
