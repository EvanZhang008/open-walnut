/**
 * The person writes from the phone into a plugin's program runs while the Mac is away: when the Mac is
 * back the runs are his, regular tasks (src/core/sessions/person-delivery.ts), end to end, every piece a
 * real process (tests/helpers/replica-cluster.ts: the Mac's server, the host's daemon and its replica).
 *
 *   live      its session is running on the host       (a `delivery` record)
 *   stopped   its session was stopped by the reaper    (a `resume` record)
 *   done      its task was complete, its CLI gone      (a `resume` record): reopened too
 *   closed    he wrote to it too, then closed it from the phone (its app's own call): it stays closed
 *   script    an automation wrote with the phone's token, no person: it stays the program's
 *
 * Before (2026-12-24): all four stayed the program's, and `done` stayed complete, so what the run
 * answered him was filed as nobody's to read.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { startReplicaCluster, waitFor, type ReplicaCluster } from '../helpers/replica-cluster.js'
import { hostJournal, keepLogsOnFailure, sessionCliPid, turnsWith } from '../helpers/replica-cluster-reads.js'
import { cmd, connectWs } from '../helpers/follower-twin-rig.js'

const MARK = 'walnut:plugin-run'
/** The plugin's own call, as its host's process manager relays it. */
const PROGRAM = { 'x-walnut-caller-sid': 'external' }

describe('a person\'s message into a program run while the Mac is away', () => {
  let c: ReplicaCluster
  let token = ''
  const runs = { live: { task: '', sid: '' }, stopped: { task: '', sid: '' }, done: { task: '', sid: '' }, closed: { task: '', sid: '' }, script: { task: '', sid: '' } }
  type Name = keyof typeof runs
  const names = Object.keys(runs) as Name[]
  const words = (n: Name) => `also check the ${n} gate`

  async function daemon(body: Record<string, unknown>): Promise<Record<string, any>> {
    const ws = await connectWs(Number(fs.readFileSync(path.join(c.base, 'hd', 'daemon.port'), 'utf8').trim()))
    try { return await cmd(ws, body) } finally { ws.close() }
  }
  const taskOf = async (n: Name) => (await c.mac('GET', `/api/tasks/${runs[n].task}`)).json.task as { phase: string; tags?: string[]; unread?: boolean; completed_by_person?: boolean }
  const say = async (n: Name, headers: Record<string, string> = {}) => {
    const r = await c.replica('POST', `/api/v1/sessions/${runs[n].sid}/messages`, { token, body: { text: words(n) }, headers })
    expect(r.status, `${n}: ${r.text}`).toBe(202)
    expect(r.json, n).toMatchObject({ delivered: true })
  }

  beforeAll(async () => {
    c = await startReplicaCluster({})
    process.stdout.write(`replica-cluster-person-message-program-run-e2e: cluster at ${c.base}\n`)
    const cwd = fs.realpathSync(path.join(c.base, 'hh', 'work'))
    token = await c.pairDevice('marina-phone')
    await Promise.all(names.map(async (n) => {
      const made = await c.mac('POST', '/api/v1/tasks', { title: `Order ${n}`, project: 'Acme', tags: [MARK] }, PROGRAM)
      expect(made.status, JSON.stringify(made.json)).toBe(201)
      runs[n].task = made.json.task.id
      const st = await c.mac('POST', `/api/v1/tasks/${runs[n].task}/start`, { host: 'devbox', cwd, mode: 'default', message: `hello ${n}` }, PROGRAM)
      expect(st.status, JSON.stringify(st.json)).toBe(202)
      runs[n].sid = st.json.sessionId
      await waitFor(() => turnsWith(c, runs[n].sid, `hello ${n}`) > 0, 120_000, `${n} to answer`)
    }))
    expect((await c.mac('POST', `/api/v1/tasks/${runs.done.task}/complete`)).status).toBe(200)
    expect((await daemon({ cmd: 'stop', sid: runs.stopped.sid, reason: 'idle', home: c.macData })).ok).toBe(true)
    await waitFor(() => (sessionCliPid(c, runs.stopped.sid) === 0 && sessionCliPid(c, runs.done.sid) === 0) || null, 60_000, 'the two CLIs to end')
    for (const n of names) expect((await taskOf(n)).tags, n).toEqual([MARK])
    await waitFor(() => {
      const held = (c.stores().sessions as { hashes?: Record<string, string> } | null)?.hashes ?? {}
      const rows = c.stores().taskRows as Array<{ id: string; phase: string }>
      return names.every((n) => runs[n].sid in held) && rows.some((t) => t.id === runs.done.task && t.phase === 'COMPLETE') || null
    }, 120_000, 'the host\'s copies to hold the runs')
    c.sleepMac()
    await c.waitAway(token)
    await waitFor(async () => ((await c.replica('GET', '/api/tasks', { token })).headers['x-walnut-offline-why'] === 'away' ? true : null), 60_000, 'the replica to say away')
  }, 900_000)

  afterAll(async () => { await c?.stop() }, 120_000)

  it('once the Mac is back the runs he wrote to are his, a complete one works again, an automation\'s stays the program\'s', async () => {
    keepLogsOnFailure(() => c, 'person-message-program-run')
    await say('live')
    await say('stopped')
    await say('done')
    await say('closed')
    await say('script', { 'x-walnut-caller-kind': 'automation' })
    for (const n of names) await waitFor(() => turnsWith(c, runs[n].sid, words(n)) > 0, 60_000, `${n} to answer him`)
    const kinds = hostJournal(c).filter((r) => r.kind === 'delivery' || r.kind === 'resume').map((r) => [names.find((n) => runs[n].sid === (r.toSessionId ?? r.sid)), r.kind, r.person === true])
    expect(kinds).toEqual([['live', 'delivery', true], ['stopped', 'resume', true], ['done', 'resume', true], ['closed', 'delivery', true], ['script', 'delivery', false]])

    const closed = await c.replica('PATCH', `/api/v1/tasks/${runs.closed.task}`, { token, body: { status: 'done' } })
    expect(closed.status, closed.text).toBe(200)

    c.wakeMac()
    await c.waitBack(token)
    await waitFor(async () => ((await daemon({ cmd: 'offline.drain', home: c.macData })).records as unknown[]).length === 0 || null, 120_000, 'the host\'s journal taken by the Mac')
    for (const n of ['live', 'stopped', 'done', 'closed'] as const) expect((await taskOf(n)).tags ?? [], n).toEqual([])
    expect((await taskOf('script')).tags).toEqual([MARK])
    // Their turns ended while the Mac was away: each answer is his to read, never left complete or at work.
    for (const n of ['live', 'stopped', 'done'] as const) {
      await waitFor(async () => { const t = await taskOf(n); return (t.phase === 'NEED_ACTION' && t.unread === true) || null }, 180_000, `${n}: its answer to be his to read`)
        .catch(async (err: Error) => { throw new Error(`${err.message}; ${JSON.stringify({ phase: (await taskOf(n)).phase, unread: (await taskOf(n)).unread })}`) })
    }
    expect((await taskOf('script')).unread ?? false).toBe(false)
    // The Mac heard its answer's end as the others', and the close is still his.
    expect(await taskOf('closed')).toMatchObject({ phase: 'COMPLETE', completed_by_person: true })
    // Delivered once each: the Mac sent nothing again.
    for (const n of names) expect(turnsWith(c, runs[n].sid, words(n)), n).toBe(1)
  }, 600_000)
})
