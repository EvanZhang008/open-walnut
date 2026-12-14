/**
 * A cron arm counts only while its job can still fire (daemon-fold.ts cronJobUntil).
 *
 * 2026-12-14: a local session whose last CronCreate was 3.5 months old was held past its 15-minute
 * idle exit with reason 'cron' (a 7-day timeout) for hours, because the daemon's fold kept every
 * job id it ever saw armed until a CronDelete, and most jobs never get one. The CLI's own rules
 * (Claude Code 2.1.322): a recurring job ends at its first fire on or after created + 7 days, and a
 * --resume keeps it only while it is younger than that, by its original createdAt; a one-shot is
 * kept until its fire, with no 7-day cap; the CronCreate result is {id, humanSchedule, recurring,
 * durable?, nextFireAt?}. The fold now stores each job's end: a recurring one 7 days after its
 * confirmation line plus a day for its final fire, a one-shot at its nextFireAt plus 10 minutes (when
 * the result names no fire time, the one its create's fixed-date cron expression names in this
 * machine's local time, else the recurring bound). A job whose end is unknown (an older daemon's
 * persisted fold, a line with no timestamp) is dated when this daemon first sees it; one an older
 * daemon's carry line names with no end, from the stream file's birth.
 */
import { describe, it, expect } from 'vitest'
// One namespace import, so each case meets the code under test on its own (a missing helper fails
// only the cases that use it).
import * as F from '../../src/providers/daemon-fold.js'
import type { FoldState } from '../../src/providers/daemon-fold.js'

const { assembleSnapshot, foldLine, foldLines, initialFoldState, settledTurnEnd, snapshotDiffers } = F

const SID = 'cron-expiry-0001'
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
/** The CLI's own rules, written out here so the test does not read them from the code it checks. */
const LIFETIME = 7 * DAY
const FINAL_FIRE = DAY
const RECURRING_END = LIFETIME + FINAL_FIRE
const ONE_SHOT_GRACE = 10 * MIN
const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()

const user = (at: number) => JSON.stringify({ type: 'user', session_id: SID, timestamp: iso(at), message: { role: 'user', content: [{ type: 'text', text: 'loop it' }] } })
const create = (at: number, tu = 'tu-1', input: Record<string, unknown> = { cron: '*/10 * * * *' }) => JSON.stringify({
  type: 'assistant', session_id: SID, timestamp: iso(at),
  message: { role: 'assistant', content: [{ type: 'tool_use', id: tu, name: 'CronCreate', input: { prompt: 'check', ...input } }] },
})
/** The expression the CLI writes for a one-shot at `ms`: minute, hour, day and month fixed, in local time. */
const fixedAt = (ms: number) => { const d = new Date(ms); return `${d.getMinutes()} ${d.getHours()} ${d.getDate()} ${d.getMonth() + 1} *` }
/** The confirmation line; `result` is the CronCreate result's own fields (recurring by default). */
const confirm = (at: number | null, tu = 'tu-1', job = 'job-1', result: Record<string, unknown> = { recurring: true }) => JSON.stringify({
  type: 'user', session_id: SID, ...(at !== null ? { timestamp: iso(at) } : {}),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tu, content: `Scheduled job ${job}` }] },
  tool_use_result: { id: job, humanSchedule: 'every 10 minutes', durable: false, ...result },
})
const del = (at: number, job = 'job-1') => JSON.stringify({
  type: 'assistant', session_id: SID, timestamp: iso(at),
  message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-del', name: 'CronDelete', input: { id: job } }] },
})
const result = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'ok', session_id: SID })
const idle = JSON.stringify({ type: 'system', subtype: 'session_state_changed', state: 'idle', session_id: SID })

const fold = (lines: string[]) => foldLines(lines.join('\n') + '\n')
const snap = (s: FoldState, nowMs = NOW) => assembleSnapshot({ foldState: s, pendingCtrl: null, dead: false, pid: 1, exitCode: null, nowMs })
const created = (ago: number, res?: Record<string, unknown>) =>
  fold([user(NOW - ago), create(NOW - ago), confirm(NOW - ago, 'tu-1', 'job-1', res), result, idle])

