/**
 * A task whose conversation is far larger than one read of its transcript moves to another machine
 * as text, every piece a real process (the cluster of tests/helpers/host-judge-cluster.ts), with
 * the reader's own ceiling as shipped. The conversation is made up: 60 short turns, and between them
 * Claude Code's copies of its own requests, which make most of a real one's bytes.
 *
 *   L1  the new session is given every turn, the message sent while the session worked included, and
 *       is told of a transcript file from the very start, which holds the first turn
 *   L2  the move back carries the same turns again: they came as one text, and are still each a turn
 *   L3  once it holds more than fits, all of it JSON (twice the tokens of prose of that length), the plan says a
 *       summary with nobody having chosen one, and the next move starts from the one the session writes itself
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, cliTranscriptPath, HOST_KEY, waitFor } from '../helpers/replica-cluster.js'
import { writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { startHostJudgeCluster, type HostJudgeCluster, type ProbeEvent } from '../helpers/host-judge-cluster.js'

const RUN = !!BUN && process.platform !== 'win32'
const TURNS = 60
const REQUEST_COPY_BYTES = 700_000
type Row = Record<string, any>

/** 60 made-up turns after the session's own first one, over the reader's 32 MB ceiling. */
function grow(file: string, sid: string, cwd: string): void {
  const own = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Row)
  let parent = own.filter((l) => typeof l.uuid === 'string').at(-1)?.uuid as string
  const shared = { sessionId: sid, cwd, isSidechain: false, version: '2.1.0' }
  const start = Date.now()
  let n = 0
  const stamp = () => new Date(start + ++n).toISOString()
  let out: Row[] = []
  const tree = (l: Row) => { const uuid = `made-up-${++n}`; out.push({ ...shared, uuid, parentUuid: parent, timestamp: stamp(), ...l }); parent = uuid }
  for (let i = 1; i <= TURNS; i++) {
    tree({ type: 'user', message: { role: 'user', content: `LARCH-${i}; what of the ledger?` } })
    out.push({ type: 'api-request-blob', message: { role: 'user', content: 'c'.repeat(REQUEST_COPY_BYTES) } })
    if (i === 30) {
      const at = stamp()
      out.push({ ...shared, type: 'queue-operation', operation: 'enqueue', timestamp: at, content: 'BRAVO while you work' })
      tree({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'BRAVO while you work', timestamp: at, source_uuid: 'made-up-bravo' } })
      out.push({ ...shared, type: 'queue-operation', operation: 'remove', timestamp: stamp(), content: 'BRAVO while you work' })
    }
    tree({ type: 'assistant', message: { id: `msg_made_${i}`, role: 'assistant', content: [{ type: 'text', text: `MAPLE-${i}; ${'a line of the ledger '.repeat(60)}` }] } })
    fs.appendFileSync(file, out.map((l) => JSON.stringify(l)).join('\n') + '\n')
    out = []
  }
}

