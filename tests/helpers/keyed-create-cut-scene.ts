/**
 * The scene of tests/e2e/keyed-create-cut*-e2e.test.ts: a plugin job's keyed create that the primary took and
 * did not finish. The primary is held at one step between taking the call and its session's first turn, and
 * stopped there (SIGSTOP); the job's call ends with no answer, and the job asks again of its own host while the
 * primary is away. Real processes, the CLI mocked.
 *
 *   One task and one session at every cut, and one turn of the create's words, whoever started it: the
 *   primary's session where its start reached this host's process manager first, else the host's, which the
 *   primary takes over when it is back. The job has a working session in both cases.
 *
 * The plugin (garden), its items and its tasks are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { ROOT, waitFor, WINDOWS, type ReplicaCluster } from './replica-cluster.js'
import { jobCaller, jobDir, jobPlugin, macConflicts, stepCallId } from './plugin-job-rig.js'
import { keepLogsOnFailure, macSessions, macTasks, replicaKnowsDefaultHost, sessionsThatHeard, turnsWith } from './replica-cluster-reads.js'

const PROJECT = 'Garden beds'
type Answer = Record<string, any>
const idOf = (a: Answer): string => String(a.result?.id ?? a.result?.task?.id ?? a.detail?.taskId ?? '')
const sidOf = (a: Answer): string => String(a.result?.sessionId ?? a.result?.execution?.sessionId ?? '')

export const CUT_PLUGIN = jobPlugin({ id: 'garden', name: 'Garden' })

/** Where the primary can be held, in the order it gets there. */
export const CUTS = {
  create: 'it took the call',
  start: 'it made the task',
  spawn: 'it recorded the session',
  send: 'it was about to send the start',
  sent: 'its start was answered',
  handed: 'it had handed the session to the host that judges it',
} as const
export type Cut = keyof typeof CUTS

/** Code for the primary's boot: it waits at a step while `hold-<step>` is there, and writes `at-<step>` when it got there. */
export const CUT_BOOT = `
{
  const cutFs = await import('node:fs'), cutPath = await import('node:path'), cutHttp = await import('node:http')
  const cutDir = cutPath.join(process.env.OPEN_WALNUT_HOME ?? '', '..')
  const held = async (at) => {
    const hold = cutPath.join(cutDir, 'hold-' + at)
    if (!cutFs.existsSync(hold)) return
    cutFs.writeFileSync(cutPath.join(cutDir, 'at-' + at), '')
    while (cutFs.existsSync(hold)) await new Promise((r) => setTimeout(r, 20))
  }
  const emit = cutHttp.Server.prototype.emit
  cutHttp.Server.prototype.emit = function (ev, req, ...rest) {
    const p = ev === 'request' && req.method === 'POST' ? String(req.url).split('?')[0] : ''
    const at = /^\\/api\\/(v1\\/)?tasks$/.test(p) ? 'create' : /^\\/api\\/v1\\/tasks\\/[^/]+\\/start$/.test(p) ? 'start' : ''
    if (!at || !cutFs.existsSync(cutPath.join(cutDir, 'hold-' + at))) return emit.call(this, ev, req, ...rest)
    held(at).then(() => emit.call(this, ev, req, ...rest))
    return true
  }
  const { sessionRunner } = await import(${JSON.stringify(path.join(ROOT, 'src/providers/claude-code-session.ts'))})
  const start = sessionRunner.startSession
  sessionRunner.startSession = async function (...a) {
    await held('spawn')
    const r = await start.apply(this, a)
    await held('handed')
    return r
  }
  const { DaemonConnection } = await import(${JSON.stringify(path.join(ROOT, 'src/providers/daemon-connection.ts'))})
  const send = DaemonConnection.prototype.send
  DaemonConnection.prototype.send = async function (cmd, ...a) {
    if (cmd !== 'start') return send.call(this, cmd, ...a)
    await held('send')
    const r = await send.call(this, cmd, ...a)
    await held('sent')
    return r
  }
}
`

