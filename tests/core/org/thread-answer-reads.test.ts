/**
 * How many older pages of a chat the answer reader reads (src/core/org/thread-answers.ts), counted
 * on a fake transcript with the page rules of session-projection.ts (a page of 200 rows, stretched
 * back to `since` within 600, `truncated`, `sinceReached`), across passes and restarts (module state
 * reset, the cache file kept).
 *
 * 2026-12-10, the Mac's memory sample: in a server's first 10 minutes after a deploy, 158 older
 * pages were read by this reader. The cause counted here: the give-up count of a message lived in
 * the process only, so every restart gave each waiting message six fresh deep reads of its chat.
 * Each read still reads the page before the one that reached `since` (the start of the turn its
 * first rows belong to, turnOpensCards): that page is kept, on purpose.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// One home for every process of the file: a restart re-runs this factory, and the cache file must stay.
vi.mock('../../../src/constants.js', async () => {
  const g = globalThis as { __threadAnswerReadsHome?: Record<string, unknown> }
  g.__threadAnswerReadsHome ??= (await import('../../helpers/mock-constants.js')).createMockConstants('thread-answer-reads')
  return g.__threadAnswerReadsHome
})

type Row = { role: 'user' | 'assistant'; text: string; timestamp: string; msgId: string; sentBy?: 'person'; kind?: 'tool'; cliError?: boolean }
type Msg = { id: string; at: string; text: string; via: 'chat' | 'letter'; sid: string; letter?: string; answer?: { text: string; at: string; from?: string }; answerOff?: { at: string; by: string; replyAt: string; sig: string } }
type Turn = { from: 'agent' | 'human'; text: string; at: number }

const fake = vi.hoisted(() => ({
  rows: [] as Row[],
  msgs: [] as Msg[],
  /** The inbox's letters by id: only their threads. */
  letters: {} as Record<string, { id: string; thread: Turn[] }>,
  /** Every older page asked for: its `before`, its `since`, and the rows it gave. */
  olderPages: [] as Array<{ sid: string; before: string; since?: string; rows: Row[] }>,
  tailReads: 0,
  /** The node's session: `running` while it works on a turn. */
  status: 'idle' as 'idle' | 'running',
  /** Older sessions whose chat holds no row and runs no turn (a message filed to one reads in the node's chat). */
  restingEmpty: new Set<string>(),
  /** Older sessions whose chat holds no row but whose status says a turn runs (an old turn still going, or a stuck status). */
  runningEmpty: new Set<string>(),
}))

const PAGE = 200
const PAGE_MAX = 600

vi.mock('../../../src/core/session-projection.js', () => ({
  // The page rules of buildSessionTranscriptNow / transcriptSliceBounds / sinceReachedBy, every row a text row.
  buildSessionTranscript: async (_sid: string, opts: { before?: string; since?: string }) => {
    const h = fake.restingEmpty.has(_sid) || fake.runningEmpty.has(_sid) ? [] : fake.rows
    let end = h.length
    if (opts.before) while (end > 0 && h[end - 1].timestamp >= opts.before) end--
    let start = Math.max(0, end - PAGE)
    if (opts.since) {
      const floor = Math.max(0, end - PAGE_MAX)
      while (start > floor && h[start - 1].timestamp >= opts.since) start--
    }
    const messages = h.slice(start, end)
    if (opts.before) fake.olderPages.push({ sid: _sid, before: opts.before, since: opts.since, rows: messages })
    else fake.tailReads++
    const sinceReached = opts.since ? !(start > 0 && h[start - 1].timestamp > opts.since) : undefined
    return { version: 1, sessionId: _sid, exportedAt: '', truncated: start > 0, ...(sinceReached !== undefined ? { sinceReached } : {}), messages }
  },
}))
vi.mock('../../../src/core/org/threads-store.js', () => ({
  readThreads: async () => ({ threads: [{ id: 'th-1', messages: fake.msgs }] }),
  setThreadAnswers: async (_taskId: string, found: ReadonlyMap<string, { text: string; at: string }>) => {
    for (const m of fake.msgs) { const a = found.get(m.id); if (a) m.answer = a }
    return found.size
  },
}))
vi.mock('../../../src/core/human-inbox/store.js', () => ({
  getLetter: async (id: string) => fake.letters[id] ?? null,
  listLetters: async () => ({ letters: [] }),
}))
vi.mock('../../../src/core/task-manager.js', () => ({ listTasksByIds: async (ids: string[]) => ids.map((id) => ({ id, session_id: 'sess-garden' })) }))
vi.mock('../../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async (sid: string) => ({ claudeSessionId: sid, process_status: fake.restingEmpty.has(sid) ? 'idle' : fake.status, taskId: 'task-garden' }),
  getSessionsForTask: async () => [],
}))

const SID = 'sess-garden'
const TASK = 'task-garden'
const NOW = Date.now()
const iso = (ms: number) => new Date(ms).toISOString()
const MIN = 60_000

/** A lead's chat of 20 hours, a row every 30 s: his words and the node's, none of them a waiting message's. */
function chat(): Row[] {
  const out: Row[] = []
  const n = 2400
  for (let i = 0; i < n; i++) {
    const ts = iso(NOW - 2 * MIN - (n - 1 - i) * 30_000)
    out.push(i % 2 ? { role: 'assistant', text: `The beds in row ${i} are weeded.`, timestamp: ts, msgId: `r${i}` } : { role: 'user', sentBy: 'person', text: `check bed ${i}`, timestamp: ts, msgId: `r${i}` })
  }
  return out
}

