/**
 * A session's own-task writes held for the leader while it is away (offline-host-core.ts holdWrite,
 * its HELD_WHEN table; MAC_DRAINS `held-own-task`). The lead's lead, 2026-12-08: a kept-local task's
 * session was told to redo 21 writes of its own task once the Mac was back ("run it again"), and an
 * ordinary task's `thread_create` was refused the same way; they are held and run once instead.
 *
 *   any         held however a final needs_leader reaches the hold (nobody leads, kept local, the
 *               companion took nothing): their routes have no away row for any task
 *   kept local  held only as a kept-local refusal; for any other task the host answers them
 *   neither     task_create and folder_create (the caller needs the new id now), a MEMORY.md replace
 *
 * Held records keep the caller's arguments as given (the leader resolves "my own task" from the
 * caller's session at replay, as online), carry `held: true`, and answer one set of words.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf, type HoldAbout } from '../../src/providers/follower-gateway-core.js'
import { ANY_SAMPLES, HELD_PART_SAMPLES, KEPT_LOCAL_ONLY_SAMPLES, OWN_TASK_HELD } from '../helpers/held-samples.js'
import { JHOME, SID_A, TASK_A, cleanupJournalDirs, gatewayCall, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

afterEach(() => cleanupJournalDirs())

function host(drains: string[] = [...MAC_DRAINS], spawnedFor?: (sid: string) => string) {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-08T02:22:51Z') }, { drains, spawnedFor })
  h.host.configure(jslice())
  return h
}
let n = 0
const hold = (h: ReturnType<typeof host>, name: string, args: Record<string, unknown>, about?: HoldAbout, callId = `oc-heldown${String(++n).padStart(3, '0')}_0001`) =>
  h.host.holdWrite(JHOME, SID_A, 'tools.call', { name, args: JSON.parse(JSON.stringify(args)), callId }, undefined, holdOptionsOf(about))
const ops = (h: ReturnType<typeof host>) => h.journal.records(JHOME).filter((r) => r.kind === 'op') as unknown as Array<Record<string, unknown>>
const ABOUTS: Array<HoldAbout | undefined> = [undefined, 'nobody_leads', 'kept_local']
/** The samples whose args carry a time from "now", as held at this host's clock (2026-12-08T02:22:51Z). */
const CALL_TIMED: Record<string, Record<string, unknown>> = {
  thread_file: { ...ANY_SAMPLES.thread_file, at: '2026-12-08T02:22:51.000Z' },
  org_report: { at: '2026-12-08T10:22:51.000Z', since: '2026-12-08T02:22:51.000Z' },
}