describe('a recurring job counts for 7 days after its create, and a day for its final fire', () => {
  it('the shared lifetime is the CLI\'s 7 days', () => {
    expect(F.CRON_JOB_LIFETIME_MS).toBe(LIFETIME)
  })

  it('a job confirmed 9 days ago can no longer fire: no cronActive, no cronUntil', () => {
    const s = created(9 * DAY)
    // The fold still knows the job (a CronDelete of it stays a no-op), but nothing reads it as armed.
    expect(Object.keys(s.cronIds)).toEqual(['job-1'])
    expect(snap(s)).toMatchObject({ cronActive: false, cronUntil: null })
    expect(F.cronLiveUntil(s.cronIds, NOW)).toBe(0)
  })

  it('a job confirmed an hour ago is armed until 8 days after its confirmation line', () => {
    const s = created(HOUR)
    expect(s.cronIds['job-1']).toBe(NOW - HOUR + RECURRING_END)
    expect(snap(s)).toMatchObject({ cronActive: true, cronUntil: NOW - HOUR + RECURRING_END, cronJobs: { 'job-1': NOW - HOUR + RECURRING_END } })
    // Between 7 and 8 days the CLI may still run its final fire; past that, nothing.
    expect(snap(s, NOW - HOUR + LIFETIME + HOUR).cronActive).toBe(true)
    expect(snap(s, NOW - HOUR + RECURRING_END)).toMatchObject({ cronActive: false, cronUntil: null, cronJobs: null })
  })

  it('the latest live job sets the expiry; a CronDelete clears its job', () => {
    const s = fold([
      user(NOW - 3 * DAY), create(NOW - 3 * DAY), confirm(NOW - 3 * DAY),
      create(NOW - HOUR, 'tu-2'), confirm(NOW - HOUR, 'tu-2', 'job-2'), result, idle,
    ])
    expect(snap(s).cronUntil).toBe(NOW - HOUR + RECURRING_END)
    const one = foldLine(s, del(NOW, 'job-2'), s.v + 300)
    expect(snap(one)).toMatchObject({ cronActive: true, cronUntil: NOW - 3 * DAY + RECURRING_END })
    const none = foldLine(one, del(NOW, 'job-1'), one.v + 300)
    expect(Object.keys(none.cronIds)).toEqual([])
    expect(snap(none)).toMatchObject({ cronActive: false, cronUntil: null })
  })

  it('a dead CLI whose only cron is past its end lost no work (settledTurnEnd)', () => {
    expect(settledTurnEnd(created(9 * DAY), { fromOffset: 0, pendingCtrl: null, nowMs: NOW })).toBe(true)
    expect(settledTurnEnd(created(HOUR), { fromOffset: 0, pendingCtrl: null, nowMs: NOW })).toBe(false)
  })

  it('a new expiry is a change to push; the same one is not', () => {
    const a = snap(created(2 * HOUR))
    expect(snapshotDiffers(a, snap(created(2 * HOUR)))).toBe(false)
    expect(snapshotDiffers(a, snap(created(HOUR)))).toBe(true)
  })
})

