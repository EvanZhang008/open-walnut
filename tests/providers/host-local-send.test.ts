/**
 * A message between two sessions of one Walnut on one host is delivered by that
 * host's daemon even while the server answers (offline-host-core.ts
 * `handleLocal`, docs/plan/daemon-first-hosts.md "Same-host messages").
 *
 * Pinned:
 *   - what the host takes: an exact task id, an exact or 8+ session id, a
 *     printed `Title [8hex]` handle, both sessions of this Walnut, running here;
 *     the envelope and the reply are byte for byte the server's own;
 *   - what it leaves to the server (null = relay, nothing delivered): a task
 *     prefix or a title, a target or asker not running here, a task with two
 *     live sessions, an environment or lane session, a target on a permission
 *     prompt, a completed parent, an args file, a caller that is not a session
 *     of this Walnut here, any other op, an old twin without the prompt hook;
 *   - the message id the host picked rides the relayed payload, so a server
 *     that delivers it again writes it once;
 *   - the journal: every record is `online`, so nothing else waits for it, and
 *     the server is nudged; the server owns the row once it took it;
 *   - the server's throttle rules (10 a minute per sender, the same text twice).
 * Real files in a temp dir; delivery is a recorder.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { createOfflineHost, createOfflineHostCore, type HostSlice, type OfflineHostDeps, type OfflineRecord } from '../../src/providers/offline-host-core.js'
import { createOfflineJournal } from '../../src/providers/offline-journal-core.js'
import { createEnvelopeKit } from '../../src/core/peers/envelope-kit.js'
import { createSendRules } from '../../src/core/sessions/send-rules.js'
import { buildPeerWrapper } from '../../src/core/peers/peer-wrapper.js'
import { sessionHandle } from '../../src/core/peers/walnut-message-tag.js'
import { buildReplyTrailer, buildReplyDeliveryText, type SessionRequest } from '../../src/core/session-requests.js'

const HOME = '/fixture/walnut-home'
const A = 'aaaaaaaa-1111-4111-8111-111111111111'
const B = 'bbbbbbbb-2222-4222-8222-222222222222'
const C = 'cccccccc-3333-4333-8333-333333333333'
const D = 'dddddddd-4444-4444-8444-444444444444'
const E = 'eeeeeeee-5555-4555-8555-555555555555'
const TASK_A = 'mtaskaaa-0001'
const TASK_B = 'mtaskbbb-0002'

function slice(overrides: Partial<HostSlice> = {}): HostSlice {
  return {
    v: 1, home: HOME, hash: 'h1', asOf: Date.parse('2026-10-07T10:00:00Z'), host: 'devbox',
    sessions: [
      { sid: A, taskId: TASK_A, title: 'Leader: ship the release' },
      { sid: B, taskId: TASK_B, title: 'Worker: build the page' },
      { sid: C, taskId: 'mtaskccc-0003', title: 'Stopped sibling' },
      { sid: D, taskId: 'mtaskddd-0004', title: 'Twin one' },
      { sid: E, taskId: 'mtaskddd-0004', title: 'Twin two' },
    ],
    tasks: [
      { id: TASK_A, title: 'Leader: ship the release', phase: 'IN_PROGRESS', project: 'Acme' },
      { id: TASK_B, title: 'Worker: build the page', phase: 'IN_PROGRESS', project: 'Acme', parent_task_id: TASK_A },
      { id: 'mtaskccc-0003', title: 'Stopped sibling', phase: 'NEED_ACTION', project: 'Acme' },
      { id: 'mtaskddd-0004', title: 'Two sessions', phase: 'IN_PROGRESS', project: 'Acme' },
    ],
    requests: [],
    ...overrides,
  }
}

interface Harness {
  host: ReturnType<typeof createOfflineHost>
  delivered: Array<{ sid: string; text: string; messageId: string }>
  live: Set<string>
  prompts: Map<string, string>
  clock: { now: number }
  dir: string
  deps: OfflineHostDeps
  pings: string[]
  failDelivery: { reason: string | null }
  /** Whether a server of this Walnut is connected and answering (the daemon's gateway test). */
  serverUp: { v: boolean }
}

