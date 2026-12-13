/**
 * Class guard: no ask of a person made on a host while the leader is away ends with nothing kept
 * (2026-12-11: a push's `walnut approve` on a host ended "not approved" while the Mac slept, and a
 * second run could not ask at all; when the Mac was back 85 minutes later nobody told the session).
 *
 *  1. Every module that asks a person (it calls createApproval or askPerson) is known here, with
 *     the ops whose calls it answers. A new one fails until it is listed.
 *  2. Each of those ops is kept on its host while the leader is away: a `held` row in
 *     src/replica/away-op-decisions.ts, in the daemon's hold table (offline-host-core.ts HELD_WHEN),
 *     and the real holdWrite keeps its sample call, from a caller the daemon saw inside its session,
 *     however the hold is asked. Or it is one of the asks not kept yet (NOT_YET_KEPT, which only
 *     shrinks): each needs the same note-and-tell as the approval ask.
 *  3. The CLI of a kept ask reads the kept answer as "not asked yet, asked later" (exit 4), never as
 *     a refusal or a failure to ask.
 *  4. A call the cloud companion asked is not asked a second time through its host's note, and no
 *     step is left with no ask for it (2026-12-12: the companion made the ask, its answer was lost,
 *     and a later copy of the same call was kept as a note; a first fix had the host refuse such a
 *     copy, and a call the companion never asked then had no note and no ask). The host always keeps
 *     the note, whatever it knows of the call, and only names the call on it by the hash a store
 *     keeps of the asking write. The leader decides: one rule (the same asking write, the same
 *     asker) drops the note in both orders, every note is held in one place, and no held note
 *     reaches its session except through the gate that waits for the companion's asks. A new way to
 *     hold a note, to release one, or to refuse one on the host fails here.
 *  5. A note dropped for the companion's ask is asked after all when the companion loses that ask
 *     with its data (2026-12-13 review: the note stayed ended, the sweep never released it, and the
 *     session that was promised "you will be told" never was: no ask at all). Both orders leave a
 *     record ended for that ask, the one place that marks an ask lost reopens them, and a call is
 *     matched to its own session's ask only (another session naming the same call ends no note).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-away-ask-kept-ratchet'))
// keepAwayAsk reads the note's session from this leader's records: the one session of these cases, on its host.
vi.mock('../../src/core/sessions/session-send-core.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/sessions/session-send-core.js')>()),
  resolveCaller: async () => ({ kind: 'session', record: { host: 'build-box', taskId: 't-marina-01' } }),
}))
vi.mock('../../src/core/hosts/session-host-origin.js', async (orig) => ({
  ...(await orig<typeof import('../../src/core/hosts/session-host-origin.js')>()),
  fromHost: async () => true,
}))

import { getOp } from '../../src/ops/index.js'
import { AWAY_OP_DECISIONS } from '../../src/replica/away-op-decisions.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { APPROVE_EXIT, HELD_MARK, runApprove } from '../../src/core/approvals/cli-core.js'
import { ASK_SAMPLES, daemonHeldOps, heldPayload, leaderHeldOps } from '../helpers/held-samples.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { askKeyHashOf } from '../../src/core/approvals/ask-again.js'
import { _resetAwayNotesForTesting, awayNoteGate, keepAwayAsk, ledAskTookNotes, noteCompanionAsksRead, reopenNotesOfLostAsks } from '../../src/core/approvals/away-asks.js'
import { RELEASE_GRACE_MS, _clearHeldForFixture, holdAsk, listHeld, setHeldSweepDeps, sweepHeld } from '../../src/core/approvals/held-asks.js'
import { importLedAskState, ledMirrorsFile, noteLedAskLost, readLedAskState } from '../../src/core/approvals/led-mirrors.js'
import { CALL_ID_ARG, writeOpId } from '../../src/lib/op-call-id.js'
import { JHOME, SID_A, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

const ROOT = path.resolve(__dirname, '../..')

/** Each module that asks a person, and the ops whose calls reach it. */
const ASKERS: Record<string, string[]> = {
  'src/web/routes/approvals-v1.ts': ['approval_request'],
  'src/core/vault/agent.ts': ['password_use'],
  'src/core/vault/agent-save.ts': ['password_save'],
  'src/core/vault/agent-trash.ts': ['password_trash'],
  'src/core/vault/bitwarden-switch-ask.ts': ['password_bitwarden_ask'],
  'src/core/notes/locked-note-ask.ts': ['locked_note_ask'],
  'src/web/routes/vault-notes-v1.ts': ['locked_note_ask'],
  'src/web/routes/browser-v1.ts': ['browser'],
  'src/core/browser-control/fresh-sign-in.ts': ['browser'],
  'src/core/browser-control/outward-asks.ts': ['browser'],
  'src/core/browser-control/passkey-ask.ts': ['browser'],
  'src/core/browser-control/sign-in-ring.ts': ['browser'],
  'src/core/browser-control/upload-grants.ts': ['browser'],
}

