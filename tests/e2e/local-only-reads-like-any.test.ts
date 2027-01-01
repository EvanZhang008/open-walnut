/**
 * A task marked local only (any `sync_hold`) is kept off outside services and nothing more: every other task of the user's
 * reads it, finds it, is told of it and writes on it as on an ordinary task, and no word or id of it reaches a sync plugin.
 *
 * What breaks without it: an agent told "kept private" works past the user's own decisions, asks again what was answered and
 * opens a second card for one matter (2026-12-31); and a lead that syncs hands the service its local-only subtask's title and
 * question inside its own status, or a parent freed by the user the title of a child that is still local only.
 *
 * L leads two children alike but for the mark: P (child H) local only, O (child K) ordinary. U is no kin. Each door is called
 * on O, then on P, and both answers must have one shape: the status, the code, what of that side's words shows, what changed in
 * the stores, the notes sent to other sessions. `must`: what O has to show, so two blind answers never pass as alike. The
 * plugin is a real one read from disk that keeps all it is handed: pushes, the poll's list, task events, its own reads.
 * Real: server, stores, routes, ops, plugin loader. Stood in for: the home, the CLI, the send into a session, the judge.
 * Made-up garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-local-only-like-any'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
const sent: Array<{ sid: string; text: string }> = []
vi.mock('../../src/core/session-message-queue.js', async (orig) => ({
  ...(await orig() as object),
  sendMessageToSession: vi.fn(async (sid: string, text: string) => { sent.push({ sid, text: String(text) }); return { queued: true } }),
}))

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProject, getTask, settleBackgroundPushes, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../src/core/org/reply-card.js'
import { resetThreadsHeldCacheForTests, threadsHeldFor, threadsHeldText } from '../../src/core/org/threads-held.js'
import { pendingRiding } from '../../src/core/sessions/status-riding.js'
import { prepareStartHints, previewNextSendHints } from '../../src/core/hints/hint-send.js'
import { buildSessionContext } from '../../src/core/sessions/session-context.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { SessionHealthMonitor } from '../../src/core/session-health-monitor.js'
import { setPrivacyJudgeForTest } from '../../src/core/private-tasks/privacy-judge.js'
import { settleSyncGates } from '../../src/core/private-tasks/sync-gate.js'
import { settleEditStops } from '../../src/core/private-tasks/edit-stop.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { executeOp } from '../../src/ops/index.js'

type Any = any
type Side = 'O' | 'P'
interface Got { status: number | string; text: string }
const SIDES: Side[] = ['O', 'P'], KID = { O: 'K', P: 'H' } as const
const PROJECT = 'Allotment', HOME_PROJECT = 'Kitchen', PLUGIN = 'gardenbook', KEY = '__localOnlyGardenbook'
const SIDS: Record<string, string> = Object.fromEntries(['L', 'P', 'H', 'O', 'K', 'U', 'C', 'N', 'S', 'B', 'J'].map((k, i) => [k, `${String(i + 1).padStart(8, '0')}-aaaa-4bbb-8ccc-000000000001`]))
const T: Record<string, string> = {}, TH: Record<string, string> = {}, MSG: Record<string, string> = {}
/** All the plugin was handed: [by which way, the whole of it as JSON]. */
const handed: Array<[string, string]> = []
const BOOK = {
  O: { task: 'Tulip bed', kid: 'Dig the bulb trench', title: 'Net over the young bulbs', ask: 'Cotton or nylon for the bulb net', desc: 'The squirrel dug up nine bulbs in October', tldr: 'Net must go on before the thaw', reply: 'Both nets hold; one rots in a year', his: 'The Wexley club wants the net green', o1: 'Cotton', o2: 'Nylon', note: 'The bulbs came from Haarlem', chat: 'The bulbs need three weeks of cold' },
  P: { task: 'Rose bed', kid: 'Dig the pond edge', title: 'Lid over the deep water', ask: 'Slate or wood for the pond lid', desc: 'The heron stands on the pond edge each morning', tldr: 'Lid must be picked before the frost', reply: 'Both lids fit; one lasts forty winters', his: 'The Oxbury club wants the lid mute', o1: 'Slate', o2: 'Wood', note: 'The pond plan is pinned in the shed', chat: 'The lilies need one yard of depth' },
} as const
/** Each side's words under one key, so what shows of one compares with the other's. */
const SAID = { O: new Map<string, string>(Object.entries(BOOK.O)), P: new Map<string, string>(Object.entries(BOOK.P)) }
/** A thread's name here by its id: both sides' ones share it. */
const NAME = new Map<string, string>()
const of = (o: string, p: string) => (s: Side): string => (s === 'P' ? p : o)
const sees = (s: Side, text: string): string[] => [...SAID[s]].filter(([, v]) => (/^\w+$/.test(v) ? new RegExp(`\\b${v}\\b`).test(text) : text.toLowerCase().includes(v.toLowerCase()))).map(([k]) => k).sort()
const json = (g: Got): Any => JSON.parse(g.text)
const held = async (k: string): Promise<unknown> => (await getTask(T[k]!) as Any).sync_hold