let dirs: string[] = []
const journals: Array<ReturnType<typeof createOfflineJournal>> = []

function harness(dir?: string, opts: { noPromptHook?: boolean } = {}): Harness {
  const d = dir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'host-local-send-'))
  dirs.push(d)
  const delivered: Harness['delivered'] = []
  const live = new Set([A, B, D, E])
  const prompts = new Map<string, string>()
  const clock = { now: Date.parse('2026-10-07T12:00:00Z') }
  const pings: string[] = []
  const failDelivery = { reason: null as string | null }
  const serverUp = { v: true }
  const deps: OfflineHostDeps = {
    fs, path, dir: d,
    now: () => clock.now,
    randomHex: (n) => randomBytes(n).toString('hex'),
    keyOf: (v) => createHash('sha1').update(v).digest('hex').slice(0, 12),
    kit: createEnvelopeKit(), rules: createSendRules(),
    log: () => {},
    isLive: (sid) => live.has(sid),
    turnActive: () => false,
    ...(opts.noPromptHook ? {} : { pendingPrompt: (sid: string) => prompts.get(sid) ?? null }),
    streamOffset: () => undefined,
    deliver: async (sid, text, messageId) => {
      if (failDelivery.reason) return { ok: false, reason: failDelivery.reason }
      delivered.push({ sid, text, messageId })
      return { ok: true }
    },
    onJournal: (home) => { pings.push(home) },
    serverAnswers: () => serverUp.v,
  }
  const host = createOfflineHost(deps)
  journals.push(host.journal)
  host.configure(slice())
  return { host, delivered, live, prompts, clock, dir: d, deps, pings, failDelivery, serverUp }
}

function send(h: Harness, sid: string, args: Record<string, unknown>, name = 'task_send') {
  const payload: Record<string, unknown> = { name, args }
  return { payload, result: h.host.handleLocal(HOME, sid, 'tools.call', payload) }
}

function records(h: Harness): OfflineRecord[] {
  return h.host.drain(HOME).records
}

beforeEach(() => { dirs = [] })
afterEach(() => {
  for (const journal of journals.splice(0)) journal.close()
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
})

