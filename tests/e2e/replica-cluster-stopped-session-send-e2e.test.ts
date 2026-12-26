/**
 * A message to a session stopped on this very host while the Mac is away: the host starts it with the
 * message instead of keeping the call for the Mac, end to end, every piece a real process
 * (tests/helpers/replica-cluster.ts: the Mac's server, the host's own Walnut server and its process
 * manager), with a companion leading the host over its bridge (tests/helpers/companion-bridge-rig.ts:
 * the lease and the link are real, the companion's own server is not run here).
 *
 *   A (runs on devbox) --task_send, a reply asked--> B (stopped on devbox by the idle reaper)
 *     1. the Mac sleeps, the companion leads; the host starts B once with the message;
 *     2. the same call again is answered from the first: no second start, no second message;
 *     3. A is stopped too; B's answer starts it, once;
 *     4. a second request goes from A to C, another session stopped here, and stays open (C and not B:
 *        a host starts one session again only 10 minutes later, daemon-session-resume.ts);
 *     5. the Mac comes back: it reads the host's record, sends nothing again, sees the sessions,
 *        and knows the open request; C answers it and A gets the answer once;
 *     6. A asks B through the Mac, and the Mac is gone in the same second: no copy names the request
 *        yet, and B's answer still reaches A here, once; back again, the Mac settles it and sends
 *        nothing (src/providers/opened-requests-core.ts; 2026-12: such an answer waited 17 minutes).
 *
 * Before (2026-12): step 1 was held for the Mac, 78 minutes on the day it was seen.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { sleep, startReplicaCluster, waitFor, type ReplicaCluster } from '../helpers/replica-cluster.js'
import { deliveries, gatewayCall, hostJournal, keepLogsOnFailure, logSince, macSessions, sessionCliPid, turnsWith } from '../helpers/replica-cluster-reads.js'
import { cmd, connectWs } from '../helpers/follower-twin-rig.js'
import { startCompanionBridge, type CompanionBridge } from '../helpers/companion-bridge-rig.js'

const WORK = 'count the seed trays in shed two'
const ANSWER = 'there are forty trays in shed two'
const WORK2 = 'count the seed trays in shed three'
const ANSWER2 = 'there are nine trays in shed three'
const WORK3 = 'count the seed trays in shed four'
const ANSWER3 = 'there are two trays in shed four'
const CALL = 'oc-stoppedsend01'
const CALL3 = 'oc-openedanswer01'
const STARTED = 'offline host: a stopped session was started for a message while no server leads'

describe('a message to a session stopped on this host while the Mac is away', () => {
  let c: ReplicaCluster
  let companion: CompanionBridge
  let hostCwd = ''
  let awaySince = 0
  let token = ''
  let walnutId = ''
  const a = { task: '', sid: '' }
  const b = { task: '', sid: '' }
  const d = { task: '', sid: '' }

  async function startSession(title: string, words: string): Promise<{ task: string; sid: string }> {
    const made = await c.mac('POST', '/api/tasks', { title, project: 'Acme' })
    expect(made.status, JSON.stringify(made.json)).toBe(201)
    const st = await c.mac('POST', `/api/v1/tasks/${made.json.task.id}/start`, { host: 'devbox', cwd: hostCwd, mode: 'default', message: words })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    const sid = st.json.sessionId as string
    await waitFor(() => turnsWith(c, sid, words) > 0, 120_000, `${title} to answer`)
    return { task: made.json.task.id as string, sid }
  }

  /** One command to the host's process manager, as a trusted socket on the host sends it. */
  async function daemon(body: Record<string, unknown>): Promise<Record<string, any>> {
    const ws = await connectWs(Number(fs.readFileSync(path.join(c.base, 'hd', 'daemon.port'), 'utf8').trim()))
    try { return await cmd(ws, body) } finally { ws.close() }
  }

  /** The idle reaper's stop, and its CLI gone. */
  async function stopIdle(sid: string): Promise<void> {
    const r = await daemon({ cmd: 'stop', sid, reason: 'idle', home: c.macData })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    await waitFor(() => sessionCliPid(c, sid) === 0 || null, 30_000, `the CLI of ${sid} to end`)
  }

  const macRequest = (id: string): Record<string, any> | undefined => {
    try { return (JSON.parse(fs.readFileSync(path.join(c.macData, 'session-requests.json'), 'utf8')).requests as Array<Record<string, any>>).find((r) => r.id === id) } catch { return undefined }
  }
  /** The host's own copy of the requests, as its Walnut server keeps it. */
  const copyNames = (id: string): boolean => {
    try { return fs.readFileSync(path.join(c.replicaData, 'session-requests.json'), 'utf8').includes(id) } catch { return false }
  }
  /** The Mac's lid is closed: the companion takes the lead of the host, as its takeover does. (This Mac names none, so its return drops the link.) */
  const companionLeads = async (epoch: number): Promise<void> => {
    const bridged = await daemon({ cmd: 'bridge.configure', home: c.macData, enabled: true, url: `ws://127.0.0.1:${companion.port}/bridge`, token: 't', hostAlias: 'devbox' })
    expect(bridged.ok, JSON.stringify(bridged)).toBe(true)
    await waitFor(() => companion.linked() || null, 30_000, 'the bridge')
    await waitFor(async () => {
      const r = await companion.request('leader.claim', { walnutId, epoch })
      return r.ok === true && r.holder === 'backup' ? r : null
    }, 60_000, 'the companion to lead')
    await c.waitAway(token, 60_000, { judged: true })
  }
  const journalTaken = () => waitFor(async () => ((await daemon({ cmd: 'offline.drain', home: c.macData })).records as unknown[]).length === 0 || null, 60_000, 'the host\'s journal taken by the Mac')
  const startsOf = (sid: string) => logSince(c, awaySince).filter((l) => l.msg === STARTED && l.sid === sid)

  beforeAll(async () => {
    companion = await startCompanionBridge()
    c = await startReplicaCluster({})
    process.stdout.write(`replica-cluster-stopped-session-send-e2e: cluster at ${c.base}\n`)
    hostCwd = fs.realpathSync(path.join(c.base, 'hh', 'work'))
    Object.assign(a, await startSession('Seed planner', 'hello planner'))
    Object.assign(b, await startSession('Seed counter', 'hello counter'))
    Object.assign(d, await startSession('Seed keeper', 'hello keeper'))
    await waitFor(() => { const h = (c.stores().sessions as { hashes?: Record<string, string> } | null)?.hashes ?? {}; return h[a.sid] && h[b.sid] && h[d.sid] ? true : null }, 120_000, 'the host\'s copies to hold the sessions')
    await stopIdle(b.sid)
    await stopIdle(d.sid)

    walnutId = String(JSON.parse(fs.readFileSync(path.join(c.macData, 'auth.json'), 'utf8')).instanceId ?? '')
    token = await c.pairDevice('test-phone')
    c.sleepMac()
    awaySince = Date.now()
    await companionLeads(2)
  }, 900_000)

  afterAll(async () => {
    await companion?.close()
    await c?.stop()
  }, 120_000)

  it('starts the stopped session with it, once; asked again, the first one answers', async () => {
    keepLogsOnFailure(() => c, 'stopped-send')
    const first = await gatewayCall(c, a.sid, 'task_send', { to: b.task, text: WORK, expect_reply: true }, CALL)
    expect(first.ok, JSON.stringify(first).slice(0, 2000)).toBe(true)
    // `via`: the host's own Walnut server answered it (its process manager's own answer names none).
    expect(first.result).toMatchObject({ via: 'host', targetSessionId: b.sid, resumed: true, requestId: expect.stringMatching(/^rq-/) })
    expect(String(first.result.outcome)).toContain('was started again with it')
    await waitFor(() => turnsWith(c, b.sid, WORK) > 0, 60_000, 'B to answer the message it was started with')
    const again = await gatewayCall(c, a.sid, 'task_send', { to: b.task, text: WORK, expect_reply: true }, CALL)
    expect(again.ok, JSON.stringify(again).slice(0, 2000)).toBe(true)
    expect(again.result).toMatchObject({ requestId: first.result.requestId, messageId: first.result.messageId })
    // The answer, with A stopped meanwhile: A is started with it.
    await stopIdle(a.sid)
    const answered = await gatewayCall(c, b.sid, 'task_send', { in_reply_to: first.result.requestId, text: ANSWER })
    expect(answered.ok, JSON.stringify(answered).slice(0, 2000)).toBe(true)
    expect(answered.result).toMatchObject({ targetSessionId: a.sid, resumed: true })
    await waitFor(() => turnsWith(c, a.sid, ANSWER) > 0, 60_000, 'A to read the answer it was started with')
    expect([turnsWith(c, b.sid, WORK), turnsWith(c, a.sid, ANSWER)]).toEqual([1, 1])
    await waitFor(() => (startsOf(b.sid).length && startsOf(a.sid).length) || null, 15_000, 'both starts in the log')
    expect([startsOf(b.sid).length, startsOf(a.sid).length]).toEqual([1, 1])
    // Nothing was kept for the Mac to send.
    expect(hostJournal(c).filter((r) => r.kind === 'op')).toEqual([])
  }, 300_000)

  it('the Mac comes back: nothing is sent again, the sessions read as running, the open request is answered once', async () => {
    keepLogsOnFailure(() => c, 'stopped-send-back')
    const open = await gatewayCall(c, a.sid, 'task_send', { to: d.task, text: WORK2, expect_reply: true })
    expect(open.result, JSON.stringify(open).slice(0, 2000)).toMatchObject({ resumed: true, requestId: expect.stringMatching(/^rq-/) })
    const id = String(open.result.requestId)
    await waitFor(() => turnsWith(c, d.sid, WORK2) > 0, 60_000, 'C to answer the message it was started with')

    c.wakeMac()
    await waitFor(() => macRequest(id) ?? null, 120_000, 'the Mac to know the request made while it was away')
    await journalTaken()
    // The Mac reads them as the live sessions they are, on the host they run on.
    await waitFor(async () => {
      const states = await Promise.all([a, b, d].map(async (x) => (await c.mac('GET', `/api/tasks/${x.task}`)).json?.task))
      return states.every((t) => ['idle', 'running'].includes(String(t?.session_status?.process_status ?? t?.exec_session_status?.process_status ?? ''))) || null
    }, 90_000, 'the Mac to read the sessions as running')
    expect(macSessions(c).filter((s) => [a.sid, b.sid, d.sid].includes(String(s.claude_session_id)))).toHaveLength(3)

    const answered = await gatewayCall(c, d.sid, 'task_send', { in_reply_to: id, text: ANSWER2 })
    expect(answered.ok, JSON.stringify(answered).slice(0, 2000)).toBe(true)
    await waitFor(() => turnsWith(c, a.sid, ANSWER2) > 0, 60_000, 'A to read the second answer')
    await waitFor(() => macRequest(id)?.status === 'replied' || null, 60_000, 'the Mac to close the request')
    // The first call asked again now that the Mac answers (a caller whose answer was lost): never sent twice.
    const late = await gatewayCall(c, a.sid, 'task_send', { to: b.task, text: WORK, expect_reply: true }, CALL)
    expect(late.ok, JSON.stringify(late).slice(0, 2000)).toBe(true)
    // Time for a second send to show, if anything made one.
    await sleep(5_000)
    for (const [sid, text] of [[b.sid, WORK], [a.sid, ANSWER], [d.sid, WORK2], [a.sid, ANSWER2]] as const) {
      expect(deliveries(c, sid, text), text).toBeLessThanOrEqual(1)
      expect(turnsWith(c, sid, text), text).toBe(1)
    }
  }, 400_000)

  it('an answer to a request the Mac opened just before it left reaches its asker here, once', async () => {
    keepLogsOnFailure(() => c, 'opened-request')
    // A part of the task's id: only the Mac names it, so the Mac opens the request, not this host.
    const asked = await gatewayCall(c, a.sid, 'task_send', { to: b.task.slice(0, -1), text: WORK3, expect_reply: true })
    c.sleepMac()
    expect(asked.result, JSON.stringify(asked).slice(0, 2000)).toMatchObject({ targetSessionId: b.sid, requestId: expect.stringMatching(/^rq-/) })
    expect(asked.result.via).not.toBe('host')
    const id = String(asked.result.requestId)
    await companionLeads(9)
    await waitFor(() => turnsWith(c, b.sid, WORK3) > 0, 60_000, 'B to read the question')
    // The Mac was gone before any copy or slice told this host of it.
    expect(copyNames(id)).toBe(false)

    const answered = await gatewayCall(c, b.sid, 'task_send', { in_reply_to: id, text: ANSWER3 }, CALL3)
    expect(answered.ok, JSON.stringify(answered).slice(0, 2000)).toBe(true)
    expect(answered.result).toMatchObject({ via: 'host', repliedTo: id, targetSessionId: a.sid })
    await waitFor(() => turnsWith(c, a.sid, ANSWER3) > 0, 60_000, 'A to read the answer')
    // The same call again, and the same answer as a new call.
    await gatewayCall(c, b.sid, 'task_send', { in_reply_to: id, text: ANSWER3 }, CALL3)
    await gatewayCall(c, b.sid, 'task_send', { in_reply_to: id, text: ANSWER3 })
    const kept = hostJournal(c)
    expect(kept.filter((r) => r.kind === 'op')).toEqual([])
    // It is the Mac's row: this host tells it the answer, and opens none of its own.
    expect(kept.filter((r) => r.kind === 'row' && (r.row as { id?: string } | undefined)?.id === id)).toEqual([])
    expect(kept.filter((r) => r.kind === 'settle' && r.requestId === id)).toHaveLength(1)

    c.wakeMac()
    await waitFor(() => macRequest(id)?.status === 'replied' || null, 120_000, 'the Mac to settle the request')
    await journalTaken()
    // Time for a second send to show, if anything made one.
    await sleep(5_000)
    for (const [sid, text] of [[b.sid, WORK3], [a.sid, ANSWER3]] as const) {
      expect(deliveries(c, sid, text), text).toBeLessThanOrEqual(1)
      expect(turnsWith(c, sid, text), text).toBe(1)
    }
  }, 400_000)
})
