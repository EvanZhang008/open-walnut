/**
 * The phone's reads of a session its host runs and judges, on the cloud companion while the Mac is
 * away and the host is linked (2026-12-08: a phone reply showed for a second and vanished, and the
 * sent message still read Queued). The stream and the detail already answered from the host's word
 * (companion-host-ops.ts); the transcript, the queue and the controls did not:
 *
 *   transcript  a fresh read asks the host for its own page first (lifecycle `readTranscriptPage`,
 *               a read call on the listener link: the Mac's builder on the host's own row), so the
 *               rows are the Mac's (2026-12-11: the stream file's tail of a busy session was two
 *               minutes of token deltas, 12 rows marked whole). A host that gives no page (an older
 *               one, a refusal, no answer in time, an empty page): the read
 *               goes over the host's bridge (`read-history`, lean windows that grow to the page
 *               asked for), bounded by the bridge request's own deadline and the read's one budget,
 *               `truncated` whenever its window cut the file; an older page of either is read from
 *               that file too; one asked
 *               of a host that did not come (an older daemon
 *               that still refuses it, a failed or timed-out request, the bridge down while the
 *               session runs or idles) serves the synced copy marked `degraded`, the field and
 *               values the Mac's own fresh path sets. Where no live read applies (a session the
 *               companion runs itself, an engine whose stream is not keyed by the session id, a
 *               stopped session, no host at all) the copy is served unmarked. A row, a turn's end or
 *               a state the host's link tells makes the next read a new one (the read cache)
 *   queue       the rows the host keeps parked for the session (lifecycle `readParkedRows`, a read
 *               call on the listener link), the way the Mac's own answer lists them (`onHost`)
 *   controls    the mode the host keeps on its row, changed through the host (changeSessionModeOf);
 *               an ACP session's controls are left out: no host call changes them yet
 *   row actions Withdraw, edit and Send now of a parked row go to the host (discardQueuedRow,
 *               sendQueuedRowNow); an edit is refused as the Mac refuses one for a host's row
 *   older host  a host that does not take the read call: today's answer (the relay's 503)
 *   unlinked    the host's link down: today's 503, its sentence unchanged
 *   mac here    nothing changes: every read is relayed to the Mac (one path at a time)
 *
 * Real: the routes, the companion's listener view (companion-listener.ts) with a stand-in socket that
 * answers call frames as the host's dialer does, the projection and transcript copies on disk.
 * Stand-ins: the bridge registry, the backup leader (its view of the Mac).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-run-reads', { CLOUD_MODE: true }))

const k = vi.hoisted(() => ({
  macHere: false,
  /** The companion still leads the host though the Mac is heard again (null: it leads exactly while the Mac is away). */
  stillLeads: null as boolean | null,
  /** How long the Mac's heartbeat has been quiet (null: just now when it is here, two minutes when away). */
  quietMs: null as number | null,
  hostBridge: true,
  calls: [] as Array<[string, string, Record<string, unknown>]>,
  /** The host daemon's answer to `read-history` (today's daemon refuses it for a host-run session). */
  readHistory: (_sid: string): Record<string, unknown> | Promise<Record<string, unknown>> => ({ ok: false, error: 'read-history: a session of another Walnut', errorKind: 'not_owner' }),
  /** The host daemon's answer to `status` (this one no longer holds the session: no size to tell). */
  status: (_sid: string): Record<string, unknown> => ({ ok: true, exists: false }),
  /** The sends the companion holds (send-queue.ts listBankedSends). */
  banked: [] as Array<{ messageId: string; sessionId: string; message: string; at: string }>,
  /** The Mac's answer to a relayed control action. */
  macAnswer: (_action: string): Record<string, unknown> => ({ ok: true, result: {} }),
  /** The Mac is connected and heard, and answers nothing: a call waits out its own deadline (here 100 ms of it at most). */
  macSilent: false,
  /** The deadline each call to the Mac was given. */
  macDeadlines: [] as number[],
  /** A restart the Mac announced ends this long from now (null: none). */
  restartingMs: null as number | null,
}))

vi.mock('../../../src/web/ws/bridge-registry.js', async (orig) => {
  const mod = await orig<typeof import('../../../src/web/ws/bridge-registry.js')>()
  return {
    ...mod,
    bridgeRequest: async (host: string, cmd: string, params: Record<string, unknown> = {}, timeoutMs = 30_000) => {
      k.calls.push([host, cmd, params])
      if (host === '__local__') {
        if (!k.macHere) throw new mod.BridgeOfflineError(host)
        k.macDeadlines.push(timeoutMs)
        if (k.macSilent) {
          await new Promise((r) => setTimeout(r, Math.min(timeoutMs, 100)))
          throw new mod.BridgeTimeoutError(`bridge request timed out: ${cmd} → ${host}`)
        }
        return k.macAnswer(String(params.action))
      }
      if (!k.hostBridge) throw new mod.BridgeOfflineError(host)
      if (cmd === 'read-history') return k.readHistory(String(params.sid))
      // Asked only of a daemon whose read does not say whether its window cut the file.
      if (cmd === 'status') return k.status(String(params.sid))
      throw new Error(`unexpected ${cmd} to ${host}`)
    },
    // The companion's own sessions have no bridge (`__cloud__` is this box).
    bridgeForHost: (host: string) => ({ connected: host === '__local__' ? k.macHere : host === '__cloud__' ? false : k.hostBridge }),
    // No bridge was ever lost in this process: a relay answers at once, with no redial grace.
    lastBridgeLossAt: () => null,
  }
})
vi.mock('../../../src/core/leader/backup-leader.js', () => ({
  getBackupLeader: async () => ({
    status: () => ({
      leading: (k.stillLeads ?? !k.macHere) ? [{ host: 'devbox', epoch: 3, since: 0 }] : [],
      primaryLastSeenAt: Date.now() - (k.quietMs ?? (k.macHere ? 0 : 120_000)), primaryHeard: true, backupAllowed: true,
      restartingUntil: k.restartingMs === null ? null : Date.now() + k.restartingMs, lastDecision: null, takeoverMs: 60_000,
    }),
    leadFor: (host: string) => (host === 'devbox' ? { walnutId: 'wtest', epoch: 3 } : null),
    lostHost: () => {},
  }),
}))
vi.mock('../../../src/core/replication/kinds/gate.js', async (orig) => ({ ...(await orig<object>()), copyKindOff: async () => false }))
vi.mock('../../../src/core/send-queue.js', async (orig) => ({
  ...(await orig<object>()),
  listBankedSends: async () => k.banked,
  heldFor: async () => null,
}))
/** A session the companion runs itself (cloud-owned-session.ts). */
const OWNED = 'eeeeeeee-5555-4555-8555-555555555555'
vi.mock('../../../src/core/cloud-owned-session.js', async (orig) => ({
  ...(await orig<object>()),
  cloudOwnedSession: async (sid: string) => (sid === OWNED ? { sessionId: sid, processStatus: 'idle' } : null),
}))

import express from 'express'
import request from 'supertest'
import { apiV1Router } from '../../../src/web/routes/api-v1.js'
import { sessionExtrasV1Router } from '../../../src/web/routes/session-extras-v1.js'
import { messagesV1Router } from '../../../src/web/routes/messages-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { transcriptCachePath, writeProjectionCache, writeTranscriptCache } from '../../../src/core/projection-cache.js'
import { _resetBridgeReadHistoryForTesting } from '../../../src/web/ws/bridge-read-history.js'
import { _resetCompanionListenerForTesting, attachHostListener } from '../../../src/core/session-channel/companion-listener.js'
import { _resetHostSessionControlForTesting } from '../../../src/core/leader/host-session-control.js'
import { BridgeTimeoutError } from '../../../src/web/ws/bridge-registry.js'
import { _resetHostQueueRowsForTesting } from '../../../src/core/sessions/host-queue-rows.js'
import { sessionLifecycleV1Router } from '../../../src/web/routes/session-lifecycle-v1.js'
import { _setHostRunMacReadMsForTesting } from '../../../src/core/session-channel/companion-host-ops.js'
import { _setHostTranscriptMsForTesting, _resetHostNoPageForTesting } from '../../../src/core/session-channel/companion-host-rows.js'
import { SUSPECT_MS, _resetPrimaryAnswersForTesting, notePrimaryAnswered, notePrimaryUnanswered, primarySuspect } from '../../../src/core/leader/primary-answers.js'