describe('a same-host message while the server answers: the host delivers it', () => {
  it('by exact task id: the server\'s envelope, the server\'s answer shape, a nudge, and nothing held back', async () => {
    const h = harness()
    // Non-ASCII text (an accented letter and a CJK character) survives as is.
    const text = 'Please rebuild the page. Unicode stays: \u00e9\u4e2d'
    const { payload, result } = send(h, A, { to: TASK_B, text, title: 'Rebuild the page' })
    const r = await result
    expect(r?.ok).toBe(true)
    if (!r?.ok) return
    const requestId = String(r.result.requestId)
    expect(requestId).toMatch(/^rq-[a-f0-9]{12}$/)
    const envelope = buildPeerWrapper(text, {
      title: 'Leader: ship the release', shortId: A.slice(0, 8), sessionId: A, taskId: TASK_A, host: 'devbox', requestId,
    }, { title: 'Rebuild the page' })
    expect(h.delivered).toEqual([{ sid: B, text: `${envelope}\n${buildReplyTrailer({ id: requestId } as SessionRequest)}`, messageId: expect.stringMatching(/^qm-host-[a-f0-9]{16}$/) }])
    expect(r.result).toMatchObject({
      delivery: 'queued', via: 'host', targetSessionId: B, targetTitle: 'Worker: build the page', targetTaskId: TASK_B,
      target: { handle: sessionHandle('Worker: build the page', B), sessionId: B, taskId: TASK_B },
      messageId: h.delivered[0].messageId,
    })
    expect(String(r.result.outcome)).toContain('delivered on this host')
    expect(String(r.result.outcome)).not.toMatch(/not reachable|offline/i)
    expect(String(r.result.next)).toContain(requestId)
    expect(r.result.offline).toBeUndefined()
    // The id it picked is on the payload too (what a relay would carry).
    expect((payload.args as Record<string, unknown>).messageId).toBe(h.delivered[0].messageId)
    // Journaled for the server, online: other calls are not held back for it.
    expect(h.pings).toEqual([HOME, HOME])
    expect(h.host.hasRecords(HOME)).toBe(true)
    expect(h.host.pendingHandover(HOME)).toBe(false)
    const rec = records(h)
    expect(rec.map((x) => `${x.kind}:${x.online === true}`)).toEqual(['row:true', 'delivery:true'])
    expect(rec[0]).toMatchObject({ kind: 'row', row: { id: requestId, fromSessionId: A, toSessionId: B, toTaskId: TASK_B, status: 'pending' } })
    // Written into its live CLI: the row says so, and names the message, for the server's silent-target notice.
    expect(rec[0]).toMatchObject({ row: { messageId: h.delivered[0].messageId, reachedAt: new Date(h.clock.now).toISOString() } })
    expect(rec[1]).toMatchObject({ kind: 'delivery', fromSessionId: A, toSessionId: B, toTaskId: TASK_B, requestId, messageId: h.delivered[0].messageId })
    // The note's envelope and words ride the record: the server tells the worker's leader of a
    // direction it was not on (org/direction-notice.ts; 2026-12-08, rq-cdc6e022e63c went this way).
    expect((rec[1] as Record<string, unknown>).peerOpen).toBe(/^<walnut-message\b[^>]*>/.exec(envelope)![0])
    expect((rec[1] as Record<string, unknown>).peerOpen).toContain(`request="${requestId}"`)
    expect((rec[1] as Record<string, unknown>).peerWords).toBe(text)
  })

  it('by exact session id, an 8+ prefix, and a printed handle; a caller-given message id is kept', async () => {
    const h = harness()
    for (const to of [B, B.slice(0, 8), `Worker: build the page [${B.slice(0, 8)}]`]) {
      const r = await send(h, A, { to, text: `hello via ${to}`, expect_reply: false, messageId: `qm-given-${h.delivered.length}` }).result
      expect(r?.ok).toBe(true)
    }
    expect(h.delivered.map((d) => [d.sid, d.messageId])).toEqual([[B, 'qm-given-0'], [B, 'qm-given-1'], [B, 'qm-given-2']])
    // expect_reply false: deliveries only, no rows.
    expect(records(h).map((x) => x.kind)).toEqual(['delivery', 'delivery', 'delivery'])
  })

  it('a reply to a request this host opened: the server\'s reply text, the row settled, delivered to the asker', async () => {
    const h = harness()
    const asked = await send(h, A, { to: TASK_B, text: 'Is the page done?' }).result
    const requestId = String(asked?.ok && asked.result.requestId)
    const r = await send(h, B, { in_reply_to: requestId, text: 'Yes: deployed.', title: 'Done' }).result
    expect(r?.ok).toBe(true)
    if (!r?.ok) return
    const row = { id: requestId, preview: 'Is the page done?' } as SessionRequest
    expect(h.delivered[1]).toMatchObject({ sid: A, text: buildReplyDeliveryText(row, {
      title: 'Worker: build the page', shortId: B.slice(0, 8), sessionId: B, taskId: TASK_B, host: 'devbox',
    }, 'Yes: deployed.', { title: 'Done' }) })
    expect(r.result).toMatchObject({ delivery: 'queued', via: 'host', repliedTo: requestId, targetSessionId: A, targetTaskId: TASK_A })
    const rec = records(h)
    expect(rec.map((x) => x.kind)).toEqual(['row', 'delivery', 'row', 'delivery'])
    expect(rec[2]).toMatchObject({ kind: 'row', online: true, row: { id: requestId, status: 'replied' } })
    expect(rec[3]).toMatchObject({ kind: 'delivery', online: true, reply: true, requestId, toSessionId: A })
    expect((rec[3] as Record<string, unknown>).peerOpen).toBeUndefined()
  })

  it('a reply to the server\'s own request (the copy): delivered here and the settle journaled; a second answer is the server\'s', async () => {
    const h = harness()
    h.host.configure(slice({ hash: 'h2', requests: [{ id: 'rq-0123456789ab', fromSessionId: A, toSessionId: B, toTaskId: TASK_B, preview: 'Status?', status: 'pending', createdAt: '2026-10-07T11:00:00Z', deadlineAt: Date.parse('2026-10-07T13:00:00Z') }] }))
    const r = await send(h, B, { in_reply_to: 'rq-0123456789ab', text: 'Green.' }).result
    expect(r?.ok && r.result.repliedTo).toBe('rq-0123456789ab')
    expect(h.delivered.map((d) => d.sid)).toEqual([A])
    expect(records(h).map((x) => `${x.kind}:${x.online}`)).toEqual(['settle:true', 'delivery:true'])
    expect(await send(h, B, { in_reply_to: 'rq-0123456789ab', text: 'Still green.' }).result).toBeNull()
  })
})

