/**
 * After a compaction, a session whose stored prompt is far behind is respawned on its current
 * prompt once it is quiet, when that costs less than restating it (src/core/sessions/prompt-refresh-respawn.ts).
 * 2026-11-11, the org review: the Walnut VP was restated about 33 KB after each compaction for weeks.
 * The deps are fakes: no CLI, no daemon, no clock but the fake one.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { EventNames } from '../../../src/core/event-bus.js'
import { PromptRefreshRespawn, hooksBehind, respawnSkipReason, type PromptRefreshRespawnDeps } from '../../../src/core/sessions/prompt-refresh-respawn.js'
import { sessionHooksVersion } from '../../../src/providers/claude-session-settings.js'
import { MIN_REFRESH_DEBT_BYTES, promptRefreshable } from '../../../src/core/sessions/prompt-refresh.js'
import { beginQuietTurn, noteQuietTurnSettled, resetQuietTurnsForTest } from '../../../src/core/sessions/quiet-turn.js'
import type { SessionRecord, Task } from '../../../src/core/types.js'
import { log } from '../../../src/logging/index.js'

const SID = 'aaaaaaaa-1111-4222-8333-444444444444'
const NOW = Date.parse('2026-11-11T18:33:00Z')
const iso = (ms: number) => new Date(NOW + ms).toISOString()
const DEBT = 33_000

function record(over: Partial<SessionRecord> = {}): SessionRecord {
  return {
    claudeSessionId: SID, taskId: 'mvm0n3bu-6910', project: 'Walnut', process_status: 'idle', engine: 'claude', cwd: '/repo',
    appliedAppendSystemPrompt: 'old prompt', lastCompactUuid: 'boundary-1', lastCompactAt: iso(-60_000),
    ...over,
  } as SessionRecord
}
const vpTask = { id: 'mvm0n3bu-6910', title: 'Walnut VP', phase: 'IN_PROGRESS', org_role: 'lead' } as unknown as Task
const workerTask = { id: 'mvm0n3bu-6910', title: 'A worker', phase: 'IN_PROGRESS' } as unknown as Task

function harness(over: Partial<PromptRefreshRespawnDeps> = {}, rec: SessionRecord = record()) {
  let current: SessionRecord | null = rec
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = []
  const saved: Array<Partial<SessionRecord>> = []
  const live = { promptCache: { tokens: 192_036, ttlMs: 3_600_000, requestAt: iso(-30_000), expiresAt: iso(3_570_000) } as SessionRecord['promptCache'], inTurn: false as boolean | null, outliving: 0, asking: 0 }
  const deps: PromptRefreshRespawnDeps = {
    now: () => NOW,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t as never },
    clearTimer: (t) => { (t as unknown as { cleared: boolean }).cleared = true },
    quietMs: 20_000,
    getSession: async () => current,
    saveSession: async (_id, updates) => { saved.push(updates); current = { ...current!, ...updates } },
    getTask: async () => vpTask,
    live: () => live,
    queued: async () => 0,
    statusQuestion: () => false,
    idleCompactionArmed: () => false,
    orgOffFor: async () => false,
    // As the runner's: the spawn runs on the current prompt it built, where one is built and behind.
    respawn: vi.fn(async () => {
      if (debt > 0 && promptRefreshable(current!)) current = { ...current!, appliedAppendSystemPrompt: 'current prompt' }
      return 'respawned' as const
    }),
    emitNote: vi.fn(),
    refreshInputs: async () => {},
    debtBytes: () => debt,
    folderDue: async () => false,
    hooksBehind: () => false,
    ...over,
  }
  const pr = new PromptRefreshRespawn(deps)
  const fireAll = async () => {
    for (const t of timers.splice(0)) if (!t.cleared) t.fn()
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
  }
  return { pr, deps, saved, live, timers, fireAll, set: (r: SessionRecord | null) => { current = r }, get: () => current }
}

const result = (extra: Record<string, unknown> = {}) => ({ name: EventNames.SESSION_RESULT, data: { sessionId: SID, ...extra }, source: 'session-runner' }) as never

let debt = DEBT
beforeEach(() => {
  resetQuietTurnsForTest()
  debt = DEBT
})

describe('a clean turn end after a compaction', () => {
  it('respawns the session on its current prompt once it stayed quiet, and records it for that boundary', async () => {
    const h = harness()
    await h.pr.onTurnEnd(SID)
    expect(h.timers.map((t) => t.ms)).toEqual([20_000])
    await h.fireAll()
    expect(h.deps.respawn).toHaveBeenCalledTimes(1)
    expect(h.get()!.promptRefresh).toMatchObject({ compactUuid: 'boundary-1', outcome: 'respawned', debtBytes: DEBT, rewriteTokens: 192_036 })
    expect(h.deps.emitNote).toHaveBeenCalledWith(SID, 'mvm0n3bu-6910', expect.stringContaining('current instructions'))
    // The same boundary is never tried again.
    await h.pr.onTurnEnd(SID)
    expect(h.timers).toEqual([])
  })

  it('a session that never compacted, or a boundary already decided, arms nothing', async () => {
    const h = harness({}, record({ lastCompactUuid: undefined, lastCompactAt: undefined }))
    h.live.promptCache = { ...h.live.promptCache!, compactedAt: undefined }
    await h.pr.onTurnEnd(SID)
    expect(h.timers).toEqual([])
    const d = harness({}, record({ promptRefresh: { compactUuid: 'boundary-1', at: iso(0), outcome: 'not-worth', debtBytes: DEBT } }))
    await d.pr.onTurnEnd(SID)
    expect(d.timers).toEqual([])
  })

  it('a compaction the record has not learnt yet (a /compact turn: the boundary lands after the result) still arms; it is read at fire', async () => {
    const h = harness({}, record({ lastCompactUuid: 'boundary-0', lastCompactAt: iso(-3_600_000), promptRefresh: { compactUuid: 'boundary-0', at: iso(-3_600_000), outcome: 'current', debtBytes: 0 } }))
    h.live.promptCache = { tokens: 18_000, ttlMs: 3_600_000, requestAt: iso(-1_000), expiresAt: iso(3_599_000), compactedAt: iso(-1_000) }
    await h.pr.onTurnEnd(SID)
    expect(h.timers).toHaveLength(1)
    h.set(record({ lastCompactUuid: 'boundary-2', lastCompactAt: iso(0) }))
    await h.fireAll()
    // Nothing read since the compaction: free, so it respawns.
    expect(h.get()!.promptRefresh).toMatchObject({ compactUuid: 'boundary-2', outcome: 'respawned', rewriteTokens: 0 })
  })

  it('a restatement below the threshold on a warm cache is recorded as not worth it, and not asked again', async () => {
    debt = MIN_REFRESH_DEBT_BYTES - 1
    const h = harness({ getTask: async () => workerTask })
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.deps.respawn).not.toHaveBeenCalled()
    expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'not-worth', compactUuid: 'boundary-1' })
    await h.pr.onTurnEnd(SID)
    expect(h.timers).toEqual([])
  })

  it('any task session restated 4 KB or more after a compaction respawns whatever the rewrite costs (2026-11-21 the Walnut VP; 2026-12-11 every task session)', async () => {
    // 11-21: the Walnut VP 11,797 and 12,927 bytes behind with about 118K tokens to write again; judged
    // not worth it, it was restated 14 KB and 17 KB in front of its next message, 98 minutes apart.
    // 12-11 (the context audit): a worker restated 27.1K characters at each of 16 compactions, a Director
    // (no org role) 15.8K at each of 14, both kept on their stored prompts by the cost rule.
    const cases = [[vpTask, 11_797], [vpTask, 12_927], [vpTask, MIN_REFRESH_DEBT_BYTES], [workerTask, 27_100], [workerTask, 15_800], [workerTask, MIN_REFRESH_DEBT_BYTES]] as const
    for (const [task, bytes] of cases) {
      debt = bytes
      const h = harness({ getTask: async () => task })
      // A conversation far larger than the restatements of a week: the rewrite's cost is not asked.
      h.live.promptCache = { ...h.live.promptCache!, tokens: 900_000 }
      await h.pr.onTurnEnd(SID)
      await h.fireAll()
      expect(h.deps.respawn, `${task.title}: ${bytes} bytes behind`).toHaveBeenCalledTimes(1)
      expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'respawned', debtBytes: bytes })
    }
  })

  it('below that only an expired cache moves it, for an org node and any other session alike: on a warm one a small restatement stays text', async () => {
    for (const task of [vpTask, workerTask]) {
      debt = MIN_REFRESH_DEBT_BYTES - 1
      // A small conversation whose rewrite would cost little: still left as text.
      const h = harness({ getTask: async () => task })
      h.live.promptCache = { ...h.live.promptCache!, tokens: 1_000 }
      await h.pr.onTurnEnd(SID)
      await h.fireAll()
      expect(h.deps.respawn, task.title).not.toHaveBeenCalled()
      expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'not-worth' })
      // Expired, the replay reads nothing back: it moves.
      const e = harness({ getTask: async () => task })
      e.live.promptCache = { tokens: 300_000, ttlMs: 3_600_000, requestAt: iso(-2 * 3_600_000), expiresAt: iso(-3_600_000) }
      await e.pr.onTurnEnd(SID)
      await e.fireAll()
      expect(e.deps.respawn, task.title).toHaveBeenCalledTimes(1)
      expect(e.get()!.promptRefresh).toMatchObject({ outcome: 'respawned', debtBytes: MIN_REFRESH_DEBT_BYTES - 1 })
    }
  })

  it('the threshold is small: one changed block of today\'s prompt stays below it, a prompt the audit measured is far above it', () => {
    // 2026-12-11 audit sizes (characters): Reply language 357, real use 632, fleet 1,165; restatements 15.8K to 27.1K.
    expect(MIN_REFRESH_DEBT_BYTES).toBeGreaterThan(1_165)
    expect(MIN_REFRESH_DEBT_BYTES).toBeLessThan(15_800)
  })

  it('a prompt that lacks nothing is recorded as current, so later turn ends cost nothing', async () => {
    debt = 0
    const h = harness()
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.deps.respawn).not.toHaveBeenCalled()
    expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'current' })
  })

  it('a turn that did not end clean arms nothing and disarms a timer', async () => {
    const h = harness()
    await h.pr.onTurnEnd(SID)
    for (const extra of [{ isError: true }, { interrupted: true }, { backgroundActive: true }, { teamActive: true }]) {
      h.pr.handleEvent(result(extra))
    }
    expect(h.timers[0].cleared).toBe(true)
  })
})

describe('a VP or lead still running in a repository (org-own-folder.ts)', () => {
  /** Outside its own folder until a respawn has run (the spawn moves it, or records why not). */
  const outside = (h: () => { deps: PromptRefreshRespawnDeps }) => vi.fn(async () => (h().deps.respawn as ReturnType<typeof vi.fn>).mock.calls.length === 0)
  const OWN = '/state/tasks/mvm0n3bu-6910'
  /** A respawn whose spawn moved the session into its own folder, as moveToOwnFolderBeforeSpawn records it. */
  const movingRespawn = (h: () => ReturnType<typeof harness>) => vi.fn(async () => {
    h().set({ ...h().get()!, cwd: OWN, folderMoved: { from: '/repo', to: OWN, at: iso(0), by: 'walnut', why: 'own-folder' } })
    return 'respawned' as const
  })

  it('respawns where the cost rule alone says it is not worth it (2026-11-12: 429K of context, 31 KB of prompt debt), and says it moved', async () => {
    let ref: ReturnType<typeof harness>
    const h = ref = harness({ folderDue: outside(() => ref), respawn: movingRespawn(() => ref) })
    h.live.promptCache = { ...h.live.promptCache!, tokens: 429_000 }
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.deps.respawn).toHaveBeenCalledWith(SID, expect.any(Function), { folder: true, hooks: false })
    expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'respawned', compactUuid: 'boundary-1' })
    expect(h.deps.emitNote).toHaveBeenCalledWith(SID, 'mvm0n3bu-6910', expect.stringContaining('its own folder'))
  })

  it('respawns with its prompt current too, since the folder alone pays', async () => {
    debt = 0
    let ref: ReturnType<typeof harness>
    const h = ref = harness({ folderDue: outside(() => ref), respawn: movingRespawn(() => ref) })
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.deps.respawn).toHaveBeenCalledWith(SID, expect.any(Function), { folder: true, hooks: false })
    expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'respawned', debtBytes: 0 })
  })

  it('keeps every quiet-moment guard: a queued message or a running background command holds it, nothing decided', async () => {
    const q = harness({ folderDue: async () => true, queued: async () => 1 })
    await q.pr.onTurnEnd(SID)
    await q.fireAll()
    expect(q.deps.respawn).not.toHaveBeenCalled()
    expect(q.get()!.promptRefresh).toBeUndefined()
    const b = harness({ folderDue: async () => true })
    b.live.outliving = 1
    await b.pr.onTurnEnd(SID)
    await b.fireAll()
    expect(b.deps.respawn).not.toHaveBeenCalled()
    expect(b.get()!.promptRefresh).toBeUndefined()
  })

  it('a spawn that left it in place (its host did not answer) is not told as moved', async () => {
    const h = harness({ folderDue: async () => true })
    h.live.promptCache = { ...h.live.promptCache!, tokens: 429_000 }
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.deps.respawn).toHaveBeenCalledTimes(1)
    expect(h.deps.emitNote).toHaveBeenCalledWith(SID, 'mvm0n3bu-6910', expect.not.stringContaining('its own folder'))
  })

  it('a move the spawn recorded as failed (not due any more, but still in the repository) is not told as moved', async () => {
    let ref: ReturnType<typeof harness>
    const h = ref = harness({
      folderDue: outside(() => ref),
      respawn: vi.fn(async () => {
        ref.set({ ...ref.get()!, appliedAppendSystemPrompt: 'current prompt', ownFolderMove: { from: '/repo', why: 'history-conflict', at: iso(0), files: ['/a.jsonl', '/b.jsonl'] } })
        return 'respawned' as const
      }),
    })
    h.live.promptCache = { ...h.live.promptCache!, tokens: 429_000 }
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.deps.respawn).toHaveBeenCalledTimes(1)
    expect(h.deps.emitNote).toHaveBeenCalledWith(SID, 'mvm0n3bu-6910', expect.not.stringContaining('its own folder'))
  })

  it('a respawn that changed neither the prompt nor the folder writes no note (never "lacked 0 KB")', async () => {
    debt = 0
    const h = harness({ folderDue: async () => true })
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.deps.respawn).toHaveBeenCalledTimes(1)
    expect(h.deps.emitNote).not.toHaveBeenCalled()
  })
})

