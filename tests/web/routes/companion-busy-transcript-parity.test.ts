/**
 * The phone's transcript of a busy session on a dev host while the Mac is away: what the companion
 * answers equals what the Mac answers, and where the host gives no page the stream file's tail
 * reaches the person's messages (lean windows) and never calls a cut window whole.
 *
 * 2026-12-11 report: with the Mac off, a message sent from the phone to a big, busy session showed
 * for a second and was gone until the reply ended. The companion read the session as the last
 * 512 KB of its stream file. That file holds every token delta, so in a busy turn 512 KB was two
 * minutes: 10 to 13 rows, marked `truncated: false`, where the Mac's own answer had 152 rows back
 * 70 minutes, marked `truncated: true`. The phone replaced its 143 rows with the 12.
 *
 * ONE synthetic busy session, written as both files a host keeps of it (tests/helpers/busy-session-files.ts):
 *   the CLI's own transcript   60 finished turns, then a turn with three messages of the person
 *                              and 23 tool calls, still running; tool outputs of 30 KB make it
 *                              over 4 MB, so both readers take the windowed read a long session gets
 *   the stream file            the same lines as the CLI printed them, the person's words as
 *                              `walnut-injected` markers, and between them the turn's token
 *                              deltas (`stream_event` content_block_delta) and `thinking_tokens`
 *                              counters: 30 MB, megabytes of them after the person's last message
 * read by BOTH readers:
 *   the Mac's                  buildSessionTranscript, as GET /api/v1/sessions/:id/transcript calls it
 *   the companion's            buildTranscriptViaBridge, while it leads the session's host: the
 *                              host's own page, else the growing tail read of the stream file
 *                              (core/sessions/transcript-tail-window.ts). An older page comes
 *                              from the source the newest came from: the host's builder, or the tail
 *
 * A second copy of the same session (NOTIME) has a stream file whose CLI lines carry no
 * `timestamp` (an older CLI, another writer; only Walnut's markers are stamped): the tail's rows
 * then take their times from the stamped lines around them, never from the clock. A third (LOST)
 * has its stream file on the host and no CLI transcript there: the host builds every page of it
 * empty, so its newest page and its older pages both come from the tail.
 *
 * Real: both readers, the companion's listener view with a stand-in socket that answers a call
 * frame as the host's dialer does (the listener's own allowlist, then the host's own route table,
 * host-routes.ts `call`: its own-session check, its `lifecycle` member, its answer as JSON), with
 * this process a follower for as long as the host answers, as a host's Walnut server is; and the
 * process manager's own `read-history` (daemon-session-state.ts) over the synthetic stream file
 * for the bridge. So what is compared with the Mac's answer is what really crosses the link.
 * Stand-ins: the bridge registry, the backup leader (its view of the Mac), the copy's word on the
 * session's host, and the Threads a row is filed under (the leader's only: the `thread` case).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'
import { L, MB, BUSY_PERSON as PERSON, busyConversation, sessionSteps, writeBusySession, type BusySessionMade } from '../../helpers/busy-session-files.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-busy-transcript'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

const k = vi.hoisted(() => ({
  /**
   * The host's process manager: `current` (a `lean` tail, and every tail reply says whether its
   * window cut the file), `raw` (one from before `lean`: the raw tail, and it says `cut`), `older`
   * (one from before `cut` too: the raw tail and no word; its `status` gives the file's size),
   * `older-unknown` (the same, and it no longer holds the session, so no size either).
   */
  daemon: 'current' as 'current' | 'raw' | 'older' | 'older-unknown',
  read: async (_cmd: Record<string, unknown>): Promise<Record<string, unknown>> => ({ ok: false, error: 'not set up' }),
  sizeOf: (_sid: string): number => 0,
  /** Each command the bridge carried: the host's time on it, the bytes of file text it answered, and its reply as the JSON frame that crosses. */
  bridgeCalls: [] as Array<{ cmd: string; tailBytes?: number; lean?: boolean; ms: number; mainBytes: number; frameBytes: number }>,
  /** The leader's Threads file every row of a chat that keeps them under this thread (null: its own store, which is empty). */
  thread: null as null | { id: string; title: string },
}))

// The Threads a row is filed under, where rows get them at all: whether they do stays the real
// rule (replyThreadChat: the experiment on, a task that keeps Threads, and never on a follower).
vi.mock('../../../src/core/org/reply-thread-index.js', async (orig) => {
  const mod = await orig<typeof import('../../../src/core/org/reply-thread-index.js')>()
  return {
    ...mod,
    withReplyThreads: async (rows: readonly Record<string, unknown>[], ctx: never) => (k.thread ? rows.map((r) => ({ ...r, thread: k.thread })) : mod.withReplyThreads(rows as never, ctx)),
  }
})