function messages(): Msg[] {
  return [
    // Answered long ago: it holds the read's floor back.
    { id: 'tm-done', at: iso(NOW - 15 * 60 * MIN), text: 'check bed 600', via: 'chat', sid: SID, answer: { text: 'Done.', at: iso(NOW - 15 * 60 * MIN + MIN) } },
    // Waiting, their rows never in the chat (sent elsewhere, or the words changed on the way).
    { id: 'tm-tulip', at: iso(NOW - 3 * 60 * MIN), text: 'When do the tulip bulbs go in?', via: 'chat', sid: SID },
    { id: 'tm-hose', at: iso(NOW - 2 * 60 * MIN), text: 'Is the hose reel fixed yet?', via: 'chat', sid: SID },
  ]
}

const REACH_FILE = async () => path.join((await import('../../../src/constants.js')).WALNUT_HOME, 'cache', 'thread-answer-reach.json')

/** A fresh process: every module's state gone, the cache file as the last one left it. */
let lastMod: typeof import('../../../src/core/org/thread-answers.js') | undefined
async function restart() {
  vi.resetModules()
  lastMod = await import('../../../src/core/org/thread-answers.js')
  return lastMod
}

/**
 * One turn end of the node: the reader runs to its end. The rows a read kept for the next one
 * (thread-answer-row-cache.ts, tested in thread-answer-row-cache.test.ts) are dropped first: the
 * pages counted here are the reads the give-up counts and the reach allow.
 */
async function pass(mod: typeof import('../../../src/core/org/thread-answers.js'), endedAt = iso(Date.now())) {
  ;(await import('../../../src/core/org/thread-answer-row-cache.js'))._resetHeldRowsForTesting()
  const before = fake.olderPages.length
  await mod.resolveThreadAnswers(TASK, { endedAt })
  return fake.olderPages.length - before
}

/**
 * The cache writes ride behind the pass: a restart reads only what reached the file. Waits for every
 * write the running process queued (rowsReachSaved), then checks the file holds the message's count.
 */
async function settled(file: string) {
  await lastMod?.rowsReachSaved()
  expect(fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('tm-hose')).toBe(true)
}