describe('what the host leaves to the server (null: relay, nothing delivered)', () => {
  it.each([
    ['a task prefix', { to: 'mtaskbbb', text: 'x' }, A],
    ['a title', { to: 'Worker: build', text: 'x' }, A],
    ['a short session prefix', { to: B.slice(0, 7), text: 'x' }, A],
    ['a task with no live session here', { to: 'mtaskccc-0003', text: 'x' }, A],
    ['a session not running here', { to: C, text: 'x' }, A],
    ['a task with two live sessions', { to: 'mtaskddd-0004', text: 'x' }, A],
    ['one of two live sessions of a task, by its id', { to: D, text: 'x' }, A],
    ['the caller itself', { to: TASK_A, text: 'x' }, A],
    ['a session of another host or Walnut', { to: 'ffffffff-6666-4666-8666-666666666666', text: 'x' }, A],
    ['an empty text', { to: TASK_B, text: '   ' }, A],
    ['a caller that is no session of this Walnut here', { to: TASK_B, text: 'x' }, 'external'],
    ['a reply to a request this host does not hold', { in_reply_to: 'rq-ffffffffffff', text: 'x' }, B],
  ] as const)('%s', async (_label, args, caller) => {
    const h = harness()
    const { payload, result } = send(h, caller, { ...args })
    expect(await result).toBeNull()
    expect(h.delivered).toEqual([])
    expect(h.host.hasRecords(HOME)).toBe(false)
    // The id rides the payload the caller relays, whenever this host's session sent text.
    if (caller !== 'external' && String(args.text).trim()) expect((payload.args as Record<string, unknown>).messageId).toMatch(/^qm-host-/)
  })

  it('a target waiting on a permission prompt (the server parks the message until the human answers)', async () => {
    const h = harness()
    h.prompts.set(B, 'Bash')
    expect(await send(h, A, { to: TASK_B, text: 'x' }).result).toBeNull()
    expect(h.delivered).toEqual([])
  })

  it('an environment or lane session, by task or by id', async () => {
    const h = harness()
    h.host.configure(slice({ hash: 'h3', sessions: [{ sid: A, taskId: TASK_A, title: 'Leader' }, { sid: B, taskId: TASK_B, title: 'Triage', aside: true }] }))
    expect(await send(h, A, { to: TASK_B, text: 'x' }).result).toBeNull()
    expect(await send(h, A, { to: B, text: 'x' }).result).toBeNull()
  })

  it('an ACP session, by task or by id, even with a stray CLI live under its id here (2026-11-10)', async () => {
    const h = harness()
    // B runs on an ACP engine: its runner is the server's worker, whatever this host's registry holds.
    h.host.configure(slice({ hash: 'h3a', sessions: [{ sid: A, taskId: TASK_A, title: 'Leader' }, { sid: B, taskId: TASK_B, title: 'Codex worker', acp: true }],
      tasks: slice().tasks.map((t) => (t.id === TASK_B ? { ...t, session_id: B } : t)) }))
    expect(h.live.has(B)).toBe(true)
    expect(await send(h, A, { to: TASK_B, text: 'x' }).result).toBeNull()
    expect(await send(h, A, { to: B, text: 'x' }).result).toBeNull()
    // A request the ACP session asked: its answer is the server's to route, not written into that CLI.
    h.host.configure(slice({ hash: 'h3b', sessions: [{ sid: A, taskId: TASK_A, title: 'Leader' }, { sid: B, taskId: TASK_B, title: 'Codex worker' }] }))
    const asked = await send(h, B, { to: TASK_A, text: 'Which release?' }).result
    const id = String(asked?.ok && asked.result.requestId)
    h.host.configure(slice({ hash: 'h3c', sessions: [{ sid: A, taskId: TASK_A, title: 'Leader' }, { sid: B, taskId: TASK_B, title: 'Codex worker', acp: true }] }))
    expect(await send(h, A, { in_reply_to: id, text: 'the October one' }).result).toBeNull()
    expect(h.delivered.map((d) => d.sid)).toEqual([A])
  })

  it('a worker\'s message to its completed parent (the server says why)', async () => {
    const h = harness()
    h.host.configure(slice({ hash: 'h4', tasks: slice().tasks.map((t) => (t.id === TASK_A ? { ...t, phase: 'COMPLETE' } : t)) }))
    expect(await send(h, B, { to: TASK_A, text: 'report' }).result).toBeNull()
  })

  it('any session\'s message or answer to a COMPLETE task, forced or not (the server decides and says why)', async () => {
    const h = harness()
    const asked = await send(h, B, { to: TASK_A, text: 'Which release?' }).result
    const id = String(asked?.ok && asked.result.requestId)
    h.host.configure(slice({ hash: 'h5', tasks: slice().tasks.map((t) => (t.id === TASK_B ? { ...t, phase: 'COMPLETE', parent_task_id: undefined } : t)) }))
    expect(await send(h, A, { to: TASK_B, text: 'one more page' }).result).toBeNull()
    expect(await send(h, A, { to: TASK_B, text: 'one more page', force: true, reason: 'the release needs a pricing page too' }).result).toBeNull()
    expect(await send(h, A, { in_reply_to: id, text: 'the October one' }).result).toBeNull()
    expect(h.delivered.map((d) => d.sid)).toEqual([A])
  })

  it('a reply whose asker is not running here, waits on a prompt, or that the caller does not owe', async () => {
    const h = harness()
    const asked = await send(h, A, { to: TASK_B, text: 'Ping?' }).result
    const id = String(asked?.ok && asked.result.requestId)
    expect(await send(h, D, { in_reply_to: id, text: 'not mine' }).result).toBeNull()
    h.prompts.set(A, 'Edit')
    expect(await send(h, B, { in_reply_to: id, text: 'pong' }).result).toBeNull()
    h.prompts.clear()
    h.live.delete(A)
    expect(await send(h, B, { in_reply_to: id, text: 'pong' }).result).toBeNull()
    expect(h.delivered.map((d) => d.sid)).toEqual([B])
  })

  it('other ops, an args file, another capability, and an old twin without the prompt hook', async () => {
    const h = harness()
    expect(await h.host.handleLocal(HOME, A, 'tools.call', { name: 'task_get', args: { id: TASK_B } })).toBeNull()
    expect(await h.host.handleLocal(HOME, A, 'tools.call', { name: 'task_send', argsFile: '/tmp/args.json' })).toBeNull()
    expect(await h.host.handleLocal(HOME, A, 'tools.list', { name: 'task_send', args: { to: TASK_B, text: 'x' } })).toBeNull()
    expect(await h.host.handleLocal('/other/home', A, 'tools.call', { name: 'task_send', args: { to: TASK_B, text: 'x' } })).toBeNull()
    const old = harness(undefined, { noPromptHook: true })
    expect(await send(old, A, { to: TASK_B, text: 'x' }).result).toBeNull()
    expect([...h.delivered, ...old.delivered]).toEqual([])
  })

  // The host's own delivery is a third way in, beside HTTP and the page's socket (2026-12-27).
  it('a test run\'s message, whatever its label: whether it may write is the server\'s to say', async () => {
    const h = harness()
    for (const testRun of ['garden-check', 'production:garden-check']) {
      expect(await h.host.handleLocal(HOME, A, 'tools.call', { name: 'task_send', args: { to: TASK_B, text: 'x' }, testRun })).toBeNull()
    }
    expect(h.delivered).toEqual([])
  })

  it('a delivery that fails leaves no row and no record behind', async () => {
    const h = harness()
    h.failDelivery.reason = 'pipe closed'
    expect(await send(h, A, { to: TASK_B, text: 'x' }).result).toBeNull()
    expect(h.host.hasRecords(HOME)).toBe(false)
    // The row it made for the envelope went with it: no notice ever comes for it.
    h.failDelivery.reason = null
    await h.host.onResult(B, JSON.stringify({ type: 'result', is_error: false, result: 'done' }), 5)
    expect(await h.host.sweep()).toBe(0)
    expect(h.delivered).toEqual([])
  })
})

