/**
 * A model or effort pick of a session its host runs and judges is kept and applied by that host
 * (docs/plan/one-service-every-host.md, phase 2; src/core/sessions/session-controls.ts), every piece
 * a real process: the cluster of tests/helpers/host-judge-cluster.ts with the switch on at both
 * ends, the CLI the cluster's mock, run on the host by its service's runtime.
 *
 * The pick is the host's row's: `cliModel`, `effort` and the one-turn mark of an agent's model pick
 * (`modelTemporary`) are host fields (sessions/session-row-owner.ts). 2026-12-23: the leader carried
 * the pick out itself and wrote them on its copy, where each write was left out as another
 * server's. A live CLI took the pick, but neither row said so until its next turn; a pick made while
 * the session was stopped was lost; an agent's one-turn switch was never moved back (the host's own
 * model restore reads the mark on the host's row).
 *
 *   K1 live      a person picks an effort and a model on an idle session: both answer applied live,
 *                and the host's row and the Mac's copy hold both before any turn; after a stop the
 *                CLI's next start runs them
 *   K2 stopped   the same picks on a stopped session: not applied live, kept on the host's row and
 *                the Mac's copy, and the CLI's next start runs them
 *   K3 one turn  an agent's model pick: the host's row holds the one-turn mark; when its next turn
 *                ends, the host moves the session back to its own model and clears the mark
 * After each: the Mac left no field of a pick out of a write as another server's.
 *
 * K1 and K2 are the `model` and `effort` rows of tests/core/session-channel/session-features-every-connection.test.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, HOST_KEY, waitFor } from '../helpers/replica-cluster.js'
import { writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { startHostJudgeCluster, type HostJudgeCluster, type ProbeEvent } from '../helpers/host-judge-cluster.js'
import { hostJudgeSteps } from '../helpers/host-judge-steps.js'

const RUN = !!BUN && process.platform !== 'win32'
/** The log line of a write that named a field its server does not own (session-tracker.ts). */
const LEFT_OUT = 'session write left out fields another server owns'
/** The fields of the row a pick writes: each the host's on a session it judges (sessions/session-row-owner.ts). */
const PICK_FIELDS = /cliModel|"effort"|modelTemporary/

type Row = Record<string, any>