describe('a CLI on an older build\'s hooks (2026-12-04: a VP ran a day on hooks without the readback check)', () => {
  it('respawns after its compaction with its prompt current, and writes no note', async () => {
    debt = 0
    const h = harness({ hooksBehind: () => true })
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.deps.respawn).toHaveBeenCalledWith(SID, expect.any(Function), { folder: false, hooks: true })
    expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'respawned', debtBytes: 0 })
    // Walnut's own upkeep: nothing on the session's timeline.
    expect(h.deps.emitNote).not.toHaveBeenCalled()
  })

  it('keeps every quiet-moment guard, and decides once per compaction', async () => {
    debt = 0
    const q = harness({ hooksBehind: () => true, queued: async () => 1 })
    await q.pr.onTurnEnd(SID)
    await q.fireAll()
    expect(q.deps.respawn).not.toHaveBeenCalled()
    const h = harness({ hooksBehind: () => true })
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.deps.respawn).toHaveBeenCalledTimes(1)
  })

  it('on a host\'s own service (a replica, which refreshes no prompt) it still restarts one on old hooks, on its stored prompt (2026-12-05)', async () => {
    // Two host sessions compacted on old hooks and were never looked at: the replica's prompt rule
    // turned the whole respawn off there.
    debt = 4096
    process.env.WALNUT_HOST_SERVER = '1'
    const said = vi.spyOn(log.session, 'info')
    try {
      const h = harness({ hooksBehind: () => true })
      await h.pr.onTurnEnd(SID)
      await h.fireAll()
      expect(h.deps.respawn).toHaveBeenCalledWith(SID, expect.any(Function), { folder: false, hooks: true })
      // No prompt is rebuilt there, so no debt and no note about instructions.
      expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'respawned', debtBytes: 0 })
      expect(h.deps.emitNote).not.toHaveBeenCalled()
      // The log says the prompt stayed (2026-12-10: "respawned on the current prompt" hid that a VP kept its 11-21 one).
      const lines = said.mock.calls.filter(([m]) => String(m).startsWith('prompt refresh: respawned'))
      expect(lines.map(([m, d]) => [m, (d as { promptBuiltHere?: boolean }).promptBuiltHere])).toEqual([['prompt refresh: respawned on its stored prompt', false]])
      // Its hooks current, nothing is done there.
      const q = harness({ hooksBehind: () => false })
      await q.pr.onTurnEnd(SID)
      await q.fireAll()
      expect(q.deps.respawn).not.toHaveBeenCalled()
    } finally { delete process.env.WALNUT_HOST_SERVER; said.mockRestore() }
  })

  it('on a host\'s own service it asks the leader for the prompt: a stale one, or another role\'s, is moved (2026-12-22)', async () => {
    // A lead on a dev host became a Pure leader while it ran and kept the worker's prompt and hooks at every compaction.
    process.env.WALNUT_HOST_SERVER = '1'
    try {
      const run = async (answer: { fresh: string | null; debtBytes: number; otherRole: boolean; open?: boolean } | null, over: Partial<PromptRefreshRespawnDeps> = {}) => {
        const h = harness({ hooksBehind: () => false, leaderPrompt: vi.fn(async () => answer), ...over })
        await h.pr.onTurnEnd(SID)
        await h.fireAll()
        return h
      }
      // The prompt it decided on rides along, so the leader is asked once; with none built the runner is told so, and no CLI is stopped for it.
      const role = await run({ fresh: 'the leader prompt', debtBytes: 900, otherRole: true, open: true })
      expect(role.deps.respawn).toHaveBeenCalledWith(SID, expect.any(Function), { folder: false, hooks: false, prompt: 'the leader prompt' })
      expect(role.get()!.promptRefresh).toMatchObject({ outcome: 'respawned', debtBytes: 900 })
      const stale = await run({ fresh: null, debtBytes: MIN_REFRESH_DEBT_BYTES, otherRole: false, open: true })
      expect(stale.deps.respawn).toHaveBeenCalledWith(SID, expect.any(Function), { folder: false, hooks: false, prompt: null })
      const current = await run({ fresh: null, debtBytes: 0, otherRole: false, open: true })
      expect(current.deps.respawn).not.toHaveBeenCalled()
      expect(current.get()!.promptRefresh).toMatchObject({ outcome: 'current' })
      // The leader away: nothing is decided, so the next quiet turn end asks again.
      const away = await run(null)
      expect(away.deps.respawn).not.toHaveBeenCalled()
      expect(away.get()!.promptRefresh).toBeUndefined()
      // 2026-12-23: the lead's task was not in the host's copy, which read as completed. The leader says whether it is open.
      const move = { fresh: 'the leader prompt', debtBytes: 900, otherRole: true }
      const unheld = await run({ ...move, open: true }, { getTask: async () => null })
      expect(unheld.deps.respawn).toHaveBeenCalledWith(SID, expect.any(Function), { folder: false, hooks: false, prompt: 'the leader prompt' })
      for (const open of [false, undefined]) {
        const h = await run({ ...move, open }, { getTask: async () => null })
        expect(h.deps.respawn).not.toHaveBeenCalled()
      }
      // A leader that answered without judging (starting, older, the org off) decides nothing: the next quiet end asks again.
      const unjudged = await run({ fresh: null, debtBytes: 0, otherRole: false })
      expect(unjudged.deps.respawn).not.toHaveBeenCalled()
      expect(unjudged.get()!.promptRefresh).toBeUndefined()
    } finally { delete process.env.WALNUT_HOST_SERVER }
  })

  it('behind is a spawn of another build, or one from before Walnut recorded it; WALNUT_HOOKS_RESPAWN=0 turns it off', () => {
    const now = sessionHooksVersion()
    expect(now).toMatch(/^[0-9a-f]{16}$/)
    expect(hooksBehind({ appliedHooksVersion: now })).toBe(false)
    expect(hooksBehind({ appliedHooksVersion: 'aaaaaaaaaaaaaaaa' })).toBe(true)
    expect(hooksBehind({})).toBe(true)
    // A slim lane (a router's) runs none and records none.
    expect(hooksBehind({ profile: { slim: true } } as never)).toBe(false)
    process.env.WALNUT_HOOKS_RESPAWN = '0'
    try { expect(hooksBehind({})).toBe(false) } finally { delete process.env.WALNUT_HOOKS_RESPAWN }
  })
})

