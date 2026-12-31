/**
 * Stand-ins for the led asks end to end tests (tests/e2e/led-asks-companion-e2e.test.ts,
 * tests/e2e/led-asks-host-word-e2e.test.ts, tests/e2e/led-asks-ask-again-e2e.test.ts), around a
 * real cloud-mode server:
 *
 *   fakeLedHost   a host's Walnut server as the companion sees it: a bridge socket that answers the
 *                 leader's commands (witness, claim, deliver) and sends `gateway-request` frames as
 *                 providers/follower-gateway-core.ts relays a call
 *   deviceCall    a paired device's HTTP call (the phone)
 *   macDrains     what the Mac said it drains, as its last drain would leave it
 *   hostCliCall   the ops of a `walnut approve` on that host, as its CLI gets them while the Mac is
 *                 away and the companion leads: each op relayed over the bridge, its answer read as
 *                 the host's Walnut server and the CLI read it
 *
 * The test file mocks src/constants.js before it imports this file, so everything here reads the
 * same temp home as the server under test.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { WebSocket } from 'ws'
import { createDevice } from '../../src/core/device-auth.js'
import { addBridgeConnectedHandler } from '../../src/web/ws/bridge-registry.js'
import { _resetCompanionJournalForTesting, companionJournalDir } from '../../src/core/companion-journal.js'
import { PROGRAM_CLIENT } from '../../src/lib/tool-answer-size.js'
import { newCallId } from '../../src/lib/op-call-id.js'
import { opFailure } from '../../src/lib/wait-through-restart.js'
import { saysAskAgain } from '../../src/providers/follower-gateway-core.js'
import type { OpCall, OpCallResult } from '../../src/core/approvals/cli-core.js'

export type LedReply = { ok: boolean; result?: Record<string, any>; code?: string; message?: string; api?: { status?: number; code?: string }; detail?: unknown }

export interface LedCallOpts {
  sid?: string
  /** The task the host names for the caller in its frame; `null`: it names none. */
  taskId?: string | null
  epoch?: number
  /** The caller proof the host's Walnut server writes; given, it goes with any op (a cancel too). */
  proof?: unknown
  noProof?: true
  /** More fields of the frame, as a host's process manager adds them. */
  frame?: Record<string, unknown>
}

/** A host's Walnut server as the companion sees it: its bridge, its leader book, the calls it relays. */
export interface FakeLedHost {
  alias: string
  book: { epoch: number; holder: 'primary' | 'backup' }
  /** Every `leader.deliver` the companion sent this host. */
  delivered: Array<Record<string, any>>
  /** One relayed call, as follower-gateway-core.ts sends it; the companion's `gateway-result`. */
  call: (name: string, args: Record<string, unknown>, opts?: LedCallOpts) => Promise<LedReply>
}

export interface LedHostWorld {
  port: number
  walnutId: string
  /** Every socket opened, for the test's teardown. */
  sockets: Set<WebSocket>
  /** Each host's pairing token, for a test that links one again. */
  tokens?: Map<string, string>
  /** The caller a frame names when the call does not: the session, and the task and title its host gives it. */
  callerOf: (alias: string) => { sid: string; taskId: string; title: string }
  /** The companion is another process: its registry is not here to say that the link is up (its first command says it). */
  apart?: true
  /** What this host answers a command the stand-in does not know (its fields after `ok`); undefined: a bare ok; null: its link ends with no answer; 'silent': no answer, the link stays. */
  answer?: (cmd: Record<string, any>, alias: string) => Record<string, unknown> | 'silent' | null | undefined
}