/** Modules that name createApproval or askPerson and ask nobody, and why. */
const NOT_AN_ASK: Record<string, string> = {
  'src/core/approvals/store.ts': 'defines createApproval',
  'src/core/approvals/ask-me.ts': 'records a step that went ahead with approvals off: nobody is asked',
  'src/core/plugins/plugin-settings-plan.ts': 'its askPerson is a local helper naming a field the person types on the plugin\'s page',
  'src/web/routes/test-host-fixture.ts': 'a test fixture server\'s own asks',
}

/**
 * The asks not kept on a host yet while the leader is away: each answers needs_leader then, and its
 * CLI says "not asked". This list only shrinks; nothing joins it.
 */
const NOT_YET_KEPT: Record<string, string> = {
  password_use: 'a password: its note and tell (pass-cli.ts) are not built yet',
  password_save: 'a new password: its note and tell are not built yet',
  password_trash: 'a move to the trash: its note and tell are not built yet',
  password_bitwarden_ask: 'Bitwarden sign-in while locked: its note and tell are not built yet',
  locked_note_ask: 'a locked note: its note and tell are not built yet',
  browser: 'a browser step that waits for the person (needs_ok): its note and tell (browser-cli.ts) are not built yet',
}
const NOT_YET_KEPT_MAX = 6