let base = ''
async function rest(who: string | null, method: string, p: string, body?: unknown): Promise<Got> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(who ? { 'x-walnut-caller-sid': SIDS[who]! } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, text: await res.text() }
}
async function op(who: string, name: string, args: Any): Promise<Got> {
  const r = await executeOp(name, args, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid: SIDS[who]!, forAgent: 'mcp' }) as Any
  return { status: r.ok ? 'ok' : 'refused', text: JSON.stringify(r) }
}
/** One that has to go through: what a test is set up with. */
const did = async (g: Promise<Got>): Promise<Any> => { const a = await g; expect(['ok', 200, 201], a.text.slice(0, 600)).toContain(a.status); return json(a) }
const threads = (task: string, th?: string) => `/api/v1/tasks/${T[task]}/threads${th ? `/${th}` : ''}`

/** Every thread and task as it is stored, under names both sides share. */
async function stored(): Promise<Map<string, Any>> {
  const out = new Map<string, Any>(), family: Record<string, string> = { O: 'X', P: 'X', K: 'Y', H: 'Y' }
  for (const k of ['L', 'U', 'C', 'O', 'K', 'P', 'H']) {
    for (const t of (await readThreads(T[k]!)).threads as Any[]) {
      const { updatedAt: _u, version: _v, ...row } = t
      // What was said and done, not the marks a write gets moments later: delivered, the task told of a close, when a default wait ends.
      out.set(`${k}/${t.id}`, { as: `${family[k] ?? k}/${NAME.get(t.id) ?? 'new'}`, ...row, messages: (t.messages ?? []).map((m: Any) => [m.id, m.text, (m.replies ?? []).map((r: Any) => [r.id, r.kind, r.text])]), snoozed: t.snoozed?.byDefault ? 'by default' : t.snoozed, closed: t.closed && { ...t.closed, told: undefined } })
    }
    const { title, project, parent_task_id, phase, description, note } = await getTask(T[k]!) as Any
    out.set(k, { as: family[k] ?? k, title, project, parent_task_id, phase, description, note })
  }
  return out
}
function changed(a: Map<string, Any>, b: Map<string, Any>): string[] {
  return [...new Set([...a.keys(), ...b.keys()])].flatMap((k) => {
    const x = a.get(k), y = b.get(k)
    if (!x || !y) return [`${x ? '-' : '+'}${(x ?? y).as}`]
    const f = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((n) => JSON.stringify(x[n]) !== JSON.stringify(y[n])).sort()
    return f.length ? [`${y.as}{${f.join()}}`] : []
  }).sort()
}
/** One door on both sides. `must`: what the ordinary side shows; 'any': O may be refused here, and then P is alike. */
async function both(door: string, who: string, run: (s: Side) => Promise<Got>, must: string[] | 'any' = []): Promise<void> {
  const shape = {} as Record<Side, Any>, body = {} as Record<Side, string>
  for (const s of SIDES) {
    const before = await stored(), from = sent.length, g = await run(s)
    const notes = sent.slice(from).filter((m) => ['L', 'U', 'C'].some((k) => SIDS[k] === m.sid)).map((m) => m.text)
    body[s] = g.text.slice(0, 500)
    shape[s] = { status: g.status, code: /"code":"([a-z_]+)"/.exec(g.text)?.[1], sees: sees(s, g.text), changed: changed(before, await stored()), notes: notes.flatMap((t) => sees(s, t)).sort() }
    expect.soft([g.text, ...notes].join('\n'), `${door} as ${who} on ${s}`).not.toMatch(/kept[ _-]private|nothing of it can be told/i)
  }
  expect.soft(shape.P, `${door} as ${who}: the local-only side answers as the ordinary one\n${body.O}\n${body.P}`).toEqual(shape.O)
  if (must === 'any') return
  expect.soft(['ok', 200, 201, 202], `${door} as ${who}: the ordinary side is answered\n${body.O}`).toContain(shape.O.status)
  expect.soft(shape.O.sees, `${door} as ${who}: the ordinary side shows it\n${body.O}`).toEqual(expect.arrayContaining(must))
}
/** The doors of one caller, each named by its own call. */
const doors = (who: string) => ({
  o: (name: string, args: (s: Side) => Any, must?: string[] | 'any') => both(`${name} ${JSON.stringify(args('P'))}`, who, (s) => op(who, name, args(s)), must),
  get: (p: (s: Side) => string, must?: string[] | 'any') => both(`GET ${p('P')}`, who, (s) => rest(who, 'GET', p(s)), must),
  put: (method: string, p: (s: Side) => string, b: (s: Side) => Any, must?: string[] | 'any') => both(`${method} ${p('P')} ${JSON.stringify(b('P'))}`, who, (s) => rest(who, method, p(s), b(s)), must),
})