export function keyedCreateCutScene(o: { label: string; cuts: readonly Cut[]; start(): Promise<{ c: ReplicaCluster; stop(): Promise<void> }> }): void {
  describe(`a keyed create the primary was cut in (${o.label})`, () => {
    let c: ReplicaCluster
    let stop: (() => Promise<void>) | undefined
    let token = ''
    let cwd = ''
    let raw: ReturnType<typeof jobCaller>
    const good = (a: Answer): Answer => { expect(a.ok, JSON.stringify(a).slice(0, 1500)).toBe(true); return a }
    const item = (name: string, over: Record<string, unknown> = {}) => ({
      title: `Water bed ${name}`, project: PROJECT, description: `Bed ${name} is dry`, tags: ['source:garden'], local: true, pinned: false, idempotency_key: `garden:bed-${name}`,
      message: `water bed ${name}`, cwd, host: 'devbox', mode: 'bypass', expect_reply: false, workspace: false, ...over,
    })
    const ofBed = (name: string) => macTasks(c).filter((t) => t.title === `Water bed ${name}`)
    const file = (what: string) => path.join(path.dirname(c.macData), what)
    const goneAway = async (slept: { after: number }) => {
      await c.waitAway(token, undefined, { judged: true })
      const quietAt = slept.after + WINDOWS.quietMs + 1_000
      if (Date.now() < quietAt) await new Promise((r) => setTimeout(r, quietAt - Date.now()))
    }

    beforeAll(async () => {
      ({ c, stop } = await o.start())
      cwd = fs.realpathSync(path.join(c.base, 'hh', 'work'))
      token = await c.pairDevice('garden-phone')
      const meta = await c.mac('PUT', `/api/v1/projects/${encodeURIComponent(PROJECT)}/metadata`, { default_host: 'devbox', default_cwd: cwd })
      expect(meta.status, JSON.stringify(meta.json)).toBeLessThan(300)
      await waitFor(() => (replicaKnowsDefaultHost(c, PROJECT, 'devbox') ? true : null), 120_000, 'the host\'s copy to hold the project')
      raw = jobCaller(await waitFor(() => jobDir(c), 180_000, 'the plugin job to run on the host'))
      const warm = good(await raw('task_create', item('zero')))
      await waitFor(() => turnsWith(c, sidOf(warm), 'water bed zero') > 0 || null, 120_000, 'its session to answer')
    }, 900_000)
    afterAll(async () => { await stop?.() }, 180_000)

    /** The primary is held at `at` in the call, stopped there, and gone for the host. */
    async function cutAt(at: Cut, call: () => Promise<Answer>): Promise<Answer> {
      for (const k of Object.keys(CUTS)) for (const f of [file(`hold-${k}`), file(`at-${k}`)]) fs.rmSync(f, { force: true })
      fs.writeFileSync(file(`hold-${at}`), '')
      const first = call()
      await waitFor(() => fs.existsSync(file(`at-${at}`)) || null, 120_000, `the primary to be held: ${CUTS[at]}`, 20)
      const slept = c.sleepMac()
      fs.rmSync(file(`hold-${at}`), { force: true })
      await goneAway(slept)
      return first
    }

    /** The primary is back, and what was still on its way in it has ended. */
    async function back(id: string, sid: string): Promise<void> {
      c.wakeMac()
      await c.waitBack(token)
      await waitFor(() => macSessions(c).some((x) => x.task_id === id && x.claude_session_id === sid) || null, 120_000, 'the primary to hold the session the job was told of')
      await new Promise((r) => setTimeout(r, 8_000))
    }

    const cases = o.cuts.flatMap((at) => [{ at, what: CUTS[at], same: false }, { at, what: CUTS[at], same: true }])
    it.each(cases)('cut once $what, asked again (under the same call id: $same)', async ({ at, same }) => {
      keepLogsOnFailure(() => c, `keyed-create-cut-${o.label}-${at}-${same}`)
      const name = `${at} ${same ? 'same' : 'new'}`
      const words = `water bed ${name}`
      const args = item(name, same ? { _call_id: stepCallId(`bed ${name}`) } : {})
      const lost = await cutAt(at, () => raw('task_create', args))
      expect(lost).toMatchObject({ ok: false, code: 'hub_timeout' })
      const again = await raw('task_create', args)
      process.stdout.write(`CUT ${o.label} ${name}: ${JSON.stringify(again).slice(0, 600)}\n`)
      good(again)
      await waitFor(() => turnsWith(c, sidOf(again), words) > 0 || null, 120_000, 'the session the job was told of to answer while the primary is away')
      await back(idOf(again), sidOf(again))
      expect(ofBed(name).map((t) => t.id)).toEqual([idOf(again)])
      expect(sessionsThatHeard(c, words)).toEqual([sidOf(again)])
      expect(turnsWith(c, sidOf(again), words)).toBe(1)
      expect(macSessions(c).filter((x) => x.task_id === idOf(again)).map((x) => [x.claude_session_id, x.host])).toEqual([[sidOf(again), 'devbox']])
      expect(macConflicts(c)).toEqual([])
      const task = (await c.mac('GET', `/api/tasks/${idOf(again)}`)).json.task
      expect({ session: task.session_id, start: task.last_start?.state ?? 'started' }).toEqual({ session: sidOf(again), start: 'started' })
      // The primary goes on with it: a message of its own is answered there.
      good(await raw('task_send', { to: idOf(again), title: 'A bed', text: `and weed bed ${name}`, expect_reply: false, wake: true }))
      await waitFor(() => turnsWith(c, sidOf(again), `and weed bed ${name}`) > 0 || null, 120_000, 'the session to hear the next message')
      await c.mac('POST', `/api/v1/sessions/${sidOf(again)}/terminate`, {})
    }, 600_000)

    it('the same key with other words for the task is refused, and the same call id with other arguments too', async () => {
      keepLogsOnFailure(() => c, `keyed-create-cut-${o.label}-conflict`)
      const args = item('fern')
      const callId = stepCallId('bed fern')
      await cutAt('create', () => raw('task_create', { ...args, _call_id: callId }))
      for (const other of [{ title: 'Water bed moss' }, { tags: ['source:garden', 'bed:moss'] }]) {
        const r = await raw('task_create', { ...args, ...other })
        expect(r, JSON.stringify(r).slice(0, 800)).toMatchObject({ ok: false, code: 'idempotency_conflict' })
      }
      const again = good(await raw('task_create', { ...args, _call_id: callId }))
      const reused = await raw('task_create', { ...args, idempotency_key: 'garden:bed-moss', title: 'Water bed moss', _call_id: callId })
      expect(reused, JSON.stringify(reused).slice(0, 800)).toMatchObject({ ok: false, code: 'op_id_reused' })
      await waitFor(() => turnsWith(c, sidOf(again), 'water bed fern') > 0 || null, 120_000, 'its session to answer')
      await back(idOf(again), sidOf(again))
      expect(ofBed('fern').map((t) => t.id)).toEqual([idOf(again)])
      expect(ofBed('moss')).toEqual([])
      expect(macConflicts(c)).toEqual([])
    }, 600_000)
  })
}
