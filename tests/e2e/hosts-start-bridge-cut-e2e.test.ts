/**
 * A task of the primary's, given to devbox while the primary is there but silent to the companion alone (the
 * experiment `hosts_start_while_away`), every piece a real process (tests/helpers/host-judge-cluster.ts):
 *
 *   the primary was away, and the companion leads devbox; the primary is back with the companion and the companion's
 *   machine, reads their journals for the first start it makes itself (of another bed: it runs at once after that), and
 *   does not reach devbox. Then its bridge to the companion alone is cut, for
 *   longer than a short break: the link to the companion's machine and the journal's own door stay. The companion
 *   gives devbox the task's start, and the primary starts the same task itself on its own machine: that start waits
 *   for devbox, and once devbox is reached the task has devbox's one session.
 *
 * The garden and its beds are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { startHostJudgeCluster, type HostJudgeCluster } from '../helpers/host-judge-cluster.js'
import { waitFor, WINDOWS } from '../helpers/replica-cluster.js'
import { hostStream, macSessions, macTasks, replicaKnowsDefaultHost, writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { jobCaller, jobDir, jobPlugin, macConflicts, stepCallId } from '../helpers/plugin-job-rig.js'
import { SHORT_BREAK_MS } from '../../src/core/leader/protocol.js'

const PROJECT = 'Garden beds', BOX = '__cloudbox__'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('the bridge to the companion alone is cut', () => {
  let h: HostJudgeCluster
  let job: ReturnType<typeof jobCaller>
  let bed = '', wet = ''
  const fail = (err: unknown): never => {
    const file = writeClusterLogs(h.c, 'hosts-start-bridge-cut')
    const reads = JSON.stringify(Object.fromEntries(states))
    const starts = `${h.companion?.log() ?? ''}\n${h.macLog()}`.split('\n').filter((l) => /start of|given|companion journal|adopt|leads host/i.test(l)).slice(-25).join('\n')
    throw new Error(`${String(err)}\nlogs at ${file}\nreads and links: ${reads}\n--- starts ---\n${starts}`)
  }
  const sessionsOf = (id: string) => macSessions(h.c).filter((s) => s.task_id === id).map((s) => String((s as { claude_session_id: unknown }).claude_session_id))
  const leads = async (host: string) => ((await h.phone('GET', '/api/leader')).json.leading as Array<{ host: string }> | undefined)?.some((l) => l.host === host) === true
  const linked = async (host: string) => { const up = (await h.mac(`/daemon-link?host=${host}`)).connected === true; states.set(`link ${host}`, up); return up }
  const startHere = (id: string) => h.c.mac('POST', `/api/v1/tasks/${id}/start`, { message: 'water it from here', host: '__local__', cwd: h.c.macCwd, no_workspace: true })
  /** What the primary's probe last said, for a failure's words. */
  const states = new Map<string, unknown>()
  const readSince = async (at: number) => {
    for (const host of ['companion', BOX]) states.set(`read ${host}`, Number((await h.mac(`/journal-read?host=${host}`)).at) - at)
    return [...states].filter(([k]) => k.startsWith('read')).every(([, ms]) => Number(ms) > 0)
  }

  beforeAll(async () => {
    h = await startHostJudgeCluster({
      companion: true, backupLeader: true, bridgeDoor: true, linkProxy: true, plugin: jobPlugin({ id: 'garden', name: 'Garden' }),
      macExperiments: ['companion_own_machine', 'companion_starts_sessions', 'hosts_start_while_away'],
    })
    const cwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    const meta = await h.c.mac('PUT', `/api/v1/projects/${encodeURIComponent(PROJECT)}/metadata`, { default_host: 'devbox', default_cwd: cwd })
    expect(meta.status, JSON.stringify(meta.json)).toBeLessThan(300)
    const made = async (name: string) => {
      const r = await h.c.mac('POST', '/api/tasks', { title: `Water the ${name} bed`, project: PROJECT, description: 'Row 3 is dry' })
      expect(r.status, JSON.stringify(r.json)).toBeLessThan(300)
      return String((r.json as { task: { id: string } }).task.id)
    }
    bed = await made('dry')
    wet = await made('wet')
    await waitFor(() => (replicaKnowsDefaultHost(h.c, PROJECT, 'devbox') ? true : null), 120_000, 'devbox\'s copy to hold the project').catch(fail)
    await waitFor(async () => (await h.host('/companion')).linked, 180_000, 'devbox to link the companion').catch(fail)
    job = jobCaller(await waitFor(() => jobDir(h.c), 180_000, 'the plugin job to run on devbox').catch(fail) as string)
    for (const id of [bed, wet]) await waitFor(async () => ((await h.phone('GET', `/api/v1/tasks/${id}`)).status === 200 ? true : null), 120_000, 'the companion to hold the beds').catch(fail)
    await waitFor(async () => (await linked(BOX)) || null, 180_000, 'the primary to link the companion\'s machine').catch(fail)
    // The primary drains the companion's journal once with the kinds it takes, and says its copies are whole.
    await sleep(20_000)
  }, 900_000)
  afterAll(async () => { await h?.stop() }, 180_000)

  it('devbox is given the start, and the primary\'s own start of the task waits for it: one session', async () => {
    h.c.sleepMac()
    h.c.cutLink()
    await sleep(Math.max(WINDOWS.takeoverMs, SHORT_BREAK_MS) + 15_000)
    await waitFor(async () => (await leads('devbox')) || null, 60_000, 'the companion to lead devbox').catch(fail)
    const woke = Date.now()
    h.c.wakeMac()
    await waitFor(async () => (await linked(BOX)) || null, 120_000, 'the primary to link the companion\'s machine again').catch(fail)
    expect((await startHere(wet)).status).toBeLessThan(300)
    await waitFor(() => (sessionsOf(wet).length ? true : null), 180_000, 'the primary\'s own start of the wet bed').catch(fail)
    await waitFor(async () => (await readSince(woke) && await linked(BOX)) || null, 120_000, 'the primary to read the journals of the companion and its machine').catch(fail)
    await sleep(20_000)
    expect([await linked('devbox'), await leads('devbox')], 'devbox is not reached, and led by the companion still').toEqual([false, true])

    h.bridgeDoor!.cut()
    await sleep(SHORT_BREAK_MS + 20_000)
    expect(await linked(BOX), 'the link to the companion\'s machine is whole').toBe(true)
    const r = await job('task_start', { id: bed, message: 'water the dry bed', mode: 'default', expect_reply: false, _call_id: stepCallId(`start-${bed}`) })
    if (!r.ok) fail(JSON.stringify(r).slice(0, 1500))
    const sid = String(r.result.sessionId ?? r.result.execution?.sessionId ?? '')
    await waitFor(() => (hostStream(h.c, sid).some((l) => l.type === 'result') ? true : null), 120_000, 'its first answer').catch(fail)

    const mine = await startHere(bed)
    expect(mine.status, JSON.stringify(mine.json)).toBeLessThan(300)
    await sleep(15_000)
    if (sessionsOf(bed).length) fail(`a second session of it was started here: ${JSON.stringify(sessionsOf(bed))} beside ${sid}; answered ${JSON.stringify(mine.json).slice(0, 600)}`)

    h.bridgeDoor!.mend()
    h.c.mendLink()
    await waitFor(() => (sessionsOf(bed).length ? true : null), 240_000, 'the primary to take devbox\'s session').catch(fail)
    await sleep(15_000)
    expect(sessionsOf(bed)).toEqual([sid])
    expect(macTasks(h.c).filter((t) => t.project === PROJECT)).toHaveLength(2)
    expect(sessionsOf(wet)).toHaveLength(1)
    expect(macConflicts(h.c).filter((e) => e.taskId === bed)).toEqual([])
  }, 900_000)
})
