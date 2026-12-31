/**
 * Main moves to another host and back in the same conversation, every piece a real process: the
 * cluster of tests/helpers/host-judge-cluster.ts (the Mac server with its daemon; the host's one
 * Walnut service, which runs and judges its own sessions), the CLI the cluster's mock. Every word is
 * made up, and each machine's home is a folder of the cluster's own temp dir. What a session has of
 * its conversation it says itself ("please recall", tests/helpers/replica-mock-cli.cjs).
 *
 *   M1 there   Main has run on the Mac, in Walnut's data folder (a git repository with work of its own),
 *              longer than a text copy could carry. A message is sent, and a trigger of its fires, while
 *              its last turn there runs and the move waits (`same_conversation`): the new session on the
 *              host continues the same conversation (every turn is in it, the oldest too), runs in the
 *              task's own directory with Main's persona and that host's Walnut MCP server, and answers
 *              the message and the trigger once each. Nothing of the data folder is on the host, and
 *              nothing in it changed.
 *   M2 leads   from the host it decides a worker's question, and a lead there decides its own worker's.
 *   M2 away    with the Mac asleep it answers a person there, and reads and writes its threads.
 *   M2 again   its CLI ended and started again on the host: still Main as the leader made it, with that
 *              host's MCP server, never rebuilt from the host's own files.
 *   M3 back    moved back, it runs in the data folder again with the persona of this machine; every turn
 *              since the first is in its conversation, and each session of the task still opens.
 *   M4 refused a move that cannot continue the conversation is refused before anything stops.
 *   M5 cut     the link dies right after the host started the new session, so its answer never comes: the old
 *              session is Main's again on the Mac by itself, with every turn and what was sent meanwhile; the host
 *              ends the other one when it is back; and the same move, asked again, goes through.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { BUN, HOST_KEY, waitFor, WINDOWS, sleep } from '../helpers/replica-cluster.js'
import { gatewayCall, turnsWith, writeClusterLogs } from '../helpers/replica-cluster-reads.js'
import { startHostJudgeCluster, type HostJudgeCluster } from '../helpers/host-judge-cluster.js'
import { noise } from '../helpers/incompressible.js'
import { hostJudgeSteps } from '../helpers/host-judge-steps.js'

const RUN = !!BUN && process.platform !== 'win32'
type Row = Record<string, any>
/** Words only a file of the data folder holds. */
const FOLDER_WORDS = 'larch garden 4417'
const TRIGGER_WORDS = 'The garden watch fired.'
/** One long turn: three of them are more than a move's text may carry (60% of a 200k window). */
const LONG = noise(126_000)