describe('a one-shot counts until its fire, however far ahead', () => {
  it('a one-shot due in 10 days is armed until its fire, past any 7 days', () => {
    const fire = NOW + 10 * DAY
    const s = created(HOUR, { recurring: false, nextFireAt: fire })
    expect(s.cronIds['job-1']).toBe(fire + ONE_SHOT_GRACE)
    expect(snap(s, NOW + 9 * DAY)).toMatchObject({ cronActive: true, cronUntil: fire + ONE_SHOT_GRACE })
    expect(snap(s, fire + ONE_SHOT_GRACE).cronActive).toBe(false)
  })

  it('a one-shot that fired an hour ago no longer counts (no 7 days of over-report)', () => {
    const s = created(2 * DAY, { recurring: false, nextFireAt: iso(NOW - HOUR) })
    expect(snap(s).cronActive).toBe(false)
  })

  it('a one-shot "in 5 minutes" whose result names no fire time ends 10 minutes after the fire its expression names', () => {
    const s = fold([user(NOW), create(NOW, 'tu-1', { cron: fixedAt(NOW + 5 * MIN), recurring: false }), confirm(NOW, 'tu-1', 'job-1', { recurring: false }), result, idle])
    expect(s.cronIds['job-1']).toBe(NOW + 15 * MIN)
    expect(snap(s, NOW + 14 * MIN).cronActive).toBe(true)
    expect(snap(s, NOW + 15 * MIN).cronActive).toBe(false)
    // The same job to the server's runner and attach, read through the shared helper.
    expect(F.cronOneShotFireMs(fixedAt(NOW + 5 * MIN), NOW)).toBe(NOW + 5 * MIN)
  })

  it('a one-shot whose fire is neither in its result nor a fixed time in its expression: the recurring bound, not a year', () => {
    for (const cron of ['*/5 * * * *', '0 9 * * 1', 'not a cron', '61 9 1 1 *', '0 9 31 2 *']) {
      const s = fold([user(NOW - 30 * DAY), create(NOW - 30 * DAY, 'tu-1', { cron, recurring: false }), confirm(NOW - 30 * DAY, 'tu-1', 'job-1', { recurring: false }), result, idle])
      expect(s.cronIds['job-1'], cron).toBe(NOW - 30 * DAY + RECURRING_END)
      expect(snap(s).cronActive, cron).toBe(false)
    }
    expect(F.cronOneShotFireMs('*/5 * * * *', NOW)).toBe(0)
  })

  it('a fixed date already past this year is next year\'s; a matching weekday is kept, another one is no fire', () => {
    const lastMonth = NOW - 31 * DAY
    expect(new Date(F.cronOneShotFireMs(fixedAt(lastMonth), NOW)).getFullYear()).toBe(new Date(lastMonth).getFullYear() + 1)
    const d = new Date(NOW + HOUR)
    const fixed = fixedAt(NOW + HOUR).replace(/\*$/, '')
    expect(F.cronOneShotFireMs(fixed + String(d.getDay()), NOW)).toBe(NOW + HOUR)
    expect(F.cronOneShotFireMs(fixed + String((d.getDay() + 1) % 7), NOW)).not.toBe(NOW + HOUR)
  })
})

