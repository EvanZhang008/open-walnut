/**
 * The server's runner holds a cron arm only while a job can still fire (ClaudeCodeSession's cron
 * arm, daemon-fold.ts CRON_JOB_LIFETIME_MS), from every source it is armed by: the stream lines it
 * reads live (an old create replayed is no live loop), a rotated file's carry line, the attach's
 * tail fold, and a daemon snapshot (a new daemon names the expiry; an older one says only
 * cronActive, which arms for one lifetime from that snapshot, renewed by the next).
 *
 * 2026-12-14: the arm was a boolean set for good, so a session whose last CronCreate was 3.5 months
 * old was held past every idle exit as a running /loop.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest'
import path from 'node:path'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-cron-arm-expiry'))
// attachToExisting reads stream evidence through the daemon file reader; the mock keeps it host-local.
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { ClaudeCodeSession, SessionRunner } from '../../src/providers/claude-code-session.js'
import { bus } from '../../src/core/event-bus.js'
import { WALNUT_HOME } from '../../src/constants.js'
import { endKeptWork } from '../helpers/end-kept-work.js'
import { createSessionRecord, getSessionByClaudeId } from '../../src/core/session-tracker.js'
import { daemonStreamPath } from '../../src/core/session-reconcile.js'
import { assembleSnapshot, foldLines } from '../../src/providers/daemon-fold.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'

const MOCK_CLI = path.resolve(import.meta.dirname, 'mock-claude.mjs')
const HOUR = 3600_000
const DAY = 24 * HOUR
/** The CLI's own rule: a recurring job ends at its first fire on or after 7 days from its creation:
 *  the runner holds it 7 days and a day for that final fire (daemon-fold.ts cronJobUntil). */
const RECURRING_END = 8 * DAY
const iso = (ms: number) => new Date(ms).toISOString()
const MIN = 60_000
/** The expression the CLI writes for a one-shot at `ms`: minute, hour, day and month fixed, in local time. */
const fixedAt = (ms: number) => { const d = new Date(ms); return `${d.getMinutes()} ${d.getHours()} ${d.getDate()} ${d.getMonth() + 1} *` }
const oneShotCreate = (tu: string, at: number, cron: string) => JSON.stringify({ type: 'assistant', timestamp: iso(at), message: { role: 'assistant', content: [{ type: 'tool_use', id: tu, name: 'CronCreate', input: { cron, prompt: 'remind', recurring: false } }] } })