describe('the answer reader reads older pages only when they can hold something new', () => {
  beforeEach(async () => {
    fake.rows = chat()
    fake.msgs = messages()
    fake.olderPages = []
    fake.tailReads = 0
    fake.status = 'idle'
    // The last test's cache writes ride behind it: let them land before the file goes.
    await lastMod?.rowsReachSaved()
    fs.rmSync(await REACH_FILE(), { force: true })
  })

  it('a read holds the page before the one that reached `since`: the start of the turn its first rows belong to', async () => {
    const mod = await restart()
    const since = mod.rowsFromFor(SID, fake.msgs as never, NOW)!
    const rows = await mod.rowsSince(SID, since)
    // 2026-12-10 review, M1: a read that stopped at `since` lost the turn's opening card line, and its reply was filed whole.
    expect(rows[0].timestamp < since).toBe(true)
  })

  it('a message waiting with no answer in an unchanged chat: bounded reads in all, none after a restart', async () => {
    const file = await REACH_FILE()
    let mod = await restart()
    const perPass: number[] = []
    for (let i = 0; i < 8; i++) perPass.push(await pass(mod))
    // Each read pages back to `since` (the 15-hour floor of the answered message) and one page past it.
    expect(perPass[0]).toBe(3)
    // Six reads held their rows: then the reader gives up on them.
    expect(perPass.slice(6)).toEqual([0, 0])
    const firstProcess = perPass.reduce((a, b) => a + b, 0)
    expect(firstProcess).toBe(18)
    await settled(file)
    // Three restarts, eight turn ends each: the give-up held, nothing is read again.
    for (let r = 0; r < 3; r++) {
      mod = await restart()
      for (let i = 0; i < 8; i++) expect(await pass(mod)).toBe(0)
    }
    expect(fake.olderPages.length).toBe(firstProcess)
  })

  it('a restart halfway keeps the count: the reads left are the ones the first process had not spent', async () => {
    const file = await REACH_FILE()
    let mod = await restart()
    for (let i = 0; i < 3; i++) await pass(mod)
    await settled(file)
    mod = await restart()
    const after: number[] = []
    for (let i = 0; i < 6; i++) after.push(await pass(mod))
    expect(after).toEqual([3, 3, 3, 0, 0, 0])
  })

  it('an answer written after a restart is still found (the reader had not given up)', async () => {
    const file = await REACH_FILE()
    let mod = await restart()
    await pass(mod)
    await settled(file)
    mod = await restart()
    // The node answers the hose question at the end of its chat.
    const t = (k: number) => iso(NOW - 60_000 + k * 1000)
    fake.rows.push({ role: 'user', sentBy: 'person', text: 'Is the hose reel fixed yet?', timestamp: t(0), msgId: 'h1' }, { role: 'assistant', text: 'Yes, the hose reel turns freely now.', timestamp: t(1), msgId: 'h2' })
    await pass(mod, iso(Date.now() + 1000))
    expect(fake.msgs.find((m) => m.id === 'tm-hose')?.answer?.text).toBe('Yes, the hose reel turns freely now.')
  })

  it('a give-up runs out with the reach: the message is looked for again six hours on', async () => {
    const file = await REACH_FILE()
    const mod = await restart()
    const { TRIES_MAX } = await import('../../../src/core/org/thread-answer-reach.js')
    for (let i = 0; i < TRIES_MAX; i++) await pass(mod)
    // The last pass's write is the one that holds the give-up: wait for it, or it lands over the edit
    // below. Every write a pass queued has landed once rowsReachSaved resolves; a poll that gave up
    // after a second read an older write on a loaded host (3 of 6 landed).
    await mod.rowsReachSaved()
    const t = JSON.parse(fs.readFileSync(file, 'utf8'))['#tries'] as Record<string, { n: number }>
    expect([t['tm-hose']?.n, t['tm-tulip']?.n]).toEqual([TRIES_MAX, TRIES_MAX])
    expect(await pass(mod)).toBe(0)
    await mod.rowsReachSaved()
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const id of Object.keys(kept['#tries'])) kept['#tries'][id].atMs -= 6 * 3600_000 + 1
    fs.writeFileSync(file, JSON.stringify(kept))
    const later = await restart()
    expect(await pass(later)).toBe(3)
  })

  it('one read of the node\'s chat serves its own messages and those another session did not answer, in one pass', async () => {
    // A message sent to the session the node ran before a switch: looked for there, then in the node's chat.
    fake.msgs.push({ id: 'tm-shed', at: iso(NOW - 10 * 60 * MIN), text: 'Did the shed door get a new hinge?', via: 'chat', sid: 'sess-before' })
    const mod = await restart()
    await pass(mod)
    const bySid = (sid: string) => fake.olderPages.filter((p) => p.sid === sid).length
    // The node's chat once (a second read for the fallback read it again).
    expect(bySid(SID)).toBe(3)
    expect(bySid('sess-before')).toBe(2)
    // The fallback still finds an answer the node's chat holds for it.
    const t = (k: number) => iso(NOW - 60_000 + k * 1000)
    fake.rows.push({ role: 'user', sentBy: 'person', text: 'Did the shed door get a new hinge?', timestamp: t(0), msgId: 's1' }, { role: 'assistant', text: 'It did, brass, fitted this morning.', timestamp: t(1), msgId: 's2' })
    await pass(mod, iso(Date.now() + 1000))
    expect(fake.msgs.find((m) => m.id === 'tm-shed')?.answer?.text).toBe('It did, brass, fitted this morning.')
  })

  it('a reach file of the build before (no counts) reads as no counts; the counts key is no session to that build', async () => {
    const file = await REACH_FILE()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ 'sess-other': { floor: iso(NOW - 3600_000), atMs: NOW } }))
    const mod = await restart()
    expect(await pass(mod)).toBe(3)
    await settled(file)
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, { floor?: unknown; atMs?: unknown }>
    expect(raw['sess-other']).toBeTruthy()
    // The build before keeps an entry only when its floor is a string and atMs a number (thread-answers.ts loadRowsReach then).
    const oldBuildKeeps = Object.entries(raw).filter(([, r]) => typeof r?.floor === 'string' && typeof r.atMs === 'number').map(([k]) => k)
    expect(oldBuildKeeps).not.toContain('#tries')
  })
})

