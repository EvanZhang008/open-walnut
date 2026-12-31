/**
 * Which private marks keep a task from other agents (src/core/private-tasks/agents-kept.ts keptFromAgents), one case per
 * way a mark comes about, each read both ways: kept, and read. A task kept off an outside service by its create's plain
 * pick or its project's step is read; the model's mark is kept until the task says it holds nothing private, for as
 * long as its words are the same; a mark taken from a parent follows the parent's verdict up the chain, and a parent
 * gone keeps it, and a move keeps what its parent kept; every other mark is kept. Pure. Made-up garden data.
 */
import { describe, expect, it } from 'vitest'
import { holdMoved, judgedTextHash, keptFromAgents, type AgentsKeptTask } from '../../../src/core/private-tasks/agents-kept.js'
import { ownHold } from '../../../src/core/private-tasks/hold-owner.js'
import { keptFrom } from '../../../src/core/org/thread-kept-from.js'

const AT = '2026-12-31T08:00:00.000Z'
const hold = (over: Record<string, unknown>) => ({ target: 'tracker', at: AT, ...over }) as never
const task = (id: string, h: Record<string, unknown> | null, parent?: string, title = 'Plum tree'): AgentsKeptTask => ({ id, title, description: 'Prune it in March.', ...(parent ? { parent_task_id: parent } : {}), ...(h ? { sync_hold: hold(h) } : {}) })
const kept = (t: AgentsKeptTask, ...more: AgentsKeptTask[]) => keptFromAgents(t, new Map([t, ...more].map((x) => [x.id, x])))
const said = (t: AgentsKeptTask) => ({ at: AT, sid: 'sid-of-it', hash: judgedTextHash(t) })