function grepFiles(re: string): string[] {
  try {
    return execFileSync('git', ['grep', '--untracked', '-lE', re, '--', 'src/*.ts'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean).sort()
  } catch (err) {
    if ((err as { status?: number }).status === 1) return []
    throw err
  }
}

afterEach(() => cleanupJournalDirs())

const asks = () => [...new Set(Object.values(ASKERS).flat())].sort()

describe('an ask of a person made on a host while the leader is away is kept, never ended with nothing kept', () => {
  it('every module that asks a person is known, with the ops that reach it', () => {
    const found = grepFiles('\\b(createApproval|askPerson)\\(')
    const unknown = found.filter((f) => !ASKERS[f] && !NOT_AN_ASK[f])
    expect(unknown, 'these ask a person: list them in ASKERS with the ops whose calls reach them').toEqual([])
    expect([...Object.keys(ASKERS), ...Object.keys(NOT_AN_ASK)].filter((f) => !found.includes(f)), 'stale entries').toEqual([])
    for (const op of asks()) expect(getOp(op), `${op}: no such op`).toBeTruthy()
  })

  it('each such op is kept on its host (held, with a hold behind it), or among the asks not kept yet', () => {
    const daemon = daemonHeldOps()
    const leader = leaderHeldOps()
    const unkept: string[] = []
    for (const op of asks()) {
      if (Object.hasOwn(NOT_YET_KEPT, op)) {
        expect(AWAY_OP_DECISIONS[op]?.answer, `${op}: kept now, take it out of NOT_YET_KEPT`).not.toBe('held')
        continue
      }
      if (AWAY_OP_DECISIONS[op]?.answer !== 'held' || !daemon.includes(op) || !leader.includes(op)) unkept.push(op)
    }
    expect(unkept, 'an ask made on a host while the leader is away ends with nothing kept: hold it as a note of its step (offline-host-core.ts holdAwayAsk) and tell its session when the leader is back').toEqual([])
    expect(Object.keys(NOT_YET_KEPT).filter((op) => !asks().includes(op)), 'stale entries').toEqual([])
    expect(Object.keys(NOT_YET_KEPT).length, 'NOT_YET_KEPT only shrinks').toBeLessThanOrEqual(NOT_YET_KEPT_MAX)
    // The one this guard came with.
    expect(asks().filter((op) => !Object.hasOwn(NOT_YET_KEPT, op))).toContain('approval_request')
  })

  it('the real holdWrite keeps each kept ask, from a caller seen inside its session, however the hold is asked; never one it could not vouch for', () => {
    for (const op of asks().filter((x) => !Object.hasOwn(NOT_YET_KEPT, x))) {
      const sample = ASK_SAMPLES[op]
      expect(sample, `${op}: kept, with no sample call in ASK_SAMPLES`).toBeTruthy()
      for (const about of [undefined, 'nobody_leads', 'kept_local'] as const) {
        const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-11T03:25:10Z') }, { drains: [...MAC_DRAINS] })
        h.host.configure(jslice())
        const payload = heldPayload(op, sample!, 'oc-askkept001_0001')
        const { callerProof: _proof, ...unproven } = payload
        expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', unproven, undefined, holdOptionsOf(about)), `${op} ${about ?? 'nothing_took'} with no proof`).toBeNull()
        expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', payload, undefined, holdOptionsOf(about)), `${op} ${about ?? 'nothing_took'}`)
          .toMatchObject({ ok: true, result: { held: true, op } })
      }
    }
  })

  it('walnut approve reads the kept answer as asked later (exit 4), never "not approved" or "could not ask"', async () => {
    const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-11T03:25:10Z') }, { drains: [...MAC_DRAINS] })
    h.host.configure(jslice())
    const kept = h.host.holdWrite(JHOME, SID_A, 'tools.call', heldPayload('approval_request', ASK_SAMPLES.approval_request!, 'oc-askkept002_0001'), undefined, holdOptionsOf('nobody_leads'))
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-kept-cli-'))
    try {
      const says: string[] = []
      const names: string[] = []
      const code = await runApprove({ what: String(ASK_SAMPLES.approval_request!.what), timeoutMs: 60_000, json: false, askerSession: SID_A }, {
        call: async (name) => { names.push(name); return kept as never },
        say: (l) => says.push(l), out: () => undefined, sleep: async () => undefined, tokenDir: dir,
      })
      expect(code).toBe(APPROVE_EXIT.pending)
      expect(names).toEqual(['approval_request'])
      expect(says.join('\n')).toContain(HELD_MARK)
      expect(says.join('\n')).not.toMatch(/not approved|could not ask/)
    } finally { fs.rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('a call the cloud companion asked is not asked again through its host\'s note, and no step is left with no ask', () => {
  const src = (f: string) => fs.readFileSync(path.join(ROOT, f), 'utf8')
  const CALL = 'oc-askkept004_0001'
  const bind = () => (getOp('approval_request') as unknown as { bind: { method: string; path: string } }).bind
  const storeHash = (callId: string) => askKeyHashOf(writeOpId(callId, bind().method, bind().path, 0))

  it('the host: a call is always noted, however the hold is asked and whatever became of an earlier copy; the note names the call by the store\'s hash', () => {
    for (const about of [undefined, 'nobody_leads', 'kept_local'] as const) {
      const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-12T03:25:10Z') }, { drains: [...MAC_DRAINS] })
      h.host.configure(jslice())
      const copy = (gatewayId: string) => heldPayload('approval_request', { ...ASK_SAMPLES.approval_request!, [CALL_ID_ARG]: CALL }, gatewayId)
      // Every copy of the call is answered by the note: never a refusal, never nothing kept.
      for (const id of ['oc-askkept004_0002', 'oc-askkept004_0003', 'oc-askkept004_0004']) {
        expect(h.host.holdWrite(JHOME, SID_A, 'tools.call', copy(id), undefined, holdOptionsOf(about)), `${about ?? 'nothing_took'} ${id}`)
          .toMatchObject({ ok: true, result: { held: true, op: 'approval_request' } })
      }
      const notes = h.journal.records(JHOME).filter((r) => r.kind === 'op') as unknown as Array<Record<string, unknown>>
      expect(notes, String(about)).toHaveLength(1)
      expect(notes[0]!.askKeyHash, String(about)).toBe(storeHash(CALL))
    }
    // The hash never decides the hold: it is read once, for the record, after every way out of holdAwayAsk.
    const host = src('src/providers/offline-host-core.ts')
    expect(host.match(/appendHeld\(home, callerSid, 'approval_request'/g)).toHaveLength(1)
    const hold = host.slice(host.indexOf('function holdAwayAsk('), host.indexOf('function appendHeld('))
    expect(hold.match(/askKeyHashOfCall\(/g)).toHaveLength(1)
    expect(hold.indexOf('askKeyHashOfCall(payload)')).toBeGreaterThan(hold.lastIndexOf('return null'))
    expect(hold).toMatch(/appendHeld\(home, callerSid, 'approval_request', note, undefined, opId, '', askKeyHash \? \{ askKeyHash \} : \{\}\)/)
    // No memory of the calls sent to the companion on a host, and no marker a Mac sends for one.
    for (const f of ['src/providers/offline-host-core.ts', 'src/providers/follower-gateway-core.ts', 'src/providers/daemon-standalone.ts', 'src/core/offline-merge/apply-v2.ts']) {
      expect(src(f), f).not.toMatch(/askedElsewhere|asked_elsewhere|led-asks'/)
    }
  })

  it('the leader: both orders drop the note of the same call, by the one rule; another call, or no ask at all, keeps it', async () => {
    fs.rmSync(path.dirname(ledMirrorsFile()), { recursive: true, force: true })
    await _clearHeldForFixture()
    await _resetAwayNotesForTesting()
    await updateConfig({ experimental: { companion_owns_asks: true } })
    const asker = { host: 'build-box', taskId: 't-marina-01', sessionId: 's-marina-01', command: 'git push', cwd: '/work/marina' }
    const T0 = Date.parse('2026-12-12T03:25:10Z')
    const led = (id: string, call: string) => readLedAskState({
      kind: 'approval-state', askId: id, stateRev: 1, ended: false, led: { host: 'build-box', epoch: 2 }, askKeyHash: storeHash(call),
      view: {
        id, status: 'pending', what: 'Push release 2.4 to origin', mode: 'tap', digest: 'd'.repeat(64), createdAt: new Date(T0).toISOString(),
        expiresAt: new Date(T0 + 30 * 24 * 3_600_000).toISOString(), requester: asker, untilBack: true, owner: 'companion', led: { host: 'build-box', epoch: 2 },
      },
    })!
    const note = async (call: string, what: string) => {
      const h = await holdAsk({ what, requester: { ...asker, command: undefined, cwd: undefined } as never, singleUse: false, askKeyHash: storeHash(call) }, 'leader_away', T0)
      if (!('id' in h)) throw new Error('not held')
      return h
    }
    try {
      // The note first: the mirror's state ends it (ledAskTookNotes, called for every state that names its write).
      const first = await note(CALL, 'Push release 2.4 to origin')
      await ledAskTookNotes((await importLedAskState(led('apr-C1askkept000000001', CALL))).mirror)
      expect((await listHeld({ all: true })).find((h) => h.id === first.id)).toMatchObject({ state: 'asked', askedAs: 'apr-C1askkept000000001' })
      // The mirror first, read by the sweep's gate: ended there, and never let go.
      const second = await note('oc-askkept005_0001', 'Tag release 2.4')
      await importLedAskState(led('apr-C1askkept000000002', 'oc-askkept005_0001'))
      expect((await awayNoteGate(T0 + 1))(second)).toBe(true)
      expect((await listHeld({ all: true })).find((h) => h.id === second.id)).toMatchObject({ state: 'asked', askedAs: 'apr-C1askkept000000002' })
      // Another call of the same asker, and a call the companion never asked: kept, and gone once its asks were read.
      const third = await note('oc-askkept006_0001', 'Publish release 2.4')
      noteCompanionAsksRead(T0 + 1)
      expect((await awayNoteGate(T0 + 2))(third)).toBe(false)
      expect((await listHeld()).map((h) => h.id)).toEqual([third.id])
    } finally {
      await updateConfig({ experimental: { companion_owns_asks: false } })
      await _clearHeldForFixture()
    }
  })

  it('the leader: a note ended for the companion\'s ask is asked after all when the companion loses that ask, in both orders, once', async () => {
    fs.rmSync(path.dirname(ledMirrorsFile()), { recursive: true, force: true })
    await _clearHeldForFixture()
    await _resetAwayNotesForTesting()
    await updateConfig({ experimental: { companion_owns_asks: true } })
    const asker = { host: 'build-box', taskId: 't-marina-01', sessionId: 's-marina-01' }
    const now = Date.now()
    const led = (id: string, call: string, sessionId = asker.sessionId) => readLedAskState({
      kind: 'approval-state', askId: id, stateRev: 1, ended: false, led: { host: 'build-box', epoch: 2 }, askKeyHash: storeHash(call),
      view: {
        id, status: 'pending', what: 'Push release 2.4 to origin', mode: 'tap', digest: 'd'.repeat(64), createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 30 * 24 * 3_600_000).toISOString(), requester: { ...asker, sessionId }, untilBack: true, owner: 'companion', led: { host: 'build-box', epoch: 2 },
      },
    })!
    /** The note of `call` as the handover takes it from its host (the real keepAwayAsk). */
    const drained = (call: string, what: string) => keepAwayAsk({ callerSid: asker.sessionId, args: { what }, madeAt: now - 600_000, opId: 'held-ask-aaaa-1', askKeyHash: storeHash(call) }, 'build-box')
    const told: string[] = []
    const sweep = async (at: number) => {
      setHeldSweepDeps({
        verdict: async (t) => { const waits = await awayNoteGate(t); return (h) => (waits(h) ? 'wait' : 'go') },
        tell: async (t) => { told.push(`${t.kind}:${t.held.what}`); return true },
      })
      await sweepHeld(at)
    }
    try {
      // The note first: held, then the mirror of its call ends it.
      expect(await drained('oc-askkept007_0001', 'Push release 2.4 to origin')).toMatchObject({ kept: true })
      await ledAskTookNotes((await importLedAskState(led('apr-C1askkept000000003', 'oc-askkept007_0001'))).mirror)
      // The mirror first: never held, and recorded ended for that ask.
      await importLedAskState(led('apr-C1askkept000000004', 'oc-askkept008_0001'))
      expect(await drained('oc-askkept008_0001', 'Tag release 2.4')).toEqual({ kept: false, skipped: 'asked_since' })
      // A mirror of another session of the task that names the same call takes no note (a call id is no secret).
      await importLedAskState(led('apr-C1askkept000000005', 'oc-askkept009_0001', 's-marina-02'))
      expect(await drained('oc-askkept009_0001', 'Publish release 2.4')).toMatchObject({ kept: true })
      expect((await listHeld({ all: true })).map((h) => [h.what, h.state, h.askedAs])).toEqual([
        ['Push release 2.4 to origin', 'asked', 'apr-C1askkept000000003'],
        ['Tag release 2.4', 'asked', 'apr-C1askkept000000004'],
        ['Publish release 2.4', 'held', undefined],
      ])
      // While the companion keeps its asks, neither ended note reaches its session.
      noteCompanionAsksRead(Date.now() + 1)
      await sweep(Date.now() + 2)
      expect(told).toEqual(['release:Publish release 2.4'])
      // The companion lost both asks with its data: both notes are open again, and each session is told once.
      expect(await noteLedAskLost('apr-C1askkept000000003')).toBe(true)
      expect(await noteLedAskLost('apr-C1askkept000000004')).toBe(true)
      expect((await listHeld()).map((h) => [h.what, h.state])).toEqual([['Push release 2.4 to origin', 'held'], ['Tag release 2.4', 'held'], ['Publish release 2.4', 'released']])
      // One plain step of a task at a time, each after the one before it had its grace.
      for (let i = 2; i <= 4; i++) await sweep(Date.now() + i * (RELEASE_GRACE_MS + 1))
      expect(told.slice(1).sort()).toEqual(['release:Push release 2.4 to origin', 'release:Tag release 2.4'])
      // The loss heard again, and a start of the leader: nothing more.
      await noteLedAskLost('apr-C1askkept000000003')
      await noteLedAskLost('apr-C1askkept000000004')
      await reopenNotesOfLostAsks()
      await sweep(Date.now() + 6 * (RELEASE_GRACE_MS + 1))
      expect(told).toHaveLength(3)
    } finally {
      setHeldSweepDeps(null)
      await updateConfig({ experimental: { companion_owns_asks: false } })
      await _clearHeldForFixture()
    }
  })

  it('the leader: one place holds a note, one rule matches it, and no held note reaches its session past the gate', () => {
    // Every held ask of a note is made by keepAwayAsk: no other module holds one as `leader_away`.
    expect(grepFiles("holdAsk\\(.*'leader_away'")).toEqual(['src/core/approvals/away-asks.ts'])
    const away = src('src/core/approvals/away-asks.ts')
    // The one rule: the same asking write, for the same asker. Never the step's words, never a time.
    expect(away).toMatch(/const sameCall = .*\n\s+ask\.askKeyHash === key && sameAsker\(ask\.requester, asker\) && !!asker\.sessionId && ask\.requester\.sessionId === asker\.sessionId\n/)
    expect(away.match(/sameAsker\(/g), 'a second way to match a note with an ask').toHaveLength(2)
    // The note after the mirror: read before the hold, after it, and before a note with no room is told.
    const keep = away.slice(away.indexOf('export async function keepAwayAsk('))
    expect(keep.match(/await companionAskOf\(key, requester\)/g)).toHaveLength(3)
    expect(keep.indexOf('await companionAskOf(key, requester)')).toBeLessThan(keep.indexOf('await holdAsk('))
    expect(keep.lastIndexOf('await companionAskOf(key, requester)')).toBeLessThan(keep.indexOf('await tellHeldAsker('))
    // Dropped for the companion's ask, the note is always left as a record ended for that ask: never nothing.
    expect(keep.match(/skipped: 'asked_since'/g)).toHaveLength(5)
    expect(keep.match(/await recordTaken\(input, led(Now)?\.id\)\n\s+log\.web\.info\([^\n]+\n\s+return \{ kept: false, skipped: 'asked_since' \}/g)).toHaveLength(2)
    expect(keep).toMatch(/await endTaken\(held, ledNow\.id\)\n\s+return \{ kept: false, skipped: 'asked_since' \}/)
    // The one place that marks an ask lost reopens the notes ended for it, also when the mark was already there, and so does a start.
    const mirrors = src('src/core/approvals/led-mirrors.ts')
    expect(mirrors.match(/\.lost = /g)).toHaveLength(1)
    const lost = mirrors.slice(mirrors.indexOf('export async function noteLedAskLost('), mirrors.indexOf('async function mirrors('))
    expect(lost).toMatch(/m\.lost = \{/)
    expect(lost).toMatch(/if \(lost\) await \(await import\('\.\/away-asks\.js'\)\)\.ledAskLostReopensNotes\(id\)/)
    expect(grepFiles('reopenTakenElsewhere\\(')).toEqual(['src/core/approvals/away-asks.ts', 'src/core/approvals/held-asks.ts'])
    expect(src('src/core/approvals/store.ts')).toMatch(/import\('\.\/away-asks\.js'\)\.then\(\(m\) => m\.reopenNotesOfLostAsks\(\)\)/)
    // The note before the mirror: every state that names its asking write ends the held note of that write.
    expect(src('src/core/approvals/led-mirror-effects.ts')).toMatch(/if \(mirror\.askKeyHash\) await \(await import\('\.\/away-asks\.js'\)\)\.ledAskTookNotes\(mirror\)/)
    // A held ask is told to its session by the sweep, whose verdict asks the gate first, or by keepAwayAsk itself.
    expect(grepFiles('tellHeldAsker\\(')).toEqual(['src/core/approvals/away-asks.ts', 'src/core/approvals/store.ts', 'src/core/approvals/tell-asker.ts'])
    const sweep = src('src/core/approvals/store.ts')
    const deps = sweep.slice(sweep.indexOf('export function heldSweepDeps('))
    expect(deps).toMatch(/const awayNoteWaits = await \(await import\('\.\/away-asks\.js'\)\)\.awayNoteGate\(sweptAt \?\? now\)/)
    expect(deps).toMatch(/return \(h: HeldAsk\): HeldVerdict => \{\n\s+if \(awayNoteWaits\(h\)\) return 'wait'/)
    // Only a read of the companion's journal to its end counts as "its asks were read".
    expect(src('src/core/companion-journal-drain.ts')).toMatch(/if \(!result\.held && !result\.pending\) \(await import\('\.\/approvals\/away-asks\.js'\)\)\.noteCompanionAsksRead\(\)/)
  })
})