describe('nothing is cut by the respawn', () => {
  it('a send in the quiet time disarms it; nothing is recorded, so the next turn end asks again', async () => {
    const h = harness()
    await h.pr.onTurnEnd(SID)
    h.pr.handleEvent({ name: EventNames.SESSION_SEND, data: { sessionId: SID }, source: 'ui' } as never)
    expect(h.timers[0].cleared).toBe(true)
    expect(h.get()!.promptRefresh).toBeUndefined()
  })

  it('a send while the respawn is on its way makes it give way; the context stays undecided', async () => {
    let wanted: (() => boolean) | undefined
    const h = harness({
      respawn: vi.fn(async (_id: string, stillWanted: () => boolean) => {
        wanted = stillWanted
        h.pr.handleEvent({ name: EventNames.SESSION_SEND, data: { sessionId: SID }, source: 'ui' } as never)
        return stillWanted() ? 'respawned' as const : 'gave-way' as const
      }),
    })
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(wanted?.()).toBe(false)
    expect(h.get()!.promptRefresh).toBeUndefined()
    expect(h.deps.emitNote).not.toHaveBeenCalled()
  })

  it('a failed respawn is recorded for that boundary and never retried on it', async () => {
    const h = harness({ respawn: vi.fn(async () => { throw new Error('host gone') }) })
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'failed', error: 'host gone' })
    await h.pr.onTurnEnd(SID)
    expect(h.timers).toEqual([])
  })

  it.each([
    ['turn-running', (h: ReturnType<typeof harness>) => { h.live.inTurn = true }],
    ['no-runner', (h: ReturnType<typeof harness>) => { h.live.inTurn = null }],
    ['work-outlives-turn', (h: ReturnType<typeof harness>) => { h.live.outliving = 1 }],
  ])('%s: skipped, nothing recorded', async (why, setup) => {
    const h = harness()
    setup(h)
    await h.pr.onTurnEnd(SID)
    expect(await h.pr.fire(SID, String(NOW))).toBe(why)
    expect(h.deps.respawn).not.toHaveBeenCalled()
    expect(h.get()!.promptRefresh).toBeUndefined()
  })

  it('queued messages, an open prompt, a quiet turn, an armed idle compaction, a completed task, an org that is off: skipped', async () => {
    const base = {
      rec: record(), task: vpTask, boundary: 'boundary-1', live: { inTurn: false, outliving: 0, asking: 0 },
      queued: 0, quietTurn: false, idleCompactionArmed: false, orgOff: false, statusQuestion: false,
    }
    expect(respawnSkipReason(base)).toBeNull()
    expect(respawnSkipReason({ ...base, queued: 1 })).toBe('messages-queued')
    expect(respawnSkipReason({ ...base, rec: record({ pendingPermission: { requestId: 'x' } } as never) })).toBe('prompt-open')
    expect(respawnSkipReason({ ...base, quietTurn: true })).toBe('quiet-turn')
    expect(respawnSkipReason({ ...base, statusQuestion: true })).toBe('asking')
    expect(respawnSkipReason({ ...base, live: { ...base.live, asking: 1 } })).toBe('asking')
    expect(respawnSkipReason({ ...base, idleCompactionArmed: true })).toBe('idle-compaction-armed')
    expect(respawnSkipReason({ ...base, task: { ...vpTask, phase: 'COMPLETE' } as Task })).toBe('task-complete')
    expect(respawnSkipReason({ ...base, orgOff: true })).toBe('org-off')
    expect(respawnSkipReason({ ...base, rec: record({ process_status: 'stopped' }) })).toBe('status-stopped')
    expect(respawnSkipReason({ ...base, rec: record({ lane: 'chat' } as never) })).toBe('not-refreshable')
    expect(respawnSkipReason({ ...base, rec: record({ engine: 'codex' } as never) })).toBe('not-refreshable')
    expect(respawnSkipReason({ ...base, rec: record({ stopRequest: { state: 'pending' } } as never) })).toBe('stop-pending')
    expect(respawnSkipReason({ ...base, boundary: 'boundary-0' })).toBe('newer-boundary')
  })

  it('the turn-end status question still on its way is waited for (it has no turn end of its own), a few times at most', async () => {
    let asking = true
    const h = harness({ statusQuestion: () => asking })
    await h.pr.onTurnEnd(SID)
    await h.fireAll()
    expect(h.deps.respawn).not.toHaveBeenCalled()
    expect(h.timers).toHaveLength(1)
    asking = false
    await h.fireAll()
    expect(h.deps.respawn).toHaveBeenCalledTimes(1)
    // One that never ends gives up after its retries, with nothing recorded.
    const stuck = harness({ statusQuestion: () => true })
    await stuck.pr.onTurnEnd(SID)
    for (let i = 0; i < 6; i++) await stuck.fireAll()
    expect(stuck.timers).toEqual([])
    expect(stuck.deps.respawn).not.toHaveBeenCalled()
    expect(stuck.get()!.promptRefresh).toBeUndefined()
  })

  it('a quiet turn running (an idle /compact) holds it; once its result came it does not (the free case)', async () => {
    const h = harness()
    await h.pr.onTurnEnd(SID)
    beginQuietTurn(SID, 'idle-compact', 'idle-compact', Date.now())
    expect(await h.pr.fire(SID, String(NOW))).toBe('quiet-turn')
    // Its result: the quiet turn stays known for 60 s of readers, but it no longer runs.
    noteQuietTurnSettled(SID)
    await h.pr.onTurnEnd(SID)
    expect(await h.pr.fire(SID, String(NOW))).toBe('respawned')
  })

  it('a send that comes while the turn end reads the record still cancels it', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const h = harness()
    const getSession = h.deps.getSession
    h.deps.getSession = async (id) => { await gate; return getSession(id) }
    h.pr.handleEvent(result())
    h.pr.handleEvent({ name: EventNames.SESSION_SEND, data: { sessionId: SID }, source: 'context-recovery' } as never)
    release()
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    expect(h.timers).toEqual([])
  })

  it('a context-full recovery compacting holds it', () => {
    expect(respawnSkipReason({
      rec: record({ contextRecovery: { state: 'compacting', at: iso(0), attempts: [] } } as never), task: vpTask, boundary: 'boundary-1',
      live: { inTurn: false, outliving: 0, asking: 0 }, queued: 0, quietTurn: false, idleCompactionArmed: false, orgOff: false, statusQuestion: false,
    })).toBe('context-recovery')
  })

  it('WALNUT_PROMPT_REFRESH_RESPAWN=0 turns it off', async () => {
    process.env.WALNUT_PROMPT_REFRESH_RESPAWN = '0'
    try {
      const h = harness()
      await h.pr.onTurnEnd(SID)
      expect(h.timers).toEqual([])
    } finally { delete process.env.WALNUT_PROMPT_REFRESH_RESPAWN }
  })
})