/** A turn that created a recurring /loop at `at` (its lines' timestamps) and ended. */
function loopTurn(sid: string, at: number): string[] {
  return [
    JSON.stringify({ type: 'user', session_id: sid, timestamp: iso(at), message: { role: 'user', content: [{ type: 'text', text: 'watch it' }] } }),
    JSON.stringify({ type: 'assistant', session_id: sid, timestamp: iso(at), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-cron', name: 'CronCreate', input: { cron: '*/10 * * * *', prompt: 'check', recurring: true } }] } }),
    JSON.stringify({ type: 'user', session_id: sid, timestamp: iso(at), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-cron', content: 'Scheduled recurring job job-1' }] }, tool_use_result: { id: 'job-1', recurring: true, durable: false } }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'armed', session_id: sid }),
    JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: sid }),
  ]
}

function runner(sid: string): { s: ClaudeCodeSession; feed: (line: string) => void } {
  const s = new ClaudeCodeSession('task-cron-expiry', 'proj', 'true')
  ;(s as unknown as { claudeSessionId: string }).claudeSessionId = sid
  return { s, feed: (line) => (s as unknown as { handleStreamLine(l: string): void }).handleStreamLine(line) }
}

const daemonSnapshotOf = (lines: string[]) =>
  assembleSnapshot({ foldState: foldLines(lines.join('\n') + '\n'), pendingCtrl: null, dead: false, pid: 1, exitCode: null, nowMs: Date.now() })

beforeEach(() => { bus.clear() })
afterEach(() => { vi.useRealTimers() })

describe('the stream the runner reads live', () => {
  it('a create whose line is 9 days old arms nothing (a replayed old create is no live loop)', () => {
    const { s, feed } = runner('live-stale')
    for (const line of loopTurn('live-stale', Date.now() - 9 * DAY)) feed(line)
    expect(s.cronArmed).toBe(false)
    expect(s.outlivingWork).toEqual([])
  })

  it('a create an hour old is armed until 8 days after its line', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t0 = Date.parse('2026-12-14T12:00:00.000Z')
    vi.setSystemTime(t0)
    const { s, feed } = runner('live-fresh')
    for (const line of loopTurn('live-fresh', t0 - HOUR)) feed(line)
    expect(s.cronArmed).toBe(true)
    vi.setSystemTime(t0 - HOUR + RECURRING_END - 1)
    expect(s.cronArmed).toBe(true)
    vi.setSystemTime(t0 - HOUR + RECURRING_END)
    expect(s.cronArmed).toBe(false)
  })

  it('a one-shot due in 10 days stays armed until its fire (no 7-day cap), then ends', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t0 = Date.parse('2026-12-14T12:00:00.000Z')
    vi.setSystemTime(t0)
    const { s, feed } = runner('live-one-shot')
    const fire = t0 + 10 * DAY
    feed(JSON.stringify({ type: 'assistant', timestamp: iso(t0), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-o', name: 'CronCreate', input: { cron: '0 9 24 12 *', prompt: 'remind', recurring: false } }] } }))
    feed(JSON.stringify({ type: 'user', timestamp: iso(t0), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-o', content: 'ok' }] }, tool_use_result: { id: 'job-o', humanSchedule: 'once', recurring: false, nextFireAt: fire } }))
    vi.setSystemTime(t0 + 9 * DAY)
    expect(s.cronArmed).toBe(true)
    vi.setSystemTime(fire + 11 * 60_000)
    expect(s.cronArmed).toBe(false)
  })

  it('a one-shot "in 5 minutes" whose result names no fire time ends 10 minutes after its expression\'s fire, pending or confirmed', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t0 = Date.parse('2026-12-14T12:00:00.000Z')
    vi.setSystemTime(t0)
    // Its result not in yet: the expression alone ends the pending create.
    const pending = runner('live-one-shot-pending')
    pending.feed(oneShotCreate('tu-p', t0, fixedAt(t0 + 5 * MIN)))
    expect(pending.s.cronArmed).toBe(true)
    // Confirmed with no nextFireAt.
    const { s, feed } = runner('live-one-shot-cron')
    feed(oneShotCreate('tu-q', t0, fixedAt(t0 + 5 * MIN)))
    feed(JSON.stringify({ type: 'user', timestamp: iso(t0), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-q', content: 'ok' }] }, tool_use_result: { id: 'job-q', humanSchedule: 'once', recurring: false } }))
    vi.setSystemTime(t0 + 15 * MIN - 1)
    expect(s.cronArmed).toBe(true)
    expect(pending.s.cronArmed).toBe(true)
    vi.setSystemTime(t0 + 15 * MIN)
    expect(s.cronArmed).toBe(false)
    expect(pending.s.cronArmed).toBe(false)
  })

  it('a one-shot whose expression names no fixed time falls back to the recurring bound, not a year', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t0 = Date.parse('2026-12-14T12:00:00.000Z')
    vi.setSystemTime(t0)
    const { s, feed } = runner('live-one-shot-loose')
    feed(oneShotCreate('tu-l', t0, '*/5 * * * *'))
    vi.setSystemTime(t0 + RECURRING_END - 1)
    expect(s.cronArmed).toBe(true)
    vi.setSystemTime(t0 + RECURRING_END)
    expect(s.cronArmed).toBe(false)
    feed(JSON.stringify({ type: 'user', timestamp: iso(t0), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-l', content: 'ok' }] }, tool_use_result: { id: 'job-l', recurring: false } }))
    expect(s.cronArmed).toBe(false)
  })

  it('a create line with no timestamp is armed from now, and a CronDelete ends it', () => {
    const { s, feed } = runner('live-undated')
    feed(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-c', name: 'CronCreate', input: { cron: '0 * * * *', prompt: 'x' } }] } }))
    feed(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-c', content: 'ok' }] }, tool_use_result: { id: 'job-c' } }))
    expect(s.cronArmed).toBe(true)
    feed(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-d', name: 'CronDelete', input: { id: 'job-c' } }] } }))
    expect(s.cronArmed).toBe(false)
  })

  it('a rotated file\'s carry line arms by each job\'s date; an older daemon\'s carry for one lifetime from now', () => {
    const stale = runner('carry-stale')
    stale.feed(JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ['a'], cron_until: { a: Date.now() - 1000 } }))
    expect(stale.s.cronArmed).toBe(false)
    const old = runner('carry-old')
    old.feed(JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ['a'] }))
    expect(old.s.cronArmed).toBe(true)
  })

  it('a carry line\'s jobs are held until the daemon\'s snapshot answers for them', () => {
    // 2026-12-15: the daemon's fold reads the same line with the stream file's birth, which dates a
    // job an older daemon carried with no end; a date from now kept here would outlive its answer.
    const { s, feed } = runner('carry-answered')
    feed(JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ['a'] }))
    expect(s.cronArmed).toBe(true)
    // The daemon found the job ended (born more than a lifetime ago): its snapshot names none.
    s.setCronArmedFromSnapshot({ cronActive: false, cronUntil: null, cronJobs: null })
    expect(s.cronArmed).toBe(false)
    // A carried job the daemon still holds stays armed until the end it names.
    const live = runner('carry-live')
    live.feed(JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ['b'], cron_until: { b: Date.now() + DAY } }))
    live.s.setCronArmedFromSnapshot({ cronActive: true, cronUntil: Date.now() + DAY, cronJobs: { b: Date.now() + DAY } })
    expect(live.s.cronArmed).toBe(true)
  })

  it('a carry line replayed after a snapshot was applied adds nothing; one read live still arms', () => {
    const { s } = runner('carry-replayed')
    const handle = (line: string, v: number) => (s as unknown as { handleStreamLine(l: string, v?: number): void }).handleStreamLine(line, v)
    ;(s as unknown as { _consumedOffset: number })._consumedOffset = 10_000
    s.setCronArmedFromSnapshot({ cronActive: false, cronUntil: null, cronJobs: null })
    handle(JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ['a'] }), 200)
    expect(s.cronArmed).toBe(false)
    // A rotated file's carry read live (past the watermark) arms until the next snapshot answers.
    handle(JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ['b'], cron_until: { b: Date.now() + DAY } }), 20_000)
    expect(s.cronArmed).toBe(true)
  })
})

describe('a daemon snapshot', () => {
  it('a new daemon\'s snapshot of a job created 9 days ago arms nothing; of one an hour ago, until its expiry', () => {
    const { s } = runner('snap-new')
    s.setCronArmedFromSnapshot(daemonSnapshotOf(loopTurn('snap-new', Date.now() - 9 * DAY)))
    expect(s.cronArmed).toBe(false)
    vi.useFakeTimers({ toFake: ['Date'] })
    const t0 = Date.parse('2026-12-14T12:00:00.000Z')
    vi.setSystemTime(t0)
    s.setCronArmedFromSnapshot(daemonSnapshotOf(loopTurn('snap-new', t0 - HOUR)))
    expect(s.cronArmed).toBe(true)
    vi.setSystemTime(t0 - HOUR + RECURRING_END)
    expect(s.cronArmed).toBe(false)
  })

  it('a snapshot assembled before the fold met a live CronDelete does not arm the deleted job again', () => {
    const sid = 'snap-after-delete'
    const lines = loopTurn(sid, Date.now() - HOUR)
    const stale = daemonSnapshotOf(lines)
    const { s, feed } = runner(sid)
    for (const line of lines) feed(line)
    feed(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-del', name: 'CronDelete', input: { id: 'job-1' } }] } }))
    expect(s.cronArmed).toBe(false)
    s.setCronArmedFromSnapshot(stale)
    expect(s.cronArmed).toBe(false)
  })

  it('a CronDelete of one job a snapshot named leaves the others armed, until their own ends', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t0 = Date.parse('2026-12-14T12:00:00.000Z')
    vi.setSystemTime(t0)
    const { s, feed } = runner('snap-two-jobs')
    s.setCronArmedFromSnapshot({ cronActive: true, cronUntil: t0 + 3 * DAY, cronJobs: { a: t0 + DAY, b: t0 + 3 * DAY } })
    feed(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-da', name: 'CronDelete', input: { id: 'b' } }] } }))
    expect(s.cronArmed).toBe(true)
    vi.setSystemTime(t0 + DAY)
    expect(s.cronArmed).toBe(false)
    vi.setSystemTime(t0)
    feed(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-db', name: 'CronDelete', input: { id: 'a' } }] } }))
    expect(s.cronArmed).toBe(false)
  })

  it('the deleted jobs remembered are bounded by dropping the oldest, so a recent delete still holds', () => {
    const { s, feed } = runner('snap-many-deletes')
    for (let i = 0; i <= 256; i++) {
      feed(JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `tu-d${i}`, name: 'CronDelete', input: { id: `d${i}` } }] } }))
    }
    // A snapshot assembled before the fold met these deletes names one of them.
    s.setCronArmedFromSnapshot({ cronActive: true, cronUntil: Date.now() + DAY, cronJobs: { d200: Date.now() + DAY } })
    expect(s.cronArmed).toBe(false)
    // The oldest is the one let go.
    s.setCronArmedFromSnapshot({ cronActive: true, cronUntil: Date.now() + DAY, cronJobs: { d0: Date.now() + DAY } })
    expect(s.cronArmed).toBe(true)
  })

  it('an older host\'s push that says only cronActive:true arms for a recurring lifetime from it, renewed by the next', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const t0 = Date.parse('2026-12-14T12:00:00.000Z')
    vi.setSystemTime(t0)
    const { s } = runner('snap-old-host')
    s.setCronArmedFromSnapshot({ cronActive: true })
    expect(s.cronArmed).toBe(true)
    vi.setSystemTime(t0 + 5 * DAY)
    s.setCronArmedFromSnapshot({ cronActive: true })
    vi.setSystemTime(t0 + 9 * DAY)
    expect(s.cronArmed).toBe(true)
    vi.setSystemTime(t0 + 5 * DAY + RECURRING_END)
    expect(s.cronArmed).toBe(false)
    // A snapshot saying no cron never disarms (one-way): the live CronDelete is the dis-arm.
    s.setCronArmedFromSnapshot({ cronActive: false })
    expect(s.cronArmed).toBe(false)
  })
})