describe('an answer for the user (answers_ask) is never this host\'s to deliver (2026-11-06)', () => {
  // The server records it on the asking task and delivers it only to a task that runs
  // (ask-answer.ts answerReach); a plain delivery here would skip both.
  it('while the server answers: left to the server, even to a running same-host target', async () => {
    const h = harness()
    expect(await send(h, A, { to: TASK_B, text: 'Decided: ship it.', answers_ask: true, expect_reply: false }).result).toBeNull()
    expect(h.delivered).toEqual([])
    expect(h.host.hasRecords(HOME)).toBe(false)
  })

  it('a withdrawal stays on the server path, and a malformed one is refused offline before delivery', async () => {
    const h = harness()
    expect(await send(h, A, { to: TASK_B, text: 'Drop the ask.', withdraw_ask: true }).result).toBeNull()
    expect(h.delivered).toEqual([])
    h.serverUp.v = false
    for (const args of [
      { to: TASK_B, text: 'Drop the ask.', withdraw_ask: true },
      { to: TASK_B, text: 'Drop the ask.', withdraw_ask: true, answers_ask: true, user_words: 'Do not ask me about this again.' },
    ]) {
      const r = await h.host.handle(HOME, A, 'tools.call', { name: 'task_send', args })
      expect(r.ok).toBe(false)
      expect(JSON.stringify(r)).toContain('answers_ask' in args ? 'hub_unreachable' : 'bad_request')
      expect(h.delivered).toEqual([])
      expect(h.host.hasRecords(HOME)).toBe(false)
    }
  })

  it('while the server is away: refused as needing the server, nothing delivered or queued', async () => {
    const h = harness()
    h.serverUp.v = false
    const r = await h.host.handle(HOME, A, 'tools.call', { name: 'task_send', args: { to: TASK_B, text: 'Decided: ship it.', answers_ask: true } })
    expect(r.ok).toBe(false)
    expect(JSON.stringify(r)).toContain('hub_unreachable')
    expect(JSON.stringify(r)).toContain('answers_ask')
    expect(h.delivered).toEqual([])
    // A plain message the same way still goes in: only the answer is held back.
    const plain = await h.host.handle(HOME, A, 'tools.call', { name: 'task_send', args: { to: TASK_B, text: 'Ping.' } })
    expect(plain.ok).toBe(true)
    expect(h.delivered.map((d) => d.sid)).toEqual([B])
  })
})

