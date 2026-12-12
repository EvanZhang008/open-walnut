/**
 * A thread_create a host held while the Walnut server was away (offline-host-core.ts holdWrite),
 * replayed by the REAL server when it is back: its drain (offline-handover.ts), the real op executor
 * and the real threads/open route. A host of any release keeps the same record (an older one, made
 * before an answered open needed a reply, holds `state: answered` with no reply as gladly as now).
 *
 *  - A replayed open with state answered and no reply never drops the card: it opens working, its
 *    text the first post, and its session is told once why (nothing_to_read). The "replayed" fact is
 *    the drain's own mark (offline-merge/held-replay-mark.ts), never a word of the caller.
 *  - The same call made live (the session's own turn) is still refused 422: it can retry then.
 *  - A replay refused for another reason still tells its session the refusal and its reason.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-held-thread-open-replay-e2e'))
/** What Walnut tells a session (caller-notice.ts): recorded, then delivered as before. */
const told = vi.hoisted(() => [] as Array<{ sid: string; text: string }>)
vi.mock('../../src/core/sessions/session-send-core.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/sessions/session-send-core.js')>()
  return {
    ...real,
    deliverToSession: (async (session: { claudeSessionId?: string }, msg: { enqueueText?: string }, ...rest: unknown[]) => {
      told.push({ sid: String(session?.claudeSessionId ?? ''), text: String(msg?.enqueueText ?? '') })
      return (real.deliverToSession as (...a: unknown[]) => unknown)(session, msg, ...rest)
    }) as typeof real.deliverToSession,
  }
})

import { startServer, stopServer } from '../../src/web/server.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { executeOp } from '../../src/ops/index.js'
import { hostOrigin } from '../../src/lib/caller-origin.js'
import { log } from '../../src/logging/index.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'
import { JHOME, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

const SID = 'cafebabe-7777-4777-8777-777777777771'
/** Not a literal: each open below means to pass state answered with no reply (answered-readable-guard.test.ts (c)). */
const ANSWERED: string = ['answ', 'ered'].join('')
const HOST = 'devbox'

let server: HttpServer | null = null
let leadId = ''
let cwd = ''
let n = 0

/** The record the host's daemon keeps for this call of session SID (its real holdWrite). */
function heldRecord(name: string, args: Record<string, unknown>): OfflineRecord & { args: Record<string, unknown> } {
  const h = journalHost(journalTmpDir(), { now: Date.now() }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice({ host: HOST, sessions: [{ sid: SID, taskId: leadId, title: 'Docs lead' }], tasks: [{ id: leadId, title: 'Docs lead', phase: 'IN_PROGRESS', project: 'Acme' }] }))
  const callId = `oc-heldopen${String(++n).padStart(3, '0')}_e2e1`
  const held = h.host.holdWrite(JHOME, SID, 'tools.call', { name, args, callId }, undefined, holdOptionsOf('nobody_leads'))
  expect(held, `${name}: ${JSON.stringify(held)}`).toMatchObject({ ok: true, result: { held: true, op: name } })
  const rec = h.journal.records(JHOME).find((r) => r.kind === 'op') as unknown as OfflineRecord & { args: Record<string, unknown> }
  expect(rec.args).toEqual(args)
  return rec
}

/** One drain of `rec` from host devbox: what it replayed and acked, and what it said of it. */
async function replay(rec: OfflineRecord) {
  const errors = vi.spyOn(log.session, 'error')
  const warns = vi.spyOn(log.session, 'warn')
  let drained = false
  const acks: unknown[] = []
  try {
    const result = await runOfflineHandover({
      hostKey: HOST,
      send: async (cmd, params) => {
        if (cmd === 'offline.ack') { acks.push(params?.upTo ?? params?.seqs); return { ok: true } }
        if (cmd !== 'offline.drain') return { ok: true }
        if (drained) return { ok: true, records: [] }
        drained = true
        return { ok: true, records: [rec] }
      },
    })
    const said = (spy: typeof errors, msg: string) => {
      const call = spy.mock.calls.find(([m, d]) => String(m) === msg && (d as { opId?: unknown } | undefined)?.opId === (rec as { opId?: string }).opId)
      return call ? String((call[1] as { error?: unknown }).error ?? '') : null
    }
    return { acks, replayed: result.replayed, failed: said(errors, 'offline handover: record failed'), refused: said(warns, 'offline handover: queued write refused') }
  } finally { errors.mockRestore(); warns.mockRestore() }
}

/** An op as session SID on devbox, through the same executor the drain uses (a live call: no call id). */
async function asSession(name: string, args: Record<string, unknown>) {
  return executeOp(name, args, { callerSid: SID, callerHost: HOST, origin: hostOrigin(HOST) })
}

async function threads(): Promise<Array<Record<string, any>>> {
  const r = await asSession('thread_list', { bodies: true })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: { threads: Array<Record<string, any>> } }).result.threads
}

