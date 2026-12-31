/**
 * The server a mounted session panel talks to, for tests on a DOM: `fetch` answered from a small
 * table of made-up garden data, and the socket as a bus the test emits on. No web module is
 * imported here, so a `vi.mock` factory may load it.
 *
 *   vi.mock('@/api/ws', async () => ({ wsClient: (await import('./helpers/panel-net')).wsClient }))
 *
 * Every session id a test mounts gets a record, a task and a short history of its own. A send
 * (`session:send`) is acknowledged and remembered; nothing answers it unless the test emits.
 */

/** `record`: what its record says besides (pins, questions). */
export interface FakeSession { id: string; taskId: string; title: string; record?: Record<string, unknown> }

/**
 * A row of a session's history as a test sets it (`net.histories`). `rawText` and `asides` are
 * what the raw read (`raw=1`) adds to it: the reply as written, and the lines no chat draws that
 * stand beside it. The chat's own reads never carry them. `hidden`: the lines the server took out of its words.
 */
export interface FakeRow { role: string; msgId: string; timestamp: string; text: string; hidden?: string; rawText?: string; asides?: unknown[]; tools?: Array<{ name: string; input: Record<string, unknown>; toolUseId: string; result?: string }> }

/**
 * The instant the server's records are dated from, taken once: a record reads the same whenever
 * it is asked for, also by a test that moves the clock (the minute turning).
 */
let epoch: number | null = null
const base = () => (epoch ??= Date.now())
const now = () => new Date(base()).toISOString()
const minutesAgo = (n: number) => new Date(base() - n * 60_000).toISOString()

/**
 * The time of a reading the server makes anew when it is asked: a second after the last such
 * reading. The records above read the same whenever they are asked for; a session's git status
 * and its budget do not: the real server reads the repos and prices the session again when asked
 * after a while, and its answer says when (`checkedAt`), also when it found nothing new. Every
 * step lets the panels' polls fall due (panel-rig.ts STEP_SPAN_MS), so a part of a panel that
 * draws for the time of a reading alone draws in every step, where nothing allows it. A new
 * poll's answer that carries the time of its reading takes it from here.
 */
let readings = 0
const readAt = () => new Date(base() + ++readings * 1_000).toISOString()

/**
 * A long transcript as the server reads it: a read holds its last `tail` rows, and one that asks for
 * turns (the chat's own) `older` rows above them as well, in one more window. `screen`: the saved
 * first screen (its rows as they were read then; none: the last rows as they are).
 */
export interface LongChat { tail: number; older: number; screen?: FakeRow[] }

export const net = {
  sessions: new Map<string, FakeSession>(),
  listeners: new Map<string, Set<(data: unknown) => void>>(),
  rpcs: [] as Array<{ method: string; payload: Record<string, unknown> }>,
  fetched: [] as string[],
  unknown: new Set<string>(),
  queueSeq: 0,
  /** The session whose task every chat's last answer names (a task link); the first other session where none is set. */
  linked: null as string | null,
  /** A session's history as a test sets it; six rows of its own where none is set (historyOf). */
  histories: new Map<string, FakeRow[]>(),
  /** A session whose transcript is too long to read whole (longAnswer); a history of its own is set too. */
  long: new Map<string, LongChat>(),
  /** The experiments the server's config holds: none until a test sets one. */
  experimental: {} as Record<string, boolean>,
  /** An answer waits for this first, by the request's address (none: it is answered at once). */
  hold: null as null | ((url: string) => Promise<void> | undefined),
  /** The `ui` block of the server's config: empty until a test sets a key or the page writes one. */
  ui: {} as Record<string, unknown>,
}

/** A made-up session: its task waters one bed of the garden. The task's id has a real id's shape, so a reference to it in a chat is a link. */
export function addSession(id: string, bed: string, shift = 0): FakeSession {
  // `shift`: a test that mounts more than one page gives each its own task ids.
  const n = net.sessions.size + 1 + shift
  const s: FakeSession = { id, taskId: `gardenb${n % 10}-${(0x0a00 + n).toString(16).padStart(4, '0')}`, title: `Water the ${bed} bed` }
  net.sessions.set(id, s)
  return s
}

