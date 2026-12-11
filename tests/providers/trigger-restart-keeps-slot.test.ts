/**
 * A restart never runs a trigger early: the same check comes back at the slot its last run set.
 *
 * 2026-12-11 12:50 to 15:23Z a 2 h read-only check on the Mac ran six times, 30 minutes apart: each
 * deploy restarted the host's Walnut server, and its boot armed every check 15 s out instead of at its
 * slot. The ways a check gets armed again over the memory it kept, each one here:
 *   1. a restart that finds the set on disk (a deploy): the slot holds;
 *   2. a reboot that emptied the runtime dir, set file included (macOS empties /tmp), then the
 *      server's push: the slot holds;
 *   3. a slot that passed while no server ran: it runs once at boot, the catch-up;
 *   4. a resume (the set leaves it out, then holds it again): within seconds, as trigger_resume says;
 *   5. a new trigger: within seconds;
 *   6. a check that failed while a server read its report: a reconnect does not rerun it early.
 *
 * What's real: the daemon (daemon-standalone.ts under bun), a node check script, the state files,
 * the timers. What's faked: the server is a bare WS client. MACHINE SAFETY: temp dirs only; the
 * daemons are signalled only by the helper, by the groups it started.
 */
import { describe, it, expect, afterAll, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { firstCheckAtMs, keptSlotMs } from '../../src/providers/trigger-kept-slot.js'
import type { TriggerHostState } from '../../src/providers/trigger-check-core.js'
import { TRIGGER_BUN as BUN, killTriggerDaemons, sleep, triggerHost, waitFor, type TriggerDaemon } from '../helpers/trigger-daemon.js'

const HOUR = 3_600_000
/**
 * The wait for a check that must come soon: longer than any soon run takes on a loaded host, far
 * shorter than the wrong path (a slot hours out), which then outlasts the test and fails it.
 */
const SOON = 100_000

describe('keptSlotMs and firstCheckAtMs: when a check that comes back over its memory runs first', () => {
  const now = 10 * HOUR
  const checked = (atMs: number, nextRunAtMs: number) => ({ type: 'trigger.checked' as const, id: 't', atMs, outcome: 'quiet' as const, nextRunAtMs })
  it('the slot is the one the last run recorded, else the last run plus the cadence, else none', () => {
    // The last run was a check: its own record (a 5 min backoff it set stays 5 min).
    expect(keptSlotMs({ lastRunAtMs: now - HOUR, lastCheck: checked(now - HOUR, now + 4 * HOUR) }, 2 * HOUR)).toBe(now + 4 * HOUR)
    // The last run fired (a fire clears lastCheck) or the record is an older check's.
    expect(keptSlotMs({ lastRunAtMs: now - HOUR }, 2 * HOUR)).toBe(now + HOUR)
    expect(keptSlotMs({ lastRunAtMs: now - HOUR, lastCheck: checked(now - 3 * HOUR, now - HOUR) }, 2 * HOUR)).toBe(now + HOUR)
    expect(keptSlotMs({}, 2 * HOUR)).toBeUndefined()
  })
  it('never run: after the delay, as a new trigger', () => {
    expect(firstCheckAtMs(undefined, 2 * HOUR, now, 15_000)).toBe(now + 15_000)
  })
  it('not due yet: at the slot, not at the delay', () => {
    expect(firstCheckAtMs(now + 90 * 60_000, 2 * HOUR, now, 15_000)).toBe(now + 90 * 60_000)
  })
  it('due or overdue: the catch-up, after the delay (never at once)', () => {
    expect(firstCheckAtMs(now, 2 * HOUR, now, 15_000)).toBe(now + 15_000)
    expect(firstCheckAtMs(now - 28 * HOUR, 2 * HOUR, now, 15_000)).toBe(now + 15_000)
  })
  it('a slot inside the delay waits for the delay', () => {
    expect(firstCheckAtMs(now + 5_000, 2 * HOUR, now, 15_000)).toBe(now + 15_000)
  })
  it('a slot further than one cadence out (the clock went back) waits one cadence at most', () => {
    expect(firstCheckAtMs(now + 7 * HOUR, 2 * HOUR, now, 15_000)).toBe(now + 2 * HOUR)
  })
})

const base = BUN ? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-trig-slot-'))) : ''
afterAll(() => { if (base.includes('walnut-trig-slot-')) fs.rmSync(base, { recursive: true, force: true }) })
afterEach(() => killTriggerDaemons())

/** A quiet check that notes each run (one line per run) and fails while `fail` exists. */
const CHECK = [
  "const fs = require('fs')",
  'const [runs, fail] = process.argv.slice(2)',
  "process.stdin.resume().on('end', () => {",
  "  fs.appendFileSync(runs, Date.now() + '\\n')",
  '  if (fs.existsSync(fail)) process.exit(3)',
  "  console.log(JSON.stringify({ fire: false, items: [] }))",
  '})',
].join('\n') + '\n'

function watch(name: string) {
  const h = triggerHost(base, 'standalone', name)
  const files = { check: h.dir('check.cjs'), runs: h.dir('runs.txt'), fail: h.dir('fail') }
  fs.writeFileSync(files.check, CHECK)
  const run = [process.execPath, files.check, files.runs, files.fail].map((a) => JSON.stringify(a)).join(' ')
  const def = { id: 'long-watch', name: 'Long watch', everyMs: 2 * HOUR, check: { run, timeoutSeconds: 30 } }
  const runs = () => (fs.existsSync(files.runs) ? fs.readFileSync(files.runs, 'utf8').split('\n').filter(Boolean).length : 0)
  /** The server's push at connect, asking for the latest check again as a current server does. */
  const configure = (d: TriggerDaemon, triggers: unknown[] = [def]) =>
    d.rpc({ cmd: 'triggers.configure', config: { version: 1, triggers }, replayChecks: true })
  /** The next check time the daemon holds now: the replay of its latest check carries it. */
  async function heldNextRunAtMs(d: TriggerDaemon): Promise<number> {
    const before = d.checks(def.id).length
    expect(await configure(d)).toMatchObject({ ok: true, count: 1 })
    const replay = await waitFor(() => d.checks(def.id).slice(before).find((e) => e.replay === true), 10_000, 'the replayed check')
    return replay.nextRunAtMs as number
  }
  /** Its state file, or an empty one before the first write lands. */
  const state = (): Partial<TriggerHostState> => (fs.existsSync(h.statePath(def.id)) ? h.state(def.id) : {})
  /** A first daemon that ran the check once by itself (a new trigger runs within seconds). */
  async function ranOnce(): Promise<TriggerDaemon> {
    const d = await h.start()
    expect(await configure(d)).toMatchObject({ ok: true, count: 1 })
    await waitFor(() => (runs() === 1 && state().lastCheck ? true : undefined), SOON, 'the first check of a new trigger')
    return d
  }
  return { h, def, files, runs, configure, heldNextRunAtMs, state, ranOnce }
}

describe.skipIf(!BUN)('a restart keeps each check at its slot (standalone daemon)', () => {
  it('1. a restart that finds its set on disk (a deploy) keeps the slot: no check at boot', async () => {
    const w = watch('deploy')
    const a = await w.ranOnce()
    const lastRunAtMs = w.state().lastRunAtMs!
    await a.stop()

    const b = await w.h.start()
    expect(await w.heldNextRunAtMs(b), 'the slot its last run set').toBe(lastRunAtMs + 2 * HOUR)
    // Past the boot delay (15 s) and a tick: the old boot ran it here.
    await sleep(21_000)
    expect(w.runs(), 'no check at boot').toBe(1)
  }, 240_000)

  it('2. a reboot that emptied the runtime dir, set file included, keeps the slot at the server\'s push', async () => {
    const w = watch('reboot')
    const a = await w.ranOnce()
    const lastRunAtMs = w.state().lastRunAtMs!
    await a.stop()
    // What a Mac reboot does to /tmp/open-walnut: triggers.json is gone, the durable memory stays.
    fs.rmSync(w.h.dir('run'), { recursive: true, force: true })

    const b = await w.h.start()
    expect(await w.heldNextRunAtMs(b), 'the slot its last run set').toBe(lastRunAtMs + 2 * HOUR)
    await sleep(9_000)
    expect(w.runs(), 'no check at the push').toBe(1)
  }, 240_000)

  it('2b. after such a reboot, a resume (the first push leaves it out, a later one holds it) checks within seconds', async () => {
    const w = watch('reboot-resume')
    const a = await w.ranOnce()
    await a.stop()
    fs.rmSync(w.h.dir('run'), { recursive: true, force: true })

    const b = await w.h.start()
    // Paused while the host was down: the first push leaves it out.
    expect(await w.configure(b, [])).toMatchObject({ ok: true, count: 0 })
    expect(await w.configure(b)).toMatchObject({ ok: true, count: 1 })
    await waitFor(() => (w.runs() === 2 ? true : undefined), SOON, 'the check after the resume')
  }, 240_000)

  it('3. a slot that passed while no server ran is caught up once at boot', async () => {
    const w = watch('overdue')
    const a = await w.ranOnce()
    await a.stop()
    // The host was down past its slot: its last run is three hours old.
    const st = w.state()
    fs.writeFileSync(w.h.statePath(w.def.id), JSON.stringify({ ...st, lastRunAtMs: Date.now() - 3 * HOUR }))

    const b = await w.h.start()
    await waitFor(() => (w.runs() === 2 ? true : undefined), SOON, 'the catch-up check')
    expect(await w.heldNextRunAtMs(b), 'and the next one a cadence later').toBeGreaterThan(Date.now() + 2 * HOUR - 60_000)
  }, 240_000)

  it('4. a resume (the set leaves it out, then holds it again) checks within seconds', async () => {
    const w = watch('resume')
    const a = await w.ranOnce()
    expect(await w.configure(a, [])).toMatchObject({ ok: true, count: 0 })
    expect(await w.configure(a)).toMatchObject({ ok: true, count: 1 })
    await waitFor(() => (w.runs() === 2 ? true : undefined), SOON, 'the check after the resume')
  }, 240_000)

  it('5. a resume after a restart (paused before it) still checks within seconds', async () => {
    const w = watch('resume-after-restart')
    const a = await w.ranOnce()
    expect(await w.configure(a, [])).toMatchObject({ ok: true, count: 0 })
    await a.stop()
    const b = await w.h.start()
    expect(await w.configure(b, [])).toMatchObject({ ok: true, count: 0 })
    expect(await w.configure(b)).toMatchObject({ ok: true, count: 1 })
    await waitFor(() => (w.runs() === 2 ? true : undefined), SOON, 'the check after the resume')
  }, 240_000)

  it('6. a check that failed while its server read the report is not rerun early by a reconnect', async () => {
    const w = watch('failed-read')
    fs.writeFileSync(w.files.fail, '')
    const a = await w.h.start()
    expect(await w.configure(a)).toMatchObject({ ok: true, count: 1 })
    await waitFor(() => (w.state().lastCheck?.outcome === 'error' ? true : undefined), SOON, 'the failed check')
    // The server read it: a later ping is answered (the helper's socket answers pings itself).
    await waitFor(() => ((w.state().unsentChecks ?? []).length === 0 ? true : undefined), SOON, 'the report taken')
    const lastRunAtMs = w.state().lastRunAtMs!
    // The server restarts: a new socket, the same push.
    await a.reconnect()
    expect(await w.heldNextRunAtMs(a)).toBe(lastRunAtMs + 2 * HOUR)
    await sleep(9_000)
    expect(w.runs(), 'no rerun at the reconnect').toBe(1)
  }, 240_000)
})
