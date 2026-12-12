/**
 * What a phone's polls of a session on a dev host cost while the Mac is away, when the session's
 * host gives no transcript page, or gives it slowly (2026-12-11 review of the host-built page).
 *
 * A phone polls a busy session every few seconds, and a busy session moves on every line, so
 * nothing kept "until the session moves" is kept at all. Before these rules:
 *   - a host that did not answer cost EVERY poll the page's whole deadline (8 s) before the tail;
 *   - a host older than the call was sent a frame on every poll;
 *   - the page took one of the two permits of the host's bridge reads, so two pages that hung made
 *     a third session's read wait;
 *   - the host started a new build for every poll that came after the companion gave up on one.
 *
 * Real: the companion's reader (buildTranscriptViaBridge), its listener view with a stand-in
 * socket that answers a call frame through the host's own route table and `lifecycle` member, the
 * transcript builder, and the process manager's own `read-history` over the synthetic stream
 * files. Stand-ins: the bridge registry, the backup leader, the copy's word on the session's host.
 * The builder is counted and can be held (a slow build) or made to fail.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-page-polls'))
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

const k = vi.hoisted(() => ({
  read: async (_cmd: Record<string, unknown>): Promise<Record<string, unknown>> => ({ ok: false, error: 'not set up' }),
  /** The bridge read of the stream file never answers. */
  bridgeHangs: false,
  /** A bridge read of a window larger than this never answers (0: every window answers). */
  hangsPast: 0,
  bridgeCalls: [] as string[],
  /** Each page the host's builder was asked to build: its session and whether it was a rich one. */
  builds: [] as Array<[string, boolean]>,
  /** A build waits for this before it runs (a slow host). */
  gate: null as Promise<void> | null,
  /** The next build throws. */
  failBuild: false,
  /** The host's builder does not read `before`: it answers its newest page for an older one (a host from before older pages). */
  dropsBefore: false,
}))

vi.mock('../../../src/web/ws/bridge-registry.js', async (orig) => {
  const mod = await orig<typeof import('../../../src/web/ws/bridge-registry.js')>()
  return {
    ...mod,
    bridgeRequest: async (host: string, cmd: string, params: Record<string, unknown> = {}) => {
      if (host !== 'devbox') throw new mod.BridgeOfflineError(host)
      k.bridgeCalls.push(`${cmd}:${String(params.sid).slice(0, 4)}`)
      if (cmd === 'read-history') {
        const hangs = k.bridgeHangs || (k.hangsPast > 0 && Number(params.tailBytes) > k.hangsPast)
        return hangs ? new Promise<Record<string, unknown>>(() => {}) : k.read(params)
      }
      if (cmd === 'status') return { ok: true, exists: false }
      throw new Error(`unexpected ${cmd}`)
    },
    bridgeForHost: (host: string) => ({ connected: host === 'devbox' }),
    lastBridgeLossAt: () => null,
  }
})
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
vi.mock('../../../src/core/sessions/cloud-session-host.js', async (orig) => ({
  ...(await orig<object>()),
  resolveCloudSessionHost: async () => ({ host: 'devbox', processStatus: 'running' }),
}))
import { WALNUT_HOME, CLAUDE_HOME } from '../../../src/constants.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../../src/core/session-history.js'
import { buildTranscriptViaBridge, freshReadBudgetMs, _setFreshViaHostBudgetMsForTesting, FRESH_VIA_HOST_BUDGET_MS, PHONE_READ_BUDGET_MS, PHONE_REQUEST_TIMEOUT_MS } from '../../../src/web/routes/session-stream-v1.js'
import { STEP_TRANSLATE_WAIT_MS } from '../../../src/core/sessions/step-translate.js'
import { TAIL_WINDOW_STEPS, _resetTailWindowForTesting } from '../../../src/core/sessions/transcript-tail-window.js'
import { _resetBridgeReadHistoryForTesting, noteSessionContentChanged, HOST_PAGES_PER_HOST, READ_HISTORY_PER_HOST } from '../../../src/web/ws/bridge-read-history.js'
import { _resetCompanionListenerForTesting, attachHostListener } from '../../../src/core/session-channel/companion-listener.js'
import { _setHostTranscriptMsForTesting, _resetHostNoPageForTesting, hostGivesNoPage, HOST_NO_PAGE_MS, HOST_TRANSCRIPT_MS } from '../../../src/core/session-channel/companion-host-rows.js'
import { listenerCallRefusal } from '../../../src/core/session-channel/listener-wire.js'
import { createHostSessionRoutes } from '../../../src/core/session-channel/host-routes.js'
import { StartBundles } from '../../../src/core/session-channel/host-port.js'
import * as relay from '../../../src/web/routes/session-transcript-relay.js'
import { createDaemonSessionState } from '../../../src/providers/daemon-session-state.js'

