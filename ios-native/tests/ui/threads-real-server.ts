/**
 * The server half of ThreadsRealServerUITests (ios-native/WalnutUITests/ThreadsRealServerUITests.swift).
 *
 * A real Walnut server in a throwaway home, with the mock session daemon and the mock Claude CLI, behind
 * a proxy that records what the phone sends on a thread and can hold its Acknowledge on the way. The
 * agent's turns are real turns: his message goes through the phone's send route, the CLI is handed what
 * the server gives it, and says the reply written for that turn (tests/providers/mock-claude-scripted.mjs).
 *
 *   ./node_modules/.bin/tsx ios-native/tests/ui/threads-real-server.ts <proxyPort> <outDir>
 *
 * Nothing here reaches a real Walnut: HOME, the data dir and the daemon dir are temp dirs, port 3456 is
 * refused, and the process ends when its parent goes away or after THREADS_UI_MAX_MIN minutes (default 40).
 *
 * Control plane, under /__uitest/:
 *   GET  config             {token}
 *   POST start?case=NAME    a new task for that case, with its thread: {task, session, thread}
 *   POST step?task=&name=   one thing the agent does (STEPS), answered once the server has it: as `state`
 *   GET  state?task=        {card, facts, sends, notes}: the thread as the phone's list reads it, what of it
 *                           waits, is unread and carries an emoji, what the phone sent on it, and Walnut's
 *                           notes the CLI was handed
 *   POST hold?on=1|0        while on, his Acknowledge waits in the proxy; off lets it through
 */
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

const [portArg, outArg] = process.argv.slice(2)
const PROXY_PORT = Number(portArg)
if (!Number.isInteger(PROXY_PORT) || PROXY_PORT < 1024 || PROXY_PORT > 65535 || PROXY_PORT === 3456 || !outArg) {
  console.error('usage: threads-real-server.ts <proxyPort: 1024-65535, never 3456> <outDir>')
  process.exit(2)
}
const OUT = path.resolve(outArg)
fs.mkdirSync(OUT, { recursive: true })

// The throwaway home, set BEFORE any server module is imported (send-once-server.ts says why).
// Run from a Walnut session, its environment names the real server and daemon: none of that is kept.
for (const k of Object.keys(process.env)) if (/^(OPEN_)?WALNUT_/.test(k)) delete process.env[k]
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-threads-ui-'))
process.env.OPEN_WALNUT_HOME = tmpBase
process.env.WALNUT_DAEMON_DIR = path.join(tmpBase, 'daemon')
process.env.WALNUT_SPAWN_JOURNAL = path.join(tmpBase, 'spawn-journal.jsonl')
process.env.WALNUT_STREAMS_DIR = path.join(tmpBase, 'daemon-streams')
process.env.WALNUT_DISABLE_SEARCH = '1'
process.env.WALNUT_DISABLE_BACKGROUND_AI = '1'
process.env.WALNUT_LOCAL_CLAUDE_PROBE = '0'
process.env.HOME = tmpBase
process.env.USERPROFILE = tmpBase
// Each message of his is filed by itself, however close to the one before.
process.env.WALNUT_THREAD_JOIN_SECS = '0'
const projects = path.join(tmpBase, '.claude', 'projects')
const scripts = path.join(tmpBase, 'cli-script')
const workDir = path.join(tmpBase, 'garden')
for (const d of [projects, scripts, workDir]) fs.mkdirSync(d, { recursive: true })
process.env.MOCK_CLAUDE_TRANSCRIPT_DIR = projects
process.env.MOCK_CLAUDE_SCRIPT_DIR = scripts
process.env.MOCK_CLAUDE_STATUS_LINES = 'FOR_USER_STATE: waiting\nFOR_USER_WAITING_ON: outside: the garden shop\nFOR_USER_NOW: Looking after the garden.'
process.argv.push('--_ephemeral-child')

const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..')
const MOCK_CLI = path.join(repo, 'tests/providers/mock-claude.mjs')

