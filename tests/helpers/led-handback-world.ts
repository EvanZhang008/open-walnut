/**
 * Two Walnut servers in one test process, for the hand-back of led asks
 * (src/core/approvals/led-asks.ts): the cloud companion that keeps an ask, and the Mac that leads
 * its host again.
 *
 * CLOUD_MODE is read at import, so each server is a module graph of its own over one temp home
 * (as tests/core/offline-merge/drain-companion-journal.test.ts): the companion keeps its asks in
 * `local/led-asks.json` and its journal under `cache/journal`, the Mac its own asks and its
 * mirrors under `approvals/`. Between them, real: the companion's two doors over HTTP
 * (`/bridge/journal`, `/bridge/approvals`, the Mac's machine credential), the Mac's senders
 * (core/cloud-ingest.ts), its drain (core/offline-handover.ts) and its approvals routes.
 *
 * The test file owns the mocks (vi.mock is per file) and hands in `graph`, which starts a new
 * module graph with CLOUD_MODE as given. The companion's graph is loaded first and the Mac's last:
 * an `import()` made later by either server's code resolves in the Mac's graph, so what the
 * companion's code needs of its own graph it imports statically.
 */
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import net from 'node:net'
import path from 'node:path'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import express from 'express'

export const HOST = 'build-box'
export const SID = '11111111-2222-4333-8444-555555555521'
export const TASK_TITLE = 'Release the marina build'
export const DETAIL = 'git push origin main (3 commits)'
export const DEVICE = { name: 'Test iPhone', kind: 'iphone' as const }
/** No timer of a telling fires by itself in a test: each case calls the telling it is about. */
const NEVER_MS = 3_600_000

export interface WorldOpts {
  constants: Record<string, unknown>
  /** `vi.resetModules()` and `vi.doMock` of src/constants.js with CLOUD_MODE as given. */
  graph: (cloud: boolean) => void
  /** What the Mac's pairing read answers (the test file's mock of integrations/cloud-bridge-config.js). */
  setBridge: (cfg: { enabled: boolean; url?: string; token?: string }) => void
}

async function loadCompanion() {
  return {
    store: await import('../../src/core/approvals/store.js'),
    ledAsks: await import('../../src/core/approvals/led-asks.js'),
    ledState: await import('../../src/core/approvals/led-state.js'),
    journal: await import('../../src/core/companion-journal.js'),
    journalDoor: await import('../../src/web/routes/bridge-journal.js'),
    asksDoor: await import('../../src/web/routes/bridge-approvals.js'),
    auth: await import('../../src/core/device-auth.js'),
  }
}

async function loadMac() {
  return {
    store: await import('../../src/core/approvals/store.js'),
    mirrors: await import('../../src/core/approvals/led-mirrors.js'),
    effects: await import('../../src/core/approvals/led-mirror-effects.js'),
    lists: await import('../../src/core/approvals/approval-lists.js'),
    relay: await import('../../src/core/approvals/led-relay.js'),
    tellAsker: await import('../../src/core/approvals/tell-asker.js'),
    fence: await import('../../src/core/approvals/single-use-fence.js'),
    routes: await import('../../src/web/routes/approvals-v1.js'),
    errors: await import('../../src/web/middleware/error-handler.js'),
    drain: await import('../../src/core/companion-journal-drain.js'),
    handover: await import('../../src/core/offline-handover.js'),
    kinds: await import('../../src/core/offline-merge/apply-v2.js'),
    ingest: await import('../../src/core/cloud-ingest.js'),
    config: await import('../../src/core/config-manager.js'),
    tasks: await import('../../src/core/task-manager.js'),
    sessions: await import('../../src/core/session-tracker.js'),
    taskDb: await import('../../src/core/task-db.js'),
    bus: await import('../../src/core/event-bus.js'),
  }
}

export type Companion = Awaited<ReturnType<typeof loadCompanion>>
export type Mac = Awaited<ReturnType<typeof loadMac>>
type Made = Awaited<ReturnType<Companion['store']['createApproval']>>
type StateRecord = { seq: number; kind: string; askId: string; stateRev: number; view: Made['approval'] & Record<string, unknown>; ended: boolean; askKeyHash?: string }

export async function until<T>(read: () => T | Promise<T>, what: string, ms = 10_000): Promise<NonNullable<T>> {
  const end = Date.now() + ms
  for (;;) {
    const v = await read()
    if (v) return v as NonNullable<T>
    if (Date.now() > end) throw new Error(`not in time: ${what}`)
    await new Promise((r) => setTimeout(r, 15))
  }
}

