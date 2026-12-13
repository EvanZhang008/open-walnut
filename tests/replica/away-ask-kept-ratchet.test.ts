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
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-away-ask-kept-ratchet'))

import { getOp } from '../../src/ops/index.js'
import { AWAY_OP_DECISIONS } from '../../src/replica/away-op-decisions.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf } from '../../src/providers/follower-gateway-core.js'
import { APPROVE_EXIT, HELD_MARK, runApprove } from '../../src/core/approvals/cli-core.js'
import { ASK_SAMPLES, daemonHeldOps, heldPayload, leaderHeldOps } from '../helpers/held-samples.js'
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