describe('the attach after a restart', () => {
  let daemon: MockDaemon
  beforeAll(async () => { daemon = await createMockDaemon() })
  afterAll(async () => { await daemon.stop().catch(() => {}) })
  beforeEach(async () => { await endKeptWork(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true }) })
  afterEach(async () => { await endKeptWork(); await fsp.rm(WALNUT_HOME, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {}) })

  async function attachWithStream(sid: string, lines: string[]): Promise<ClaudeCodeSession> {
    const file = daemonStreamPath(sid, null)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    await fsp.writeFile(file, lines.join('\n') + '\n')
    await createSessionRecord(sid, `task-${sid}`, 'proj', '/tmp', { pid: 5151, outputFile: file, messageCount: 1 })
    const record = (await getSessionByClaudeId(sid))!
    const s = await ClaudeCodeSession.attachToExisting(record, MOCK_CLI, `ws://127.0.0.1:${daemon.port}`) as ClaudeCodeSession
    s.detach()
    await fsp.rm(file, { force: true })
    return s
  }

  it('a create the tail fold sees 9 days back arms nothing; an hour back arms', async () => {
    const stale = await attachWithStream('attach-stale', loopTurn('attach-stale', Date.now() - 9 * DAY))
    expect(stale.cronArmed).toBe(false)
    const fresh = await attachWithStream('attach-fresh', loopTurn('attach-fresh', Date.now() - HOUR))
    expect(fresh.cronArmed).toBe(true)
  })

  it('a one-shot the tail fold sees created 9 days back but due in 10 days arms until its fire', async () => {
    const sid = 'attach-one-shot'
    const at = Date.now() - 9 * DAY
    const lines = loopTurn(sid, at).map((l) => l
      .replace('"recurring":true}}]}', '"recurring":false}}]}')
      .replace('"tool_use_result":{"id":"job-1","recurring":true,"durable":false}', `"tool_use_result":{"id":"job-1","recurring":false,"nextFireAt":${Date.now() + 10 * DAY}}`))
    expect(lines.join('\n')).toContain('"nextFireAt"')
    const s = await attachWithStream(sid, lines)
    expect(s.cronArmed).toBe(true)
  })

  it('a snapshot that came while the attach still ran is applied when the session is registered', async () => {
    const sid = 'attach-early-snapshot'
    const file = daemonStreamPath(sid, null)
    await fsp.mkdir(path.dirname(file), { recursive: true })
    // The create is far back: the tail fold arms nothing of it.
    await fsp.writeFile(file, loopTurn(sid, Date.now() - 9 * DAY).join('\n') + '\n')
    await createSessionRecord(sid, `task-${sid}`, 'proj', '/tmp', { pid: 5151, outputFile: file, messageCount: 1 })
    // The daemon holds the CLI, so the attach gets its pipe and the runner registers the session.
    daemon.seedSession(sid, { pid: 5151, alive: true })
    const runnerOf = new SessionRunner(MOCK_CLI)
    runnerOf.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
    // A pull lands before the session exists: the daemon's full fold saw a live loop.
    runnerOf.applySnapshotCron(sid, daemonSnapshotOf(loopTurn(sid, Date.now() - 3 * HOUR)))
    expect(runnerOf.findSessionByClaudeId(sid)).toBeUndefined()
    const record = (await getSessionByClaudeId(sid))!
    const s = await (runnerOf as unknown as { attachNativeRecord(r: typeof record): Promise<ClaudeCodeSession | undefined> }).attachNativeRecord(record)
    try {
      expect(s).toBeDefined()
      expect(s!.cronUnknown).toBe(false)
      expect(s!.cronArmed).toBe(true)
    } finally {
      s?.detach()
      await fsp.rm(file, { force: true })
    }
  })

  it('until the first snapshot the cron state is unknown, and that snapshot settles it', async () => {
    const sid = 'attach-unknown'
    // The create is hours back, outside what the tail fold reads: this window shows none.
    const s = await attachWithStream(sid, loopTurn(sid, Date.now() - 9 * DAY))
    expect(s.cronArmed).toBe(false)
    expect(s.cronUnknown).toBe(true)
    // The daemon's full fold saw a live loop.
    s.setCronArmedFromSnapshot(daemonSnapshotOf(loopTurn(sid, Date.now() - 3 * HOUR)))
    expect(s.cronUnknown).toBe(false)
    expect(s.cronArmed).toBe(true)
  })
})