const { createMockDaemon } = await import('../../../tests/helpers/mock-daemon.js')
const { LIVE_THREADS_FLAGS } = await import('../../../tests/helpers/live-threads-flags.js')
const { sessionRunner } = await import('../../../src/providers/claude-code-session.js')
const { startServer, stopServer, armGracefulSignalExit } = await import('../../../src/web/server.js')
const { createDevice } = await import('../../../src/core/device-auth.js')
const { requestResponseNow } = await import('../../../src/core/org/request-response-switch.js')
const { isDecisionAck } = await import('../../../src/core/org/decision-ack.js')

const daemon = await createMockDaemon()
sessionRunner.setCliCommand(MOCK_CLI)
sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
const api = await startServer({ port: 0, dev: true })
const address = api.address()
const API_PORT = typeof address === 'object' && address ? address.port : 0
if (!API_PORT) throw new Error('the server did not report its port')

type Raw = Record<string, any>
const log = path.join(OUT, 'threads-real-server.jsonl')
const note = (o: Raw): void => { fs.appendFileSync(log, JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n') }

const token = (await createDevice('threads-ui-phone')).token
/** `sid`: the agent's session calls; without one it is his phone. */
async function call(method: string, p: string, body?: unknown, sid?: string): Promise<Raw> {
  const res = await fetch(`http://127.0.0.1:${API_PORT}${p}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : { Authorization: `Bearer ${token}`, 'User-Agent': 'Walnut/412 CFNetwork/3826.500 Darwin/24.4.0' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${text.slice(0, 600)}`)
  return JSON.parse(text) as Raw
}
/** `read`'s first answer that is something, asked again until `what` came true. */
async function until<T>(what: string, read: () => Promise<T | undefined | false | null> | T | undefined | false | null, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const got = await read()
    if (got) return got
    if (Date.now() > end) throw new Error(`not within ${ms / 1000} s: ${what}`)
    await new Promise((r) => setTimeout(r, 150))
  }
}

await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, message_reactions: true, threads_light_card: true } })
await until('Threads are on', () => requestResponseNow())

interface Walk { case: string; task: string; session: string; thread: string; sends: Send[]; replies: number }
/** What the phone sent on a thread, and what the server said. */
interface Send { text: string; acknowledges: boolean; ask: string | null; pick: string | null; saw: string | null; held: boolean; status: number | null; code: string | null }
const walks = new Map<string, Walk>()

const cardOf = async (w: Walk): Promise<Raw> => {
  for (const which of ['open=1&answer_max=200', 'closed=1&limit=30&answer_max=120']) {
    const t = ((await call('GET', `/api/v1/tasks/${w.task}/threads?${which}`)).threads as Raw[]).find((x) => x.id === w.thread)
    if (t) return t
  }
  throw new Error(`thread ${w.thread} is in no list`)
}
const heard = (w: Walk): Array<{ message: string; said: string }> => {
  const f = path.join(scripts, w.session, 'heard.jsonl')
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []
}
/** What the server's own words (`status5`) say of the card. */
function factsOf(t: Raw): Raw {
  const messages = [t.opener, ...(t.messages ?? [])].filter(Boolean) as Raw[]
  const replies = messages.flatMap((m) => (m.replies ?? []).map((r: Raw) => ({ ...r, req: m.req })))
  const word = (r: Raw): string | undefined => t.status5?.messages?.[r.id]
  return {
    state: t.state, closed: !!t.closed, ask: t.ask ?? null, askId: t.askId ?? null, options: (t.options ?? []).map((o: Raw) => o.label ?? o),
    waiting: replies.filter((r) => word(r) === 'decide').map((r) => ({ ask: r.ask ?? null, askId: r.askId ?? null, req: r.req ?? null, text: r.text, options: r.options ?? [] })),
    unread: replies.filter((r) => word(r) === 'read').map((r) => r.text),
    replies: replies.map((r) => ({ name: r.name, req: r.req, kind: r.kind, text: r.text, ask: r.ask ?? null, askId: r.askId ?? null, says: word(r) ?? null, replaces: r.replaces ?? null, acted: r.acted ?? null })),
    his: messages.filter((m) => m !== t.opener).map((m) => ({ text: m.text, req: m.req ?? null, reactions: (m.reactions ?? []).map((x: Raw) => x.emoji), owed: (t.status5?.unanswered ?? []).includes(m.id) })),
  }
}
const stateOf = async (w: Walk): Promise<Raw> => {
  const card = await cardOf(w)
  const notes = heard(w).flatMap((h) => h.message.match(/<walnut-message\b[\s\S]*?<\/walnut-message>/g) ?? []).filter((n) => !n.includes('outcome="task-routing-policy"'))
  return { task: w.task, thread: w.thread, card, facts: factsOf(card), sends: w.sends, notes }
}