async function task(k: string, title: string, over: Any = {}, by?: string): Promise<void> {
  const args = { title, project: PROJECT, ...over }
  T[k] = by ? (await did(op(by, 'task_create', { ...args, record_only: true }))).result.id : (await did(rest(null, 'POST', '/api/v1/tasks', args))).task.id
  await createSessionRecord(SIDS[k]!, T[k]!, PROJECT, WALNUT_HOME)
  await updateSessionRecord(SIDS[k]!, { process_status: 'idle' } as never)
  await updateTaskRaw(T[k]!, { threads_on: true, phase: 'IN_PROGRESS', session_id: SIDS[k] } as never, { source: 'test' })
  ;(sessionRunner as Any).sessions.set(SIDS[k], { sessionId: SIDS[k], askSideQuestion: async () => '', detach: () => {}, kill: () => {}, get active() { return false } })
}
async function open(who: string, name: string, args: Any): Promise<string> {
  const id = (await did(op(who, 'thread_create', { from: 'node', state: 'answered', description: 'Look after it.', request: { title: args.title }, ...args }))).result.thread.id
  NAME.set(id, name)
  return id
}
/** A thread of side `s` for a door that changes it, its words its own. */
async function fresh(s: Side, tag: string): Promise<string> {
  const w = { title: of(`Bird scarer ${tag}`, `Frost cloth ${tag}`)(s), tldr: of(`Scarer ${tag} fell in the wind`, `Cloth ${tag} is short by a yard`)(s), reply: of(`Sparrows of ${tag} sat right on it`, `The ${tag} herbs froze twice under it`)(s) }
  for (const [k, v] of Object.entries(w)) SAID[s].set(`${tag} ${k}`, v)
  return open(s, tag, w)
}
async function decision(s: Side, tag: string): Promise<{ id: string; pick: string }> {
  const id = await fresh(s, tag), [a, b] = [of('Bell', 'Larch')(s), of('Mirror', 'Cedar')(s)], pick = `${a}${tag}`
  SAID[s].set(`${tag} ask`, `${a} or ${b} for ${tag}`).set(`${tag} pick`, pick)
  await did(op(s, 'thread_update', { id, needs: 'you', ask: `${a} or ${b} for ${tag}?`, reply: `Both would do for ${tag}, ${a} costs less.`, user_kind: 'user_own', user_kind_why: 'a pick of garden material', options: [{ label: pick, recommended: true }, { label: `${b}${tag}` }] }))
  return { id, pick }
}
const pair = async <X>(make: (s: Side) => Promise<X>): Promise<Record<Side, X>> => ({ O: await make('O'), P: await make('P') })
const settle = async (): Promise<void> => {
  for (let i = 0; i < 2; i++) { await syncUserStatuses(null, Date.now() + 60_000); await settleUserStatusSync(); await settleSyncGates(); await settleBackgroundPushes(); await settleEditStops() }
}
/** The plugin has read its list once more since now. */
const polled = async (): Promise<void> => { const from = handed.length; await vi.waitFor(() => expect(handed.slice(from).filter(([w]) => w === 'read:children').length).toBeGreaterThan(1), { timeout: 30_000, interval: 100 }) }