describe('offline host: own-task writes held for the leader', () => {
  it('an `any` op is held however the hold is asked, with the caller\'s arguments as given and the held mark', () => {
    for (const [name, args] of Object.entries(ANY_SAMPLES)) {
      for (const about of ABOUTS) {
        const h = host()
        const r = hold(h, name, args, about)
        expect(r, `${name} ${about ?? 'nothing_took'}`).toMatchObject({ ok: true, result: { held: true, queued: true, op: name } })
        const rec = ops(h)[0]!
        // As given, but a time taken from "now", made the call's (see the call-time test below).
        expect(rec.args, name).toEqual(CALL_TIMED[name] ?? args)
        expect(rec.held, name).toBe(true)
        cleanupJournalDirs()
      }
    }
  })

  it('a session the copy does not list yet is held by this host\'s own spawn record; one another Walnut started, or none, is not', () => {
    const LATE = '99999999-aaaa-4bbb-8ccc-000000000001'
    let owner = ''
    const h = host(undefined, (sid) => sid === LATE ? owner : '')
    const late = () => h.host.holdWrite(JHOME, LATE, 'tools.call', { name: 'thread_update', args: { id: 'th-0011aabbccdd', reply: 'measured' }, callId: `oc-heldlate${++n}_0001` }, undefined, holdOptionsOf())
    expect(late()).toBeNull()
    owner = '/home/dev/other-walnut'
    expect(late()).toBeNull()
    owner = JHOME
    expect(late()).toMatchObject({ ok: true, result: { held: true, op: 'thread_update' } })
    expect(ops(h).at(-1)).toMatchObject({ callerSid: LATE, args: { id: 'th-0011aabbccdd', reply: 'measured' } })
  })

  // Of two journals of one machine the companion's drains first, so the older write held here would win.
  it('a change on its way to the companion that sets a held field back is refused; every other change and read goes on', async () => {
    const h = host()
    expect(await gatewayCall(h.host, SID_A, 'task_update', { id: TASK_A, phase: 'WAITING', wait_until: '2h' })).toMatchObject({ ok: true })
    const refusal = (name: string, args: Record<string, unknown>) => h.host.heldFieldRefusal(JHOME, { name, args })
    const raw = (path: string, body: Record<string, unknown>, method = 'PATCH') => refusal('api', { method, path, body })
    const was = jslice().tasks.find((t) => t.id === TASK_A)!.phase
    for (const p of [`/api/v1/tasks/${TASK_A}`, `/api/tasks/${TASK_A}`, `/tasks/${TASK_A}?x=1`]) {
      expect(raw(p, { phase: was, priority: 'none' }), p).toMatchObject({ ok: false, error: { code: 'bad_request', message: expect.stringContaining('earlier change of phase of task') } })
    }
    expect(refusal('task_update', { id: TASK_A, phase: was, watched: true })).toMatchObject({ ok: false })
    expect(raw(`/api/v1/tasks/${TASK_A}`, { phase: 'COMPLETE', priority: 'none' })).toBeNull()
    expect(raw('/api/v1/tasks/mfarfarr-0009', { phase: was })).toBeNull()
    expect(raw(`/api/v1/tasks/${TASK_A}`, { phase: was }, 'GET')).toBeNull()
    expect(refusal('task_complete', { id: TASK_A, phase: was })).toBeNull()
  })

  it('a kept-local-only op is held only as a kept-local refusal', () => {
    for (const [name, args] of Object.entries(KEPT_LOCAL_ONLY_SAMPLES)) {
      const h = host()
      expect(hold(h, name, args, 'nobody_leads'), `${name} nobody_leads`).toBeNull()
      if (name !== 'agent_memory_write') expect(hold(h, name, args, undefined), `${name} nothing_took`).toBeNull()
      expect(hold(h, name, args, 'kept_local'), `${name} kept_local`).toMatchObject({ ok: true, result: { held: true, op: name } })
      // The arguments as given, but a trigger's own id and park (they must not replay).
      expect(ops(h).at(-1)!.args, name).toEqual(args)
      cleanupJournalDirs()
    }
  })

  it('a MEMORY.md replace is never held as kept local; a named file note and an append are; a message where the companion took nothing or its target is kept local', () => {
    const h = host()
    expect(hold(h, 'agent_memory_write', { content: '# all new', mode: 'replace' }, 'kept_local')).toBeNull()
    expect(hold(h, 'agent_memory_write', { content: 'step 1', file: 'steps.md' }, 'kept_local')).toMatchObject({ ok: true })
    expect(hold(h, 'agent_memory_write', { content: 'appended', mode: 'append' }, 'kept_local')).toMatchObject({ ok: true })
    expect(hold(h, 'task_send', { to: 'mtaskbbb-0002', text: 'hi' }, 'nobody_leads')).toBeNull()
    // Its target kept local: the host's own server could not hold it while the companion leads, and the companion never takes it.
    expect(hold(h, 'session_send', { to: 'mtaskbbb-0002', text: 'hi' }, 'kept_local')).toMatchObject({ ok: true })
    expect(hold(h, 'task_send', { to: 'mtaskbbb-0002', text: 'hi' }, undefined)).toMatchObject({ ok: true })
    // Neither task_create nor folder_create is ever held: the caller needs the new id now.
    for (const about of ABOUTS) {
      expect(hold(h, 'task_create', { title: 'x' }, about)).toBeNull()
      expect(hold(h, 'folder_create', { label: 'x' }, about)).toBeNull()
    }
  })

  it('a leader that does not drain held-own-task is sent none of them', () => {
    const h = host(MAC_DRAINS.filter((k) => k !== 'held-own-task'))
    // A task note's append is one of them (the part of a host row held for the leader).
    const samples = { ...ANY_SAMPLES, ...KEPT_LOCAL_ONLY_SAMPLES, task_note_write: HELD_PART_SAMPLES.task_note_write! }
    for (const name of OWN_TASK_HELD) for (const about of ABOUTS) expect(hold(h, name, samples[name]!, about), `${name} ${about}`).toBeNull()
    // Its kept-local memory append too (a new way into the hold); what it took before stays.
    expect(hold(h, 'agent_memory_write', { content: 'x' }, 'kept_local')).toBeNull()
    expect(hold(h, 'agent_memory_write', { content: 'x' }, undefined)).toMatchObject({ ok: true })
    expect(hold(h, 'usage_watch', ANY_SAMPLES.usage_watch!, 'nobody_leads')).toMatchObject({ ok: true })
  })

  it('a usage_watch write keeps the caller\'s arguments: no task is pinned (the leader reads it from the session)', () => {
    const h = host()
    hold(h, 'usage_watch', { action: 'exempt', kind: 'docs', reason: 'a docs-only change, nothing to watch' }, 'nobody_leads')
    expect((ops(h)[0]!.args as Record<string, unknown>).task).toBeUndefined()
  })

  it('answers that nothing is to be redone, once as this session; a new thread\'s id is this host\'s where the Mac keeps it, else known once the Mac is back', () => {
    const h = host()
    const upd = (hold(h, 'thread_update', ANY_SAMPLES.thread_update!, 'nobody_leads') as { result: Record<string, unknown> }).result
    expect(String(upd.outcome)).toMatch(/^Held on this host/)
    expect(String(upd.outcome)).toContain('Nothing to redo')
    expect(String(upd.outcome)).toContain('runs it once (thread_update), as this session')
    expect(String(upd.outcome)).toContain('tells this session if it refuses it')
    expect(String(upd.outcome)).toContain('Do NOT resend')
    expect(String(upd.outcome)).not.toContain('thread_list')
    const split = (hold(h, 'thread_split', ANY_SAMPLES.thread_split!, 'nobody_leads') as { result: Record<string, unknown> }).result
    expect(String(split.outcome)).toContain('thread_list')
    // The id is beside the call on the record, never in it; a retry of the call hears the same one.
    const made = (hold(h, 'thread_create', ANY_SAMPLES.thread_create!, 'nobody_leads', 'oc-samethread_0001') as { result: Record<string, unknown> }).result
    expect(made.threadId).toMatch(/^th-[a-f0-9]{12}$/)
    expect(String(made.outcome)).toContain(`Its thread is ${String(made.threadId)}`)
    expect(ops(h).at(-1)).toMatchObject({ args: ANY_SAMPLES.thread_create, newThread: made.threadId, forTask: 'mtaskaaa-0001' })
    expect((hold(h, 'thread_create', ANY_SAMPLES.thread_create!, 'nobody_leads', 'oc-samethread_0001') as { result: Record<string, unknown> }).result).toMatchObject({ duplicate: true, threadId: made.threadId })
    // With `into` it opens none, and an older Mac would open it under an id of its own: no id is said.
    const into = (hold(h, 'thread_create', { from: 'chat', title: 'x', into: 'th-111111111111' }, 'nobody_leads') as { result: Record<string, unknown> }).result
    const older = host(MAC_DRAINS.filter((k) => k !== 'held-thread-id'))
    const old = (hold(older, 'thread_create', ANY_SAMPLES.thread_create!, 'nobody_leads') as { result: Record<string, unknown> }).result
    for (const r of [into, old]) expect(r.threadId).toBeUndefined()
    expect(String(old.outcome)).toContain('thread_list')
    expect(ops(older).at(-1)!.newThread).toBeUndefined()
    // A retry of the same call answers the first record.
    const a = hold(h, 'board_card_set', ANY_SAMPLES.board_card_set!, 'nobody_leads', 'oc-samecard_0001') as { result: Record<string, unknown> }
    const b = hold(h, 'board_card_set', ANY_SAMPLES.board_card_set!, 'nobody_leads', 'oc-samecard_0001') as { result: Record<string, unknown> }
    expect(b.result).toMatchObject({ duplicate: true, seq: a.result.seq })
  })

  it('a time the op takes from "now" is the call\'s: set or made absolute at hold; a clock time of the leader\'s is not held', () => {
    // Round 1 review: run hours later, thread_file's words read as said then, and org_report's "8h" counted from the replay.
    const NOW = '2026-12-08T02:22:51.000Z'
    const h = host()
    const last = () => ops(h).at(-1)!.args as Record<string, unknown>
    hold(h, 'thread_file', { text: 'Please also update the changelog.' }, 'nobody_leads')
    expect(last()).toEqual({ text: 'Please also update the changelog.', at: NOW })
    hold(h, 'thread_file', { text: 'x', at: '2026-12-07T20:00:00.000Z' }, 'nobody_leads')
    expect(last().at).toBe('2026-12-07T20:00:00.000Z')
    hold(h, 'thread_update', { id: 'th-abcdef', snooze: '4h' }, 'nobody_leads')
    expect(last().snooze).toBe('2026-12-08T06:22:51.000Z')
    hold(h, 'org_report', { at: '8h' }, 'nobody_leads')
    // Scheduled, it covers the time since he asked: the call's.
    expect(last()).toEqual({ at: '2026-12-08T10:22:51.000Z', since: NOW })
    hold(h, 'org_report', { send: true, since: '2h' }, 'nobody_leads')
    expect(last()).toEqual({ send: true, since: '2026-12-08T00:22:51.000Z' })
    hold(h, 'org_report', { send: true }, 'nobody_leads')
    expect(last()).toEqual({ send: true, since: '2026-12-07T14:22:51.000Z' })
    // "08:00" is the leader's own clock, which this host cannot read: refused as before.
    expect(hold(h, 'org_report', { at: '08:00' }, 'nobody_leads')).toBeNull()
    // A spelling of the key (case, `_` and `-` aside) is read as the executor reads it: the call's time too.
    hold(h, 'org_report', { At: '8h' }, 'nobody_leads')
    expect(last()).toEqual({ at: '2026-12-08T10:22:51.000Z', since: NOW })
    hold(h, 'thread_update', { ThreadId: 'th-abcdef', Snooze: '4h' }, 'nobody_leads')
    expect(last()).toEqual({ ThreadId: 'th-abcdef', snooze: '2026-12-08T06:22:51.000Z' })
    expect(hold(h, 'org_report', { AT: '08:00' }, 'nobody_leads')).toBeNull()
  })

  it('a board too large to hold is told so, and nothing is kept', () => {
    const h = host()
    const r = hold(h, 'board_set', { html: `<p>${'x'.repeat(300 * 1024)}</p>` }, 'kept_local')
    expect(r).toMatchObject({ ok: false, error: { code: 'bad_request' } })
    expect(String((r as { error: { message: string } }).error.message)).toContain('too large to hold on this host')
    expect(ops(h)).toEqual([])
  })
})