/** The CLI says `say` for the turn whose message holds `when`. `gate`: that turn runs until it is opened. */
function willSay(w: Walk, when: string, say: string, gate?: string): void {
  w.replies += 1
  const f = path.join(scripts, w.session, `${w.replies}.json`)
  fs.writeFileSync(`${f}.part`, JSON.stringify({ when, say: say.replaceAll('{thread}', () => w.thread), ...(gate ? { gate } : {}) }))
  fs.renameSync(`${f}.part`, f)
}
/** He writes on the card, by the phone's own two calls (OrgThreadsStore.followUp). */
async function hisWords(w: Walk, text: string): Promise<void> {
  const messageId = `qm-mobile-${randomUUID()}`
  await call('PUT', `/api/v1/tasks/${w.task}/threads/${w.thread}/follow-ups/${messageId}`, {})
  await call('POST', `/api/v1/sessions/${w.session}/messages`, { text, messageId, threadId: w.thread })
}
/** Another task's session writes to this one, which starts a turn none of his words did. */
let mate: Promise<Walk> | null = null
async function teammateSays(w: Walk, text: string): Promise<void> {
  // Said while a turn of his own words still runs it would be part of that turn, which has its reply already.
  await until('the session is at rest', async () => {
    const said = heard(w).map((h) => h.message)
    return w.sends.every((s) => s.status !== 202 || said.some((m) => m.includes(s.text))) && (await call('GET', `/api/v1/sessions/${w.session}`)).session?.process_status !== 'running'
  }, 60_000)
  mate ??= start('mate')
  await call('POST', `/api/v1/sessions/${w.session}/messages`, { text }, (await mate).session)
}
const facts = async (w: Walk): Promise<Raw> => factsOf(await cardOf(w))
/** The agent's thread_update. */
const updates = (w: Walk, patch: Raw) => call('PATCH', `/api/v1/tasks/${w.task}/threads/${w.thread}`, patch, w.session)
const line = (rest: string): string => `<walnut-card thread="{thread}" ${rest}/>`
const OWN = 'kind="user_own" why="It is his garden, and he asked to choose."'

/** Each case: its task, its thread, and what the agent does in it. Invented gardens only. */
const CASES: Record<string, { task: string; title: string; opens: string }> = {
  options: { task: 'Plan the herb bed', title: 'Herbs for the shady corner', opens: 'I am looking at what grows in the shade.' },
  correction: { task: 'Water the vegetable beds', title: 'How often to water', opens: 'I am reading up on the beds.' },
  acknowledge: { task: 'Lay the garden path', title: 'What the path is made of', opens: 'I am pricing the path.' },
  two: { task: 'Plant the front bed', title: 'What goes in the front bed', opens: 'I am measuring the front bed.' },
  emoji: { task: 'Tie up the beans', title: 'Twine for the beans', opens: 'I am counting the poles.' },
  /** The teammate whose words start a turn in the others. */
  mate: { task: 'Order for the garden', title: 'What is on order', opens: 'I am keeping the list of orders.' },
}
const HERBS = 'Mint or parsley for the shady corner?', PATH = 'Gravel or brick for the path?', NEW_PATH = 'Should the path be loose stones or laid bricks?', LAST_PATH = 'Which goes on the path, pebbles or tiles?'
const WRONG = 'Water the tomatoes once a week.', RIGHT = 'Water the tomatoes every two days in dry weather, not once a week.'
const MULCH = 'Bark or straw over the soil?', EDGE = 'Slate or timber round the edge?', BULBS = 'Tulips or irises at the back?'
const THUMB = '\u{1F44D}'
/** The same question in other words, under its id (`decision: "same"`; without it the card asks another question). */
const rewords = (w: Walk, ask: string, words: string, options: string[]) =>
  updates(w, { state: 'needs', decision: 'same', ask, reply: words, options: options.map((label, i) => ({ label, ...(i ? {} : { recommended: true }) })), user_kind: 'user_own', user_kind_why: 'It is his garden, and he asked to choose.' })