beforeAll(async () => {
  vi.stubEnv('WALNUT_SYNC_FIRST_TICK_MS', '300')
  Object.assign(globalThis, { [KEY]: { handed, lead: '' } })
  const dir = path.join(WALNUT_HOME, 'plugins', PLUGIN), chats = path.join(CLAUDE_HOME, 'projects', WALNUT_HOME.replace(/[^A-Za-z0-9]/g, '-'))
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }); await fs.mkdir(dir, { recursive: true }); await fs.mkdir(chats, { recursive: true })
  await fs.writeFile(path.join(WALNUT_HOME, 'config.yaml'), JSON.stringify({ plugins: { [PLUGIN]: { enabled: true, sync_interval_ms: 1_500 } }, experimental: LIVE_THREADS_FLAGS }))
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({ id: PLUGIN, name: 'Garden Book', version: '1.0.0', apiVersion: 1, engines: { walnut: '>=0.0.0' }, server: 'server.mjs' }))
  await fs.writeFile(path.join(dir, 'server.mjs'), `
const own = globalThis.${KEY}; let n = 0;
const keep = (way, v) => { own.handed.push([way, JSON.stringify(v) ?? '']); };
const names = ['deleteTask', 'updateTitle', 'updateDescription', 'updateSummary', 'updateNote', 'updateConversationLog', 'updatePriority', 'updatePhase',
  'updateDueDate', 'updateProject', 'updateDependencies', 'associateSubtask', 'disassociateSubtask'];
export function activate(walnut) {
  walnut.registry.extIndex({ source: '${PLUGIN}', paths: [{ key: 'id', json: '$."${PLUGIN}".id', unique: true }] });
  walnut.registry.sync({
    ...Object.fromEntries(names.map((m) => [m, async (...a) => keep('push:' + m, a)])),
    createTask: async (t) => { keep('push:createTask', t); return { ${PLUGIN}: { id: 'g-' + (++n) } }; },
    pushTask: async (...a) => { keep('push:pushTask', a); return { serverTimestamp: new Date().toISOString() }; },
    async syncPoll(ctx) {
      keep('poll', ctx.getTasks());
      keep('read:list', await walnut.tasks.list({})); keep('read:folders', await walnut.tasks.folders());
      if (own.lead) { keep('read:get', await walnut.tasks.get(own.lead)); keep('read:children', await walnut.tasks.children(own.lead)); }
    },
  });
  walnut.events.on(['task:', 'thread', 'session:', 'org:'], (e) => keep('event:' + e.name, e.data));
}
`)
  vi.spyOn(sessionRunner as Any, 'processNext').mockResolvedValue(undefined)
  vi.spyOn(SessionHealthMonitor.prototype, 'start').mockImplementation(() => {})
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  setPrivacyJudgeForTest(async () => ({ private: false, reason: 'garden work' }))
  await ensureProject(PROJECT, PLUGIN); await ensureProject(HOME_PROJECT, 'local')
  await task('L', 'Mend the fence'); await task('U', 'Paint the shed'); await task('C', 'Buy fence nails', {}, 'L')
  Object.assign((globalThis as Any)[KEY], { lead: T.L })
  for (const s of SIDES) {
    const b = BOOK[s]
    await task(s, b.task, s === 'P' ? { local: true } : {}, 'L'); await task(KID[s], b.kid, {}, s)
    await did(op(s, 'task_note_write', { id: T[s], content: `## Plan\n${b.note}.` }))
    TH[s] = await open(s, 'own', { title: b.title, text: 'Looking at it now.', state: 'working', description: `${b.desc}, so it must hold.`, tldr: b.tldr })
    MSG[s] = (await did(rest(null, 'POST', threads(s), { thread: TH[s], text: `${b.his}.` }))).message.id
    await did(op(s, 'thread_update', { id: TH[s], needs: 'you', ask: `${b.ask}?`, reply: `${b.reply}, the other nine.`, user_kind: 'user_own', user_kind_why: 'A pick of garden material', options: [{ label: b.o1, recommended: true }, { label: b.o2 }], add_tasks: [T[KID[s]]] }))
    // Its chat, as the CLI keeps it.
    const line = (n: number, role: string, content: unknown) => JSON.stringify({ type: role, uuid: `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4222-8333-44444444444${s === 'O' ? 1 : 2}`, parentUuid: null, sessionId: SIDS[s], cwd: WALNUT_HOME, timestamp: new Date().toISOString(), isSidechain: false, userType: 'external', message: { role, content, ...(role === 'assistant' ? { id: `m-${s}`, model: 'mock', type: 'message', stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } : {}) } })
    await fs.writeFile(path.join(chats, `${SIDS[s]}.jsonl`), `${line(1, 'user', 'How is the bed?')}\n${line(2, 'assistant', [{ type: 'text', text: `${b.chat}.` }])}\n`)
  }
  TH.L = await open('L', 'th-L', { title: 'Fence posts', reply: 'Six posts are rotten.', tldr: 'Six posts to change' })
  TH.U = await open('U', 'th-U', { title: 'Shed paint', reply: 'Two coats are on.', tldr: 'Two coats' })
  await settle()
  expect(await Promise.all(['P', 'H', 'O', 'K', 'L'].map(async (k) => !!await held(k))), 'P and its child are local only, the rest are not').toEqual([true, true, false, false, false])
}, 400_000)
afterAll(async () => {
  setPrivacyJudgeForTest(null); await stopServer(); vi.unstubAllEnvs(); Reflect.deleteProperty(globalThis, KEY)
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
}, 60_000)

