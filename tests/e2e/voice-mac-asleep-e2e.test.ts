/**
 * Voice mode on the phone while the Mac sleeps, talking to a session another host runs, through the
 * cloud companion: every piece a real process (tests/helpers/host-judge-cluster.ts), the Mac stopped
 * with SIGSTOP. What a phone does for one spoken message, in its order: the settings that say voice mode
 * is on, the words sent (`voice: true`), the answer on the stream it already had
 * open, an answer beside a running step, a cut reading reported, a retry after a lost answer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, HOST_KEY, WINDOWS, waitFor } from '../helpers/replica-cluster.js'
import { hostStream, writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { startHostJudgeCluster, untilFactsStill, type HostFactRecord, type HostJudgeCluster, type PhoneStream } from '../helpers/host-judge-cluster.js'

const RUN = !!BUN && process.platform !== 'win32'
const VOICE_EXPERIMENTS = ['voice_conversation', 'voice_talk_over', 'voice_answer_beside'] as const

describe.skipIf(!RUN)('voice mode on the phone while the Mac sleeps', () => {
  let h: HostJudgeCluster
  let sid = ''
  let stream: PhoneStream
  const note = (what: string, o: unknown) => process.stdout.write(`voice-mac-asleep: ${what} ${JSON.stringify(o)}\n`)
  const mid = () => `qm-mobile-${crypto.randomBytes(6).toString('hex')}`
  const facts = async () => ((await h.host('/facts?after=0')) as { recs: HostFactRecord[] }).recs
  const answered = async (text: string) => (await facts()).filter((r) => r.sid === sid && r.name === 'session:result' && String(r.data?.result ?? '').includes(text)).length
  const streamed = () => stream.frames.filter((f) => f.event === 'text-delta').map((f) => String(f.data?.delta ?? '')).join('')
  const linesWith = (text: string) => hostStream(h.c, sid).filter((l) => l.type === 'user' && l.subtype === 'walnut-injected').map((l) => JSON.stringify(l.message ?? '')).filter((m) => m.includes(text))
  const say = (text: string, id = mid()) => h.phone('POST', `/api/v1/sessions/${sid}/messages`, { text, messageId: id, voice: true })
  const cut = (heard: string, unheard?: string) => h.phone('POST', `/api/v1/sessions/${sid}/voice/cut`, { heard, ...(unheard ? { unheard } : {}) })
  const running = () => waitFor(async () => (await h.phone('GET', `/api/v1/sessions/${sid}`)).json.session?.process_status === 'running' ? true : null, 60_000, 'the step to run')
  const timed = async <T>(work: () => Promise<T>) => { const at = Date.now(); const r = await work(); return { ms: Date.now() - at, r } }

  /** A spoken message on its way out and back: how long until it was taken, and until its answer reached the open stream. */
  const spoken = async (text: string) => {
    const at = Date.now()
    const sent = await say(text)
    const taken = Date.now() - at
    expect(sent.status, JSON.stringify(sent.json)).toBe(202)
    await waitFor(() => streamed().includes(`echo: ${text}`), 60_000, `the answer to "${text}" on the phone's stream`)
    return { taken, heard: Date.now() - at }
  }
  /** A step runs, the person talks, the page asks for words beside it: what it got. The step is then released. */
  const beside = async (name: string) => {
    const gate = path.join(h.c.base, `step-${name}`)
    expect((await say(`please hold until ${gate}`)).status).toBe(202)
    await running()
    const id = mid()
    const words = `BESIDE ${name}`
    expect((await say(words, id)).status).toBe(202)
    const got = await timed(() => h.phone('POST', `/api/v1/sessions/${sid}/voice/aside`, { text: words, messageId: id }))
    note(`aside ${name}`, { ms: got.ms, status: got.r.status, body: got.r.json })
    fs.writeFileSync(gate, 'go')
    await waitFor(async () => await answered(words) === 1 ? true : null, 60_000, 'the message to be answered once the step ended')
    return got.r
  }

  beforeAll(async () => {
    h = await startHostJudgeCluster({
      companion: true, backupLeader: true, macExperiments: VOICE_EXPERIMENTS,
    })
    const cwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    const t = await h.c.mac('POST', '/api/tasks', { title: 'Talked to on a walk', project: 'Acme' })
    expect(t.status, JSON.stringify(t.json)).toBe(201)
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host')
    const st = await h.c.mac('POST', `/api/v1/tasks/${t.json.task.id}/start`, { host: HOST_KEY, cwd, mode: 'default', message: 'ROUND before' })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    sid = st.json.sessionId as string
    await waitFor(async () => (await h.host('/companion')).linked, 180_000, 'the host to link the companion')
    await waitFor(async () => (await h.phone('GET', `/api/v1/sessions/${sid}`)).status === 200 && await answered('ROUND before') === 1, 120_000, 'the session on the phone')
    stream = await h.phoneStream(sid)
    await waitFor(() => stream.frames.some((f) => f.event === 'bridge-online'), 30_000, 'the stream to open')
  }, 900_000)

  afterAll(async () => {
    if (h) {
      const file = writeClusterLogs(h.c, 'voice-mac-asleep')
      fs.appendFileSync(file, `--- companion ---\n${h.companion?.log() ?? ''}\n`)
      note('logs', file)
    }
    stream?.close()
    await h?.stop()
  }, 180_000)

  it('the Mac awake: a spoken message is answered on the stream, and beside a running step', async () => {
    note('awake', await spoken('AWAKE one'))
    expect(linesWith('AWAKE one')[0]).toMatch(/voice/i)
    expect((await beside('awake')).json).toMatchObject({ words: 'Beside the step: heard you.' })
    expect((await cut('The first verse')).status).toBe(200)
    await spoken('AWAKE two')
    expect(linesWith('AWAKE two')[0]).toContain('The first verse')
    // Both the Mac and the companion hold this one when the Mac falls asleep.
    expect((await cut('The second verse')).status).toBe(200)
  }, 240_000)

  it('the moment it falls asleep: sent, and answered on the stream the phone had open', async () => {
    h.c.sleepMac()
    note('just asleep', await spoken('ASLEEP one'))
    note('just asleep again', await spoken('ASLEEP two'))
    expect(linesWith('ASLEEP one')[0]).toMatch(/voice/i)
    expect(linesWith('ASLEEP one')[0]).toContain('The second verse')
    expect(h.c.asleep()).toBe(true)
  }, 300_000)

  it('asleep: the phone is still told voice mode is on', async () => {
    const cfg = await timed(() => h.phone('GET', '/api/v1/config'))
    note('config', { ms: cfg.ms, status: cfg.r.status, voice: Object.fromEntries(VOICE_EXPERIMENTS.map((id) => [id, cfg.r.json.experimental?.[id] ?? cfg.r.json.config?.experimental?.[id]])) })
    expect(cfg.r.json.experimental ?? cfg.r.json.config?.experimental).toMatchObject(Object.fromEntries(VOICE_EXPERIMENTS.map((id) => [id, true])))
    const voice = await timed(() => h.phone('GET', '/api/v1/voice/status'))
    note('voice status', { ms: voice.ms, status: voice.r.status, engine: voice.r.json.engine })
  }, 120_000)

  it('asleep: a message sent while a step runs is answered beside it', async () => {
    expect((await beside('asleep')).json).toMatchObject({ words: 'Beside the step: heard you.' })
  }, 240_000)

  it('asleep past the takeover window: answered, beside a step too', async () => {
    await waitFor(async () => (await h.phone('GET', `/api/v1/sessions/${sid}/queue`)).status === 200 ? true : null, WINDOWS.takeoverMs + 60_000, 'the Mac to count as away')
    note('away', await spoken('AWAY one'))
    expect((await beside('away')).json).toMatchObject({ words: 'Beside the step: heard you.' })
  }, 300_000)

  it('asleep: a cut reading is told with the next words', async () => {
    expect((await cut('The harbour lights', 'were out all night')).status).toBe(200)
    await spoken('AFTER the cut')
    note('cut line', linesWith('AFTER the cut')[0]?.slice(0, 900))
    expect(linesWith('AFTER the cut')[0]).toContain('The harbour lights')
  }, 120_000)

  it('a send whose answer was lost, sent again, and the Mac woken: every message ran once', async () => {
    const id = mid()
    for (let i = 0; i < 3; i++) expect((await say('LOST answer', id)).status).toBe(202)
    await waitFor(async () => await answered('LOST answer') === 1 ? true : null, 60_000, 'the retried words to run')
    h.c.wakeMac()
    await untilFactsStill(h, { timeoutMs: 120_000 })
    expect((await say('LOST answer', id)).status).toBe(202)
    await new Promise((r) => setTimeout(r, 5_000))
    await spoken('WOKEN one')
    // Each cut was told once, by whichever server had the next message, and by no other later.
    const told = Object.fromEntries(['The first verse', 'The second verse', 'The harbour lights'].map((w) => [w, linesWith(w).length]))
    note('cuts told', told)
    expect(told).toEqual({ 'The first verse': 1, 'The second verse': 1, 'The harbour lights': 1 })
    const words = ['AWAKE one', 'AWAKE two', 'ASLEEP one', 'ASLEEP two', 'AWAY one', 'AFTER the cut', 'LOST answer', 'WOKEN one', 'BESIDE awake', 'BESIDE asleep', 'BESIDE away']
    const ran = Object.fromEntries(await Promise.all(words.map(async (w) => [w, linesWith(w).filter((m) => !m.includes('said-aloud')).length])))
    note('delivered', ran)
    expect(ran).toEqual(Object.fromEntries(words.map((w) => [w, 1])))
  }, 240_000)
})