/** A later turn, on a teammate's word, asks one thing more in the Request going on; those that wait go on waiting. */
async function asksToo(w: Walk, when: string, words: string, ask: string, options: string): Promise<void> {
  const had = (await facts(w)).waiting.length
  willSay(w, when, `${words}\n\n${line(`state="wip" needs="you" ask="${ask}" options="${options}" ${OWN}`)}`)
  await teammateSays(w, `News of the ${when}.`)
  await until(`"${ask}" waits beside the others`, async () => (await facts(w)).waiting.length === had + 1)
}

const STEPS: Record<string, (w: Walk) => Promise<unknown>> = {
  /** The turn ends on a decision whose choices are typed wrong: the question goes up without them. */
  'asks-without-options': async (w) => {
    willSay(w, 'shady corner', `Mint likes the shade and spreads fast. Parsley stays small and wants some sun.\n\n${line(`state="wip" needs="you" ask="${HERBS}" optons="Mint; Parsley" ${OWN}`)}`)
    await hisWords(w, 'Which herb goes in the shady corner?')
    await until('the question is on the card', async () => (await facts(w)).ask === HERBS)
  },
  /** Walnut's note on the missing part goes with the session's next message (org/reply-card-told.ts): that turn gives the choices alone, by the call the note names. */
  'gives-the-options': async (w) => {
    willSay(w, 'was read without this part', '<walnut-turn status="agent-ack"/>', path.join(scripts, w.session, 'options'))
    await teammateSays(w, 'The bed by the shed is dug over.')
    await until('the CLI holds the note that asks for the part', () => heard(w).some((h) => h.message.includes('was read without this part')))
    await updates(w, { options: [{ label: 'Mint', recommended: true }, { label: 'Parsley' }] })
    fs.writeFileSync(path.join(scripts, w.session, 'options-done'), '')
    await until('the choices are on the card', async () => (await facts(w)).options.length === 2)
  },
  'answers-wrong': async (w) => {
    willSay(w, 'water the tomatoes', `${WRONG}\n\n${line('state="done"')}`)
    await hisWords(w, 'How often do I water the tomatoes?')
    await until('the wrong answer is unread', async () => (await facts(w)).unread.includes(WRONG))
  },
  /** A later turn, on a teammate's word and none of his, corrects it. */
  corrects: async (w) => {
    const { req } = (await facts(w)).replies.find((r: Raw) => r.text === WRONG)
    willSay(w, 'seed packet', `${RIGHT}\n\n${line(`state="done" replaces="#${req}"`)}`)
    await teammateSays(w, 'The seed packet says every two days in dry weather.')
    await until('the right answer is on the card', async () => (await facts(w)).replies.some((r: Raw) => r.text === RIGHT))
  },
  asks: async (w) => {
    willSay(w, 'for the path', `Gravel drains well and is quick to lay. Brick lasts longer and costs twice as much.\n\n${line(`state="wip" needs="you" ask="${PATH}" options="Gravel; Brick" ${OWN}`)}`)
    await teammateSays(w, 'The stones for the path are due to be ordered.')
    await until('the question waits', async () => (await facts(w)).waiting.length === 1)
  },
  /** One Request, two questions that wait. */
  'asks-two': async (w) => {
    willSay(w, 'front bed', `Bark keeps the soil moist for two years. Straw is cheaper and lasts a summer.\n\n${line(`state="wip" needs="you" ask="${MULCH}" options="Bark; Straw" ${OWN}`)}`)
    await hisWords(w, 'What do you need from me for the front bed?')
    await until('the first question waits', async () => (await facts(w)).waiting.length === 1)
    await asksToo(w, 'edging', 'Slate lasts longest. Timber is easy to cut to length.', EDGE, 'Slate; Timber')
  },
  'asks-a-third': (w) => asksToo(w, 'bulbs', 'Tulips flower first. Irises come back every year.', BULBS, 'Tulips; Irises'),
  'asks-in-other-words': (w) => rewords(w, NEW_PATH, 'Loose stones let the rain through. Laid bricks stay level under a barrow.', ['Loose stones', 'Laid bricks']),
  'asks-in-words-again': (w) => rewords(w, LAST_PATH, 'Pebbles are the cheapest. Tiles need a flat bed under them.', ['Pebbles', 'Tiles']),
  /** He tells the agent something; its turn on that is held. */
  'he-tells': async (w) => {
    willSay(w, 'twine', `<walnut-card react="${THUMB}"/>`, path.join(scripts, w.session, 'react'))
    await hisWords(w, 'I bought the twine already, so there is none to order.')
    await until('the CLI took his words', () => heard(w).some((h) => h.message.includes('twine')))
  },
  /** That turn ends on the emoji alone. */
  reacts: async (w) => {
    fs.writeFileSync(path.join(scripts, w.session, 'react-done'), '')
    await until('the emoji is on his message', async () => (await facts(w)).his.some((m: Raw) => m.reactions.includes(THUMB)))
  },
}

