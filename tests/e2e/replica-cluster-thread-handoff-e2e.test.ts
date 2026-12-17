/**
 * A named hand-off between two sessions of one host tags the thread, with `host_call_entry` on, end
 * to end, every piece a real process (tests/helpers/replica-cluster.ts): the Mac server with its
 * daemon, the host daemon twin, and the follower (`web --replica`) that daemon supervises.
 * 2026-12-11: with host_call_entry on, a task_send between two live sessions of one host is
 * delivered by the host's own Walnut server, which read no `thread`, and handOffThread ran only on
 * the Mac's routes: ten named hand-offs of one matter tagged no thread.
 *
 *   setup   A ("Seed planner", keeps Threads) and B ("Seed sorter") run on devbox; A has an open thread.
 *   send    A sends B work naming that thread by the daemon's gateway socket. The host delivers it
 *           itself at once, never round the Mac: with host_call_entry on the follower takes it
 *           (follower.peer), with it off the daemon's own handleLocal (localSend). Either way the Mac,
 *           draining the host's record of it, lists B on A's thread (thread-handoff-run.ts
 *           handOffOfHostDelivery). Each case asserts the host's own delivery line, so a regression
 *           that sends the call back to the Mac (whose route would tag the thread too) fails here.
 *
 * One twin: tests/helpers/replica-cluster.ts runs the daemon from source for every twin name.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { startReplicaCluster, waitFor, type ReplicaCluster, type Twin } from '../helpers/replica-cluster.js'
import { gatewayCall, hostDaemonLog, keepLogsOnFailure, logSince, turnsWith } from '../helpers/replica-cluster-reads.js'

const twin: Twin = 'source'
const WORK = 'sort the seed packets by sowing month'
/** Each door a host delivers a same-host send by: the daemon's lines that say the host delivered it itself. */
const DOORS = [
  { entry: true, door: 'the follower', lines: [{ msg: 'gateway: handed to this host\'s Walnut server', by: 'callerSid' }, { msg: 'offline host: a follower\'s message delivered', by: 'from' }] },
  { entry: false, door: 'handleLocal', lines: [{ msg: 'host: message delivered on this host', by: 'from' }, { msg: 'gateway: delivered on this host', by: 'callerSid' }] },
] as const
/**
 * The daemon's lines that say what the follower last told it about same-host sends: its hello, then
 * each change a report brings (daemon-standalone.ts cmdFollowerReport). The gateway hands a send to
 * the follower by that same value.
 */
const FOLLOWER_SAYS = new Set([
  'follower: a server on this host follows its leader',
  'follower: the server in this process follows its leader',
  'follower: same-host sends taken by this host\'s Walnut server',
])
/** What the follower last told the daemon about same-host sends; undefined before its hello. */
const followerTakesSends = (c: ReplicaCluster): boolean | undefined => {
  const last = hostDaemonLog(c).filter((l) => FOLLOWER_SAYS.has(String(l.msg))).at(-1)
  return last ? last.answersOnline === true : undefined
}

