/**
 * Ratchet: every place that arms cron state records when the arm ends. A cron job can fire for at
 * most CRON_JOB_LIFETIME_MS after its create (daemon-fold.ts), so an arm with no expiry holds a
 * session as a running /loop for good.
 *
 * 2026-12-14: the daemon's fold stored every job as `1` and the server's runner kept a boolean set by
 * `= true`; a session whose last CronCreate was 3.5 months old was held past every idle exit with
 * reason 'cron'. Behaviour: tests/providers/daemon-fold-cron-expiry.test.ts,
 * tests/providers/cron-arm-expiry-runner.test.ts, tests/core/session-health-monitor-cron-expiry.test.ts.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const isComment = (line: string) => /^\s*(\*|\/\/|\/\*)/.test(line)
const code = (rel: string) => read(rel).split('\n').filter((l) => !isComment(l))

/** A write to cron arm state: the runner's arm, the fold's job dates, a snapshot's cronActive set true. */
const ARM = /_cronArmed(Until)?\s*=(?!=)|_cron(JobIds|ToolUseIds|SnapshotJobs)\.(set|add)\(|cronIds\[[^\]]+\]\s*=(?!=)|cronActive\s*[:=]\s*true\b/

/** The arm writes there are, by a fragment of their line, each with why it records an expiry. */
const ALLOWED: Record<string, Array<[fragment: string, why: string]>> = {
  'src/providers/claude-code-session.ts': [
    ['private _cronArmedUntil = 0', 'the initial state: not armed'],
    ['if (until > this._cronArmedUntil) this._cronArmedUntil = until', '_armCron, the one arm: an epoch-ms expiry'],
    ['this._cronArmedUntil = 0', 'a dis-arm (the last CronDelete, a rejected create)'],
    ['for (const id of ids) this._cronJobIds.set(id, cronEndOf(ends[id], now))', 'a carried job, until its carried end (none: one lifetime from now)'],
    ['this._cronToolUseIds.set(block.id, { createdAt, recurring:', 'a create awaiting its result: its end comes from its createdAt and kind (cronJobUntil in _cronEnd)'],
    ['this._cronJobIds.set(jobId, cronJobUntil(', 'a confirmed create, until the end its facts give'],
    ["if (!this._cronDeletedIds.has(id) && typeof end === 'number' && end > now) this._cronSnapshotJobs.set(id, end)", 'a job a daemon snapshot names, until the end it names'],
  ],
  'src/providers/daemon-fold.ts': [
    ['next.cronIds[jobId] = cronJobMark({ ...cronJobFactsOf(parsed), cronFireAt:', 'a confirmed create, until the end its facts give (unknown: a mark settleCronAges dates at first sight)'],
    ['next.cronIds[id] = typeof until === \'number\' && until >= CRON_KNOWN_AGE_MIN_MS ? until : CRON_CARRIED_UNDATED', 'a carried job, until the carry\'s cron_until (none: a lifetime from the stream file\'s birth)'],
  ],
  'src/providers/daemon-session-snapshot.ts': [
    ['if (!snap.cronActive && session.diskCronCache && session.diskCronCache.armed) snap.cronActive = true',
      'a durable job on disk, with no cronUntil: the server arms it for one lifetime from each snapshot that says so (snapshotCronUntil)'],
  ],
}

describe('every cron arm records when it ends', () => {
  for (const [file, allowed] of Object.entries(ALLOWED)) {
    it(`${file}: no arm without an expiry`, () => {
      const lines = code(file)
      const arms = lines.filter((l) => ARM.test(l))
      const bare = arms.filter((l) => !allowed.some(([f]) => l.includes(f))).map((l) => l.trim())
      expect(bare, 'a new cron arm: record its expiry (daemon-fold.ts cronJobUntil / snapshotCronUntil), or list it here with why it does').toEqual([])
      // The list only holds arms that are still there.
      expect(allowed.filter(([f]) => !arms.some((l) => l.includes(f))).map(([f]) => f)).toEqual([])
    })
  }

  it('the runner arms only through _armCron, with an expiry from the shared rule', () => {
    const calls = code('src/providers/claude-code-session.ts').filter((l) => /_armCron\(/.test(l) && !/private _armCron\(/.test(l))
    expect(calls.length).toBeGreaterThanOrEqual(2)
    expect(calls.filter((l) => !/_armCron\((cronJobUntil|snapshotCronUntil)\(/.test(l)).map((l) => l.trim())).toEqual([])
  })

  it('the fold\'s snapshot reads the arm from the jobs that can still fire', () => {
    const fold = read('src/providers/daemon-fold.ts')
    expect(fold).toContain('const cronJobs = liveCronJobs(s.cronIds, input.nowMs ?? Date.now(), streamBirthMs(input.streamEpoch))')
    expect(fold).toContain('cronActive: cronUntil > 0,')
    expect(fold).not.toMatch(/cronActive: Object\.keys\(/)
    // The 7-day rule has one copy: no other 7-day constant beside the shared one.
    const sevenDays = /7 \* 24 \* 3600_000|7 \* 24 \* 60 \* 60 \* 1000|604_?800_?000/
    for (const f of ['src/providers/claude-code-session.ts', 'src/providers/daemon-fold.ts']) {
      const hits = code(f).filter((l) => sevenDays.test(l) && !l.includes('export const CRON_JOB_LIFETIME_MS'))
      expect(hits.map((l) => l.trim()), f).toEqual([])
    }
  })
})
