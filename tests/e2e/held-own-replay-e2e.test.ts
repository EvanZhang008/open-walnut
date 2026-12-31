/**
 * Every own-task write a host holds for the leader (offline-host-core.ts holdWrite, HELD_WHEN
 * `held-own-task`, plus usage_watch and a kept-local memory append, whose arguments are no longer
 * pinned) replayed by the REAL server: its drain (offline-handover.ts), the real op executor and the
 * real routes, with nothing stubbed between the record and the route's own checks.
 *
 * The record is the one the real holdWrite keeps for a session of a lead task whose record says it
 * runs on host devbox, its arguments as the caller gave them (the leader resolves "my own task" from
 * the session at replay, as online). Round 2 of the held set-up change found a hold whose record a
 * route refused for being a host's session; this is the test that catches that for every op: each
 * replay must be applied (acked, replayed, nothing refused or retried), and its effect read back.
 *
 * Fixtures are made through the same ops, as the session, before the op that needs them (a thread's
 * id for thread_update, a post's id for board_post_delete): the order of the table is the order run.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Server as HttpServer } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-held-own-replay-e2e'))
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
import { addTask, getTask } from '../../src/core/task-manager.js'
import { scheduledReports } from '../../src/core/org/morning-report.js'
import { createSessionRecord } from '../../src/core/session-tracker.js'
import { runOfflineHandover, _setHandoverBackoffForTesting } from '../../src/core/offline-handover.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf, type HoldAbout } from '../../src/providers/follower-gateway-core.js'
import { executeOp } from '../../src/ops/index.js'
import { hostOrigin } from '../../src/lib/caller-origin.js'
import { log } from '../../src/logging/index.js'
import type { OfflineRecord } from '../../src/providers/offline-host-core.js'
import { OWN_TASK_HELD } from '../helpers/held-samples.js'
import { JHOME, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

const SID = 'cafebabe-9999-4999-8999-999999999998'
const HOST = 'devbox'

let server: HttpServer | null = null
let port = 0
let leadId = ''
let childId = ''
let otherLeadId = ''
let cwd = ''
let n = 0

/** The record the host's daemon keeps for this call of session SID (its real holdWrite). */
function heldRecord(name: string, args: Record<string, unknown>, about: HoldAbout | undefined, o: { madeAt?: number; asHeld?: Record<string, unknown> } = {}): OfflineRecord & { args: Record<string, unknown> } {
  // `madeAt`: when the call was made (default now; the host's clock is the leader's here).
  const h = journalHost(journalTmpDir(), { now: o.madeAt ?? Date.now() }, { drains: [...MAC_DRAINS] })
  h.host.configure(jslice({ host: HOST, sessions: [{ sid: SID, taskId: leadId, title: 'Docs lead' }], tasks: [{ id: leadId, title: 'Docs lead', phase: 'IN_PROGRESS', project: 'Acme' }] }))
  const callId = `oc-heldown${String(++n).padStart(3, '0')}_e2e1`
  const held = h.host.holdWrite(JHOME, SID, 'tools.call', { name, args, callId }, undefined, holdOptionsOf(about))
  expect(held, `${name}: ${JSON.stringify(held)}`).toMatchObject({ ok: true, result: { held: true, op: name } })
  const rec = h.journal.records(JHOME).find((r) => r.kind === 'op') as unknown as OfflineRecord & { args: Record<string, unknown>; held?: true }
  expect(rec.held, name).toBe(true)
  // Kept as the caller gave them, nothing pinned, but a time taken from "now" made the call's (`asHeld`).
  expect(rec.args, name).toEqual(o.asHeld ?? args)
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
    return { acks, replayed: result.replayed, skipped: result.skipped, failed: said(errors, 'offline handover: record failed'), refused: said(warns, 'offline handover: queued write refused') }
  } finally { errors.mockRestore(); warns.mockRestore() }
}

