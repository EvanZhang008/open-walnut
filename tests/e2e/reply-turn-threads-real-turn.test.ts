/**
 * A reply linked to the threads its turn wrote, through a REAL session turn (experiment
 * reply_turn_threads; src/core/org/turn-wrote.ts, reply-thread-index.ts). The other e2e file of this
 * feature (reply-turn-threads.test.ts) writes the chat rows by hand; here every row is the session's:
 * the lead's session runs on the mock daemon and the mock CLI, a peer task's note reaches it through
 * task_send, the turn calls a thread op in its shell (the mock's `op-hold-turn`), the test plays that
 * Bash call by running the op through its real route as the session (executeOp with its session id,
 * as `walnut tools call` does), the turn says its final words and ends through the real turn end, and
 * the history routes serve the rows the CLI's transcript holds.
 *
 *   1. a peer note's turn that answers a thread: the turn's last words carry `wrote` with that thread,
 *      and no other row carries it; the phone's history read carries no `wrote` at all;
 *   2. a peer note sent while that turn's call runs (taken mid-turn): the line is on the final words;
 *   3. a turn that writes nothing shows no line; two writing turns back to back (inside the op rule's
 *      window, turn-wrote.ts): each line is on its own turn's reply or absent, never on the other's;
 *   4. the thread moved to another node after the turn: the row names where it lives now, or nothing;
 *      never a dead id;
 *   5. the switch off: no `wrote` anywhere, and the write stores no mark.
 * The calls carry no call id, so each mark is placed by the op rule: a call of the same op by another
 * turn within its window places it nowhere. The other writing turns are spaced past that window.
 * Only the Claude CLI is mocked (the mock daemon spawns tests/providers/mock-claude.mjs).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { untilSessionSettled } from '../helpers/session-settled.js'
import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-turn-threads-real'))

import { CLAUDE_HOME, WALNUT_HOME } from '../../src/constants.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { createMockDaemon, type MockDaemon } from '../helpers/mock-daemon.js'
import { executeOp } from '../../src/ops/index.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { ReplyThread } from '../../src/core/org/reply-thread.js'
import { MARK_SLACK_MS, OP_ROW_SLACK_MS } from '../../src/core/org/turn-wrote.js'

const MOCK_CLI = path.resolve(import.meta.dirname, '../providers/mock-claude.mjs')
const ENV_KEYS = ['WALNUT_HOME_OVERRIDE', 'MOCK_CLAUDE_PERSIST_DIR', 'MOCK_CLAUDE_PERSIST_ALL', 'WALNUT_THREAD_JOIN_SECS', 'WALNUT_THREAD_REOPEN_SECS'] as const
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {}
const PEER_SID = '55555555-4444-4555-8666-777777777777'

let server: HttpServer
let base = ''
let daemon: MockDaemon
let leadId = ''
let orchardId = ''
let sid = ''
let holdDir = ''

interface Row { role: string; text?: string; tools?: Array<{ name: string }>; thread?: ReplyThread; wrote?: ReplyThread[] }

async function until<T>(what: string, probe: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  let v = await probe()
  while (!ok(v) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100))
    v = await probe()
  }
  if (!ok(v)) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(v)?.slice(0, 400)}`)
  return v
}

async function setFlags(turnThreads: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { reply_thread_line: true, reply_turn_threads: turnThreads, threads_reply_tag: true, threads_kept_by_walnut: true } }) })
  expect(put.status).toBe(200)
}

/** An op as a session's `walnut tools call` runs it: its route, with that session's id. */
async function asSession(callerSid: string, op: string, args: Record<string, unknown>): Promise<string> {
  const out = await executeOp(op, args, { apiBase: base, origin: '__local__', callerMode: 'session', callerSid })
  expect(out.ok, `${op}: ${out.ok ? '' : out.message}`).toBe(true)
  return JSON.stringify(out.ok ? out.result : null).slice(0, 400)
}