describe.each(['L', 'U'])('another task reads it like any other: %s', (who) => {
  const { o, get } = doors(who), WHOLE = ['title', 'ask', 'desc', 'reply', 'his', 'o1', 'o2']
  it('one thread, by every page and name', async () => {
    for (const more of [() => ({}), (s: Side) => ({ task: T[s] }), (s: Side) => ({ task: T[KID[s]] })]) await o('thread_get', (s) => ({ id: TH[s], ...more(s) }), WHOLE)
    await o('thread_get', (s) => ({ id: TH[s], message: MSG[s] }), ['his']); await o('thread_get', (s) => ({ id: TH[s], unread: true }), ['title'])
    for (const page of [() => who, (s: Side) => s, (s: Side) => KID[s]]) await get((s) => threads(page(s), TH[s]), WHOLE)
    await get((s) => `${threads(who, TH[s])}?owner=${T[s]}`, WHOLE)
    for (const q of ['', `?viewer=${T[who]}`]) await get((s) => `/api/v1/threads/${TH[s]}/holder${q}`, ['title'])
  })
  it('the lists', async () => {
    for (const args of [{}, { closed: true, bodies: true }, { state: 'needs' }, { task: T.L }]) await o('thread_list', () => args, args.task && who === 'L' ? 'any' : who === 'L' || args.task ? ['title'] : [])
    await o('thread_list', (s) => ({ ids: [TH[s]] })); await o('thread_list', (s) => ({ task: T[s] }), ['title']); await o('thread_list', (s) => ({ task: T[KID[s]] }))
    for (const q of ['', '?open=1', '?closed=1', '?lines=1', '?answer_max=50']) { await get(() => `${threads(who)}${q}`); await get((s) => `${threads(s)}${q}`, q === '?closed=1' ? [] : ['title']) }
  })
  it('what its session is told: the held list, its start, its next message, its prompt', async () => {
    resetThreadsHeldCacheForTests()
    const say = (what: string, text: () => Promise<unknown>, must?: string[]) => both(what, who, async () => ({ status: 'ok', text: String(await text()) }), must)
    await say('threads held', async () => threadsHeldText((await threadsHeldFor(await getTask(T[who]!) as Any))!), who === 'L' ? ['title'] : [])
    await say('start hints', async () => JSON.stringify((await prepareStartHints({ taskId: T[who], message: 'Go on.' } as never) as Any).data), who === 'L' ? ['title'] : [])
    await say('next message', async () => JSON.stringify(await previewNextSendHints(SIDS[who]!, null)))
    await say('its prompt', async () => (await buildSessionContext(T[who]!)).systemPrompt)
  })
  it('search', async () => {
    const found = (q: string, types: string, id: string) => vi.waitFor(async () => expect((await rest(null, 'GET', `/api/v1/search?q=${q}&types=${types}&semanticWaitMs=0`)).text).toContain(id), { timeout: 30_000, interval: 300 })
    for (const s of SIDES) { await found(of('Wexley', 'Oxbury')(s), 'thread', TH[s]!); await found(of('tulip', 'rose')(s), 'task', T[s]!) }
    for (const [q, types, must] of [[of('net', 'lid'), 'thread', ['title']], [of('squirrel', 'heron'), 'thread', []], [of('Wexley', 'Oxbury'), 'thread', ['his']], [of('tulip', 'rose'), 'task', ['task']]] as const) {
      await o('search', (s) => ({ q: q(s), types }), 'any'); await o('search', (s) => ({ q: q(s) }))
      await get((s) => `/api/v1/search?q=${q(s)}&types=${types}&semanticWaitMs=0`, [...must]); await get((s) => `/api/v1/search?q=${q(s)}&semanticWaitMs=0`)
    }
    await get((s) => `/api/search?q=${of('net', 'lid')(s)}&types=thread&semanticWaitMs=0&within=${T[s]}`)
  })
  it('the task itself, in every list', async () => {
    await o('task_get', (s) => ({ id: T[s] }), ['task', 'note']); await o('task_get', (s) => ({ id: T[s], fields: ['note', 'description', 'summary'], _full: true }), ['note'])
    await o('task_get', (s) => ({ id: T[KID[s]] }), ['kid']); await o('task_get', () => ({ id: T.L })); await o('task_get_bulk', (s) => ({ ids: [T[s], T[KID[s]]] }), ['task', 'kid'])
    await o('task_list', () => ({ scope: 'all' }), ['task', 'kid']); await o('task_list', (s) => ({ q: of('tulip', 'rose')(s) }), ['task'])
    await o('task_history', (s) => ({ id: T[s] }), ['chat']); await get((s) => `/api/sessions/${SIDS[s]}/history`, ['chat']); await o('task_sessions', (s) => ({ id: T[s] }))
    for (const at of ['/api/v1/tasks', '/api/tasks']) { await get(() => at, ['task']); await get((s) => `${at}/${T[s]}`, ['task']) }
    await o('board_get', (s) => ({ task: T[s] }), 'any'); await o('open_items', () => ({ full: true }), who === 'L' ? ['title'] : [])
    for (const name of ['org_get', 'project_list', 'walnut_status', 'open_items']) await o(name, () => ({}))
  })
  it('status rows and counts', async () => {
    for (const s of SIDES) await did(rest(null, 'PATCH', threads(s, TH[s]), { watch: true }))
    await get(() => `/api/v1/tasks/${T.L}/threads-watched`, ['title']); await get((s) => `/api/v1/tasks/${T[s]}/threads-watched`)
    for (const s of SIDES) await did(rest(null, 'PATCH', threads(s, TH[s]), { watch: false }))
    await get((s) => `/api/v1/thread-states?ids=${T[s]}`, ['title']); await get((s) => `/api/v1/thread-refs?ids=${TH[s]}&viewer=${T[who]}`); await get((s) => `/api/v1/thread-note-count?task=${T[s]}`)
    await get((s) => `/api/v1/tasks/${T[s]}/card-seen`); await o('thread_benchmark', (s) => ({ task: T[s], run: true }))
    for (const at of ['/api/v1/me/open?full=true', '/api/v1/me', '/api/v1/asks']) await get(() => at)
  })
  it('the live socket', async () => {
    const got: string[] = [], ws = new WebSocket(`${base.replace('http', 'ws')}/ws`, { headers: { 'x-walnut-caller-sid': SIDS[who]! } })
    ws.on('message', (d) => got.push(String(d)))
    await new Promise<void>((r, j) => { ws.once('open', () => r()); ws.once('error', j) })
    for (const s of SIDES) SAID[s].set(`live ${who}`, of(`Bird scarer noted for ${who}`, `Frost cloth noted for ${who}`)(s))
    const heard = (name: string, args: (s: Side) => Any, sign: (s: Side) => string, must?: string[]) => both(`socket, ${name}`, who, async (s) => {
      const from = got.length; await did(op(s, name, args(s)))
      await vi.waitFor(() => expect(got.slice(from).join('\n')).toContain(sign(s)), { timeout: 10_000 })
      return { status: 'ok', text: got.slice(from).filter((f) => f.includes(sign(s))).slice(0, 1).join('\n') }
    }, must)
    await heard('thread_update', (s) => ({ id: TH[s], tldr: `${BOOK[s].tldr}, seen by ${who}` }), (s) => TH[s]!)
    await heard('task_update', (s) => ({ id: T[s], description: SAID[s].get(`live ${who}`) }), (s) => SAID[s].get(`live ${who}`)!, [`live ${who}`])
    ws.close()
  })
})

