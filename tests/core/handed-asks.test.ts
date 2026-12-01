/**
 * A thing a task handed the node above it to put before the user is not asked of him again by the
 * task (src/core/handed-asks.ts; 2026-12-01: a task asked its VP to tell the user to lock the phone
 * and tap approve, the VP told him in chat, and the task's turn-end status put the same on his Needs
 * you). The pure parts, and a guard that every place a status ask is written goes through it.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { handedAsksFrom, handedReport, handedWordsCover, handedAskQuestion, HANDED_ASK_WINDOW_MS } from '../../src/core/handed-asks.js'
import { askWords } from '../../src/core/same-ask.js'
import type { Task } from '../../src/core/types.js'
import type { SessionRequest } from '../../src/core/session-requests.js'
import type { StatusReport } from '../../src/core/user-status.js'

const src = (f: string) => fs.readFileSync(path.resolve(__dirname, '../../src', f), 'utf8')
const NOW = Date.parse('2026-12-01T08:00:00Z')
const task = (id: string, extra: Partial<Task> = {}) => ({ id, title: `Task ${id}`, phase: 'IN_PROGRESS', status: 'todo', ...extra }) as unknown as Task
const TASKS = [task('vp-1', { org_role: 'lead' } as never), task('parent-1'), task('me', { parent_task_id: 'parent-1' }), task('peer-1')]
const byId = new Map(TASKS.map((t) => [t.id, t] as const))
const row = (id: string, to: string, extra: Partial<SessionRequest> = {}): SessionRequest => ({
  id, fromSessionId: 'sid-me', toTaskId: to, preview: 'Please tell the user to lock the phone', status: 'replied', createdAt: '2026-12-01T07:00:00Z', deadlineAt: 0, ...extra,
}) as SessionRequest

describe('the asks a task handed the nodes above it', () => {
  it('to an Org node or a task above it, from its own sessions, lately; never a start brief or one taken back', () => {
    const rows = [
      row('rq-000000000001', 'vp-1'),
      row('rq-000000000002', 'parent-1', { createdAt: '2026-12-01T07:30:00Z' }),
      row('rq-000000000003', 'peer-1'),
      row('rq-000000000004', 'vp-1', { fromSessionId: 'sid-other' }),
      row('rq-000000000005', 'vp-1', { createdAt: new Date(NOW - HANDED_ASK_WINDOW_MS - 1).toISOString() }),
      row('rq-000000000006', 'vp-1', { opensSession: true }),
      row('rq-000000000007', 'vp-1', { status: 'withdrawn' }),
    ]
    const got = handedAsksFrom(rows, new Set(['sid-me']), byId.get('me')!, byId, NOW)
    expect(got.map((h) => h.id)).toEqual(['rq-000000000002', 'rq-000000000001'])
    expect(got.map((h) => h.toRole)).toEqual(['above', 'org'])
  })

  it('a needs that names a handed ask is stored as a wait on that node; a name of no handed ask is dropped', () => {
    const handed = handedAsksFrom([row('rq-000000000001', 'vp-1')], new Set(['sid-me']), byId.get('me')!, byId, NOW)
    const needs: StatusReport = { state: 'needs', ask: 'Lock the phone and tap approve once', ask_more: 'x', at: '2026-12-01T07:59:00Z', same_as_request: 'rq-000000000001', next: 'import the passwords' }
    const r = handedReport(needs, handed)
    expect(r.state).toBe('waiting')
    // Never 'lead': a task with no parent waiting on its lead reads as the user's own wait.
    expect(r.waiting_kind).toBe('task')
    expect(r.waiting_on).toContain('Task vp-1')
    expect(Object.keys(r).filter((k) => /^ask|^same_as|^needs_since/.test(k))).toEqual([])
    expect(r.ask).toBeUndefined()
    expect(r.same_as_request).toBeUndefined()
    expect(r.handed_ask).toEqual({ request: 'rq-000000000001', taskId: 'vp-1', ask: 'Lock the phone and tap approve once' })
    expect(r.next).toBe('import the passwords')
    const kept = handedReport({ ...needs, same_as_request: 'rq-00000000000f' }, handed)
    expect(kept.state).toBe('needs')
    expect(kept.same_as_request).toBeUndefined()
  })

  it('by words: nearly all of the ask in what was handed, in English and in Chinese', () => {
    expect(handedWordsCover('Lock the iPhone and tap approve on the card', 'Blocked on two steps only he can do: lock the iPhone so Mirroring connects, then tap approve once on the card.', askWords)).toBe(true)
    // A few generic words are in any long request: never matched by words alone.
    expect(handedWordsCover('Lock the phone', 'Lock the phone so Mirroring connects, then tap approve.', askWords)).toBe(false)
    expect(handedWordsCover('Pick the release date for the extension', 'Blocked on two steps only he can do: lock the iPhone, then tap approve.', askWords)).toBe(false)
    // "Lock the iPhone, tap agree on the approval card", and the request naming both steps.
    expect(handedWordsCover('\u9501\u4e0a iPhone\uff0c\u5728\u5ba1\u6279\u5361\u4e0a\u70b9\u540c\u610f', '\u5361\u5728\u4e24\u6b65\uff1a1. \u8bf7\u9501\u4e0a iPhone\u30022. \u5728\u5ba1\u6279\u5361\u4e0a\u70b9\u540c\u610f\u3002', askWords)).toBe(true)
  })

  it('the status question lists them with how to name one', () => {
    const q = handedAskQuestion(handedAsksFrom([row('rq-000000000001', 'vp-1')], new Set(['sid-me']), byId.get('me')!, byId, NOW))
    expect(q).toContain('rq-000000000001')
    expect(q).toContain('FOR_USER_ASK_SAME')
    expect(handedAskQuestion([])).toBe('')
  })
})

describe('every place a status ask is written meets the handed asks', () => {
  it('the turn-end question lists them, its answer is read and stored through handedReport', () => {
    const q = src('core/sessions/status-question.ts')
    expect(q).toMatch(/\+ sameAsk \+ handed \+/)
    expect(q).toMatch(/if \(report\.same_as_request\) \{\n\s+const \{ handedAsksOf, handedReport \}/)
    expect(src('core/session-hooks/builtins.ts')).toMatch(/out\.same_as_request = request/)
  })

  it('a deliberate status names one with same_as, and every outlet but a Board choice is refused by words', () => {
    const set = src('core/sessions/report-set.ts')
    expect(set).toMatch(/same_as_request: c\.same_as\.trim\(\)\.toLowerCase\(\)/)
    expect(set).toMatch(/parsed = handedReport\(parsed/)
    const tree = src('core/same-ask-tree.ts')
    const fn = tree.slice(tree.indexOf('export async function refuseSameAsk'), tree.indexOf('function restatesStanding'))
    expect(fn).toMatch(/\n {2}if \(what !== 'choice'\) await \(await import\('\.\/handed-asks\.js'\)\)\.refuseHandedAsk\(/)
    // A wait on it is a wait outside the user, answered or not: its kind is one (report-phase.ts reportNeedsEvidence).
    expect(src('core/handed-asks.ts')).toMatch(/waiting_kind: 'task',/)
    // A request keeps what it asked beyond its one-line preview.
    expect(src('core/session-requests.ts')).toMatch(/askText: input\.text/)
  })
})
