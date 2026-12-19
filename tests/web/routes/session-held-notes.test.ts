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
 * - `why` only when it says more than "rides the next message": a note of a script or a session
 *   says when it goes on its own (the 15-minute or 10-note rule, the words op_result gives);
 * - nothing held: an empty list; on a replica: needs_leader; a store this process never opened, or
 *   whose file could not be read, or a list past its deadline: held_notes_unavailable; never an
 *   empty list for those; the requests file is read once per list, not once per notice;
 * - a title is cut at HELD_TITLE_MAX characters, with no ellipsis, and carries no code or password;
 * - riding rows stay strings in the stored file (an older release reads them), their times beside;
 * - every change of what a session holds tells browsers once (session:held-notes-changed), a
 *   rewrite of the same length too; with the experiment off nothing is sent;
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
const requests = vi.hoisted(() => ({
  byIdReads: 0,
  hang: false,
  rows: () => new Map([['rq-open', { id: 'rq-open', status: 'pending' }], ['rq-done', { id: 'rq-done', status: 'answered' }]]),
}))
vi.mock('../../../src/core/session-requests.js', async (orig) => ({
  ...(await orig<object>()),
  getSessionRequest: async (id: string) => requests.rows().get(id) ?? null,
  sessionRequestsById: async () => {
    requests.byIdReads++
    if (requests.hang) await new Promise(() => {})
    return requests.rows()
  },
}))

import { holdQuietNote } from '../../../src/core/sessions/quiet-notes.js'
import { _clearHeldNotices, HOLD_MAX_MS, holdFoldedNotice, holdNotice, pendingHeldNotices } from '../../../src/core/sessions/held-notices.js'
import { DROP_TELL_KEY, QUIET_NOTE_KEY, _heldChangeQueuedForTesting, _resetHeldStoreForTesting, openStore } from '../../../src/core/sessions/held-notices-store.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { RIDING_NOTICES_KEY, holdRidingNotice } from '../../../src/core/sessions/wake-policy.js'
import { QUIET_NOTE_BATCH } from '../../../src/core/sessions/hold-limits.js'
import { DIRECTION_HELD_KEY, renderDirections, type DirectionPart } from '../../../src/core/org/direction-notice.js'
import { buildWalnutMessage, buildWalnutNote } from '../../../src/core/peers/walnut-message-tag.js'
import { renderFoldedTopic } from '../../../src/core/topics/topic-text.js'
import { HELD_TITLE_MAX, heldKindOf, listHeldNotes } from '../../../src/core/sessions/held-notes-list.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { _resetServerRoleForTesting } from '../../../src/core/server-role.js'
import { _setHeldNotesReadMsForTesting, sessionHeldNotesRouter } from '../../../src/web/routes/session-held-notes.js'
import { forgetHeldNotesVisible, setHeldNotesVisible } from '../../../src/core/sessions/held-notes-switch.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { classify } from '../../../src/replica/route-table.js'

const SID = 'sess-target-1'
const T0 = Date.parse('2026-12-10T04:22:00Z')
// The clock reads just after T0: a script's note held at T0 ages out after HOLD_MAX_MS (3 days), so
// on a real clock this test began to fail on 2026-12-13.
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(T0 + 10 * 60_000) })
afterEach(() => { vi.useRealTimers() })
const notice = (body: string) => buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut' }, body })

function app() {
  const a = express()
  a.use('/api/sessions', sessionHeldNotesRouter)
  a.use(errorHandler)
  return a
}

const FILE = path.join(WALNUT_HOME, 'cache', 'held-notices.json')

// A cold test process loads the list's modules on its first call, slower than the deadline on a busy
// host: every test but the deadline's own gets a long one.
beforeEach(async () => { _clearHeldNotices(); await openStore(); setHeldNotesVisible(true); _setHeldNotesReadMsForTesting(60_000); requests.byIdReads = 0; requests.hang = false })
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); _resetServerRoleForTesting(); forgetHeldNotesVisible(); _setHeldNotesReadMsForTesting(null); requests.hang = false })