// 2026-12-10 review, B1: one give-up count for every pass gave a message up after six reads of the
// Threads page while the node was still writing its reply, and the reply stayed off its thread.
describe('a page read and a turn\'s end give a message up on their own counts', () => {
  beforeEach(async () => {
    fake.rows = chat()
    fake.msgs = messages()
    fake.olderPages = []
    fake.status = 'idle'
    await lastMod?.rowsReachSaved()
    fs.rmSync(await REACH_FILE(), { force: true })
    // Only the clock: the Threads page reads at most every 15 s, so each page pass moves it on.
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => { vi.useRealTimers() })

  /** One read of the Threads page, 16 s after the last. */
  async function pagePass(mod: typeof import('../../../src/core/org/thread-answers.js')) {
    vi.setSystemTime(Date.now() + 16_000)
    ;(await import('../../../src/core/org/thread-answer-row-cache.js'))._resetHeldRowsForTesting()
    const before = fake.olderPages.length
    await mod.resolveThreadAnswers(TASK)
    return fake.olderPages.length - before
  }
  const hoseAnswer = () => {
    const t = (k: number) => iso(Date.now() - 20_000 + k * 1000)
    fake.rows.push({ role: 'user', sentBy: 'person', text: 'Is the hose reel fixed yet?', timestamp: t(0), msgId: 'h1' }, { role: 'assistant', text: 'Yes, the hose reel turns freely now.', timestamp: t(1), msgId: 'h2' })
  }
  const hose = () => fake.msgs.find((m) => m.id === 'tm-hose')?.answer?.text

  it('six page reads while the node works on its reply: the turn\'s end still finds it', async () => {
    const mod = await restart()
    fake.status = 'running'
    for (let i = 0; i < 6; i++) await pagePass(mod)
    hoseAnswer()
    fake.status = 'idle'
    await pass(mod)
    expect(hose()).toBe('Yes, the hose reel turns freely now.')
  })

  it('six page reads of a chat at rest give it up for page reads only: the next turn\'s end reads for it', async () => {
    const mod = await restart()
    for (let i = 0; i < 6; i++) expect(await pagePass(mod)).toBe(3)
    expect(await pagePass(mod)).toBe(0)
    expect(await pass(mod)).toBe(3)
  })

  it('six turn ends at rest give it up for both kinds, across a restart too', async () => {
    const file = await REACH_FILE()
    let mod = await restart()
    for (let i = 0; i < 6; i++) await pass(mod)
    expect(await pass(mod)).toBe(0)
    expect(await pagePass(mod)).toBe(0)
    await settled(file)
    mod = await restart()
    expect(await pass(mod)).toBe(0)
    expect(await pagePass(mod)).toBe(0)
  })

  it('a counts file of the build before (`n` only) loads with no page count, and one with page counts loads in that build too', async () => {
    const file = await REACH_FILE()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ '#tries': { 'tm-tulip': { n: 4, atMs: Date.now() }, 'tm-hose': { n: 4, atMs: Date.now() } } }))
    let mod = await restart()
    // Two more turn ends reach six: the page count was none.
    expect(await pass(mod)).toBe(3)
    expect(await pass(mod)).toBe(3)
    expect(await pagePass(mod)).toBe(0)
    await settled(file)
    fs.rmSync(file, { force: true })
    mod = await restart()
    for (let i = 0; i < 2; i++) await pagePass(mod)
    // Until the second pass's write is on disk: every write queued so far has landed once
    // rowsReachSaved resolves (a fixed wait, then a poll with a deadline, read an older write on a loaded host).
    await mod.rowsReachSaved()
    // The build before keeps a count only when `n` and `atMs` are numbers (its loadRowsReach).
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'))['#tries'] as Record<string, { n?: unknown; atMs?: unknown; p?: unknown }>
    expect(Object.keys(kept).sort()).toEqual(['tm-hose', 'tm-tulip'])
    for (const t of Object.values(kept)) expect([typeof t.n, typeof t.atMs, t.p]).toEqual(['number', 'number', 2])
  })

  it('a turn\'s end while the next turn runs does not count a message whose row may still reach the chat', async () => {
    // Neither message has a row in the chat yet, and each was filed less than ROW_AFTER_MS ago.
    const mod = await restart()
    fake.status = 'running'
    for (let i = 0; i < 6; i++) await pass(mod)
    fake.status = 'idle'
    expect(await pass(mod)).toBe(3)
    hoseAnswer()
    await pass(mod)
    expect(hose()).toBe('Yes, the hose reel turns freely now.')
  })
})