/** His words filed on the lead's Threads (thread_file by him: a new thread, no turn of the session). */
async function fileThread(text: string): Promise<string> {
  const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })
  expect(res.status, await res.clone().text()).toBe(201)
  return ((await res.json()) as { thread: { id: string } }).thread.id
}

async function threads(node = leadId): Promise<OrgThread[]> {
  return ((await (await fetch(`${base}/api/v1/tasks/${node}/threads`)).json()) as { threads: OrgThread[] }).threads
}

async function webRows(): Promise<Row[]> {
  const res = await fetch(`${base}/api/sessions/${sid}/history`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { messages: Row[] }).messages
}

async function phoneRows(): Promise<Row[]> {
  const res = await fetch(`${base}/api/v1/sessions/${sid}/history`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { messages: Row[] }).messages
}

const rowOf = (rows: Row[], text: string) => rows.find((r) => r.role === 'assistant' && (r.text ?? '').includes(text))
const carrying = (rows: Row[], thread: string) => rows.filter((r) => r.wrote?.some((t) => t.id === thread))

/** The lead session's transcript as the CLI wrote it (in the project dir of its folder). */
async function transcript(): Promise<string> {
  const root = path.join(CLAUDE_HOME, 'projects')
  const files = (await fs.readdir(root, { recursive: true }).catch(() => [] as string[])).map(String).filter((f) => f.endsWith(`${sid}.jsonl`))
  return (await Promise.all(files.map((f) => fs.readFile(path.join(root, f), 'utf8')))).join('\n')
}

/** A peer task's note to the lead (task_send by the peer's session): no words of his. */
async function peerNote(text: string): Promise<void> {
  await asSession(PEER_SID, 'task_send', { to: leadId, title: 'A note from the weather task', text, wake: true, expect_reply: false })
}

/** The lead's session is not working (its turn ended: idle, or its CLI exited). */
async function turnEnded(): Promise<void> {
  await untilSessionSettled(sid, { timeout: 60_000, what: 'the turn ended' })
}

let holds = 0
/** When the last op call ran: the next writing turn starts past the op rule's window of it. */
let lastOpAt = 0
const OP_GAP_MS = Math.max(OP_ROW_SLACK_MS, MARK_SLACK_MS) + 1_000

/**
 * One turn of the lead started by a peer note: it calls `op` in its shell, the test runs that call
 * as the session (the Bash tool's part), `during` runs while the call is still open, and the turn
 * then says `text` and ends. Waits until the final words are in the served rows. It starts once the
 * last call's window has passed, unless `backToBack`.
 */
async function opTurn(note: string, op: string, args: Record<string, unknown>, text: string, during?: () => Promise<void>, backToBack = false): Promise<void> {
  const wait = lastOpAt + OP_GAP_MS - Date.now()
  if (!backToBack && wait > 0) await new Promise((r) => setTimeout(r, wait))
  const hold = path.join(holdDir, `hold-${++holds}`)
  const spec = Buffer.from(JSON.stringify({ op, args, hold, text })).toString('base64url')
  await peerNote(`${note} op-hold-turn:${spec}`)
  await until(`the turn calls ${op}`, async () => existsSync(`${hold}.called`), Boolean, 60_000)
  const output = await asSession(sid, op, args)
  lastOpAt = Date.now()
  if (during) await during()
  await fs.writeFile(hold, output)
  await until(`the final words "${text}"`, async () => !!rowOf(await webRows(), text), Boolean, 60_000)
  await turnEnded()
}