describe('the server\'s throttle, applied by the host', () => {
  it('10 messages a minute per sender, then throttled with a retry time; the window frees them', async () => {
    const h = harness()
    for (let i = 0; i < 10; i++) expect((await send(h, A, { to: TASK_B, text: `step ${i}`, expect_reply: false }).result)?.ok).toBe(true)
    const over = await send(h, A, { to: TASK_B, text: 'step 10', expect_reply: false }).result
    expect(over?.ok).toBe(false)
    expect(!over?.ok && over?.error).toMatchObject({ code: 'throttled', retryAfterMs: expect.any(Number) })
    h.clock.now += 61_000
    expect((await send(h, A, { to: TASK_B, text: 'step 11', expect_reply: false }).result)?.ok).toBe(true)
  })

  it('the same words twice within seconds, with no id of their own, are one send tried twice: refused; later, or other words, are a new message', async () => {
    const h = harness()
    const say = async (text: string, more: Record<string, unknown> = {}) => (await send(h, A, { to: TASK_B, text, expect_reply: false, ...more }).result)
    expect((await say('same'))?.ok).toBe(true)
    const again = await say('same')
    expect(!again?.ok && again?.error.code).toBe('throttled')
    expect((await say('different'))?.ok).toBe(true)
    h.clock.now += 10_001
    expect((await say('same'))?.ok).toBe(true)
    // With an id, the id tells: the same words under another are a new message, the same id is a retry for five minutes.
    expect((await say('named', { messageId: 'qm-walk-1' }))?.ok).toBe(true)
    expect((await say('named', { messageId: 'qm-walk-2' }))?.ok).toBe(true)
    h.clock.now += 299_000
    const retry = await say('named', { messageId: 'qm-walk-1' })
    expect(!retry?.ok && retry?.error.code).toBe('throttled')
  })

  it('a send with no id is known by its words also once the gateway looked at it first, and one that wrote nothing is no repeat', async () => {
    const h = harness()
    const viaGateway = async (text: string) => {
      const payload: Record<string, unknown> = { name: 'task_send', args: { to: TASK_B, text, expect_reply: false } }
      expect(h.host.localCandidate(HOME, A, 'tools.call', payload)).toBe(true)
      return h.host.handleLocal(HOME, A, 'tools.call', payload)
    }
    h.failDelivery.reason = 'the pipe is gone'
    expect(await viaGateway('same')).toBeNull()
    h.failDelivery.reason = null
    expect((await viaGateway('same'))?.ok).toBe(true)
    const again = await viaGateway('same')
    expect(!again?.ok && again?.error.code).toBe('throttled')
    expect(h.delivered).toHaveLength(1)
  })
})