// 2026-12-10, the live server: a lead takes its next queued message the moment a turn ends, so its
// chat ran at every turn's end, no turn end counted, and every one read the chat back for messages
// whose turns were long over. A turn's end counts a message once its own turn is over.
describe('a turn\'s end in a chat that is always running counts a message whose own turn is over', () => {
  beforeEach(async () => {
    fake.rows = chat()
    fake.olderPages = []
    fake.status = 'running'
    fake.letters = {}
    await lastMod?.rowsReachSaved()
    fs.rmSync(await REACH_FILE(), { force: true })
  })
  afterEach(() => { fake.restingEmpty.clear(); fake.runningEmpty.clear() })

  const done = (): Msg => messages()[0]
  /** The reply the node took off a message (thread-answer-off.ts): its turn answered it with no answer kept. */
  const takenOff = async (reply: Row) => ({ at: iso(NOW), by: 'agent', replyAt: reply.timestamp, sig: (await import('../../../src/core/org/thread-answer-off.js')).answerSig(reply.text) })
  const t = (k: number) => iso(NOW - 60_000 + k * 1000)
  const reach = () => import('../../../src/core/org/thread-answer-reach.js')

  it('an old message followed by later turns gives up after TRIES_MAX turn ends, and the next reads no older page for it', async () => {
    // Its row is in the chat and its reply was taken off; another one's row never reached this chat.
    const row = fake.rows[1000]
    fake.msgs = [
      done(),
      { id: 'tm-seed', at: row.timestamp, text: row.text, via: 'chat', sid: SID, answerOff: await takenOff(fake.rows[1001]) },
      { id: 'tm-trays', at: iso(NOW - 13 * 60 * MIN), text: 'Where do the seed trays go?', via: 'chat', sid: SID },
    ]
    const mod = await restart()
    const { TRIES_MAX, gaveUp } = await reach()
    for (let i = 0; i < TRIES_MAX; i++) expect(await pass(mod)).toBeGreaterThan(0)
    expect([gaveUp('tm-seed', 'turn'), gaveUp('tm-trays', 'turn')]).toEqual([true, true])
    expect(await pass(mod)).toBe(0)
  })

  it('the message whose turn is the running one is never counted, however many turn ends pass', async () => {
    // His message opened the running turn; another came in after its tool call, into that same turn.
    fake.rows.push(
      { role: 'user', sentBy: 'person', text: 'Is the hose reel fixed yet?', timestamp: t(0), msgId: 'h1' },
      { role: 'assistant', kind: 'tool', text: 'Bash', timestamp: t(1), msgId: 'h2' },
      { role: 'user', sentBy: 'person', text: 'Where did the rake go?', timestamp: t(2), msgId: 'h3' },
      { role: 'assistant', kind: 'tool', text: 'Bash', timestamp: t(3), msgId: 'h4' },
    )
    fake.msgs = [
      done(),
      { id: 'tm-hose', at: t(0), text: 'Is the hose reel fixed yet?', via: 'chat', sid: SID },
      { id: 'tm-rake', at: t(2), text: 'Where did the rake go?', via: 'chat', sid: SID },
    ]
    const mod = await restart()
    const { TRIES_MAX, gaveUp } = await reach()
    for (let i = 0; i < TRIES_MAX + 2; i++) expect(await pass(mod)).toBeGreaterThan(0)
    expect([gaveUp('tm-hose', 'turn'), gaveUp('tm-rake', 'turn')]).toEqual([false, false])
    // The reply is written and the chat comes to rest: the turn's end finds it.
    fake.rows.push({ role: 'assistant', text: 'Yes, the hose reel turns freely now.', timestamp: t(4), msgId: 'h5' })
    fake.status = 'idle'
    await pass(mod, iso(Date.now() + 1000))
    expect(fake.msgs.find((m) => m.id === 'tm-hose')?.answer?.text).toBe('Yes, the hose reel turns freely now.')
  })

  it('a message taken mid-turn is counted once that turn ends and another opens; the new turn\'s own is not', async () => {
    const reply: Row = { role: 'assistant', text: 'The garlic goes in next week.', timestamp: t(3), msgId: 'g4' }
    fake.rows.push(
      { role: 'user', sentBy: 'person', text: 'Plant the garlic now?', timestamp: t(0), msgId: 'g1' },
      { role: 'assistant', kind: 'tool', text: 'Bash', timestamp: t(1), msgId: 'g2' },
      { role: 'user', sentBy: 'person', text: 'Is the hose reel fixed yet?', timestamp: t(2), msgId: 'g3' },
      reply,
      { role: 'user', sentBy: 'person', text: 'Turn the compost too.', timestamp: t(4), msgId: 'g5' },
      { role: 'assistant', kind: 'tool', text: 'Bash', timestamp: t(5), msgId: 'g6' },
    )
    fake.msgs = [
      done(),
      { id: 'tm-hose', at: t(2), text: 'Is the hose reel fixed yet?', via: 'chat', sid: SID, answerOff: await takenOff(reply) },
      { id: 'tm-compost', at: t(4), text: 'Turn the compost too.', via: 'chat', sid: SID },
    ]
    const mod = await restart()
    const { TRIES_MAX, gaveUp } = await reach()
    for (let i = 0; i < TRIES_MAX; i++) await pass(mod)
    expect([gaveUp('tm-hose', 'turn'), gaveUp('tm-compost', 'turn')]).toEqual([true, false])
  })

  /** His question opens the running turn, which is still at a tool call. */
  const gateTurn = (): Row[] => [
    { role: 'user', sentBy: 'person', text: 'Is the gate latched?', timestamp: t(0), msgId: 'x1' },
    { role: 'assistant', kind: 'tool', text: 'Bash', timestamp: t(1), msgId: 'x2' },
  ]
  const gate = (): Msg => ({ id: 'tm-gate', at: t(0), text: 'Is the gate latched?', via: 'chat', sid: SID })
  /** The engine refuses the turn: the context is full. */
  const refused = (k: number): Row => ({ role: 'assistant', text: 'Claude Code: API Error: Prompt is too long', timestamp: t(k), msgId: `e${k}`, cliError: true })
  /** He clicks Compact and resend: Walnut hands the message again and the node answers it. */
  const resendAndAnswer = (k: number): Row[] => [
    { role: 'user', text: '--- Message 1 of 1, from the user, at 10:00 ---\nIs the gate latched?', timestamp: t(k), msgId: 'rs' },
    { role: 'assistant', text: 'Yes, the gate is latched.', timestamp: t(k + 1), msgId: 'ra' },
  ]
  /** One more turn of a busy lead: a subtask's report, a tool call, the node's words. */
  const reportTurn = (k: number): Row[] => [
    { role: 'user', text: `report ${k} from a subtask`, timestamp: t(k), msgId: `q${k}` },
    { role: 'assistant', kind: 'tool', text: 'Bash', timestamp: t(k + 1), msgId: `qt${k}` },
    { role: 'assistant', text: `Filed report ${k}.`, timestamp: t(k + 2), msgId: `qa${k}` },
  ]

  // 2026-12-10 review round 1, M1: a message given up still set how far back every read went while a
  // fresh one waited (the usual case in a lead), so its turn ends read as deep as before the give-up.
  it('a message given up no longer sets how far back the read goes while a fresh one waits in the running turn', async () => {
    fake.rows.push(...gateTurn())
    // Answered, and older than the chat: it holds no floor of its own.
    const early: Msg = { ...done(), at: iso(NOW - 30 * 60 * MIN) }
    fake.msgs = [early, gate()]
    const mod = await restart()
    const { TRIES_MAX, gaveUp } = await reach()
    // The chat without the old message: how deep the fresh one alone reads.
    const alone = await pass(mod)
    fake.msgs = [early, { id: 'tm-trays', at: iso(NOW - 19 * 60 * MIN), text: 'Where do the seed trays go?', via: 'chat', sid: SID }, gate()]
    const looking: number[] = []
    for (let i = 0; i < TRIES_MAX; i++) looking.push(await pass(mod))
    expect([gaveUp('tm-trays', 'turn'), gaveUp('tm-gate', 'turn')]).toEqual([true, false])
    // While the old message was looked for, each read went back for it ...
    for (const n of looking) expect(n).toBeGreaterThan(alone)
    // ... and once it gave up, each reads only as deep as the fresh message alone.
    const after: number[] = []
    for (let i = 0; i < TRIES_MAX; i++) after.push(await pass(mod))
    expect(after).toEqual(Array(TRIES_MAX).fill(alone))
  })

  it('a message given up is still filed when a read for another message holds its answer', async () => {
    // Giving up stops the looking, never the filing of what a read already holds.
    const row = fake.rows[2200]
    const reply = fake.rows[2201]
    fake.rows.push(...gateTurn())
    fake.msgs = [done(), { id: 'tm-bed', at: row.timestamp, text: row.text, via: 'chat', sid: SID }, gate()]
    const mod = await restart()
    const { TRIES_MAX, gaveUp, noteTries } = await reach()
    for (let i = 0; i < TRIES_MAX; i++) noteTries(['tm-bed'], 'turn')
    expect(gaveUp('tm-bed', 'turn')).toBe(true)
    await pass(mod)
    expect(fake.msgs.find((m) => m.id === 'tm-bed')?.answer?.text).toBe(reply.text)
  })

  // 2026-12-10 review round 1, B2: an engine error ends a turn, so the queued messages after it
  // opened turns, and the errored message was over before Walnut resent it; its resent answer,
  // a later turn's, was then not looked for.
  it('a message whose turn ended on an engine error is not over before its resend: the resent answer is filed', async () => {
    fake.rows.push(...gateTurn(), refused(2))
    fake.msgs = [done(), gate()]
    const mod = await restart()
    const { TRIES_MAX, gaveUp } = await reach()
    // The context stays full: each queued report is refused in turn.
    let k = 3
    for (let i = 0; i < TRIES_MAX; i++, k += 2) {
      fake.rows.push({ role: 'user', text: `report ${i} from a subtask`, timestamp: t(k), msgId: `q${k}` }, refused(k + 1))
      await pass(mod)
    }
    expect([gaveUp('tm-gate', 'turn'), gaveUp('tm-gate', 'page')]).toEqual([false, false])
    fake.rows.push(...resendAndAnswer(k))
    await pass(mod, iso(Date.now() + 1000))
    expect(fake.msgs.find((m) => m.id === 'tm-gate')?.answer?.text).toBe('Yes, the gate is latched.')
  })

  it('a message whose turn ended on an engine error is not counted at turn ends of a chat at rest either, until its resend', async () => {
    fake.rows.push(...gateTurn(), { role: 'assistant', text: 'Claude Code: API Error: Prompt is too long', timestamp: t(2), msgId: 'e2', cliError: true })
    fake.msgs = [done(), gate()]
    fake.status = 'idle'
    const mod = await restart()
    const { TRIES_MAX, gaveUp } = await reach()
    // Other turns end at rest, one at a time: their answers do not hand his message again.
    let k = 3
    for (let i = 0; i < TRIES_MAX; i++, k += 3) {
      fake.rows.push(...reportTurn(k))
      await pass(mod)
    }
    expect(gaveUp('tm-gate', 'turn')).toBe(false)
    fake.rows.push(...resendAndAnswer(k))
    await pass(mod, iso(Date.now() + 1000))
    expect(fake.msgs.find((m) => m.id === 'tm-gate')?.answer?.text).toBe('Yes, the gate is latched.')
  })

  // 2026-12-10 review round 1, B1: a letter note's answer is the node's turn in the letter's own
  // thread, so a later chat turn says nothing about whether it can still come; counted over, it gave
  // up for both kinds and its letter answer stayed off its thread for six hours.
  it('a letter note is never over by a chat turn: after TRIES_MAX busy turn ends its letter answer is filed', async () => {
    const body = '[Letter reply] Your user answered a letter you sent them.\n---letter-answer-abcdef12---\nsubject: Seeds\nletter: lt-seed1\nnote: Order the blue ones.\n---letter-answer-abcdef12--- (end of letter answer)'
    fake.rows.push(
      { role: 'user', sentBy: 'person', text: body, timestamp: t(0), msgId: 'l1' },
      { role: 'assistant', text: 'Noted, I will order them after checking stock.', timestamp: t(1), msgId: 'l2' },
    )
    const thread: Turn[] = [{ from: 'human', text: 'Order the blue ones.', at: Date.parse(t(0)) }]
    fake.letters = { 'lt-seed1': { id: 'lt-seed1', thread } }
    // A chat message with no row yet keeps every turn end reading the chat.
    fake.msgs = [done(), { id: 'tm-letter', at: t(0), text: 'Order the blue ones.', via: 'letter', sid: SID, letter: 'lt-seed1' }, messages()[2]]
    const mod = await restart()
    const { TRIES_MAX, gaveUp } = await reach()
    let k = 2
    for (let i = 0; i <= TRIES_MAX; i++, k += 3) {
      fake.rows.push(...reportTurn(k))
      expect(await pass(mod)).toBeGreaterThan(0)
    }
    expect([gaveUp('tm-letter', 'turn'), gaveUp('tm-letter', 'page')]).toEqual([false, false])
    // The node answers in the letter a turn later.
    thread.push({ from: 'agent', text: 'Ordered the blue ones, ten packets.', at: Date.parse(t(k)) })
    fake.rows.push(...reportTurn(k))
    await pass(mod)
    expect(fake.msgs.find((m) => m.id === 'tm-letter')?.answer).toMatchObject({ text: 'Ordered the blue ones, ten packets.', from: 'letter' })
  })

  // 2026-12-10 review round 2, R1: a message filed to an older session at rest was counted at every
  // turn end by that session's read, whatever the node's own chat, where its turn runs, showed.
  it('a message filed to an older session at rest whose turn an engine error ended in the node\'s chat is not counted before its resend', async () => {
    fake.restingEmpty.add('sess-old')
    fake.rows.push(...gateTurn(), refused(2))
    fake.msgs = [done(), { ...gate(), sid: 'sess-old' }]
    const mod = await restart()
    const { TRIES_MAX, gaveUp } = await reach()
    let k = 3
    for (let i = 0; i < TRIES_MAX; i++, k += 2) {
      fake.rows.push({ role: 'user', text: `report ${i} from a subtask`, timestamp: t(k), msgId: `q${k}` }, refused(k + 1))
      await pass(mod)
    }
    expect([gaveUp('tm-gate', 'turn'), gaveUp('tm-gate', 'page')]).toEqual([false, false])
    fake.rows.push(...resendAndAnswer(k))
    await pass(mod, iso(Date.now() + 1000))
    expect(fake.msgs.find((m) => m.id === 'tm-gate')?.answer?.text).toBe('Yes, the gate is latched.')
  })

  it('a message filed to an older session at rest whose turn still runs in the node\'s chat is not counted', async () => {
    fake.restingEmpty.add('sess-old')
    fake.rows.push(...gateTurn())
    fake.msgs = [done(), { ...gate(), sid: 'sess-old' }]
    const mod = await restart()
    const { TRIES_MAX, gaveUp } = await reach()
    for (let i = 0; i < TRIES_MAX + 2; i++) await pass(mod)
    expect([gaveUp('tm-gate', 'turn'), gaveUp('tm-gate', 'page')]).toEqual([false, false])
    // The running turn writes its reply: the next turn's end files it.
    fake.rows.push({ role: 'assistant', text: 'Yes, the gate is latched.', timestamp: t(2), msgId: 'x3' })
    await pass(mod, iso(Date.now() + 1000))
    expect(fake.msgs.find((m) => m.id === 'tm-gate')?.answer?.text).toBe('Yes, the gate is latched.')
  })

  // 2026-12-19 11:11Z, the Mac: `org-thread-answers<session:result +342 MB in 274 ms`. Three messages
  // filed ten days before to a session the node ran then; that session's chat was read back to a floor
  // after their rows (outOfReach there), so no read of it held them, and the node's own chat, read
  // back for them at each turn end, held their rows with their turns long over but never counted
  // them. Every turn end with no kept rows (each restart, each half hour apart) read the node's
  // 128 MB chat back the same ten days, about 13 windows of 4 MB: 26 such reads in three days.
  // Review of that fix: the same with the old session's status running, which no read of it for the message can settle.
  it.each(['at rest', 'running'] as const)('a message out of reach in its own session %s, held by the node\'s chat with its turn over, gives up after TRIES_MAX turn ends', async (state) => {
    ;(state === 'running' ? fake.runningEmpty : fake.restingEmpty).add('sess-old')
    const at = iso(NOW - 13 * 60 * MIN)
    // That session's chat was read back only to after the message's row span (its filing plus ROW_AFTER).
    const file = await REACH_FILE()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ 'sess-old': { floor: iso(NOW - 30 * MIN), atMs: NOW, readMs: NOW } }))
    fake.msgs = [done(), { id: 'tm-pots', at, text: 'Which pots get the new soil?', via: 'chat', sid: 'sess-old' }]
    const mod = await restart()
    const { TRIES_MAX, gaveUp, outOfReach } = await reach()
    await (await reach()).loadRowsReach()
    expect(outOfReach('sess-old', fake.msgs[1] as never)).toBe(true)
    const perPass: number[] = []
    for (let i = 0; i < 2 * TRIES_MAX; i++) perPass.push(await pass(mod))
    // Each of the first TRIES_MAX turn ends reads the node's chat back for it; none after.
    expect(perPass).toEqual([...Array(TRIES_MAX).fill(2), ...Array(TRIES_MAX).fill(0)])
    expect(gaveUp('tm-pots', 'turn')).toBe(true)
    expect(fake.olderPages.every((p) => p.sid === SID)).toBe(true)
  })

  // 2026-12-10 review round 2, R2: an engine error nothing resends (a time-out, an overload) kept its
  // message out of every count, so each busy turn end read back for it for up to two weeks.
  it('an engine error nothing resent: past RESEND_WAIT_MS the message gives up after TRIES_MAX turn ends and deepens no read', async () => {
    const { RESEND_WAIT_MS } = await import('../../../src/core/org/thread-answer-rows.js')
    // His message 18 h ago; its turn ended on the engine's time-out; nothing resent it.
    const row = fake.rows[200]
    fake.rows[201] = { role: 'assistant', text: 'Claude Code: API Error: Request timed out', timestamp: fake.rows[201].timestamp, msgId: 'r201', cliError: true }
    fake.rows.push(...gateTurn())
    expect(Date.parse(fake.rows[fake.rows.length - 1].timestamp) - Date.parse(fake.rows[201].timestamp)).toBeGreaterThan(RESEND_WAIT_MS)
    const early: Msg = { ...done(), at: iso(NOW - 30 * 60 * MIN) }
    fake.msgs = [early, gate()]
    const mod = await restart()
    const { TRIES_MAX, gaveUp } = await reach()
    const alone = await pass(mod)
    fake.msgs = [early, { id: 'tm-err', at: row.timestamp, text: row.text, via: 'chat', sid: SID }, gate()]
    const looking: number[] = []
    for (let i = 0; i < TRIES_MAX; i++) looking.push(await pass(mod))
    expect([gaveUp('tm-err', 'turn'), gaveUp('tm-gate', 'turn')]).toEqual([true, false])
    for (const n of looking) expect(n).toBeGreaterThan(alone)
    const after: number[] = []
    for (let i = 0; i < TRIES_MAX; i++) after.push(await pass(mod))
    expect(after).toEqual(Array(TRIES_MAX).fill(alone))
  })
})