export function resetNet(): void {
  net.sessions.clear()
  net.listeners.clear()
  net.rpcs.length = 0
  net.fetched.length = 0
  net.unknown.clear()
  net.queueSeq = 0
  net.linked = null
  net.histories.clear()
  net.long.clear()
  net.experimental = {}
  net.hold = null
  net.ui = {}
}

const recordOf = (s: FakeSession) => ({
  claudeSessionId: s.id, taskId: s.taskId, title: s.title, cwd: `/garden/${s.taskId}`, mode: 'default', engine: 'claude',
  process_status: 'stopped', work_status: 'agent_complete', startedAt: minutesAgo(90), lastActiveAt: minutesAgo(5), ...s.record,
})

/** The task a session works on, as the server lists it. */
export const taskOf = (s: FakeSession) => ({
  id: s.taskId, title: s.title, project: 'Garden', category: 'Garden', phase: 'IN_PROGRESS', status: 'in_progress',
  priority: 'none', source: 'local', created_at: minutesAgo(120), updated_at: minutesAgo(5), description: '', summary: '',
  note: '', subtasks: [], tags: [], session_ids: [s.id], session_id: s.id,
})

/** Six rows: three questions and three answers; the last answer names another task (a task link). */
const historyOf = (s: FakeSession) => Array.from({ length: 6 }, (_, i) => {
  const user = i % 2 === 0
  const other = (net.linked && net.linked !== s.id ? net.sessions.get(net.linked) : undefined) ?? [...net.sessions.values()].find((x) => x.id !== s.id)
  const link = i === 5 && other ? ` See <task-ref id="${other.taskId}" label="${other.title}"/>.` : ''
  return {
    role: user ? 'user' : 'assistant', msgId: `${s.id}-m${i}`, timestamp: minutesAgo(60 - i * 5),
    text: user ? `How much water for row ${i / 2 + 1} of ${s.title}?` : `Row ${(i - 1) / 2 + 1} gets two litres a day.${link}`,
  }
})

const TABLE: Record<string, () => unknown> = {
  '/api/apps': () => [],
  '/api/commands': () => ({ commands: [] }),
  '/api/skills': () => ({ skills: [] }),
  '/api/tasks/groups': () => ({ groups: [] }),
  '/api/hosts/status': () => ({ hosts: [] }),
  '/api/engines': () => ({ engines: [] }),
  '/api/notifications': () => ({ feed: [], unreadCount: 0 }),
  '/api/sessions/host-model-catalogs': () => ({ catalogs: {} }),
  '/api/routines': () => ({ jobs: [] }),
  '/api/focus/tiers': () => ({ tiers: [] }),
  '/api/focus/tasks': () => ({ pinned_tasks: [], focus_tasks: [], satellite_tasks: [], wait_tasks: [] }),
  '/api/tasks': () => ({ tasks: [...net.sessions.values()].map(taskOf), completedHidden: 0 }),
  '/api/subscription-limits': () => ({ hosts: [] }),
  // As the server answers it: the config under `config` (web/src/api/config.ts fetchConfig reads
  // that key). Answered as `{}` until 2026-12-22, every read of the config failed here, so no
  // switch of the `ui` block was ever read (web/src/hooks/ui-flag.ts) and what a row does once
  // one is could not be seen on this rig.
  '/api/config': () => ({ config: { ui: { ...net.ui }, ...(Object.keys(net.experimental).length ? { experimental: { ...net.experimental } } : {}) } }),
  // The drafts the server holds, asked for as the draft sync starts: none.
  '/api/drafts': () => ({ drafts: {} }),
  '/api/quiet': () => ({}),
  '/api/stt/status': () => ({}),
  '/api/v1/me/reply-language': () => ({}),
  '/api/v1/human-inbox': () => ({ items: [] }),
  '/api/v1/browser/view': () => ({}),
  '/api/sessions/status': () => ({}),
  '/api/page-visits': () => ({}),
  '/api/v1/tasks/meta/tag-display': () => ({}),
}

