/**
 * A host's "I journaled something" nudge, as the server's turn-end hooks see it
 * (src/core/offline-handover.ts noteHandoverDue / waitForOfflineHandovers).
 *
 * A host delivers messages between its own sessions itself, also while this
 * server answers, and journals the request it opened and any reply it carried.
 * The hook that asks "did anyone answer?" waits until that journal is taken:
 *   - nothing due, nothing running: no wait at all;
 *   - a nudge waits for a drain that BEGAN after it (an older drain may have
 *     read the journal before the record was written);
 *   - bounded: a host that never drains costs at most the wait cap, and a nudge
 *     nobody drained for a minute is dropped.
 * A turn end of a session a host runs waits the same way before it files the turn's reply
 * (hostHandOffWait): a send it made there hands its thread on at the drain. Only its own host's
 * drain, never another's (review r2 B M2), and asked synchronously: with none due or running the
 * turn end gets no promise at all, so it takes no step more (r2 B M1: a dynamic import there moved
 * tests/e2e/thread-reply-host-row.test.ts's filing behind a second reply sweep). A session of this
 * machine never waits. The turn end's call is pinned in reply-card.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-handover-due'))
const sessions = vi.hoisted(() => new Map<string, { host?: string }>())
vi.mock('../../src/core/session-tracker.js', () => ({
  getSessionByClaudeId: async (sid: string) => sessions.get(sid) ?? null,
  getSessionByClaudeIdSync: (sid: string) => sessions.get(sid) ?? null,
}))

import fs from 'node:fs'
import path from 'node:path'
import {
  hostHandOffWait, noteHandoverDue, runOfflineHandover, runningHandover, waitForOfflineHandovers, _resetOfflineHandoverForTesting,
} from '../../src/core/offline-handover.js'
import { hostHandOffWait as askedAtTurnEnd } from '../../src/core/host-handoff-wait.js'

/** A connection whose drain returns nothing, released by hand. */
function gatedConn(hostKey: string) {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const drains: number[] = []
  return {
    conn: {
      hostKey,
      send: async (cmd: string) => {
        if (cmd === 'offline.drain') { drains.push(Date.now()); await gate; return { ok: true, records: [] } }
        return { ok: true }
      },
    },
    release: () => release(),
    drains,
  }
}

async function settled(p: Promise<unknown>, ms = 50): Promise<boolean> {
  let done = false
  void p.then(() => { done = true })
  await new Promise((r) => setTimeout(r, ms))
  return done
}

beforeEach(() => _resetOfflineHandoverForTesting())
afterEach(() => { vi.useRealTimers(); _resetOfflineHandoverForTesting() })

describe('waiting for a host journal before judging a request', () => {
  it('nothing due and nothing running: answers at once', async () => {
    // The cap is ten minutes, longer than any test may run: only "nothing to wait for" returns.
    await waitForOfflineHandovers(600_000)
  })

  it('a nudge waits for the drain that follows it, and that drain clears it', async () => {
    noteHandoverDue('devbox')
    const waiting = waitForOfflineHandovers(3_000)
    expect(await settled(waiting)).toBe(false)
    const g = gatedConn('devbox')
    const job = runOfflineHandover(g.conn)
    expect(runningHandover('devbox')).toBe(job)
    expect(await settled(waiting)).toBe(false)
    g.release()
    await job
    expect(await settled(waiting)).toBe(true)
    // Cleared: the next hook does not wait (a ten-minute cap would outlast the test).
    await waitForOfflineHandovers(600_000)
  })

  it('a drain that began before the nudge does not clear it; the next one does', async () => {
    const first = gatedConn('devbox')
    const job = runOfflineHandover(first.conn)
    await new Promise((r) => setTimeout(r, 5))
    noteHandoverDue('devbox')
    first.release()
    await job
    expect(runningHandover('devbox')).toBeUndefined()
    const waiting = waitForOfflineHandovers(3_000)
    expect(await settled(waiting)).toBe(false)
    const second = gatedConn('devbox')
    const next = runOfflineHandover(second.conn)
    second.release()
    await next
    expect(await settled(waiting)).toBe(true)
  })

  it('another host\'s drain is not this host\'s', async () => {
    noteHandoverDue('devbox')
    const other = gatedConn('olddev')
    const job = runOfflineHandover(other.conn)
    other.release()
    await job
    expect(await settled(waitForOfflineHandovers(3_000))).toBe(false)
  })

  it('bounded: a host that never drains costs the cap, and a nudge a minute old is dropped', async () => {
    noteHandoverDue('devbox')
    const t0 = Date.now()
    await waitForOfflineHandovers(150)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.now() + 61_000)
    // Dropped: the hook does not wait (a ten-minute cap would outlast the test).
    await waitForOfflineHandovers(600_000)
  })

  it('a second nudge before the drain is one wait, not two', async () => {
    noteHandoverDue('devbox')
    noteHandoverDue('devbox')
    const g = gatedConn('devbox')
    const job = runOfflineHandover(g.conn)
    g.release()
    await job
    expect(g.drains).toHaveLength(1)
    expect(await settled(waitForOfflineHandovers(3_000))).toBe(true)
  })
})