vi.mock('../../../src/web/ws/bridge-registry.js', async (orig) => {
  const mod = await orig<typeof import('../../../src/web/ws/bridge-registry.js')>()
  return {
    ...mod,
    bridgeRequest: async (host: string, cmd: string, params: Record<string, unknown> = {}) => {
      if (host !== 'devbox') throw new mod.BridgeOfflineError(host)
      const startedAt = performance.now()
      let reply: Record<string, unknown>
      if (cmd === 'read-history') {
        // A process manager from before `lean` ignores it; one from before `cut` says none either.
        const { lean: _lean, ...known } = params
        reply = await k.read(k.daemon === 'current' ? params : known)
        if (k.daemon === 'older' || k.daemon === 'older-unknown') delete reply.cut
      } else if (cmd === 'status') {
        reply = k.daemon === 'older'
          ? { ok: true, exists: true, alive: true, mtime: '2026-12-11T17:43:00.000Z', size: k.sizeOf(String(params.sid)) }
          : { ok: true, exists: false }
      } else throw new Error(`unexpected ${cmd} to ${host}`)
      k.bridgeCalls.push({
        cmd, ...(cmd === 'read-history' ? { tailBytes: Number(params.tailBytes), lean: params.lean === true } : {}),
        ms: performance.now() - startedAt, mainBytes: Buffer.byteLength(String(reply.main ?? '')), frameBytes: Buffer.byteLength(JSON.stringify(reply)),
      })
      return reply
    },
    bridgeForHost: (host: string) => ({ connected: host === 'devbox' }),
    lastBridgeLossAt: () => null,
  }
})
// The Mac is away, and the companion leads the session's host.
vi.mock('../../../src/core/leader/backup-leader.js', () => ({
  getBackupLeader: async () => ({
    status: () => ({
      leading: [{ host: 'devbox', epoch: 3, since: 0 }],
      primaryLastSeenAt: Date.now() - 120_000, primaryHeard: true, backupAllowed: true,
      restartingUntil: null, lastDecision: null, takeoverMs: 60_000,
    }),
    leadFor: (host: string) => (host === 'devbox' ? { walnutId: 'wtest', epoch: 3 } : null),
    lostHost: () => {},
  }),
}))
vi.mock('../../../src/core/replication/kinds/gate.js', async (orig) => ({ ...(await orig<object>()), copyKindOff: async () => false }))
// The companion's copy says where the session runs (this process also plays the host, whose own row has no host).
vi.mock('../../../src/core/sessions/cloud-session-host.js', async (orig) => ({
  ...(await orig<object>()),
  resolveCloudSessionHost: async () => ({ host: 'devbox', processStatus: 'running' }),
}))

import { WALNUT_HOME, CLAUDE_HOME } from '../../../src/constants.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { encodeProjectPath, _resetHistoryCacheForTesting } from '../../../src/core/session-history.js'
import { buildSessionTranscript } from '../../../src/core/session-projection.js'
import { buildTranscriptViaBridge, type BridgePageWant } from '../../../src/web/routes/session-stream-v1.js'
import { _resetBridgeReadHistoryForTesting } from '../../../src/web/ws/bridge-read-history.js'
import { _resetCompanionListenerForTesting, attachHostListener } from '../../../src/core/session-channel/companion-listener.js'
import { _setHostTranscriptMsForTesting, _resetHostNoPageForTesting } from '../../../src/core/session-channel/companion-host-rows.js'
import { listenerCallRefusal } from '../../../src/core/session-channel/listener-wire.js'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import { _resetServerRoleForTesting, isFollower } from '../../../src/core/server-role.js'
import { addTask } from '../../../src/core/task-manager.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { setThreadsForEveryTask, _resetThreadsForEveryTaskForTesting } from '../../../src/core/org/keeps-threads.js'
import { TRANSCRIPT_RELAY_MAX_BYTES } from '../../../src/web/routes/session-transcript-relay.js'
import { createDaemonSessionState } from '../../../src/providers/daemon-session-state.js'
import { TAIL_WINDOW_STEPS, _resetTailWindowForTesting } from '../../../src/core/sessions/transcript-tail-window.js'

const SID = 'aaaaaaaa-7777-4777-8777-777777777777'
/** The same busy session, its stream file written without a time on the CLI's own lines (an older CLI, another writer). */
const NOTIME = 'dddddddd-6666-4666-8666-666666666666'
/** The same busy session, its CLI transcript not on the host: the host's builder answers every page of it empty. */
const LOST = 'eeeeeeee-5555-4555-8555-555555555555'
/** A short session of the same host: its whole stream file fits the window. */
const SMALL = 'bbbbbbbb-8888-4888-8888-888888888888'
/** A short session of a task that keeps Threads. */
const THREADED = 'cccccccc-9999-4999-8999-999999999999'
const CWD = '/home/dev/marina'
const WALNUT = 'ab'.repeat(16)
const STREAMS = path.join(WALNUT_HOME, 'host-streams')
const streamFile = (sid: string) => path.join(STREAMS, `${sid}.jsonl`)

// ── The synthetic sessions (the busy one, as both files: tests/helpers/busy-session-files.ts) ──

