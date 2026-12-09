/**
 * A held trigger_create (offline-host-core.ts holdWrite, kept local) replayed by the REAL server: its
 * drain (offline-handover.ts), the real op executor and the real trigger route (trigger-api.ts), with
 * nothing stubbed between the record and the route's check-host policy.
 *
 * Round 2 review of the held set-up change: round 1 pinned the record's `session` to the caller's
 * task id. The route then takes no host from the session (resolveTarget gives a task id only its
 * cwd), so the check would run on this machine, and the policy refuses a host's session that: 403,
 * "pass host ...", and the session is told to redo it, the very thing the hold is for. Left as the
 * caller gave it ("this" or absent), the route reads the caller's session record: its host and cwd.
 *
 *   the record holdWrite makes (no host, no session), replayed as a session on host devbox:
 *     past the check-host policy with devbox; the furthest real point here is the next step, the
 *     daemon on devbox (none is linked in this test): "the Walnut server on devbox is not connected", a 503,
 *     the kind the drain tries again, never the policy's refusal
 *   the round 1 record (session: the task id, no host): the policy's refusal, as the review's probe showed
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-held-trigger-replay-e2e'))

import { startServer, stopServer } from '../../src/web/server.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { log } from '../../src/logging/index.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'
import { JHOME, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

const SID = 'cafebabe-9999-4999-8999-999999999999'
const HOST = 'devbox'

let server: HttpServer | null = null
let port = 0
let taskId = ''
let cwd = ''

async function api(method: string, p: string, body?: unknown): Promise<{ status: number; json: Record<string, any> }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, any> }
}

/** The record the host's daemon keeps for a kept-local trigger_create of session SID (its real holdWrite). */
function heldRecord(callId: string): OfflineRecord {
  const h = journalHost(journalTmpDir(), { now: Date.now() }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice({ host: HOST, sessions: [{ sid: SID, taskId, title: 'Ship the docs' }], tasks: [{ id: taskId, title: 'Ship the docs', phase: 'IN_PROGRESS', project: 'Acme' }] }))
  const held = h.host.holdWrite(JHOME, SID, 'tools.call', {
    name: 'trigger_create', args: { run: 'test -f /tmp/marina-ready', prompt: 'marina is ready', description: 'wait for marina', every: '5m' }, callId,
  }, undefined, holdOptionsOf('kept_local'))
  expect(held, JSON.stringify(held)).toMatchObject({ ok: true, result: { held: true } })
  const rec = h.journal.records(JHOME).find((r) => r.kind === 'op') as unknown as OfflineRecord
  expect(rec).toBeTruthy()
  return rec
}

/** One drain of `rec` from host devbox; what the drain said of it, and what it acked. */
async function replay(rec: OfflineRecord): Promise<{ acks: unknown[]; failed: string | null; refused: string | null }> {
  const errors = vi.spyOn(log.session, 'error')
  const warns = vi.spyOn(log.session, 'warn')
  let drained = false
  const acks: unknown[] = []
  try {
    await runOfflineHandover({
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
    return { acks, failed: said(errors, 'offline handover: record failed'), refused: said(warns, 'offline handover: queued write refused') }
  } finally { errors.mockRestore(); warns.mockRestore() }
}

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  const created = await api('POST', '/api/tasks', { title: 'Ship the docs', project: 'Acme' })
  expect(created.status, JSON.stringify(created.json)).toBeLessThan(300)
  taskId = created.json.task.id
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'held-trigger-cwd-'))
  // The caller: a session of that task whose record says it runs on host devbox.
  await createSessionRecord(SID, taskId, 'Acme', cwd, { host: HOST, title: 'Docs sender', initialProcessStatus: 'idle' })
  _setHandoverBackoffForTesting([60_000])
}, 120_000)

afterAll(async () => {
  _setHandoverBackoffForTesting(null)
  cleanupJournalDirs()
  try { await stopServer() } catch { /* best effort */ }
  if (cwd) fs.rmSync(cwd, { recursive: true, force: true })
})

describe('a held trigger_create replayed through the real trigger route', () => {
  it('the record holdWrite keeps names no session: the route takes the caller\'s host, past the check-host policy', async () => {
    const rec = heldRecord('oc-heldtrig_r2e1')
    const args = (rec as { args: Record<string, unknown> }).args
    expect(args.session).toBeUndefined()
    expect(args.host).toBeUndefined()
    const r = await replay(rec)
    // Past the policy: its next step looks for the daemon on devbox (the caller's host), which this test does not link.
    expect(r.refused).toBeNull()
    expect(r.failed ?? '').toMatch(new RegExp(`Walnut server on ${HOST} is not connected`))
    expect(r.failed ?? '').not.toMatch(/accepted only from a caller on/)
    // A 503 is the kind tried again: nothing acked, nothing told.
    expect(r.acks).toEqual([])
  }, 60_000)

  it('the round 1 record (session pinned to the task id, no host) is refused by the check-host policy', async () => {
    const rec = { ...heldRecord('oc-heldtrig_r2e2') } as OfflineRecord & { args: Record<string, unknown> }
    rec.args = { ...rec.args, session: taskId }
    const r = await replay(rec)
    expect(r.refused ?? '').toMatch(/accepted only from a caller on/)
    expect(r.refused ?? '').toContain(`pass host "${HOST}"`)
    expect(r.acks.length).toBe(1)
  }, 60_000)
})