let tomatoes = ''
let compost = ''
let shed = ''
let hose = ''
let beans = ''
let pond = ''

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  for (const k of ENV_KEYS) savedEnv[k] = process.env[k]
  // The local daemon resolves ~/.claude to the mocked CLAUDE_HOME; the mock CLI files every turn
  // of every session in its transcript there, as the real CLI does.
  process.env.WALNUT_HOME_OVERRIDE = path.dirname(CLAUDE_HOME)
  process.env.MOCK_CLAUDE_PERSIST_DIR = path.join(CLAUDE_HOME, 'projects')
  process.env.MOCK_CLAUDE_PERSIST_ALL = '1'
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  process.env.WALNUT_THREAD_REOPEN_SECS = '0'
  holdDir = path.join(WALNUT_HOME, 'op-holds')
  await fs.mkdir(holdDir, { recursive: true })
  daemon = await createMockDaemon()
  sessionRunner.setCliCommand(MOCK_CLI)
  sessionRunner.setTestDaemonUrl(`ws://127.0.0.1:${daemon.port}`)
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
  await setFlags(true)

  leadId = (await ensureProjectLead('Garden')).id
  orchardId = (await ensureProjectLead('Orchard')).id
  // His requests, one per subject, filed before the session starts.
  tomatoes = await fileThread('when should the tomatoes go out?')
  compost = await fileThread('is the compost ready to use?')
  shed = await fileThread('the shed door sticks, can it be fixed?')
  hose = await fileThread('the garden hose leaks at the tap')
  beans = await fileThread('which beans should go along the fence?')
  pond = await fileThread('the pond pump hums at night')
  expect(new Set([tomatoes, compost, shed, hose, beans, pond]).size).toBe(6)

  // The peer: a task of the lead's team whose session sends the notes.
  const peer = (await addTask({ title: 'Weather watch', project: 'Garden', source: 'local' } as never)).task
  await createSessionRecord(PEER_SID, peer.id, 'Garden', WALNUT_HOME)
  await updateSessionRecord(PEER_SID, { process_status: 'stopped' })

  // The lead's session, started by him with a plain first turn.
  const started = await fetch(`${base}/api/v1/tasks/${leadId}/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: 'Good morning, garden.' }) })
  expect(started.status, await started.clone().text()).toBeLessThan(300)
  sid = (await until('the lead session', async () => (await getTask(leadId)).session_id, (s) => !!s))!
  await until('the first reply', async () => (await webRows()).some((r) => r.role === 'assistant' && !!r.text?.trim()), Boolean, 60_000)
  await turnEnded()
}, 180_000)

afterAll(async () => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k]
    else process.env[k] = savedEnv[k]
  }
  sessionRunner.setTestDaemonUrl(undefined)
  await stopServer()
  await daemon.stop()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a real session turn that writes a thread links its reply', () => {
  it('a peer note\'s turn answers a thread: its last words carry that thread, no other row does', async () => {
    await opTurn('Frost is over after next Tuesday.', 'thread_update', { id: tomatoes, reply: 'Plant the tomatoes out after next Tuesday.', state: 'answered' }, 'The tomatoes can go out after Tuesday.')
    const rows = await webRows()
    const reply = rowOf(rows, 'can go out after Tuesday')
    expect(reply?.wrote?.map((t) => t.id)).toEqual([tomatoes])
    expect(reply?.wrote?.[0]).toMatchObject({ id: tomatoes, title: expect.any(String) })
    // Only the turn's last words: not the call's row, the peer's row, nor the first turn's reply.
    expect(carrying(rows, tomatoes)).toEqual([reply])
    // The phone's history read does none of this work (the frozen contract lists no `wrote`).
    expect((await phoneRows()).some((r) => r.wrote)).toBe(false)
    // Linked, not filed: the thread is as the op left it, and holds one mark of this session.
    const t = (await threads()).find((x) => x.id === tomatoes)!
    expect(t.state).toBe('answered')
    expect(t.turnWrites?.map((w) => w.sid)).toEqual([sid])
  }, 180_000)

  it('a note taken while the turn\'s call runs: the line is on the turn\'s final words', async () => {
    const mid = 'The compost thermometer reads 60 degrees.'
    await opTurn('The compost was turned today.', 'thread_update', { id: compost, reply: 'The compost needs two more weeks.', state: 'answered' }, 'Compost in two weeks, the heap is still warm.', async () => {
      await peerNote(mid)
      // Claude Code takes it at the tool boundary: its queued_command attachment is in the transcript.
      await until('the note taken mid-turn', async () => {
        const text = await transcript()
        return text.includes('queued_command') && text.includes('thermometer')
      }, Boolean, 30_000)
    })
    const rows = await webRows()
    const reply = rowOf(rows, 'heap is still warm')
    expect(reply?.wrote?.map((t) => t.id)).toEqual([compost])
    expect(carrying(rows, compost)).toEqual([reply])
  }, 180_000)

  it('a turn that writes nothing shows no line; two writing turns back to back: each line is its own or none', async () => {
    await opTurn('Just checking in on the shed.', 'thread_get', { id: shed }, 'Nothing new on the shed today.')
    // A spaced writing turn first: its line is drawn.
    await opTurn('The hinge task finished.', 'thread_update', { id: shed, reply: 'New hinges are on the shed door.', state: 'answered' }, 'The shed door is fixed with new hinges.')
    let rows = await webRows()
    expect(rowOf(rows, 'Nothing new on the shed')?.wrote).toBeUndefined()
    expect(rowOf(rows, 'fixed with new hinges')?.wrote?.map((t) => t.id)).toEqual([shed])
    // Back to back: the next note is sent the moment that turn ended, its call inside the window.
    await opTurn('The washer arrived.', 'thread_update', { id: hose, reply: 'A new washer stopped the leak at the tap.', state: 'answered' }, 'The hose no longer leaks.', undefined, true)
    rows = await webRows()
    // Which call made which write cannot be told by time: each reply keeps its own line or has none, never the other's.
    const shedReply = rowOf(rows, 'fixed with new hinges')
    const hoseReply = rowOf(rows, 'no longer leaks')
    for (const r of carrying(rows, shed)) expect(r).toBe(shedReply)
    for (const r of carrying(rows, hose)) expect(r).toBe(hoseReply)
  }, 240_000)

  it('the thread moved to another node after the turn: the row names where it lives now, or nothing', async () => {
    await opTurn('The bean seeds came.', 'thread_update', { id: beans, reply: 'Runner beans along the fence, planted in May.', state: 'answered' }, 'Runner beans go along the fence.')
    expect(rowOf(await webRows(), 'Runner beans go along')?.wrote?.map((t) => t.id)).toEqual([beans])
    // The node hands it on (thread_move as its session, outside any turn).
    await asSession(sid, 'thread_move', { id: beans, to: orchardId, why: 'the orchard team plants along the fence' })
    expect((await threads(orchardId)).some((t) => t.id === beans && !t.closed)).toBe(true)
    const rows = await webRows()
    const line = rowOf(rows, 'Runner beans go along')?.wrote?.find((t) => t.id === beans)
    if (line) {
      expect(line.node).toBe(orchardId)
      expect(line.gone).toBeUndefined()
    }
    // Never a dead id: every line any row carries opens a thread where it says it lives.
    for (const r of rows) {
      for (const t of r.wrote ?? []) {
        expect(t.gone, JSON.stringify(t)).toBeUndefined()
        const res = await fetch(`${base}/api/v1/tasks/${t.node ?? leadId}/threads/${t.id}`)
        expect(res.status, JSON.stringify(t)).toBe(200)
      }
    }
  }, 180_000)

  it('the switch off: no `wrote` anywhere, and the write stores no mark', async () => {
    await setFlags(false)
    try {
      await opTurn('The pump was cleaned.', 'thread_update', { id: pond, reply: 'The pump hums less since it was cleaned.', state: 'answered' }, 'The pond pump is quieter now.')
      for (const r of await webRows()) expect(r.wrote, JSON.stringify(r).slice(0, 200)).toBeUndefined()
      expect((await threads()).find((t) => t.id === pond)!.turnWrites).toBeUndefined()
    } finally {
      await setFlags(true)
    }
    // Back on: the turn written while it was off still has no line, the earlier ones keep theirs.
    const rows = await webRows()
    expect(rowOf(rows, 'pond pump is quieter')?.wrote).toBeUndefined()
    expect(rowOf(rows, 'can go out after Tuesday')?.wrote?.map((t) => t.id)).toEqual([tomatoes])
  }, 180_000)
})
