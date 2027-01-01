/**
 * A cloud companion that leads its own machine and may owe starts there, in the test's own process: the server (cloud
 * mode), its backup leader, its routes, stores and journal are real, its machine's process manager is the stand-in of
 * own-machine-pm.ts. A test file mocks src/constants.js with CLOUD_MODE and sets the environment before it imports this.
 */
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { WebSocket } from 'ws'
import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { setProjectMetadata } from '../../src/core/task-manager.js'
import { createDevice } from '../../src/core/device-auth.js'
import { bridgeForHost, closeAllBridges } from '../../src/web/ws/bridge-registry.js'
import { getBackupLeader } from '../../src/core/leader/backup-leader.js'
import { _resetOwnStartedForTesting } from '../../src/core/leader/own-started.js'
import { _resetStartsOwedForTesting, owedStarts } from '../../src/core/leader/starts-owed.js'
import { _resetOwedPayingForTesting } from '../../src/core/leader/starts-owed-pay.js'
import { ackCompanionJournal, drainCompanionJournal } from '../../src/core/companion-journal.js'
import { SESSIONS_KIND, sessionsFollower } from '../../src/core/replication/kinds/sessions.js'
import { LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY } from '../../src/providers/leader-core.js'
import { listBankedSends } from '../../src/core/send-queue.js'
import { setLeaderPresence } from '../../src/core/server-role.js'
import { waitFor } from './poll-wait.js'
import { BOX, createStandInPm, fillCopy, startsSwitch } from './own-machine-pm.js'
import { deviceCall, fakeLedHost, macDrains, type FakeLedHost } from './led-asks-host.js'

export const FOLDER = '/home/user/garden'
/** What the primary drains: it takes starts the companion owes. */
export const KINDS = ['task-fields', 'task-create', 'task-move', 'start-asked', 'start-dropped', 'task-start-primary', 'start-owed']

export async function owingCompanion(walnutId: string) {
  const sockets = new Set<WebSocket>()
  const { pm, answer } = createStandInPm(() => ({}))
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  const server: Server = await startServer({ port: 0, dev: true })
  const port = (server.address() as AddressInfo).port
  const phone = (await createDevice('garden-phone')).token
  const user = (method: string, p: string, body?: unknown, headers?: Record<string, string>) => deviceCall(port, phone, method, p, body, headers)
  await setProjectMetadata('Garden', { default_host: BOX, default_cwd: FOLDER })
  await startsSwitch(true)
  await fillCopy(SESSIONS_KIND as never, sessionsFollower() as never, [])
  const tokens = new Map<string, string>()
  let box: FakeLedHost
  /** The machine's link, and the companion leads it. */
  const link = async () => {
    box = await fakeLedHost({ port, walnutId, sockets, tokens, answer, callerOf: () => ({ sid: '', taskId: '', title: '' }) } as never, BOX, ['leader-v1', 'send-dedupe-v1', LEADER_START_CAPABILITY, LEADER_START_PRIMARY_CAPABILITY])
    const leader = (await getBackupLeader())!
    await waitFor(async () => { await leader.tick(); return leader.leadFor(BOX)?.epoch === box.book.epoch }, 15_000, 'the companion to lead its machine')
  }
  const unlink = () => { for (const ws of sockets) ws.terminate(); sockets.clear(); closeAllBridges() }
  await link()
  await macDrains(KINDS)
  return {
    pm, user, link, unlink,
    /** Its machine is linked, whatever ended the last link, and the companion leads it. */
    linked: async () => bridgeForHost(BOX).connected && (await getBackupLeader())?.leadFor(BOX) != null,
    /** As a companion that just restarted: what it knows is what is on its disk. */
    restarted: (o: { notReachedMs?: number } = {}) => { _resetStartsOwedForTesting(); _resetOwedPayingForTesting(); _resetOwnStartedForTesting(o) },
    /** What the sessions of a task were given, in order: as their machine has it, then what still waits here to be sent. */
    given: async (taskId: string): Promise<string[]> => {
      const sids = new Set([...pm.runs.values()].filter((r) => r.taskId === taskId).map((r) => String(r.sid)))
      const there = pm.into.filter((w) => sids.has(w.sid))
      const waits = (await listBankedSends()).filter((b) => sids.has(b.sessionId) && !there.some((w) => w.sid === b.sessionId && w.id === b.messageId))
      return [...there.map((w) => w.text), ...waits.map((b) => b.message)]
    },
    runsOf: (taskId: string) => [...pm.runs.values()].filter((r) => r.taskId === taskId),
    /** A task the person recorded here, not started. */
    bed: async (title = 'Weed the bean row') => String((await user('POST', '/api/v1/tasks', { title, project: 'Garden' })).body.task.id),
    debtOf: async (id: string) => (await owedStarts()).find((s) => s.taskId === id),
    /** The primary is there, reads the journal and takes the starts out of it; `told`: what became of those it took before. Its records of starts. */
    primaryReads: async (told?: unknown) => {
      setLeaderPresence(true, 'test')
      const { records } = await drainCompanionJournal(KINDS, undefined, told)
      const starts = records.filter((r) => r.kind === 'start-asked' || r.kind === 'start-dropped')
      await ackCompanionJournal(starts.map((r) => r.seq), Date.now())
      return starts
    },
    stop: async () => {
      unlink()
      await stopServer()
      await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
    },
  }
}
export type OwingCompanion = Awaited<ReturnType<typeof owingCompanion>>
