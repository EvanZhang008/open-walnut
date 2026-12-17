/**
 * The cron tracker's state as a kept cursor holds it (daemon-cron-metadata.ts snapshot and restore;
 * the cursor itself is daemon-cron-replay.ts CronMetadataCursor, its use across a restart
 * tests/providers/daemon-cron-replay-restart.test.ts): a tracker that takes a snapshot back
 * publishes what one that read every line publishes, takes nothing that is no snapshot, and the
 * cursor's format number is held to the code that makes a kept state.
 */
import { describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { createCronMetadataTracker, type CronMetadataProcess } from '../../src/providers/daemon-cron-metadata.js'
import type { SessionCronMetadata } from '../../src/core/types.js'

const ROOT = path.resolve(__dirname, '../..')
const STARTED_AT = Date.now() - 3_600_000

describe('a cron tracker that takes a snapshot back', () => {
  const PROC: CronMetadataProcess = { identity: 'process-1', alive: true, version: '2.1.258', startedAt: STARTED_AT, startOffset: 0 }
  const CONFIG = { enabled: true, recurringMaxAgeMs: 604_800_000 }
  /** mulberry32: the same numbers for a seed. */
  const random = (seed: number) => {
    let a = seed >>> 0
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  }
  /** A process's cron lines in the order it wrote them: creates, deletes, lists, refused and unanswered calls, a line that is no JSON. */
  function lines(seed: number, count: number): Array<{ line: string; at: number }> {
    const r = random(seed)
    const out: Array<{ line: string; at: number }> = []
    const ids = ['job-a', 'job-b', 'c0ffee01', 'deadbeef']
    let at = STARTED_AT + 1000
    let n = 0
    const push = (o: unknown) => { at += 1 + Math.floor(r() * 60_000); out.push({ line: typeof o === 'string' ? o : JSON.stringify({ ...(o as object), ...(r() < 0.8 ? { timestamp: new Date(at).toISOString() } : {}) }), at }) }
    const use = (name: string, input: Record<string, unknown>) => { const id = `toolu_${seed}_${n++}`; push({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } }); return id }
    const answer = (id: string, value: unknown, error = false) => push({ type: 'user', tool_use_result: value, message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: error }] } })
    while (out.length < count) {
      const job = ids[Math.floor(r() * ids.length)]!
      const kind = r()
      if (kind < 0.35) {
        const id = use('CronCreate', { cron: r() < 0.5 ? '*/5 * * * *' : '30 14 1 1 *', prompt: `Prompt of ${job}` })
        if (r() < 0.85) answer(id, r() < 0.9 ? { id: job, humanSchedule: 'Sometimes', recurring: r() < 0.7, durable: r() < 0.1 } : { jobId: job }, r() < 0.1)
      } else if (kind < 0.55) {
        answer(use('CronDelete', { id: job }), {})
      } else if (kind < 0.8) {
        const id = use('CronList', {})
        const listed = ids.filter(() => r() < 0.5).map((j) => ({ id: j, cron: '*/5 * * * *', humanSchedule: 'Listed', prompt: `Listed ${j}`, recurring: true, durable: false }))
        if (r() < 0.9) answer(id, { jobs: listed })
      } else if (kind < 0.9) {
        push({ type: 'system', subtype: 'init', claude_code_version: '2.1.265' })
      } else if (kind < 0.95) {
        push('{"type":"user","tool_use_result":"CronDelete"')
      } else {
        push({ type: 'assistant', parent_tool_use_id: 'toolu_parent', message: { content: [{ type: 'tool_use', id: `toolu_side_${n++}`, name: 'CronCreate', input: { cron: '* * * * *' } }] } })
      }
    }
    return out
  }
  const said = (values: SessionCronMetadata[]) => values.map((v) => ({ presence: v.presence, source: v.source, known: v.known, stale: v.stale, validUntil: v.validUntil, jobs: v.jobs }))
  const tracker = (epoch: string, clock: () => number = () => STARTED_AT, proc: CronMetadataProcess = PROC) => {
    const made = createCronMetadataTracker({ epoch, clock, changed: () => {} })
    made.configure('s', proc, CONFIG)
    return made
  }
  /**
   * The processes a cursor is kept for: one that started its stream file; one that began 20 lines
   * into it (the lines before are an older process's: its calls stay open as history) and whose
   * version only an init line names; one adopted by time, its start 20 minutes into the script.
   */
  const PROCESSES: Array<[string, CronMetadataProcess, boolean]> = [
    ['started its file', PROC, true],
    ['began 20 lines in, version from its init line', { identity: 'process-2', alive: true, startedAt: STARTED_AT, startOffset: 20 }, false],
    ['is told by time', { identity: 'process-3', alive: true, version: '2.1.258', startedAt: STARTED_AT + 20 * 60_000, attributeByTime: true }, false],
  ]

  const READS = [['read live', false], ['read in a replay', true]] as const
  const cases = PROCESSES.flatMap(([name, proc, fresh]) => READS.map(([how, replay]) => [name, how, proc, fresh, replay] as const))
  it.each(cases)('of a process that %s, %s: publishes what a tracker that read every line publishes, wherever the snapshot was taken', (_name, _how, proc, fresh, replay) => {
    let historical = 0
    let versions = 0
    for (let seed = 1; seed <= 40; seed++) {
      const script = lines(seed, 60)
      // The tracker that reads every line.
      let now = STARTED_AT
      const whole = tracker('a', () => now, proc)
      whole.state('s', proc, false, fresh)
      const cut = 1 + Math.floor(random(seed * 7919)() * (script.length - 1))
      let snapshot: { version?: string; pending: Array<[string, { historical: boolean }]> } | null = null
      const wholeSaid: SessionCronMetadata[][] = []
      script.forEach(({ line, at }, i) => {
        now = at
        whole.observe('s', proc, line, replay, i)
        // As the registry file holds it.
        if (i + 1 === cut) snapshot = JSON.parse(JSON.stringify(whole.snapshot('s', proc.identity)))
        if (i + 1 >= cut) wholeSaid.push(whole.list())
      })
      historical += snapshot!.pending.filter(([, call]) => call.historical).length
      if (proc.version === undefined && snapshot!.version !== undefined) versions++
      // Another tracker, another process manager: it takes the snapshot, is told what the replay's
      // start tells one that took a cursor (never "a fresh process": the snapshot holds what that
      // made of the lines since), and reads only the lines after it.
      const next = tracker('b', () => now, proc)
      expect(next.restore('s', proc, snapshot), `seed ${seed}`).toBe(true)
      next.state('s', proc, false, false)
      now = script[cut - 1]!.at
      const nextSaid: SessionCronMetadata[][] = [next.list()]
      for (let i = cut; i < script.length; i++) {
        now = script[i]!.at
        next.observe('s', proc, script[i]!.line, replay, i)
        nextSaid.push(next.list())
      }
      expect(nextSaid.map(said), `seed ${seed} cut ${cut}`).toEqual(wholeSaid.map(said))
      expect(next.pendingIds('s'), `seed ${seed} cut ${cut}`).toEqual(whole.pendingIds('s'))
      expect(next.snapshot('s'), `seed ${seed} cut ${cut}`).toEqual(whole.snapshot('s'))
    }
    // The scripts reach what the shapes are for: open calls of an older process in a snapshot
    // (in a replay, of a process that is not the stream's first), and a version only the snapshot carries.
    if (replay && proc !== PROC) expect(historical).toBeGreaterThan(0)
    if (proc.version === undefined) expect(versions).toBeGreaterThan(0)
  })

  it('a gap before the snapshot is a gap after it: a process that started its file is not taken for one with no job', () => {
    const first = tracker('a')
    first.state('s', PROC, false, true)
    expect(first.list()[0]?.presence).toBe('inactive')
    first.observe('s', PROC, '{"type":"user","tool_use_result":"CronDelete"')
    expect(first.list()[0]?.presence).toBe('unknown')
    const next = tracker('b')
    expect(next.restore('s', PROC, JSON.parse(JSON.stringify(first.snapshot('s', PROC.identity))))).toBe(true)
    next.state('s', PROC, false, false)
    expect(next.list()[0]?.presence).toBe('unknown')
    // Another process's entry is nobody's snapshot.
    expect(first.snapshot('s', 'process-2')).toBeNull()
    expect(first.snapshot('none', PROC.identity)).toBeNull()
  })

  it('takes nothing that is not a snapshot in every field, and changes nothing then', () => {
    const made = tracker('a')
    made.observe('s', PROC, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_1', name: 'CronCreate', input: { cron: '* * * * *' } }] } }))
    made.observe('s', PROC, JSON.stringify({ type: 'user', tool_use_result: { id: 'job', recurring: true, durable: false }, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_1' }] } }))
    made.observe('s', PROC, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_2', name: 'CronList', input: {} }] } }))
    const good = JSON.parse(JSON.stringify(made.snapshot('s'))) as Record<string, unknown>
    const before = made.snapshot('s')
    const spoiled: Array<(s: Record<string, any>) => void> = [
      (s) => { delete s.jobs }, (s) => { s.pending = {} }, (s) => { s.mutation = -1 }, (s) => { s.listSerial = 1.5 }, (s) => { s.lastListApplied = '0' },
      (s) => { s.known = 1 }, (s) => { delete s.complete }, (s) => { s.foreignFormat = null },
      (s) => { s.jobs[0][1].until = '0' }, (s) => { s.jobs[0][1].recurring = 'yes' }, (s) => { s.jobs[0] = ['job'] }, (s) => { s.jobs[0][0] = 7 },
      (s) => { s.pending[0][1].name = 'Bash' }, (s) => { s.pending[0][1].input = null }, (s) => { s.pending[0][1].at = null }, (s) => { delete s.pending[0][1].replay },
    ]
    for (const spoil of spoiled) {
      const bad = JSON.parse(JSON.stringify(good)) as Record<string, unknown>
      spoil(bad)
      expect(made.restore('s', PROC, bad), spoil.toString()).toBe(false)
      expect(made.snapshot('s')).toEqual(before)
    }
    for (const none of [null, undefined, 'snapshot', 7, []]) expect(made.restore('s', PROC, none)).toBe(false)
    expect(made.restore('s', PROC, good)).toBe(true)
    expect(made.snapshot('s')).toEqual(before)
    // The open calls a reader asks for: the same list until one opens or closes.
    const ids = made.pendingIds('s')
    expect(ids).toEqual(['toolu_2'])
    expect(made.pendingIds('s')).toBe(ids)
    made.observe('s', PROC, JSON.stringify({ type: 'user', tool_use_result: { jobs: [] }, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_2' }] } }))
    expect(made.pendingIds('s')).toEqual([])
  })

  it('keeps an open call\'s prompt one past the limit: enough for its result to say the prompt was cut', () => {
    const whole = tracker('a')
    whole.observe('s', PROC, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_9', name: 'CronCreate', input: { cron: '* * * * *', prompt: 'p'.repeat(5000) } }] } }))
    const kept = JSON.parse(JSON.stringify(whole.snapshot('s'))) as { pending: Array<[string, { input: { prompt: string } }]> }
    expect(kept.pending[0]?.[1].input.prompt).toHaveLength(2001)
    const next = tracker('b')
    expect(next.restore('s', PROC, kept)).toBe(true)
    const result = JSON.stringify({ type: 'user', tool_use_result: { id: 'job', recurring: true, durable: false }, message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_9' }] } })
    whole.observe('s', PROC, result)
    next.observe('s', PROC, result)
    expect(next.snapshot('s')).toEqual(whole.snapshot('s'))
    expect(next.snapshot('s')?.jobs[0]?.[1]).toMatchObject({ prompt: 'p'.repeat(2000), promptTruncated: true })
  })

  it('ratchet: the cursor format names the logic that made a kept state, so a change to it is a decision about kept cursors', () => {
    // A cursor holds the tracker's state as the code of its time made it, and the next build takes it
    // back under the same CRON_CURSOR_FORMAT. Three pieces made that state: the reader (which lines
    // it hands the tracker), the tracker (what it keeps of them) and the rule that names how lines
    // are attributed. When this fails one of them changed (comments aside): if a state kept by the
    // code before could now be read wrongly (a line the reader used to skip and now hands over,
    // what observe keeps of a line, what a field means, what a snapshot holds), raise
    // CRON_CURSOR_FORMAT in daemon-cron-replay.ts, so every older cursor is dropped and its stream
    // read whole once; then put the new pair here. A change that reads every kept state as before
    // (how fast the reader goes, where it waits) only needs the new code here.
    const printed = (rel: string, name: string): { code: string; text: string } => {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      const file = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
      const fn = file.statements.find((s) => ts.isFunctionDeclaration(s) && s.name?.text === name)
      expect(fn, `${name} in ${rel}`).toBeTruthy()
      return { code: ts.createPrinter({ removeComments: true }).printNode(ts.EmitHint.Unspecified, fn!, file), text }
    }
    const reader = printed('src/providers/daemon-cron-metadata.ts', 'readCronMetadataStream')
    const tracker = printed('src/providers/daemon-cron-metadata.ts', 'createCronMetadataTracker')
    const basis = printed('src/providers/daemon-cron-replay.ts', 'cronAttribution')
    const format = Number(/export const CRON_CURSOR_FORMAT = (\d+)\n/.exec(basis.text)?.[1])
    expect({ format, code: crypto.createHash('sha256').update([reader.code, tracker.code, basis.code].join('\n')).digest('hex').slice(0, 16) })
      .toEqual({ format: 1, code: '2c25f09775d7370f' })
  })
})