/** Ten made-up answers of JSON records after the newest turn: about 280,000 characters. */
function growJson(file: string, sid: string, cwd: string): void {
  const last = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Row).filter((l) => typeof l.uuid === 'string').at(-1)!
  let parent = last.uuid as string
  const start = Date.now()
  const rows: Row[] = []
  const add = (n: number, l: Row) => { const uuid = `made-up-json-${n}`; rows.push({ sessionId: sid, cwd, isSidechain: false, version: '2.1.0', uuid, parentUuid: parent, timestamp: new Date(start + n).toISOString(), ...l }); parent = uuid }
  for (let i = 0; i < 10; i++) {
    const records = Array.from({ length: 280 }, (_, k) => ({ id: `r-${i}${k}-${(k * 7919 + i) % 99_991}`, at: `2031-04-1${i}T0${k % 10}:15:${10 + (k % 50)}.${100 + k}Z`, size: k * 811, ok: k % 3 === 0 }))
    add(i * 2, { type: 'user', message: { role: 'user', content: `CEDAR-${i}; list the records` } })
    add(i * 2 + 1, { type: 'assistant', message: { id: `msg_json_${i}`, role: 'assistant', content: [{ type: 'text', text: JSON.stringify(records, null, 1) }] } })
  }
  fs.appendFileSync(file, rows.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

describe.skipIf(!RUN)('a long conversation moved to another machine as text', () => {
  let h: HostJudgeCluster
  let taskId = ''
  let first = ''
  let second = ''
  let third = ''
  const say = (why: string) => `${why}\n--- mac ---\n${h.c.logs().mac.slice(-8000)}\n--- replica ---\n${h.c.logs().replica.slice(-6000)}`
  const fail = (err: unknown) => { throw new Error(say(String(err))) }

  /** What session `sid` was sent with `words`, context included, as its CLI wrote it down on `machine`. */
  const carriedTo = async (machine: 'mac' | 'host', sid: string, words: string): Promise<string> => {
    let seen = 'no row'
    return await waitFor(async () => {
      const r = (await h.c.mac('GET', `/api/sessions/${sid}`)).json as Row
      const cwd = (r.session ?? r).cwd as string | undefined
      if (!cwd) return null
      const file = cliTranscriptPath(path.join(h.c.base, machine === 'mac' ? 'mh' : 'hh'), cwd, sid)
      if (!fs.existsSync(file)) { seen = `no file at ${file}`; return null }
      const sent = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Row)
        .filter((l) => l.type === 'user').map((l) => String(l.message?.content ?? ''))
      seen = `${sent.length} lines sent: ${sent.map((t) => t.slice(0, 300)).join(' | ')}`
      return sent.find((t) => t.includes(words) && t.includes('engine-switch')) ?? null
    }, 120_000, `${sid} to be sent the conversation`).catch((err: unknown) => fail(`${String(err)}; ${seen}`)) as string
  }

  async function moveTo(host: string, from: string, message: string): Promise<string> {
    const r = await h.c.mac('POST', `/api/v1/tasks/${taskId}/move`, { host, text: message, wait_ms: 25_000 })
    expect(r.status, say(JSON.stringify(r.json))).toBeLessThan(300)
    const ended = await waitFor(async () => {
      const s = (await h.c.mac('GET', `/api/v1/tasks/${taskId}/sessions`)).json as Row
      if (s.engineSwitch?.state === 'failed') return `failed: ${s.engineSwitch.error}`
      return s.engineSwitch?.state === 'done' && s.activeSessionId !== from ? String(s.activeSessionId) : null
    }, 240_000, 'the move to end').catch(fail) as string
    expect(ended, say('the move')).not.toMatch(/^failed/)
    return ended
  }
  const switchMark = async (sid: string): Promise<Row> => {
    const s = (await h.c.mac('GET', `/api/sessions/${sid}`)).json as Row
    return ((s.session ?? s).engineSwitch ?? {}) as Row
  }
  const everyTurn = (text: string) => {
    for (let i = 1; i <= TURNS; i++) {
      expect(text, `question ${i}`).toContain(`LARCH-${i};`)
      expect(text, `answer ${i}`).toContain(`MAPLE-${i};`)
    }
    expect(text).toContain('### User\nBRAVO while you work')
  }

  beforeAll(async () => {
    h = await startHostJudgeCluster()
    process.stdout.write(`move-long-conversation-e2e: cluster at ${h.c.base}\n`)
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host\'s session channel').catch(fail)
    await waitFor(async () => (await h.mac(`/daemon-link?host=${HOST_KEY}`)).connected === true, 120_000, 'the Mac\'s link to the host\'s process manager').catch(fail)
    const t = await h.c.mac('POST', '/api/tasks', { title: 'Ledger', project: 'Acme' })
    expect(t.status, JSON.stringify(t.json)).toBe(201)
    taskId = t.json.task.id as string
    const home = path.join(h.c.base, 'hh')
    const cwd = fs.realpathSync(path.join(home, 'work'))
    const st = await h.c.mac('POST', `/api/v1/tasks/${taskId}/start`, { host: HOST_KEY, cwd, mode: 'bypass', message: 'the FIRST word' })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    first = st.json.sessionId as string
    const file = cliTranscriptPath(home, cwd, first)
    await waitFor(async () => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('"assistant"') && ((await h.mac(`/events?sid=${first}`)) as ProbeEvent[]).some((e) => e.name === 'session:result' && String(e.data?.result ?? '').includes('the FIRST word')), 120_000, 'the first turn to end').catch(fail)
    grow(file, first, cwd)
    expect(fs.statSync(file).size).toBeGreaterThan(32 * 1024 * 1024)
  }, 900_000)
  afterEach(({ task }) => { if (h && (task.result?.state === 'fail' || process.env.HOST_JUDGED_KEEP_LOGS === '1')) process.stdout.write(`move-long-conversation-e2e: logs at ${writeClusterLogs(h.c, 'move-long-conversation')}\n`) })
  afterAll(async () => { await h?.stop() }, 120_000)

  it('L1: every turn goes along, and what the new session is told of them is true', async () => {
    second = await moveTo('__local__', first, 'CONTINUE on the mac')
    const text = await carriedTo('mac', second, 'CONTINUE on the mac')
    everyTurn(text)
    expect(text).toContain('the FIRST word')
    expect(text).toContain('Below is everything the earlier session had in its context')
    const at = /The full transcript, from the very start, is at (\S+transcript\.md) /.exec(text)?.[1]
    expect(at, text.slice(0, 2000)).toBeTruthy()
    const written = fs.readFileSync(at!.replace(/^~/, path.join(h.c.base, 'mh')), 'utf8')
    for (const words of ['the FIRST word', 'LARCH-1;', 'BRAVO while you work', `MAPLE-${TURNS};`]) expect(written).toContain(words)
    expect(written).not.toContain('Not the whole conversation')
    const mark = await switchMark(second)
    expect(mark).toMatchObject({ carriedAs: 'text', trimmedTurns: 0 })
    expect(mark.carriedTurns).toBeGreaterThan(TURNS)
    expect(mark.partial).toBeUndefined()
  }, 400_000)

  it('L2: the move back carries them again, each still a turn of its own', async () => {
    expect(second, 'L1 ran').not.toBe('')
    third = await moveTo(HOST_KEY, second, 'BACK on the host')
    const text = await carriedTo('host', third, 'BACK on the host')
    everyTurn(text)
    expect(text).toContain('### User\nCONTINUE on the mac')
    expect((await switchMark(third)).carriedTurns, 'more than the one message they came in').toBeGreaterThan(TURNS)
  }, 400_000)

  it('L3: grown past what fits, it goes as the summary its own session writes, with no switch turned on', async () => {
    expect(third, 'L2 ran').not.toBe('')
    const plan = async () => (await h.c.mac('GET', `/api/v1/tasks/${taskId}/carry-plan?host=__local__`)).json
    expect(await plan()).toEqual({ carries: 'whole' })
    const row = (await h.c.mac('GET', `/api/sessions/${third}`)).json as Row
    const cwd = (row.session ?? row).cwd as string
    const file = cliTranscriptPath(path.join(h.c.base, 'hh'), cwd, third)
    // L2 ended on the words sent. Their answer names its parent, so one written after the rows would leave them on a branch the conversation does not go on in.
    await waitFor(async () => fs.readFileSync(file, 'utf8').includes('"text":"echo: BACK on the host'), 120_000, 'the answer to the last words, in its file').catch(fail)
    growJson(file, third, cwd)
    expect(await plan(), say('the plan')).toEqual({ carries: 'summary', why: 'too_long' })
    const fourth = await moveTo('__local__', third, 'ONCE MORE on the mac')
    const text = await carriedTo('mac', fourth, 'ONCE MORE on the mac')
    expect(text).toContain('HANDOFF-MARK')
    expect(text).toContain('written by the earlier session itself')
    expect(text).not.toContain('LARCH-1;')
    expect(await switchMark(fourth)).toMatchObject({ carriedAs: 'brief' })
  }, 400_000)
})