/** A long transcript's answers: its first screen, an older page (twenty turns before a row), a whole read's window. */
function longAnswer(set: FakeRow[], long: LongChat, q: URLSearchParams) {
  const shown = (rows: FakeRow[]) => (q.get('raw') === '1' ? rows : rows.map(({ rawText: _w, asides: _a, ...row }) => row))
  if (q.get('source') === 'streams') {
    const screen = long.screen ?? set.slice(-(long.tail + long.older))
    return { messages: shown(screen), total: screen.length, windowed: true, snapshot: minutesAgo(1), firstPaintSource: 'snapshot' }
  }
  if (q.has('before')) {
    const end = set.findIndex((r) => r.msgId === q.get('beforeId'))
    let start = Math.max(0, end)
    for (let turns = 0; start > 0 && turns < 20;) if (set[--start]!.role === 'user') turns++
    return { messages: shown(set.slice(start, Math.max(0, end))), reachedStart: start === 0 }
  }
  const held = long.tail + (Number(q.get('turns')) > 0 ? long.older : 0)
  const rows = set.slice(-Math.min(held, Number(q.get('tail')) || held))
  return { messages: shown(rows), total: rows.length, cursor: rows.length, windowed: true }
}

/**
 * A session's history: every row for the chat's own reads (with no `rawText` or `asides`), and for
 * the raw read (`raw=1`) the last `tail` rows with them, as the server answers it.
 */
function historyAnswer(s: FakeSession, q: URLSearchParams) {
  const set = net.histories.get(s.id)
  if (!set) { const messages = historyOf(s); return { messages, total: messages.length } }
  const long = net.long.get(s.id)
  if (long && !q.has('since')) return longAnswer(set, long, q)
  if (q.get('raw') !== '1') return { messages: set.map(({ rawText: _w, asides: _a, ...row }) => row), total: set.length }
  const tail = Number(q.get('tail'))
  const messages = tail > 0 ? set.slice(-tail) : set
  return { messages, total: set.length }
}

const SESSION_PARTS: Record<string, (s: FakeSession, q: URLSearchParams) => unknown> = {
  '': (s) => ({ session: recordOf(s) }),
  history: historyAnswer,
  workflow: () => ({}),
  'permission-decisions': () => ({ decisions: [] }),
  supervision: () => ({}),
  servers: () => ({ servers: [] }),
  // As a live session's CLI reported them (`source: 'cli'`): settled, so the composer asks once.
  // A list that is not settled is asked for again 3 s after the panel mounts, then at longer and
  // longer waits (useSlashCommands.ts), each a draw of that panel's own.
  'slash-commands': () => ({ items: [], source: 'cli', degraded: false }),
  cost: () => ({}),
  changes: (s) => ({ sessionId: s.id, groups: [], fileCount: 0, anyPartial: false, light: true }),
}

/** The git status of the sessions asked for: each one's repo clean on its branch, as just read. */
function gitStatusAnswer(q: URLSearchParams) {
  const checkedAt = readAt()
  const glances: Record<string, unknown> = {}
  for (const id of (q.get('ids') ?? '').split(',')) {
    const s = net.sessions.get(id)
    if (!s) continue
    glances[id] = {
      sessionId: id, changedFiles: 0, checkedAt,
      repos: [{ repoRoot: `/garden/${s.taskId}`, branch: 'main', head: 'abc1234', upstream: 'origin/main', ahead: 0, behind: 0, files: 0, untracked: 0, conflicted: 0, insertions: 0, deletions: 0 }],
    }
  }
  return { glances }
}