const listen = (app: express.Express) => new Promise<Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })

/** A port nothing listens on: a connection to it is refused, so nothing leaves the Mac. */
async function closedPort(): Promise<number> {
  const s = net.createServer()
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  const { port } = s.address() as AddressInfo
  await new Promise<void>((r) => s.close(() => r()))
  return port
}

export async function makeWorld(o: WorldOpts) {
  const HOME = o.constants.WALNUT_HOME as string
  const token = crypto.randomBytes(16).toString('hex')
  await fsp.rm(HOME, { recursive: true, force: true })
  await fsp.mkdir(o.constants.TASKS_DIR as string, { recursive: true })
  await fsp.writeFile(path.join(HOME, 'auth.json'), JSON.stringify({ devices: [
    { name: 'bridge-local', id: 'd00000000000000e7', tokenHash: crypto.createHash('sha256').update(token).digest('hex'), createdAt: new Date().toISOString(), kind: 'machine' },
  ] }), { mode: 0o600 })

  /**
   * The companion's doors as the Mac meets them. `failJournalFrom`: the journal door answers a
   * gateway's 502 from its nth request on (1 is the next one), so a drain stops there.
   * `loseAnswer`: the approvals door runs the call and its answer never arrives.
   */
  const door = { journalSeen: 0, failJournalFrom: Infinity, loseAnswer: false, asksSeen: 0 }

  o.graph(true)
  const companion = await loadCompanion()
  companion.auth._resetDeviceAuthForTesting()
  companion.ledState._resetLedStateForTesting(NEVER_MS)
  const journalDoor = companion.journalDoor.createBridgeJournalRouter()
  const asksDoor = companion.asksDoor.createBridgeApprovalsRouter()
  const app = express()
  app.use(companion.journalDoor.BRIDGE_JOURNAL_PATH, (req, res, next) => {
    door.journalSeen++
    if (door.journalSeen >= door.failJournalFrom) { res.status(502).end(); return }
    journalDoor(req, res, next)
  })
  app.use(companion.asksDoor.BRIDGE_APPROVALS_PATH, (req, res, next) => {
    door.asksSeen++
    if (door.loseAnswer) res.end = (() => { req.socket.destroy(); return res }) as never
    asksDoor(req, res, next)
  })
  const server = await listen(app)
  // No idle connection of the Mac's is closed under a slow case: a reset would read as a lost answer.
  server.keepAliveTimeout = 600_000
  const live = { enabled: true, url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/bridge`, token }
  const dead = { enabled: true, url: `ws://127.0.0.1:${await closedPort()}/bridge`, token }
  o.setBridge(live)

  o.graph(false)
  const mac = await loadMac()
  const resetSender = () => mac.ingest._resetCloudIngestForTesting({ stepRetryMs: [] })
  resetSender()
  mac.handover._setHandoverBackoffForTesting([1, 1])
  mac.effects._resetMirrorEffectsForTesting({ grace: NEVER_MS, retry: [] })
  mac.tellAsker._resetToldForTesting(NEVER_MS)
  // He is at his devices: the Mac's own single-use ask is asked, never held.
  mac.fence._setFenceDepsForTest({ activity: async (now: number) => ({ lastSeenAt: now, streaming: false }) })
  const setExperiment = async (on: boolean) => { await mac.config.updateConfig({ experimental: { companion_owns_asks: on } }) }
  await setExperiment(true)
  // The task and the session that ask, as the Mac's own stores hold them.
  const taskId = (await mac.tasks.addTask({ title: TASK_TITLE, project: 'Acme' })).task.id
  await mac.sessions.createSessionRecord(SID, taskId, 'Acme', '/tmp', { title: TASK_TITLE })

  const macApp = express()
  macApp.use(express.json())
  macApp.use('/api/v1', mac.routes.approvalsV1Router)
  macApp.use(mac.errors.errorHandler)

  const asker = { host: HOST, taskId, sessionId: SID, identity: 'verified' as const }
  const stateRecords = () => companion.journal.companionJournalRecords().filter((r) => r.kind === 'approval-state') as unknown as StateRecord[]

  return {
    HOME, companion, mac, macApp, door, taskId, asker,
    setExperiment,
    /** A led ask of the session on HOST, as the companion's store makes one while it leads the host. */
    ask: (what: string, opts: { plain?: true; askKey?: string; taskId?: string; sessionId?: string; hostWord?: true; supersedes?: { id: string; proof: string } } = {}) => companion.store.createApproval({
      what, detail: DETAIL, detailRole: 'technical', outsideSwitch: true, untilBack: true,
      ...(opts.plain ? {} : { singleUse: true }),
      requester: { host: HOST, taskId: opts.taskId ?? taskId, sessionId: opts.sessionId ?? SID, taskTitle: TASK_TITLE, identity: 'verified', ...(opts.hostWord ? { hostWord: true as const } : {}) },
      context: { why: 'The checks passed.', whyFrom: 'asker', summary: 'The checks passed.' },
      led: { host: HOST, epoch: 2 },
      ...(opts.askKey ? { askKey: opts.askKey } : {}),
      // Asked again for an ask of the Mac's own (src/core/approvals/supersedes.ts).
      ...(opts.supersedes ? { supersedes: opts.supersedes } : {}),
    }),
    /** He answers on his phone: the phone's call stays on the companion (web/v1-forward/policy.ts ownAskIdOf). */
    answer: (a: Made['approval'], decision: 'approve' | 'deny' = 'approve') => companion.store.answerApproval(a.id, { decision, digest: a.digest, device: DEVICE }),
    /** The asker's consume as the Mac relays it once its own checks passed (web/routes/approvals-relay.ts relayConsume). */
    macConsume: (a: Made['approval'], waitToken: string) => mac.relay.relayLedAsk({ op: 'consume', id: a.id, token: waitToken, digest: a.digest, detail: DETAIL, requester: asker }),
    /** The asker's consume at the companion's own store (the backup gateway's path, its own id). */
    companionConsume: (a: Made['approval'], waitToken: string) => companion.store.consumeApproval(a.id, { token: waitToken, digest: a.digest, detail: DETAIL, requester: asker }),
    stateRecords,
    /** The companion's journal holds a state of `id` that `is` true of (its write is not awaited by the store). */
    journaled: (id: string, is: (view: StateRecord['view']) => boolean, what = 'the state is in the journal') =>
      until(() => stateRecords().find((r) => r.askId === id && is(r.view)), `${what} (${id})`),
    /** The Mac's drain of the companion's journal, as `server.journal.due` starts it. Null: it did not finish. */
    drain: () => mac.drain.drainCompanionJournalNow(),
    /** The companion is down: the Mac's connection is refused. */
    companionDown: () => { o.setBridge(dead); resetSender() },
    companionUp: () => { o.setBridge(live); resetSender() },
    /**
     * The companion restarts: everything its process held of the journal and of the led asks is
     * dropped, and what it knows next comes from its disk.
     */
    restartCompanion: async () => {
      companion.journal._resetCompanionJournalForTesting()
      companion.ledState._resetLedStateForTesting(NEVER_MS)
      companion.store._resetApprovalTimersForTesting()
      // A restart takes longer than a tick of its clock.
      await new Promise((r) => setTimeout(r, 5))
    },
    /** Empty both stores, the mirrors and the journal between cases. */
    wipe: async () => {
      door.failJournalFrom = Infinity
      door.loseAnswer = false
      o.setBridge(live)
      resetSender()
      await setExperiment(true)
      // What the last case left to run by itself ends first, then one drain empties the journal.
      await new Promise((r) => setTimeout(r, 30))
      await mac.drain.drainCompanionJournalNow()
      await new Promise((r) => setTimeout(r, 30))
      await fsp.rm(companion.ledAsks.ledAsksFile(), { force: true })
      await fsp.rm(path.join(HOME, 'approvals'), { recursive: true, force: true })
      // Both boxes' words follow the emptied stores: the companion holds no ask, and the Mac heard so.
      await mac.drain.drainCompanionJournalNow()
      companion.ledState._resetLedStateForTesting(NEVER_MS)
      mac.effects._resetMirrorEffectsForTesting({ grace: NEVER_MS, retry: [] })
    },
    close: async () => {
      mac.handover._setHandoverBackoffForTesting(null)
      mac.taskDb.closeDb()
      companion.journal._resetCompanionJournalForTesting()
      await new Promise<void>((r) => server.close(() => r()))
      await fsp.rm(HOME, { recursive: true, force: true }).catch(() => {})
    },
  }
}

export type World = Awaited<ReturnType<typeof makeWorld>>
