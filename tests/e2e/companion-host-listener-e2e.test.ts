/**
 * The Mac away, the phone sees and operates a session its host judges, through the cloud companion
 * (land 5b; src/core/session-channel/companion-dialer.ts on the host, listener-door.ts,
 * companion-listener.ts and companion-host-ops.ts on the companion), every piece a real process:
 * the cluster of tests/helpers/host-judge-cluster.ts with its companion (a real companion paired
 * with the Mac; the Mac configures the host's bridge itself and its heartbeat names its switch).
 *
 *   P1 linked   a host-judged session runs on the host; the host's service dials the companion's
 *               listener door with its bridge token, and the companion's phone API lists the session
 *   P1b asleep  words sent the moment the Mac falls asleep, before anything counts it as away, run on
 *               the host while it sleeps, in order; the Mac woken, each ran once and it knows both
 *   P2 away     the Mac stopped (SIGSTOP of its server and daemon): past the takeover window the
 *               companion answers from the host's word (detail `viaHost`), and the list still shows it
 *   P3 stream   a send from the phone is queued on the host under the phone's id and answered; its
 *               stream shows the turn's text and its end; a retry of the same id is queued once
 *   P3b reads   then the phone's fresh transcript holds the answer (over the host's bridge, not the
 *               Mac's older copy), and its queue and controls answer from the host (2026-12-08)
 *   P3c cards   two cards with the same button: each press reaches the CLI with its own card named, a
 *               retry of one runs once, and his words read as he sent them (2026-12-29)
 *   P4 stop     an interrupt from the phone stops a running turn on the host
 *   P4b behind  what the phone sent behind that turn stays in its queue, and runs only on his Send now
 *   P5 prompt   a permission prompt the host's session raises shows in the phone's detail, and the
 *               phone's answer reaches the host, which runs the tool
 *   P5b pictures  a send with 1 and with 3 pictures (land 8): each saved on the host byte for byte by
 *               its daemon's `image.save`, the CLI's words name them under the images header (as a
 *               legacy send's do), and each answer comes back once
 *   P5c too big a picture past the host's cap is refused as on every path, and nothing is sent
 *   P5d start   while the Mac is away a session on the host makes and starts a task with its own
 *               `walnut` call (the away start, src/replica/away-starts.ts), the daemon journals it
 *   P5e rows    a parked row's Withdraw and Send now through the host's real dialer and route table:
 *               another session's row (P5d's) is refused and stays; a session's Withdraw of the
 *               person's own row is refused by the person-row guard and it stays; the person's
 *               Withdraw removes it and the host's ledger step says who; his Send now runs it there
 *   P6 back     the Mac woken: it has every fact of the session once and in order (the phone's
 *               turns included), its history shows the pictures as a legacy send's, and the
 *               companion relays to the Mac again (no `viaHost`)
 *   P7 adopted  the away start's task and session are the Mac's once, through the host's journal
 *               (offline-merge/apply-session.ts); nothing of it was refused as a session the host
 *               was never handed (handed-sessions.ts): no refusal, no Walnut Health item
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { IMAGES_ATTACHED_LINE } from '../../src/lib/attachment-headers.js'
import { STOP_PARKED_REASON } from '../../src/core/relay-fates.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, HOST_KEY, WINDOWS, waitFor } from '../helpers/replica-cluster.js'
import { gatewayCall, hostJournal, hostStream, macSessions, macTasks, replicaKnowsDefaultHost, writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { factsAtBothEnds, startHostJudgeCluster, untilFactsStill, type HostFactRecord, type HostJudgeCluster, type PhoneStream, type ProbeEvent } from '../helpers/host-judge-cluster.js'

const RUN = !!BUN && process.platform !== 'win32'

describe.skipIf(!RUN)('the phone operates a host-judged session through the companion while the Mac is away', () => {
  let h: HostJudgeCluster
  let hostCwd = ''
  let taskId = ''
  let sid = ''
  let stream: PhoneStream | null = null
  let awayTaskId = ''
  let awaySid = ''
  const PRESS = 'PRESS yes, the agent plants it'
  const AWAY_TITLE = 'Started on the host while the Mac was away'

  const channelEvents = async (s: string) => ((await h.mac(`/events?sid=${s}`)) as ProbeEvent[]).filter((e) => e.source === 'host-channel')
  const hostFacts = async (): Promise<{ head: number; recs: HostFactRecord[] }> => h.host('/facts?after=0')
  const resultsOf = (recs: HostFactRecord[], s: string, text: string) => recs.filter((r) => r.sid === s && r.name === 'session:result' && String(r.data?.result ?? '').includes(text))
  const say = (why: string) => `${why}\n--- companion ---\n${h.companion?.log().slice(-6000)}\n--- mac ---\n${h.c.logs().mac.slice(-3000)}\n--- replica ---\n${h.c.logs().replica.slice(-6000)}`
  const fail = (err: unknown) => { throw new Error(say(String(err))) }
  const textOn = (s: PhoneStream) => s.frames.filter((f) => f.event === 'text-delta').map((f) => String(f.data?.delta ?? '')).join('')
  /** The session has nothing left to run: no line waits on the host and no turn runs, twice a second apart. */
  const quiet = async () => {
    const idle = async () => ((await h.host(`/queue?sid=${sid}`)) as unknown[]).length === 0
      && !['running', undefined].includes((await h.phone('GET', `/api/v1/sessions/${sid}`)).json.session?.process_status)
    await waitFor(async () => {
      if (!await idle()) return null
      await new Promise((r) => setTimeout(r, 1_000))
      return await idle() ? true : null
    }, 120_000, 'the session to have nothing left to run').catch(fail)
  }
  /** What the daemon wrote into the CLI for the presses, by its marker of each delivered line. */
  const pressLines = () => hostStream(h.c, sid).filter((l) => l.type === 'user' && l.subtype === 'walnut-injected').map((l) => JSON.stringify(l.message ?? '')).filter((m) => m.includes(PRESS))
  const mid = () => `qm-mobile-${crypto.randomBytes(6).toString('hex')}`
  /** A picture the daemon takes (a PNG's signature first), its bytes its own. */
  const png = (size = 64) => Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), crypto.randomBytes(Math.max(0, size - 16))])
  /** The saved paths a turn's words name under the images header. */
  const namedPictures = (text: string) => {
    const at = text.indexOf(IMAGES_ATTACHED_LINE)
    if (at < 0) return []
    const out: string[] = []
    for (const line of text.slice(at + IMAGES_ATTACHED_LINE.length).split('\n').slice(1)) {
      if (!line.startsWith('- ')) break
      out.push(line.slice(2).trim())
    }
    return out
  }
  /** Each picture sent, in order, with the file its turn named on the host. */
  const pictureSends: Array<{ words: string; files: string[] }> = []

  beforeAll(async () => {
    h = await startHostJudgeCluster({ companion: true })
    process.stdout.write(`companion-host-listener-e2e: cluster at ${h.c.base}\n`)
    hostCwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    const t = await h.c.mac('POST', '/api/tasks', { title: 'Phone run on the host', project: 'Acme' })
    expect(t.status, JSON.stringify(t.json)).toBe(201)
    taskId = t.json.task.id as string
    // The project's new sessions run on the host, in its work folder (the away start reads its copy).
    const meta = await h.c.mac('PUT', `/api/v1/projects/${encodeURIComponent('Acme')}/metadata`, { default_host: HOST_KEY, default_cwd: hostCwd })
    expect(meta.status, JSON.stringify(meta.json)).toBeLessThan(300)
  }, 900_000)

  afterEach(({ task }) => {
    if (h && (task.result?.state === 'fail' || process.env.HOST_JUDGED_KEEP_LOGS === '1')) {
      const file = writeClusterLogs(h.c, 'companion-listener')
      fs.appendFileSync(file, `--- companion ---\n${h.companion?.log() ?? ''}\n`)
      // Every process's own Walnut log in the cluster (the host service's runner lines among them).
      const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : /^open-walnut-.*\.log$/.test(e.name) ? [path.join(d, e.name)] : [])
      for (const f of walk(h.c.base)) fs.appendFileSync(file, `--- ${path.relative(h.c.base, f)} ---\n${fs.readFileSync(f, 'utf8').slice(-400_000)}\n`)
      process.stdout.write(`companion-listener: logs at ${file}\n`)
    }
  })
  afterAll(async () => { stream?.close(); await h?.stop() }, 180_000)

  it('P1: a host-judged session runs on the host, the host links the companion\'s listener door, and the phone lists the session', async () => {
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host\'s session channel').catch(fail)
    // A prompt needs a mode that asks: default.
    const st = await h.c.mac('POST', `/api/v1/tasks/${taskId}/start`, { host: HOST_KEY, cwd: hostCwd, mode: 'default', message: 'ROUND before' })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    sid = st.json.sessionId as string
    await waitFor(async () => (await channelEvents(sid)).some((e) => e.name === 'session:result' && String(e.data?.result ?? '').includes('echo: ROUND before')), 120_000, 'the first answer on the Mac').catch(fail)
    await waitFor(async () => (await h.host('/companion')).linked, 180_000, 'the host to link the companion\'s listener door').catch(fail)
    const list = await waitFor(async () => { const r = await h.phone('GET', '/api/v1/sessions'); return r.status === 200 && r.json.sessions?.some((s: any) => s.id === sid) ? r.json.sessions : null }, 120_000, 'the phone\'s list to show the session').catch(fail)
    expect(list.find((s: any) => s.id === sid)).toMatchObject({ host: HOST_KEY })
    // While the Mac answers, the detail is the Mac's (relayed), never the host's word.
    const d = await h.phone('GET', `/api/v1/sessions/${sid}`)
    expect(d.status, JSON.stringify(d.json)).toBe(200)
    expect(d.json.viaHost).toBeUndefined()
  }, 600_000)

  it('P1b: words sent the moment the Mac falls asleep run on the host while it sleeps, once, in order', async () => {
    const words = ['ROUND asleep first', 'ROUND asleep second']
    const ids = words.map(() => mid())
    h.c.sleepMac()
    const at = Date.now()
    const took: number[] = []
    try {
      for (const [i, text] of words.entries()) {
        const sent = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text, messageId: ids[i] })
        expect(sent.status, JSON.stringify(sent.json)).toBe(202)
        took.push(Date.now() - at)
      }
      // The Mac is still stopped: only the host can have run them.
      for (const text of words) await waitFor(async () => resultsOf((await hostFacts()).recs, sid, text).length === 1, 30_000, `${text} to run on the host while the Mac sleeps`).catch(fail)
      expect(h.c.asleep()).toBe(true)
    } finally {
      process.stdout.write(`companion-host-listener-e2e: P1b answered at ${took.join(', ')} ms, both ran by ${Date.now() - at} ms after the Mac fell asleep\n`)
      h.c.wakeMac()
    }
    // What the sleeping Mac was handed reaches it now: the host's queue has each id already.
    await untilFactsStill(h, { timeoutMs: 120_000 }).catch(fail)
    for (const text of words) {
      expect(resultsOf((await hostFacts()).recs, sid, text), text).toHaveLength(1)
      await waitFor(async () => (await channelEvents(sid)).filter((e) => e.name === 'session:result' && String(e.data?.result ?? '').includes(text)).length === 1, 60_000, `${text} on the Mac once`).catch(fail)
    }
    // Two sent this close may share one turn: the order is read in the answers' text, whole.
    const order = (await hostFacts()).recs.filter((r) => r.sid === sid && r.name === 'session:result').map((r) => String(r.data?.result ?? '')).filter((t) => t.includes('ROUND asleep'))
    expect(order.join('\n')).toMatch(/ROUND asleep first[^]*ROUND asleep second/)
    expect((await h.phone('GET', `/api/v1/sessions/${sid}/messages/${ids[0]}`)).json).toMatchObject({ state: 'delivered' })
  }, 400_000)

  it('P2: the Mac stopped, the companion answers from the host\'s word, and the list still shows the session', async () => {
    await waitFor(() => (replicaKnowsDefaultHost(h.c, 'Acme', HOST_KEY) ? true : null), 60_000, 'the host\'s copy to hold the project\'s default host').catch(fail)
    h.c.sleepMac()
    const d = await waitFor(async () => { const r = await h.phone('GET', `/api/v1/sessions/${sid}`); return r.status === 200 && r.json.viaHost === true ? r.json : null }, WINDOWS.takeoverMs + 60_000, 'the companion to answer from the host').catch(fail)
    // The detail comes from the host as soon as the Mac stops answering; operations go through the
    // host only once the Mac counts as away, and the queue is the read that says so (the host
    // answers it only then).
    await waitFor(async () => ((await h.phone('GET', `/api/v1/sessions/${sid}/queue`)).status === 200 ? true : null), WINDOWS.takeoverMs + 60_000, 'the Mac to count as away (the host answers the queue)').catch(fail)
    expect(d.session).toMatchObject({ claudeSessionId: sid, host: HOST_KEY, judge: 'host' })
    expect(d.pendingPermissions).toEqual([])
    const list = await h.phone('GET', '/api/v1/sessions')
    expect(list.status, JSON.stringify(list.json)).toBe(200)
    expect(list.json.sessions.find((s: any) => s.id === sid)).toMatchObject({ host: HOST_KEY })
  }, 300_000)

  it('P3: a send from the phone is queued on the host and answered on its stream; a retry of the same id is queued once', async () => {
    stream = await h.phoneStream(sid)
    await waitFor(() => stream!.frames.some((f) => f.event === 'bridge-online'), 30_000, 'the stream to open')
    const id = mid()
    const sent = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: 'ROUND phone', messageId: id })
    expect(sent.status, JSON.stringify(sent.json)).toBe(202)
    expect(sent.json).toMatchObject({ messageId: id, viaHost: true })
    await waitFor(() => textOn(stream!).includes('echo: ROUND phone') && stream!.frames.some((f) => f.event === 'turn-end'), 120_000, 'the answer on the phone\'s stream').catch(fail)
    // P3b, the reads the phone makes once a turn ends (2026-12-08: the reply vanished after a second
    // and the message read Queued): the fresh transcript holds the answer, read over the host's bridge
    // (its daemon lets this Walnut's companion read the session), never the Mac's older copy; the
    // queue and the controls answer from the host's own word.
    const fresh = await waitFor(async () => {
      const r = await h.phone('GET', `/api/v1/sessions/${sid}/transcript?fresh=1`)
      return r.status === 200 && JSON.stringify(r.json.messages ?? []).includes('echo: ROUND phone') ? r.json : null
    }, 30_000, 'the fresh transcript to hold the answer').catch(fail)
    expect(fresh.degraded, JSON.stringify(fresh.degraded)).toBeUndefined()
    const queue1 = await h.phone('GET', `/api/v1/sessions/${sid}/queue`)
    expect(queue1.status, JSON.stringify(queue1.json)).toBe(200)
    expect((queue1.json.messages as Array<{ id: string }>).filter((m) => m.id === id)).toEqual([])
    const controls = await h.phone('GET', `/api/v1/sessions/${sid}/controls`)
    expect(controls.status, JSON.stringify(controls.json)).toBe(200)
    expect(controls.json).toMatchObject({ engine: 'claude', controls: [{ id: 'mode', currentValue: 'default' }] })
    // The retry the phone makes after a lost answer: the same id, queued once on the host, answered once.
    const again = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: 'ROUND phone', messageId: id })
    expect(again.status, JSON.stringify(again.json)).toBe(202)
    await new Promise((r) => setTimeout(r, 3_000))
    const queue = (await h.host(`/queue?sid=${sid}`)) as Array<{ id: string }>
    expect(queue.filter((q) => q.id === id).length).toBeLessThanOrEqual(1)
    expect(resultsOf((await hostFacts()).recs, sid, 'echo: ROUND phone')).toHaveLength(1)
    const onHost = (await h.host(`/events?sid=${sid}`)) as ProbeEvent[]
    expect(onHost.filter((e) => e.name === 'session:send').map((e) => e.source)).toContain('mobile')
  }, 300_000)

  it('P3c: two cards with the same button: each press reaches the session with its own card named, once', async () => {
    const cards = ['th-0a1b2c3d4e5f', 'th-5f4e3d2c1b0a']
    const ids = cards.map(() => mid())
    const press = (i: number) => h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: PRESS, messageId: ids[i], threadId: cards[i], threadAsk: `ask-garden-${i}`, threadPick: PRESS })
    for (const [i, card] of cards.entries()) {
      const sent = await press(i)
      expect(sent.status, JSON.stringify(sent.json)).toBe(202)
      expect(sent.json).toMatchObject({ messageId: ids[i], viaHost: true })
      await waitFor(() => (pressLines().some((m) => m.includes(card)) ? true : null), 120_000, `the press on ${card} to reach the session`).catch(fail)
    }
    expect((await press(0)).status).toBe(202)
    await waitFor(async () => (resultsOf((await hostFacts()).recs, sid, PRESS).length === cards.length ? true : null), 60_000, 'each press to be answered').catch(fail)
    const all = pressLines().join('\n')
    for (const card of cards) expect(all.split(`a follow-up in thread ${card}`), all).toHaveLength(2)
    expect(all).toContain('pressed this button')
    // The phone shows his words alone: the note is Walnut's.
    const shown = await waitFor(async () => {
      const r = await h.phone('GET', `/api/v1/sessions/${sid}/transcript?fresh=1`)
      const mine = ((r.json.messages ?? []) as Array<{ role: string; text?: string }>).filter((m) => m.role === 'user' && (m.text ?? '').includes(PRESS))
      return mine.length ? mine : null
    }, 30_000, 'the presses in the phone\'s transcript').catch(fail)
    for (const m of shown) expect(m.text).not.toMatch(/follow-up in thread|system-reminder/)
    // Both presses are over before the next scene: it takes "running" for its own turn's start.
    await quiet()
  }, 300_000)

  it('P4: an interrupt from the phone stops a running turn on the host', async () => {
    const gate = path.join(h.c.base, 'never-released')
    const sent = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: `please hold until ${gate}`, messageId: mid() })
    expect(sent.status, JSON.stringify(sent.json)).toBe(202)
    await waitFor(async () => { const r = await h.phone('GET', `/api/v1/sessions/${sid}`); return r.json.session?.process_status === 'running' }, 60_000, 'the held turn to run').catch(fail)
    const stop = await h.phone('POST', `/api/v1/sessions/${sid}/interrupt`, {})
    expect(stop.status, JSON.stringify(stop.json)).toBe(200)
    expect(stop.json).toMatchObject({ status: 'interrupted', sessionId: sid, viaHost: true })
    await waitFor(async () => resultsOf((await hostFacts()).recs, sid, 'echo: interrupted').length === 1, 60_000, 'the held turn to end on the interrupt').catch(fail)
    const onHost = (await h.host(`/events?sid=${sid}`)) as ProbeEvent[]
    expect(onHost.some((e) => e.name === 'session:interrupt' && e.source === 'mobile')).toBe(true)
    expect(fs.existsSync(gate)).toBe(false)
  }, 300_000)

  it('P4b: words the phone sent behind a turn it then stopped stay in its queue: they do not run by themselves, and Send now runs them once', async () => {
    const gate = path.join(h.c.base, 'never-released-either')
    const held = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: `please hold until ${gate}`, messageId: mid() })
    expect(held.status, JSON.stringify(held.json)).toBe(202)
    await waitFor(async () => { const r = await h.phone('GET', `/api/v1/sessions/${sid}`); return r.json.session?.process_status === 'running' }, 60_000, 'the held turn to run').catch(fail)
    const behind = mid()
    expect((await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: 'BEHIND the stopped turn', messageId: behind })).status).toBe(202)
    const row = async () => ((await h.host(`/queue?sid=${sid}`)) as Array<{ id: string; status: string }>).find((r) => r.id === behind)?.status
    await waitFor(async () => await row() === 'processing', 60_000, 'the words behind the turn to reach the CLI').catch(fail)
    expect((await h.phone('POST', `/api/v1/sessions/${sid}/interrupt`, {})).status).toBe(200)
    await waitFor(async () => await row() === 'parked', 60_000, 'the cancelled words to be set aside').catch(fail)
    const listed = await h.phone('GET', `/api/v1/sessions/${sid}/queue`)
    // Under a Stop's reason: no resend clock ever sends it (delivery-retry.ts HELD_REASONS).
    expect(((await h.host(`/queue?sid=${sid}`)) as Array<{ id: string; parkedReason?: string }>).find((r) => r.id === behind)?.parkedReason).toBe(STOP_PARKED_REASON)
    expect((listed.json.messages as Array<{ id: string; status: string }>).filter((m) => m.id === behind).map((m) => m.status), JSON.stringify(listed.json)).toEqual(['parked'])
    // A later message runs, and the set-aside one still waits for him.
    expect((await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: 'AFTER the stop', messageId: mid() })).status).toBe(202)
    await waitFor(async () => resultsOf((await hostFacts()).recs, sid, 'echo: AFTER the stop').length === 1, 60_000, 'the later message to run').catch(fail)
    expect(await row()).toBe('parked')
    expect(resultsOf((await hostFacts()).recs, sid, 'BEHIND the stopped turn')).toHaveLength(0)
    const now = await h.phone('POST', `/api/v1/messages/${behind}/send-now`, {})
    expect(now.status, JSON.stringify(now.json)).toBe(200)
    await waitFor(async () => resultsOf((await hostFacts()).recs, sid, 'BEHIND the stopped turn').length === 1, 120_000, 'his words to run on Send now').catch(fail)
    expect(await row()).toBeUndefined()
  }, 300_000)

  it('P5: a prompt the host\'s session raises shows on the phone, and the phone\'s answer reaches the host', async () => {
    const sent = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: 'please run make check', messageId: mid() })
    expect(sent.status, JSON.stringify(sent.json)).toBe(202)
    const d = await waitFor(async () => { const r = await h.phone('GET', `/api/v1/sessions/${sid}`); return r.json.pendingPermissions?.length ? r.json : null }, 60_000, 'the prompt on the phone').catch(fail)
    const prompt = d.pendingPermissions[0]
    expect(prompt).toMatchObject({ toolName: 'Bash' })
    // A request the session does not hold is refused by the host's own proof.
    const forged = await h.phone('POST', `/api/v1/sessions/${sid}/permission`, { requestId: 'req-forged', allow: true })
    expect(forged.status, JSON.stringify(forged.json)).toBe(404)
    const a = await h.phone('POST', `/api/v1/sessions/${sid}/permission`, { requestId: prompt.requestId, allow: true })
    expect(a.status, JSON.stringify(a.json)).toBe(200)
    expect(a.json).toMatchObject({ status: 'resolved', requestId: prompt.requestId, allow: true, viaHost: true })
    await waitFor(async () => resultsOf((await hostFacts()).recs, sid, 'echo: ran make check').length === 1, 60_000, 'the host to run the tool').catch(fail)
    await waitFor(async () => { const r = await h.phone('GET', `/api/v1/sessions/${sid}`); return r.json.pendingPermissions?.length === 0 }, 30_000, 'the prompt to leave the phone').catch(fail)
  }, 300_000)

  it('P5b: a send with 1 and with 3 pictures: saved on the host byte for byte, named to the CLI, answered once', async () => {
    for (const n of [1, 3]) {
      const words = `PICTURES ${n}`
      const bytes = Array.from({ length: n }, (_, i) => png(64 + i))
      const id = mid()
      const sent = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: words, messageId: id, images: bytes.map((b) => ({ data: b.toString('base64'), mediaType: 'image/png' })) })
      expect(sent.status, JSON.stringify(sent.json)).toBe(202)
      expect(sent.json).toMatchObject({ messageId: id, viaHost: true })
      const result = await waitFor(async () => resultsOf((await hostFacts()).recs, sid, words)[0] ?? null, 120_000, `the answer to ${words} on the host`).catch(fail)
      const said = String(result.data?.result ?? '')
      const files = namedPictures(said)
      expect(files, said).toHaveLength(n)
      files.forEach((f, i) => expect(fs.readFileSync(f).equals(bytes[i]!), f).toBe(true))
      // The legacy folder and names: the daemon's own images/mobile, a generated name.
      for (const f of files) expect(path.basename(path.dirname(f))).toBe('mobile')
      expect(said.endsWith(words), said).toBe(true)
      await waitFor(() => textOn(stream!).includes(words), 60_000, `${words} on the phone's stream`).catch(fail)
      // A retry of the same id: queued once on the host, answered once.
      const again = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: words, messageId: id, images: bytes.map((b) => ({ data: b.toString('base64'), mediaType: 'image/png' })) })
      expect(again.status, JSON.stringify(again.json)).toBe(202)
      await new Promise((r) => setTimeout(r, 2_000))
      expect(resultsOf((await hostFacts()).recs, sid, words)).toHaveLength(1)
      pictureSends.push({ words, files })
    }
  }, 300_000)

  it('P5c: a picture past the host\'s cap is refused as on every path, and nothing is sent', async () => {
    const sends = async () => ((await h.host(`/events?sid=${sid}`)) as ProbeEvent[]).filter((e) => e.name === 'session:send').length
    const before = await sends()
    const big = png(10 * 1024 * 1024 + 1)
    const r = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: 'PICTURES too big', messageId: mid(), images: [{ data: big.toString('base64'), mediaType: 'image/png' }] })
    // The send route shrinks a picture to the host's cap or refuses it before anything goes, on
    // every path (images.ts fitsImageSaveLimits); this one cannot shrink (not a real image).
    expect(r.status, JSON.stringify(r.json)).toBe(413)
    expect(r.json.error).toMatchObject({ code: 'image_too_large' })
    await new Promise((res) => setTimeout(res, 2_000))
    expect(await sends()).toBe(before)
    expect(resultsOf((await hostFacts()).recs, sid, 'PICTURES too big')).toEqual([])
  }, 120_000)

  it('P5d: while the Mac is away, a session on the host makes and starts a task with its own walnut call', async () => {
    // The Mac has been away past its quiet window since P2: the host's own calls run there.
    const created = await gatewayCall(h.c, sid, 'task_create', { title: AWAY_TITLE, project: 'Acme', message: 'ROUND away start' })
    expect(created.ok, JSON.stringify(created)).toBe(true)
    awayTaskId = String(created.result.id ?? created.result.task?.id ?? '')
    expect(awayTaskId).not.toBe('')
    const start = await waitFor(() => hostJournal(h.c).find((r) => r.kind === 'session' && r.taskId === awayTaskId), 60_000, 'the away start\'s session record').catch(fail)
    expect(start).toMatchObject({ run: 'task', host: HOST_KEY })
    awaySid = String(start.sid)
    await waitFor(() => hostStream(h.c, awaySid).some((l) => l.type === 'result' && String(l.result).includes('ROUND away start')), 120_000, 'the away start\'s session to answer on the host').catch(fail)
  }, 300_000)

  it('P5e: a parked row\'s Withdraw and Send now go through the host\'s dialer and route table, each only on its own session\'s row', async () => {
    const park = async (s: string, text: string) => (await h.host(`/park-gone?sid=${s}&text=${encodeURIComponent(text)}&cwd=${encodeURIComponent('/fixture/gone')}&unmarked=1`)).id as string
    const onHost = async (s: string) => ((await h.host(`/queue?sid=${s}`)) as Array<{ id: string; status: string }>)
    const own = await park(sid, 'ROW withdrawn')
    const kept = await park(sid, 'ROW kept')
    const retried = await park(sid, 'ROW retried')
    // A row of another session of the same host (P5d's away start): never this session's to act on.
    const otherSid = awaySid
    expect(otherSid).not.toBe('')
    const other = await park(otherSid, 'ROW of another session')
    const listed = await h.phone('GET', `/api/v1/sessions/${sid}/queue`)
    expect(listed.status, JSON.stringify(listed.json)).toBe(200)
    const ids = (listed.json.messages as Array<{ id: string; onHost?: boolean }>).filter((m) => m.onHost).map((m) => m.id)
    expect(ids).toEqual(expect.arrayContaining([own, kept, retried]))
    expect(ids).not.toContain(other)

    const delOther = await h.phone('DELETE', `/api/v1/sessions/${sid}/queue/${other}`)
    expect(delOther.status, JSON.stringify(delOther.json)).toBe(409)
    const sendOther = await h.phone('POST', `/api/v1/messages/${other}/send-now`, { sessionId: sid })
    expect(sendOther.status, JSON.stringify(sendOther.json)).toBe(409)
    expect(sendOther.json.error.code).toBe('not_queued')
    expect((await onHost(otherSid)).filter((r) => r.id === other).map((r) => r.status)).toEqual(['parked'])

    // A session's Withdraw of the person's own words: refused by the person-row guard, the row stays.
    const asSession = await h.phone('DELETE', `/api/v1/sessions/${sid}/queue/${kept}`, undefined, { headers: { 'x-walnut-caller-sid': otherSid } })
    expect(asSession.status, JSON.stringify(asSession.json)).toBe(409)
    expect(asSession.json.error.code).toBe('person_words_kept')
    expect((await onHost(sid)).some((r) => r.id === kept && r.status === 'parked')).toBe(true)

    // The person's Withdraw: removed on the host, and the host's ledger step says who asked.
    const del = await h.phone('DELETE', `/api/v1/sessions/${sid}/queue/${own}`)
    expect(del.status, JSON.stringify(del.json)).toBe(200)
    expect((await onHost(sid)).some((r) => r.id === own)).toBe(false)
    // Its park was a step too: the one sought is its removal.
    const removed = (r: HostFactRecord) => r.sid === sid && r.name === 'session:queue-left' && (r.data?.exits as Record<string, { step?: string }> | undefined)?.[own]?.step === 'removed'
    const left = await waitFor(async () => (await hostFacts()).recs.find(removed) ?? null, 30_000, 'the host\'s step for the withdrawn row').catch(fail)
    expect((left.data!.exits as Record<string, unknown>)[own]).toMatchObject({ step: 'removed', why: 'discarded by human from the api', via: 'api' })

    // The person's Send now: the host puts its row back in line and runs it.
    const now = await h.phone('POST', `/api/v1/messages/${retried}/send-now`, {})
    expect(now.status, JSON.stringify(now.json)).toBe(200)
    expect(now.json).toEqual({ sent: true, messageId: retried, sessionId: sid })
    await waitFor(async () => resultsOf((await hostFacts()).recs, sid, 'echo: ROW retried').length === 1, 120_000, 'the retried row to run on the host').catch(fail)
    // The kept row is withdrawn by the person, so later phases see a clean queue.
    expect((await h.phone('DELETE', `/api/v1/sessions/${sid}/queue/${kept}`)).status).toBe(200)
  }, 300_000)

  it('P6: the Mac woken has every fact once and in order, and the companion relays to it again', async () => {
    h.c.wakeMac()
    await untilFactsStill(h, { timeoutMs: 120_000 }).catch(fail)
    const f = factsAtBothEnds((await hostFacts()).recs, await h.mac(`/events?sid=${sid}`), sid)
    expect(f.started.map((e) => e.source), JSON.stringify(f.started)).toHaveLength(1)
    expect(f.seen, `host: ${f.host.join(' ')}\nmac:  ${f.seen.join(' ')}`).toEqual(f.host)
    const mac = f.mac
    const macResults = (text: string) => mac.filter((e) => e.name === 'session:result' && String(e.data?.result ?? '').includes(text))
    for (const text of ['echo: ROUND phone', 'BEHIND the stopped turn', 'echo: ran make check', ...pictureSends.map((p) => p.words)]) {
      expect(macResults(text), text).toHaveLength(1)
    }
    // The two turns he stopped (P4, P4b).
    expect(macResults('echo: interrupted')).toHaveLength(2)
    // The presses of P3c: the leader files them and tells the session nothing a second time.
    const pressed = pressLines().length
    expect(pressed).toBe(2)
    // The transcript is the truth: the Mac's history shows each picture send as a legacy send's, its
    // words under the images header that names the host's files (the UI draws the pictures from it).
    expect(pictureSends.map((p) => p.files.length)).toEqual([1, 3])
    const history = await waitFor(async () => {
      const r = await h.c.mac('GET', `/api/sessions/${sid}/history`)
      const users = r.status === 200 ? (r.json.messages as Array<{ role: string; text: string }>).filter((m) => m.role === 'user') : []
      return pictureSends.every((p) => users.some((u) => u.text.includes(p.words))) ? users : null
    }, 60_000, 'the picture sends in the Mac\'s history').catch(fail)
    for (const p of pictureSends) {
      const turns = history.filter((u: { text: string }) => u.text.includes(p.words))
      expect(turns, p.words).toHaveLength(1)
      expect(namedPictures(turns[0].text).map((f) => path.basename(f).replace(/^[0-9a-f]+-(?=\d+-[0-9a-f]+\.png$)/, '')), turns[0].text).toEqual(p.files.map((f) => path.basename(f)))
    }
    // The companion hears the Mac again: one path at a time, the Mac's.
    await waitFor(async () => { const r = await h.phone('GET', `/api/v1/sessions/${sid}`); return r.status === 200 && r.json.viaHost === undefined }, 60_000, 'the companion to relay to the Mac again').catch(fail)
    const sent = await h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text: 'ROUND after', messageId: mid() })
    expect(sent.status, JSON.stringify(sent.json)).toBe(202)
    expect(sent.json.viaHost).toBeUndefined()
    // The answer echoes the line as delivered: P5d's task filed beside this one moved its folder, so a
    // place notice rides in front of it (core/sessions place notice).
    await waitFor(async () => (await channelEvents(sid)).some((e) => e.name === 'session:result' && String(e.data?.result ?? '').includes('ROUND after')), 120_000, 'the relayed send\'s answer on the Mac').catch(fail)
    expect(pressLines()).toHaveLength(pressed)
  }, 400_000)

  it('P7: the away start is the Mac\'s once, through the host\'s journal, and nothing of it was refused', async () => {
    let seen = ''
    const adopted = await waitFor(() => {
      const tasks = macTasks(h.c).filter((t) => t.id === awayTaskId)
      const sessions = macSessions(h.c).filter((s) => s.claude_session_id === awaySid)
      seen = JSON.stringify({ tasks, sessions })
      return tasks.length === 1 && sessions.length === 1 ? { tasks, sessions } : null
    }, 180_000, 'the Mac to hold the away start\'s task and session').catch((e: Error) => fail(`${e.message} (the Mac holds ${seen})`))
    expect(adopted.sessions[0]).toMatchObject({ task_id: awayTaskId, host: HOST_KEY })
    // A while for the host's channel to say all it has about it: nothing of it is refused here.
    await new Promise((r) => setTimeout(r, 5_000))
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : /^open-walnut-.*\.log$/.test(e.name) ? [path.join(d, e.name)] : [])
    const macLogs = [h.c.logs().mac, ...walk(h.c.macData).map((f) => fs.readFileSync(f, 'utf8'))].join('\n')
    const refusals = macLogs.split('\n').filter((l) => /not its own|was never handed|named sessions that are not/.test(l))
    expect(refusals, refusals.slice(0, 5).join('\n')).toEqual([])
    // No Walnut Health item about it (refused-sessions.ts raises one per host into the Mac's notifications).
    const items = (() => { try { return fs.readFileSync(path.join(h.c.macData, 'notifications.json'), 'utf8') } catch { return '' } })()
    expect(items).not.toContain(`host-session-ownership:${HOST_KEY}`)
  }, 300_000)
})