describe.skipIf(!RUN)('Main moves to another host and back in the same conversation, every piece a real process', () => {
  let h: HostJudgeCluster
  let token = ''
  let main = ''
  const sids: string[] = []
  const steps = hostJudgeSteps(() => h)
  const git = (...args: string[]) => execFileSync('git', ['-C', h.c.macData, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' })

  const taskSessions = async (): Promise<Row> => (await h.c.mac('GET', `/api/v1/tasks/${main}/sessions`)).json
  const active = async (): Promise<string> => String((await taskSessions()).activeSessionId ?? '')
  /** What the console reads of a session. */
  const history = async (sid: string): Promise<string> => {
    const r = await h.c.mac('GET', `/api/v1/sessions/${sid}/history?tail=400`)
    return r.status === 200 ? JSON.stringify(r.json) : ''
  }
  const answered = (sid: string, words: string) => waitFor(async () => ((await history(sid)).includes(`echo: ${words}`) ? true : null), 180_000, `the answer to ${words}`).catch(steps.fail)
  /** The earlier replies `sid`'s CLI has in its conversation, oldest first, as it says them. */
  const recalled = async (sid: string): Promise<string[]> => {
    const texts = async (): Promise<string[]> => (((await h.c.mac('GET', `/api/v1/sessions/${sid}/history?tail=400`)).json?.messages ?? []) as Row[])
      .filter((m) => m.role === 'assistant').map((m) => String(m.text ?? ''))
    const recalls = (all: string[]) => all.filter((t) => t.includes('echo: recalled ['))
    // A copy shows what the session before it recalled too: only an answer newer than those is this one's.
    const before = recalls(await texts()).length
    await steps.send(sid, 'please recall')
    let last = ''
    const said = await waitFor(async () => {
      const all = await texts()
      last = (all.at(-1) ?? '').slice(0, 400)
      const now = recalls(all)
      return now.length > before ? now.at(-1)! : null
    }, 60_000, 'the session to say what it has').catch((err: unknown) => { throw new Error(`${String(err)}; its last reply: ${last}`) })
    return JSON.parse(said.slice(said.indexOf('['))) as string[]
  }

  /** How many of `sid`'s replies hold `words` (never what it says of itself in "please recall"). */
  const replies = async (sid: string, words: string): Promise<number> => {
    const r = await h.c.mac('GET', `/api/v1/sessions/${sid}/history?tail=400`)
    return ((r.json?.messages ?? []) as Row[]).filter((m) => m.role === 'assistant' && String(m.text ?? '').includes(words) && !String(m.text).includes('echo: recalled')).length
  }
  /** An op a session on the host calls, by its own gateway. */
  const callAs = async (sid: string, op: string, a: Row): Promise<Row> => {
    const r = await gatewayCall(h.c, sid, op, a) as Row
    expect(r.ok, `${op}: ${JSON.stringify(r).slice(0, 1500)}`).toBe(true)
    return r.result as Row
  }

  /** What the CLI of `sid` was started with, as the mock wrote it (`home`: hh the host's, mh the Mac's). */
  const launch = (home: 'hh' | 'mh', sid: string): { context: string; cwd: string } => JSON.parse(fs.readFileSync(path.join(h.c.base, home, '.claude', 'fixture-launches', `${sid}.json`), 'utf8'))
  const args = (home: 'hh' | 'mh', sid: string): string => fs.readFileSync(path.join(h.c.base, home, 'mock-cli-runs.log'), 'utf8').split('\n').filter((l) => l.includes(`"sid":"${sid}"`) && l.includes('"what":"start"')).join('\n')

  /** The files of the host's own dirs that hold the data folder's words, by grep's own listing. */
  const onHost = (): string[] => {
    try { return execFileSync('grep', ['-rlF', FOLDER_WORDS, ...['hh', 'hd', 'hr'].map((d) => path.join(h.c.base, d))], { encoding: 'utf8' }).split('\n').filter(Boolean) } catch (err) {
      if ((err as { status?: number }).status === 1) return []
      throw err
    }
  }
  const move = async (host: string, more: Row = {}) => h.c.mac('POST', `/api/v1/tasks/${main}/move`, { host, same_conversation: true, wait_ms: 25_000, ...more })
  /** `switchId`: the move just asked. It is answered before its record is written, so an earlier move's end can still stand there. */
  const moved = async (from: string, switchId?: string): Promise<string> => {
    const sid = await waitFor(async () => {
      const s = await taskSessions()
      if (switchId && s.engineSwitch?.id !== switchId) return null
      if (s.engineSwitch?.state === 'failed') return `failed: ${s.engineSwitch.error}`
      return s.engineSwitch?.state === 'done' && s.activeSessionId !== from ? String(s.activeSessionId) : null
    }, 300_000, 'the move to end').catch(steps.fail) as string
    expect(sid, steps.say('the move')).not.toMatch(/^failed/)
    sids.push(sid)
    return sid
  }
  const nodePlace = async () => { const r = (await h.c.mac('GET', `/api/tasks/${main}`)).json; return (r.task ?? r).node_place }
  const folderStands = () => {
    expect(fs.readFileSync(path.join(h.c.macData, 'garden', 'plan.md'), 'utf8')).toBe(`${FOLDER_WORDS}, changed\n`)
    expect(fs.readFileSync(path.join(h.c.macData, 'garden', 'new.md'), 'utf8')).toBe(`${FOLDER_WORDS}, new\n`)
    // Whether git still calls them uncommitted is not the move's doing: Walnut saves its data folder every 30 s (git-sync.ts).
    expect(git('stash', 'list').trim(), 'the move stashed nothing').toBe('')
    expect(git('for-each-ref', '--format=%(refname)', 'refs/heads').trim().split('\n'), 'the move made no branch').toHaveLength(1)
  }

  beforeAll(async () => {
    h = await startHostJudgeCluster({
      macExperiments: ['threads', 'task_threads'],
      linkProxy: true,
      // A move back to the Mac continues the conversation only on a CLI version the Mac read itself.
      macEnv: { WALNUT_LOCAL_CLAUDE_PROBE: '1' },
    })
    process.stdout.write(`main-move-e2e: cluster at ${h.c.base}\n`)
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host\'s session channel')
    await waitFor(async () => (await h.mac(`/daemon-link?host=${HOST_KEY}`)).connected === true, 120_000, 'the Mac\'s daemon link to the host')
    token = await h.c.pairDevice('marina-phone')
    // The data folder as a person's is: a repository, with a committed file and work nobody committed.
    fs.mkdirSync(path.join(h.c.macData, 'garden'), { recursive: true })
    fs.writeFileSync(path.join(h.c.macData, 'garden', 'plan.md'), `${FOLDER_WORDS}\n`)
    git('init', '-q')
    git('add', 'garden/plan.md')
    git('commit', '-qm', 'garden')
    fs.writeFileSync(path.join(h.c.macData, 'garden', 'plan.md'), `${FOLDER_WORDS}, changed\n`)
    fs.writeFileSync(path.join(h.c.macData, 'garden', 'new.md'), `${FOLDER_WORDS}, new\n`)
  }, 900_000)
  afterEach(({ task }) => { if (h && task.result?.state === 'fail') process.stdout.write(`main-move-e2e: logs at ${writeClusterLogs(h.c, 'main-move')}\n`) })
  afterAll(async () => { await h?.stop() }, 120_000)

  it('M1: moves to the host in the same conversation, as itself, with nothing of the data folder', async () => {
    main = String((await h.c.mac('POST', '/api/v1/org/main')).json.task.id)
    const st = await h.c.mac('POST', `/api/v1/tasks/${main}/start`, { mode: 'bypass', message: 'FIRST turn' })
    expect(st.status, JSON.stringify(st.json)).toBe(202)
    const first = String(st.json.sessionId)
    sids.push(first)
    await answered(first, 'FIRST turn')
    expect(launch('mh', first).cwd).toBe(fs.realpathSync(h.c.macData))
    for (const n of [1, 2, 3]) {
      await steps.send(first, `LONG${n} ${LONG}`)
      await answered(first, `LONG${n}`)
    }
    const fire = path.join(h.c.base, 'main-fire')
    const check = path.join(h.c.base, 'main-check.sh')
    fs.writeFileSync(check, `[ -f ${fire} ] && echo '{"fire":true,"items":[{"id":"e1"}]}' || echo '{"fire":false}'\n`, { mode: 0o755 })
    const armed = await h.c.mac('POST', '/api/v1/routines/trigger', { run: `sh ${check}`, every: '10s', prompt: TRIGGER_WORDS, name: 'Garden watch', description: 'Checks the garden every 10 seconds; on a new plant Main looks at it.' }, { 'x-walnut-caller-sid': first })
    expect(armed.status, JSON.stringify(armed.json)).toBeLessThan(300)
    // A turn runs; the move waits for it, and what comes meanwhile is held for the new session.
    const gate = path.join(h.c.base, 'main-gate')
    await steps.send(first, `please hold until ${gate}`)
    await waitFor(async () => (await steps.macRow(first))?.process_status === 'running', 60_000, 'the held turn to run').catch(steps.fail)
    const asked = await move(HOST_KEY, { wait_ms: 0 })
    expect(asked.status, JSON.stringify(asked.json)).toBe(202)
    await steps.send(first, 'SENT mid move')
    fs.writeFileSync(fire, '')
    await sleep(25_000)
    fs.writeFileSync(gate, 'go')

    const there = await moved(first)
    for (const words of ['SENT mid move', TRIGGER_WORDS]) await waitFor(async () => ((await replies(there, words)) > 0 ? true : null), 180_000, `the answer to ${words}`).catch(steps.fail)
    const has = await recalled(there)
    process.stdout.write(`main-move-e2e: M1 the session on the host has ${JSON.stringify(has)}; runs in ${launch('hh', there).cwd}; ${args('hh', there).slice(0, 900)}\n`)
    const of = (words: string) => has.filter((r) => r.startsWith(words)).length
    expect(has[0], 'the oldest turn is in the conversation it goes on in').toBe('FIRST turn')
    for (const words of ['LONG1', 'LONG2', 'LONG3']) expect(of(words), words).toBe(1)
    // Once in the conversation, whichever session took it: one the old session answered before it stopped is in the copy.
    for (const words of ['SENT mid move', TRIGGER_WORDS]) expect(await replies(there, words), `${words}: answered once`).toBe(1)

    expect(launch('hh', there).cwd).toContain(`/tasks/${main}`)
    expect(launch('hh', there).context).toContain('read them with memory_read and change them with memory_write')
    expect(args('hh', there)).toContain('--fork-session')
    expect(args('hh', there)).toContain('--mcp-config')
    expect((await steps.macRow(there))?.host).toBe(HOST_KEY)
    expect(onHost(), 'no file of the data folder on the host').toEqual([])
    folderStands()
    expect(await nodePlace()).toMatchObject({ host: HOST_KEY })
  }, 900_000)

  it('M2: from the host it decides a worker\'s question, and a lead there its own worker\'s', async () => {
    const cwd = fs.realpathSync(path.join(h.c.base, 'hh', 'work'))
    const start = async (id: string, message: string): Promise<string> => {
      const st = await h.c.mac('POST', `/api/v1/tasks/${id}/start`, { host: HOST_KEY, cwd, mode: 'bypass', message })
      expect(st.status, JSON.stringify(st.json)).toBe(202)
      await answered(String(st.json.sessionId), message)
      return String(st.json.sessionId)
    }
    /** A worker on the host that asks the user to pick a caterer. */
    const asking = async (title: string): Promise<{ id: string; sid: string }> => {
      const id = String((await h.c.mac('POST', '/api/tasks', { title, project: 'Acme' })).json.task.id)
      const sid = await start(id, `hello ${title}`)
      // The turn's own end writes the report too: asked again until the question stands.
      await waitFor(async () => {
        const said = await h.c.mac('PUT', `/api/v1/tasks/${id}/report`, { state: 'needs', ask: 'Which caterer?', ask_kind: 'single', ask_options: ['Larch', 'Oak'], user_kind: 'user_own', user_kind_why: 'It is their own party' }, { 'x-walnut-caller-sid': sid })
        expect(said.status, JSON.stringify(said.json)).toBeLessThan(300)
        await new Promise((r) => { setTimeout(r, 1_500) })
        const t = (await h.c.mac('GET', `/api/tasks/${id}`)).json
        return (t.task ?? t).user_status?.state === 'needs' ? true : null
      }, 60_000, 'the question to stand')
      return { id, sid }
    }
    // A project with open work has a VP, made the first time it is reached by the project's name.
    expect((await h.c.mac('POST', '/api/tasks', { title: 'Book the hall', project: 'Acme' })).status).toBeLessThan(300)
    const contact = await h.c.mac('POST', '/api/v1/org/contact', { to: 'Acme' })
    expect(contact.status, JSON.stringify(contact.json)).toBe(200)
    const lead = String(contact.json.task.taskId ?? contact.json.task.id)
    const leadSid = await start(lead, 'hello lead')
    for (const [who, sid] of [['Main', sids.at(-1)!], ['the lead', leadSid]] as const) {
      const w = await asking(`Caterer for ${who}`)
      const r = await callAs(sid, 'task_send', { to: w.id, title: 'Take Larch', text: `Take Larch, says ${who}.`, answers_ask: true, expect_reply: false })
      process.stdout.write(`main-move-e2e: M2 ${who} decided a worker's question from the host: ${JSON.stringify({ delivery: r.delivery, outcome: r.outcome }).slice(0, 300)}\n`)
      await waitFor(async () => ((await replies(w.sid, `Take Larch, says ${who}.`)) > 0 ? true : null), 120_000, 'the worker to read the decision').catch(steps.fail)
      const t = (await h.c.mac('GET', `/api/tasks/${w.id}`)).json
      expect((t.task ?? t).user_status?.state).not.toBe('needs')
    }
  }, 900_000)

  it('M2: the Mac asleep, it answers there and keeps its threads', async () => {
    const there = sids.at(-1)!
    const call = (op: string, a: Row) => callAs(there, op, a)
    const thread = String((await call('thread_create', { request: { title: 'Pick the hall' }, title: 'Which hall', text: 'The north hall?', from: 'node', state: 'wip' })).thread?.id)
    const copy = path.join(h.c.replicaData, 'cache', 'replica', 'threads', main, 'node.json')
    await waitFor(() => (fs.existsSync(copy) && fs.readFileSync(copy, 'utf8').includes(thread) ? true : null), 180_000, 'the host\'s copy to hold the thread').catch(steps.fail)
    const slept = h.c.sleepMac()
    try {
      await h.c.waitAway(token)
      const quiet = slept.after + WINDOWS.quietMs + 1_000
      if (Date.now() < quiet) await sleep(quiet - Date.now())
      const sent = await h.c.replica('POST', `/api/v1/sessions/${there}/messages`, { token, body: { text: 'ROUND away' } })
      expect(sent.status, sent.text).toBeLessThan(300)
      await waitFor(() => (turnsWith(h.c, there, 'ROUND away') === 1 ? true : null), 120_000, 'the answer while the Mac sleeps')
      expect(JSON.stringify(await call('thread_list', {}))).toContain(thread)
      expect(await call('thread_update', { id: thread, reply: 'The north hall is free.', tldr: 'North hall', state: 'done' })).toMatchObject({ held: true })
      expect(JSON.stringify(await call('thread_get', { id: thread }))).toContain('The north hall is free.')
      process.stdout.write('main-move-e2e: M2 answered, listed, wrote and read back a thread with the Mac asleep\n')
    } finally { if (h.c.asleep()) h.c.wakeMac() }
    await h.c.waitBack(token)
    await answered(there, 'ROUND away')
    await waitFor(async () => (JSON.stringify((await h.c.mac('GET', `/api/v1/tasks/${main}/threads`)).json).includes('The north hall is free.') ? true : null), 180_000, 'the Mac to hold the thread\'s reply').catch(steps.fail)
  }, 900_000)

  it('M2: started again on the host, it is still itself', async () => {
    const there = sids.at(-1)!
    await steps.stop(there)
    fs.rmSync(path.join(h.c.base, 'hh', '.claude', 'fixture-launches', `${there}.json`))
    await steps.send(there, 'ROUND resumed')
    await answered(there, 'ROUND resumed')
    const again = launch('hh', there)
    process.stdout.write(`main-move-e2e: M2 started again on the host in ${again.cwd}, its words name ${again.context.includes('read them with memory_read') ? 'the memory tools' : 'files of this machine'}\n`)
    expect(again.context).toContain('read them with memory_read and change them with memory_write')
    expect(again.context).not.toContain('The live files under your working directory')
    expect(args('hh', there).split('\n').at(-1)).toContain('--mcp-config')
  }, 600_000)

  it('M3: moves back to the data folder with every turn', async () => {
    const there = sids.at(-1)!
    const r = await move('local', { wait_ms: 0 })
    expect(r.status, JSON.stringify(r.json)).toBeLessThan(300)
    // Said while the sessions change over: taken and answered once, or refused to its sender, never lost.
    const mid = await h.c.mac('POST', `/api/v1/sessions/${there}/messages`, { text: 'SENT in the switch' })
    process.stdout.write(`main-move-e2e: M3 a message in the change-over was answered ${mid.status} ${JSON.stringify(mid.json).slice(0, 300)}\n`)
    const back = await moved(there)
    if (mid.status < 300) await waitFor(async () => ((await replies(back, 'SENT in the switch')) > 0 ? true : null), 120_000, 'the message of the change-over to be answered').catch(steps.fail)
    await steps.send(back, 'ROUND home')
    await answered(back, 'ROUND home')
    const has = await recalled(back)
    process.stdout.write(`main-move-e2e: M3 the session back on the Mac has ${JSON.stringify(has)}; runs in ${launch('mh', back).cwd}\n`)
    expect(has[0]).toBe('FIRST turn')
    for (const words of ['LONG1', 'LONG2', 'LONG3', 'ROUND away', 'ROUND resumed', 'ROUND home']) expect(has.filter((x) => x.startsWith(words)).length, words).toBe(1)
    for (const words of ['SENT mid move', TRIGGER_WORDS]) expect(await replies(back, words), words).toBe(1)
    expect(await replies(back, 'SENT in the switch')).toBe(mid.status < 300 ? 1 : 0)
    expect(launch('mh', back).cwd).toBe(fs.realpathSync(h.c.macData))
    expect(launch('mh', back).context).toContain('The live files under your working directory')
    expect(args('mh', back)).toContain('--fork-session')
    folderStands()
    expect(onHost()).toEqual([])
    // Each session of the task still opens, from the console's own read.
    for (const [sid, words] of [[sids[0]!, 'FIRST turn'], [there, 'ROUND away'], [back, 'ROUND home']] as const) expect(await history(sid), sid).toContain(`echo: ${words}`)
    expect(await nodePlace()).toMatchObject({ host: '__local__' })
  }, 900_000)

  it('M4: a move that cannot continue the conversation is refused, and nothing stopped', async () => {
    const now = await active()
    const r = await move(HOST_KEY, { engine: 'codex' })
    expect(r.status, JSON.stringify(r.json)).toBeGreaterThanOrEqual(400)
    expect(await active()).toBe(now)
    await steps.send(now, 'ROUND still here')
    await answered(now, 'ROUND still here')
  }, 300_000)
  it('M5: the link cut as the new session starts: the old one goes on by itself, the host ends the other, and the move can be asked again', async () => {
    const old = await active()
    // The new session alone: it forks the old one. The host's program makes other short runs of its own.
    const forked = (): string | null => {
      const line = fs.readFileSync(path.join(h.c.base, 'hh', 'mock-cli-runs.log'), 'utf8').split('\n').find((l) => l.includes('"what":"start"') && l.includes('--fork-session') && l.includes(old))
      return /"sid":"([^"]+)"/.exec(line ?? '')?.[1] ?? null
    }
    // Far, still alive: the host's answers arrive 1.5 s late, so the link can be cut between the start and its answer.
    h.c.slowLink({ delayMs: 1_500, bytesPerSec: 50 * 1024 * 1024, latencyOnly: true })
    let lost = ''
    let cutAt = 0
    try {
      const r = await move(HOST_KEY, { wait_ms: 0 })
      expect(r.status, JSON.stringify(r.json)).toBeLessThan(300)
      lost = await waitFor(forked, 300_000, 'the host to start the new session', 10).catch(steps.fail) as string
      h.c.cutLink()
      cutAt = Date.now()
      const mid = await h.c.mac('POST', `/api/v1/sessions/${old}/messages`, { text: 'SENT while cut' })
      expect(mid.status, JSON.stringify(mid.json)).toBeLessThan(300)
      const sw = await waitFor(async () => { const s = (await taskSessions()).engineSwitch; return s?.state === 'failed' || s?.state === 'done' ? s : null }, 900_000, 'the move to end').catch(steps.fail) as Row
      process.stdout.write(`main-move-e2e: M5 ended ${sw.state} ${Date.now() - cutAt} ms after the cut: ${String(sw.error).slice(0, 700)}\n`)
      expect(sw.state).toBe('failed')
      // The cut met a move that had stopped the old session, never one still looking for the host.
      expect(sw.old_stopped, JSON.stringify(sw)).toBe(true)
      expect(await active()).toBe(old)
      // Still with the host away: the old conversation answers what waited and what comes, with every turn before.
      await answered(old, 'SENT while cut')
      await steps.send(old, 'ROUND after the cut')
      await answered(old, 'ROUND after the cut')
      process.stdout.write(`main-move-e2e: M5 the old session answered ${Date.now() - cutAt} ms after the cut\n`)
      const has = await recalled(old)
      for (const words of ['FIRST turn', 'LONG1', 'ROUND away', 'ROUND home', 'SENT while cut', 'ROUND after the cut']) expect(has.filter((x) => x.startsWith(words)).length, words).toBe(1)
    } finally { h.c.mendLink() }
    // The host is back: the session nobody took is ended there, never a second Main.
    const pid = Number(/"pid":(\d+)/.exec(args('hh', lost))![1])
    await waitFor(() => { try { process.kill(pid, 0); return null } catch { return true } }, 300_000, 'the host to end the session that was never confirmed').catch(steps.fail)
    process.stdout.write(`main-move-e2e: M5 the host ended the other session ${Date.now() - cutAt} ms after the cut\n`)
    await waitFor(async () => { const s = await h.mac(`/side?host=${HOST_KEY}`); return s.active && s.linked && s.judges }, 120_000, 'the Mac to link the host again')
    const again = await move(HOST_KEY, { wait_ms: 0 })
    expect(again.status, JSON.stringify(again.json)).toBeLessThan(300)
    const there = await moved(old, String(again.json.switchId))
    const has = await recalled(there)
    for (const words of ['FIRST turn', 'LONG1', 'ROUND away', 'ROUND home', 'SENT while cut', 'ROUND after the cut']) expect(has.filter((x) => x.startsWith(words)).length, words).toBe(1)
    expect((await steps.macRow(there))?.host).toBe(HOST_KEY)
  }, 2_400_000)
})
