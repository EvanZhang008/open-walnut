/**
 * A host runs and judges its own sessions, every piece a real process
 * (docs/plan/one-service-every-host.md, phase 2): the cluster of tests/helpers/replica-cluster.ts
 * (a Mac server with its daemon; the host under its launcher, switched to its one Walnut service:
 * the follower server and the daemon runtime in one process, booted by the real service entry)
 * with the switch on at both ends (tests/helpers/host-judge-cluster.ts). The CLI is the cluster's
 * mock (tests/helpers/replica-mock-cli.cjs), run on the host by the service's runtime.
 *
 * In order, on one cluster:
 *   S1 start     a start on the Mac for a task on devbox goes to the host's service, which runs
 *                it; the Mac keeps the row (judge 'host', host devbox), hears session:started and
 *                session:result from the channel, links the task and moves it on; it parses no
 *                CLI line of that session
 *   S2 send      a message sent on the Mac reaches the host; its answer comes back as a fact
 *   S2c helpers  a follow-up ends while another helper still runs: each end said once, with its words
 *   S3 live      each fact of a linked live turn is on the Mac's bus while the turn still runs
 *                (held on the host until the Mac has them all), sent live on one link that stayed up
 *   S4 away      the Mac stopped past its quiet window: a send made on the host completes there;
 *                after the wake its facts arrive once, in order, late when older than lateMs
 *   S5 restart   the host's service restarted in the middle of a turn: the Mac resumes from its
 *                cursor, nothing lost, nothing twice
 *   S5b after    a message the Mac lines up for after a running turn goes to the host with its
 *                hold, and the host sends it when its turn ends, the Mac stopped meanwhile
 *   S5c complete a session that completes its own task mid-turn is not cut: its host keeps the stop
 *                on its own row, the Mac restarts meanwhile and asks nothing that cuts it, and the
 *                host stops the session once when the turn ends
 *   S6 off       the switch off on the Mac: a new start on the same host takes the legacy path
 *   S7 tasks     through all of the above the host tried no task write of a session it runs (the
 *                Mac does their task side from the facts): no refused or failed write in its log
 *
 * Facts are compared by identity: each record of the host's log (seq order, its name and a hash
 * of its data) against the Mac's bus events of the channel (order of emit, the same two), with
 * session:started, the Mac's own word, counted apart (host-judge-cluster.ts factsAtBothEnds).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, HOST_KEY, waitFor } from '../helpers/replica-cluster.js'
import { hostStream, writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { factsAtBothEnds, startHostJudgeCluster, untilFactsStill, type HostFactRecord, type HostJudgeCluster, type ProbeEvent } from '../helpers/host-judge-cluster.js'
import { channelClassOf } from '../../src/core/session-channel/event-classes.js'

const RUN = !!BUN && process.platform !== 'win32'
/** The channel's default (channel.ts attachLeaderChannel lateMs). */
const LATE_MS = 60_000
/**
 * The wait for a step that must come (the link back after a wake or a restart, an answer that rides
 * it): as long as the test runs, its own timeout catching one that never comes. None of these is
 * what a case here proves, and on a machine with every CPU busy the 120 s they had ran out.
 */
const UNTIL_IT_COMES = Infinity

