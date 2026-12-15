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
    ['for (const id of ids) if (!this._cronDeletedIds.has(id)) this._cronSnapshotJobs.set(id, cronEndOf(ends[id], now))', 'a carried job, until its carried end (none: one lifetime from now), as the daemon\'s own answer the next snapshot replaces'],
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

/** The argument texts of every call of `name(` in `text` (top-level commas, nested brackets kept). */
function callArgs(text: string, name: string): string[][] {
  const out: string[][] = []
  const re = new RegExp(`(?<![\\w$])${name}\\(`, 'g')
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // A declaration, not a call.
    if (/function\s+$/.test(text.slice(Math.max(0, m.index - 12), m.index))) continue
    const args: string[] = []
    let depth = 0, cur = '', i = m.index + m[0].length
    for (; i < text.length; i++) {
      const c = text[i]
      if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth-- }
      else if (c === ',' && depth === 0) { args.push(cur.trim()); cur = ''; continue }
      cur += c
    }
    if (cur.trim()) args.push(cur.trim())
    out.push(args)
  }
  return out
}

/**
 * 2026-12-15: a job an older daemon carried with no end was dated from now at a resume (its
 * checkpoint held it as `1`), though the stream file's birth bounds it: the session was held 8 days
 * past a job last created 3.5 months before. Every place that turns a stored cron value into an end
 * passes what bounds it. Behaviour: tests/providers/cron-carry-bound.test.ts.
 */
describe('no cron job is dated from now where an older bound is known', () => {
  const SRC = ['src/providers/daemon-fold.ts', 'src/providers/stream-fold-core.ts', 'src/providers/daemon-idle-scan.ts',
    'src/providers/daemon-session-snapshot.ts', 'src/providers/daemon-core.ts', 'src/providers/daemon-stream-compaction.ts']

  it('every reading of the fold\'s cron jobs passes the stream file\'s birth', () => {
    let calls = 0
    for (const f of SRC) {
      const text = code(f).join('\n')
      for (const name of ['liveCronJobs', 'cronLiveUntil', 'settleCronAges']) {
        for (const args of callArgs(text, name)) {
          calls++
          expect(args.length, `${f}: ${name}(${args.join(', ')}) without the stream file's birth`).toBe(3)
          expect(args[2], `${f}: ${name}(${args.join(', ')})`).not.toMatch(/^0$/)
        }
      }
      for (const args of callArgs(text, 'settledTurnEnd')) expect(args.join(', '), f).toMatch(/bornMs: /)
    }
    expect(calls).toBeGreaterThanOrEqual(6)
    // The rotation's carry line reads the old file's birth before it leaves the file.
    const rotate = read('src/providers/stream-fold-core.ts')
    expect(rotate).toMatch(/bornMs = Math\.floor\(fs\.statSync\(jsonlPath\)\.birthtimeMs\)/)
    expect(rotate).toContain('const carry = carryLine(fold, bornMs)')
  })

  it('every checkpoint the daemon loads is bounded by its stream\'s carry line', () => {
    const calls = SRC.concat(['src/providers/daemon-session-fold.ts', 'src/providers/daemon-session-state.ts'])
      .flatMap((f) => callArgs(code(f).join('\n'), 'createFoldCheckpoint').map((args) => ({ f, args: args.join(', ') })))
    expect(calls.map((c) => c.f)).toEqual(['src/providers/daemon-session-fold.ts'])
    expect(calls[0].args).toContain('onLoad: (fold, head, epoch) => boundCarriedCrons(fold as FoldState, head, streamBirthMs(epoch))')
  })

  it('a compaction dates an undated carry line from the original file\'s birth', () => {
    const calls = callArgs(code('src/providers/daemon-stream-compaction.ts').join('\n'), 'streamCompact.compact')
    expect(calls).toHaveLength(1)
    expect(calls[0].join(', ')).toContain('rewriteFirstLine: (line, epoch) => datedCarryLine(line, streamBirthMs(epoch))')
  })

  it('the idle scan and the reap read the stream file\'s birth, not only the lazily filled epoch', () => {
    expect(read('src/providers/daemon-idle-scan.ts')).toContain('streamBirthMs(streamEpochOf ? streamEpochOf(session) : session.streamEpoch)')
    expect(read('src/providers/daemon-standalone.ts')).toMatch(/createDaemonIdleScan\(\{[\s\S]{0,800}?\bstreamEpochOf, logMsg \}\)/)
    expect(read('src/providers/daemon-core.ts')).toContain('bornMs: outStat ? Math.floor(outStat.birthtimeMs) : streamBirthMs(session.streamEpoch)')
  })

  it('the runner holds a carried job as the daemon\'s, which its next snapshot replaces', () => {
    const lines = code('src/providers/claude-code-session.ts')
    const carry = lines.filter((l) => /cronEndOf\(ends\[id\]/.test(l))
    expect(carry).toHaveLength(1)
    expect(carry[0]).toContain('this._cronSnapshotJobs.set(id, cronEndOf(ends[id], now))')
  })
})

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