async function setConfig(body: unknown): Promise<void> {
  const res = await fetch(`http://127.0.0.1:${port}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  expect(res.status).toBe(200)
}

/** A read or a fixture write as session SID on devbox, through the same executor the drain uses. */
async function asSession(name: string, args: Record<string, unknown>): Promise<Record<string, any>> {
  const r = await executeOp(name, args, { callerSid: SID, callerHost: HOST, origin: hostOrigin(HOST) })
  expect(r.ok, `${name}: ${JSON.stringify(r)}`).toBe(true)
  return (r as { result: Record<string, any> }).result
}

async function threads(): Promise<Array<Record<string, any>>> {
  return (await asSession('thread_list', { bodies: true })).threads as Array<Record<string, any>>
}

const HOUR = 3_600_000
type Step = {
  name: string; about: HoldAbout | undefined; args: () => Promise<Record<string, unknown>> | Record<string, unknown>
  /** `made`: when the call was made (ms). */
  check: (made: number) => Promise<void>
  /** The call was made this long ago, and its record holds these args (a time made the call's). */
  agoMs?: number
  asHeld?: (made: number) => Record<string, unknown>
  /** Runs after the check, pass or fail (a switch the step turned on). */
  after?: () => Promise<void>
}
const at = () => new Date(Date.now() + 86_400_000).toISOString()

const STEPS: Step[] = [
  { name: 'usage_watch', about: 'nobody_leads', args: () => ({ action: 'exempt', kind: 'docs', reason: 'a docs-only change, nothing to watch' }),
    check: async () => { expect(JSON.stringify(await asSession('usage_watch', { action: 'list' }))).toContain('docs') } },
  { name: 'agent_memory_write', about: 'kept_local', args: () => ({ content: 'land tonight' }),
    check: async () => { expect(JSON.stringify(await asSession('agent_memory_read', {}))).toContain('land tonight') } },
  { name: 'agent_skill_write', about: 'nobody_leads', args: () => ({ name: 'release-notes', description: 'How the release notes are written', content: '# Release notes\nSteps.' }),
    check: async () => { expect(JSON.stringify(await asSession('agent_skill_read', { name: 'release-notes' }))).toContain('Release notes') } },
  { name: 'brief_write', about: 'nobody_leads', args: () => ({ content: '## Done\nThe docs shipped.\n## Doing\nNone\n## Next\nNone' }),
    check: async () => { expect(JSON.stringify(await asSession('brief_read', {}))).toContain('The docs shipped') } },
  { name: 'board_set', about: 'kept_local', args: () => ({ html: '<h1>Plan</h1><p>Board</p><walnut-thread id="general" title="General"></walnut-thread>' }),
    check: async () => { expect((await asSession('board_get', {})).board.html).toContain('<p>Board</p>') } },
  { name: 'board_edit', about: 'kept_local', args: () => ({ edits: [{ old: '<p>Board</p>', new: '<p>Board two</p>' }] }),
    check: async () => { expect((await asSession('board_get', {})).board.html).toContain('Board two') } },
  { name: 'board_post', about: 'kept_local', args: () => ({ thread: 'general', text: 'Docs are out' }),
    check: async () => { expect(JSON.stringify((await asSession('board_get', {})).threads)).toContain('Docs are out') } },
  { name: 'board_project_set', about: 'kept_local', args: () => ({ id: 'release', title: 'Release', status: 'wip' }),
    check: async () => { expect((await asSession('board_get', {})).projects.release).toMatchObject({ title: 'Release', status: 'wip' }) } },
  { name: 'board_lanes_set', about: 'nobody_leads', args: () => ({ lanes: [{ name: 'Now', kind: 'active' }, { name: 'Shipped', kind: 'done' }] }),
    check: async () => { expect(JSON.stringify((await asSession('board_get', {})).lanes_effective)).toContain('Shipped') } },
  { name: 'board_card_set', about: 'nobody_leads', args: () => ({ card: childId, summary: 'Waits on the build' }),
    check: async () => { expect(JSON.stringify((await asSession('board_get', {})).cards)).toContain('Waits on the build') } },
  { name: 'board_remind', about: 'nobody_leads', args: () => ({ target: 'general', at: at() }),
    check: async () => { expect(Object.keys((await asSession('board_get', {})).reminders ?? {})).toContain('general') } },
  { name: 'board_post_delete', about: 'nobody_leads',
    args: async () => ({ thread: 'general', id: ((await asSession('board_get', {})).threads.general as Array<{ id: string; text: string }>).find((p) => p.text === 'Docs are out')!.id }),
    check: async () => { expect(JSON.stringify((await asSession('board_get', {})).threads)).not.toContain('Docs are out') } },
  { name: 'thread_create', about: 'nobody_leads', args: () => ({ title: 'Release name', text: 'The release needs a name.', from: 'task', state: 'answered', reply: 'Named it Marina.' }),
    check: async () => { expect((await threads()).map((t) => t.title)).toContain('Release name') } },
  // Filed three hours after he said it (the Mac away meanwhile): his words keep the time of the call.
  { name: 'thread_file', about: 'nobody_leads', agoMs: 3 * HOUR, args: () => ({ text: 'Please also update the changelog.' }),
    asHeld: (made) => ({ text: 'Please also update the changelog.', at: new Date(made).toISOString() }),
    check: async (made) => {
      const t = (await threads()).find((x) => JSON.stringify(x).includes('update the changelog'))!
      const full = await asSession('thread_get', { id: t.id })
      const msg = ((full.messages ?? full.thread?.messages) as Array<Record<string, unknown>>).find((m) => JSON.stringify(m).includes('update the changelog'))!
      // The very time the held record carries (asHeld), to the millisecond: the call's, not the replay's.
      expect(Date.parse(String(msg.at ?? msg.ts))).toBe(made)
    } },
  { name: 'thread_update', about: 'nobody_leads', args: async () => ({ id: (await threads()).find((t) => t.title === 'Release name')!.id, state: 'working', reply: 'Checking the name.' }),
    check: async () => { expect((await threads()).find((t) => t.title === 'Release name')).toMatchObject({ state: 'working' }) } },
  { name: 'thread_split', about: 'nobody_leads',
    args: async () => {
      // A thread keeps at least one message: a second one is filed under it first, then split out.
      const t = (await threads()).find((x) => JSON.stringify(x).includes('update the changelog'))!
      const second = await asSession('thread_file', { text: 'And bump the version.', thread: t.id })
      return { id: t.id, message: second.message.id, keep_open: true }
    },
    check: async () => { expect((await threads()).filter((t) => JSON.stringify(t).includes('bump the version')).length).toBe(1) } },
  { name: 'thread_parent', about: 'nobody_leads',
    // Named parents are an experiment (threads_layers): on for this step only.
    args: async () => { await setConfig({ experimental: { threads_layers: true } }); return { name: 'Release work', threads: (await threads()).slice(0, 2).map((t) => t.id) } },
    check: async () => { expect(JSON.stringify(await asSession('thread_list', {}))).toContain('Release work') },
    after: () => setConfig({ experimental: { threads_layers: false } }) },
  { name: 'thread_move', about: 'nobody_leads', args: async () => ({ id: (await threads()).find((t) => t.title === 'Release name')!.id, to: otherLeadId, why: 'the site lead names releases' }),
    check: async () => { expect((await threads()).map((t) => t.title)).not.toContain('Release name') } },
  // A report asked for a time: the write it makes is the schedule (alone, org_report only reads).
  // Asked three hours ago for "in 8h": sent five hours from now, covering the time since he asked.
  { name: 'org_report', about: 'nobody_leads', agoMs: 3 * HOUR, args: () => ({ at: '8h' }),
    asHeld: (made) => ({ at: new Date(made + 8 * HOUR).toISOString(), since: new Date(made).toISOString() }),
    check: async (made) => {
      expect((await scheduledReports()).find((x) => x.taskId === leadId)).toMatchObject({ at: made + 8 * HOUR, since: made })
    } },
  { name: 'task_watch', about: 'nobody_leads', args: () => ({ id: childId, every: '1h' }),
    check: async () => { expect((await getTask(childId)) as unknown as { watch?: { every_ms?: number } }).toMatchObject({ watch: { every_ms: 3_600_000 } }) } },
  // The companion took nothing (2026-12-21: the one call refused in the first away window after its fix).
  { name: 'task_note_write', about: undefined, args: () => ({ id: leadId, mode: 'append', content: NOTE_ENTRY }),
    // The entry says when the session wrote it: the server dates it at its replay.
    asHeld: (made) => ({ id: leadId, mode: 'append', content: writtenAt(NOTE_ENTRY, made) }),
    check: async () => { expect(entriesIn((await getTask(leadId)).note)).toBe(1) } },
]
/** How often `NOTE_ENTRY` stands in a note. */
const NOTE_ENTRY = '- [DONE] the release notes shipped (held while away)'
/** A held note append as the host keeps it: the entry, then when it was written (offline-host-core.ts atCallTime). */
const writtenAt = (entry: string, made: number): string => `${entry}\n\n(written ${new Date(made).toISOString()} on this host while the Walnut server was away)`
const entriesIn = (note: unknown): number => String(note ?? '').split(NOTE_ENTRY).length - 1

beforeAll(async () => {
  server = await startServer({ port: 0, dev: true })
  const addr = server.address()
  port = typeof addr === 'object' && addr ? addr.port : 0
  // The caller's task is a lead (it keeps Threads, a Brief and a report), with a subtask for a card.
  leadId = (await addTask({ title: 'Docs lead', project: 'Acme', source: 'local', org_role: 'lead' } as never)).task.id
  childId = (await addTask({ title: 'Watch the build', project: 'Acme', parent_task_id: leadId })).task.id
  otherLeadId = (await addTask({ title: 'Site lead', project: 'Marina', source: 'local', org_role: 'lead' } as never)).task.id
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'held-own-cwd-'))
  // The caller: a session of that task whose record says it runs on host devbox.
  await createSessionRecord(SID, leadId, 'Acme', cwd, { host: HOST, title: 'Docs lead', initialProcessStatus: 'idle' })
  _setHandoverBackoffForTesting([60_000])
}, 120_000)

afterAll(async () => {
  _setHandoverBackoffForTesting(null)
  cleanupJournalDirs()
  try { await stopServer() } catch { /* best effort */ }
  if (cwd) fs.rmSync(cwd, { recursive: true, force: true })
})

describe('own-task writes held on a host, replayed by the real server as that host\'s session', () => {
  it('the table covers every op a held-own-task leader takes', () => {
    expect(STEPS.map((s) => s.name).filter((x) => OWN_TASK_HELD.includes(x)).sort()).toEqual([...OWN_TASK_HELD].sort())
  })

  for (const step of STEPS) {
    it(`${step.name} (${step.about ?? 'nothing_took'}): applied once, its effect read back`, async () => {
      try {
        const made = Date.now() - (step.agoMs ?? 0)
        const args = await step.args()
        const rec = heldRecord(step.name, args, step.about, { madeAt: made, asHeld: step.asHeld?.(made) })
        const r = await replay(rec)
        expect(r.refused, `${step.name} refused`).toBeNull()
        expect(r.failed, `${step.name} failed`).toBeNull()
        expect(r.replayed, step.name).toBe(1)
        expect(r.acks, step.name).toHaveLength(1)
        await step.check(made)
      } finally { await step.after?.() }
    }, 60_000)
  }

  it('a held note append drained again (its ack lost) is applied once: the entry stands once', async () => {
    const entry = '- [DONE] the changelog was updated (drained twice)'
    const made = Date.now()
    const rec = heldRecord('task_note_write', { id: leadId, mode: 'append', content: entry }, 'nobody_leads', { madeAt: made, asHeld: { id: leadId, mode: 'append', content: writtenAt(entry, made) } })
    for (let i = 0; i < 2; i++) {
      const r = await replay(rec)
      expect(r.refused, `drain ${i + 1}`).toBeNull()
      expect(r.failed, `drain ${i + 1}`).toBeNull()
      expect(r.acks, `drain ${i + 1}`).toHaveLength(1)
    }
    expect(String((await getTask(leadId)).note ?? '').split(entry).length - 1).toBe(1)
  }, 60_000)

  it('a held memory write for a task that never came, of a session this Mac never took: the user\'s letter lists it, with what it wrote', async () => {
    const { listLetters } = await import('../../src/core/human-inbox/store.js')
    const before = new Set((await listLetters()).letters.map((l) => l.id))
    const rec = (args: Record<string, unknown>, callerSid: string) => ({
      v: 2, seq: ++n + 900, at: Date.now() - 40_000, kind: 'op', opId: `held-notcome${n}aaaabbbb`, op: 'agent_memory_write', args, callerSid, held: true, callId: `oc-notcome${n}aaaabbbb`,
    }) as unknown as OfflineRecord
    const gone = { task: 'mtaskgone0000000001', file: 'ropes.md', content: 'Forty ropes on the north dock' }
    told.length = 0
    expect((await replay(rec(gone, 'cafebabe-9999-4999-8999-0000000000aa'))).refused).toContain('mtaskgone0000000001')
    const fresh = async () => (await listLetters()).letters.filter((l) => !before.has(l.id))
    await vi.waitFor(async () => expect(await fresh()).toHaveLength(1), { timeout: 10_000 })
    expect(JSON.stringify((await fresh())[0])).toContain('mtaskgone0000000001')
    expect(told).toEqual([])
    // Of a session that is here: it is told, and no letter lists it. A script's or a terminal's is as before.
    expect((await replay(rec(gone, SID))).refused).toContain('mtaskgone0000000001')
    await vi.waitFor(() => expect(told.map((t) => t.sid)).toEqual([SID]), { timeout: 10_000 })
    expect((await replay(rec(gone, 'external'))).refused).toContain('mtaskgone0000000001')
    expect(await fresh()).toHaveLength(1)
  }, 60_000)

  it('a held Board write the server refuses is the session\'s own refusal, never a Board conflict lettered to the user', async () => {
    const infos = vi.spyOn(log.session, 'info')
    try {
      const rec = heldRecord('board_post_delete', { thread: 'general', id: 'bm-0000aaaa' }, 'nobody_leads')
      const r = await replay(rec)
      expect(r.refused ?? '').toMatch(/Walnut API error/)
      expect(r.acks).toHaveLength(1)
      const conflict = infos.mock.calls.find(([m, d]) => String(m) === 'offline merge conflict' && (d as { opId?: unknown }).opId === (rec as { opId?: string }).opId)
      // `refused` by a session is told to that session alone (letter-rules.ts refusedBySession); `board` would letter the user.
      expect((conflict?.[1] as { kind?: unknown } | undefined)?.kind).toBe('refused')
    } finally { infos.mockRestore() }
  }, 60_000)
})

/**
 * Round 1 review, finding 2: a held whole-text replace run hours later must not silently overwrite
 * newer words. For each of the three, the target changed on the leader after the call (skipped,
 * the writer told, the newer words kept) and not changed (applied); and two held replaces of one
 * target from two hosts, drained in either order: the later-made one stands.
 */
describe('a held whole-text replace replayed after its target changed on the leader', () => {
  const KINDS = [
    {
      name: 'agent_skill_write', write: (v: string) => ({ name: 'deploy-steps', description: 'How to deploy', content: `# Deploy\n${v}` }),
      read: async () => JSON.stringify(await asSession('agent_skill_read', { name: 'deploy-steps' })),
    },
    {
      name: 'brief_write', write: (v: string) => ({ content: `## Done\n${v}\n## Doing\nNone\n## Next\nNone` }),
      read: async () => JSON.stringify(await asSession('brief_read', {})),
    },
    {
      name: 'board_set', write: (v: string) => ({ html: `<h1>Plan</h1><p>${v}</p><walnut-thread id="general" title="General"></walnut-thread>` }),
      read: async () => String((await asSession('board_get', {})).board.html),
    },
  ] as const
  const aboutOf = (name: string): HoldAbout => (name === 'board_set' ? 'kept_local' : 'nobody_leads')

  for (const k of KINDS) {
    it(`${k.name}: changed on the leader after the call, it is skipped, its writer told, the newer words kept`, async () => {
      await asSession(k.name, k.write('first words'))
      const madeAt = Date.now()
      const rec = heldRecord(k.name, k.write('held words'), aboutOf(k.name), { madeAt })
      // The newer write lands at a later millisecond than the call.
      await vi.waitFor(() => { if (Date.now() <= madeAt + 1) throw new Error('the same millisecond') }, { timeout: 1_000, interval: 1 })
      await asSession(k.name, k.write('newer words'))
      told.length = 0
      const r = await replay(rec)
      expect(r).toMatchObject({ replayed: 0, skipped: 1, refused: null, failed: null })
      expect(r.acks).toHaveLength(1)
      expect(await k.read()).toContain('newer words')
      expect(await k.read()).not.toContain('held words')
      await vi.waitFor(() => {
        const notice = told.find((t) => t.sid === SID && t.text.includes(k.name))
        if (!notice) throw new Error('the writer was not told')
        expect(notice.text).toContain('changed after this write was held')
      }, { timeout: 10_000, interval: 50 })
    }, 60_000)

    it(`${k.name}: not changed since the call, it is applied`, async () => {
      await asSession(k.name, k.write('before the call'))
      const rec = heldRecord(k.name, k.write('the held call'), aboutOf(k.name))
      const r = await replay(rec)
      expect(r).toMatchObject({ replayed: 1, skipped: 0, refused: null, failed: null })
      expect(await k.read()).toContain('the held call')
    }, 60_000)

    it(`${k.name}: two held replaces drained in either order, the one made later stands`, async () => {
      await asSession(k.name, k.write('base'))
      const t = Date.now()
      // Host one drains its earlier write first, then host two its later one: both apply.
      await replay(heldRecord(k.name, k.write('made at one'), aboutOf(k.name), { madeAt: t + 1 }))
      const later = await replay(heldRecord(k.name, k.write('made at two'), aboutOf(k.name), { madeAt: t + 2 }))
      expect(later).toMatchObject({ replayed: 1, skipped: 0 })
      expect(await k.read()).toContain('made at two')
      // The other order: the later one first; the earlier one, drained after it, is skipped.
      const u = Date.now()
      await replay(heldRecord(k.name, k.write('made at four'), aboutOf(k.name), { madeAt: u + 4 }))
      const earlier = await replay(heldRecord(k.name, k.write('made at three'), aboutOf(k.name), { madeAt: u + 3 }))
      expect(earlier).toMatchObject({ replayed: 0, skipped: 1 })
      expect(await k.read()).toContain('made at four')
    }, 60_000)
  }
})

