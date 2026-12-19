/**
 * The check before a turn's end reads the turn's bound once, as it starts (src/core/org/reply-card-stop.ts
 * check; review 2026-12-02): a check that outlives the Stop hook's wait goes on while the turn's end
 * is noted (session-hooks/builtins.ts noteTurnEnd). Read after that, the bound is this turn's own
 * end, the op of this turn is older than it, and a decision line writes over the op's summary and
 * choices. Here the turn's end is noted while the check runs, before it writes the line.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-reply-card-stop-bound'))

const SID = 'garden-stop-session'
const TASK = 'garden-stop-task'
const THREAD = 'th-0000000b01'
const BEFORE = Date.UTC(2026, 11, 2, 8, 0)
const NOW = Date.UTC(2026, 11, 2, 8, 20)
const seen: Array<{ sid: string; since?: string } | undefined> = []

vi.mock('../../../src/core/org/reply-card-switch.js', async (orig) => ({ ...(await orig<object>()), replyTagOn: async () => true, replyTagNow: () => true }))
vi.mock('../../../src/core/session-tracker.js', async (orig) => ({
  ...(await orig<object>()),
  // The CLI's result arrives while the check runs: the turn's end is noted now.
  getSessionByClaudeId: async () => {
    const { noteTurnEnd } = await import('../../../src/core/sessions/turn-ends.js')
    noteTurnEnd(SID, NOW)
    return { taskId: TASK }
  },
}))
vi.mock('../../../src/core/task-manager.js', async (orig) => ({
  ...(await orig<object>()),
  listTasksByIds: async () => [{ id: TASK, phase: 'IN_PROGRESS', threads_on: true }],
}))
vi.mock('../../../src/core/org/reply-card-decision.js', async (orig) => ({
  ...(await orig<object>()),
  applyNeedsCard: async (_t: string, _s: string, _c: unknown, op?: { sid: string; since?: string }) => { seen.push(op); return { yielded: true } },
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { noteTurnEnd, resetTurnEnds } from '../../../src/core/sessions/turn-ends.js'
import { cardLinesAtStop } from '../../../src/core/org/reply-card-stop.js'
import { emptyThreads, fileMessage } from '../../../src/core/org/threads-model.js'

/** Every module reply-card-stop.ts itself imports when it runs, by the name it imports it under (the two measured slow ones among them; its callees load some more lazily). */
const CHECK_IMPORTS: Record<string, () => Promise<unknown>> = {
  '../server-role.js': () => import('../../../src/core/server-role.js'),
  '../session-tracker.js': () => import('../../../src/core/session-tracker.js'),
  '../task-manager.js': () => import('../../../src/core/task-manager.js'),
  './threads-store.js': () => import('../../../src/core/org/threads-store.js'),
  './reply-card-apart.js': () => import('../../../src/core/org/reply-card-apart.js'),
  './reply-card-named.js': () => import('../../../src/core/org/reply-card-named.js'),
  './card-line-below.js': () => import('../../../src/core/org/card-line-below.js'),
  './card-decision.js': () => import('../../../src/core/org/card-decision.js'),
}

describe('the Stop check\'s bound', () => {
  it('is the turn before\'s end as the check began, though the turn\'s end is noted while it runs', async () => {
    resetTurnEnds()
    noteTurnEnd(SID, BEFORE)
    const f = fileMessage(emptyThreads(TASK), { text: 'which pot for the basil?', via: 'chat', at: new Date(BEFORE + 60_000).toISOString() }).file
    const file = { ...f, taskId: TASK, threads: f.threads.map((t) => ({ ...t, id: THREAD })) }
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fs.promises.mkdir(dir, { recursive: true })
    await fs.promises.writeFile(path.join(dir, `${TASK}.json`), JSON.stringify(file))
    // The modules the check imports load here, not inside its 3 s (reply-card-stop.ts CHECK_MS): loaded
    // cold on a busy host they took all of it (2026-12-19: session-tracker 1.0 to 3.0 s, task-manager
    // 1.4 s more), and the check gave up before it wrote the line. Its awaits stay where they are.
    const source = await fs.promises.readFile(path.join(__dirname, '../../../src/core/org/reply-card-stop.ts'), 'utf8')
    expect(Object.keys(CHECK_IMPORTS).sort()).toEqual([...new Set([...source.matchAll(/import\('([^']+)'\)/g)].map((m) => m[1]))].sort())
    await Promise.all(Object.values(CHECK_IMPORTS).map((load) => load()))
    await cardLinesAtStop(SID, `Pick one.\n\n<walnut-card thread="${THREAD}" state="needs" ask="One big pot or three small ones?" options="One big pot; Three small pots" kind="spending" why="the pots cost money"/>`, NOW)
    expect(seen).toEqual([{ sid: SID, since: new Date(BEFORE).toISOString() }])
  })
})
