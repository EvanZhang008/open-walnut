/**
 * An approval ask no leader can take now is kept on its host as a note of its step
 * (offline-host-core.ts holdAwayAsk; MAC_DRAINS `held-ask`), never as the ask. 2026-12-11: a push's
 * ask on a host ended "not approved" while the Mac slept, and nobody told the session when it was
 * back. Pinned here: what the record keeps and never keeps (no detail, no caller proof, no
 * terminal), one record per step whatever call id each copy comes under, the gate (a caller the
 * daemon saw inside its session, a Mac that drains held-ask), and what the CLI does with the answer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-offline-host-held-ask'))

import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'
import { holdOptionsOf, type HoldAbout } from '../../src/providers/follower-gateway-core.js'
import { APPROVE_EXIT, HELD_MARK, awayAskWords, runApprove } from '../../src/core/approvals/cli-core.js'
import { stepKey } from '../../src/core/approvals/held-asks.js'
import { cleanWhat } from '../../src/core/approvals/store.js'
import { gatewayOpCall } from '../../src/providers/wn-cli.js'
import { CALL_ID_ARG, writeOpId } from '../../src/lib/op-call-id.js'
import { askKeyHashOf } from '../../src/core/approvals/ask-again.js'
import { getOp } from '../../src/ops/index.js'
import { ASK_PROOF, ASK_SAMPLES } from '../helpers/held-samples.js'
import { JHOME, SID_A, SID_B, cleanupJournalDirs, journalHost, journalTmpDir, jslice } from '../helpers/offline-journal-harness.js'

afterEach(() => cleanupJournalDirs())

function host(drains: string[] = [...MAC_DRAINS]) {
  const h = journalHost(journalTmpDir(), { now: Date.parse('2026-12-11T03:25:10Z') }, { drains })
  h.host.configure(jslice())
  return h
}
let n = 0
const SAMPLE = ASK_SAMPLES.approval_request!
const ask = (h: ReturnType<typeof host>, args: Record<string, unknown>, o: { about?: HoldAbout; proof?: unknown; sid?: string } = {}) =>
  h.host.holdWrite(JHOME, o.sid ?? SID_A, 'tools.call', {
    name: 'approval_request', args: JSON.parse(JSON.stringify(args)), callId: `oc-heldask${String(++n).padStart(3, '0')}_0001`,
    ...(o.proof === undefined ? { callerProof: { ...ASK_PROOF } } : o.proof === null ? {} : { callerProof: o.proof }),
  }, undefined, holdOptionsOf(o.about))
const notes = (h: ReturnType<typeof host>) => h.journal.records(JHOME).filter((r) => r.kind === 'op') as unknown as Array<Record<string, unknown>>
const ABOUTS: Array<HoldAbout | undefined> = [undefined, 'nobody_leads', 'kept_local']

describe('an approval ask the leader cannot take now is kept on the host as a note of its step', () => {
  it('held however the hold is asked: the answer says nothing was asked and carries the held mark', () => {
    for (const about of ABOUTS) {
      const h = host()
      const r = ask(h, SAMPLE, { about }) as { ok: boolean; result: Record<string, unknown> }
      expect(r, String(about)).toMatchObject({ ok: true, result: { held: true, op: 'approval_request', asked: false } })
      expect(String(r.result.heldAsk)).toMatch(/^held-ask-[0-9a-f]{32}-[0-9a-z]+$/)
      expect(String(r.result.outcome)).toContain(`${HELD_MARK} (${String(r.result.heldAsk)})`)
      // The same words the CLI prints (the process manager loads no CLI module of its own).
      expect(String(r.result.outcome)).toContain(`Not asked yet: ${awayAskWords(String(r.result.heldAsk))}`)
      expect(String(r.result.outcome)).not.toMatch(/not approved/)
      expect(notes(h)).toHaveLength(1)
      cleanupJournalDirs()
    }
  })

  it('the record keeps only the step (what, command, folder, why, single-use): never the detail, the caller proof, a terminal or the call ids', () => {
    const h = host()
    ask(h, {
      ...SAMPLE, what: '  Push   release 2.4\nto origin ', detail: 'diff --git a/secret b/secret', single_use: true, timeout_ms: 300_000,
      terminal_session: 'sess-term', request_only: true, task: 'mtaskzzz-0009', [CALL_ID_ARG]: 'oc-askonce01_0001',
    })
    const rec = notes(h)[0]!
    expect(rec).toMatchObject({ op: 'approval_request', held: true, callerSid: SID_A })
    // Only what the leader reads of the step: no reason line, no detail, no proof.
    expect(rec.args).toEqual({ what: 'Push release 2.4 to origin', command: 'git push', cwd: '/work/marina', single_use: true })
    const text = JSON.stringify(rec)
    for (const never of ['callerProof', 'detail', 'diff --git', 'terminal_session', 'sess-term', 'request_only', 'mtaskzzz-0009', CALL_ID_ARG, 'oc-askonce01', 'oc-heldask', 'callId']) {
      expect(text, never).not.toContain(never)
    }
    // The asking call is named by a hash only, beside the step and never inside it.
    expect(rec.askKeyHash).toMatch(/^[0-9a-f]{64}$/)
  })

  it('the note names its asking call by the hash a store keeps of the ask that call makes, however the hold is asked, and is kept all the same', () => {
    // The write the op asks with, as the server that runs the call names it (ops/executor.ts
    // nextWriteOpId: the call's first write to the op's own route), and the hash a store keeps of it.
    const bind = (getOp('approval_request') as unknown as { bind: { method: string; path: string } }).bind
    expect(bind).toEqual({ method: 'POST', path: '/approvals' })
    const storeHash = (callId: string) => askKeyHashOf(writeOpId(callId, bind.method, bind.path, 0))
    const CALL = 'oc-askonce02_0001'
    for (const about of ABOUTS) {
      const h = host()
      // Every copy of one ask names the ask's call in its arguments, each under a new gateway call id.
      const first = ask(h, { ...SAMPLE, [CALL_ID_ARG]: CALL }, { about }) as { ok: boolean; result: Record<string, unknown> }
      const again = ask(h, { ...SAMPLE, [CALL_ID_ARG]: CALL }, { about }) as { ok: boolean; result: Record<string, unknown> }
      // Never left with nothing kept: the call is noted whatever its key, and its copy finds the note.
      expect(first, String(about)).toMatchObject({ ok: true, result: { held: true, op: 'approval_request', asked: false } })
      expect(again, String(about)).toMatchObject({ ok: true, result: { held: true, duplicate: true, heldAsk: first.result.heldAsk } })
      expect(notes(h), String(about)).toHaveLength(1)
      expect(notes(h)[0]!.askKeyHash, String(about)).toBe(storeHash(CALL))
      cleanupJournalDirs()
    }
    // A caller that names no call in its arguments: the gateway's own call id is the one the server takes.
    const plain = host()
    ask(plain, SAMPLE)
    expect(notes(plain)[0]!.askKeyHash).toBe(storeHash(`oc-heldask${String(n).padStart(3, '0')}_0001`))
    // A call id no server would take names no ask: the note is kept, with no hash (as an older host's).
    const bad = host()
    expect(ask(bad, { ...SAMPLE, [CALL_ID_ARG]: 'not-a-call-id' })).toMatchObject({ ok: true, result: { held: true } })
    expect(notes(bad)).toHaveLength(1)
    expect(Object.hasOwn(notes(bad)[0]!, 'askKeyHash')).toBe(false)
  })

  it('one record per step: every copy under a new call id, and a new line of the same command and folder, is the same note', () => {
    const h = host()
    const first = (ask(h, SAMPLE) as { result: Record<string, unknown> }).result
    const again = (ask(h, SAMPLE) as { result: Record<string, unknown> }).result
    const newLine = (ask(h, { ...SAMPLE, what: 'Push release 2.5 to origin' }) as { result: Record<string, unknown> }).result
    expect(again).toMatchObject({ duplicate: true, heldAsk: first.heldAsk })
    expect(newLine).toMatchObject({ duplicate: true, heldAsk: first.heldAsk })
    expect(notes(h)).toHaveLength(1)
    // Another step (another folder, no command and its own line), or the same step of another session: notes of their own.
    const other = (ask(h, { ...SAMPLE, cwd: '/work/acme' }) as { result: Record<string, unknown> }).result
    const bare = (ask(h, { what: 'Delete the old bucket' }) as { result: Record<string, unknown> }).result
    const otherSession = (ask(h, SAMPLE, { sid: SID_B }) as { result: Record<string, unknown> }).result
    expect(new Set([first.heldAsk, other.heldAsk, bare.heldAsk, otherSession.heldAsk]).size).toBe(4)
    expect(notes(h)).toHaveLength(4)
  })

  it('a note the leader took (acked) is not the next one: the same step asked in a later away period is a new record under a new id', () => {
    const clock = { now: Date.parse('2026-12-11T03:25:10Z') }
    const h = journalHost(journalTmpDir(), clock, { drains: [...MAC_DRAINS] })
    h.host.configure(jslice())
    const first = (ask(h, SAMPLE) as { result: Record<string, unknown> }).result
    const drained = h.journal.drain(JHOME, { kinds: [...MAC_DRAINS] }).records
    expect(drained).toHaveLength(1)
    h.journal.ack(JHOME, { upTo: Number(drained[0]!.seq) })
    expect(notes(h)).toEqual([])
    clock.now = Date.parse('2026-12-11T09:00:00Z')
    const later = (ask(h, SAMPLE) as { result: Record<string, unknown> }).result
    expect(later.duplicate).toBeUndefined()
    expect(later.heldAsk).not.toBe(first.heldAsk)
    expect(String(later.heldAsk).slice(0, 41)).toBe(String(first.heldAsk).slice(0, 41))
    expect(notes(h)).toHaveLength(1)
  })

  it('its step is the one the leader keys a held ask by (held-asks.ts stepKey), read as the leader reads the ask', () => {
    const cases: Array<Record<string, unknown>> = [
      SAMPLE,
      { what: ' Delete  the old bucket ' },
      { what: 'Publish', command: '  npm publish  ' },
      { what: 'Publish', command: 'npm publish', cwd: ' /work/acme/pkg ' },
    ]
    for (const args of cases) {
      const h = host()
      const id = String((ask(h, args) as { result: Record<string, unknown> }).result.heldAsk)
      const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined)
      const command = str(args.command, 200)
      const cwd = str(args.cwd, 400)
      const step = stepKey(cleanWhat(args.what), { ...(command ? { command } : {}), ...(cwd ? { cwd } : {}) })
      expect(id, JSON.stringify(args)).toBe(`held-ask-${createHash('sha256').update(`${SID_A}\n${step}`).digest('hex').slice(0, 32)}-${Date.parse('2026-12-11T03:25:10Z').toString(36)}`)
      cleanupJournalDirs()
    }
  })

  it('not kept: a caller the daemon did not see inside its session, a Mac that does not drain held-ask, an ask that says nothing', () => {
    const h = host()
    for (const proof of [null, { v: 1, verified: false, unchecked: true }, { v: 1, verified: false, pid: 77 }, { v: 1, verified: 'true' }]) {
      expect(ask(h, SAMPLE, { proof }), JSON.stringify(proof)).toBeNull()
    }
    // A caller outside the sessions this host knows of.
    expect(ask(h, SAMPLE, { sid: 'cccccccc-3333-4333-8333-333333333333' })).toBeNull()
    expect(ask(h, { what: '  ' })).toBeNull()
    expect(notes(h)).toEqual([])
    const older = host(MAC_DRAINS.filter((k) => k !== 'held-ask'))
    for (const about of ABOUTS) expect(ask(older, SAMPLE, { about }), `older Mac ${about ?? 'nothing_took'}`).toBeNull()
    expect(notes(older)).toEqual([])
  })
})

describe('the host CLI and the kept note', () => {
  let dir = ''
  let lines: Array<Record<string, any>> = []
  let answers: Array<Record<string, unknown>> = []
  let server: net.Server | null = null
  const saved = { socket: process.env.WALNUT_CALL_SOCKET, token: process.env.WALNUT_CALL_TOKEN }

  beforeEach(async () => {
    delete process.env.WALNUT_CALL_SOCKET
    delete process.env.WALNUT_CALL_TOKEN
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-ask-cli-'))
    lines = []
    server = net.createServer((sock) => {
      let buf = ''
      sock.on('data', (d) => {
        buf += d.toString()
        const nl = buf.indexOf('\n')
        if (nl === -1) return
        lines.push(JSON.parse(buf.slice(0, nl)))
        sock.end(JSON.stringify(answers.shift() ?? { ok: false, error: { code: 'hub_unreachable', message: 'no server' } }) + '\n')
      })
    })
    await new Promise<void>((resolve) => server!.listen(path.join(dir, 'gw.sock'), () => resolve()))
  })
  afterEach(async () => {
    await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
    if (saved.socket !== undefined) process.env.WALNUT_CALL_SOCKET = saved.socket
    if (saved.token !== undefined) process.env.WALNUT_CALL_TOKEN = saved.token
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('each copy the CLI sends again reaches the daemon under a new call id (the same _call_id in its args): so the note is keyed by step', async () => {
    // What a held answer looks like from the daemon (the hold's own answer is pinned above).
    const h = host()
    const held = ask(h, SAMPLE) as { ok: true; result: Record<string, unknown> }
    answers = [
      { ok: false, error: { code: 'hub_unreachable', message: 'no server' } },
      { ok: false, error: { code: 'hub_unreachable', message: 'no server' } },
      held,
    ]
    const says: string[] = []
    const outs: string[] = []
    const code = await runApprove({ what: String(SAMPLE.what), timeoutMs: 60_000, json: true, cwd: '/work/marina', command: 'git push', askerSession: SID_A }, {
      call: gatewayOpCall(path.join(dir, 'gw.sock'), SID_A), say: (l) => says.push(l), out: (l) => outs.push(l),
      sleep: async () => undefined, tokenDir: path.join(dir, 'tokens'),
    })
    const copies = lines.filter((l) => l.args?.name === 'approval_request')
    expect(copies).toHaveLength(3)
    expect(new Set(copies.map((l) => l.args.callId)).size, 'a new gateway call id per copy').toBe(3)
    expect(new Set(copies.map((l) => l.args.args[CALL_ID_ARG])).size, 'one _call_id for every copy').toBe(1)
    // Held: not asked, asked later; nothing waited on, withdrawn or called "not approved".
    expect(code).toBe(APPROVE_EXIT.pending)
    expect(lines.map((l) => l.args?.name)).toEqual(['approval_request', 'approval_request', 'approval_request'])
    expect(says.join('\n')).toContain(`not asked yet: your Mac is away`)
    expect(says.join('\n')).toContain(`${HELD_MARK} (${String(held.result.heldAsk)})`)
    expect(says.join('\n')).not.toMatch(/not approved|could not ask/)
    expect(JSON.parse(outs.at(-1)!)).toEqual({ status: 'held', held: held.result.heldAsk })
    // Nothing saved to pick up: nothing was asked.
    expect(fs.existsSync(path.join(dir, 'tokens')) ? fs.readdirSync(path.join(dir, 'tokens')).filter((f) => f.startsWith('apr-')) : []).toEqual([])
  })
})