describe('a job of unknown end is dated when this daemon first sees it', () => {
  it('an older daemon\'s persisted fold (value 1) loads, and ends a recurring lifetime after the first sight', () => {
    // The checkpoint shape format 8 wrote before this change: every job as 1.
    const old: FoldState = { ...initialFoldState(0), v: 100, cronIds: { 'job-old': 1 } }
    const seen = F.settleCronAges(old, NOW)
    expect(seen.cronIds).toEqual({ 'job-old': NOW + RECURRING_END })
    expect(snap(seen, NOW)).toMatchObject({ cronActive: true, cronUntil: NOW + RECURRING_END })
    // Settling again later keeps the first date: never renewed, never for good.
    const later = F.settleCronAges(seen, NOW + 6 * DAY)
    expect(later).toBe(seen)
    expect(snap(later, NOW + 6 * DAY).cronActive).toBe(true)
    expect(snap(later, NOW + RECURRING_END)).toMatchObject({ cronActive: false, cronUntil: null })
    // Past its end, the settle drops it.
    expect(F.settleCronAges(later, NOW + RECURRING_END).cronIds).toEqual({})
  })

  it('never at once: an unknown job reads live before it is settled', () => {
    const old: FoldState = { ...initialFoldState(0), v: 100, cronIds: { 'job-old': 1 } }
    expect(snap(old, NOW)).toMatchObject({ cronActive: true, cronUntil: NOW + RECURRING_END })
  })

  it('a confirmation with no timestamp: a job is dated by the settle, a one-shot with no fire time too', () => {
    const recurring = fold([user(NOW), create(NOW), confirm(null), result, idle])
    expect(F.settleCronAges(recurring, NOW).cronIds['job-1']).toBe(NOW + RECURRING_END)
    const oneShot = fold([user(NOW), create(NOW), confirm(null, 'tu-1', 'job-1', { recurring: false }), result, idle])
    expect(F.settleCronAges(oneShot, NOW).cronIds['job-1']).toBe(NOW + RECURRING_END)
    // A result that says neither whether it recurs nor its fire: the recurring bound.
    const unknown = fold([user(NOW), create(NOW), confirm(null, 'tu-1', 'job-1', {}), result, idle])
    expect(F.settleCronAges(unknown, NOW).cronIds['job-1']).toBe(NOW + RECURRING_END)
  })

  it('a carry line of an older daemon (no cron_until) ends a lifetime after the stream file\'s birth; one with cron_until keeps each end', () => {
    const oldCarry = JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ['a'] })
    const carried = foldLine(initialFoldState(0), oldCarry, 10)
    const born = NOW - 2 * DAY
    const epoch = `16777220:123456:${born}`
    // The same end at every start (the fold of a small stream starts over each time): from the birth.
    expect(assembleSnapshot({ foldState: carried, pendingCtrl: null, dead: false, pid: 1, exitCode: null, nowMs: NOW, streamEpoch: epoch }).cronUntil).toBe(born + RECURRING_END)
    expect(assembleSnapshot({ foldState: carried, pendingCtrl: null, dead: false, pid: 1, exitCode: null, nowMs: NOW + DAY, streamEpoch: epoch }).cronUntil).toBe(born + RECURRING_END)
    expect(F.settleCronAges(carried, NOW, F.streamBirthMs(epoch)).cronIds).toEqual({ a: born + RECURRING_END })
    // No birth time known: at first sight.
    expect(snap(carried).cronUntil).toBe(NOW + RECURRING_END)
    const carry = JSON.stringify({ type: 'system', subtype: 'walnut_fold_carry', cron_ids: ['a', 'b'], cron_until: { a: NOW - DAY, b: NOW + 20 * DAY } })
    const s = foldLine(initialFoldState(0), carry, 10)
    expect(s.cronIds).toEqual({ a: NOW - DAY, b: NOW + 20 * DAY })
    expect(snap(s)).toMatchObject({ cronUntil: NOW + 20 * DAY, cronJobs: { b: NOW + 20 * DAY } })
  })
})

describe('the server reads the arm a snapshot carries (snapshotCronUntil)', () => {
  it('a new daemon names each job\'s end; jobs the server saw deleted do not count', () => {
    const jobs = { a: NOW + DAY, b: NOW + 3 * DAY }
    expect(F.snapshotCronUntil({ cronActive: true, cronUntil: NOW + 3 * DAY, cronJobs: jobs }, NOW)).toBe(NOW + 3 * DAY)
    expect(F.snapshotCronUntil({ cronActive: true, cronUntil: NOW + 3 * DAY, cronJobs: jobs }, NOW, new Set(['b']))).toBe(NOW + DAY)
    expect(F.snapshotCronUntil({ cronActive: true, cronUntil: NOW + 3 * DAY, cronJobs: jobs }, NOW, new Set(['a', 'b']))).toBe(0)
    expect(F.snapshotCronUntil({ cronActive: false, cronUntil: null, cronJobs: null }, NOW)).toBe(0)
  })

  it('an older daemon says only cronActive: armed for one recurring lifetime from now', () => {
    expect(F.snapshotCronUntil({ cronActive: true }, NOW)).toBe(NOW + RECURRING_END)
    expect(F.snapshotCronUntil({ cronActive: false }, NOW)).toBe(0)
  })
})
