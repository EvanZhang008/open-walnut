/**
 * Stop pressed while the link to the session's host is down (src/core/sessions/host-judged-controls.ts
 * interruptOnHost), every piece a real process (tests/helpers/host-judge-cluster.ts, the link cut by a
 * proxy): the press is answered with words that say the turn was not stopped, never as done, and it runs
 * on; with the link back the same press stops it, and the host keeps who stopped it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, HOST_KEY, waitFor } from '../helpers/replica-cluster.js'
import { writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { startHostJudgeCluster, type HostFactRecord, type HostJudgeCluster } from '../helpers/host-judge-cluster.js'

const RUN = !!BUN && process.platform !== 'win32'

describe.skipIf(!RUN)('Stop while the session\'s host is away', () => {
  let h: HostJudgeCluster
  let cwd = ''
  const hostRow = async (sid: string): Promise<Record<string, any> | null> => (await h.host(`/row?sid=${sid}`)).row ?? null
  const linked = () => waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host\'s session channel')

  beforeAll(async () => {
    h = await startHostJudgeCluster({ linkProxy: true })
    cwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
  }, 900_000)
  afterEach(({ task }) => { if (h && task.result?.state === 'fail') process.stdout.write(`stop-host-away: logs at ${writeClusterLogs(h.c, 'stop-host-away')}\n`) })
  afterAll(async () => { await h?.stop() }, 120_000)

  it('says it did not stop, and does stop once the host is back', async () => {
    await linked()
    const t = await h.c.mac('POST', '/api/tasks', { title: 'Long turn', project: 'Acme' })
    const st = await h.c.mac('POST', `/api/v1/tasks/${t.json.task.id}/start`, { host: HOST_KEY, cwd, mode: 'bypass', message: `please hold until ${path.join(cwd, 'gate-never')}` })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    const sid = st.json.sessionId as string
    await waitFor(async () => (await hostRow(sid))?.process_status === 'running', 120_000, 'the turn to run on the host')
    expect(await h.mac(`/judge?sid=${sid}`)).toEqual({ judge: 'host', host: HOST_KEY })

    h.c.cutLink()
    try {
      const at = Date.now()
      const away = await h.c.mac('POST', `/api/v1/sessions/${sid}/interrupt`, {})
      process.stdout.write(`stop-host-away: with the link cut, ${Date.now() - at} ms: ${away.status} ${JSON.stringify(away.json)}\n`)
      expect(away.status).toBe(503)
      expect(JSON.stringify(away.json)).toMatch(/was not stopped|may still be running/)
      expect((await hostRow(sid))?.process_status).toBe('running')
    } finally { h.c.mendLink() }

    await linked()
    const back = await h.c.mac('POST', `/api/v1/sessions/${sid}/interrupt`, {})
    expect(back.status, JSON.stringify(back.json)).toBe(200)
    // The turn's own end, as the host reports it.
    await waitFor(async () => ((await h.host('/facts?after=0')).recs as HostFactRecord[]).some((r) => r.sid === sid && r.name === 'session:result' && String(r.data?.result ?? '').includes('interrupted')), 60_000, 'the turn to end on the host')
    expect((await hostRow(sid))?.personStop).toMatchObject({ by: 'person' })
  }, 600_000)
})