// 2026-12-10 review, m1 and m2: a message that gave up was bumped again and its time refreshed on
// every pass another message kept its session waiting, and each pass rewrote the whole file.
describe('a give-up is kept as it was reached, and the file is written only when a count moved', () => {
  beforeEach(async () => {
    fake.rows = chat()
    fake.msgs = messages()
    fake.olderPages = []
    fake.status = 'idle'
    await lastMod?.rowsReachSaved()
    fs.rmSync(await REACH_FILE(), { force: true })
    vi.useFakeTimers({ toFake: ['Date'] })
  })
  afterEach(() => { vi.useRealTimers() })

  const keptTries = async () => JSON.parse(fs.readFileSync(await REACH_FILE(), 'utf8'))['#tries'] as Record<string, { n: number; atMs: number; p?: number }>

  it('a message given up is not bumped while another keeps its session waiting: its give-up runs out from when it was reached', async () => {
    const file = await REACH_FILE()
    const mod = await restart()
    for (let i = 0; i < 3; i++) await pass(mod)
    // A later message keeps the session waiting after the first two give up.
    fake.msgs.push({ id: 'tm-rake', at: iso(Date.now() - MIN), text: 'Where did the rake go?', via: 'chat', sid: SID })
    for (let i = 0; i < 3; i++) await pass(mod)
    await settled(file)
    const reached = (await keptTries())['tm-hose']
    expect(reached.n).toBe(6)
    for (let i = 0; i < 2; i++) { vi.setSystemTime(Date.now() + 3600_000); await pass(mod) }
    await settled(file)
    const now = await keptTries()
    expect(now['tm-hose']).toEqual(reached)
    expect(now['tm-rake'].n).toBe(5)
  })

  it('a pass that moved no count writes nothing, and the file is compact', async () => {
    const file = await REACH_FILE()
    await restart()
    const reach = await import('../../../src/core/org/thread-answer-reach.js')
    for (let i = 0; i < 6; i++) reach.noteTries(['tm-hose'], 'turn')
    await settled(file)
    const text = fs.readFileSync(file, 'utf8')
    expect(text).not.toMatch(/\n /)
    // A message that gave up moves no count for either kind of pass, so no write is started
    // (noteTries answers whether one was).
    expect(reach.noteTries(['tm-hose'], 'turn')).toBe(false)
    expect(reach.noteTries(['tm-hose'], 'page')).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).toBe(text)
    // One that has not given up moves its count, and that is written.
    expect(reach.noteTries(['tm-rake'], 'turn')).toBe(true)
    await reach.rowsReachSaved()
    expect(fs.readFileSync(file, 'utf8')).toContain('tm-rake')
  })
})