describe.each(['L', 'U'])('another task writes on it like any other: %s', (who) => {
  const { o, put } = doors(who)
  /** Two threads of the caller's own, one for each side, unlike enough to be two matters. */
  const mine = (name: string, a: string, b: string) => pair((s) => open(who, name, { title: `${of(a, b)(s)} by ${who}`, reply: `${of(a, b)(s)} needs work.`, tldr: of(a, b)(s) }))
  const read = (id: Record<Side, string>, must?: string[]) => o('thread_get', (s) => ({ id: id[s] }), must)
  it('on a decision that waits for the user', async () => {
    const d = await pair((s) => decision(s, `plain${who}`)), e = await pair((s) => decision(s, `over${who}`))
    const upd = (x: typeof d, args: Any, must?: 'any') => o('thread_update', (s) => ({ id: x[s].id, ...args }), must)
    const link = (n: number) => [{ kind: 'link', ref: `https://example.com/fence${n}`, title: `Fence plan ${n}` }]
    await upd(d, { tldr: 'Looked at' }); await put('PATCH', (s) => threads(who, d[s].id), () => ({ latest: 'Looked at again' }))
    await upd(d, { artifacts: link(1) }); await put('POST', () => '/api/v1/org/thread-items', (s) => ({ node: T[who], thread: d[s].id, artifacts: link(2) }))
    await upd(d, { add_tasks: [T[who]] }); await o('thread_get', (s) => ({ id: d[s].id }), [`plain${who} title`, `plain${who} ask`]); await o('thread_list', () => ({}))
    await upd(d, { drop_tasks: [T[who]] }); await put('PATCH', (s) => threads(who, d[s].id), (s) => ({ tasks: [T[who], T[KID[s]]] })); await upd(d, { watch: true }, 'any')
    await upd(d, { user_words: 'Take the second one', decision: 'ask-zzzz9999' }, 'any')
    await o('thread_file', (s) => ({ thread: d[s].id, text: `A note by the ${who} post: measure it twice.` })); await put('POST', () => threads(who), (s) => ({ thread: d[s].id, text: `A note by the ${who} gate: measure it thrice.` }))
    await o('thread_file', (s) => ({ thread: d[s].id, text: 'Take the second one', answers: true })); await upd(e, { state: 'done', reply: 'The fence is up.' })
    for (const args of [{ close: 'acked', close_why: 'over' }, { reopen: true }, { ask_owner: T[who] }, { request: { in: '#99', title: 'Lids' } }, { outdated: 'The weather turned.' }]) await upd(e, args, 'any')
  })
  it('takes and gives: merge each way, split, move, undo', async () => {
    const a = await pair((s) => fresh(s, `into${who}`)), to = await mine('mine', 'Rail bolt', 'Gate hinge')
    await o('thread_update', (s) => ({ id: a[s], merge_into: to[s], left_open: 'none' })); await read(to, [`into${who} tldr`]); await read(a); await doors(who).get((s) => `/api/v1/threads/${a[s]}/holder`)
    const b = await pair((s) => fresh(s, `gave${who}`)), from = await mine('mine2', 'Wire knot', 'Latch spring')
    await o('thread_update', (s) => ({ id: from[s], merge_into: b[s], left_open: 'none' })); await read(b, [`gave${who} reply`]); await read(from)
    const c = await pair((s) => fresh(s, `split${who}`)), msg = await pair(async (s) => (await did(rest(null, 'POST', threads(s), { thread: c[s], text: of('Nets', 'Lids')(s) }))).message.id)
    await o('thread_split', (s) => ({ id: c[s], message: msg[s] }))
    const m = await pair((s) => fresh(s, `moved${who}`)), back = await mine('back', 'Slat edge', 'Post cap')
    await o('thread_move', (s) => ({ id: m[s], to: T[who] })); await read(m, [`moved${who} reply`]); await doors(who).get((s) => threads(s))
    await put('POST', (s) => `${threads(who, m[s])}/undo`, () => ({ kind: 'move', at: new Date().toISOString() }), 'any'); await o('thread_move', (s) => ({ id: back[s], to: T[s] })); await read(back)
  })
  it('compacts, replaces, groups, hands on', async () => {
    const c = await pair(async (s) => { const id = await fresh(s, `compact${who}`); await did(op(s, 'thread_update', { id, reply: 'It came on Monday.', state: 'done' })); return id })
    await o('thread_compact', (s) => ({ thread: c[s], keep: 'apart' }), 'any'); await o('thread_compact', (s) => ({ thread: c[s], keep: 'combined', text: 'One line from the fence.' }), 'any')
    const d = await pair((s) => decision(s, `super${who}`)), p = await pair((s) => fresh(s, `group${who}`)), kind = { user_kind: 'user_own', user_kind_why: 'a pick of fence material' }
    await o('thread_create', (s) => ({ from: 'node', title: of('Shed floor', 'Fence stain')(s) + ` ${who}`, reply: of('Tile or board fit.', 'Oil or wax fit.')(s), needs: 'you', ...kind, options: of('Tile Board', 'Oil Wax')(s).split(' ').map((label) => ({ label })), request: { title: of('Floor', 'Stain')(s) }, supersedes: [d[s].id] }))
    await o('thread_parent', (s) => ({ name: `Garden ${of('west', 'east')(s)} ${who}`, threads: [p[s], TH[who]] }), 'any'); await o('thread_update', (s) => ({ id: p[s], branch_of: TH[who] }), 'any')
    await o('task_send', (s) => ({ to: T.C, text: `Look at this card too, ${of('second', 'first')(s)}.`, thread: p[s], expect_reply: false }))
    await o('task_create', (s) => ({ title: `${of('Sand the rail', 'Oil the gate')(s)} ${who}`, project: PROJECT, record_only: true, thread: p[s] }))
    await o('human_inbox_send', (s) => ({ subject: `Fence news ${of('two', 'one')(s)} ${who}`, markdown: 'The fence stands.', type: 'info', user_asked: true, thread: p[s] }))
    await o('thread_create', (s) => ({ from: 'node', title: `${of('Rail length', 'Gate weight')(s)} ${who}`, reply: of('It is long.', 'It is heavy.')(s), state: 'answered', request: { title: 'Size' }, task: T[s] }))
    const drop = () => op(who, 'thread_update', { id: TH[who], ask_owner: '', drop_tasks: [T.O, T.P] })
    for (const args of [(s: Side) => ({ add_tasks: [T[s]] }), (s: Side) => ({ ask_owner: T[s] })]) { await both(`my thread ${JSON.stringify(args('P'))}`, who, async (s) => { const g = await op(who, 'thread_update', { id: TH[who], ...args(s) }); await drop(); return g }, 'any') }
  })
  it('by the card lines of a reply', async () => {
    for (const [tag, line] of Object.entries({ state: 'state="done"', latest: 'state="wip" latest="Fence crew looked"', needs: 'needs="you" ask="Is it over?" options="Yes; No" kind="user_own" why="his herbs"', merge: `merge="${TH[who]}"` })) {
      const t = await pair((s) => fresh(s, `line${tag}${who}`))
      await both(`card line ${line}`, who, async (s) => { resetHeldCards(); return { status: 'ok', text: JSON.stringify(await applyReplyCards({ task: await getTask(T[who]!), sessionId: SIDS[who]!, reply: `The crew looked at it.\n\n<walnut-card thread="${t[s]}" ${line}/>` } as Any)) } })
      await read(t); if (tag === 'merge') await o('thread_get', () => ({ id: TH[who] }))
    }
  })
  it('on the task: a note entry, its description, a message, a watch, a question pointed at its card', async () => {
    const d = await pair((s) => decision(s, `point${who}`))
    await o('task_note_write', (s) => ({ id: T[s], content: `The fence is done, says ${who}.`, mode: 'append' })); await o('task_update', (s) => ({ id: T[s], description: `Written by ${who}.` }))
    await o('task_send', (s) => ({ to: T[s], text: `The fence is up, says ${who}.`, expect_reply: false })); await o('task_watch', (s) => ({ id: T[s], every: '30m' }))
    const report = (r: Any) => op(who, 'task_report_set', { id: T[who], report: r })
    await both('task_report_set same_as', who, async (s) => {
      const g = await report({ state: 'needs', ask: of('Which pole for the net?', 'Which wood for the lid frame?')(s), user_kind: 'user_own', user_kind_why: 'a pick of garden material', ask_more: 'I recommend the heavier one.', same_as: d[s].id })
      await did(report({ state: 'working', next: 'Setting posts.' })); return g
    }, who === 'L' ? [] : 'any')
  })
})