describe('GET /api/sessions/:id/held-notes', () => {
  it('nothing held: an empty list', async () => {
    const res = await request(app()).get(`/api/sessions/${SID}/held-notes`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ count: 0, notes: [] })
  })

  it('lists every kind of held item with its title, sender and time, oldest first', async () => {
    // Its items are held at fixed times, and the list drops one past its age (HOLD_MAX_MS, 3 days by
    // the clock): read at a fixed now, or it starts failing 3 days after T0 (2026-12-13 deep test).
    vi.useFakeTimers({ toFake: ['Date'], now: T0 + 10 * 60_000 })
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
    await holdFoldedNotice<DirectionPart>(SID, DIRECTION_HELD_KEY, { at: T0 + 240_000, mid: `msg-dir-1@${SID}`, task: 'task-child', text: 'Lead: ops gave your worker Child task direction directly.', batch: { afterMs: 3_600_000, count: 10 } },
      (parts, dropped) => renderDirections(parts, dropped), { now: T0 + 240_000 })
    await holdFoldedNotice(SID, 'topic:tp-1', { at: T0 + 300_000, lines: ['Alice: the offsite moved to 10am'], topic: 'tp-1' },
      (parts, dropped) => renderFoldedTopic({ id: 'tp-1', title: 'Offsite' }, parts, dropped))
    await holdFoldedNotice(SID, DROP_TELL_KEY, { at: T0 + 360_000, text: notice('A note you sent is not delivered yet.\nDetails.'), whole: true, told: [], minutes: 60 },
      (parts) => parts.map((p) => p.text).join('\n\n'))
    await holdNotice(SID, 'subtask-completed:task-child', notice('Subtask "Child task" completed.'), { now: T0 + 420_000 })
    await holdNotice(SID, 'request-timeout:rq-open', notice('> Request rq-open is past its deadline.'), { now: T0 + 480_000, whileOpen: ['rq-open'] })

    const res = await request(app()).get(`/api/sessions/${SID}/held-notes`)
    expect(res.status).toBe(200)
    const notes = res.body.notes as Array<{ key: string; title: string; from: string; by: string; at: string; why?: string; goesAt?: string; mid?: string }>
    expect(notes.map((n) => [n.title, n.from, n.by, n.at])).toEqual([
      ['Alex: tomorrow 9am Efficiency Offsite, first session on capacity', 'CRON - Monitor Slack', 'script', '2026-12-10T04:22:00.000Z'],
      ['Sam wrote the handover note in DOC-1234', 'Lead: fleet cost cut', 'session', '2026-12-10T04:23:00.000Z'],
      ['A note from a session with no task', 'Scratch session', 'session', '2026-12-10T04:23:30.000Z'],
      ['The task title changed', 'Walnut (title-topic)', 'walnut', '2026-12-10T04:24:00.000Z'],
      // Each riding row keeps its own time.
      ['Child task moved to In progress.', 'Walnut', 'walnut', '2026-12-10T04:25:00.000Z'],
      ['Child task moved to Waiting.', 'Walnut', 'walnut', '2026-12-10T04:25:20.000Z'],
      ['Lead: ops gave your worker Child task direction directly.', 'Direction your workers were given from outside your line', 'walnut', '2026-12-10T04:26:00.000Z'],
      ['Alice: the offsite moved to 10am', 'Topic: Offsite', 'walnut', '2026-12-10T04:27:00.000Z'],
      ['A note you sent is not delivered yet.', 'Walnut', 'walnut', '2026-12-10T04:28:00.000Z'],
      ['Subtask "Child task" completed.', 'Walnut', 'walnut', '2026-12-10T04:29:00.000Z'],
      ['Request rq-open is past its deadline.', 'Walnut', 'walnut', '2026-12-10T04:30:00.000Z'],
    ])
    expect(res.body.count).toBe(notes.length)
    expect(notes[0].mid).toBe('m-script-1')
    // Riding the next message is what every one of them does: the line says so, a note's `why` only
    // what is more. A batched notice (a direction notice) goes on its own at its time; a script's or a session's
    // note goes on its own once the oldest held waited QUIET_NOTE_BATCH.afterMs, and says when
    // (the words op_result gives), and so does Walnut's own wake=false note since 2026-12-13 (a held
    // note is a held note); Walnut's riding notices and the plain keys say nothing more.
    expect(notes.find((n) => n.key === DIRECTION_HELD_KEY)?.why).toMatch(/goes on its own with its batch/)
    const goes = `it goes on its own at ${new Date(T0 + QUIET_NOTE_BATCH.afterMs).toISOString()}, with every note held for its target`
    const quiet = notes.filter((n) => n.key.startsWith('quiet-note:') && n.key !== DIRECTION_HELD_KEY)
    expect(quiet.map((n) => n.by).sort()).toEqual(['script', 'session', 'session', 'walnut'])
    for (const n of quiet) expect(n.why).toContain(goes)
    // The same time for a person, as a time (the chat says it in its own words, HeldNotesLine.tsx).
    for (const n of quiet) expect(n.goesAt).toBe(new Date(T0 + QUIET_NOTE_BATCH.afterMs).toISOString())
    const riders = notes.filter((n) => n.by === 'walnut' && !n.key.startsWith('quiet-note:'))
    expect(riders.length).toBeGreaterThan(0)
    expect(riders.filter((n) => n.goesAt)).toEqual([])
    expect(notes.some((n) => /starts no turn|however late/.test(n.why ?? ''))).toBe(false)
    expect(riders.filter((n) => n.why)).toEqual([])
  })

  it('leaves out what the next message would drop: past its age limit, or its requests all answered', async () => {
    const now = Date.now()
    await holdNotice(SID, 'subtask-completed:old', notice('An old completion.'), { now: now - HOLD_MAX_MS - 60_000 })
    await holdNotice(SID, 'request-timeout:rq-done', notice('Request rq-done is past its deadline.'), { now, whileOpen: ['rq-done'] })
    await holdNotice(SID, 'request-timeout:rq-open', notice('Request rq-open is past its deadline.'), { now, whileOpen: ['rq-open'] })
    expect((await listHeldNotes(SID, now)).map((n) => n.title)).toEqual(['Request rq-open is past its deadline.'])
    // Two notices name requests: the requests are read once for the list.
    expect(requests.byIdReads).toBe(1)
  })

  it('a list past its deadline answers held_notes_unavailable (why timeout), never hangs', async () => {
    await holdNotice(SID, 'request-timeout:rq-open', notice('Request rq-open is past its deadline.'), { whileOpen: ['rq-open'] })
    requests.hang = true
    _setHeldNotesReadMsForTesting(50)
    const res = await request(app()).get(`/api/sessions/${SID}/held-notes`)
    expect(res.status).toBe(503)
    expect(res.body.error).toMatchObject({ code: 'held_notes_unavailable', why: 'timeout' })
  })

  it('a title cut from a note\'s words carries no code or password (credential-text.ts)', async () => {
    // Invented values: a code alone on the first line, then a named password.
    await holdNotice(SID, 'subtask-completed:secret', notice('739204\nthe staging password is Qz7#vR2!mk\nmore'), { now: T0 })
    const [n] = await listHeldNotes(SID, T0)
    expect(n.title).toBe('the staging password is \u2022\u2022\u2022')
  })

  it('cuts a title at HELD_TITLE_MAX characters', async () => {
    await holdQuietNote(SID, { key: 'automation: long@dev-host', label: 'automation: long' },
      { at: T0, title: 'x'.repeat(HELD_TITLE_MAX + 200), text: 'Body.', mid: 'm-long', by: 'script' })
    const [n] = await listHeldNotes(SID, T0)
    expect(n.title).toBe('x'.repeat(HELD_TITLE_MAX))
  })

  it('riding rows are stored as strings, an older release\'s shape; their times are kept beside them', async () => {
    const now = Date.now()
    await holdRidingNotice(SID, buildWalnutNote('Child task moved to In progress.'), now - 60_000)
    await holdRidingNotice(SID, buildWalnutNote('Child task moved to Waiting.'), now)
    const stored = JSON.parse(fs.readFileSync(FILE, 'utf8')).sessions[SID][RIDING_NOTICES_KEY]
    expect(stored.parts).toHaveLength(2)
    expect(stored.parts.every((p: unknown) => typeof p === 'string')).toBe(true)
    expect(stored.partsAt).toEqual([now - 60_000, now])
    // Read back after a restart: each row its own time.
    await _resetHeldStoreForTesting({ keepFile: true })
    await openStore()
    expect((await listHeldNotes(SID, now)).map((n) => n.at)).toEqual([new Date(now - 60_000).toISOString(), new Date(now).toISOString()])
    // A file an older release wrote back (no partsAt): each row reads the notice's time.
    await _resetHeldStoreForTesting({ keepFile: true })
    const doc = JSON.parse(fs.readFileSync(FILE, 'utf8'))
    delete doc.sessions[SID][RIDING_NOTICES_KEY].partsAt
    fs.writeFileSync(FILE, JSON.stringify(doc))
    await openStore()
    expect((await listHeldNotes(SID, now)).map((n) => n.at)).toEqual([new Date(now).toISOString(), new Date(now).toISOString()])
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
      // The same key, time and length, other words: a change too.
      await holdNotice('sess-other', 'subtask-completed:b', notice('C.'), { now: T0 })
      await vi.waitFor(() => expect(seen.filter((s) => s === 'sess-other')).toHaveLength(2))
      await holdNotice('sess-other', 'subtask-completed:b', notice('D.'), { now: T0 })
      await vi.waitFor(() => expect(seen.filter((s) => s === 'sess-other')).toHaveLength(3))
    } finally {
      bus.unsubscribe('web-ui')
    }
  })

  it('with the experiment off, a change is neither scanned nor sent', async () => {
    // The hold asks for a round at once (persist calls heldChanged): off, none is queued, so no scan runs and nothing is sent.
    setHeldNotesVisible(false)
    const off = holdNotice(SID, 'subtask-completed:a', notice('A.'))
    expect(_heldChangeQueuedForTesting()).toBe(false)
    await off
    setHeldNotesVisible(true)
    const on = holdNotice(SID, 'subtask-completed:b', notice('B.'))
    expect(_heldChangeQueuedForTesting()).toBe(true)
    await on
  })

  it('every hold call\'s key in src/ is of a kind HELD_KINDS knows', () => {
    const root = path.resolve(__dirname, '../../../src')
    const consts: Record<string, string> = { QUIET_NOTE_KEY, DIRECTION_HELD_KEY, DROP_TELL_KEY, RIDING_NOTICES_KEY }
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