export async function fakeLedHost(world: LedHostWorld, alias: string, capabilities: string[]): Promise<FakeLedHost> {
  const token = world.tokens?.get(alias) ?? (await createDevice(`bridge-${alias}`, { kind: 'machine' })).token
  world.tokens?.set(alias, token)
  const ws = new WebSocket(`ws://127.0.0.1:${world.port}/bridge`, { headers: { Authorization: `Bearer ${token}` }, handshakeTimeout: 20_000 })
  world.sockets.add(ws)
  ws.on('error', () => {})
  const book: FakeLedHost['book'] = { epoch: 1, holder: 'primary' }
  const delivered: FakeLedHost['delivered'] = []
  const results = new Map<number, (r: LedReply) => void>()
  const send = (frame: Record<string, unknown>) => ws.send(JSON.stringify(frame))
  ws.on('message', (data) => {
    const cmd = JSON.parse(data.toString()) as Record<string, any>
    if (cmd.cmd === 'leader.witness') {
      // The host has not heard its primary for a long time: it lets the companion lead.
      send({ id: cmd.id, ok: true, walnuts: [{ walnutId: world.walnutId, epoch: book.epoch, holder: book.holder, primaryConnected: false, primaryHeardAgoMs: 3_600_000 }] })
    } else if (cmd.cmd === 'leader.claim') {
      book.epoch = cmd.epoch
      book.holder = 'backup'
      send({ id: cmd.id, ok: true, epoch: cmd.epoch })
    } else if (cmd.cmd === 'gateway-result') {
      send({ id: cmd.id, ok: true })
      const done = results.get(cmd.relayId)
      results.delete(cmd.relayId)
      // The reply's fields as every server writes them (gateway-core.ts gatewayErrorReplyFields).
      done?.(cmd.error !== undefined
        ? { ok: false, code: cmd.errorCode, message: cmd.error, api: cmd.api, detail: cmd.detail }
        : { ok: true, result: cmd.result })
    } else if (cmd.cmd === 'leader.deliver') {
      // A note for a session here, from the box that leads this host (offline-host-core.ts deliverFromLeader).
      delivered.push(cmd)
      send({ id: cmd.id, ok: true, result: { delivered: true, targetSessionId: cmd.delivery?.toSid, messageId: cmd.delivery?.messageId } })
    } else {
      const said = world.answer?.(cmd, alias)
      if (said === null) { ws.terminate(); return }
      if (said === 'silent') return
      send({ id: cmd.id, ok: true, ...said })
    }
  })
  const registered = world.apart ? new Promise<void>((resolve) => { ws.once('message', () => resolve()) }) : new Promise<void>((resolve) => {
    const off = addBridgeConnectedHandler((a) => { if (a === alias) { off(); resolve() } })
  })
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
  send({ ev: 'hello', hostAlias: alias, sids: [], capabilities })
  await registered
  let relayId = 0
  return {
    alias, book, delivered,
    call: (name, args, opts = {}) => new Promise<LedReply>((resolve, reject) => {
      const id = ++relayId
      const timer = setTimeout(() => { results.delete(id); reject(new Error(`no gateway-result for ${name}`)) }, 30_000)
      results.set(id, (r) => { clearTimeout(timer); resolve(r) })
      const own = world.callerOf(alias)
      const taskId = opts.taskId === undefined ? own.taskId : opts.taskId
      // The host's Walnut server writes the proof for the two ops whose route reads it (gateway-core.ts CALLER_PROOF_OPS).
      const proves = name === 'approval_request' || name === 'approval_consume' || opts.proof !== undefined
      send({
        ev: 'gateway-request', relayId: id, capability: 'tools.call', callerSid: opts.sid ?? own.sid,
        payload: {
          name, args, callId: newCallId(), client: PROGRAM_CLIENT,
          ...(proves && !opts.noProof ? { callerProof: opts.proof ?? { v: 1, verified: true, pid: 4242, process: 'zsh', ranBy: 'walnut approve --single-use' } } : {}),
        },
        walnutId: world.walnutId, epoch: opts.epoch ?? book.epoch, answerInMs: 25_000,
        // The host's own naming of the session (offline-host-core.ts callerOf).
        caller: { ...(taskId ? { taskId } : {}), title: own.title, host: alias },
        ...opts.frame,
      })
    }),
  }
}

/**
 * The ops of a `walnut approve` run on `host` while its Mac is away and the companion leads it, as
 * the run gets them (cli-core.ts OpCall). Each op goes to the companion over the bridge, as the
 * host's Walnut server relays a call its own server refused for want of a leader, and the answer is
 * read the way the two real readers do (their own tests: tests/providers/ask-again-host.test.ts):
 *   - follower-gateway-core.ts askElsewhere: the companion's "ask again" for a wait is the caller's
 *     answer as it is; anything else the companion took nothing of ends as this host's own refusal;
 *   - wn-cli.ts gatewayOpCall: a refusal with an API code is definite, the rest is "no answer now".
 * `first`: what answered before the Mac went away (the ask it made); undefined lets the op through.
 */
export function hostCliCall(host: FakeLedHost, opts: LedCallOpts & { first?: (name: string, args: Record<string, unknown>) => OpCallResult | undefined } = {}): OpCall {
  return async (name, args) => {
    const before = opts.first?.(name, args)
    if (before) return before
    const r = await host.call(name, args, opts)
    if (r.ok) return { ok: true, result: r.result }
    const answer = { ok: false, error: { code: r.code ?? 'internal', message: r.message ?? '', detail: r.detail } }
    const askAgain = name === 'approval_wait' && saysAskAgain(answer)
    const tookNothing = r.code === 'hub_unreachable' || r.code === 'needs_leader' || r.api?.code === 'needs_leader'
    if (tookNothing && !askAgain) return opFailure(`${name} needs your Mac, which does not answer right now`, { gatewayCode: 'needs_leader' })
    if (r.code === 'hub_timeout' || r.code === 'throttled') return { ok: false, message: r.message }
    const failure = opFailure(r.message ?? '', { gatewayCode: r.code })
    return askAgain && failure.noAnswerNow ? { ...failure, askAgain: true } : failure
  }
}

/** A paired device's call on the server under test. */
export async function deviceCall(port: number, token: string, method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }
}

/** What the Mac said it drains (companion-journal.ts drains.json), as its last drain would leave it. */
export async function macDrains(kinds: string[]): Promise<void> {
  await fs.mkdir(companionJournalDir(), { recursive: true })
  await fs.writeFile(path.join(companionJournalDir(), 'drains.json'), JSON.stringify({ v: 1, kinds, at: Date.now() }))
  _resetCompanionJournalForTesting()
}
