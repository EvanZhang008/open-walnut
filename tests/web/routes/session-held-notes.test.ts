/**
 * GET /api/sessions/:sessionId/held-notes lists every item held for a session's next message
 * (src/core/sessions/held-notes-list.ts, experiment held_notes_visible). 2026-12-10: eight notes
 * for a task sat held 11 to 22 hours, seen by nobody, because no chat showed what was held.
 *
 * - each kind of held item gives an entry with a plain title, its sender and its time: a quiet
 *   note of a script, of a session (its task's title; a session with no task by its own title) and
 *   of Walnut, a threads-below batch, riding notices (each row its own time), a topic's lines, a
 *   sender's tell, and the plain keys (a subtask's completion, a request past its deadline);
 * - what the next take would drop is not listed: past its age limit, or its requests all answered;
 * - `why` only when it says more than "rides the next message";
 * - nothing held: an empty list; on a replica: needs_leader; a store this process never opened, or
 *   whose file could not be read: held_notes_unavailable; never an empty list for those;
 * - every change of what a session holds tells browsers once (session:held-notes-changed);
 * - the class: every hold call's key in src/ is of a kind HELD_KINDS knows, so a new kind fails here.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-session-held-notes'))
vi.mock('../../../src/core/peers/sender-name.js', () => ({
  senderTitleOf: async (r: { title?: string | null; taskId?: string | null } | null) => (r?.taskId === 'task-lead' ? 'Lead: fleet cost cut' : r?.title ?? ''),
}))
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<object>()),
  getSessionByClaudeId: async (sid: string) => (sid === 'sess-orphan' ? { claudeSessionId: sid, title: 'Scratch session', taskId: null } : null),
}))
vi.mock('../../../src/core/session-requests.js', async (orig) => ({
  ...(await orig<object>()),
  getSessionRequest: async (id: string) => (id === 'rq-open' ? { id, status: 'pending' } : id === 'rq-done' ? { id, status: 'answered' } : null),
}))

import { holdQuietNote } from '../../../src/core/sessions/quiet-notes.js'
import { _clearHeldNotices, HOLD_MAX_MS, holdFoldedNotice, holdNotice, pendingHeldNotices } from '../../../src/core/sessions/held-notices.js'
import { DROP_TELL_KEY, QUIET_NOTE_KEY, _resetHeldStoreForTesting, openStore } from '../../../src/core/sessions/held-notices-store.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { RIDING_NOTICES_KEY, holdRidingNotice } from '../../../src/core/sessions/wake-policy.js'
import { BELOW_NOTICE_KEY, holdBelowNotice } from '../../../src/core/org/thread-below-notice.js'
import { buildWalnutMessage, buildWalnutNote } from '../../../src/core/peers/walnut-message-tag.js'
import { renderFoldedTopic } from '../../../src/core/topics/topic-text.js'
import { heldKindOf, listHeldNotes } from '../../../src/core/sessions/held-notes-list.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { sessionHeldNotesRouter } from '../../../src/web/routes/session-held-notes.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { classify } from '../../../src/replica/route-table.js'

const SID = 'sess-target-1'
const T0 = Date.parse('2026-12-10T04:22:00Z')
const notice = (body: string) => buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut' }, body })

function app() {
  const a = express()
  a.use('/api/sessions', sessionHeldNotesRouter)
  a.use(errorHandler)
  return a
}

beforeEach(async () => { _clearHeldNotices(); await openStore() })
afterEach(() => { vi.unstubAllEnvs(); _resetServerRoleForTesting() })

describe('GET /api/sessions/:id/held-notes', () => {
  it('nothing held: an empty list', async () => {
    const res = await request(app()).get(`/api/sessions/${SID}/held-notes`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ count: 0, notes: [] })
  })

  it('lists every kind of held item with its title, sender and time, oldest first', async () => {
    await holdQuietNote(SID, { key: 'automation: CRON - Monitor Slack@dev-host', label: 'automation: CRON - Monitor Slack (on dev-host, not your user)' },
      { at: T0, title: 'Alex: tomorrow 9am Efficiency Offsite, first session on capacity', text: 'Digest line one.\nMore words.', mid: 'm-script-1', by: 'script' })
    await holdQuietNote(SID, { key: 'sess-lead', label: 'Lead: fleet cost cut [abcd1234]' },
      { at: T0 + 60_000, text: 'Sam wrote the handover note in DOC-1234\nsecond line', mid: 'm-session-1', by: 'session', from: 'sess-lead', whole: true, fromTask: 'task-lead' })
    await holdQuietNote(SID, { key: 'sess-orphan', label: 'Scratch session [ef015678]' },
      { at: T0 + 90_000, text: 'A note from a session with no task', mid: 'm-session-2', by: 'session', from: 'sess-orphan', whole: true })
    await holdQuietNote(SID, { key: 'Walnut (title-topic)@dev-host', label: 'Walnut (title-topic) (on dev-host, not your user)' },
      { at: T0 + 120_000, title: 'The task title changed', text: 'Its title is now X.', mid: 'm-walnut-1', by: 'walnut' })
    await holdRidingNotice(SID, buildWalnutNote('Child task moved to In progress.'), T0 + 180_000)
    await holdRidingNotice(SID, buildWalnutNote('Child task moved to Waiting.'), T0 + 200_000)
    await holdBelowNotice(SID, { messageId: 'msg-below-1', at: T0 + 240_000, taskId: 'task-child', taskTitle: 'Child task', threadId: 'th-1', threadTitle: 'Budget', words: 'Please cut the build fleet by half.', rule: { afterMs: 3_600_000, count: 10 } })
    await holdFoldedNotice(SID, 'topic:tp-1', { at: T0 + 300_000, lines: ['Alice: the offsite moved to 10am'], topic: 'tp-1' },
      (parts, dropped) => renderFoldedTopic({ id: 'tp-1', title: 'Offsite' }, parts, dropped))
    await holdFoldedNotice(SID, DROP_TELL_KEY, { at: T0 + 360_000, text: notice('A note you sent is not delivered yet.\nDetails.'), whole: true, told: [], minutes: 60 },
      (parts) => parts.map((p) => p.text).join('\n\n'))
    await holdNotice(SID, 'subtask-completed:task-child', notice('Subtask "Child task" completed.'), { now: T0 + 420_000 })
    await holdNotice(SID, 'request-timeout:rq-open', notice('> Request rq-open is past its deadline.'), { now: T0 + 480_000, whileOpen: ['rq-open'] })

    const res = await request(app()).get(`/api/sessions/${SID}/held-notes`)
    expect(res.status).toBe(200)
    const notes = res.body.notes as Array<{ key: string; title: string; from: string; by: string; at: string; why?: string; mid?: string }>
    expect(notes.map((n) => [n.title, n.from, n.by, n.at])).toEqual([
      ['Alex: tomorrow 9am Efficiency Offsite, first session on capacity', 'CRON - Monitor Slack', 'script', '2026-12-10T04:22:00.000Z'],
      ['Sam wrote the handover note in DOC-1234', 'Lead: fleet cost cut', 'session', '2026-12-10T04:23:00.000Z'],
      ['A note from a session with no task', 'Scratch session', 'session', '2026-12-10T04:23:30.000Z'],
      ['The task title changed', 'Walnut (title-topic)', 'walnut', '2026-12-10T04:24:00.000Z'],
      // Each riding row keeps its own time.
      ['Child task moved to In progress.', 'Walnut', 'walnut', '2026-12-10T04:25:00.000Z'],
      ['Child task moved to Waiting.', 'Walnut', 'walnut', '2026-12-10T04:25:20.000Z'],
      ['Child task (task-child) · thread th-1 "Budget"', 'Your message on a thread below', 'walnut', '2026-12-10T04:26:00.000Z'],
      ['Alice: the offsite moved to 10am', 'Topic: Offsite', 'walnut', '2026-12-10T04:27:00.000Z'],
      ['A note you sent is not delivered yet.', 'Walnut', 'walnut', '2026-12-10T04:28:00.000Z'],
      ['Subtask "Child task" completed.', 'Walnut', 'walnut', '2026-12-10T04:29:00.000Z'],
      ['Request rq-open is past its deadline.', 'Walnut', 'walnut', '2026-12-10T04:30:00.000Z'],
    ])
    expect(res.body.count).toBe(notes.length)
    expect(notes[0].mid).toBe('m-script-1')
    // Riding the next message is what every one of them does: the line says so, a note's `why` only
    // what is more. A threads-below batch goes on its own at its time, and the quiet notes held
    // with it may go with it: they say so; Walnut's own notices and the plain keys say nothing more.
    expect(notes.find((n) => n.key === BELOW_NOTICE_KEY)?.why).toMatch(/goes on its own with its batch/)
    expect(notes.filter((n) => n.by === 'script' || n.by === 'session').every((n) => /the batch of notices held with it/.test(n.why ?? ''))).toBe(true)
    expect(notes.filter((n) => n.by === 'walnut' && n.key !== BELOW_NOTICE_KEY).filter((n) => n.why)).toEqual([])
  })

  it('leaves out what the next message would drop: past its age limit, or its requests all answered', async () => {
    const now = Date.now()
    await holdNotice(SID, 'subtask-completed:old', notice('An old completion.'), { now: now - HOLD_MAX_MS - 60_000 })
    await holdNotice(SID, 'request-timeout:rq-done', notice('Request rq-done is past its deadline.'), { now, whileOpen: ['rq-done'] })
    await holdNotice(SID, 'request-timeout:rq-open', notice('Request rq-open is past its deadline.'), { now, whileOpen: ['rq-open'] })
    expect((await listHeldNotes(SID, now)).map((n) => n.title)).toEqual(['Request rq-open is past its deadline.'])
  })

  it('a key of no known kind still lists, as Walnut\'s', async () => {
    await holdNotice(SID, 'brand-new-kind:1', notice('Something new waits.'), { now: T0 })
    expect((await listHeldNotes(SID, T0)).map((n) => [n.title, n.from])).toEqual([['Something new waits.', 'Walnut']])
  })

  it('a store never opened, or whose file could not be read, is unavailable, never an empty list', async () => {
    _clearHeldNotices()
    await holdNotice(SID, 'subtask-completed:a', notice('A.'))
    const closed = await request(app()).get(`/api/sessions/${SID}/held-notes`)
    expect(closed.status).toBe(503)
    expect(closed.body.error).toMatchObject({ code: 'held_notes_unavailable', why: 'store_not_open' })

    await _resetHeldStoreForTesting()
    // A file that is there and cannot be read (a directory in its place reads as EISDIR).
    fs.mkdirSync(path.join(WALNUT_HOME, 'cache', 'held-notices.json'), { recursive: true })
    try {
      await openStore()
      const unread = await request(app()).get(`/api/sessions/${SID}/held-notes`)
      expect(unread.status).toBe(503)
      expect(unread.body.error).toMatchObject({ code: 'held_notes_unavailable', why: 'store_unread' })
    } finally {
      fs.rmSync(path.join(WALNUT_HOME, 'cache', 'held-notices.json'), { recursive: true, force: true })
      _clearHeldNotices()
    }
  })

  it('on a replica it needs the leader, never an empty list', async () => {
    vi.stubEnv('WALNUT_ROLE', 'replica')
    _resetServerRoleForTesting()
    await holdNotice(SID, 'subtask-completed:a', notice('A.'))
    const res = await request(app()).get(`/api/sessions/${SID}/held-notes`)
    expect(res.status).toBe(503)
    expect(res.body.error?.code ?? res.body.code).toBe('needs_leader')
  })

  it('the route table sends it to the leader while away', () => {
    expect(classify('GET', `/api/sessions/${SID}/held-notes`)).toMatchObject({ away: 'needs-leader', why: 'held_notes_need_leader' })
  })

  it('tells browsers once per change of what a session holds', async () => {
    const seen: string[] = []
    // To the browsers ('web-ui'), the way saved-messages:changed goes.
    bus.subscribe('web-ui', (e) => { if (e.name === EventNames.SESSION_HELD_NOTES_CHANGED) seen.push((e.data as { sessionId: string }).sessionId) })
    try {
      await holdNotice(SID, 'subtask-completed:a', notice('A.'))
      await holdNotice('sess-other', 'subtask-completed:b', notice('B.'))
      await vi.waitFor(() => expect(seen.sort()).toEqual(['sess-other', SID]))
      const took = await pendingHeldNotices(SID)
      expect(took).not.toBeNull()
      await vi.waitFor(() => expect(seen.filter((s) => s === SID)).toHaveLength(2))
      took!.release()
      await vi.waitFor(() => expect(seen.filter((s) => s === SID)).toHaveLength(3))
      expect(seen.filter((s) => s === 'sess-other')).toHaveLength(1)
    } finally {
      bus.unsubscribe('web-ui')
    }
  })

  it('every hold call\'s key in src/ is of a kind HELD_KINDS knows', () => {
    const root = path.resolve(__dirname, '../../../src')
    const consts: Record<string, string> = { QUIET_NOTE_KEY, BELOW_NOTICE_KEY, DROP_TELL_KEY, RIDING_NOTICES_KEY }
    const keys: Array<{ file: string; expr: string; prefix: string }> = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) { walk(p); continue }
        if (!p.endsWith('.ts') || p.endsWith('held-notices.ts')) continue
        const src = fs.readFileSync(p, 'utf8')
        for (const m of src.matchAll(/\b(holdNotice|holdFoldedNotice)\b(?=\s*[<(])/g)) {
          const expr = secondArg(src, m.index! + m[0].length)
          if (expr === null) continue
          keys.push({ file: path.relative(root, p), expr, prefix: staticPrefix(expr, consts) })
        }
      }
    }
    walk(root)
    expect(keys.length).toBeGreaterThanOrEqual(10)
    for (const k of keys) {
      expect(k.prefix, `${k.file}: a hold key it cannot read (${k.expr}); name its constant here`).not.toBe('')
      expect(heldKindOf(`${k.prefix}x`), `${k.file}: the held key ${k.expr} is of no kind in held-notes-list.ts HELD_KINDS`).not.toBeNull()
    }
    // Every quiet note (holdQuietNote's own key) is a kind too.
    expect(heldKindOf(`${QUIET_NOTE_KEY}automation: x@h`)?.prefix).toBe(QUIET_NOTE_KEY)
  })
})

/** The source text of a call's second argument, from just after its name; null for no call (an import, a mention). */
function secondArg(src: string, at: number): string | null {
  let i = at
  while (/\s/.test(src[i]!)) i++
  if (src[i] === '<') {
    let depth = 0
    for (; i < src.length; i++) {
      if (src[i] === '<') depth++
      else if (src[i] === '>' && src[i - 1] !== '=') { depth--; if (depth === 0) { i++; break } }
    }
  }
  if (src[i] !== '(') return null
  i++
  let depth = 0
  let arg = 0
  let start = -1
  for (; i < src.length; i++) {
    const c = src[i]!
    if (c === '`' || c === '\'' || c === '"') {
      const q = c
      for (i++; i < src.length && src[i] !== q; i++) if (src[i] === '\\') i++
      continue
    }
    if ('([{'.includes(c)) depth++
    else if (')]}'.includes(c)) { if (depth === 0) return arg === 1 ? src.slice(start, i).trim() : null; depth-- }
    else if (c === ',' && depth === 0) {
      if (arg === 1) return src.slice(start, i).trim()
      arg++
      start = i + 1
    }
  }
  return null
}

/** What a key expression starts with for sure: a constant's value, or a literal up to its first `${...}`. */
function staticPrefix(expr: string, consts: Record<string, string>): string {
  if (/^[A-Z_]+$/.test(expr)) return consts[expr] ?? ''
  const lit = /^[`'"]([\s\S]*)[`'"]$/.exec(expr)?.[1]
  if (lit === undefined) return ''
  const named = lit.replace(/\$\{([A-Z_]+)\}/g, (all, name: string) => consts[name] ?? all)
  const cut = named.indexOf('${')
  return cut === -1 ? named : named.slice(0, cut)
}