async function start(name: string): Promise<Walk> {
  const c = CASES[name]
  if (!c) throw new Error(`no case ${name}`)
  const made = await call('POST', '/api/v1/tasks', { title: c.task, project: 'Garden' })
  const task = (made.task?.id ?? made.id) as string, session = randomUUID()
  fs.mkdirSync(path.join(scripts, session))
  const w: Walk = { case: name, task, session, thread: '', sends: [], replies: 0 }
  await call('PATCH', `/api/v1/tasks/${task}`, { threads_on: true, threads_only: true })
  willSay(w, '', 'I have the plan of the garden and start on it now.')
  await sessionRunner.startSession({ taskId: task, cwd: workDir, message: 'Please start on this.', project: 'Garden', preassignedSessionId: session })
  await until('the first turn is over', async () => heard(w).length > 0 && (await call('GET', `/api/v1/sessions/${session}`)).session?.process_status !== 'running')
  w.thread = (await call('POST', `/api/v1/tasks/${task}/threads/open`, { title: c.title, text: c.opens, from: 'node', state: 'working', description: `${c.title}: what stands and what is open.` }, session)).thread.id
  // He read the agent's first words on it, so only what the case adds is new to him.
  const t = await cardOf(w)
  const ack_replies = [t.opener, ...t.messages].filter(Boolean).flatMap((m: Raw) => (m.replies ?? []).filter((r: Raw) => !r.acted).map((r: Raw) => ({ req: m.req, name: r.name })))
  if (ack_replies.length) await call('PATCH', `/api/v1/tasks/${task}/threads/${w.thread}`, { ack_replies })
  walks.set(task, w)
  note({ start: name, task, session, thread: w.thread })
  return w
}

let hold: Promise<void> | null = null
let letGo: () => void = () => {}
function holdAcks(on: boolean): void {
  if (on && !hold) hold = new Promise((r) => { letGo = r })
  if (!on) { letGo(); hold = null }
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => resolve(Buffer.concat(chunks)))
  })
}
function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

async function control(req: http.IncomingMessage, res: http.ServerResponse, url: URL): Promise<void> {
  await readBody(req)
  const q = (k: string): string => url.searchParams.get(k) ?? ''
  const walk = (): Walk => { const w = walks.get(q('task')); if (!w) throw new Error(`no walk of task ${q('task')}`); return w }
  switch (url.pathname.slice('/__uitest/'.length)) {
    case 'config': return json(res, 200, { token })
    case 'start': { const w = await start(q('case')); return json(res, 200, { task: w.task, session: w.session, thread: w.thread }) }
    case 'step': {
      const w = walk(), step = STEPS[q('name')]
      if (!step) throw new Error(`no step ${q('name')}`)
      await step(w)
      const state = await stateOf(w)
      note({ step: q('name'), task: w.task, facts: state.facts })
      return json(res, 200, state)
    }
    case 'state': return json(res, 200, await stateOf(walk()))
    case 'hold': holdAcks(q('on') === '1'); return json(res, 200, { hold: !!hold })
    default: return json(res, 404, { error: 'unknown control' })
  }
}

