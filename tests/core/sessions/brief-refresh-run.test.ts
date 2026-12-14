/**
 * The refresh turn a look at a stale Brief asks for (src/core/sessions/brief-refresh.ts): ONE note
 * into the node's session, recorded on the task first, at most once per BRIEF_REFRESH_GAP_MS; none
 * for a current Brief, a node whose turn runs (its end rewrites the Brief), a complete, stopped or
 * snoozed node, a task that keeps no Brief, or one with no session. Every org role that keeps a
 * Brief is covered (the guard below fails on a new one).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { quotedStrings } from '../../helpers/source-literals.js'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionRecord, Task } from '../../../src/core/types.js'

const tasks = new Map<string, Task>()
const sends: { sid: string; text: string; source?: string; messageId?: string }[] = []
/** The rows each session still holds (a send of an id still queued collapses onto it, as enqueueMessage does). */
const queues = new Map<string, { id: string; status: string }[]>()
let sessions: Record<string, SessionRecord[]> = {}

vi.mock('../../../src/core/task-manager.js', () => ({
  getTask: async (id: string) => { const t = tasks.get(id); if (!t) throw new Error('no task'); return t },
  listTasks: async () => [...tasks.values()],
  updateTaskRaw: async (id: string, patch: Record<string, unknown>, opts?: { shouldUpdate?: (t: Task) => boolean }) => {
    const cur = tasks.get(id)!
    if (opts?.shouldUpdate && !opts.shouldUpdate(cur)) return { changed: false }
    tasks.set(id, { ...cur, ...patch } as Task)
    return { changed: true }
  },
}))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionsForTask: async (id: string) => sessions[id] ?? [],
}))
vi.mock('../../../src/core/session-message-queue.js', () => ({
  sendMessageToSession: async (sid: string, text: string, o: { source?: string; messageId?: string }) => {
    sends.push({ sid, text, source: o.source, messageId: o.messageId })
    const q = queues.get(sid) ?? []
    if (o.messageId && !q.some((m) => m.id === o.messageId)) q.push({ id: o.messageId, status: 'pending' })
    queues.set(sid, q)
  },
  getQueue: async (sid: string) => queues.get(sid) ?? [],
}))

import { requestBriefRefresh, briefRefreshDue, briefRefreshKey, BRIEF_REFRESH_GAP_MS, BRIEF_REFRESH_SOURCE } from '../../../src/core/sessions/brief-refresh.js'
import { isEventRowOf } from '../../../src/core/sessions/event-rows.js'
import { briefSnapshot } from '../../../src/core/sessions/brief-fresh.js'
import { keepsBrief } from '../../../src/core/sessions/brief.js'

const NOW = Date.parse('2026-10-31T17:00:00Z')
const LETTER = '### Needs you\n- <task-ref id="w1" label="Review"/>: review section 3.\n### Working\n- None\n### Waiting\n- None'
const worker = (ask?: string): Task => ({
  id: 'w1', title: 'Review the doc', phase: ask ? 'NEED_ACTION' : 'WAITING', status: 'in_progress', project: 'Marina', parent_task_id: 'L',
  user_status: ask ? { state: 'needs', source: 'session', ask } : { state: 'waiting', kind: 'task', waitingOn: 'The reviewer' },
}) as Task

function seed(role: 'lead' | 'main', moved: boolean): void {
  tasks.clear()
  const w = worker('Review section 3')
  const owner = { id: 'L', title: 'Node', phase: 'WAITING', status: 'in_progress', org_role: role, project: 'Marina' } as Task
  tasks.set('L', { ...owner, brief: { text: LETTER, at: '2026-10-31T13:03:00Z', ...briefSnapshot(LETTER, owner, [owner, w]) } } as Task)
  tasks.set('w1', moved ? worker() : w)
}

beforeEach(() => {
  sends.length = 0
  queues.clear()
  sessions = { L: [{ claudeSessionId: 's-L', taskId: 'L', process_status: 'stopped' } as SessionRecord] }
})