const SID = 'aaaaaaaa-1111-4111-8111-111111111111'
const ACP = 'bbbbbbbb-2222-4222-8222-222222222222'
/** A host's session that stopped, and one no host is known for: only the copy has them. */
const STOPPED = 'cccccccc-3333-4333-8333-333333333333'
const NOHOST = 'dddddddd-4444-4444-8444-444444444444'
const WALNUT = 'cd'.repeat(16)
const SAVED_AT = '2026-12-08T10:00:00.000Z'
const PARKED = { id: 'qm-mobile-parked-1', sessionId: SID, message: 'parked on the host', status: 'parked', enqueuedAt: '2026-12-08T10:05:00.000Z' }
const PARKED2 = { ...PARKED, id: 'qm-mobile-parked-2', message: 'parked second', enqueuedAt: '2026-12-08T10:06:00.000Z' }

const hostRow = (sid: string, over: Record<string, unknown> = {}) => ({
  claudeSessionId: sid, taskId: 't1', judge: 'host', host: 'devbox', process_status: 'idle', startedAt: SAVED_AT, lastActiveAt: SAVED_AT, mode: 'accept', ...over,
})

/** How the host's dialer answers a call frame (companion-dialer.ts answerCall); `older`: a host before these calls. */
const host = {
  older: false, answered: true, frames: [] as Array<Record<string, unknown>>, parked: [PARKED] as Array<typeof PARKED>,
  /** The host's own transcript page for what was asked (null: a host from before the transcript call). */
  page: null as null | ((asked: unknown) => Record<string, unknown>),
}
function hostReply(f: Record<string, unknown>): { status: number; body: unknown } {
  const body = (f.body ?? {}) as { member?: unknown; sid?: unknown; args?: unknown[] }
  const notCallable = { status: 403, body: { ok: false, error: 'not_callable' } }
  if (host.older || f.path !== '/host-api/sessions/call' || body.sid !== SID) return notCallable
  const id = body.args?.[0]
  const has = host.parked.some((r) => r.id === id)
  switch (body.member) {
    case 'readParkedRows': return { status: 200, body: { ok: true, value: host.parked } }
    case 'readTranscriptPage': return host.page ? { status: 200, body: { ok: true, value: host.page(id) } } : notCallable
    case 'changeSessionModeOf': return { status: 200, body: { ok: true, value: { mode: id } } }
    case 'discardQueuedRow': host.parked = host.parked.filter((r) => r.id !== id); return { status: 200, body: { ok: true, value: has } }
    case 'sendQueuedRowNow': return { status: 200, body: { ok: true, value: has ? { sent: true, sessionId: SID } : { sent: false, why: 'gone' } } }
    default: return notCallable
  }
}

let link: ReturnType<typeof attachHostListener> | null = null
async function linkHost(): Promise<void> {
  const h = attachHostListener('devbox', WALNUT, {
    send: (text) => {
      const f = JSON.parse(text) as Record<string, unknown>
      host.frames.push(f)
      if (f.op !== 'call' || !host.answered) return
      const r = hostReply(f)
      setTimeout(() => h.onText(JSON.stringify({ ch: 'door', op: 'reply', id: f.id, status: r.status, body: r.body })), 0)
    },
    close: () => {},
  })
  link = h
  h.onText(JSON.stringify({ ch: 'sf', op: 'rows', rows: [hostRow(SID), hostRow(ACP, { engine: 'codex', mode: undefined })], upTo: 1, rowsAt: 1, logId: 'L' }))
  h.onText(JSON.stringify({ ch: 'sf', op: 'facts', recs: [
    { seq: 2, sid: ACP, name: 'live', data: { state: { acp: { sessionControls: [
      { id: 'mode', name: 'Mode', type: 'select', currentValue: 'auto', options: [{ value: 'auto', name: 'Auto' }] },
      { id: 'model', name: 'Model', type: 'select', currentValue: 'gpt', options: [] },
    ] } } } },
  ] }))
  await h.idle()
}