/** Six sessions of one host: more than the pages it builds at a time. */
const SIDS = ['a', 'b', 'c', 'd', 'e', 'f'].map((c, i) => `${c.repeat(8)}-${String(i + 1).repeat(4)}-4${String(i + 1).repeat(3)}-8${String(i + 1).repeat(3)}-${String(i + 1).repeat(12)}`)
const [A, B, C] = SIDS
const CWD = '/home/dev/acme'
const WALNUT = 'cd'.repeat(16)
const STREAMS = path.join(WALNUT_HOME, 'host-streams')
const L = (o: unknown): string => JSON.stringify(o) + '\n'
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
/** Every ask already made has reached the host's builder, or joined the build that runs. */
const turnOfTheLoop = (): Promise<void> => new Promise((r) => setImmediate(r))

/** One short session, as both files its host keeps: the CLI's own transcript and the stream file. */
function writeSession(sid: string): void {
  const ts = '2026-12-11T17:00:00.000Z'
  const words = `ask of ${sid.slice(0, 4)}`
  const said = { type: 'assistant', uuid: `a-${sid}`, timestamp: '2026-12-11T17:00:05.000Z', message: { id: `m-${sid}`, role: 'assistant', content: [{ type: 'text', text: 'done' }] } }
  const dir = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${sid}.jsonl`), L({ type: 'user', uuid: `u-${sid}`, timestamp: ts, message: { role: 'user', content: [{ type: 'text', text: words }] } }) + L(said))
  fs.writeFileSync(path.join(STREAMS, `${sid}.jsonl`), L({ type: 'user', subtype: 'walnut-injected', message: { role: 'user', content: words }, walnutMessageId: `qm-${sid.slice(0, 4)}`, timestamp: ts }) + L({ type: 'assistant', message: said.message, parent_tool_use_id: null, timestamp: said.timestamp }))
}

/** `read-history` as the process manager answers it (daemon-session-state.ts cmdReadHistory). */
function daemonRead(cmd: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const state = createDaemonSessionState({
      STREAMS_DIR: STREAMS, sessions: new Map(), followerReads: { ownerOf: () => undefined, ownRows: (_h: string | null, rows: unknown[]) => rows },
      logMsg: () => {},
      sendOk: (_ws: unknown, _id: number | null, data: Record<string, unknown>) => { resolve({ ok: true, ...data }) },
      sendError: (_ws: unknown, _id: number | null, error: string, data?: Record<string, unknown>) => { resolve({ ok: false, error, ...data }) },
    } as never)
    state.cmdReadHistory({ data: {} } as never, 1, cmd)
  })
}

const host = {
  /** A host whose Walnut does not take the transcript call yet. */
  older: false,
  /** Sessions whose page call the host never answers. */
  hang: new Set<string>(),
  /** Sessions whose page the builder answers empty (a transcript it cannot read). */
  empty: new Set<string>(),
  /** How long the host takes to answer a page. */
  delayMs: 0,
  /** The call frames that reached the host. */
  frames: 0,
}

const hostRoutes = createHostSessionRoutes({
  enabled: async () => true, runner: async () => ({}) as never, bundles: new StartBundles(), channel: () => null,
  emit: () => {}, enqueue: async () => {}, spillDir: path.join(WALNUT_HOME, 'host-prompts'),
  owns: async (sid) => SIDS.includes(sid),
})
const pageCall = (sid: string, rich: boolean) => hostRoutes.call('POST', '/host-api/sessions/call', { sid, target: 'lifecycle', member: 'readTranscriptPage', args: [{ rich }] }) as Promise<{ status: number; body: { ok: boolean; value?: { messages: unknown[] } } }>

/** The host's answer to a call frame (companion-dialer.ts answerCall), or none for a call it hangs on. */
async function hostReply(f: Record<string, unknown>): Promise<{ status: number; body: unknown } | null> {
  host.frames++
  const refusal = host.older ? 'not_callable' : listenerCallRefusal(f.method, f.path, f.body)
  if (refusal) return { status: 403, body: { ok: false, error: refusal } }
  const sid = (f.body as { sid: string }).sid
  if (host.hang.has(sid)) return null
  if (host.delayMs > 0) await sleep(host.delayMs)
  if (host.empty.has(sid)) return { status: 200, body: { ok: true, value: { version: 1, sessionId: sid, exportedAt: '2026-12-11T17:00:06.000Z', truncated: false, messages: [] } } }
  return hostRoutes.call(String(f.method), String(f.path), f.body)
}

async function linkHost(): Promise<void> {
  const h = attachHostListener('devbox', WALNUT, {
    send: (text) => {
      const f = JSON.parse(text) as Record<string, unknown>
      if (f.op !== 'call') return
      void hostReply(f).then((r) => { if (r) h.onText(JSON.stringify({ ch: 'door', op: 'reply', id: f.id, status: r.status, body: r.body })) })
    },
    close: () => {},
  })
  const row = (sid: string) => ({ claudeSessionId: sid, taskId: 't1', judge: 'host', host: 'devbox', process_status: 'running', startedAt: '2026-12-11T16:00:00.000Z', lastActiveAt: '2026-12-11T17:43:00.000Z', mode: 'accept' })
  h.onText(JSON.stringify({ ch: 'sf', op: 'rows', rows: SIDS.map(row), upTo: 1, rowsAt: 1, logId: 'L' }))
  await h.idle()
}

/** One poll of `sid`: how long it took and what answered (`page`: the host built it). */
async function poll(sid: string): Promise<{ ms: number; rows: number; page: boolean }> {
  const t0 = Date.now()
  const r = await buildTranscriptViaBridge(sid, { rich: true })
  if (!r.ok) throw new Error(`no transcript: ${r.why}`)
  return { ms: Date.now() - t0, rows: (r.transcript.messages as unknown[]).length, page: r.rich === true }
}

/** The page's deadline in these cases: long enough to tell a wait from none on a loaded machine. */
const WAIT_MS = 1_500
/**
 * A page deadline longer than a case's own timeout: a poll that waited for the host's page under
 * it would never end inside the case, so a poll that ends did not wait for one (no span of wall
 * clock is held under a number: tests/helpers/wall-clock-bound.ts).
 */
const OUTLASTS_THE_CASE_MS = 120_000

beforeAll(async () => {
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.mkdirSync(STREAMS, { recursive: true })
  for (const sid of SIDS) { await createSessionRecord(sid, '', '', CWD, { title: 'polled', initialProcessStatus: 'running' }); writeSession(sid) }
  k.read = daemonRead
  // The host's builder, counted; held or failed when a case says so. A spy on the module's own
  // export, not a module mock: a mock's factory is not given to imports that run at the same
  // time from one file, and builds that start together are what these cases are about.
  const build = relay.handlePrimaryTranscriptRelay
  vi.spyOn(relay, 'handlePrimaryTranscriptRelay').mockImplementation(async (sid, raw) => {
    k.builds.push([sid, raw.rich === true])
    if (k.gate) await k.gate
    if (k.failBuild) { k.failBuild = false; throw new Error('the transcript could not be read') }
    if (k.dropsBefore) { const { before: _before, beforeId: _beforeId, ...newest } = raw; return build(sid, newest) }
    return build(sid, raw)
  })
  // Every module a poll loads is loaded before a case measures one.
  _resetCompanionListenerForTesting({ copyHosts: async (sids) => new Map(sids.map((sid) => [sid, 'devbox'])) })
  await linkHost()
  await poll(A)
}, 120_000)

afterAll(() => {
  vi.restoreAllMocks()
  hostRoutes.close()
  _resetCompanionListenerForTesting()
  _setHostTranscriptMsForTesting(null)
  _setFreshViaHostBudgetMsForTesting(null)
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  fs.rmSync(CLAUDE_HOME, { recursive: true, force: true })
})

beforeEach(async () => {
  Object.assign(host, { older: false, delayMs: 0, frames: 0 })
  host.hang.clear()
  host.empty.clear()
  Object.assign(k, { bridgeHangs: false, hangsPast: 0, gate: null, failBuild: false, dropsBefore: false })
  _resetTailWindowForTesting()
  k.bridgeCalls.length = 0
  k.builds.length = 0
  _setHostTranscriptMsForTesting(WAIT_MS)
  _setFreshViaHostBudgetMsForTesting(null)
  _resetHostNoPageForTesting()
  _resetBridgeReadHistoryForTesting()
  _resetCompanionListenerForTesting({ copyHosts: async (sids) => new Map(sids.map((sid) => [sid, 'devbox'])) })
  await linkHost()
})

describe('a host that gives no page costs one wait, not one per poll', () => {
  it('a host that does not answer: the first poll waits out the page\'s deadline, the polls after it go straight to the tail though the session moved, and no frame goes out', async () => {
    host.hang.add(A)
    const first = await poll(A)
    expect(first.ms).toBeGreaterThanOrEqual(WAIT_MS - 50)
    expect(first).toMatchObject({ page: false, rows: 2 })
    expect(hostGivesNoPage('devbox')).toBe(true)
    // From here a poll that waited for the host's page would not end inside this case.
    _setHostTranscriptMsForTesting(OUTLASTS_THE_CASE_MS)
    // A busy session moves on every line: nothing kept until then is kept.
    for (let i = 0; i < 3; i++) {
      noteSessionContentChanged(A)
      expect(await poll(A), `poll ${i + 2}`).toMatchObject({ page: false, rows: 2 })
    }
    // Its other sessions do not pay the wait either.
    expect(await poll(B)).toMatchObject({ page: false, rows: 2 })
    expect(host.frames).toBe(1)
    expect(k.bridgeCalls.filter((c) => c === 'read-history:aaaa')).toHaveLength(4)
  }, 60_000)

  it('a host older than the call is sent one frame, not one per poll', async () => {
    host.older = true
    for (let i = 0; i < 3; i++) {
      expect(await poll(A)).toMatchObject({ page: false, rows: 2 })
      noteSessionContentChanged(A)
    }
    await poll(B)
    expect(host.frames).toBe(1)
  }, 60_000)

  it('it is asked again once the window ended, and at once when it links anew (a host that restarted may have updated)', async () => {
    host.older = true
    await poll(A)
    expect(hostGivesNoPage('devbox')).toBe(true)
    expect(hostGivesNoPage('devbox', Date.now() + HOST_NO_PAGE_MS - 1_000)).toBe(true)
    // The window ended: the host, updated meanwhile, builds the page.
    expect(hostGivesNoPage('devbox', Date.now() + HOST_NO_PAGE_MS)).toBe(false)
    host.older = false
    noteSessionContentChanged(A)
    expect(await poll(A)).toMatchObject({ page: true, rows: 2 })

    host.older = true
    noteSessionContentChanged(A)
    expect((await poll(A)).page).toBe(false)
    expect(hostGivesNoPage('devbox')).toBe(true)
    // The host links anew, inside the window.
    host.older = false
    await linkHost()
    expect(hostGivesNoPage('devbox')).toBe(false)
    noteSessionContentChanged(A)
    expect((await poll(A)).page).toBe(true)
    expect(30_000 <= HOST_NO_PAGE_MS && HOST_NO_PAGE_MS <= 60_000).toBe(true)
  }, 60_000)

  it('a reason about one session says nothing about the host: its other sessions get their page, and the session is asked again once it moved', async () => {
    host.empty.add(A)
    expect((await poll(A)).page).toBe(false)
    expect(hostGivesNoPage('devbox')).toBe(false)
    expect((await poll(B)).page).toBe(true)
    // Unchanged, the null is reused like an answer; moved, the host is asked again.
    await poll(A)
    expect(host.frames).toBe(2)
    noteSessionContentChanged(A)
    host.empty.clear()
    expect((await poll(A)).page).toBe(true)
    expect(host.frames).toBe(3)
  }, 60_000)

  it('two sessions whose page hangs do not hold up a third: the page waits on the listener link\'s own permits, never on the bridge reads\' two', async () => {
    expect(HOST_PAGES_PER_HOST).toBeGreaterThan(READ_HISTORY_PER_HOST)
    host.hang.add(A)
    host.hang.add(B)
    // The order the polls end in: the third ends while the two that hang still wait for their page
    // (a deadline of seconds, so a busy machine does not end them first).
    _setHostTranscriptMsForTesting(5_000)
    const ended: string[] = []
    const hung = [poll(A), poll(B)].map((p, i) => p.then((r) => { ended.push(i === 0 ? 'A' : 'B'); return r }))
    await vi.waitFor(() => expect(host.frames).toBe(2), { timeout: 10_000 })
    const third = await poll(C)
    expect(ended).toEqual([])
    expect(third).toMatchObject({ page: true, rows: 2 })
    for (const p of await Promise.all(hung)) expect(p).toMatchObject({ page: false, rows: 2 })
  }, 60_000)

  it('the wait for a page counts the wait for a permit: a session behind slow builds gets its tail at the one deadline', async () => {
    // Every page takes most of the deadline; one more session than the host builds at a time.
    host.delayMs = WAIT_MS * 0.75
    const ahead = SIDS.slice(0, HOST_PAGES_PER_HOST).map((sid) => poll(sid))
    await vi.waitFor(() => expect(host.frames).toBe(HOST_PAGES_PER_HOST), { timeout: 10_000 })
    const behind = await poll(SIDS[HOST_PAGES_PER_HOST])
    // Its build would start at 0.75 of the deadline and end at 1.5: the tail answers at 1. A wait
    // that began only once it had a permit would have ended at 1.75, with the page.
    expect(behind.page).toBe(false)
    for (const p of await Promise.all(ahead)) expect(p.page).toBe(true)
    // A slow page is still a page: the host is not set aside for it.
    expect(hostGivesNoPage('devbox')).toBe(false)
    // The build left behind starts before the next case counts builds.
    await vi.waitFor(() => expect(k.builds).toHaveLength(HOST_PAGES_PER_HOST + 1), { timeout: 10_000 })
  }, 60_000)

  it('the two reads together end inside one budget: a tail that does not come answers a miss the copy is marked with, in time', async () => {
    host.hang.add(A)
    k.bridgeHangs = true
    _setFreshViaHostBudgetMsForTesting(WAIT_MS + 500)
    // Neither read ever comes: without the one budget this read would not end inside the case.
    const r = await buildTranscriptViaBridge(A, { rich: true })
    expect(r).toEqual({ ok: false, why: 'timeout', missed: 'slow_source' })
    // The worst case of one phone read, against the phone's 30 s: the relay to a Mac asked first, then what this budget is given of the rest.
    expect(HOST_TRANSCRIPT_MS).toBeLessThan(FRESH_VIA_HOST_BUDGET_MS)
    expect(relay.TRANSCRIPT_NEWEST_RELAY_TIMEOUT_MS + freshReadBudgetMs(relay.TRANSCRIPT_NEWEST_RELAY_TIMEOUT_MS)).toBeLessThanOrEqual(PHONE_READ_BUDGET_MS)
    expect(PHONE_READ_BUDGET_MS).toBeLessThan(30_000)
  }, 60_000)

  it('what ran before the read of the host counts: an older page whose relay took its 20 s leaves the host what is left of the phone\'s wait', () => {
    _setFreshViaHostBudgetMsForTesting(null)
    expect(freshReadBudgetMs(0)).toBe(FRESH_VIA_HOST_BUDGET_MS)
    expect(freshReadBudgetMs(relay.TRANSCRIPT_NEWEST_RELAY_TIMEOUT_MS)).toBe(PHONE_READ_BUDGET_MS - relay.TRANSCRIPT_NEWEST_RELAY_TIMEOUT_MS)
    expect(relay.TRANSCRIPT_PAGE_RELAY_TIMEOUT_MS + freshReadBudgetMs(relay.TRANSCRIPT_PAGE_RELAY_TIMEOUT_MS)).toBe(PHONE_READ_BUDGET_MS)
    expect(freshReadBudgetMs(relay.TRANSCRIPT_PAGE_RELAY_TIMEOUT_MS)).toBeGreaterThan(0)
  })

  // 2026-12-12 review: 10 s of relay, 18 s of the host and the tail, then up to 2.5 s for the
  // progress lines' translations: 30.5 s. An older page the same: 20 + 8 + 2.5.
  it('one phone request ends inside the phone\'s 30 s on every path: what ran before the host, the read of the host, and the wait for translations after it', () => {
    _setFreshViaHostBudgetMsForTesting(null)
    const whole = (relayMs: number): number => relayMs + freshReadBudgetMs(relayMs) + STEP_TRANSLATE_WAIT_MS
    // The two cases the review computed: a newest page after a relay that took its 10 s, an older page after one that took its 20 s.
    expect(whole(relay.TRANSCRIPT_NEWEST_RELAY_TIMEOUT_MS)).toBe(28_000)
    expect(whole(relay.TRANSCRIPT_PAGE_RELAY_TIMEOUT_MS)).toBe(28_000)
    expect(whole(0)).toBe(FRESH_VIA_HOST_BUDGET_MS + STEP_TRANSLATE_WAIT_MS)
    expect(PHONE_READ_BUDGET_MS + STEP_TRANSLATE_WAIT_MS).toBeLessThan(PHONE_REQUEST_TIMEOUT_MS)
    // Whatever was spent before it, the read of the host never ends past the budget: the least it
    // is given is no floor (it was: 2 s more for a request that had none left).
    for (let spentMs = 0; spentMs <= 40_000; spentMs += 250) {
      const given = freshReadBudgetMs(spentMs)
      expect(spentMs + given <= Math.max(spentMs, PHONE_READ_BUDGET_MS), `after ${spentMs} ms the host is given ${given} ms`).toBe(true)
      expect(given === 0 || given >= 2_000, `after ${spentMs} ms the host is given ${given} ms`).toBe(true)
    }
    expect(freshReadBudgetMs(PHONE_READ_BUDGET_MS - 1_999)).toBe(0)
    expect(freshReadBudgetMs(PHONE_READ_BUDGET_MS + 5_000)).toBe(0)
  })

  it('a request with nothing left of its wait does not read the host at all: no call, no bridge read, the copy answers', async () => {
    const r = await buildTranscriptViaBridge(A, { rich: true }, freshReadBudgetMs(PHONE_READ_BUDGET_MS))
    expect(r).toEqual({ ok: false, why: 'timeout', missed: 'slow_source' })
    expect(await buildTranscriptViaBridge(A, { rich: true, before: '2026-12-11T17:00:05.000Z' }, 0)).toEqual({ ok: false, why: 'timeout', missed: 'slow_source' })
    expect(host.frames).toBe(0)
    expect(k.bridgeCalls).toEqual([])
  })

  it('the wait for the host\'s page is what the request has left when that is less than the page\'s own deadline: a page and a tail that never come end the read at the request\'s budget', async () => {
    // The page's own deadline outlasts the case: only the request's budget can end these reads.
    _setHostTranscriptMsForTesting(OUTLASTS_THE_CASE_MS)
    host.hang.add(A)
    host.hang.add(B)
    k.bridgeHangs = true
    expect(await buildTranscriptViaBridge(A, { rich: true }, 400)).toEqual({ ok: false, why: 'timeout', missed: 'slow_source' })
    expect(await buildTranscriptViaBridge(B, { rich: true, before: '2026-12-11T17:00:05.000Z' }, 400)).toEqual({ ok: false, why: 'host_page', missed: 'slow_source' })
    expect(k.bridgeCalls.filter((c) => c === 'read-history:bbbb')).toEqual([])
  }, 60_000)

  it('a larger window that does not come inside the budget leaves the page to the window already read, and that page answers in time', async () => {
    // A session whose first window is cut and holds fewer text rows than asked: the read goes on to the next window.
    const big = SIDS[5]
    const line = (i: number) => L({ type: 'assistant', message: { id: `m-big-${i}`, role: 'assistant', content: [{ type: 'text', text: `line ${i} ` + 'x'.repeat(7_000) }] }, parent_tool_use_id: null, timestamp: new Date(Date.UTC(2026, 11, 11, 17, 0, i)).toISOString() })
    const file = path.join(STREAMS, `${big}.jsonl`)
    const before = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, Array.from({ length: 100 }, (_, i) => line(i)).join(''))
    try {
      host.older = true
      k.hangsPast = TAIL_WINDOW_STEPS[0]
      _setFreshViaHostBudgetMsForTesting(WAIT_MS)
      // The second window never comes: a read that waited for it would not end inside the case.
      const r = await buildTranscriptViaBridge(big, { rich: true, visible: 200 })
      if (!r.ok) throw new Error(`no transcript: ${r.why}`)
      const rows = r.transcript.messages as Array<{ text: string }>
      expect(rows.at(-1)!.text.startsWith('line 99 ')).toBe(true)
      expect(rows.length).toBeGreaterThan(50)
      expect(rows.length).toBeLessThan(100)
      expect(r.transcript.truncated).toBe(true)
      expect(k.bridgeCalls.filter((c) => c.startsWith('read-history'))).toHaveLength(2)
    } finally {
      fs.writeFileSync(file, before)
    }
  }, 60_000)
})

describe('the host builds one page per session and page at a time', () => {
  it('a second ask for the same page joins the build that runs; another page and another session build their own; nothing is kept once it ends', async () => {
    let release = (): void => {}
    k.gate = new Promise((r) => { release = r })
    const asks = [pageCall(A, true), pageCall(A, true), pageCall(A, false), pageCall(B, true)]
    await vi.waitFor(() => expect(k.builds).toHaveLength(3), { timeout: 10_000 })
    await turnOfTheLoop()
    release()
    const [one, two] = await Promise.all(asks)
    // Four asks, three pages: the second ask for the same page built nothing.
    expect(k.builds).toHaveLength(3)
    expect(k.builds).toEqual(expect.arrayContaining([[A, true], [A, false], [B, true]]))
    expect(one.status).toBe(200)
    expect(one.body.value?.messages).toHaveLength(2)
    expect(two).toEqual(one)
    // The newest page moves with every line: the next ask builds it anew.
    k.gate = null
    await pageCall(A, true)
    expect(k.builds).toHaveLength(4)
  }, 60_000)

  it('a build that outlives its asker\'s deadline is joined by the next poll, not started again', async () => {
    let release = (): void => {}
    k.gate = new Promise((r) => { release = r })
    // The companion gives up at its deadline and reads the tail; the host is still building.
    expect((await poll(A)).page).toBe(false)
    expect(k.builds).toEqual([[A, true]])
    // The next poll that asks the host (its window over, the session moved) finds that build.
    _resetHostNoPageForTesting()
    noteSessionContentChanged(A)
    const next = poll(A)
    await vi.waitFor(() => expect(host.frames).toBe(2), { timeout: 10_000 })
    await turnOfTheLoop()
    release()
    expect(await next).toMatchObject({ page: true, rows: 2 })
    expect(k.builds).toEqual([[A, true]])
  }, 60_000)

  it('a build that fails is shared by its askers and forgotten', async () => {
    let release = (): void => {}
    k.gate = new Promise((r) => { release = r })
    k.failBuild = true
    const asks = [pageCall(A, true), pageCall(A, true)]
    await vi.waitFor(() => expect(k.builds).toHaveLength(1), { timeout: 10_000 })
    await turnOfTheLoop()
    release()
    for (const r of await Promise.all(asks)) expect(r.status).toBe(500)
    expect(k.builds).toEqual([[A, true]])
    k.gate = null
    expect((await pageCall(A, true)).status).toBe(200)
    expect(k.builds).toHaveLength(2)
  }, 60_000)
})

// 2026-12-12 review: the host built the newest page only; an older page was read from the stream
// file's tail, another builder's rows and times, and one row where the two met was in neither.
describe('an older page of a session whose pages its host builds', () => {
  /** The session's two rows: its ask at 17:00:00, the reply at 17:00:05. */
  const REPLY_AT = '2026-12-11T17:00:05.000Z'
  const ASK_AT = '2026-12-11T17:00:00.000Z'
  const older = (sid: string, before: string) => buildTranscriptViaBridge(sid, { rich: true, before, visible: 20 })
  const tailReads = () => k.bridgeCalls.filter((c) => c.startsWith('read-history'))

  it('is asked of the host with its cursor and is the host\'s build: the rows before the cursor, and no rows when nothing is older', async () => {
    const page = await older(A, REPLY_AT)
    if (!page.ok) throw new Error(`no older page: ${page.why}`)
    expect((page.transcript.messages as Array<{ text: string; timestamp: string }>).map((m) => [m.text, m.timestamp])).toEqual([['ask of aaaa', ASK_AT]])
    expect(page.rich).toBe(true)
    // Nothing is older than the first row: an empty page, as the leader answers it, not a miss and not the tail.
    const none = await older(A, ASK_AT)
    expect(none).toMatchObject({ ok: true, transcript: { messages: [] } })
    expect(host.frames).toBe(2)
    expect(tailReads()).toEqual([])
  }, 60_000)

  it('a host that does not give it in time: the page is not here now (a retry asks the host again), the tail is not read in its place, also while the host is not asked', async () => {
    host.hang.add(A)
    expect(await older(A, REPLY_AT)).toEqual({ ok: false, why: 'host_page', missed: 'slow_source' })
    await vi.waitFor(() => expect(hostGivesNoPage('devbox')).toBe(true), { timeout: 10_000 })
    // Inside the window the host is not asked: still no tail in its place, for this session and its others.
    expect(await older(A, REPLY_AT)).toEqual({ ok: false, why: 'host_page', missed: 'slow_source' })
    expect(await older(B, REPLY_AT)).toEqual({ ok: false, why: 'host_page', missed: 'slow_source' })
    expect(host.frames).toBe(1)
    expect(tailReads()).toEqual([])
    // Its newest page has the tail meanwhile, as before.
    expect(await poll(A)).toMatchObject({ page: false, rows: 2 })
  }, 60_000)

  it('a build that threw on the host is a miss too, and the next ask builds it', async () => {
    k.failBuild = true
    expect(await older(A, REPLY_AT)).toEqual({ ok: false, why: 'host_page', missed: 'slow_source' })
    expect(hostGivesNoPage('devbox')).toBe(false)
    expect(tailReads()).toEqual([])
    noteSessionContentChanged(A)
    expect((await older(A, REPLY_AT)).ok).toBe(true)
  }, 60_000)

  it('a host that answers its newest page for an older one (it does not read the cursor yet) is not taken for the older page: none of its rows is filed as older', async () => {
    k.dropsBefore = true
    expect(await older(A, REPLY_AT)).toEqual({ ok: false, why: 'host_page', missed: 'slow_source' })
    expect(tailReads()).toEqual([])
  }, 60_000)

  it('a host older than the call builds no page of the session: its older pages come from the stream file\'s tail, where its newest page comes from', async () => {
    host.older = true
    const page = await older(A, REPLY_AT)
    if (!page.ok) throw new Error(`no older page: ${page.why}`)
    expect((page.transcript.messages as Array<{ text: string }>).map((m) => m.text)).toEqual(['ask of aaaa'])
    expect(page.rich).toBeUndefined()
    expect(tailReads()).toEqual(['read-history:aaaa'])
    // The next one sends the host no frame.
    await older(B, REPLY_AT)
    expect(host.frames).toBe(1)
  }, 60_000)
})