describe.skipIf(!RUN)('a model or effort pick of a host-judged session is kept by its host, every piece a real process', () => {
  let h: HostJudgeCluster
  let hostCwd = ''
  let logMark: number[] = []
  const steps = hostJudgeSteps(() => h)

  const hostRow = async (s: string): Promise<Row | null> => (await h.host(`/row?sid=${s}`)).row ?? null
  /** The log of the runtime in the host's service (under the cluster's `hd`): what its CLI processes did. */
  const hostServiceLog = (): string => {
    const dir = path.join(h.c.base, 'hd')
    try {
      return fs.readdirSync(dir).filter((f) => /^daemon-.*\.log$/.test(f)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n')
    } catch { return '' }
  }
  /** The host server's own log (its run dir, JSON lines), whole: where it says what it did with a session's model. */
  const hostServerLog = (): string => {
    const run = path.join(path.dirname(h.c.replicaData), 'run')
    try {
      return fs.readdirSync(run).filter((f) => /^open-walnut-.*\.log$/.test(f)).sort().map((f) => fs.readFileSync(path.join(run, f), 'utf8')).join('')
    } catch { return '' }
  }
  /** What each server logged of a model change or the model restore: said when the restore is not found where it belongs. */
  const modelLines = (): string => ([['the Mac', h.c.logs({ whole: true }).mac], ['the host\'s server', hostServerLog()], ['the host\'s runtime', hostServiceLog()]] as const)
    .map(([name, text]) => `--- ${name} ---\n${text.split('\n').filter((l) => /model restore|session model changed/.test(l)).slice(-12).join('\n')}`).join('\n')
  const picked = (row: Row | null) => row
    ? { cliModel: row.cliModel ?? null, effort: row.effort ?? null, modelTemporary: row.modelTemporary ?? null, process_status: row.process_status ?? null, status_reason: row.status_reason ?? null }
    : null
  /** What both servers hold of a session's pick, with the host service's log: said with every failure. */
  const about = async (why: unknown, s: string): Promise<never> => {
    const rows = `host=${JSON.stringify(picked(await hostRow(s).catch(() => null)))} mac=${JSON.stringify(picked(await steps.macRow(s).catch(() => null)))}`
    throw new Error(`${steps.say(`${String(why)}\n--- rows of ${s} ---\n${rows}`)}\n--- host service ---\n${hostServiceLog().slice(-8000)}`)
  }
  const answered = async (s: string, text: string) => {
    await waitFor(async () => {
      const events = (await h.mac(`/events?sid=${s}`)) as ProbeEvent[]
      return events.find((e) => e.name === 'session:result' && String(e.data?.result ?? '').includes(`echo: ${text}`)) ?? null
    }, 120_000, `the answer to ${text} on the Mac`).catch((err) => about(err, s))
    await waitFor(async () => (await steps.macRow(s))?.process_status === 'idle', 60_000, 'the Mac to read it idle').catch((err) => about(err, s))
  }
  async function start(title: string): Promise<string> {
    const t = await h.c.mac('POST', '/api/tasks', { title, project: 'Acme' })
    expect(t.status, JSON.stringify(t.json)).toBe(201)
    const st = await h.c.mac('POST', `/api/v1/tasks/${t.json.task.id}/start`, { host: HOST_KEY, cwd: hostCwd, mode: 'bypass', message: 'ROUND one' })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    const sid = st.json.sessionId as string
    await answered(sid, 'ROUND one')
    expect(await h.mac(`/judge?sid=${sid}`)).toEqual({ judge: 'host', host: HOST_KEY })
    return sid
  }
  /** Both rows hold `want`: the host's own, and the Mac's copy once the host's row record brought it. */
  const bothHold = async (s: string, what: string, want: (row: Row) => boolean) => {
    await waitFor(async () => { const r = await hostRow(s); return !!r && want(r) }, 30_000, `the host's row to hold ${what}`).catch((err) => about(err, s))
    await waitFor(async () => { const r = await steps.macRow(s); return !!r && want(r) }, 30_000, `the Mac's copy to hold ${what}`).catch((err) => about(err, s))
  }
  /** The effort and the model one person picks, through the Mac: each answer. */
  const pickBoth = async (s: string): Promise<{ effort: Row; model: Row }> => {
    const effort = await h.c.mac('POST', `/api/sessions/${s}/effort`, { effort: 'low' })
    expect(effort.status, JSON.stringify(effort.json)).toBe(200)
    const model = await h.c.mac('POST', `/api/sessions/${s}/model`, { model: 'sonnet' })
    expect(model.status, JSON.stringify(model.json)).toBe(200)
    return { effort: effort.json, model: model.json }
  }
  /** The CLI its next start runs: a turn answered by a CLI started with the pick. */
  const nextStartRunsPick = async (s: string) => {
    await steps.send(s, 'ROUND next')
    await answered(s, 'ROUND next')
    const args = steps.cliArgs(s) ?? ''
    expect(args, `the CLI of ${s}`).toMatch(/--model sonnet\b/)
    expect(args, `the CLI of ${s}`).toMatch(/--effort low\b/)
  }

  beforeAll(async () => {
    h = await startHostJudgeCluster()
    hostCwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host\'s session channel')
    await waitFor(async () => (await h.mac(`/daemon-link?host=${HOST_KEY}`)).connected === true, 120_000, 'the Mac\'s daemon link to the host')
    logMark = h.macLogMark()
  }, 900_000)

  afterEach(() => {
    // No pick of a host's session was written here and dropped: the host carried each one out.
    const leftOut = h.macLogSince(logMark).split('\n').filter((l) => l.includes(LEFT_OUT) && PICK_FIELDS.test(l))
    expect(leftOut, leftOut.join('\n')).toEqual([])
    logMark = h.macLogMark()
  })

  afterAll(async () => {
    if (h) writeClusterLogs(h.c, 'host-judged-session-pick-e2e')
    await h?.stop()
  }, 120_000)

  it('K1: a person\'s effort and model pick on a live session is on both rows before any turn, and its next start runs it', async () => {
    const sid = await start('Pick: live')
    const { effort, model } = await pickBoth(sid)
    expect(effort).toMatchObject({ effort: 'low', appliedLive: true })
    expect(model).toMatchObject({ model: 'sonnet', cliModel: 'sonnet', appliedLive: true })
    // No turn ran since the pick: the rows say it because the host kept it, not because a turn end did.
    await bothHold(sid, 'the pick', (r) => r.effort === 'low' && r.cliModel === 'sonnet')
    // A person's pick is the session's own: nothing moves it back.
    expect((await hostRow(sid))?.modelTemporary ?? null).toBeNull()
    await steps.stop(sid)
    await nextStartRunsPick(sid)
  }, 900_000)

  it('K2: the same pick on a stopped session is kept on both rows, and its next start runs it', async () => {
    const sid = await start('Pick: stopped')
    await steps.stop(sid)
    const { effort, model } = await pickBoth(sid)
    expect(effort).toMatchObject({ effort: 'low', appliedLive: false })
    expect(model).toMatchObject({ model: 'sonnet', cliModel: 'sonnet', appliedLive: false })
    await bothHold(sid, 'the pick', (r) => r.effort === 'low' && r.cliModel === 'sonnet')
    await nextStartRunsPick(sid)
  }, 900_000)

  it('K3: an agent\'s model pick holds for one turn: the host keeps its mark and moves the session back when that turn ends', async () => {
    const caller = await start('Pick: the agent that picks')
    const sid = await start('Pick: one turn')
    const own = (await hostRow(sid))?.cliModel ?? null
    // Asked by a session (its caller mark), with no words of the person's: an agent's pick.
    const m = await h.c.mac('POST', `/api/v1/sessions/${sid}/model`, { model: 'sonnet' }, { 'x-walnut-caller-sid': caller })
    expect(m.status, JSON.stringify(m.json)).toBe(200)
    expect(m.json).toMatchObject({ cliModel: 'sonnet', appliedLive: true })
    await bothHold(sid, 'the one-turn mark', (r) => r.cliModel === 'sonnet' && r.modelTemporary?.to === 'sonnet' && r.modelTemporary?.by === 'agent')
    expect((await hostRow(sid))?.modelTemporary).toMatchObject({ from: own, to: 'sonnet', by: 'agent' })
    await steps.send(sid, 'ROUND two')
    await answered(sid, 'ROUND two')
    // The turn the pick was for is over: back on its own model, the mark gone, on the host's row and the Mac's copy.
    await bothHold(sid, 'its own model again', (r) => (r.modelTemporary ?? null) === null && r.cliModel === (own ?? 'default'))
    // Moved back by the host's own model restore, which read the mark on its row (the leader's skips a session it does not judge).
    const restoredBy = (text: string) => text.split('\n').some((l) => l.includes('model restore: back on its own model') && l.includes(sid))
    await waitFor(() => restoredBy(hostServerLog()) || null, 30_000, 'the host to say it moved the session back')
      .catch((err) => { throw new Error(`${String(err)}\n${modelLines()}`) })
    // The only one-turn pick of this file is this one, so the Mac's log holds no restore at all.
    expect(h.c.logs({ whole: true }).mac.includes('model restore: back on its own model'), 'the Mac moved a session it does not judge').toBe(false)
  }, 900_000)
})