/** What the busy session's files are made of, in bytes, for the report. */
let made: BusySessionMade = { size: 0, deltas: 0, afterLastMessage: 0, cliSize: 0, cliMessages: 0 }
const cliFile = (sid: string) => path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`)

function writeSmallSession(): void {
  const { ask, toolCall, prose } = sessionSteps(SMALL)
  const steps = [ask('small-0', 'One short ask.'), toolCall('small-a', 'ls'), prose('small-0', 'Done.')]
  fs.writeFileSync(streamFile(SMALL), steps.map((s) => s.stream.map(L).join('')).join(''))
}

function writeThreadedSession(): void {
  const { ask, toolCall, prose } = sessionSteps(THREADED)
  const steps = [ask('thr-0', 'File the acme import under its thread.'), toolCall('thr-a', 'ls'), prose('thr-0', 'Filed.')]
  fs.writeFileSync(cliFile(THREADED), steps.map((s) => s.cli.map(L).join('')).join(''))
}

// ── The host: its process manager's read, and its service's answer to a call frame ──

/** `read-history` as the process manager answers it (daemon-session-state.ts cmdReadHistory), over the synthetic streams. */
function daemonRead(cmd: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const state = createDaemonSessionState({
      STREAMS_DIR: STREAMS, sessions: new Map(), followerReads: { ownerOf: () => undefined, ownRows: (_home: string | null, rows: unknown[]) => rows },
      logMsg: () => {},
      sendOk: (_ws: unknown, _id: number | null, data: Record<string, unknown>) => { resolve({ ok: true, ...data }) },
      sendError: (_ws: unknown, _id: number | null, error: string, data?: Record<string, unknown>) => { resolve({ ok: false, error, ...data }) },
    } as never)
    state.cmdReadHistory({ data: {} } as never, 1, cmd)
  })
}

const host = {
  /** A host whose Walnut does not have the transcript call yet. */
  older: false,
  answered: true,
  /** The sessions this host runs (host-boot.ts `owns`: its emitter's sessions and its own rows). */
  owns: new Set<string>([SID, NOTIME, LOST, SMALL, THREADED]),
  /** Each call frame the host's route table answered. */
  calls: [] as Array<{ member: unknown; args: unknown; ms: number; bytes: number; status: number; follower: boolean }>,
}

/** The host's own route table (host-routes.ts), as its dialer hands it a companion's call frame. */
const hostRoutes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(WALNUT_HOME, 'host-prompts'),
  owns: async (sid) => host.owns.has(sid),
})

/** `run` with this process a follower, as a host's Walnut server is (server-role.ts followerKind). */
async function asHostServer<T>(run: () => Promise<T>): Promise<T> {
  const before = process.env.WALNUT_HOST_SERVER
  process.env.WALNUT_HOST_SERVER = '1'
  _resetServerRoleForTesting()
  try { return await run() } finally {
    if (before === undefined) delete process.env.WALNUT_HOST_SERVER; else process.env.WALNUT_HOST_SERVER = before
    _resetServerRoleForTesting()
  }
}

/** The host's answer to a call frame (companion-dialer.ts answerCall): the listener's allowlist, then its own route table. */
async function hostReply(f: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const refusal = host.older ? 'not_callable' : listenerCallRefusal(f.method, f.path, f.body)
  if (refusal) return { status: 403, body: { ok: false, error: refusal } }
  const body = f.body as { member: string; args?: unknown }
  const startedAt = performance.now()
  let follower = false
  const answer = await asHostServer(async () => { follower = isFollower(); return hostRoutes.call(String(f.method), String(f.path), f.body) })
  host.calls.push({ member: body.member, args: body.args, ms: performance.now() - startedAt, bytes: Buffer.byteLength(JSON.stringify(answer.body)), status: answer.status, follower })
  return answer
}

async function linkHost(): Promise<void> {
  const h = attachHostListener('devbox', WALNUT, {
    send: (text) => {
      const f = JSON.parse(text) as Record<string, unknown>
      if (f.op !== 'call' || !host.answered) return
      void hostReply(f).then((r) => h.onText(JSON.stringify({ ch: 'door', op: 'reply', id: f.id, status: r.status, body: r.body })))
    },
    close: () => {},
  })
  const row = (sid: string) => ({ claudeSessionId: sid, taskId: 't1', judge: 'host', host: 'devbox', process_status: 'running', startedAt: '2026-12-11T16:00:00.000Z', lastActiveAt: '2026-12-11T17:43:00.000Z', mode: 'accept' })
  h.onText(JSON.stringify({ ch: 'sf', op: 'rows', rows: [row(SID), row(NOTIME), row(LOST), row(SMALL), row(THREADED)], upTo: 1, rowsAt: 1, logId: 'L' }))
  await h.idle()
}

type Row = { role: string; text: string; timestamp: string; kind?: string; detail?: string; thread?: unknown }
/** The rows a reader sees as text (what `visible` counts). */
const textRows = (rows: Row[]): Row[] => rows.filter((m) => !m.kind && m.text.trim() !== '')
/** The page a phone's first read asks for. */
const PHONE_VISIBLE = 20
const rowsOf = (t: Record<string, unknown>): Row[] => t.messages as Row[]

/** The companion's answer for `sid`, read from the session's host. */
async function companionRead(sid: string, rich = true, want: BridgePageWant = {}): Promise<{ transcript: Record<string, unknown>; rich: boolean }> {
  const r = await buildTranscriptViaBridge(sid, { rich, ...want })
  if (!r.ok) throw new Error(`the companion read gave no transcript: ${r.why}`)
  return { transcript: r.transcript, rich: r.rich === true }
}

beforeAll(async () => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(STREAMS, { recursive: true })
  await createSessionRecord(SID, '', '', CWD, { title: 'Busy session', initialProcessStatus: 'running' })
  made = writeBusySession({ sid: SID, streamFile: streamFile(SID), cliFile: cliFile(SID) })
  await createSessionRecord(NOTIME, '', '', CWD, { title: 'Busy session, no times on the CLI\'s stream lines', initialProcessStatus: 'running' })
  writeBusySession({ sid: NOTIME, streamFile: streamFile(NOTIME), cliFile: cliFile(NOTIME), cliTimestamps: false })
  await createSessionRecord(LOST, '', '', CWD, { title: 'Busy session, its CLI transcript not on the host', initialProcessStatus: 'running' })
  writeBusySession({ sid: LOST, streamFile: streamFile(LOST), cliFile: cliFile(LOST) })
  fs.rmSync(cliFile(LOST))
  writeSmallSession()
  // A task that keeps Threads, the thread line on: the leader's rows of its session get their thread.
  const { task } = await addTask({ title: 'Acme import' })
  await createSessionRecord(THREADED, task.id, '', CWD, { title: 'Threaded session', initialProcessStatus: 'running' })
  writeThreadedSession()
  await updateConfig({ experimental: { reply_thread_line: true } })
  setThreadsForEveryTask(true)
  k.read = daemonRead
  k.sizeOf = (sid) => fs.statSync(streamFile(sid)).size
}, 120_000)

afterAll(() => {
  hostRoutes.close()
  _resetThreadsForEveryTaskForTesting()
  _resetCompanionListenerForTesting()
  _setHostTranscriptMsForTesting(null)
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.rmSync(CLAUDE_HOME, { recursive: true, force: true })
})

beforeEach(async () => {
  k.daemon = 'current'
  k.bridgeCalls.length = 0
  host.older = false
  host.answered = true
  host.owns = new Set([SID, NOTIME, LOST, SMALL, THREADED])
  host.calls.length = 0
  k.thread = null
  _setHostTranscriptMsForTesting(null)
  _resetHostNoPageForTesting()
  _resetBridgeReadHistoryForTesting()
  _resetTailWindowForTesting()
  // The copy says both sessions run on devbox.
  _resetCompanionListenerForTesting({ copyHosts: async (sids) => new Map(sids.map((sid) => [sid, 'devbox'])) })
  await linkHost()
})

afterEach(() => { vi.useRealTimers() })

/**
 * `rows` are a run of the busy conversation's end, each row once and in order: by the words of each
 * message, and every tool call a different one (a row twice, or one left out where two pages meet, fails).
 */
function expectRunOfTheConversation(rows: Row[]): void {
  const all = busyConversation()
  expect(rows.length).toBeLessThanOrEqual(all.length)
  const want = all.slice(all.length - rows.length)
  expect(rows.map((m) => (m.kind === 'tool' ? 'tool' : m.text))).toEqual(want.map((w) => ('text' in w ? w.text : 'tool')))
  const calls = rows.filter((m) => m.kind === 'tool').map((m) => m.detail ?? '')
  for (const [i, w] of want.filter((x) => 'command' in x).entries()) expect(calls[i], `tool call ${i}`).toContain((w as { command: string }).command)
}

describe('a busy session on a dev host, read by the Mac and by the companion while it leads', () => {
  it('the synthetic session is the measured shape: megabytes of deltas since the person\'s last message', () => {
    expect(made.size).toBeGreaterThan(30 * MB)
    expect(made.deltas / made.size).toBeGreaterThan(0.8)
    expect(made.afterLastMessage).toBeGreaterThan(12 * MB)
    // The CLI's own transcript holds no delta: a seventh of the stream file, and still past the 4 MB a tail read parses.
    expect(made.cliSize).toBeGreaterThan(4 * MB)
    expect(made.cliSize).toBeLessThan(made.size / 6)
  })

  for (const rich of [true, false]) {
    it(`the companion's answer has the Mac's rows, in the Mac's order, and its truncated (${rich ? 'rich' : 'slim'})`, async () => {
      const mac = await buildSessionTranscript(SID, { rich, live: true })
      const got = await companionRead(SID, rich)

      expect(rowsOf(got.transcript)).toEqual(mac.messages)
      expect(got.transcript.truncated).toBe(mac.truncated)
      expect(got.rich).toBe(rich)

      // The Mac's page is the newest hundred messages of a longer conversation: more exist before it.
      expect(mac.truncated).toBe(true)
      expect(mac.messages.length).toBeGreaterThanOrEqual(100)
      const texts = rowsOf(got.transcript).map((m) => m.text)
      // The busy turn pushed nothing out: the person's three messages and the turns before them are there.
      for (const words of PERSON) expect(texts).toContain(words)
      expect(texts).toContain('Turn 59 done.')
      expect(texts).toContain('Turn 50 done.')

      // The host built the page, as a follower and through its own route: one call on its link, no read of the stream file.
      expect(host.calls.map((c) => [c.member, c.status, c.follower])).toEqual([['readTranscriptPage', 200, true]])
      expect(k.bridgeCalls).toEqual([])
    })
  }

  it('what differs from the Mac\'s answer is said: no row of the host\'s page has a thread (a host keeps no Threads), and nothing else differs', async () => {
    k.thread = { id: 'th-acme', title: 'Acme import' }
    const mac = await buildSessionTranscript(THREADED, { rich: true, live: true })
    // The leader files the rows of a chat that keeps Threads under their thread.
    expect(mac.messages.filter((m) => m.thread).map((m) => m.text)).toEqual(['File the acme import under its thread.', 'Filed.'])
    const got = await companionRead(THREADED)
    expect(host.calls.map((c) => [c.member, c.status, c.follower])).toEqual([['readTranscriptPage', 200, true]])
    // The host is a follower: the same rule gives its rows none, whatever the leader's Threads hold.
    expect(rowsOf(got.transcript).filter((m) => 'thread' in m)).toEqual([])
    expect(rowsOf(got.transcript)).toEqual(mac.messages.map(({ thread: _thread, ...row }) => row))
    expect(got.transcript.truncated).toBe(mac.truncated)
    expect(got.rich).toBe(true)
  })

  it('a session that is not the host\'s own is refused by the host\'s route, the tail answers, and the host is still asked for its other sessions', async () => {
    host.owns.delete(SMALL)
    const got = await companionRead(SMALL)
    expect(host.calls.map((c) => [c.member, c.status])).toEqual([['readTranscriptPage', 403]])
    expect(got.rich).toBe(false)
    expect(rowsOf(got.transcript).map((m) => m.text)).toEqual(['One short ask.', 'Bash', 'Done.'])
    expect(k.bridgeCalls.map((c) => c.cmd)).toEqual(['read-history'])
    // A refusal about one session says nothing about the host: its next session gets its page.
    expect((await companionRead(THREADED)).rich).toBe(true)
  })

  it('what the host puts on the link is the page, never more than the relay\'s 512 KB', async () => {
    await companionRead(SID)
    expect(host.calls).toHaveLength(1)
    expect(host.calls[0].bytes).toBeLessThanOrEqual(TRANSCRIPT_RELAY_MAX_BYTES + 1024)
  })

  it('a host that takes no transcript call, its process manager current: the lean windows hold the person\'s messages, deltas or not, and say rows are missing', async () => {
    host.older = true
    const mac = await buildSessionTranscript(SID, { rich: true, live: true })
    const got = await companionRead(SID, true, { visible: PHONE_VISIBLE })
    const texts = rowsOf(got.transcript).map((m) => m.text)
    // 13 MB of deltas since the person's last message, and it is there, with the two before it.
    for (const words of PERSON) expect(texts).toContain(words)
    // The page the phone asked for: the window grew until it held that many rows a reader sees as text.
    expect(textRows(rowsOf(got.transcript)).length).toBeGreaterThanOrEqual(PHONE_VISIBLE)
    // In the Mac's order: the page is the end of the Mac's conversation, by the words of each row.
    const macTexts = mac.messages.map((m) => m.text)
    const shared = Math.min(texts.length, macTexts.length)
    expect(texts.slice(-shared)).toEqual(macTexts.slice(-shared))
    expect(got.transcript.truncated).toBe(true)
    expect(got.rich).toBe(false)
    // Every window was asked lean, smallest first, none past the largest, each frame its window at most.
    const reads = k.bridgeCalls.filter((c) => c.cmd === 'read-history')
    expect(k.bridgeCalls.map((c) => c.cmd)).toEqual(reads.map(() => 'read-history'))
    expect(reads.map((c) => c.lean)).toEqual(reads.map(() => true))
    expect(reads.map((c) => c.tailBytes)).toEqual(TAIL_WINDOW_STEPS.slice(0, reads.length))
    expect(reads.length).toBeGreaterThan(1)
    for (const c of reads) expect(c.mainBytes).toBeLessThanOrEqual(c.tailBytes!)
  })

  it('a host that takes no transcript call, its process manager from before the lean tail: the raw windows, grown to the largest, hold no row before the person\'s last message, and say rows are missing', async () => {
    host.older = true
    const mac = await buildSessionTranscript(SID, { rich: true, live: true })
    for (const daemon of ['raw', 'older', 'older-unknown'] as const) {
      k.daemon = daemon
      k.bridgeCalls.length = 0
      _resetBridgeReadHistoryForTesting()
      const got = await companionRead(SID, true, { visible: PHONE_VISIBLE })
      // The windows are minutes of the busy turn: far fewer rows than the Mac's page, none of the person's.
      expect(rowsOf(got.transcript).length, daemon).toBeLessThan(mac.messages.length / 2)
      expect(rowsOf(got.transcript).length, daemon).toBeGreaterThan(0)
      for (const words of PERSON) expect(rowsOf(got.transcript).map((m) => m.text), daemon).not.toContain(words)
      // It read as far as the largest window for the rows asked, and found none of them.
      expect(k.bridgeCalls.filter((c) => c.cmd === 'read-history').map((c) => c.tailBytes), daemon).toEqual([...TAIL_WINDOW_STEPS])
      expect(textRows(rowsOf(got.transcript)), daemon).toEqual([])
      // So it must not read as the whole conversation.
      expect(got.transcript.truncated, daemon).toBe(true)
      expect(got.rich, daemon).toBe(false)
    }
  })

  // 2026-12-12 review: the host built only the newest page, and its older page was read from the
  // stream file's tail, another builder: one row where the two met was in neither page.
  for (const [shape, sid] of [['its CLI lines stamped', SID], ['its CLI lines without a time', NOTIME]] as const) {
    it(`an older page is built by the session's host as its newest was (the stream file ${shape}): the leader's own older page for the same cursor, and the two pages together hold every row once`, async () => {
      const newest = await companionRead(sid, true, { visible: PHONE_VISIBLE })
      expect(newest.rich).toBe(true)
      const cursor = rowsOf(newest.transcript)[0].timestamp
      host.calls.length = 0
      const older = await buildTranscriptViaBridge(sid, { rich: true, before: cursor, visible: PHONE_VISIBLE })
      if (!older.ok) throw new Error(`no older page: ${older.why}`)
      const rows = rowsOf(older.transcript)

      // The host's older page is the leader's for the same cursor: rows, order, `truncated`, rich as asked.
      const mac = await buildSessionTranscript(sid, { rich: true, live: true, before: cursor, visible: PHONE_VISIBLE })
      expect(mac.messages.length).toBeGreaterThan(0)
      expect(rows).toEqual(mac.messages)
      expect(older.transcript.truncated).toBe(mac.truncated)
      expect(older.rich).toBe(true)
      expect(textRows(rows).length).toBeGreaterThanOrEqual(PHONE_VISIBLE)
      for (const m of rows) expect(m.timestamp < cursor, m.timestamp).toBe(true)

      // The host was asked, with the cursor, and the stream file was not read.
      expect(host.calls.map((c) => [c.member, c.status, c.follower])).toEqual([['readTranscriptPage', 200, true]])
      expect((host.calls[0].args as Array<{ before?: string }>)[0].before).toBe(cursor)
      expect(k.bridgeCalls).toEqual([])

      // The two pages together are the leader's two pages, and a run of the conversation: every
      // row once, none twice, none left out where they meet.
      const macNewest = await buildSessionTranscript(sid, { rich: true, live: true, visible: PHONE_VISIBLE })
      const both = [...rows, ...rowsOf(newest.transcript)]
      expect(both).toEqual([...mac.messages, ...macNewest.messages])
      expectRunOfTheConversation(both)

      // And the page before that one, asked with this page's own first row.
      const cursor2 = rows[0].timestamp
      const older2 = await buildTranscriptViaBridge(sid, { rich: true, before: cursor2, visible: PHONE_VISIBLE })
      if (!older2.ok) throw new Error(`no second older page: ${older2.why}`)
      expect(rowsOf(older2.transcript)).toEqual((await buildSessionTranscript(sid, { rich: true, live: true, before: cursor2, visible: PHONE_VISIBLE })).messages)
      expectRunOfTheConversation([...rowsOf(older2.transcript), ...both])
    })
  }

  /** The `before` of each page the host was asked since `host.calls` was emptied (undefined: a newest page). */
  const hostPagesAsked = (): Array<string | undefined> => host.calls.map((c) => (c.args as Array<{ before?: string }>)[0].before)

  // 2026-12-12 review (C1): the host answered the older page of such a session empty, which passed
  // as "nothing older": the phone's Load earlier was gone for good, with 40 rows above its page.
  it('a session whose CLI transcript is not on the host: its newest page comes from the stream file\'s tail, and so does the older page asked with that page\'s first row, with rows, saying more exist above it', async () => {
    const newest = await companionRead(LOST, true, { visible: PHONE_VISIBLE })
    // The host built the newest page empty, so the tail answered it.
    expect(host.calls.map((c) => [c.member, c.status])).toEqual([['readTranscriptPage', 200]])
    expect(newest.rich).toBe(false)
    expect(newest.transcript.truncated).toBe(true)
    const newestRows = rowsOf(newest.transcript)
    expectRunOfTheConversation(newestRows)
    const cursor = newestRows[0].timestamp

    host.calls.length = 0
    const older = await buildTranscriptViaBridge(LOST, { rich: true, before: cursor, visible: PHONE_VISIBLE })
    if (!older.ok) throw new Error(`no older page: ${older.why}`)
    const rows = rowsOf(older.transcript)
    // Rows, all older than the cursor, ending right before the newest page: no row twice, none left out.
    expect(textRows(rows).length).toBeGreaterThanOrEqual(10)
    for (const m of rows) expect(m.timestamp < cursor, m.timestamp).toBe(true)
    expectRunOfTheConversation([...rows, ...newestRows])
    // More rows exist above it (the conversation has 60 turns before the busy one), and it says so.
    expect(rows.length + newestRows.length).toBeLessThan(busyConversation().length)
    expect(older.transcript.truncated).toBe(true)
    // The tail's page: a slim build.
    expect(older.rich).toBeUndefined()
    // The host was asked the older page, which it built empty, and at most once more for its newest
    // page of the session (not when the one asked a moment ago is still held).
    const asked = hostPagesAsked()
    expect(asked[0]).toBe(cursor)
    expect(asked.slice(1).every((before) => before === undefined) && asked.length <= 2, JSON.stringify(asked)).toBe(true)

    // It is the page the tail alone gives for that cursor (a host that takes no transcript call).
    host.older = true
    _resetHostNoPageForTesting()
    _resetBridgeReadHistoryForTesting()
    _resetTailWindowForTesting()
    const viaTail = await buildTranscriptViaBridge(LOST, { rich: true, before: cursor, visible: PHONE_VISIBLE })
    if (!viaTail.ok) throw new Error(`no older page from the tail: ${viaTail.why}`)
    expect(rows).toEqual(rowsOf(viaTail.transcript))
    expect(older.transcript.truncated).toBe(viaTail.transcript.truncated)
  })

  it('a session the host reads, paged to its start: every page is the host\'s, the last one is empty and not truncated, and the stream file is never read for it', async () => {
    const newest = await companionRead(SID, true, { visible: PHONE_VISIBLE })
    const all = [...rowsOf(newest.transcript)]
    let last: { rows: Row[]; truncated: unknown; rich: unknown } = { rows: all, truncated: newest.transcript.truncated, rich: newest.rich }
    let pages = 0
    while (last.rows.length > 0) {
      // More pages than the conversation has rows: a page that never empties fails here, not at the case's timeout.
      expect(++pages).toBeLessThan(busyConversation().length)
      host.calls.length = 0
      const older = await buildTranscriptViaBridge(SID, { rich: true, before: all[0].timestamp, visible: PHONE_VISIBLE })
      if (!older.ok) throw new Error(`no older page ${pages}: ${older.why}`)
      last = { rows: rowsOf(older.transcript), truncated: older.transcript.truncated, rich: older.rich }
      all.unshift(...last.rows)
    }
    // The page at the start: no rows, nothing more above it, the host's own word.
    expect(last).toEqual({ rows: [], truncated: false, rich: true })
    // What settled it is the host's newest page of the session, which has rows: asked after the
    // empty page (or still held from a moment ago), never the tail.
    const asked = hostPagesAsked()
    expect(asked[0]).toBe(all[0].timestamp)
    expect(asked.slice(1).every((before) => before === undefined) && asked.length <= 2, JSON.stringify(asked)).toBe(true)
    expect(k.bridgeCalls).toEqual([])
    // The pages together are the whole conversation, every row once.
    expect(all).toHaveLength(busyConversation().length)
    expectRunOfTheConversation(all)
  })

  it('a host that takes no transcript call: an older page of the tail\'s page is read from the stream file too, only rows strictly older than the page\'s first row, ending right before it', async () => {
    host.older = true
    const newest = await companionRead(SID, true, { visible: PHONE_VISIBLE })
    expect(newest.rich).toBe(false)
    const cursor = rowsOf(newest.transcript)[0].timestamp
    const older = await buildTranscriptViaBridge(SID, { rich: true, before: cursor, visible: PHONE_VISIBLE })
    if (!older.ok) throw new Error(`no older page: ${older.why}`)
    const rows = rowsOf(older.transcript)
    // As many as the largest lean window reaches past the cursor: a page short of what was asked
    // still answers, and the page before it is the one that needs the Mac.
    expect(textRows(rows).length).toBeGreaterThanOrEqual(10)
    for (const m of rows) expect(m.timestamp < cursor, m.timestamp).toBe(true)
    // The Mac's own older page for the same cursor ends on the same row: no hole, and nothing shown twice.
    const mac = await buildSessionTranscript(SID, { rich: false, live: true, before: cursor, visible: PHONE_VISIBLE })
    expect(rows.at(-1)!.timestamp).toBe(mac.messages.at(-1)!.timestamp)
    const shared = Math.min(rows.length, mac.messages.length)
    expect(rows.slice(-shared).map((m) => m.text)).toEqual(mac.messages.slice(-shared).map((m) => m.text))
    expectRunOfTheConversation([...rows, ...rowsOf(newest.transcript)])
    // The tail's page is a slim build, and it says more rows exist above it.
    expect(older.rich).toBeUndefined()
    expect(older.transcript.truncated).toBe(true)
    expect(k.bridgeCalls.filter((c) => c.cmd === 'read-history').map((c) => c.lean)).toContain(true)

    // A process manager from before the lean tail: its largest raw window ends after the person's
    // last message, far from the cursor, so the older page is not here (the route says it needs the Mac).
    k.daemon = 'raw'
    _resetBridgeReadHistoryForTesting()
    _resetTailWindowForTesting()
    expect(await buildTranscriptViaBridge(SID, { rich: true, before: cursor, visible: PHONE_VISIBLE })).toEqual({ ok: false, why: 'no_lines' })
  })

  // 2026-12-12 review: a line without a `timestamp` took the time of the read. A hardening for
  // such a file (an older CLI, another writer): its rows' times come from the stamped lines around them.
  it('the tail of a stream file whose CLI lines carry no time: two reads at different clock times give the same rows with the same times, none the time of a read, never decreasing, and the phone finds a row it holds in the page', async () => {
    host.older = true
    const mac = await buildSessionTranscript(NOTIME, { rich: true, live: true })
    vi.useFakeTimers({ toFake: ['Date'] })
    const pages: Array<{ now: string; rows: Row[]; truncated: unknown }> = []
    for (const now of ['2026-12-12T09:00:00.000Z', '2026-12-12T10:30:00.000Z']) {
      vi.setSystemTime(new Date(now))
      _resetBridgeReadHistoryForTesting()
      _resetTailWindowForTesting()
      const got = await companionRead(NOTIME, true, { visible: PHONE_VISIBLE })
      expect(got.rich).toBe(false)
      pages.push({ now, rows: rowsOf(got.transcript), truncated: got.transcript.truncated })
    }
    vi.useRealTimers()
    const [first, second] = pages
    expect(second.rows).toEqual(first.rows)
    expect(first.truncated).toBe(true)
    // The page is the conversation's end, the person's three messages in it.
    expectRunOfTheConversation(first.rows)
    for (const words of PERSON) expect(first.rows.map((m) => m.text)).toContain(words)
    expect(textRows(first.rows).length).toBeGreaterThanOrEqual(PHONE_VISIBLE)
    // No row carries the time of a read: every time is from the session's own day.
    for (const { now, rows } of pages) for (const m of rows) expect(m.timestamp < now && m.timestamp.startsWith('2026-12-11T'), `${m.text} at ${m.timestamp}, read at ${now}`).toBe(true)
    // Times never decrease in file order.
    const times = first.rows.map((m) => m.timestamp)
    expect([...times].sort()).toEqual(times)
    // The phone's own rule for a newest page: it keeps the rows it holds from before the page only
    // when a row it holds is not earlier than the page's first row; else it replaces them all with
    // the page. A phone that holds the leader's newest page finds such a row.
    expect(mac.messages.some((m) => m.timestamp >= first.rows[0].timestamp)).toBe(true)
  })

  it('the tail of a stream file whose CLI lines carry no time: an older page asked with the page\'s own first row repeats no row and leaves none out', async () => {
    host.older = true
    const newest = rowsOf((await companionRead(NOTIME, true, { visible: PHONE_VISIBLE })).transcript)
    const cursor = newest[0].timestamp
    const older = await buildTranscriptViaBridge(NOTIME, { rich: true, before: cursor, visible: PHONE_VISIBLE })
    if (!older.ok) throw new Error(`no older page: ${older.why}`)
    const rows = rowsOf(older.transcript)
    expect(rows.length).toBeGreaterThan(0)
    // What the phone keeps of an older page: the rows older than its cursor. All of them are.
    for (const m of rows) expect(m.timestamp < cursor, `${m.text} at ${m.timestamp}`).toBe(true)
    expectRunOfTheConversation([...rows, ...newest])
    // The same page on a second read: the same rows, the same times.
    _resetBridgeReadHistoryForTesting()
    _resetTailWindowForTesting()
    const again = await buildTranscriptViaBridge(NOTIME, { rich: true, before: cursor, visible: PHONE_VISIBLE })
    expect(again.ok && rowsOf(again.transcript)).toEqual(rows)
  })

  it('raw windows of a stream file whose CLI lines carry no time hold no stamped line: no page is made of rows without a time, the read is a miss the copy is marked with', async () => {
    host.older = true
    k.daemon = 'raw'
    const got = await buildTranscriptViaBridge(NOTIME, { rich: true, visible: PHONE_VISIBLE })
    expect(got).toMatchObject({ ok: false, why: 'beyond_scan', missed: 'source_failed', emptyWindow: { messages: [], truncated: true } })
    expect(k.bridgeCalls.filter((c) => c.cmd === 'read-history').map((c) => c.tailBytes)).toEqual([...TAIL_WINDOW_STEPS])
  })

  it('a file the window holds whole is not truncated, where the host can say so', async () => {
    host.older = true
    const read = async (daemon: typeof k.daemon) => {
      k.daemon = daemon
      k.bridgeCalls.length = 0
      _resetBridgeReadHistoryForTesting()
      return (await companionRead(SMALL)).transcript
    }
    const whole = await read('current')
    expect(rowsOf(whole).map((m) => m.text)).toEqual(['One short ask.', 'Bash', 'Done.'])
    expect(whole.truncated).toBe(false)
    expect(k.bridgeCalls.map((c) => c.cmd)).toEqual(['read-history'])
    // An older process manager: the file's size, from the session's status, says the same.
    expect((await read('older')).truncated).toBe(false)
    expect(k.bridgeCalls.map((c) => c.cmd)).toEqual(['read-history', 'status'])
    // No word and no size: the answer does not claim to be whole.
    expect((await read('older-unknown')).truncated).toBe(true)
  })

  it('a host that does not answer the call in time: the tail answers, within the deadline', async () => {
    // The host never answers: a read with no deadline on its page would never end (the test's own timeout would).
    host.answered = false
    _setHostTranscriptMsForTesting(150)
    const got = await companionRead(SID)
    expect(got.rich).toBe(false)
    expect(got.transcript.truncated).toBe(true)
    expect(k.bridgeCalls.map((c) => c.cmd)).toEqual(['read-history'])
  })

  it('measured cost on the 30 MB stream file (printed for the report)', async () => {
    // A cold build first: nothing parsed is kept, as for a host asked for the first time.
    _resetHistoryCacheForTesting()
    const viaHost = await companionRead(SID)
    const page = host.calls[0]
    // A phone polls: the next build of an unchanged transcript.
    _resetBridgeReadHistoryForTesting()
    await companionRead(SID)
    const warm = host.calls[1]
    const mac = await buildSessionTranscript(SID, { rich: true, live: true })
    // The fallback, as a phone's first read asks it, from a current process manager (lean windows),
    // one from before the lean tail (raw windows, `cut` said) and one from before `cut` too.
    host.older = true
    const cursor = rowsOf(viaHost.transcript)[0].timestamp
    const tailOf = async (daemon: typeof k.daemon) => {
      k.daemon = daemon
      k.bridgeCalls.length = 0
      _resetBridgeReadHistoryForTesting()
      _resetTailWindowForTesting()
      const startedAt = performance.now()
      const t = (await companionRead(SID, true, { visible: PHONE_VISIBLE })).transcript
      const ms = Math.round((performance.now() - startedAt) * 10) / 10
      const reads = k.bridgeCalls.filter((c) => c.cmd === 'read-history')
      // Each frame is its window at most, whatever the file's size (its JSON frame escapes the text's quotes).
      for (const c of reads) expect(c.mainBytes).toBeLessThanOrEqual(c.tailBytes!)
      const newestReads = k.bridgeCalls.length
      const older = await buildTranscriptViaBridge(SID, { rich: true, before: cursor, visible: PHONE_VISIBLE })
      return {
        rows: rowsOf(t).length, textRows: textRows(rowsOf(t)).length, truncated: t.truncated, holdsThePersonsLastMessage: rowsOf(t).some((m) => m.text === PERSON[2]),
        windows: reads.map((c) => c.tailBytes), hostMsPerWindow: reads.map((c) => Math.round(c.ms * 10) / 10), bytesOnBridge: reads.map((c) => c.frameBytes),
        commands: k.bridgeCalls.slice(0, newestReads).map((c) => c.cmd), wholeReadMs: ms,
        olderPageOfTheHostsPage: older.ok ? { rows: rowsOf(older.transcript).length, truncated: older.transcript.truncated } : older.why,
      }
    }
    const lean = await tailOf('current')
    const raw = await tailOf('raw')
    const rawNoCut = await tailOf('older')
    console.log(`[busy-transcript cost] ${JSON.stringify({
      streamFileBytes: made.size, deltaShare: Math.round((made.deltas / made.size) * 1000) / 1000, bytesAfterLastMessage: made.afterLastMessage,
      cliTranscriptBytes: made.cliSize, cliTranscriptLines: made.cliMessages,
      mac: { rows: mac.messages.length, truncated: mac.truncated },
      hostPage: { rows: rowsOf(viaHost.transcript).length, truncated: viaHost.transcript.truncated, hostMsCold: Math.round(page.ms * 10) / 10, hostMsNext: Math.round(warm.ms * 10) / 10, bytesOnLink: page.bytes },
      leanWindows: lean,
      rawWindowsOfAProcessManagerBeforeLean: raw,
      rawWindowsOfOneBeforeCutToo: rawNoCut,
    })}`)
  })
})