it('a session merges an ordinary task away, never a local-only one: a merge would take the mark off', async () => {
  const made = await pair(async (s) => (await did(op('L', 'task_create', { title: of('Currant hedge', 'Gooseberry hedge')(s), project: PROJECT, record_only: true, ...(s === 'P' ? { local: true } : {}) }))).result.id as string)
  const merge = (s: Side) => rest('L', 'POST', `/api/tasks/${T.L}/merge`, { victim_ids: [made[s]] })
  expect(json(await merge('O'))).toMatchObject({ merged: 1 }); await expect(getTask(made.O)).rejects.toThrow()
  const no = await merge('P')
  expect([no.status, json(no).error.code]).toEqual([403, 'kept_private'])
  expect(json(no).error.message).toMatch(/stays off outside services, and a merge would take that mark off\. Only the user merges it, on the page/)
  expect((await getTask(made.P) as Any).sync_hold, 'it is there, marked as before').toBeTruthy()
})

it('the lead is told when the user answers it, when it writes the lead\'s thread and when it completes', async () => {
  const d = await pair((s) => decision(s, 'told')), { o } = doors('L')
  const told = (what: string, act: (s: Side) => Promise<unknown>, must?: string[]) => both(`note to the lead: ${what}`, 'L', async (s) => {
    const was = pendingRiding(SIDS.L!)?.text; await act(s); await settle()
    await vi.waitFor(() => expect(pendingRiding(SIDS.L!)?.text).not.toBe(was), { timeout: 15_000 })
    return { status: 'ok', text: pendingRiding(SIDS.L!)!.text }
  }, must)
  await told('he answers on its page', async (s) => {
    const t = (await readThreads(T[s]!)).threads.find((x) => x.id === d[s].id) as Any
    await did(rest(null, 'POST', threads('L'), { thread: d[s].id, text: d[s].pick, ask_id: t.askId, threadPick: d[s].pick, threadDrewTo: new Date().toISOString(), owner: T[s] }))
  })
  await told('it writes the lead\'s thread', (s) => did(op(s, 'thread_update', { id: TH.L, tldr: `Posts to change, says the ${of('second', 'first')(s)}` })))
  // A task is done once nothing of it waits on him: he answers each question its cards still ask.
  for (const s of SIDES) for (const t of (await readThreads(T[s]!)).threads as Any[]) {
    if (t.options?.length) await did(rest(null, 'POST', threads('L'), { thread: t.id, text: t.options[0].label, ask_id: t.askId, threadPick: t.options[0].label, threadDrewTo: new Date().toISOString(), owner: T[s] }))
  }
  await settle()
  await both('it completes', 'L', async (s) => { await did(op(s, 'task_complete', { id: T[s], result: 'The bed is done.', force: true, reason: 'The bed is closed for the winter.' })); await settle(); return { status: 'ok', text: pendingRiding(SIDS.L!)?.text ?? '' } })
  await o('thread_get', (s) => ({ id: TH[s] }), ['title', 'o1']); await o('thread_list', () => ({ closed: true })); await o('task_get', () => ({ id: T.L }))
})