// The class: every reader that pages a chat back through rowsSince / rowsSinceRead shares its one
// paging rule (the page before `since` read too). They are read from the source, so a new caller is named here.
describe('every caller of the paging read', () => {
  const ROOT = path.resolve(__dirname, '../../..')
  const CALLERS: Record<string, string> = {
    'src/core/org/thread-answers.ts': 'answersIn: from rowsFromFor, the give-up count and the reach kept on disk (thread-answer-reach.ts)',
    'src/core/org/thread-elsewhere.ts': 'hisChatSince: his own words since a question was asked, once per line or call that quotes them, under the caller\'s deadline, and since his chat line a later line answers by number (thread-chat-back.ts); words not found are told to the agent, never given up on',
    'src/core/topics/topic-replies.ts': 'a woken member\'s words since its wake, once per turn end of a session with a topic turn in flight',
  }
  it('is listed, and none stops at the page that reached `since`', () => {
    const files: string[] = []
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) walk(p)
        else if (/\.tsx?$/.test(e.name) && /\browsSince(Read)?\(/.test(fs.readFileSync(p, 'utf8'))) files.push(path.relative(ROOT, p))
      }
    }
    walk(path.join(ROOT, 'src'))
    expect(files.sort()).toEqual(Object.keys(CALLERS).sort())
    const src = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-answers.ts'), 'utf8')
    expect(src).not.toMatch(/sinceReached === true/)
  })
})