/** A session's budget: ten dollars, two spent, as just priced. */
const usageAnswer = (s: FakeSession) => ({
  sessionId: s.id, title: s.title, engine: 'claude', checkEverySec: 2, checkedAt: readAt(),
  budget: { limitUsd: 10, spentUsd: 2, state: 'active', reason: null, revision: 1, updatedAt: null },
  verifiedCostUsd: null, verifiedCalls: 0, unverifiedCalls: 0, byModel: [], byAgent: [],
})

function answer(url: string): unknown {
  const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]!
  if (path in TABLE) return TABLE[path]!()
  // A folder of the session's working directory (the Files view): there, and empty.
  if (path === '/api/files/list') return { path: new URLSearchParams(url.split('?')[1] ?? '').get('path') ?? '/', entries: [] }
  const sess = /^\/api\/sessions\/([^/]+)(?:\/(.+))?$/.exec(path)
  if (sess) {
    const s = net.sessions.get(decodeURIComponent(sess[1]!))
    const part = SESSION_PARTS[sess[2] ?? '']
    if (s && part) return part(s, new URLSearchParams(url.split('?')[1] ?? ''))
  }
  const task = /^\/api\/tasks\/([^/]+)$/.exec(path)
  if (task) {
    const s = [...net.sessions.values()].find((x) => x.taskId === decodeURIComponent(task[1]!))
    if (s) return { task: taskOf(s) }
  }
  if (path === '/api/sessions/git-status') return gitStatusAnswer(new URLSearchParams(url.split('?')[1] ?? ''))
  const usage = /^\/api\/usage\/sessions\/([^/]+)$/.exec(path)
  if (usage) {
    const s = net.sessions.get(decodeURIComponent(usage[1]!))
    return s ? usageAnswer(s) : null
  }
  if (/^\/api\/v1\/tasks\/[^/]+\/board\/owner$/.test(path)) return { open_subtasks: 0 }
  net.unknown.add(path)
  return {}
}

/**
 * `fetch`, answered from the table. An address the table does not know answers `{}` and is kept in
 * `net.unknown`. A write of the config's `ui` block is kept (the whole block, as the page sends it
 * to a server that does not merge), so a later read answers it.
 */
export const fakeFetch = async (input: unknown, init?: { method?: string; body?: unknown }): Promise<Response> => {
  const url = typeof input === 'string' ? input : String((input as { url?: string }).url ?? input)
  net.fetched.push(url)
  if (init?.method === 'PUT' && url.replace(/^https?:\/\/[^/]+/, '').split('?')[0] === '/api/config' && typeof init.body === 'string') {
    const sent = JSON.parse(init.body) as { ui?: Record<string, unknown> }
    if (sent.ui) net.ui = { ...sent.ui }
  }
  await net.hold?.(url)
  return new Response(JSON.stringify(answer(url)), { status: 200, headers: { 'content-type': 'application/json' } })
}

/** The socket: events go to whoever listens, RPCs are remembered and answered plainly. */
export const wsClient = new Proxy({}, {
  get: (_t, prop) => {
    if (prop === 'state') return 'connected'
    if (prop === 'onEvent') return (name: string, cb: (data: unknown) => void) => { (net.listeners.get(name) ?? net.listeners.set(name, new Set()).get(name)!).add(cb) }
    if (prop === 'offEvent') return (name: string, cb: (data: unknown) => void) => { net.listeners.get(name)?.delete(cb) }
    if (prop === 'sendRpc') return async (method: string, payload: Record<string, unknown> = {}) => {
      net.rpcs.push({ method, payload })
      if (method === 'session:get-queue') return { messages: [] }
      if (method === 'session:send') return { messageId: `qm-${++net.queueSeq}`, enqueuedAt: now() }
      return {}
    }
    return () => () => {}
  },
})

/** The server says something: every listener of the event hears it. */
export function emit(name: string, data: unknown): void {
  for (const cb of [...(net.listeners.get(name) ?? [])]) cb(data)
}
