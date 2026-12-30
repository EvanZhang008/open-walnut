/**
 * A copy that missed rounds while the leader's own retention turned its rows over must catch up,
 * not refuse every round (kind.ts `window`; 2026-10-26 and again 2026-12-19, when a host's
 * manifest left out the rows of tasks kept local and so read as short of the cap).
 *
 * Every copy kind says here how that holds for it, so a new kind has to answer. A kind that
 * answers `window` must catch up on EVERY kind of target: the whole manifest, and a host's.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { memFollower } from '../../helpers/replica-kind-harness.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-retention-guard', { CLOUD_MODE: false }))

import { WALNUT_HOME } from '../../../src/constants.js'
import { buildKindManifest } from '../../../src/core/replication/kind-leader.js'
import { hostManifest, hostPrivacyOf, isTaskFree } from '../../../src/core/replication/host-private.js'
import { copyKinds } from '../../../src/core/replication/kinds/index.js'
import { NOTIFICATIONS_REMOVAL_FLOOR } from '../../../src/core/replication/kinds/notifications.js'
import { MAX_REQUESTS, prunedByLeader, windowOf } from '../../../src/core/session-request-retention.js'

afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

type Answer =
  /** The leader caps nothing by age or count: a row goes only when it is deleted there (a one-shot routine deletes itself after its run). */
  | 'no retention'
  /** The leader's cap or age is told to the copy (LeaderKind.window), which explains the removals. */
  | 'window'
  /** The copy's floor is above the leader's cap: the half rule never runs. */
  | 'floor above the cap'
  /**
   * An age or a cap that moves few rows in practice: sessions drop background records after 30 days;
   * conversation-bodies keeps each agent's 50 newest of 30 days (6 rows on a busy leader, 2026-12-22,
   * floor 50). A copy away long enough could still meet the half rule there: Settings confirms it, and
   * a kind seen to do so gets a window.
   */
  | 'slow turnover'

const ANSWERS: Record<string, Answer> = {
  sessions: 'slow turnover', requests: 'window', boards: 'no retention', inbox: 'no retention', 'inbox-bodies': 'no retention',
  routines: 'no retention', conversations: 'no retention', prefs: 'no retention', 'push-targets': 'no retention', 'open-asks': 'no retention', config: 'no retention',
  personas: 'no retention', 'conversation-bodies': 'slow turnover', 'model-catalogs': 'no retention', 'stt-vocab': 'no retention',
  notifications: 'floor above the cap', 'local-tasks': 'no retention', threads: 'window',
}

describe('every copy kind says how a copy that missed rounds catches up with the leader\'s retention', () => {
  it('names every kind, and no kind that is gone', () => {
    expect(Object.keys(ANSWERS).sort()).toEqual(copyKinds().map((k) => k.kind).sort())
  })

  it.each(copyKinds().map((k) => [k.kind, k] as const))('%s: answers window exactly when its code names one', (name, kind) => {
    expect(ANSWERS[name] === 'window', 'a kind names a window exactly when it answers window').toBe(kind.window !== undefined)
  })

  it('the notification copy\'s floor is above the feed\'s cap', async () => {
    const src = await fsp.readFile(new URL('../../../src/core/notifications/store.ts', import.meta.url), 'utf8')
    const cap = Number(/const MAX_NOTIFICATIONS = (\d+);/.exec(src)?.[1])
    expect(cap).toBeGreaterThan(0)
    expect(NOTIFICATIONS_REMOVAL_FLOOR).toBeGreaterThan(cap)
  })
})

/** For each `window` kind: a full store's rows, and whether the copy's rule explains a row evicted before it. */
const FULL: Record<string, { rows: () => any[]; explains: (window: unknown, leaderRows: number) => boolean }> = {
  requests: {
    rows: () => Array.from({ length: MAX_REQUESTS }, (_, i) => ({
      id: `rq-${i}`, fromSessionId: 'sid-1', toTaskId: `task-${i}`, status: 'replied', createdAt: new Date(Date.UTC(2026, 9, 20) + i * 60_000).toISOString(),
    })),
    explains: (window, leaderRows) => prunedByLeader(
      { status: 'pending', createdAt: '2026-10-19T00:00:00.000Z' }, { now: Date.UTC(2026, 9, 21), window: windowOf(window), leaderRows },
    ),
  },
}

describe('a window holds on a host\'s manifest too', () => {
  it('the follower hands a kind\'s rule the leader\'s rows: the ones named plus the ones left out', async () => {
    const seen: number[] = []
    const f = memFollower({ pruned: async (_ids, at) => { seen.push(at.leaderRows); return new Set() } })
    const e = (k: string) => ({ k, h: 'a'.repeat(12) })
    const sync = (names: string[], leftOut?: string[]) => f.handler.step('sync', { kind: 'acme-rows', schemaVersion: 1, entries: names.map(e), asOf: 1, ...(leftOut ? { leftOut } : {}) })
    await sync(['r-1', 'r-2'])
    await f.handler.step('put', { kind: 'acme-rows', schemaVersion: 1, rows: [{ id: 'r-1', title: 'acme' }, { id: 'r-2', title: 'acme' }], last: true })
    await sync(['r-1'], ['r-7', 'r-8', 'r-9'])
    expect(seen).toEqual([4])
  })

  /** Turns nothing over by age or count: its window is how many nodes the leader holds, for the tasks that move between hosts. */
  const NO_CAP = new Set(['threads'])

  it.each(copyKinds().filter((k) => k.window && !NO_CAP.has(k.kind)).map((k) => [k.kind, k] as const))('%s: half its rows kept local, the window still explains an evicted row', async (name, kind) => {
    const full = FULL[name]
    expect(full, `add a full store of ${name} to FULL`).toBeDefined()
    const rows = full.rows()
    const whole = await buildKindManifest(kind, rows)
    expect(full.explains(whole.window, whole.entries.length)).toBe(true)
    if (isTaskFree(kind.owners as never)) return
    const privacy = hostPrivacyOf(rows.slice(0, rows.length / 2).map((r) => ({ id: r.toTaskId, sync_hold: { state: 'private' } })), [])
    const host = await hostManifest(kind as never, whole as never, privacy)
    expect(host.entries.length).toBe(rows.length / 2)
    // The count the follower hands the rule (the test above).
    expect(full.explains(host.window, host.entries.length + (host.leftOut?.length ?? 0))).toBe(true)
  })
})