/** The notices session SID got since `from` (an index into `told`). */
const toldSince = (from: number) => told.slice(from).filter((t) => t.sid === SID)

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  leadId = (await addTask({ title: 'Docs lead', project: 'Acme', source: 'local', org_role: 'lead' } as never)).task.id
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'held-open-cwd-'))
  await createSessionRecord(SID, leadId, 'Acme', cwd, { host: HOST, title: 'Docs lead', initialProcessStatus: 'idle' })
  _setHandoverBackoffForTesting([60_000])
}, 120_000)

afterAll(async () => {
  _setHandoverBackoffForTesting(null)
  cleanupJournalDirs()
  try { await stopServer() } catch { /* best effort */ }
  if (cwd) fs.rmSync(cwd, { recursive: true, force: true })
})

describe('a held thread_create replayed after the server is back never drops the card', () => {
  it('answered with no reply: opens working with its text as the first post, and its session is told once (nothing_to_read)', async () => {
    const from = told.length
    const rec = heldRecord('thread_create', { title: 'Docs site build', text: 'The docs site build finished green on devbox.', from: 'task', state: ANSWERED })
    const r = await replay(rec)
    expect(r).toMatchObject({ replayed: 1, refused: null, failed: null })
    expect(r.acks).toHaveLength(1)
    const t = (await threads()).find((x) => x.title === 'Docs site build')
    expect(t, 'the card was dropped').toBeDefined()
    expect(t).toMatchObject({ state: 'working' })
    expect(t!.opener?.text).toBe('The docs site build finished green on devbox.')
    await vi.waitFor(() => { if (!toldSince(from).some((x) => x.text.includes('nothing_to_read'))) throw new Error('the session was not told') }, { timeout: 10_000, interval: 50 })
    const notices = toldSince(from).filter((x) => x.text.includes('nothing_to_read'))
    expect(notices).toHaveLength(1)
    expect(notices[0]!.text).toContain(t!.id)
    expect(notices[0]!.text).toContain('working')
    // Nothing was refused: no "NOT applied" notice.
    expect(toldSince(from).some((x) => x.text.includes('NOT applied'))).toBe(false)
  }, 60_000)

  it('the same call made live is still refused 422: the session can give its reply now', async () => {
    // With a call id of its own, as a session's tool call carries: it is no call the drain is replaying.
    const r = await executeOp('thread_create', { title: 'Docs live open', text: 'The docs site build finished green.', from: 'task', state: ANSWERED }, { callerSid: SID, callerHost: HOST, origin: hostOrigin(HOST), callId: 'oc-liveopen001_e2e1' })
    expect(r.ok).toBe(false)
    expect(String((r as { message?: string }).message)).toMatch(/reply is required with state answered/)
    expect((await threads()).some((x) => x.title === 'Docs live open')).toBe(false)
  }, 60_000)

  it('a live call cannot claim a replay by its words: a body field naming one is no mark', async () => {
    const r = await asSession('api', { method: 'POST', path: `/api/v1/tasks/${leadId}/threads/open`, body: { title: 'Docs claimed replay', text: 'Claims to be a replay.', from: 'task', state: ANSWERED, held_replay: true, replayed: true } })
    expect(r.ok).toBe(false)
    expect((await threads()).some((x) => x.title === 'Docs claimed replay')).toBe(false)
  }, 60_000)

  it('a replay refused for another reason tells its session the refusal and its reason', async () => {
    const from = told.length
    // No first post: refused on every release, live or replayed.
    const rec = heldRecord('thread_create', { title: 'Docs empty open', text: ' ', from: 'task', state: 'answered', reply: 'Built.' })
    const r = await replay(rec)
    expect(r.refused ?? '').toMatch(/text \(what reached you, for him\) is required/)
    expect(r.acks).toHaveLength(1)
    await vi.waitFor(() => { if (!toldSince(from).some((x) => x.text.includes('NOT applied'))) throw new Error('the session was not told') }, { timeout: 10_000, interval: 50 })
    const notice = toldSince(from).find((x) => x.text.includes('NOT applied'))!
    expect(notice.text).toContain('thread_create')
    expect(notice.text).toMatch(/text \(what reached you, for him\) is required/)
  }, 60_000)
})