describe.each(DOORS)('a named hand-off between two sessions of one host tags the thread (host_call_entry $entry: $door)', ({ entry, door, lines }) => {
  let c: ReplicaCluster
  let hostCwd = ''
  const a = { task: '', sid: '' }
  const b = { task: '', sid: '' }

  async function startSession(title: string, words: string): Promise<{ task: string; sid: string }> {
    const made = await c.mac('POST', '/api/tasks', { title, project: 'Acme' })
    expect(made.status, JSON.stringify(made.json)).toBe(201)
    const st = await c.mac('POST', `/api/v1/tasks/${made.json.task.id}/start`, { host: 'devbox', cwd: hostCwd, mode: 'default', message: words })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    const sid = st.json.sessionId as string
    await waitFor(() => turnsWith(c, sid, words) > 0, 120_000, `${title} to answer`)
    return { task: made.json.task.id as string, sid }
  }

  const threadOnA = async (thread: string): Promise<Record<string, any> | undefined> => {
    const r = await c.mac('GET', `/api/v1/tasks/${a.task}/threads`)
    return ((r.json?.threads ?? []) as Array<Record<string, any>>).find((t) => t.id === thread)
  }

  beforeAll(async () => {
    // Threads on in the Mac's own config (the experiment `threads`, off by default): the cluster's servers start
    // from an env of their own, so the test run's WALNUT_EXPERIMENTS_ON never reaches them; the follower
    // reads it in its config copy. tests/core/threads-on-in-child-servers-ratchet.test.ts holds the class.
    c = await startReplicaCluster({ twin, macConfigExtra: ['experimental:', '  threads: true', `  host_call_entry: ${entry}`] })
    process.stdout.write(`replica-cluster-thread-handoff-e2e: host_call_entry ${entry} cluster at ${c.base}\n`)
    hostCwd = fs.realpathSync(path.join(c.base, 'hh', 'work'))
    const meta = await c.mac('PUT', `/api/v1/projects/${encodeURIComponent('Acme')}/metadata`, { default_host: 'devbox', default_cwd: hostCwd })
    expect(meta.status, JSON.stringify(meta.json)).toBeLessThan(300)
    // The experiment, on or off, reaches the follower in its config copy; it tells the daemon whether
    // it takes same-host sends at its next report. Until the daemon holds that report the gateway may
    // hand a send to the follower either way, so the report itself is awaited.
    await waitFor(() => { try { return fs.readFileSync(path.join(c.replicaData, 'cache', 'replica', 'config.json'), 'utf8').includes('host_call_entry') } catch { return false } }, 120_000, 'the experiment in the follower\'s config copy')
    await waitFor(() => followerTakesSends(c) === entry || null, 120_000, `the follower's report that it ${entry ? 'takes' : 'leaves'} same-host sends`)
    Object.assign(a, await startSession('Seed planner', 'hello planner'))
    Object.assign(b, await startSession('Seed sorter', 'hello sorter'))
    await waitFor(() => { const h = (c.stores().sessions as { hashes?: Record<string, string> } | null)?.hashes ?? {}; return h[a.sid] && h[b.sid] ? true : null }, 120_000, 'the copies to hold both sessions')
    // A keeps Threads.
    const on = await c.mac('PATCH', `/api/v1/tasks/${a.task}`, { threads_on: true })
    expect(on.status, JSON.stringify(on.json)).toBeLessThan(300)
  }, 900_000)

  afterAll(async () => { await c?.stop() }, 120_000)

  it(`${door} delivers it on the host at once, and the Mac lists the target on the named thread`, async () => {
    keepLogsOnFailure(() => c, `thread-handoff-${entry ? 'entry' : 'local'}`)
    // Each attempt opens its own thread on A and sends its own words: a rerun of this test after a
    // failed attempt (CI --retry) never meets the B the last attempt put on its thread.
    const attempt = Date.now().toString(36)
    const work = `${WORK} (${attempt})`
    const opened = await c.mac('POST', `/api/v1/tasks/${a.task}/threads/open`, { title: `Spring seed order ${attempt}`, text: 'Which seeds go in first this spring.', from: 'node', state: 'answered', reply: 'Peas and spinach go in first this spring.' })
    expect(opened.status, JSON.stringify(opened.json)).toBeLessThan(300)
    const thread = String(opened.json?.thread?.id ?? '')
    expect(thread).toMatch(/^th-/)
    expect((await threadOnA(thread))?.tasks ?? []).not.toContain(b.task)
    const from = Date.now()
    const sent = await gatewayCall(c, a.sid, 'task_send', { to: b.task, text: work, thread, expect_reply: false })
    expect(sent.ok, JSON.stringify(sent).slice(0, 2000)).toBe(true)
    await waitFor(() => turnsWith(c, b.sid, work) > 0, 60_000, 'the hand-off to reach B')
    await waitFor(async () => (((await threadOnA(thread))?.tasks ?? []) as string[]).includes(b.task) ? true : null, 60_000, 'the Mac to list B on A\'s thread')
    // The host's own lines say it delivered it itself (the daemon's log is written a moment after the CLI write).
    const hasAll = () => lines.every((line) => logSince(c, from).some((l) => l.msg === line.msg && l[line.by] === a.sid))
    await waitFor(() => hasAll() || null, 15_000, `${door}'s delivery lines`).catch(() => undefined)
    const seen = logSince(c, from)
    for (const line of lines) expect(seen.some((l) => l.msg === line.msg && l[line.by] === a.sid), `${door}: "${line.msg}" in ${JSON.stringify(seen.filter((l) => /deliver|handed|relay|offline answer/.test(String(l.msg))))}`.slice(0, 3000)).toBe(true)
    // Never relayed to the Mac: its route would tag the thread as well and hide a lost door.
    expect(seen.some((l) => /^gateway: relaying/.test(String(l.msg)) && l.callerSid === a.sid), JSON.stringify(seen.map((l) => l.msg))).toBe(false)
  }, 300_000)
})