describe('which marks keep a task from other agents', () => {
  it('no mark, the plain Local pick, a project\'s step: read', () => {
    expect(kept(task('a', null))).toBe(false)
    expect(kept(task('a', { state: 'chosen', by: 'user', at_birth: true }))).toBe(false)
    expect(kept(task('a', { state: 'chosen', via: 'project' }))).toBe(false)
    expect(kept(task('a', { state: 'chosen', reason: 'Its project stopped syncing to Tracker' }))).toBe(false)
  })

  it('his words, his ask, a person\'s or an agent\'s Local, a check under way or with no answer, an older Walnut\'s mark: kept', () => {
    for (const h of [{ state: 'private', by: 'words' }, { state: 'private', by: 'user' }, { state: 'chosen', asked: 'private' }, { state: 'chosen', by: 'user' }, { state: 'checking' }, { state: 'unjudged', no_answer: 2 }, { state: 'chosen' }]) {
      expect(kept(task('a', h)), JSON.stringify(h)).toBe(true)
    }
    // What the task said of itself counts on the model's mark alone.
    const words = task('a', { state: 'private', by: 'words' })
    expect(kept({ ...words, sync_hold: { ...words.sync_hold!, outside_only: said(words) } })).toBe(true)
  })

  it('the model\'s mark: kept; read once the task said it holds nothing private, while its title and description are the same', () => {
    const t = task('a', { state: 'private', by: 'model' })
    expect(kept(t)).toBe(true)
    const told = { ...t, sync_hold: { ...t.sync_hold!, outside_only: said(t) } }
    expect(kept(told)).toBe(false)
    expect(kept({ ...told, title: 'Plum tree, moved' })).toBe(true)
    expect(kept({ ...told, description: 'Dig it up.' })).toBe(true)
    // A note of its own is not what the gate judged: it changes nothing.
    expect(kept({ ...told, note: 'Ask the neighbour.' } as AgentsKeptTask)).toBe(false)
  })

  it('a mark taken from its parent, or one that only followed it: the parent\'s verdict, up the chain; a parent gone, or with no hold left, keeps it', () => {
    const top = task('p', { state: 'private', by: 'model' })
    const told = { ...top, sync_hold: { ...top.sync_hold!, outside_only: said(top) } }
    for (const h of [{ state: 'private', by: 'model', from_parent: true }, { state: 'chosen', by: 'user', follows_parent: true }]) {
      const child = task('c', h, 'p', 'Plum stake'), grand = task('g', { ...h }, 'c', 'Stake tie')
      expect(kept(child, top), JSON.stringify(h)).toBe(true)
      expect(kept(child, told), JSON.stringify(h)).toBe(false)
      expect(kept(grand, child, told)).toBe(false)
      expect(kept(grand, child, top)).toBe(true)
      // A parent with no hold left: kept until it is judged on its own; a parent gone: kept.
      expect(kept(child, task('p', null))).toBe(true)
      expect(kept(child)).toBe(true)
    }
    // A chosen mark that does not say it followed its parent is its own: kept.
    expect(kept(task('c', { state: 'chosen', by: 'user' }, 'p'), told)).toBe(true)
  })

  it('a move never opens what its parent kept: his kind of hold becomes its own; the model\'s is judged again, kept meanwhile; an open one stays', () => {
    const words = task('p', { state: 'private', by: 'words' }), open = task('u', null)
    const model = task('m', { state: 'private', by: 'model' })
    const told = { ...model, sync_hold: { ...model.sync_hold!, outside_only: said(model) } }
    const now = new Date('2026-12-31T09:30:00.000Z')
    const map = (...xs: AgentsKeptTask[]) => new Map(xs.map((x) => [x.id, x]))
    // His words above it: that hold, its own now; only a person sends it, under an open task or under none.
    for (const h of [{ state: 'private', by: 'model', from_parent: true }, { state: 'chosen', by: 'user', follows_parent: true }]) {
      const child = task('c', h, 'p', 'Plum stake')
      for (const to of ['u', undefined]) {
        const moved = holdMoved(child, map(words, child, open), to, now)!
        expect(moved, JSON.stringify(h)).toMatchObject({ state: 'private', by: 'words', asked: 'unknown', at: now.toISOString(), reason: 'Kept private as it was under task p, which it left at 2026-12-31 09:30 UTC.' })
        expect(moved.from_parent ?? moved.follows_parent).toBeUndefined()
        expect(kept({ ...child, parent_task_id: to, sync_hold: moved }, open)).toBe(true)
      }
    }
    // The model's finding above it: judged again on its own text, kept meanwhile where its new place would open it.
    const mc = task('c', { state: 'private', by: 'model', from_parent: true }, 'm', 'Fig stake')
    const checking = holdMoved(mc, map(model, mc, open), 'u', now)!
    expect(checking).toMatchObject({ state: 'checking', asked: 'unknown' })
    expect(kept({ ...mc, parent_task_id: 'u', sync_hold: checking }, open)).toBe(true)
    // Another task decides at its new place, even one that keeps it too: its session would decide for it. Judged first.
    const q = task('q', { state: 'private', by: 'model' }, undefined, 'Quince tree')
    for (const other of [words, q]) expect(holdMoved(mc, map(model, mc, other), other.id, now), other.id).toMatchObject({ state: 'checking' })
    // Within the tree under the same finding: it follows it as before.
    const sib = task('s', { state: 'private', by: 'model', from_parent: true }, 'm', 'Fig ladder')
    expect(holdMoved(mc, map(model, mc, sib), 's', now)).toEqual({ ...mc.sync_hold, asked: 'unknown' })
    // A grandchild whose parent's hold went (it passed its own check): kept until it is judged.
    const a = task('a', null, 'u'), grand = task('g', { state: 'private', by: 'model', from_parent: true }, 'a')
    expect(kept(grand, a, open)).toBe(true)
    // A choice that only followed the model's finding: its own choice keeps it.
    const fc = task('c', { state: 'chosen', by: 'user', follows_parent: true }, 'm')
    expect(holdMoved(fc, map(model, fc, open), 'u', now)).toEqual(hold({ state: 'chosen', by: 'user' }))
    // A parent other tasks read: the same hold, judged again as before.
    expect(holdMoved(mc, map(told, mc, open), 'u', now)).toEqual({ ...mc.sync_hold, asked: 'unknown' })
    expect(holdMoved(task('c', { state: 'private', by: 'words' }, 'p'), new Map(), 'u')).toEqual(hold({ state: 'private', by: 'words' }))
  })

  it('a new decision about the task starts from its own hold: what followed its parent, or what its session said, is gone', () => {
    const own = ownHold(hold({ state: 'chosen', by: 'user', follows_parent: true, from_parent: true, outside_only: { at: AT, sid: 's', hash: 'h' } }))
    expect(own).toEqual(hold({ state: 'chosen', by: 'user' }))
  })

  it('the threads rule asks it: a task read by other agents keeps no thread from them', () => {
    const lead = { ...task('l', null), org_role: undefined }, open = { ...task('o', { state: 'chosen', at_birth: true }, 'l'), org_role: undefined }
    const closed = { ...task('k', { state: 'private', by: 'words' }, 'l'), org_role: undefined }
    const byId = new Map([lead, open, closed].map((x) => [x.id, x]))
    expect([keptFrom('o', 'u', byId as never), keptFrom('k', 'u', byId as never)]).toEqual([false, true])
  })
})
