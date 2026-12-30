/**
 * An engine switch asked for while the host of the session it replaces has its Walnut server
 * replaced (a deploy updates it), every piece a real process: tests/helpers/host-judge-cluster.ts.
 *
 * 2026-12-30: the first reopen of a task after a deploy failed with "the host does not answer reads
 * now", and the same request seconds later worked. Its reads of the old conversation waited 4 s, as a
 * page's do, and the host was out for longer. The rules read by read are in
 * tests/core/sessions/host-history-reads-job.test.ts; here one request, asked once, is done.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, HOST_KEY, ROOT, waitFor } from '../helpers/replica-cluster.js'
import { startHostJudgeCluster, type HostJudgeCluster, type ProbeEvent } from '../helpers/host-judge-cluster.js'

const RUN = !!BUN && process.platform !== 'win32'

/** The Mac's boot: the host's engines as a compiled host answers them (a cluster's daemon runs from source). */
const HOST_ENGINES = `
{
  const he = await import(${JSON.stringify('file://' + path.join(ROOT, 'src/core/agents/host-engines.ts'))})
  const yes = { installed: true, version: 'test', reason: null }
  const seed = () => he._seedHostEngineCache(${JSON.stringify(HOST_KEY)}, { claude: yes, opencode: yes, codex: yes })
  seed()
  setInterval(seed, 2000).unref()
}
`

describe.skipIf(!RUN)('an engine switch while its host\'s Walnut server is replaced', () => {
  let h: HostJudgeCluster
  let taskId = ''
  let oldSid = ''

  const resultOn = async (sid: string, text: string) => ((await h.mac(`/events?sid=${sid}`)) as ProbeEvent[])
    .find((e) => e.source === 'host-channel' && e.name === 'session:result' && String(e.data?.result ?? '').includes(text))
  /** What each side said of the switch and the start. */
  const trail = () => ['mac', 'replica'].map((side) => `--- ${side} ---\n${h.c.logs()[side as 'mac' | 'replica'].split('\n')
    .filter((l) => /engine switch|session channel|history read|host start|replaced session|session stop|could not start|session:start|task start/i.test(l)).slice(-30).join('\n')}`).join('\n')

  beforeAll(async () => {
    h = await startHostJudgeCluster({ macBootExtra: HOST_ENGINES })
    const cwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    const t = await h.c.mac('POST', '/api/tasks', { title: 'A switch in an outage', project: 'Acme' })
    expect(t.status, JSON.stringify(t.json)).toBe(201)
    taskId = t.json.task.id as string
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host\'s session channel')
    const st = await h.c.mac('POST', `/api/v1/tasks/${taskId}/start`, { host: HOST_KEY, cwd, mode: 'bypass', message: 'OUTAGE round one' })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    oldSid = st.json.sessionId as string
    // Not waited for: that the turn's end reached the Mac too. When it did not, the switch meets a turn that only looks running.
    await waitFor(() => resultOn(oldSid, 'echo: OUTAGE round one'), 120_000, 'the first answer on the Mac')
  }, 900_000)
  afterAll(async () => { await h?.stop() }, 120_000)

  it('waits for the host and is done, asked once', async () => {
    let switched: ReturnType<HostJudgeCluster['c']['mac']> | undefined
    await h.c.restartReplica(120_000, async () => {
      await waitFor(async () => !(await h.mac(`/side?host=${HOST_KEY}`)).linked, 30_000, 'the Mac to see the host\'s server gone')
      switched = h.c.mac('POST', `/api/v1/tasks/${taskId}/switch-engine`, { engine: 'codex', message: 'OUTAGE round two', wait_ms: 150_000 })
      switched.catch(() => {}) // read below
    })
    const r = await switched!
    expect(r.status, `${JSON.stringify(r.json)}\n${trail()}`).toBe(200)
    expect(r.json).toMatchObject({ state: 'done', engine: 'codex', host: HOST_KEY })
    // Its reads met the outage, and the new session runs on the host's own service.
    expect(h.c.logs().mac.split('\n').some((l) => l.includes('host history read waited for its host') && l.includes(oldSid)), trail()).toBe(true)
    await waitFor(() => resultOn(r.json.sessionId as string, 'echo: '), 120_000, 'the new session\'s answer on the Mac').catch((err: unknown) => { throw new Error(`${String(err)}\n${trail()}`) })
    expect(await h.mac(`/judge?sid=${r.json.sessionId as string}`)).toEqual({ judge: 'host', host: HOST_KEY })
  }, 400_000)
})