describe('requestBriefRefresh', () => {
  for (const role of ['lead', 'main'] as const) {
    it(`a ${role} whose Brief moved gets one note, recorded first; a second look inside the gap gets none`, async () => {
      seed(role, true)
      const r = await requestBriefRefresh('L', 'web', NOW)
      expect(r).toEqual({ sent: true, sessionId: 's-L', moved: 1 })
      expect(tasks.get('L')!.brief_refresh).toEqual({ at: new Date(NOW).toISOString(), by: 'web', moved: 1, told: {}, toldDecisions: {} })
      expect(sends).toHaveLength(1)
      expect(sends[0]!.source).toBe(BRIEF_REFRESH_SOURCE)
      expect(sends[0]!.text).toContain('kind="trigger"')
      expect(sends[0]!.text).toContain('"Review the doc" (w1): now Waiting: Waiting on The reviewer')
      expect((await requestBriefRefresh('L', 'phone', NOW + 60_000)).why).toBe('recent')
      expect(sends).toHaveLength(1)
      // After the gap, a look at a Brief still stale asks again.
      expect((await requestBriefRefresh('L', 'phone', NOW + BRIEF_REFRESH_GAP_MS + 1)).sent).toBe(true)
      expect(sends).toHaveLength(2)
    })
  }

  it('a refresh of the same Brief while the last one is still queued goes onto that row; one after it ran is new (2026-12-14)', async () => {
    seed('lead', true)
    const key = briefRefreshKey('L', tasks.get('L')!.brief!.at)
    expect(briefRefreshKey('L', '2026-10-31T15:00:00Z')).not.toBe(key)
    expect((await requestBriefRefresh('L', 'web', NOW)).sent).toBe(true)
    // The node's host asleep: nothing took it, and the next look after the gap goes onto the same row.
    expect((await requestBriefRefresh('L', 'web', NOW + BRIEF_REFRESH_GAP_MS + 1)).sent).toBe(true)
    expect(sends).toHaveLength(2)
    expect(isEventRowOf(sends[0]!.messageId!, key)).toBe(true)
    expect(sends[1]!.messageId).toBe(sends[0]!.messageId)
    expect(queues.get('s-L')).toHaveLength(1)
    // What the waiting row tells is still the told list: a change since is never marked told unsent.
    const toldFirst = tasks.get('L')!.brief_refresh?.told
    tasks.set('w9', { ...worker('Approve the budget'), id: 'w9' } as Task)
    expect((await requestBriefRefresh('L', 'web', NOW + 2 * (BRIEF_REFRESH_GAP_MS + 1))).sent).toBe(true)
    expect(sends[2]!.messageId).toBe(sends[0]!.messageId)
    expect(tasks.get('L')!.brief_refresh?.told).toEqual(toldFirst)
    tasks.delete('w9')
    sends.splice(2)
    // It ran, the Brief not rewritten: the next refresh is a new row of the same key.
    queues.set('s-L', [])
    expect((await requestBriefRefresh('L', 'web', NOW + 3 * (BRIEF_REFRESH_GAP_MS + 1))).sent).toBe(true)
    expect(sends[2]!.messageId).not.toBe(sends[0]!.messageId)
    expect(isEventRowOf(sends[2]!.messageId!, key)).toBe(true)
  })

  it('a current Brief, a running turn, no session, or a task that keeps none: no note', async () => {
    seed('lead', false)
    expect((await requestBriefRefresh('L', 'web', NOW)).why).toBe('fresh')
    seed('lead', true)
    sessions.L = [{ claudeSessionId: 's-L', taskId: 'L', process_status: 'running' } as SessionRecord]
    expect((await requestBriefRefresh('L', 'web', NOW)).why).toBe('running')
    sessions.L = []
    expect((await requestBriefRefresh('L', 'web', NOW)).why).toBe('no_session')
    expect(tasks.get('L')!.brief_refresh).toBeUndefined()
    expect((await requestBriefRefresh('w1', 'phone', NOW)).why).toBe('not_org_node')
    expect((await requestBriefRefresh('nope', 'phone', NOW)).why).toBe('not_found')
    expect(sends).toHaveLength(0)
  })

  it('two looks at once send one note', async () => {
    seed('lead', true)
    const [a, b] = await Promise.all([requestBriefRefresh('L', 'web', NOW), requestBriefRefresh('L', 'phone', NOW)])
    expect([a.sent, b.sent].filter(Boolean)).toHaveLength(1)
    expect(sends).toHaveLength(1)
  })
})