describe('who owns the request afterwards', () => {
  it('while the server answers, it speaks for the request: no notice from here, drained or not', async () => {
    const h = harness()
    const asked = await send(h, A, { to: TASK_B, text: 'Build it', reply_timeout: 60 }).result
    expect(asked?.ok).toBe(true)
    await h.host.onResult(B, JSON.stringify({ type: 'result', is_error: false, result: 'Built.' }), 999)
    h.clock.now += 61_000
    expect(await h.host.sweep()).toBe(0)
    expect(h.delivered.map((d) => d.sid)).toEqual([B])
    // The turn end it let pass is spent: a server that leaves later does not
    // make that old turn end speak.
    h.serverUp.v = false
    await h.host.onResult(B, JSON.stringify({ type: 'result', is_error: false, result: 'Built.' }), 999)
    expect(h.delivered.map((d) => d.sid)).toEqual([B])
  })

  it('a server gone before it took the row leaves it to the host: the next turn end is noticed here', async () => {
    const h = harness()
    const asked = await send(h, A, { to: TASK_B, text: 'Build it' }).result
    const id = String(asked?.ok && asked.result.requestId)
    h.serverUp.v = false
    await h.host.onResult(B, JSON.stringify({ type: 'result', is_error: false, result: 'Built.' }), 999)
    expect(h.delivered.map((d) => d.sid)).toEqual([B, A])
    expect(h.delivered[1].text).toContain(id)
    expect(h.delivered[1].text).toContain('Built.')
    // Journaled as the server would have settled it; that one is an offline record.
    const rec = records(h)
    expect(rec.map((x) => x.kind)).toEqual(['row', 'delivery', 'row', 'delivery'])
    expect(rec[2]).toMatchObject({ kind: 'row', row: { id, status: 'notified' } })
  })

  it('a server gone before it took the row: the deadline is noticed here too', async () => {
    const h = harness()
    await send(h, A, { to: TASK_B, text: 'Build it', reply_timeout: 60 }).result
    h.serverUp.v = false
    h.clock.now += 61_000
    expect(await h.host.sweep()).toBe(1)
    expect(h.delivered.map((d) => d.sid)).toEqual([B, A])
  })

  it('the server, once it took it: the drained row is never noticed here', async () => {
    const h = harness()
    const asked = await send(h, A, { to: TASK_B, text: 'Build it' }).result
    expect(asked?.ok).toBe(true)
    const drained = h.host.drain(HOME)
    // Drained, not yet acked: the server is taking it, the host stays quiet.
    await h.host.onResult(B, JSON.stringify({ type: 'result', is_error: false, result: 'Built.' }), 999)
    h.host.ack(HOME, Math.max(...drained.records.map((r) => r.seq)))
    await h.host.onResult(B, JSON.stringify({ type: 'result', is_error: false, result: 'Built again.' }), 1999)
    expect(h.delivered.map((d) => d.sid)).toEqual([B])
    expect(h.host.hasRecords(HOME)).toBe(false)
  })

  it('the records survive a daemon restart, still online', async () => {
    const h = harness()
    await send(h, A, { to: TASK_B, text: 'Persist me' }).result
    const restarted = harness(h.dir)
    expect(restarted.host.pendingHandover(HOME)).toBe(false)
    expect(restarted.host.hasRecords(HOME)).toBe(true)
    expect(records(restarted).every((r) => r.online === true)).toBe(true)
  })
})