function pass(req: http.IncomingMessage, res: http.ServerResponse, body?: Buffer, onAnswer?: (status: number, buf: Buffer) => void): void {
  const up = http.request({
    host: '127.0.0.1', port: API_PORT, method: req.method, path: req.url,
    headers: { ...req.headers, host: `127.0.0.1:${API_PORT}` },
  }, (upRes) => {
    res.writeHead(upRes.statusCode ?? 502, upRes.headers)
    if (onAnswer) {
      const chunks: Buffer[] = []
      upRes.on('data', (c: Buffer) => chunks.push(c))
      upRes.on('end', () => onAnswer(upRes.statusCode ?? 502, Buffer.concat(chunks)))
    }
    upRes.pipe(res)
  })
  up.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end() })
  res.on('close', () => up.destroy())
  if (body) up.end(body)
  else req.pipe(up)
}

const parsed = (buf: Buffer): Raw => { try { return JSON.parse(buf.toString('utf8')) as Raw } catch { return {} } }
const proxy = http.createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', 'http://proxy')
    if (url.pathname.startsWith('/__uitest/')) return control(req, res, url)
    const session = req.method === 'POST' ? /^\/api\/v1\/sessions\/([^/]+)\/messages$/.exec(url.pathname)?.[1] : undefined
    const w = session ? [...walks.values()].find((x) => x.session === session) : undefined
    if (!w) return pass(req, res)
    const body = await readBody(req), b = parsed(body)
    const send: Send = {
      text: String(b.text ?? ''), acknowledges: isDecisionAck(String(b.text ?? '')), ask: b.threadAsk ?? null, pick: b.threadPick ?? null,
      saw: b.threadSaw ?? null, held: false, status: null, code: null,
    }
    w.sends.push(send)
    if (send.acknowledges && hold) { send.held = true; note({ held: send }); await hold; send.held = false }
    pass(req, res, body, (status, buf) => {
      send.status = status
      send.code = parsed(buf).error?.code ?? null
      note({ send })
    })
  })().catch((err: unknown) => {
    note({ error: String(err), url: req.url })
    if (!res.headersSent) json(res, 500, { error: String(err) })
  })
})
await new Promise<void>((resolve, reject) => {
  proxy.once('error', reject)
  proxy.listen(PROXY_PORT, '127.0.0.1', () => resolve())
})

let stopping = false
async function shutdown(why: string): Promise<void> {
  if (stopping) return
  stopping = true
  note({ shutdown: why })
  holdAcks(false)
  proxy.close()
  const teardown = (async () => {
    sessionRunner.setTestDaemonUrl(undefined)
    await stopServer()
    await daemon.stop().catch(() => {})
    const { localDaemon } = await import('../../../src/providers/local-daemon.js')
    await localDaemon.stopIfIsolated()
  })()
  await Promise.race([teardown.catch(() => {}), new Promise((r) => setTimeout(r, 10_000))])
  // What each session's CLI was handed and said, for a run that failed.
  try { fs.cpSync(scripts, path.join(OUT, 'cli'), { recursive: true }) } catch { /* best effort */ }
  fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 3 })
  process.exit(0)
}
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('exit', () => {
  try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 3 }) } catch { /* best effort */ }
})
armGracefulSignalExit()
const parent = process.ppid
const maxMs = Number(process.env.THREADS_UI_MAX_MIN ?? 40) * 60_000
const startedAt = Date.now()
setInterval(() => {
  let parentAlive = process.ppid === parent
  try { process.kill(parent, 0) } catch { parentAlive = false }
  if (!parentAlive) void shutdown('parent gone')
  else if (Date.now() - startedAt > maxMs) void shutdown('lifetime')
}, 2_000).unref()

fs.writeFileSync(path.join(OUT, 'ready.json'), JSON.stringify({ server: `http://127.0.0.1:${PROXY_PORT}`, token }))
note({ ready: true, proxyPort: PROXY_PORT, apiPort: API_PORT, home: tmpBase })
console.log(`Threads UI harness ready on http://127.0.0.1:${PROXY_PORT}`)