const app = () => {
  const a = express()
  a.use(express.json())
  a.use('/api/v1', apiV1Router)
  a.use('/api/v1', sessionExtrasV1Router)
  a.use('/api/v1', messagesV1Router)
  a.use('/api/v1', sessionLifecycleV1Router)
  a.use(errorHandler)
  return a
}
const get = (path: string) => request(app()).get(`/api/v1${path}`)
const macCalls = () => k.calls.filter((c) => c[0] === '__local__').map((c) => c[2].action)
const hostCalls = (member: string) => host.frames.filter((f) => f.op === 'call' && (f.body as { member?: unknown })?.member === member)

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  k.macHere = false
  k.stillLeads = null
  k.quietMs = null
  k.hostBridge = true
  k.calls.length = 0
  k.readHistory = () => ({ ok: false, error: 'read-history: a session of another Walnut', errorKind: 'not_owner' })
  k.status = () => ({ ok: true, exists: false })
  k.macAnswer = () => ({ ok: true, result: {} })
  k.banked = []
  k.macSilent = false
  k.macDeadlines.length = 0
  k.restartingMs = null
  _resetPrimaryAnswersForTesting()
  _setHostRunMacReadMsForTesting(null)
  host.older = false
  host.answered = true
  host.frames.length = 0
  host.parked = [PARKED]
  host.page = null
  _setHostTranscriptMsForTesting(null)
  _resetHostNoPageForTesting()
  _resetBridgeReadHistoryForTesting()
  _resetCompanionListenerForTesting()
  _resetHostSessionControlForTesting()
  _resetHostQueueRowsForTesting()
  await writeProjectionCache('sessions', {
    version: 1, exportedAt: SAVED_AT,
    sessions: [
      { id: SID, host: 'devbox', judge: 'host', title: 'Fix the build', process_status: 'idle', started_at: SAVED_AT, last_active_at: SAVED_AT, message_count: 2, mode: 'accept' },
      { id: ACP, host: 'devbox', judge: 'host', process_status: 'idle', started_at: SAVED_AT, last_active_at: SAVED_AT, message_count: 1, engine: 'codex' },
      { id: STOPPED, host: 'devbox', process_status: 'stopped', started_at: SAVED_AT, last_active_at: SAVED_AT, message_count: 2 },
    ],
  })
  // The synced copy: written before the turn that just ended on the host.
  for (const sid of [SID, ACP, STOPPED, NOHOST, OWNED]) {
    await writeTranscriptCache(sid, {
      version: 1, sessionId: sid, exportedAt: SAVED_AT, truncated: false,
      messages: [{ role: 'user', text: 'first question', timestamp: SAVED_AT }, { role: 'assistant', text: 'first answer', timestamp: SAVED_AT }],
    })
  }
  await linkHost()
})
afterEach(async () => {
  link = null
  _resetCompanionListenerForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the transcript of a host-run session, the Mac away', () => {
  const jsonl = (lines: Array<Record<string, unknown>>) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n'

  it('a fresh read the host\'s daemon answers holds the turn that just ended', async () => {
    k.readHistory = () => ({ ok: true, main: jsonl([
      { type: 'user', timestamp: '2026-12-08T10:30:00Z', message: { content: 'second question' } },
      { type: 'assistant', timestamp: '2026-12-08T10:30:05Z', message: { content: [{ type: 'text', text: 'second answer' }] } },
    ]) })
    const res = await get(`/sessions/${SID}/transcript?fresh=1`)
    expect(res.status).toBe(200)
    expect((res.body.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['second question', 'second answer'])
    expect(res.body.degraded).toBeUndefined()
    expect(k.calls.filter((c) => c[1] === 'read-history').map((c) => c[0])).toEqual(['devbox'])
  })

  // 2026-12-11: the tail of a busy session's stream file was two minutes of token deltas, 12 rows marked whole.
  describe('the host builds the page itself', () => {
    const HOST_PAGE = {
      version: 1, sessionId: SID, exportedAt: '2026-12-08T10:31:00.000Z', truncated: true,
      messages: [
        { role: 'user', text: 'second question', timestamp: '2026-12-08T10:30:00Z', sentBy: 'person' },
        { role: 'assistant', text: 'Bash', timestamp: '2026-12-08T10:30:02Z', kind: 'tool', detail: 'ls', inputPreview: 'ls' },
        { role: 'assistant', text: 'second answer', timestamp: '2026-12-08T10:30:05Z' },
      ],
    }
    const tail = () => ({ ok: true, cut: true, main: jsonl([{ type: 'assistant', timestamp: '2026-12-08T10:30:05Z', message: { content: [{ type: 'text', text: 'the tail of the stream file' }] } }]) })

    it('a rich fresh read answers the host\'s page: its rows, its truncated, rich, and no read of the stream file', async () => {
      host.page = () => HOST_PAGE
      k.readHistory = tail
      const res = await get(`/sessions/${SID}/transcript?fresh=1&rich=1&ids=1&visible=30&since=2026-12-08T10:00:00.000Z`)
      expect(res.status).toBe(200)
      expect(res.body.messages).toEqual(HOST_PAGE.messages)
      expect(res.body).toMatchObject({ truncated: true, rich: true })
      // It pages: an older page is asked of the host too (the next case).
      expect(res.body.pageable).toBe(true)
      expect(res.body.degraded).toBeUndefined()
      // What the phone asked for went to the host as it was.
      expect(hostCalls('readTranscriptPage').map((f) => (f.body as { args: unknown[] }).args)).toEqual([[{ rich: true, ids: true, since: '2026-12-08T10:00:00.000Z', visible: 30 }]])
      expect(k.calls.filter((c) => c[1] === 'read-history')).toEqual([])
      expect(macCalls()).toEqual([])
    })

    /** The host's older page for a cursor, as its builder answers one: rows strictly older than it. */
    const OLDER_PAGE = {
      version: 1, sessionId: SID, exportedAt: '2026-12-08T10:31:01.000Z', truncated: false,
      messages: [
        { role: 'user', text: 'an earlier question', timestamp: '2026-12-08T10:10:00Z', sentBy: 'person' },
        { role: 'assistant', text: 'an earlier answer', timestamp: '2026-12-08T10:10:05Z' },
      ],
    }
    const pages = (asked: unknown) => ((asked as { before?: string }).before ? OLDER_PAGE : HOST_PAGE)

    it('the host\'s page pages: its older page is asked of the host with the cursor and is the host\'s build, rich as asked, and the stream file is not read', async () => {
      host.page = pages
      k.readHistory = tail
      const newest = await get(`/sessions/${SID}/transcript?fresh=1&rich=1&visible=30`)
      expect(newest.body).toMatchObject({ rich: true, pageable: true })
      const cursor = newest.body.messages[0].timestamp as string
      const older = await get(`/sessions/${SID}/transcript?fresh=1&rich=1&ids=1&visible=30&before=${encodeURIComponent(cursor)}`)
      expect(older.status, JSON.stringify(older.body).slice(0, 300)).toBe(200)
      expect(older.body.messages).toEqual(OLDER_PAGE.messages)
      // The same builder as the newest page: rich as asked, it reached the start, and it pages like the newest.
      expect(older.body).toMatchObject({ rich: true, pageable: true, truncated: false })
      expect(hostCalls('readTranscriptPage').map((f) => (f.body as { args: unknown[] }).args)).toEqual([[{ rich: true, visible: 30 }], [{ rich: true, ids: true, visible: 30, before: cursor }]])
      expect(macCalls()).toEqual([])
      expect(k.calls.filter((c) => c[1] === 'read-history')).toEqual([])
    })

    it('an older page the host does not give is a 503 to retry, never the stream file\'s tail in its place: no answer in time, and an answer that is not older than the cursor', async () => {
      k.readHistory = tail
      const ask = () => get(`/sessions/${SID}/transcript?fresh=1&rich=1&visible=30&before=${encodeURIComponent('2026-12-08T10:30:00Z')}`)
      // A host that answers its newest page for an older one (it does not read `before` yet).
      host.page = () => HOST_PAGE
      let older = await ask()
      expect(older.status).toBe(503)
      expect(older.body.error).toMatchObject({ code: 'page_unavailable', retryAfter: 1 })
      // Not the "needs your Mac" sentence: the phone offers its plain retry.
      expect(String(older.body.error.message).startsWith('Older messages are read from the Mac')).toBe(false)
      // A host that does not answer inside the page's deadline.
      _resetBridgeReadHistoryForTesting()
      host.page = pages
      host.answered = false
      _setHostTranscriptMsForTesting(100)
      older = await ask()
      expect(older.status).toBe(503)
      expect(older.body.error).toMatchObject({ code: 'page_unavailable', retryAfter: 1 })
      expect(k.calls.filter((c) => c[1] === 'read-history')).toEqual([])
      // A host from before the call builds no page: the older page is the stream file's, as its newest is.
      _resetBridgeReadHistoryForTesting()
      _resetHostNoPageForTesting()
      host.answered = true
      host.page = null
      k.readHistory = () => ({ ok: true, cut: false, main: jsonl([
        { type: 'user', timestamp: '2026-12-08T10:10:00Z', message: { content: 'an earlier question' } },
        { type: 'user', timestamp: '2026-12-08T10:30:00Z', message: { content: 'second question' } },
      ]) })
      older = await ask()
      expect(older.status, JSON.stringify(older.body).slice(0, 300)).toBe(200)
      expect((older.body.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['an earlier question'])
      expect(older.body).toMatchObject({ rich: false, pageable: true, truncated: false })
    })

    it('a slim fresh read answers the host\'s page as it is', async () => {
      host.page = () => HOST_PAGE
      const res = await get(`/sessions/${SID}/transcript?fresh=1`)
      expect(res.body).toEqual(HOST_PAGE)
      expect(hostCalls('readTranscriptPage').map((f) => (f.body as { args: unknown[] }).args)).toEqual([[{ rich: false }]])
    })

    it('polls of an unchanged session share one build; a fact the host tells makes the next one new', async () => {
      host.page = () => HOST_PAGE
      await Promise.all([get(`/sessions/${SID}/transcript?fresh=1&rich=1`), get(`/sessions/${SID}/transcript?fresh=1&rich=1`)])
      await get(`/sessions/${SID}/transcript?fresh=1&rich=1`)
      expect(hostCalls('readTranscriptPage')).toHaveLength(1)
      link!.onText(JSON.stringify({ ch: 'sf', op: 'facts', recs: [{ seq: 3, sid: SID, name: 'session:result', data: { result: 'done' } }] }))
      await link!.idle()
      await get(`/sessions/${SID}/transcript?fresh=1&rich=1`)
      expect(hostCalls('readTranscriptPage')).toHaveLength(2)
    })

    it('no page from the host (an older one, an empty page, no answer in time): the stream file\'s tail, never rich, truncated when its window cut the file', async () => {
      k.readHistory = tail
      const read = async () => {
        _resetBridgeReadHistoryForTesting()
        // Each case asks the host: one that gave no page is otherwise not asked again for a while.
        _resetHostNoPageForTesting()
        const before = hostCalls('readTranscriptPage').length
        const body = (await get(`/sessions/${SID}/transcript?fresh=1&rich=1`)).body as { messages: Array<{ text: string }>; truncated: boolean; rich: boolean }
        expect(hostCalls('readTranscriptPage').length).toBe(before + 1)
        return body
      }
      // An older host: `not_callable`.
      let got = await read()
      expect(got.messages.map((m) => m.text)).toEqual(['the tail of the stream file'])
      expect(got).toMatchObject({ truncated: true, rich: false })
      // The builder answers an empty page for a transcript it cannot read.
      host.page = () => ({ ...HOST_PAGE, messages: [] })
      got = await read()
      expect(got.messages.map((m) => m.text)).toEqual(['the tail of the stream file'])
      // A host that does not answer: the tail, once the page's own deadline passed.
      host.page = () => HOST_PAGE
      host.answered = false
      _setHostTranscriptMsForTesting(100)
      got = await read()
      expect(got.messages.map((m) => m.text)).toEqual(['the tail of the stream file'])
      expect(got).toMatchObject({ truncated: true, rich: false })
    })

    it('the tail of a file its window holds whole is not truncated: the daemon\'s word, or the file\'s size from an older one', async () => {
      const main = jsonl([{ type: 'user', timestamp: '2026-12-08T10:30:00Z', message: { content: 'a short session' } }])
      const read = async () => {
        _resetBridgeReadHistoryForTesting()
        return (await get(`/sessions/${SID}/transcript?fresh=1`)).body.truncated as boolean
      }
      k.readHistory = () => ({ ok: true, main, cut: false })
      expect(await read()).toBe(false)
      k.readHistory = () => ({ ok: true, main })
      k.status = () => ({ ok: true, exists: true, mtime: '2026-12-08T10:30:00.000Z', size: main.length })
      expect(await read()).toBe(false)
      k.status = () => ({ ok: true, exists: true, mtime: '2026-12-08T10:30:00.000Z', size: 31 * 1024 * 1024 })
      expect(await read()).toBe(true)
      // No word and no size: not called whole.
      k.status = () => ({ ok: true, exists: false })
      expect(await read()).toBe(true)
    })

    // 2026-12-11 review: megabytes of token deltas after the conversation's last line gave a lean
    // window with no line at all, read as "no lines", and the copy was served unmarked.
    it('a window that was cut and holds no row is not "no lines": the copy, marked, never unmarked and never an empty conversation', async () => {
      const read = async (reply: Record<string, unknown>) => {
        _resetBridgeReadHistoryForTesting()
        k.readHistory = () => reply
        return (await get(`/sessions/${SID}/transcript?fresh=1`)).body as { messages: Array<{ text: string }>; degraded?: { reason: string; savedAt: string } }
      }
      // The lean scan met only token deltas within its bound.
      let got = await read({ ok: true, main: '', cut: true, lean: true })
      expect(got.messages.map((m) => m.text)).toEqual(['first question', 'first answer'])
      expect(got.degraded).toMatchObject({ reason: 'source_failed', savedAt: SAVED_AT })
      // An older process manager's raw window: lines, none of them a row, and the file is longer.
      const deltas = jsonl([{ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'tidying' } } }, { type: 'system', subtype: 'thinking_tokens', tokens: 12 }])
      got = await read({ ok: true, main: deltas, cut: true })
      expect(got.messages.map((m) => m.text)).toEqual(['first question', 'first answer'])
      expect(got.degraded).toMatchObject({ reason: 'source_failed' })
      got = await read({ ok: true, main: deltas })
      expect(got.degraded, 'no word on the window: not called whole').toMatchObject({ reason: 'source_failed' })
      // A file that has no line and was not cut is still "no lines": the copy, unmarked.
      got = await read({ ok: true, main: '', cut: false })
      expect(got.messages.map((m) => m.text)).toEqual(['first question', 'first answer'])
      expect(got.degraded).toBeUndefined()
      // A whole file with no row yet answers itself: an empty conversation that is the truth.
      got = await read({ ok: true, main: deltas, cut: false })
      expect(got.messages).toEqual([])
      expect(got.degraded).toBeUndefined()
      // No copy to serve in its place (a session born while the Mac was away): the window's own answer, which says rows exist before it.
      await fs.rm(transcriptCachePath(SID), { force: true })
      const bare = await read({ ok: true, main: deltas, cut: true }) as unknown as { messages: unknown[]; truncated: boolean; degraded?: unknown }
      expect(bare).toMatchObject({ messages: [], truncated: true })
      expect(bare.degraded).toBeUndefined()
    })

    it('the Mac here: a rich read is the Mac\'s, and the host is not asked', async () => {
      k.macHere = true
      host.page = () => HOST_PAGE
      k.macAnswer = (action) => (action === 'transcript'
        ? { ok: true, result: { version: 1, sessionId: SID, exportedAt: SAVED_AT, truncated: false, messages: [{ role: 'user', text: 'from the Mac', timestamp: SAVED_AT }] } }
        : { ok: true, result: {} })
      const res = await get(`/sessions/${SID}/transcript?fresh=1&rich=1`)
      expect((res.body.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['from the Mac'])
      expect(hostCalls('readTranscriptPage')).toEqual([])
    })
  })

  for (const query of ['fresh=1', 'fresh=1&rich=1']) {
    it(`a fresh read the daemon refuses serves the synced copy marked as the copy (${query})`, async () => {
      const res = await get(`/sessions/${SID}/transcript?${query}`)
      expect(res.status).toBe(200)
      expect((res.body.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['first question', 'first answer'])
      expect(res.body.degraded).toMatchObject({ reason: 'source_failed', savedAt: SAVED_AT })
      expect(typeof res.body.degraded.ageSeconds).toBe('number')
    })
  }

  it('the host\'s bridge down: the copy, marked', async () => {
    k.hostBridge = false
    const res = await get(`/sessions/${SID}/transcript?fresh=1`)
    expect(res.status).toBe(200)
    expect(res.body.degraded).toMatchObject({ reason: 'source_failed', savedAt: SAVED_AT })
  })

  it('a read slower than the old 5 s cut still answers fresh: only the bridge request\'s own deadline bounds it', async () => {
    k.readHistory = () => new Promise((resolve) => setTimeout(() => resolve({ ok: true, main: jsonl([
      { type: 'user', timestamp: '2026-12-08T10:30:00Z', message: { content: 'slow question' } },
    ]) }), 6_000))
    const res = await get(`/sessions/${SID}/transcript?fresh=1`)
    expect(res.status).toBe(200)
    expect((res.body.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['slow question'])
    expect(res.body.degraded).toBeUndefined()
  }, 30_000)

  it('a read the bridge request timed out on: the copy, marked slow_source', async () => {
    k.readHistory = () => { throw new BridgeTimeoutError('bridge request timed out: read-history → devbox') }
    const res = await get(`/sessions/${SID}/transcript?fresh=1`)
    expect(res.status).toBe(200)
    expect(res.body.degraded).toMatchObject({ reason: 'slow_source', savedAt: SAVED_AT })
  })

  it('a request that failed: the copy, marked source_failed', async () => {
    k.readHistory = () => { throw new Error('socket hang up') }
    const res = await get(`/sessions/${SID}/transcript?fresh=1`)
    expect(res.status).toBe(200)
    expect(res.body.degraded).toMatchObject({ reason: 'source_failed', savedAt: SAVED_AT })
  })

  it('no mark where no live read applies: an ACP stream, a stopped session, no host', async () => {
    // An ACP session's stream is keyed by its runtime id: a read by the session id answers no lines.
    k.readHistory = (sid) => (sid === ACP ? { ok: true, main: '' } : { ok: false, error: 'read-history: a session of another Walnut', errorKind: 'not_owner' })
    for (const sid of [ACP, STOPPED, NOHOST]) {
      const res = await get(`/sessions/${sid}/transcript?fresh=1`)
      expect(res.status, `${sid}: ${JSON.stringify(res.body)}`).toBe(200)
      expect((res.body.messages as Array<{ text: string }>).map((m) => m.text), sid).toEqual(['first question', 'first answer'])
      expect(res.body.degraded, sid).toBeUndefined()
    }
    // The stopped one was still asked (its last turn may be newer than the copy). A session the
    // companion runs itself is read on its own disk: tests/e2e/cloud-own-session-phone-e2e.test.ts.
    expect(k.calls.filter((c) => c[1] === 'read-history').map((c) => c[2].sid).sort()).toEqual([ACP, STOPPED].sort())
  })

  it('a stopped session whose host\'s bridge is down: the copy, unmarked', async () => {
    k.hostBridge = false
    const res = await get(`/sessions/${STOPPED}/transcript?fresh=1`)
    expect(res.status).toBe(200)
    expect(res.body.degraded).toBeUndefined()
  })

  it('a row the host\'s link tells makes the next fresh read a new one, inside the read cache\'s window', async () => {
    k.readHistory = () => ({ ok: true, main: jsonl([{ type: 'user', timestamp: '2026-12-08T10:30:00Z', message: { content: 'q' } }]) })
    const reads = () => k.calls.filter((c) => c[1] === 'read-history').length
    await get(`/sessions/${SID}/transcript?fresh=1`)
    await get(`/sessions/${SID}/transcript?fresh=1`)
    expect(reads(), 'nothing changed: the read is reused').toBe(1)
    link!.onText(JSON.stringify({ ch: 'sf', op: 'facts', recs: [{ seq: 3, sid: SID, name: 'row', data: { patch: { process_status: 'running' } } }] }))
    await link!.idle()
    await get(`/sessions/${SID}/transcript?fresh=1`)
    expect(reads(), 'a row changed: read again').toBe(2)
    link!.onText(JSON.stringify({ ch: 'sf', op: 'facts', recs: [{ seq: 4, sid: SID, name: 'session:result', data: { result: 'done' } }] }))
    await link!.idle()
    await get(`/sessions/${SID}/transcript?fresh=1`)
    expect(reads(), 'a turn ended: read again').toBe(3)
    link!.onText(JSON.stringify({ ch: 'sf', op: 'facts', recs: [{ seq: 5, sid: SID, name: 'live', data: { state: { turnRunning: false } } }] }))
    await link!.idle()
    await get(`/sessions/${SID}/transcript?fresh=1`)
    expect(reads(), 'a state changed: read again').toBe(4)
    // A text delta is no new line of the transcript: the read is reused.
    link!.onText(JSON.stringify({ ch: 'sf', op: 'flow', sid: SID, name: 'session:text-delta', data: { delta: 'x' } }))
    await link!.idle()
    await get(`/sessions/${SID}/transcript?fresh=1`)
    expect(reads(), 'a delta: reused').toBe(4)
  })

  // 2026-12-09, a real absence: the Mac's bridge was up for a moment while this companion still led the
  // host, the route relayed the phone's rich read to it first, and each read took the relay's 10 s.
  it('a rich read, or an older page, is not asked of a Mac that is heard but away: the host\'s read answers, and no relay goes out', async () => {
    k.macHere = true
    k.stillLeads = true
    k.readHistory = () => ({ ok: true, main: jsonl([
      { type: 'user', timestamp: '2026-12-08T10:30:00Z', message: { content: 'asked while the Mac slept' } },
    ]) })
    const toMac = () => k.calls.filter((c) => c[0] === '__local__')
    const newest = await get(`/sessions/${SID}/transcript?fresh=1&rich=1&visible=20`)
    expect(newest.status, JSON.stringify(newest.body)).toBe(200)
    expect((newest.body.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['asked while the Mac slept'])
    expect(newest.body.degraded).toBeUndefined()
    const older = await get(`/sessions/${SID}/transcript?rich=1&before=${encodeURIComponent('2026-12-08T10:30:00.000Z')}`)
    expect(older.status).toBe(503)
    expect(older.body.error.code).toBe('page_unavailable')
    expect(toMac()).toEqual([])
    // A session no host judges is still read from the Mac in that stretch, as before.
    await get(`/sessions/${NOHOST}/transcript?fresh=1&rich=1&visible=20`)
    expect(toMac().map((c) => [c[1], c[2].action])).toContainEqual(['session.control', 'transcript'])
  })

  it('with the Mac here, a host-run session\'s rich read is relayed to it as before', async () => {
    k.macHere = true
    await get(`/sessions/${SID}/transcript?fresh=1&rich=1&visible=20`)
    expect(k.calls.filter((c) => c[0] === '__local__').map((c) => [c[1], c[2].action])).toContainEqual(['session.control', 'transcript'])
  })

  it('a read that did not ask for fresh rows is the copy as before, unmarked', async () => {
    const res = await get(`/sessions/${SID}/transcript`)
    expect(res.status).toBe(200)
    expect(res.body.degraded).toBeUndefined()
    expect(k.calls.filter((c) => c[1] === 'read-history')).toEqual([])
  })
})

describe('the queue of a host-run session, the Mac away', () => {
  it('lists the rows the host keeps parked, as the Mac\'s answer lists them', async () => {
    const res = await get(`/sessions/${SID}/queue`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.messages).toHaveLength(1)
    expect(res.body.messages[0]).toMatchObject({ id: PARKED.id, status: 'parked', message: 'parked on the host', words: 'parked on the host', onHost: true })
    expect(res.body.partial).toBeUndefined()
    expect(hostCalls('readParkedRows')).toHaveLength(1)
    expect(hostCalls('readParkedRows')[0]).toMatchObject({ method: 'POST', path: '/host-api/sessions/call', body: { sid: SID, target: 'lifecycle', member: 'readParkedRows' } })
    expect(k.calls.filter((c) => c[0] === '__local__')).toEqual([])
  })

  it('a host that does not take the read call gets today\'s answer', async () => {
    host.older = true
    const res = await get(`/sessions/${SID}/queue`)
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('bridge_offline')
  })

  it('a host that does not answer in time is today\'s 503, not an empty list', async () => {
    host.answered = false
    const res = await get(`/sessions/${SID}/queue`)
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('bridge_offline')
  }, 20_000)

  it('the sends the companion holds join the host\'s rows: the host\'s first, then the held ones, a held id listed once', async () => {
    host.parked = [PARKED, PARKED2]
    k.banked = [
      { messageId: 'qm-held-1', sessionId: SID, message: 'held here', at: '2026-12-08T10:07:00.000Z' },
      { messageId: PARKED2.id, sessionId: SID, message: 'parked second', at: '2026-12-08T10:06:00.000Z' },
      { messageId: 'qm-held-other', sessionId: ACP, message: 'another session', at: '2026-12-08T10:07:00.000Z' },
    ]
    const res = await get(`/sessions/${SID}/queue`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect((res.body.messages as Array<{ id: string; status: string }>).map((m) => [m.id, m.status])).toEqual([[PARKED.id, 'parked'], ['qm-held-1', 'pending'], [PARKED2.id, 'pending']])
    expect(res.body.partial).toBeUndefined()
  })

  it('the host silent while the companion holds sends: the held ones, marked partial', async () => {
    host.answered = false
    k.banked = [{ messageId: 'qm-held-1', sessionId: SID, message: 'held here', at: '2026-12-08T10:07:00.000Z' }]
    const res = await get(`/sessions/${SID}/queue`)
    expect(res.status).toBe(200)
    expect((res.body.messages as Array<{ id: string }>).map((m) => m.id)).toEqual(['qm-held-1'])
    expect(res.body.partial).toBe(true)
  }, 20_000)
})

describe('a parked row\'s actions on a host-run session, the Mac away', () => {
  const del = (mid: string) => request(app()).delete(`/api/v1/sessions/${SID}/queue/${mid}`)
  const sendNow = (mid: string, body: Record<string, unknown> = {}) => request(app()).post(`/api/v1/messages/${mid}/send-now`).send(body)

  it('Withdraw goes to the host, which removes its row', async () => {
    const res = await del(PARKED.id)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body).toEqual({ ok: true })
    expect(hostCalls('discardQueuedRow')).toHaveLength(1)
    // Who asked and from where, for the ledger's step on the host (person-row-guard.ts removalExit), as the Mac records it.
    expect(hostCalls('discardQueuedRow')[0]).toMatchObject({ body: { sid: SID, target: 'lifecycle', member: 'discardQueuedRow', args: [PARKED.id, { step: 'removed', why: 'discarded by human from the api', via: 'api' }] } })
    expect(macCalls()).toEqual([])
  })

  it('a session\'s Withdraw of the person\'s own row is refused (his words stay); of an agent\'s row it goes', async () => {
    host.parked = [{ ...PARKED, sentBy: 'person' } as typeof PARKED, { ...PARKED2, sentBy: 'agent' } as typeof PARKED]
    const asSession = (mid: string) => request(app()).delete(`/api/v1/sessions/${SID}/queue/${mid}`).set('x-walnut-caller-sid', ACP)
    const kept = await asSession(PARKED.id)
    expect(kept.status, JSON.stringify(kept.body)).toBe(409)
    expect(kept.body.error.code).toBe('person_words_kept')
    expect(hostCalls('discardQueuedRow')).toEqual([])
    expect((await asSession(PARKED2.id)).status).toBe(200)
    expect(hostCalls('discardQueuedRow').map((f) => (f.body as { args: unknown[] }).args[0])).toEqual([PARKED2.id])
  })

  it('Withdraw of a row the host no longer has: the Mac\'s 409', async () => {
    const res = await del('qm-mobile-gone-1')
    expect(res.status).toBe(409)
    expect(res.body.error.message).toBe('Message not deletable (already processing or not found)')
  })

  it('an edit is refused as the Mac refuses an edit of a host\'s row, and nothing goes anywhere', async () => {
    const res = await request(app()).patch(`/api/v1/sessions/${SID}/queue/${PARKED.id}`).send({ text: 'new words' })
    expect(res.status).toBe(409)
    expect(res.body.error).toMatchObject({ code: 'conflict', message: 'Message not editable (already processing or not found)' })
    expect(host.frames.filter((f) => f.op === 'call')).toEqual([])
    expect(macCalls()).toEqual([])
  })

  it('Send now of a row the queue listed goes to the host, the person\'s Retry that puts it back in line', async () => {
    await get(`/sessions/${SID}/queue`)
    const res = await sendNow(PARKED.id, { interrupt: false })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body).toEqual({ sent: true, messageId: PARKED.id, sessionId: SID })
    expect(hostCalls('sendQueuedRowNow')[0]).toMatchObject({ body: { sid: SID, member: 'sendQueuedRowNow', args: [PARKED.id, 'web-ui-retry', true] } })
  })

  it('Send now naming its session sends without a list read first; a row the host lost is the Mac\'s not_queued', async () => {
    expect((await sendNow(PARKED.id, { sessionId: SID })).status).toBe(200)
    const gone = await sendNow('qm-mobile-gone-1', { sessionId: SID })
    expect(gone.status).toBe(409)
    expect(gone.body.error.code).toBe('not_queued')
  })

  it('an older host, or a row of no known session: today\'s answers (the relay for Withdraw, 501 for Send now)', async () => {
    expect((await sendNow('qm-mobile-unknown-1')).body.error.code).toBe('not_supported_cloud')
    host.older = true
    const res = await del(PARKED.id)
    expect(res.status).toBe(503)
    expect(macCalls()).toEqual(['queue.delete'])
    expect((await sendNow(PARKED.id, { sessionId: SID })).body.error.code).toBe('not_supported_cloud')
  })
})

describe('the controls of a host-run session, the Mac away', () => {
  it('a Claude session: the mode the host keeps on its row', async () => {
    const res = await get(`/sessions/${SID}/controls`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body).toMatchObject({ engine: 'claude', controls: [{ id: 'mode', type: 'select', currentValue: 'accept' }] })
  })

  it('an ACP session: its controls cannot be changed while the Mac is away, so the read says why (409), never an empty list', async () => {
    const res = await get(`/sessions/${ACP}/controls`)
    expect(res.status, JSON.stringify(res.body)).toBe(409)
    expect(res.body.error).toEqual({ code: 'conflict', message: 'Codex controls change only while the Mac answers' })
    expect(host.frames.filter((f) => f.op === 'call')).toEqual([])
  })

  it('a Claude session\'s mode change goes to the host and answers the mode it kept', async () => {
    const res = await request(app()).post(`/api/v1/sessions/${SID}/controls`).send({ id: 'mode', value: 'plan' })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body).toMatchObject({ engine: 'claude', controls: [{ id: 'mode', type: 'select', currentValue: 'plan' }] })
    expect(hostCalls('changeSessionModeOf')[0]).toMatchObject({ body: { sid: SID, target: 'lifecycle', member: 'changeSessionModeOf', args: ['plan'] } })
    expect(macCalls()).toEqual([])
  })

  it('a control other than the mode, or an ACP session\'s: refused here, nothing goes to the host or the Mac', async () => {
    const other = await request(app()).post(`/api/v1/sessions/${SID}/controls`).send({ id: 'effort', value: 'high' })
    expect(other.status).toBe(400)
    const acp = await request(app()).post(`/api/v1/sessions/${ACP}/controls`).send({ id: 'mode', value: 'auto' })
    expect(acp.status).toBe(409)
    expect(host.frames.filter((f) => f.op === 'call')).toEqual([])
    expect(macCalls()).toEqual([])
  })
})

describe('what stays as it was', () => {
  it('the host\'s link down: the queue and the controls answer today\'s 503 with its sentence', async () => {
    _resetCompanionListenerForTesting()
    const queue = await get(`/sessions/${SID}/queue`)
    const controls = await get(`/sessions/${SID}/controls`)
    for (const r of [queue, controls]) {
      expect(r.status).toBe(503)
      expect(r.body.error.code).toBe('bridge_offline')
    }
    expect(queue.body.error.message).toBe(controls.body.error.message)
  })

  it('the host\'s link down: a parked row\'s Withdraw and edit are relayed as before, and Send now is today\'s 501', async () => {
    _resetCompanionListenerForTesting()
    expect((await request(app()).delete(`/api/v1/sessions/${SID}/queue/${PARKED.id}`)).status).toBe(503)
    expect((await request(app()).patch(`/api/v1/sessions/${SID}/queue/${PARKED.id}`).send({ text: 'x' })).status).toBe(503)
    const now = await request(app()).post(`/api/v1/messages/${PARKED.id}/send-now`).send({ sessionId: SID })
    expect(now.body.error.code).toBe('not_supported_cloud')
    expect(macCalls()).toEqual(['queue.delete', 'queue.edit'])
    expect(host.frames.filter((f) => f.op === 'call')).toEqual([])
  })

  it('the Mac here: every read is relayed to it, and nothing goes to the host\'s link', async () => {
    k.macHere = true
    k.macAnswer = (action) => (action === 'queue' ? { ok: true, result: { messages: [] } } : action === 'controls' ? { ok: true, result: { engine: 'claude', controls: [] } } : { ok: false, error: 'unexpected' })
    expect((await get(`/sessions/${SID}/queue`)).body).toEqual({ messages: [] })
    expect((await get(`/sessions/${SID}/controls`)).body).toEqual({ engine: 'claude', controls: [] })
    expect(host.frames.filter((f) => f.op === 'call')).toEqual([])
    expect(k.calls.filter((c) => c[0] === '__local__').map((c) => c[2].action)).toEqual(['queue', 'controls'])
  })

  // 2026-12-09, a real sleep: the Mac was heard again (a wake, a moment awake in its sleep) while the
  // companion still led the host. The away check went by the heartbeat alone, so each read was
  // relayed to a Mac that did not answer and took the relay's 10 s.
  it('the Mac heard again but the lead not taken back: the reads still go to the host, none to the Mac', async () => {
    k.macHere = true
    k.stillLeads = true
    k.macAnswer = () => { throw new Error('the Mac must not be asked while the companion leads') }
    const queue = await get(`/sessions/${SID}/queue`)
    expect(queue.status, JSON.stringify(queue.body)).toBe(200)
    expect(queue.body.messages).toHaveLength(1)
    expect(queue.body.messages[0]).toMatchObject({ id: PARKED.id, onHost: true })
    const controls = await get(`/sessions/${SID}/controls`)
    expect(controls.status, JSON.stringify(controls.body)).toBe(200)
    expect(hostCalls('readParkedRows')).toHaveLength(1)
    const mode = await request(app()).post(`/api/v1/sessions/${SID}/controls`).send({ id: 'mode', value: 'plan' })
    expect(mode.status, JSON.stringify(mode.body)).toBe(200)
    expect(hostCalls('changeSessionModeOf')).toHaveLength(1)
    expect(k.calls.filter((c) => c[0] === '__local__')).toEqual([])
  })

  // The phone's calls are answered here once the heartbeat is quiet for three beats (v1-forward/proxy.ts
  // macAnswers `primary-silent`), before the companion takes the lead at the takeover window (60 s
  // here): in between, a read must not be relayed to a Mac that is already not asked.
  it('the Mac quiet for three heartbeats, its bridge still up, the lead not taken yet: the reads go to the host', async () => {
    k.macHere = true
    k.stillLeads = false
    k.quietMs = 50_000
    k.macAnswer = () => { throw new Error('the Mac must not be asked once it is quiet for three heartbeats') }
    const queue = await get(`/sessions/${SID}/queue`)
    expect(queue.status, JSON.stringify(queue.body)).toBe(200)
    expect(queue.body.messages[0]).toMatchObject({ id: PARKED.id, onHost: true })
    expect(k.calls.filter((c) => c[0] === '__local__')).toEqual([])
  })

  it('the Mac quiet for less than three heartbeats and nothing led: the reads are still relayed to it', async () => {
    k.macHere = true
    k.stillLeads = false
    k.quietMs = 30_000
    k.macAnswer = (action) => (action === 'queue' ? { ok: true, result: { messages: [] } } : { ok: false, error: 'unexpected' })
    expect((await get(`/sessions/${SID}/queue`)).body).toEqual({ messages: [] })
    expect(host.frames.filter((f) => f.op === 'call')).toEqual([])
  })
})

// 2026-12-10: after two deploy restarts the Mac's server was up, its bridge connected and its
// heartbeat heard, while it still took its hosts back. Every read of a session on a dev host was
// relayed to it and waited: the queue 10 to 20 s each (its relay's 30 s deadline), the transcript 10 s.
describe('a host-run session, the Mac heard but not answering', () => {
  const MAC_QUEUE = { ok: true, result: { messages: [{ id: 'qm-on-mac', sessionId: SID, message: 'queued on the Mac', status: 'pending' }] } }
  const answers = (action: string): Record<string, unknown> => (
    action === 'queue' ? MAC_QUEUE
      : action === 'controls' ? { ok: true, result: { engine: 'claude', controls: [] } }
        : action === 'detail' ? { ok: true, result: { session: { claudeSessionId: SID, title: 'from the Mac' }, pendingPermissions: [] } }
          : action === 'transcript' ? { ok: true, result: { version: 1, sessionId: SID, exportedAt: SAVED_AT, truncated: false, messages: [{ role: 'user', text: 'from the Mac', timestamp: SAVED_AT }] } }
            : { ok: false, error: 'unexpected' })
  const HELD = { messageId: 'qm-held-1', sessionId: SID, message: 'held here', at: '2026-12-08T10:07:00.000Z' }
  beforeEach(() => {
    k.macHere = true
    k.stillLeads = false
    k.macAnswer = answers
  })

  it('a restart the Mac announced has not ended: the detail, the controls and the newest page come from the host, the queue is told off at once, and the Mac is asked nothing', async () => {
    k.restartingMs = 60_000
    k.macAnswer = () => { throw new Error('a Mac that announced a restart must not be asked a host-run session\'s read') }
    k.readHistory = () => ({ ok: true, messages: [{ type: 'user', timestamp: SAVED_AT, message: { role: 'user', content: 'first question' } }] })
    const detail = await get(`/sessions/${SID}`)
    expect(detail.status, JSON.stringify(detail.body)).toBe(200)
    expect(detail.body).toMatchObject({ viaHost: true, session: { claudeSessionId: SID } })
    const controls = await get(`/sessions/${SID}/controls`)
    expect(controls.status, JSON.stringify(controls.body)).toBe(200)
    expect(controls.body.engine).toBe('claude')
    const page = await get(`/sessions/${SID}/transcript?rich=1&fresh=1`)
    expect(page.status, JSON.stringify(page.body)).toBe(200)
    // Only the Mac holds the rows on their way to the host: no list is better than a list
    // without them, which the phone reads as "delivered".
    const queue = await get(`/sessions/${SID}/queue`)
    expect(queue.status).toBe(503)
    expect(queue.body.error).toMatchObject({ code: 'bridge_offline', message: expect.stringContaining('restarting or busy') })
    expect(hostCalls('readParkedRows')).toEqual([])
    const older = await get(`/sessions/${SID}/transcript?before=${encodeURIComponent(SAVED_AT)}`)
    expect(older.status).toBe(503)
    expect(older.body.error).toMatchObject({ code: 'page_unavailable', message: expect.stringContaining('not answering right now') })
    expect(macCalls()).toEqual([])
  })

  it('a slow Mac gets no list even when the companion holds rows: one without the Mac\'s rows reads on the phone as "delivered"', async () => {
    k.restartingMs = 60_000
    k.banked = [HELD]
    const queue = await get(`/sessions/${SID}/queue`)
    expect(queue.status).toBe(503)
    expect(queue.body.error).toMatchObject({ code: 'bridge_offline', message: expect.stringContaining('restarting or busy') })
    expect(macCalls()).toEqual([])
    // The same for a queue read that went out and got no answer.
    k.restartingMs = null
    k.macSilent = true
    const late = await get(`/sessions/${SID}/queue`)
    expect(late.status).toBe(503)
    expect(late.body.error.message).toContain('restarting or busy')
    expect(late.body.messages).toBeUndefined()
  })

  it('a Mac that cannot be reached at all (no bridge) keeps the list of what the companion holds, marked partial', async () => {
    k.macHere = false
    k.quietMs = 1_000
    k.banked = [{ ...HELD, sessionId: NOHOST }]
    const queue = await get(`/sessions/${NOHOST}/queue`)
    expect(queue.status, JSON.stringify(queue.body)).toBe(200)
    expect(queue.body).toMatchObject({ partial: true })
    expect(queue.body.messages.map((m: { id: string }) => m.id)).toEqual(['qm-held-1'])
    expect(primarySuspect()).toBe(false)
  })

  it('a suspect Mac tells every session\'s queue off at once, one no host stands for too, until a call is answered', async () => {
    notePrimaryUnanswered(Date.now() - 5)
    const r = await get(`/sessions/${NOHOST}/queue`)
    expect(r.status).toBe(503)
    expect(r.body.error).toMatchObject({ code: 'bridge_offline', message: expect.stringContaining('restarting or busy') })
    expect(macCalls()).toEqual([])
    expect((await get(`/sessions/${NOHOST}/controls`)).status).toBe(200)
    expect((await get(`/sessions/${NOHOST}/queue`)).body).toEqual({ messages: MAC_QUEUE.result.messages })
  })

  it('a Mac only slow is still asked the newest page of a host-run session whose host is not linked: there is no host to read', async () => {
    _resetCompanionListenerForTesting()
    notePrimaryUnanswered(Date.now() - 5)
    await get(`/sessions/${SID}/transcript?rich=1`)
    expect(macCalls()).toEqual(['transcript'])
  })

  it('a Mac that answers nothing is waited for once; the reads after it are not asked of it', async () => {
    _setHostRunMacReadMsForTesting(60)
    k.macSilent = true
    const detail = await get(`/sessions/${SID}`)
    expect(detail.body).toMatchObject({ viaHost: true })
    expect(macCalls()).toEqual(['detail'])
    expect(k.macDeadlines).toEqual([60])
    expect(primarySuspect()).toBe(true)
    // Asked of the Mac again, each of these would wait: the Mac is silent.
    const controls = await get(`/sessions/${SID}/controls`)
    expect(controls.status, JSON.stringify(controls.body)).toBe(200)
    expect((await get(`/sessions/${SID}`)).body).toMatchObject({ viaHost: true })
    expect((await get(`/sessions/${SID}/queue`)).status).toBe(503)
    expect((await get(`/sessions/${NOHOST}/queue`)).status).toBe(503)
    expect((await get(`/sessions/${SID}/transcript?rich=1`)).status).toBe(200)
    expect(macCalls()).toEqual(['detail'])
    // An older page has no other source: a Mac only suspected is still asked for it.
    await get(`/sessions/${SID}/transcript?before=${encodeURIComponent(SAVED_AT)}`)
    expect(macCalls()).toEqual(['detail', 'transcript'])
  })

  it('the queue waits 8 s for the Mac, not the relay\'s 30, and an unanswered one marks it', async () => {
    k.macSilent = true
    const queue = await get(`/sessions/${SID}/queue`)
    expect(queue.status).toBe(503)
    // A read's own words, not a write's "it may have done it: check before you try again".
    expect(queue.body.error).toMatchObject({ code: 'bridge_offline', message: expect.stringContaining('restarting or busy') })
    expect(queue.body.error.message).not.toContain('may have')
    expect(k.macDeadlines).toEqual([8_000])
    expect(primarySuspect()).toBe(true)
    expect(hostCalls('readParkedRows')).toEqual([])
  })

  it('a heavy read left unanswered marks nothing: a transcript page can run past its deadline on a Mac that is fine', async () => {
    k.macSilent = true
    const page = await get(`/sessions/${SID}/transcript?rich=1`)
    expect(page.status, JSON.stringify(page.body)).toBe(200)
    expect(macCalls()).toEqual(['transcript'])
    expect(k.macDeadlines[0]).toBeGreaterThanOrEqual(10_000)
    expect(primarySuspect()).toBe(false)
  })

  it('a call that was never sent marks nothing', async () => {
    k.macHere = false
    k.quietMs = 1_000
    const r = await get(`/sessions/${NOHOST}/controls`)
    expect(r.status).toBe(503)
    expect(primarySuspect()).toBe(false)
  })

  it('once the Mac answers a call again, the reads are asked of it again', async () => {
    notePrimaryUnanswered(Date.now() - 5)
    expect((await get(`/sessions/${SID}`)).body).toMatchObject({ viaHost: true })
    expect(macCalls()).toEqual([])
    // A read only the Mac can answer is still asked of it, and its answer clears the mark.
    expect((await get(`/sessions/${NOHOST}/controls`)).status).toBe(200)
    expect(primarySuspect()).toBe(false)
    expect((await get(`/sessions/${SID}/queue`)).body).toEqual({ messages: MAC_QUEUE.result.messages })
    expect((await get(`/sessions/${SID}`)).body).toMatchObject({ session: { title: 'from the Mac' } })
    expect(macCalls()).toEqual(['controls', 'queue', 'detail'])
  })

  it('the mark lasts SUSPECT_MS at most, an answer after the read was asked clears it, and a long call that runs out after a newer answer marks nothing', () => {
    const t = Date.now()
    notePrimaryUnanswered(t, t + 5_000)
    expect(primarySuspect(t + 5_000 + SUSPECT_MS - 1)).toBe(true)
    expect(primarySuspect(t + 5_000 + SUSPECT_MS)).toBe(false)
    notePrimaryAnswered(t + 6_000)
    expect(primarySuspect(t + 6_001)).toBe(false)
    _resetPrimaryAnswersForTesting()
    // Asked at t, answered nothing by t + 30 s; meanwhile a call asked later was answered at t + 10 s.
    notePrimaryAnswered(t + 10_000)
    notePrimaryUnanswered(t, t + 30_000)
    expect(primarySuspect(t + 30_001)).toBe(false)
    // One asked after that answer and left unanswered marks it.
    notePrimaryUnanswered(t + 20_000, t + 25_000)
    expect(primarySuspect(t + 30_001)).toBe(true)
  })

  it('the Mac answering in time: its own answers, with what the companion holds, and nothing goes to the host\'s link', async () => {
    _setHostRunMacReadMsForTesting(60)
    k.banked = [HELD]
    const queue = await get(`/sessions/${SID}/queue`)
    expect(queue.body.partial).toBeUndefined()
    expect(queue.body.messages.map((m: { id: string }) => m.id)).toEqual(['qm-on-mac', 'qm-held-1'])
    expect((await get(`/sessions/${SID}/controls`)).body).toEqual({ engine: 'claude', controls: [] })
    expect((await get(`/sessions/${SID}`)).body).toMatchObject({ session: { title: 'from the Mac' } })
    expect(host.frames.filter((f) => f.op === 'call')).toEqual([])
    expect(macCalls()).toEqual(['queue', 'controls', 'detail'])
    // The detail and the controls give the Mac the short deadline; the queue its own.
    expect(k.macDeadlines).toEqual([8_000, 60, 60])
  })

  it('a refusal the Mac answered stands: it is no reason to ask the host', async () => {
    k.macAnswer = () => ({ ok: false, error: 'Session not found', errorKind: 'not_found' })
    for (const path of [`/sessions/${SID}/queue`, `/sessions/${SID}/controls`, `/sessions/${SID}`]) {
      const r = await get(path)
      expect(r.status, `${path} ${JSON.stringify(r.body)}`).toBe(404)
    }
    expect(host.frames.filter((f) => f.op === 'call')).toEqual([])
    expect(primarySuspect()).toBe(false)
  })

  it('an ACP session\'s controls, which only the Mac reads, are asked of it however slow it is: no host answer says the Mac is away', async () => {
    k.restartingMs = 60_000
    k.macAnswer = (action) => (action === 'controls' ? { ok: true, result: { engine: 'codex', controls: [{ id: 'mode' }] } } : { ok: false, error: 'unexpected' })
    const r = await get(`/sessions/${ACP}/controls`)
    expect(r.status, JSON.stringify(r.body)).toBe(200)
    expect(r.body.engine).toBe('codex')
    expect(macCalls()).toEqual(['controls'])
    expect(k.macDeadlines[0]).toBeGreaterThanOrEqual(10_000)
  })

  it('a session no host stands for keeps its routes\' own deadlines for the detail and the controls', async () => {
    _setHostRunMacReadMsForTesting(60)
    k.macAnswer = (action) => (action === 'controls' ? { ok: true, result: { engine: 'claude', controls: [] } } : action === 'detail' ? { ok: true, result: { session: { claudeSessionId: NOHOST } } } : { ok: false, error: 'unexpected' })
    await get(`/sessions/${NOHOST}/controls`)
    await get(`/sessions/${NOHOST}`)
    expect(macCalls()).toEqual(['controls', 'detail'])
    for (const ms of k.macDeadlines) expect(ms).toBeGreaterThanOrEqual(10_000)
  })
})