// 2026-11-02 org review: a lead repeated the same three asks at 01:36, 01:54 and 02:19 with
// nothing changed, because every refresh told it to say "what needs him now".
describe('a refresh restates only the Needs you items that changed', () => {
  const other = (state: 'working' | 'waiting'): Task => ({
    id: 'w2', title: 'Build the page', phase: state === 'working' ? 'IN_PROGRESS' : 'WAITING', status: 'in_progress', project: 'Marina', parent_task_id: 'L',
    user_status: state === 'working' ? { state: 'working', now: 'Building' } : { state: 'waiting', kind: 'outside', waitingOn: 'The CI run' },
  }) as Task
  const look = (n: number) => requestBriefRefresh('L', 'web', NOW + n * (BRIEF_REFRESH_GAP_MS + 1))

  it('new, then unchanged (agent-ack, no list), then reworded (no change), then another ask, then gone', async () => {
    seed('lead', false)
    const letter = LETTER.replace('### Working\n- None', '### Working\n- <task-ref id="w2" label="Build"/>: building.')
    // Each look finds the Brief stale through w2 alone: written with w2 open, then w2 finished.
    const stale = () => {
      // Each note before it was taken: the session ran it.
      queues.clear()
      const owner = tasks.get('L')!
      tasks.set('w2', other('working'))
      tasks.set('L', { ...owner, brief: { text: letter, at: new Date(NOW).toISOString(), ...briefSnapshot(letter, owner, [...tasks.values()]) } } as Task)
      tasks.set('w2', { ...other('working'), phase: 'COMPLETE', status: 'done', user_status: { state: 'done' } } as Task)
    }
    stale()
    expect((await look(0)).sent).toBe(true)
    expect(sends[0]!.text).toContain('Needs you, changed since you last told him:')
    expect(sends[0]!.text).toContain('"Review the doc" (w1): new: "Review section 3"')
    expect(tasks.get('L')!.brief_refresh?.told).toEqual({ w1: 'Review section 3' })

    stale()
    expect((await look(1)).sent).toBe(true)
    expect(sends[1]!.text).not.toContain('Needs you, changed')
    expect(sends[1]!.text).not.toContain('Review section 3')
    expect(sends[1]!.text).toContain('do not repeat his Needs you list')
    expect(sends[1]!.text).toContain('<walnut-turn status="agent-ack"/>')

    // 2026-11-04: three VPs each told the user "nothing changed, only reworded". The same ask in
    // other words is no change: agent-ack, never "no change" said to the user.
    stale()
    tasks.set('w1', worker('Please review section 3 of the doc'))
    expect((await look(2)).sent).toBe(true)
    expect(sends[2]!.text).not.toContain('Needs you, changed')
    expect(sends[2]!.text).toContain('<walnut-turn status="agent-ack"/>')
    expect(sends[2]!.text).toContain('never tell him "no change"')

    // Asking more (another section) is a change.
    stale()
    tasks.set('w1', worker('Review sections 3 and 4'))
    expect((await look(3)).sent).toBe(true)
    expect(sends[3]!.text).toContain('(w1): now asks another decision: "Review sections 3 and 4"')
    expect(sends[3]!.text).toContain('only the Needs you changes above')

    stale()
    tasks.set('w1', worker())
    expect((await look(4)).sent).toBe(true)
    expect(sends[4]!.text).toContain('(w1): not asking him right now (task_get before you tell him it is settled')
    expect(tasks.get('L')!.brief_refresh?.told).toEqual({})
  })

  // The real chain of 2026-11-05 01:41 to 06:35 UTC (a VP was told "reworded" four times): one
  // task's ask in four wordings, then a different ask. Chinese text as \\u escapes.
  it('the four wordings of one real ask are no change; a different ask is', async () => {
    const { needsChanges } = await import('../../../src/core/sessions/brief-refresh.js')
    const chain = [
      'X \u4e0a\u7684\u5e16\u5b50\u548c\u56de\u590d\u4ee5\u540e\u7531\u6211\u4eec\u5199\u8349\u7a3f\uff0c\u4f60\u4eb2\u624b\u5728\u624b\u673a\u4e0a\u6253\u5b57\u53d1\u51fa\u53bb\uff0c\u884c\u5417\uff1f',
      '\u4ee5\u540e X \u4e0a\u7684\u5e16\u5b50\u548c\u56de\u590d\u7531\u6211\u4eec\u5199\u597d\u8349\u7a3f\uff0c\u4f60\u81ea\u5df1\u5728\u624b\u673a\u4e0a\u6253\u5b57\u53d1\u51fa\u53bb\uff0c\u884c\u5417\uff1f',
      'X \u4e0a\u7684\u5e16\u5b50\u548c\u56de\u590d\u6539\u6210\u6211\u4eec\u5199\u8349\u7a3f\u3001\u4f60\u81ea\u5df1\u624b\u6253\u53d1\u51fa\u53bb\uff0c\u884c\u5417\uff1f',
      '\u4ee5\u540e X \u4e0a\u7684\u5e16\u5b50\u548c\u56de\u590d\u6539\u6210\u6211\u4eec\u5199\u8349\u7a3f\u3001\u4f60\u4eb2\u624b\u6253\u5b57\u53d1\u51fa\u53bb\uff0c\u884c\u5417\uff1f',
    ]
    for (let i = 0; i + 1 < chain.length; i++) expect(needsChanges({ x: chain[i + 1]! }, { x: chain[i]! })).toEqual([])
    expect(needsChanges({ x: '\u8bf7\u7528\u624b\u673a\u626b\u4e00\u6b21\u4e8c\u7ef4\u7801\u767b\u5f55\u5c0f\u7ea2\u4e66' }, { x: chain[3]! })).toEqual([{ id: 'x', kind: 'changed', ask: '\u8bf7\u7528\u624b\u673a\u626b\u4e00\u6b21\u4e8c\u7ef4\u7801\u767b\u5f55\u5c0f\u7ea2\u4e66' }])
  })

  it('a note that never arrived keeps the earlier list, so the next one still names the change', async () => {
    seed('lead', false)
    const letterOwner = tasks.get('L')!
    tasks.set('L', { ...letterOwner, brief_refresh: { at: new Date(NOW - 2 * BRIEF_REFRESH_GAP_MS).toISOString(), by: 'web', moved: 0, told: { w1: 'Review section 3' } } } as Task)
    tasks.set('w1', worker('Review sections 3 and 4'))
    const { needsChanges } = await import('../../../src/core/sessions/brief-refresh.js')
    expect(needsChanges({ w1: 'Review sections 3 and 4' }, tasks.get('L')!.brief_refresh!.told)).toEqual([{ id: 'w1', kind: 'changed', ask: 'Review sections 3 and 4' }])
    expect(needsChanges({ w1: 'a' }, { w1: 'a' })).toEqual([])
    expect(needsChanges({ w1: 'a' }, undefined)).toEqual([{ id: 'w1', kind: 'new', ask: 'a' }])
  })
})