describe('the source twin runs it from its text', () => {
  it('rebuilt under strict mode, it delivers the same envelope', async () => {
    const rebuild = <T>(fn: T): T => new Function('"use strict"; return ' + String(fn))() as T
    const h = harness()
    // The source twin inlines the host core and the journal core, each from its text.
    const journal = rebuild(createOfflineJournal)({
      fs: h.deps.fs, path: h.deps.path, dir: h.deps.dir, now: h.deps.now, randomHex: h.deps.randomHex, keyOf: h.deps.keyOf, log: h.deps.log,
      sha256: (body) => createHash('sha256').update(body).digest('hex'),
    })
    journals.push(journal)
    const copy = rebuild(createOfflineHostCore)({ ...h.deps, kit: rebuild(createEnvelopeKit)(), rules: rebuild(createSendRules)(), journal })
    copy.configure(slice())
    const r = await copy.handleLocal(HOME, A, 'tools.call', { name: 'task_send', args: { to: TASK_B, text: 'from the copy', expect_reply: false } })
    expect(r?.ok).toBe(true)
    expect(h.delivered[0].text).toBe(buildPeerWrapper('from the copy', {
      title: 'Leader: ship the release', shortId: A.slice(0, 8), sessionId: A, taskId: TASK_A, host: 'devbox',
    }))
  })
})
