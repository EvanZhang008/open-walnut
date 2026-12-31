/**
 * Which private marks keep a task from other agents (src/core/private-tasks/agents-kept.ts keptFromAgents), one case per
 * way a mark comes about, each read both ways: kept, and read. A task kept off an outside service by its create's plain
 * pick or its project's step is read; the model's mark is kept until the task says it holds nothing private, for as
 * long as its words are the same; a mark taken from a parent follows the parent's verdict up the chain, and a parent
 * gone keeps it; every other mark is kept. Pure. Made-up garden data.
 */
import { describe, expect, it } from 'vitest'
import { judgedTextHash, keptFromAgents, type AgentsKeptTask } from '../../../src/core/private-tasks/agents-kept.js'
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

  it('a mark taken from its parent, or one that only followed it: the parent\'s verdict, up the chain; a parent gone keeps it', () => {
    const top = task('p', { state: 'private', by: 'model' })
    const told = { ...top, sync_hold: { ...top.sync_hold!, outside_only: said(top) } }
    for (const h of [{ state: 'private', by: 'model', from_parent: true }, { state: 'chosen', by: 'user', follows_parent: true }]) {
      const child = task('c', h, 'p', 'Plum stake'), grand = task('g', { ...h }, 'c', 'Stake tie')
      expect(kept(child, top), JSON.stringify(h)).toBe(true)
      expect(kept(child, told), JSON.stringify(h)).toBe(false)
      expect(kept(grand, child, told)).toBe(false)
      expect(kept(grand, child, top)).toBe(true)
      expect(kept(child, task('p', null))).toBe(false)
      expect(kept(child)).toBe(true)
    }
    // A chosen mark that does not say it followed its parent is its own: kept.
    expect(kept(task('c', { state: 'chosen', by: 'user' }, 'p'), told)).toBe(true)
  })

  it('the threads rule asks it: a task read by other agents keeps no thread from them', () => {
    const lead = { ...task('l', null), org_role: undefined }, open = { ...task('o', { state: 'chosen', at_birth: true }, 'l'), org_role: undefined }
    const closed = { ...task('k', { state: 'private', by: 'words' }, 'l'), org_role: undefined }
    const byId = new Map([lead, open, closed].map((x) => [x.id, x]))
    expect([keptFrom('o', 'u', byId as never), keptFrom('k', 'u', byId as never)]).toEqual([false, true])
  })
})