describe.skipIf(!RUN)('a host runs and judges its sessions, every piece a real process', () => {
  let h: HostJudgeCluster
  let hostCwd = ''
  let token = ''
  let taskId = ''
  let sid = ''

  const macEvents = async (s: string): Promise<ProbeEvent[]> => (await h.mac(`/events?sid=${s}`)) as ProbeEvent[]
  const channelEvents = async (s: string) => (await macEvents(s)).filter((e) => e.source === 'host-channel')
  const hostFacts = async (after = 0): Promise<{ head: number; logId: string; recs: HostFactRecord[] }> => h.host(`/facts?after=${after}`)
  /** The records of `s` the Mac re-emits on its bus (the fact class; rows and live state are applied, not emitted). */
  const factsOf = (recs: HostFactRecord[], s: string) => recs.filter((r) => r.sid === s && channelClassOf(r.name) === 'fact')
  const resultOn = (events: ProbeEvent[], text: string) => events.find((e) => e.name === 'session:result' && String(e.data?.result ?? '').includes(text))
  const say = (why: string) => `${why}\n--- mac ---\n${h.c.logs().mac.slice(-6000)}\n--- replica ---\n${h.c.logs().replica.slice(-6000)}`

  /**
   * Every fact of `s` in the host's log against the Mac's channel events of it, whole session
   * (factsAtBothEnds): the same names and data in the same order is each fact once and in order, and
   * the Mac said session:started once. When they are equal, `log[i]` and `mac[i]` are the same fact.
   */
  async function sameFacts(s: string) {
    const f = factsAtBothEnds((await hostFacts(0)).recs, await macEvents(s), s)
    expect(f.started.map((e) => e.source), JSON.stringify(f.started)).toHaveLength(1)
    return f
  }
  /** The Mac server's own log messages (its JSON log, in its daemon dir) logged at or after `from`. */
  const macSaid = (from: number): string[] => {
    const dir = path.join(h.c.base, 'md')
    let names: string[] = []
    try { names = fs.readdirSync(dir).filter((n) => /^open-walnut-.*\.log$/.test(n)).sort() } catch { /* none yet */ }
    return names.flatMap((n) => fs.readFileSync(path.join(dir, n), 'utf8').split('\n')).flatMap((l) => {
      try { const j = JSON.parse(l) as { time?: unknown; message?: unknown }; return typeof j.message === 'string' && Date.parse(String(j.time ?? '')) >= from ? [j.message] : [] } catch { return [] }
    })
  }
  /** The Mac's channel link to the host went down or was replaced: what it hears next is read back on a new link. */
  const RELINK = /^session channel: (the link to the host closed|the host dialed in; the link before it is replaced)/
  /** The host's log still for a second, and the Mac's cursor at its head: both ends hold the same records. */
  async function quiet(): Promise<void> {
    let last = -1
    let since = 0
    await waitFor(async () => {
      const head = (await hostFacts(0)).head
      if (head !== last) { last = head; since = Date.now(); return false }
      return Date.now() - since >= 1_000 && ((await h.mac(`/cursor?host=${HOST_KEY}`)).cursor?.seq ?? 0) >= head
    }, 60_000, 'the host\'s log to be still and the Mac\'s cursor at its head', 200)
  }
  /** The Mac's copy of each fact after `afterSeq`, the two ends asserted equal first. */
  async function factsAfter(s: string, afterSeq: number) {
    await quiet()
    const f = await sameFacts(s)
    expect(f.seen, `host: ${f.host.join(' ')}\nmac:  ${f.seen.join(' ')}`).toEqual(f.host)
    return f.log.map((r, i) => ({ r, e: f.mac[i]! })).filter((x) => x.r.seq > afterSeq)
  }

  beforeAll(async () => {
    h = await startHostJudgeCluster()
    process.stdout.write(`host-judged-session-cluster-e2e: cluster at ${h.c.base}\n`)
    hostCwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    token = await h.c.pairDevice('marina-phone')
    const t = await h.c.mac('POST', '/api/tasks', { title: 'Host judged run', project: 'Acme' })
    expect(t.status, JSON.stringify(t.json)).toBe(201)
    taskId = t.json.task.id as string
  }, 900_000)

  // A failed step keeps the cluster's logs; HOST_JUDGED_KEEP_LOGS=1 keeps them for every step (to read the host's warnings).
  afterEach(({ task }) => {
    if (h && (task.result?.state === 'fail' || process.env.HOST_JUDGED_KEEP_LOGS === '1')) process.stdout.write(`host-judged: logs at ${writeClusterLogs(h.c, 'host-judged')}\n`)
  })
  afterAll(async () => { await h?.stop() }, 120_000)

  it('S1: a start on the Mac for devbox runs on the host; the Mac keeps the row, hears its facts, links the task and parses no line', async () => {
    // The host's service names session-judge-v1 and the Mac's channel to it is linked.
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host\'s session channel')
    const st = await h.c.mac('POST', `/api/v1/tasks/${taskId}/start`, { host: HOST_KEY, cwd: hostCwd, mode: 'bypass', message: 'ROUND one' })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    sid = st.json.sessionId as string
    expect(sid).toBeTruthy()
    const events = await waitFor(async () => { const e = await channelEvents(sid); return resultOn(e, 'echo: ROUND one') ? e : null }, 120_000, 'the answer on the Mac').catch((err) => { throw new Error(say(String(err))) })
    // session:started is the Mac's own for a start it handed on (its runner says it for its own starts too); the rest are the host's facts.
    const started = (await macEvents(sid)).filter((e) => e.name === 'session:started')
    expect(started, JSON.stringify(started)).toHaveLength(1)
    expect(started[0]!.data).toMatchObject({ sessionId: sid, taskId, host: HOST_KEY })
    const names = events.map((e) => e.name)
    const hostNames = ((await h.host(`/events?sid=${sid}`)) as ProbeEvent[]).map((e) => `${e.name}(${e.source})`)
    const logNames = (await hostFacts(0)).recs.filter((r) => r.sid === sid).map((r) => r.name)
    expect(names, `mac: ${names.join(', ')}\nhost bus: ${hostNames.join(', ')}\nhost log: ${logNames.join(', ')}`).toContain('session:result')
    expect(started[0]!.at).toBeLessThanOrEqual(resultOn(events, 'echo: ROUND one')!.at)
    // The row: the host's, as the channel applied it.
    const row = await h.c.mac('GET', `/api/sessions/${sid}`)
    expect(row.status, JSON.stringify(row.json)).toBe(200)
    const rec = (row.json.session ?? row.json) as Record<string, unknown>
    expect(rec).toMatchObject({ claudeSessionId: sid, judge: 'host', host: HOST_KEY, taskId })
    expect((await h.mac(`/judge?sid=${sid}`))).toEqual({ judge: 'host', host: HOST_KEY })
    // The task: linked to the session and moved on from TODO by the Mac.
    const task = await waitFor(async () => {
      const r = await h.c.mac('GET', `/api/tasks/${taskId}`)
      const tk = r.json.task ?? r.json
      return JSON.stringify(tk).includes(sid) && tk.phase !== 'TODO' ? tk : null
    }, 30_000, 'the task to be linked and moved on')
    expect(JSON.stringify(task)).toContain(sid)
    // Run on the host: the host has one runtime, the service's (its daemon dir), and the turn's stream is there.
    expect(hostStream(h.c, sid).some((l) => l.type === 'result' && String(l.result).includes('echo: ROUND one'))).toBe(true)
    // Parsed on the host only.
    expect((await h.mac(`/parses?sid=${sid}`)).parses).toBe(0)
  }, 300_000)

  it('S2: a second message sent on the Mac reaches the host, and its answer comes back as a fact', async () => {
    expect(sid).toBeTruthy()
    const sent = await h.c.mac('POST', `/api/v1/sessions/${sid}/messages`, { text: 'ROUND two' })
    expect(sent.status, JSON.stringify(sent.json)).toBeLessThan(300)
    await waitFor(async () => resultOn(await channelEvents(sid), 'echo: ROUND two'), 120_000, 'the second answer on the Mac').catch((err) => { throw new Error(say(String(err))) })
    // The send was the host's bus event, taken by the host's own runner.
    const onHost = (await h.host(`/events?sid=${sid}`)) as ProbeEvent[]
    expect(onHost.some((e) => e.name === 'session:send' && String(e.data?.message ?? '').includes('ROUND two')), JSON.stringify(onHost.map((e) => e.name))).toBe(true)
    expect((await h.mac(`/parses?sid=${sid}`)).parses).toBe(0)
  }, 180_000)

  it('S2p: a picture sent on the Mac is copied to the host before its line, and the line names the host\'s copy', async () => {
    // 2026-12-11: the line went as it was queued, naming the file the Mac saved (`<its images
    // dir>/<file>`); the host's agent could not open it and the chat drew a broken image.
    expect(sid).toBeTruthy()
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    const sent = await h.c.mac('POST', `/api/v1/sessions/${sid}/messages`, { text: 'ROUND picture', images: [{ data: PNG, mediaType: 'image/png' }] })
    expect(sent.status, JSON.stringify(sent.json)).toBeLessThan(300)
    const answer = await waitFor(async () => resultOn(await channelEvents(sid), 'ROUND picture'), 120_000, 'the picture\'s answer on the Mac').catch((err) => { throw new Error(say(String(err))) })
    // The mock CLI echoes the line it was given: the path in it is the one the host's agent would Read.
    const given = String(answer!.data?.result ?? '')
    const named = /^- (\/\S+\.(?:png|jpe?g|webp))\s*$/m.exec(given)?.[1]
    expect(named, given).toBeTruthy()
    // Beside the host's server folder (`<that folder>-images/`), never the Mac's own picture store.
    expect(path.basename(path.dirname(named!)), given).toMatch(/-images$/)
    expect(given).not.toContain('could not be copied')
    expect(fs.statSync(named!).isFile()).toBe(true)
  }, 180_000)

  it('S2c: a follow-up ends while another helper still runs: the host says each end once with its words, and the Mac hears each once', async () => {
    // 2026-12-04: a result withheld for background work said nothing until the drain, whose result
    // carried a later reply's words. The turn: two helpers start and the turn's result comes while they
    // run (withheld); helper a's follow-up answers while helper b still runs; helper b's follow-up,
    // after the gate, drains the turn.
    const gate = path.join(h.c.base, 'gate-s2c')
    const FIRST = 'Helper a found the spare key under the blue pot.'
    const LAST = 'Both helpers are done with the shed.'
    const before = (await hostFacts(0)).head
    const sent = await h.c.mac('POST', `/api/v1/sessions/${sid}/messages`, { text: `please start helpers then follow up with ${FIRST} and end with ${LAST} after ${gate}` })
    expect(sent.status, JSON.stringify(sent.json)).toBeLessThan(300)
    const settles = (events: ProbeEvent[]) => events.filter((e) => e.name === 'session:turn-settled').map((e) => ({ source: e.data?.source, result: e.data?.result, withheld: e.data?.withheld === true }))
    const ends = async () => (await factsAfter(sid, before)).map(({ e }) => e)
    await waitFor(async () => settles(await channelEvents(sid)).some((x) => x.source === 'followup-result' && x.result === FIRST), 120_000, 'helper a\'s follow-up end on the Mac').catch((err) => { throw new Error(say(String(err))) })
    // While helper b runs: the withheld result and helper a's follow-up, each said once with its own words; no turn end yet.
    const held = await ends()
    expect(settles(held)).toEqual([
      { source: 'withheld-result', result: 'echo: two helpers are at work', withheld: true },
      { source: 'followup-result', result: FIRST, withheld: true },
    ])
    expect(held.filter((e) => e.name === 'session:result')).toEqual([])
    fs.writeFileSync(gate, 'go')
    await waitFor(async () => resultOn(await channelEvents(sid), LAST), 120_000, 'the drained turn\'s end on the Mac').catch((err) => { throw new Error(say(String(err))) })
    // The drain's result carries the last follow-up's words; nothing above was said again.
    const all = await ends()
    expect(all.filter((e) => e.name === 'session:result').map((e) => e.data?.result)).toEqual([LAST])
    // Each end with words was said once; any other settle (a snapshot seeing the idle) carries none.
    expect(settles(all).filter((x) => x.result !== undefined).map((x) => x.source)).toEqual(['withheld-result', 'followup-result'])
    expect(settles(all).filter((x) => x.result === undefined).map((x) => x.source).every((src) => src !== 'withheld-result' && src !== 'followup-result')).toBe(true)
    expect((await h.mac(`/parses?sid=${sid}`)).parses).toBe(0)
  }, 300_000)

  it('S3: while linked, each fact of a live turn is on the Mac\'s bus while the turn still runs', async () => {
    // The turn streams its output, then holds until the gate exists, which is written only after
    // the Mac holds every fact so far: a fact that waited for the turn's end, or for a later
    // reconnect, would never reach the Mac and the wait below would fail on its own timeout.
    const gate = path.join(h.c.base, 'gate-s3')
    const linkedFrom = Date.now()
    const before = (await hostFacts(0)).head
    const sent = await h.c.mac('POST', `/api/v1/sessions/${sid}/messages`, { text: `please stream 4 lines at 20 per second then hold until ${gate}` })
    expect(sent.status, JSON.stringify(sent.json)).toBeLessThan(300)
    await waitFor(async () => factsOf((await hostFacts(before)).recs, sid).length > 2, 60_000, 'the held turn\'s output on the host').catch((err) => { throw new Error(say(String(err))) })
    const pairs = await factsAfter(sid, before)
    expect(pairs.length).toBeGreaterThan(2)
    // Still held: the turn has not ended, so these facts came while it ran.
    expect(fs.existsSync(gate)).toBe(false)
    expect(pairs.filter(({ r }) => r.name === 'session:result')).toEqual([])
    // And as live frames. The host sends a record to a caught-up leader as it appends it (channel.ts
    // live(), no timer on that path); it reads records back only to a link that resumes. The one link
    // stayed up from before the send to now (S5 proves this log names a relink when there is one),
    // so every fact came live, never read back later: the Mac judged none late either.
    expect(macSaid(linkedFrom).filter((m) => RELINK.test(m)), 'the channel link stayed up through the turn').toEqual([])
    expect(pairs.filter(({ e }) => e.late).map(({ r }) => r.name)).toEqual([])
    const gaps = pairs.map(({ r, e }) => ({ name: r.name, ms: e.seenAt - r.at }))
    process.stdout.write(`host-judged S3 gaps (ms): ${JSON.stringify(gaps)}\n`)
    fs.writeFileSync(gate, 'go')
    await waitFor(async () => resultOn(await channelEvents(sid), 'then released'), 60_000, 'the held turn\'s answer on the Mac').catch((err) => { throw new Error(say(String(err))) })
  }, 180_000)

  it('S4: with the Mac stopped past its quiet window, a send made on the host completes there; after the wake its facts arrive once, in order, late when older than lateMs', async () => {
    const before = (await hostFacts(0)).head
    h.c.sleepMac()
    try {
      await h.c.waitAway(token)
      // The host's own route, as a person on the host would reach it while the Mac is away (a person's
      // source: the line goes in as typed; any other source's line is framed as Walnut's there).
      const sent = await h.door('POST', '/host-api/sessions/send', { sessionId: sid, taskId, message: 'ROUND away', busSource: 'ui' })
      expect(sent.json, JSON.stringify(sent.json)).toEqual({ ok: true })
      await waitFor(async () => resultOn((await h.host(`/events?sid=${sid}`)) as ProbeEvent[], 'echo: ROUND away'), 60_000, 'the away turn to complete on the host')
      // The host's log is written in batches and answers only what is on disk (fact-log.ts
      // FACT_FLUSH_MS), so the result its bus just said may not be readable there yet.
      let away: HostFactRecord[] = []
      await waitFor(async () => (away = factsOf((await hostFacts(before)).recs, sid)).some((r) => r.name === 'session:result'), 30_000, 'the away turn\'s result in the host\'s log')
      // Away past lateMs: what the Mac reads back then is late.
      const newest = Math.max(...away.map((r) => r.at))
      await waitFor(() => Date.now() - newest > LATE_MS + 3_000, LATE_MS + 60_000, 'the away records to age past lateMs', 1_000)
    } finally {
      if (h.c.asleep()) h.c.wakeMac()
    }
    const woke = Date.now()
    await waitFor(async () => resultOn(await channelEvents(sid), 'echo: ROUND away'), UNTIL_IT_COMES, 'the away answer on the Mac after the wake').catch((err) => { throw new Error(say(String(err))) })
    // Once each, in the host's order (the whole session: the turns before the stop too).
    const pairs = await factsAfter(sid, before)
    // The away turn's facts came after the wake; late exactly when older than lateMs at their apply.
    const away = pairs.filter(({ e }) => e.seenAt >= woke - 50)
    expect(away.some(({ r }) => r.name === 'session:result')).toBe(true)
    const marks = away.map(({ r, e }) => ({ name: r.name, ageMs: e.seenAt - r.at, late: e.late, keptTime: e.at }))
    process.stdout.write(`host-judged S4 marks: ${JSON.stringify(marks)}\n`)
    for (const m of marks) expect(m.late, `${m.name} applied ${m.ageMs} ms after it happened`).toBe(m.ageMs > LATE_MS)
    // A late fact keeps when it happened as its event's time, never when it was applied: one machine
    // here, so the host's time moved by the link's offset (the smallest leader-now minus host-send
    // the link has seen, never below zero on one clock) is at or after it happened, and before the
    // wake, which every apply of these facts came after.
    for (const { r, e } of away) {
      if (!e.late) continue
      expect(e.at, r.name).toBeGreaterThanOrEqual(r.at)
      expect(e.at, r.name).toBeLessThan(woke)
    }
    expect((await h.mac(`/parses?sid=${sid}`)).parses).toBe(0)
  }, 400_000)

  it('S5: the host\'s service restarted in the middle of a turn: the Mac resumes from its cursor, nothing lost and nothing twice', async () => {
    const gate = path.join(h.c.base, 'gate-s5')
    const restartFrom = Date.now()
    const before = (await hostFacts(0)).head
    const sent = await h.c.mac('POST', `/api/v1/sessions/${sid}/messages`, { text: `please hold until ${gate}` })
    expect(sent.status, JSON.stringify(sent.json)).toBeLessThan(300)
    // The turn runs on the host (its line went in) before the restart.
    await waitFor(async () => factsOf((await hostFacts(before)).recs, sid).length > 0, 60_000, 'the held turn to start on the host')
    const old = await h.waitHostProbe()
    await h.c.restartReplica()
    await h.waitHostProbe(old.pid, UNTIL_IT_COMES)
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.linked && s.judges }, UNTIL_IT_COMES, 'the Mac to link the restarted host again')
    fs.writeFileSync(gate, 'go')
    await waitFor(async () => resultOn(await channelEvents(sid), `echo: released ${gate}`), 180_000, 'the held turn\'s answer on the Mac').catch((err) => { throw new Error(say(String(err))) })
    const pairs = await factsAfter(sid, before)
    expect(pairs.some(({ r }) => r.name === 'session:result' && String(r.data?.result ?? '').includes('released'))).toBe(true)
    // The Mac's log names the relink a restart makes (what S3 reads to say its link stayed up).
    expect(macSaid(restartFrom).filter((m) => RELINK.test(m)).length, 'the relink in the Mac\'s log').toBeGreaterThan(0)
  }, 600_000)

  it('S5b: a message lined up on the Mac for after the running turn waits on the host and goes out when the host\'s turn ends, the Mac stopped', async () => {
    const gate = path.join(h.c.base, 'gate-s5b')
    const before = (await hostFacts(0)).head
    const held = await h.c.mac('POST', `/api/v1/sessions/${sid}/messages`, { text: `please hold until ${gate}` })
    expect(held.status, JSON.stringify(held.json)).toBeLessThan(300)
    // The turn runs on the host, and the Mac reads it running (its row, as the channel applied it).
    await waitFor(async () => factsOf((await hostFacts(before)).recs, sid).some((r) => r.name === 'session:messages-delivered'), 60_000, 'the held turn to start on the host')
    await waitFor(async () => ((await h.c.mac('GET', `/api/sessions/${sid}`)).json.session ?? {}).process_status === 'running', 30_000, 'the Mac to read the turn running')
    const after = await h.c.mac('POST', `/api/v1/sessions/${sid}/messages`, { text: 'ROUND after turn', afterTurn: true })
    expect(after.status, JSON.stringify(after.json)).toBeLessThan(300)
    expect(after.json.afterTurn, JSON.stringify(after.json)).toBe(true)
    const messageId = after.json.messageId as string
    // Handed with its hold: held on the host, gone from the Mac's queue.
    const onHost = await waitFor(async () => ((await h.host(`/queue?sid=${sid}`)) as Array<{ id: string; status: string; parkedReason: string | null }>).find((m) => m.id === messageId) ?? null, 30_000, 'the held row on the host').catch((err) => { throw new Error(say(String(err))) })
    expect(onHost.status).toBe('parked')
    expect(onHost.parkedReason).toMatch(/running turn/i)
    const macQueue = await h.c.mac('GET', `/api/sessions/${sid}/queue`)
    expect(JSON.stringify(macQueue.json)).not.toContain(messageId)
    h.c.sleepMac()
    try {
      await h.c.waitAway(token)
      fs.writeFileSync(gate, 'go')
      // The held turn ends on the host, and the host's own queue-after-turn sends the held line.
      await waitFor(async () => resultOn((await h.host(`/events?sid=${sid}`)) as ProbeEvent[], 'echo: ROUND after turn'), 90_000, 'the line held for after the turn to be answered on the host').catch((err) => { throw new Error(say(String(err))) })
      expect(h.c.asleep()).toBe(true)
    } finally {
      if (h.c.asleep()) h.c.wakeMac()
    }
    await waitFor(async () => resultOn(await channelEvents(sid), 'echo: ROUND after turn'), UNTIL_IT_COMES, 'the after-turn answer on the Mac after the wake').catch((err) => { throw new Error(say(String(err))) })
    await factsAfter(sid, before)
  }, 400_000)

  it('S5c: a session that completes its own task mid-turn: its host stops it when the turn ends, once, across a Mac restart', async () => {
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.linked && s.judges }, UNTIL_IT_COMES, 'the Mac to link the host after the wake')
    const t = await h.c.mac('POST', '/api/tasks', { title: 'Host judged self complete', project: 'Acme' })
    expect(t.status, JSON.stringify(t.json)).toBe(201)
    const tid = t.json.task.id as string
    const gate = path.join(h.c.base, 'gate-s5c')
    const st = await h.c.mac('POST', `/api/v1/tasks/${tid}/start`, { host: HOST_KEY, cwd: hostCwd, mode: 'bypass', message: `please hold until ${gate}` })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    const own = st.json.sessionId as string
    const macRow = async () => ((await h.c.mac('GET', `/api/sessions/${own}`)).json.session ?? {}) as Record<string, any>
    const hostRow = async () => ((await h.host(`/row?sid=${own}`)).row ?? {}) as Record<string, any>
    await waitFor(async () => (await macRow()).process_status === 'running', 120_000, 'the held turn to run').catch((err) => { throw new Error(say(String(err))) })

    // The session completes its own task from inside its turn.
    const done = await h.c.mac('POST', `/api/v1/tasks/${tid}/complete`, {}, { 'x-walnut-caller-sid': own })
    expect(done.status, JSON.stringify(done.json)).toBe(200)
    // Its host keeps the stop on its own row, and the Mac's copy shows it; the turn goes on.
    await waitFor(async () => (await hostRow()).taskCompleteStop?.state === 'turn_end', 30_000, 'the host to keep the stop on its row').catch((err) => { throw new Error(say(String(err))) })
    await waitFor(async () => (await macRow()).taskCompleteStop?.state === 'turn_end', 30_000, 'the Mac\'s copy to show the host\'s marker')
    expect((await hostRow()).process_status).toBe('running')

    // The Mac restarts while the turn still runs: its boot pass sees the host's marker and asks nothing.
    const again = await h.restartMac()
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.linked && s.judges }, UNTIL_IT_COMES, 'the restarted Mac to link the host')
    await waitFor(() => again.log().includes('startup: completed-task session migration done'), UNTIL_IT_COMES, 'the restarted Mac\'s completed-task pass')
    expect(await hostRow()).toMatchObject({ process_status: 'running', taskCompleteStop: { state: 'turn_end' } })
    expect(again.log()).not.toContain(`${own}:now`)

    // The turn ends: its host stops it, once, and the Mac's copy follows.
    fs.writeFileSync(gate, 'go')
    await waitFor(async () => resultOn((await h.host(`/events?sid=${own}`)) as ProbeEvent[], `echo: released ${gate}`), 120_000, 'the held turn to end on the host').catch((err) => { throw new Error(say(String(err))) })
    await waitFor(async () => (await hostRow()).process_status === 'stopped', 60_000, 'the host to stop its completed session').catch((err) => { throw new Error(say(String(err))) })
    await waitFor(async () => (await macRow()).process_status === 'stopped', 60_000, 'the Mac\'s copy to read it stopped')
    await waitFor(async () => (await hostRow()).taskCompleteStop === undefined, 30_000, 'the host to drop its marker after the stop')
    // Once: the stop the host recorded is the only one, after both ends went still.
    const stop = (await hostRow()).stopRequest as { id: string } | undefined
    expect(stop?.id, JSON.stringify(await hostRow())).toBeTruthy()
    await untilFactsStill(h)
    expect(((await hostRow()).stopRequest as { id: string }).id).toBe(stop!.id)
    expect((await macRow()).process_status).toBe('stopped')
  }, 600_000)

  it('S6: the switch off on the Mac: a new start on the same host takes the legacy path; the session the host already runs still reports', async () => {
    // S5 ended on a wake: the Mac's daemon link to the host is redialled after it, and the channel with it.
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.linked && s.judges }, UNTIL_IT_COMES, 'the Mac to link the host again after the wake')
    const off = await h.c.mac('PUT', '/api/config', { experimental: { host_runs_sessions: false } })
    expect(off.status, JSON.stringify(off.json)).toBe(200)
    await waitFor(async () => !(await h.mac(`/side?host=${HOST_KEY}`)).judges, 30_000, 'the Mac to stop handing starts to the host')
    expect((await h.mac(`/side?host=${HOST_KEY}`)).linked).toBe(true)
    const t = await h.c.mac('POST', '/api/tasks', { title: 'Legacy run after the switch', project: 'Acme' })
    expect(t.status).toBe(201)
    const st = await h.c.mac('POST', `/api/v1/tasks/${t.json.task.id}/start`, { host: HOST_KEY, cwd: hostCwd, mode: 'bypass', message: 'ROUND legacy' })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    const legacySid = st.json.sessionId as string
    // Run by the host daemon for the Mac, as before: its stream is in the daemon's dir.
    await waitFor(() => hostStream(h.c, legacySid).some((l) => l.type === 'result' && String(l.result).includes('ROUND legacy')), 120_000, 'the legacy session to answer').catch((err) => { throw new Error(say(String(err))) })
    const row = await h.c.mac('GET', `/api/sessions/${legacySid}`)
    const rec = (row.json.session ?? row.json) as Record<string, unknown>
    expect(rec).toMatchObject({ claudeSessionId: legacySid, host: HOST_KEY })
    expect(rec.judge).toBeUndefined()
    expect(await h.mac(`/judge?sid=${legacySid}`)).toEqual({ judge: 'here', host: null })
    expect((await channelEvents(legacySid))).toEqual([])
    // The session the host already runs keeps going there.
    const again = await h.c.mac('POST', `/api/v1/sessions/${sid}/messages`, { text: 'ROUND after off' })
    expect(again.status, JSON.stringify(again.json)).toBeLessThan(300)
    await waitFor(async () => resultOn(await channelEvents(sid), 'echo: ROUND after off'), 120_000, 'the host session to answer after the switch went off')
  }, 300_000)

  it('S7: the host tried no task write of a session it runs: no refused or failed one in its whole log', () => {
    const tried = h.c.logs({ whole: true }).replica.split('\n').filter((l) => TASK_WRITE_TRIED.test(l)).map((l) => l.slice(0, 300))
    expect(tried).toEqual([])
  })
})

/** A task write the host made or tried for one of its sessions, as its log says it (the store is a read-only copy there). */
const TASK_WRITE_TRIED = /readonly database|phase update (failed|FAILED)|failed to (link session|update task phase|clear session|apply session)|session_links_on_leader|task_writes_need_mac|no_caller_session|linking it to its task failed/