describe('briefRefreshDue', () => {
  it('a complete, stopped-team or snoozed node is never due', () => {
    seed('lead', true)
    const owner = tasks.get('L')!
    const all = [...tasks.values()]
    expect(briefRefreshDue({ ...owner, phase: 'COMPLETE' } as Task, all, { now: NOW, running: false })).toEqual({ due: false, why: 'complete' })
    expect(briefRefreshDue(owner, all, { now: NOW, running: false, quieted: true })).toEqual({ due: false, why: 'team_stopped' })
    expect(briefRefreshDue({ ...owner, user_status: { state: 'waiting', snoozed: { until: '2026-11-02' } } } as Task, all, { now: NOW, running: false }))
      .toEqual({ due: false, why: 'snoozed' })
    expect(briefRefreshDue({ ...owner, brief: undefined } as Task, all, { now: NOW, running: false })).toEqual({ due: false, why: 'no_brief' })
  })

  // Guard: every org role that keeps a Brief is one a refresh can reach. A new role that keeps a
  // Brief (keepsBrief) fails here until brief-refresh.ts and brief-fresh.ts take it.
  it('covers every org role that keeps a Brief', () => {
    // The roles, read from the source: a new OrgRole member joins this check by itself.
    const src = readFileSync(join(process.cwd(), 'src/core/types.ts'), 'utf8')
    const roles = quotedStrings(src.match(/export type OrgRole = ([^;]+);/)?.[1] ?? '')
    expect(roles.length).toBeGreaterThanOrEqual(2)
    for (const role of roles) {
      if (!keepsBrief({ org_role: role as Task['org_role'] })) continue
      seed('lead', true)
      const owner = { ...tasks.get('L')!, org_role: role } as Task
      expect(briefRefreshDue(owner, [...tasks.values()], { now: NOW, running: false }).due, `role ${role}`).toBe(true)
    }
  })
})