/**
 * Round 2 review: a session's own held edit replayed first must not make its own later rewrite look
 * stale (C1 to C3); the target is the one the op writes under any name it reads (C4, C5, A1, A2);
 * and a time made the call's that is past at replay does not sink the call (B1, B4).
 */
describe('held writes replayed in order, under other names, after their times passed', () => {
  const brief = (v: string) => `## Done\n${v}\n## Doing\nNone\n## Next\nNone`
  const readBrief = async () => JSON.stringify(await asSession('brief_read', {}))
  const readSkill = async () => JSON.stringify(await asSession('agent_skill_read', { name: 'ship-steps' }))
  const readBoard = async () => String((await asSession('board_get', {})).board.html)

  it('C1, C2: a Brief edited then rewritten by the same session, drained in order: both apply', async () => {
    await asSession('brief_write', { content: brief('base line') })
    const t = Date.now()
    const edit = await replay(heldRecord('brief_write', { edits: [{ old: 'base line', new: 'edited line' }] }, 'nobody_leads', { madeAt: t + 1 }))
    expect(edit).toMatchObject({ replayed: 1, skipped: 0 })
    const rewrite = await replay(heldRecord('brief_write', { content: brief('rewritten whole') }, 'nobody_leads', { madeAt: t + 2 }))
    expect(rewrite).toMatchObject({ replayed: 1, skipped: 0 })
    expect(await readBrief()).toContain('rewritten whole')
  }, 60_000)

  it('C3: a skill whose description alone changed, then rewritten by the same session: both apply', async () => {
    await asSession('agent_skill_write', { name: 'ship-steps', description: 'How to ship', content: '# Ship\nbase' })
    const t = Date.now()
    expect(await replay(heldRecord('agent_skill_write', { name: 'ship-steps', description: 'How to ship it' }, 'nobody_leads', { madeAt: t + 1 }))).toMatchObject({ replayed: 1 })
    expect(await replay(heldRecord('agent_skill_write', { name: 'ship-steps', content: '# Ship\nrewritten' }, 'nobody_leads', { madeAt: t + 2 }))).toMatchObject({ replayed: 1, skipped: 0 })
    expect(await readSkill()).toContain('rewritten')
  }, 60_000)

  it('a Board edited then set whole by the same session (kept local), in order: both apply', async () => {
    await asSession('board_set', { html: '<h1>Plan</h1><p>base</p><walnut-thread id="general" title="General"></walnut-thread>' })
    const t = Date.now()
    expect(await replay(heldRecord('board_edit', { edits: [{ old: '<p>base</p>', new: '<p>edited</p>' }] }, 'kept_local', { madeAt: t + 1 }))).toMatchObject({ replayed: 1 })
    expect(await replay(heldRecord('board_set', { html: '<h1>Plan</h1><p>set whole</p><walnut-thread id="general" title="General"></walnut-thread>' }, 'kept_local', { madeAt: t + 2 }))).toMatchObject({ replayed: 1, skipped: 0 })
    expect(await readBoard()).toContain('set whole')
  }, 60_000)

  it('a whole rewrite made before an edit that already replayed is still skipped', async () => {
    await asSession('brief_write', { content: brief('second base') })
    const t = Date.now()
    expect(await replay(heldRecord('brief_write', { edits: [{ old: 'second base', new: 'edited later' }] }, 'nobody_leads', { madeAt: t + 2 }))).toMatchObject({ replayed: 1 })
    expect(await replay(heldRecord('brief_write', { content: brief('rewritten earlier') }, 'nobody_leads', { madeAt: t + 1 }))).toMatchObject({ replayed: 0, skipped: 1 })
    expect(await readBrief()).toContain('edited later')
  }, 60_000)

  /**
   * Round 3 review: a session edits at 01:00 and rewrites whole at 01:10 while the leader is away;
   * someone changes the target online at 05:00; the drain replays the edit, then the rewrite. The
   * edit's stamp must keep the 05:00 change: the rewrite is skipped and its writer told.
   */
  async function editThenRewriteAfterOnline(edit: { name: string; args: Record<string, unknown> }, rewrite: { name: string; args: Record<string, unknown> }, about: HoldAbout, read: () => Promise<string>) {
    const made = Date.now() - 4 * HOUR
    const editRec = heldRecord(edit.name, edit.args, about, { madeAt: made })
    const rewriteRec = heldRecord(rewrite.name, rewrite.args, about, { madeAt: made + 10 * 60_000 })
    told.length = 0
    expect(await replay(editRec), `${edit.name} edit`).toMatchObject({ replayed: 1, skipped: 0, refused: null, failed: null })
    const r = await replay(rewriteRec)
    expect(r, `${rewrite.name} rewrite`).toMatchObject({ replayed: 0, skipped: 1, refused: null, failed: null })
    expect(await read()).toContain('online newer')
    expect(await read()).toContain('kept line')
    expect(await read()).not.toContain('rewritten at ten past')
    await vi.waitFor(() => {
      const notice = told.find((t) => t.sid === SID && t.text.includes(rewrite.name))
      if (!notice) throw new Error('the writer was not told')
      expect(notice.text).toContain('changed after this write was held')
    }, { timeout: 10_000, interval: 50 })
  }

  it('C6: a Brief edited, then rewritten, both before an online change: the edit applies, the rewrite is skipped, its writer told', async () => {
    await asSession('brief_write', { content: brief('base; keep line') })
    await asSession('brief_write', { content: brief('online newer; keep line') })
    await editThenRewriteAfterOnline(
      { name: 'brief_write', args: { edits: [{ old: 'keep line', new: 'kept line' }] } },
      { name: 'brief_write', args: { content: brief('rewritten at ten past') } }, 'nobody_leads', readBrief)
  }, 60_000)

  it('C7: a Board edited (board_edit), then set whole (board_set), both before an online change: the edit applies, the set is skipped, its writer told', async () => {
    const html = (v: string) => `<h1>Plan</h1><p>${v}</p><p>keep line</p><walnut-thread id="general" title="General"></walnut-thread>`
    await asSession('board_set', { html: html('base') })
    await asSession('board_set', { html: html('online newer') })
    await editThenRewriteAfterOnline(
      { name: 'board_edit', args: { edits: [{ old: '<p>keep line</p>', new: '<p>kept line</p>' }] } },
      { name: 'board_set', args: { html: html('rewritten at ten past') } }, 'kept_local', readBoard)
  }, 60_000)

  /** A held whole write of `name` made at `madeAt`, then its target changed on the leader: the judge must skip it. */
  async function changedAfter(name: string, held: Record<string, unknown>, about: HoldAbout, change: () => Promise<unknown>, read: () => Promise<string>) {
    const madeAt = Date.now()
    const rec = heldRecord(name, held, about, { madeAt })
    await vi.waitFor(() => { if (Date.now() <= madeAt + 1) throw new Error('the same millisecond') }, { timeout: 1_000, interval: 1 })
    await change()
    const r = await replay(rec)
    expect(r, `${name} ${JSON.stringify(held)}`).toMatchObject({ replayed: 0, skipped: 1, refused: null, failed: null })
    expect(await read()).not.toContain('held under another name')
  }

  it('A1, A2: agent_skill_write {name, text} is judged as the whole write the op reads it as', async () => {
    await asSession('agent_skill_write', { name: 'ship-steps', description: 'How to ship', content: '# Ship\nfirst' })
    await changedAfter('agent_skill_write', { name: 'ship-steps', text: '# Ship\nheld under another name' }, 'nobody_leads',
      () => asSession('agent_skill_write', { name: 'ship-steps', content: '# Ship\nnewer' }), readSkill)
  }, 60_000)

  it('brief_write {task_id, content} is judged against the Brief of the task it names, not the caller\'s', async () => {
    const otherBrief = async () => JSON.stringify(await asSession('brief_read', { task: otherLeadId }))
    await asSession('brief_write', { task: otherLeadId, content: brief('site first') })
    await changedAfter('brief_write', { task_id: otherLeadId, content: brief('held under another name') }, 'nobody_leads',
      () => asSession('brief_write', { task: otherLeadId, content: brief('site newer') }), otherBrief)
    expect(await otherBrief()).toContain('site newer')
  }, 60_000)

  it('C4, C5: board_set {task_id} is judged against the Board it writes, not the caller\'s own', async () => {
    const childBoard = async () => String((await asSession('board_get', { task: childId })).board?.html ?? '')
    await asSession('board_set', { task: childId, html: '<h1>Child</h1><p>first</p>' })
    await changedAfter('board_set', { task_id: childId, html: '<h1>Child</h1><p>held under another name</p>' }, 'kept_local',
      () => asSession('board_set', { task: childId, html: '<h1>Child</h1><p>newer</p>' }), childBoard)
    expect(await childBoard()).toContain('newer')
  }, 60_000)

  it('B1: a held snooze already over at replay is left out; the state and reply of the same call apply', async () => {
    const id = (await asSession('thread_create', { request: { title: 'Say where this stands' }, title: 'Docs check', text: 'A thing to check.', from: 'task', state: 'answered', reply: 'Checked.' })).thread.id as string
    // Called two hours ago with a one-hour snooze: it ended an hour ago.
    const made = Date.now() - 2 * HOUR
    const rec = heldRecord('thread_update', { id, state: 'working', reply: 'Back on it.', snooze: '1h' }, 'nobody_leads',
      { madeAt: made, asHeld: { id, state: 'working', reply: 'Back on it.', snooze: new Date(made + HOUR).toISOString() } })
    const r = await replay(rec)
    expect(r).toMatchObject({ replayed: 1, refused: null, failed: null })
    const t = (await threads()).find((x) => x.id === id)!
    expect(t).toMatchObject({ state: 'working' })
    expect(JSON.stringify(t)).toContain('Back on it.')
    expect(JSON.stringify(t)).not.toMatch(/snooz/i)
  }, 60_000)

  it('B4: reports scheduled for times already past at replay go on the report clock, and several of one node end as one letter', async () => {
    const { listLetters } = await import('../../src/core/human-inbox/store.js')
    const { tickReports } = await import('../../src/core/org/morning-report.js')
    const before = (await listLetters()).letters.length
    const made = Date.now() - 3 * HOUR
    const held = (madeAt: number) => heldRecord('org_report', { at: '1h' }, 'nobody_leads',
      { madeAt, asHeld: { at: new Date(madeAt + HOUR).toISOString(), since: new Date(madeAt).toISOString() } })
    // Two timed reports of one node, held an hour apart, both past when the leader is back.
    const first = await replay(held(made))
    const second = await replay(held(made + HOUR))
    for (const r of [first, second]) expect(r).toMatchObject({ replayed: 1, refused: null, failed: null })
    // Neither was sent at replay: the node has ONE report on the clock, the later call's.
    expect((await listLetters()).letters.length).toBe(before)
    const due = (await scheduledReports()).filter((x) => x.taskId === leadId)
    expect(due).toHaveLength(1)
    expect(due[0]!.since).toBe(made + HOUR)
    // The clock's tick once it is due: one letter, and nothing left to send.
    expect(await tickReports(due[0]!.at + 1)).toBe(1)
    expect((await listLetters()).letters.length).toBe(before + 1)
    expect((await scheduledReports()).filter((x) => x.taskId === leadId)).toEqual([])
  }, 60_000)
})