describe('a host session\'s turn end waits for its own host\'s drain, the one its send\'s hand-off rides', () => {
  it('nothing due or running: no promise at all, whatever the session', () => {
    sessions.set('sid-host', { host: 'devbox' })
    expect(hostHandOffWait('sid-host', 600_000)).toBeUndefined()
    // The turn end asks through the import-free module, which offline-handover.ts answers.
    expect(askedAtTurnEnd('sid-host')).toBeUndefined()
  })

  it('a session its host runs waits for that host\'s due drain; one of this machine, or with no host, never', async () => {
    sessions.set('sid-host', { host: 'devbox' })
    sessions.set('sid-mac', { host: '__local__' })
    sessions.set('sid-bare', {})
    // Nudged under the journal's process name, heard by the link named devbox.
    noteHandoverDue('instance:dev-1', ['devbox'])
    expect(hostHandOffWait('sid-mac', 600_000)).toBeUndefined()
    expect(hostHandOffWait('sid-bare', 600_000)).toBeUndefined()
    expect(hostHandOffWait('sid-unknown', 600_000)).toBeUndefined()
    const waiting = hostHandOffWait('sid-host', 3_000)
    expect(waiting).toBeInstanceOf(Promise)
    expect(askedAtTurnEnd('sid-host')).toBeInstanceOf(Promise)
    expect(await settled(waiting!)).toBe(false)
    const g = gatedConn('devbox')
    const job = runOfflineHandover({ ...g.conn, journalKey: 'instance:dev-1' })
    g.release()
    await job
    expect(await settled(waiting!)).toBe(true)
  })

  it('never another host\'s drain: a backlog drained from one host holds no turn end of another', async () => {
    sessions.set('sid-host', { host: 'devbox' })
    noteHandoverDue('nightbox', ['nightbox'])
    expect(hostHandOffWait('sid-host', 600_000)).toBeUndefined()
    const g = gatedConn('nightbox')
    const job = runOfflineHandover(g.conn)
    expect(runningHandover('nightbox')).toBeDefined()
    expect(hostHandOffWait('sid-host', 600_000)).toBeUndefined()
    // Its own host's drain running, by an alias the link knows: it waits.
    const own = gatedConn('devbox-2')
    const ownJob = runOfflineHandover({ ...own.conn, aliases: ['devbox', 'devbox-2'] })
    const waiting = hostHandOffWait('sid-host', 3_000)
    expect(waiting).toBeInstanceOf(Promise)
    own.release()
    await ownJob
    expect(await settled(waiting!)).toBe(true)
    g.release()
    await job
  })

  it('bounded: a host that never drains holds the filing at most the cap', async () => {
    sessions.set('sid-host', { host: 'devbox' })
    noteHandoverDue('devbox')
    const t0 = Date.now()
    await hostHandOffWait('sid-host', 150)
    expect(Date.now() - t0).toBeGreaterThanOrEqual(140)
  })

  it('the turn end asks it synchronously, before the filing, from the import-free module', () => {
    const root = path.resolve(__dirname, '../..')
    const card = fs.readFileSync(path.join(root, 'src/core/org/reply-card.ts'), 'utf8')
    expect(card).toContain("import { hostHandOffWait } from '../host-handoff-wait.js';")
    const start = card.indexOf('export function turnEndedWith(')
    const body = card.slice(start)
    const ask = body.indexOf('const handOffs = cards && !input.settledOnly ? hostHandOffWait(sessionId) : undefined;')
    const wait = body.indexOf('if (handOffs) await handOffs;')
    // The first call that files, whatever it stands in (it names the turn's cards: namingThreads).
    const filing = body.indexOf('applyReplyCards({')
    expect(ask).toBeGreaterThan(0)
    expect(wait).toBeGreaterThan(ask)
    expect(filing).toBeGreaterThan(wait)
    // No module load on the way (the r2 B M1 cause).
    expect(body.slice(0, filing)).not.toMatch(/import\(['"]\.\.\/offline-handover\.js['"]\)/)
    const leaf = fs.readFileSync(path.join(root, 'src/core/host-handoff-wait.ts'), 'utf8')
    expect(leaf).not.toMatch(/^import /m)
    const handover = fs.readFileSync(path.join(root, 'src/core/offline-handover.ts'), 'utf8')
    expect(handover).toContain('registerHostHandOffWait((sid) => hostHandOffWait(sid));')
  })
})