it('no word or id of it reaches the sync plugin: not on its lead\'s row, not moved to a project that syncs, not once its parent is freed', async () => {
  const status = async (k: string): Promise<string> => JSON.stringify((await getTask(T[k]!) as Any).user_status ?? null)
  const ways = (words: string): string[] => [...new Set(handed.filter(([, t]) => t.includes(words)).map(([w]) => w.split(':')[0]!))].sort()
  const hidden = { lead: 'Saffron tin place', ask: 'Tin or jar for saffron', desc: 'Saffron must stay dry', child: 'Quince shelf list' }
  for (const [k, v] of Object.entries(hidden)) SAID.P.set(`hidden ${k}`, v)
  await task('N', 'Dig the leek row'); await task('S', hidden.lead, { local: true }, 'N'); Object.assign((globalThis as Any)[KEY], { lead: T.N })
  await did(op('S', 'task_update', { id: T.S, description: hidden.desc }))
  await did(op('S', 'task_report_set', { id: T.S, report: { state: 'needs', ask: `${hidden.ask}?`, ask_kind: 'single', ask_options: ['Tin', 'Jar'], user_kind: 'user_own', user_kind_why: 'a pick of leek storage' } })); await settle()
  expect(await status('N'), 'the lead\'s own status quotes it, or this proves nothing').toContain(hidden.ask)
  await did(rest(null, 'PATCH', `/api/v1/tasks/${T.N}`, { description: 'Leeks in two rows' })); await settle(); await polled()
  expect(ways('Leeks in two rows'), 'the lead goes out by every way').toEqual(['event', 'poll', 'push', 'read'])

  for (const project of [HOME_PROJECT, PROJECT]) { await did(rest(null, 'PATCH', `/api/v1/tasks/${T.S}`, { project })); await settle(); expect(await held('S'), `in ${project}`).toBeTruthy() }
  await did(rest(null, 'PATCH', `/api/v1/tasks/${T.S}`, { phase: 'COMPLETE' }))

  await task('B', 'Pear cellar plan', { local: true }); await task('J', hidden.child, { local: true }, 'B'); await settle()
  expect(await status('B'), 'the parent\'s own status names its child').toContain(hidden.child)
  await did(rest(null, 'POST', `/api/v1/tasks/${T.B}/sync-to-project`, {})); await settle(); await polled()
  expect(ways('Pear cellar plan'), 'the freed parent goes out').toEqual(expect.arrayContaining(['poll', 'push']))

  for (const k of ['P', 'H', 'S', 'J']) expect(await held(k), `${k} is still local only`).toBeTruthy()
  // The ids a task depends on go by choice (private-tasks/sync-task-fields.ts).
  const out = handed.map(([way, t]) => [way, t.replace(/"(depends_on|dependsOn)":\[[^\]]*\]/g, '')] as const), ids = [...['P', 'H', 'S', 'J'].map((k) => T[k]!), TH.P!]
  expect.soft(new Set(out.flatMap(([way, t]) => [...sees('P', t).map((w) => `${w} by ${way}`), ...ids.filter((id) => t.includes(id)).map((id) => `${id} by ${way}`)]))).toEqual(new Set())
  expect.soft(new Set(out.filter(([, t]) => /"(user_status|asks|status_report|work_words)":/.test(t)).map(([way]) => way)), 'no status words at all').toEqual(new Set())
  expect(ways(BOOK.O.task), 'the ordinary twin goes out by every way').toEqual(['event', 'poll', 'push', 'read'])
})