describe('what the record and the log say is what the spawn ran on (2026-12-11 review)', () => {
  const respawnedLines = (said: ReturnType<typeof vi.spyOn>) => said.mock.calls.map(([m]) => String(m)).filter((m) => m.startsWith('prompt refresh: respawned'))

  it('behind, with hooks to renew, and no current prompt built: respawned on its stored prompt, said so, no note', async () => {
    // The runner respawns for the hooks on the stored prompt when freshResumePrompt builds none.
    const said = vi.spyOn(log.session, 'info')
    try {
      const h = harness({ hooksBehind: () => true, respawn: vi.fn(async () => 'respawned' as const) })
      await h.pr.onTurnEnd(SID)
      await h.fireAll()
      expect(h.get()!.appliedAppendSystemPrompt).toBe('old prompt')
      expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'respawned', debtBytes: DEBT })
      expect(respawnedLines(said)).toEqual(['prompt refresh: respawned on its stored prompt'])
      expect(h.deps.emitNote).not.toHaveBeenCalled()
      said.mockClear()
      // The prompt built and run: said as current, with the note.
      const c = harness({ hooksBehind: () => true })
      await c.pr.onTurnEnd(SID)
      await c.fireAll()
      expect(respawnedLines(said)).toEqual(['prompt refresh: respawned on the current prompt'])
      expect(c.deps.emitNote).toHaveBeenCalledWith(SID, 'mvm0n3bu-6910', expect.stringContaining('current instructions'))
    } finally { said.mockRestore() }
  })

  it('behind, and the current prompt was not built (rebuild over the spawn cap): recorded as not rebuilt, never as current', async () => {
    const warned = vi.spyOn(log.session, 'warn')
    try {
      const h = harness({ respawn: vi.fn(async () => 'not-due' as const) })
      await h.pr.onTurnEnd(SID)
      await h.fireAll()
      expect(h.get()!.promptRefresh).toMatchObject({ outcome: 'not-rebuilt', debtBytes: DEBT, compactUuid: 'boundary-1' })
      expect(warned.mock.calls.map(([m]) => String(m))).toContain('prompt refresh: the current prompt was not built, so its restatement comes back at every compaction')
      expect(h.deps.emitNote).not.toHaveBeenCalled()
      // Decided for that boundary: not asked again on it.
      await h.pr.onTurnEnd(SID)
      expect(h.timers).toEqual([])
      // Nothing lacked (a folder respawn the runner found not due): current, as before.
      debt = 0
      const f = harness({ folderDue: async () => true, respawn: vi.fn(async () => 'not-due' as const) })
      await f.pr.onTurnEnd(SID)
      await f.fireAll()
      expect(f.get()!.promptRefresh).toMatchObject({ outcome: 'current', debtBytes: 0 })
    } finally { warned.mockRestore() }
  })
})
