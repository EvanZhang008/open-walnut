/**
 * A task kept local, its session on a host, every piece a real process (tests/helpers/host-judge-cluster.ts):
 * the host is one other people use too (`shared_hosts`), so before its session starts it holds nothing of it; once the session runs there, the host's copy
 * holds the task like any other (core/replication/host-private.ts keptOn), so the host itself knows it
 * is open. 2026-12-23: kept off the host it ran on and read as completed, it was never compacted.
 *
 *   K1  the Mac answers: the idle compaction goes out
 *   K2  the Mac asleep: the same, from the host's own copy, with nothing to guess
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { startHostJudgeCluster, type HostJudgeCluster } from '../helpers/host-judge-cluster.js'
import { HOST_KEY, waitFor } from '../helpers/replica-cluster.js'

/** The compaction is due this long after the turn's request (a one-hour cache, the lead just under it). */
const DUE_AFTER_MS = 25_000

describe.skipIf(process.platform !== 'linux')('a task kept local whose session a host runs', () => {
  let h: HostJudgeCluster
  let taskId = ''
  let sid = ''

  /** The host service's own log (its run dir, JSON lines), whole. */
  const hostLog = (): string => {
    const run = path.join(path.dirname(h.c.replicaData), 'run')
    let names: string[] = []
    try { names = fs.readdirSync(run).filter((n) => /^open-walnut-.*\.log$/.test(n)).sort() } catch { /* none yet */ }
    return names.map((n) => fs.readFileSync(path.join(run, n), 'utf8')).join('')
  }
  const hostRows = (): Array<Record<string, any>> => hostLog().split('\n').flatMap((l) => {
    if (!sid || !(l.includes(sid) || l.includes(taskId))) return []
    try { return [JSON.parse(l) as Record<string, any>] } catch { return [] }
  })
  const said = (message: string) => hostRows().filter((r) => String(r.message).includes(message))
  /** The premise: the Mac holds it from outside services, and the host's copy lacks it until it runs there. */
  const held = async (): Promise<void> => {
    expect((await h.c.mac('GET', `/api/v1/tasks/${taskId}`)).json.task?.sync_hold?.state).toBe('chosen')
  }
  const onHost = async (): Promise<void> => {
    await held()
    await waitFor(async () => ((await h.host(`/task?id=${taskId}`)).phase ? true : null), 60_000, 'the host\'s copy to hold the task that runs there')
  }
  const outcome = async (n: number) => waitFor(() => {
    const rows = [...said('idle compaction sent'), ...said('idle compaction skipped')]
    return rows.length >= n ? rows : null
  }, 90_000, `the idle compaction's ${n}. outcome on the host`)

  beforeAll(async () => {
    // Held from its birth: a project that syncs nowhere holds no task by itself (task-manager.ts makeTaskLocal).
    h = await startHostJudgeCluster({
      macConfigExtra: ['shared_hosts:', '  devbox: true'],
      hostEnv: { WALNUT_IDLE_COMPACT_LEAD_MS: String(3_600_000 - DUE_AFTER_MS) },
      macBootExtra: `
const keptTask = (await tm.addTask({ title: 'Kept title words', project: 'Acme' })).task
await tm.setTaskSyncHold(keptTask.id, { state: 'chosen', by: 'user', target: 'tracker', reason: 'Kept local when it was created', at: new Date().toISOString() })
`,
    })
    const list = await waitFor(async () => {
      const r = await h.c.mac('GET', '/api/tasks')
      const all = (Array.isArray(r.json) ? r.json : r.json?.tasks ?? []) as Array<{ id: string; title: string }>
      return all.filter((t) => t.title === 'Kept title words').length ? all : null
    }, 60_000, 'the kept task on the Mac')
    taskId = list.find((t) => t.title === 'Kept title words')!.id
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host\'s session channel')
  }, 900_000)
  afterAll(async () => { await h?.stop() }, 120_000)

  it('K1: is compacted before its cache expires, as the Mac says it is open', async () => {
    const cwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    await held()
    expect(await h.host(`/task?id=${taskId}`), 'runs nowhere yet').toMatchObject({ phase: null })
    const st = await h.c.mac('POST', `/api/v1/tasks/${taskId}/start`, { host: HOST_KEY, cwd, mode: 'bypass', message: 'FILL one' })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    sid = st.json.sessionId as string
    await waitFor(() => said('idle compaction armed').length >= 1, 120_000, 'the compaction to be armed')
    await onHost()
    const rows = await outcome(1)
    expect(rows.map((r) => r.why ?? r.message)).toEqual(['idle compaction sent'])
    expect(said('taken as open')).toEqual([])
  }, 300_000)

  it('K2: with the Mac asleep the host\'s own copy says it is open', async () => {
    const armed = said('idle compaction armed').length
    const sent = await h.c.mac('POST', `/api/v1/sessions/${sid}/messages`, { text: 'FILL two' })
    expect(sent.status, JSON.stringify(sent.json)).toBeLessThan(300)
    await waitFor(() => said('idle compaction armed').length > armed, 60_000, 'the second compaction to be armed')
    h.c.sleepMac()
    const sleptAt = new Date().toISOString()
    try {
      const rows = await outcome(2)
      expect(rows.map((r) => r.why ?? r.message)).toEqual(['idle compaction sent', 'idle compaction sent'])
      const told = said('taken as open').map((r) => r.by)
      expect(told, 'nothing to guess: ' + JSON.stringify({ sleptAt, task: await h.host(`/task?id=${taskId}`), rows: hostRows().filter((r) => /idle compaction|taken as open/.test(String(r.message))) }, null, 1)).toEqual([])
    } finally { h.c.wakeMac() }
    await onHost()
  }, 300_000)
})
