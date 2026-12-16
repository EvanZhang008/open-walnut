/**
 * A long session on another host, read by the phone through the cloud companion while the Mac is
 * away (2026-12-11 field report: in a 355 MB session on a dev host the phone scrolled up a little
 * and the conversation ended; there was no Load earlier, and scrolling up loaded nothing).
 *
 * The companion read the host's stream file as one 512 KB tail: 12 rows of a busy session, which
 * did not reach the rows the phone held from the synced copy, said `truncated: false` and no
 * `pageable`, and an older page was a 503 at once. Each case pins one member of that class:
 *
 *   newest   the window grows until the page holds `visible` text rows, and says it is cut
 *            (`truncated`) and that it pages
 *   since    a poll reaches back to the newest row the phone holds, so the two overlap
 *   before   an older page is read from the same file: rows strictly older than the cursor, never
 *            a row the phone already has; past the largest window it is the 503 whose sentence
 *            the phone shows as "needs your Mac" (ios-native SessionConversationStore
 *            pageNeedsMacPrefix)
 *   older    a daemon that predates `cut` is judged from the size of what it sent
 *
 * Real: the route, the bridge read coalescer, the tail-window page builder, the parse. Stand-ins:
 * the bridge registry (the host's daemon answers `read-history` from a synthetic file), the
 * backup leader (the Mac is away).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-whale-pages', { CLOUD_MODE: true }))

const k = vi.hoisted(() => ({
  file: '',
  /** The daemon predates the `cut` field. */
  olderDaemon: false,
  reads: [] as number[],
}))

vi.mock('../../../src/web/ws/bridge-registry.js', async (orig) => {
  const mod = await orig<typeof import('../../../src/web/ws/bridge-registry.js')>()
  return {
    ...mod,
    bridgeRequest: async (host: string, cmd: string, params: Record<string, unknown> = {}) => {
      if (host === '__local__') throw new mod.BridgeOfflineError(host)
      if (cmd !== 'read-history') throw new Error(`unexpected ${cmd} to ${host}`)
      const tailBytes = Number(params.tailBytes)
      k.reads.push(tailBytes)
      // The daemon's readTailWindow: the last tailBytes, its partial first line dropped.
      const buf = Buffer.from(k.file, 'utf8')
      const start = Math.max(0, buf.length - tailBytes)
      let slice = buf.subarray(start)
      if (start > 0) slice = slice.subarray(slice.indexOf(10) + 1)
      return { ok: true, main: slice.toString('utf8'), subagents: {}, ...(k.olderDaemon ? {} : { cut: start > 0 }) }
    },
    bridgeForHost: (host: string) => ({ connected: host !== '__local__' && host !== '__cloud__' }),
    lastBridgeLossAt: () => null,
  }
})
vi.mock('../../../src/core/leader/backup-leader.js', () => ({
  getBackupLeader: async () => ({
    status: () => ({
      leading: [{ host: 'devbox', epoch: 3, since: 0 }], primaryLastSeenAt: Date.now() - 120_000, primaryHeard: true,
      backupAllowed: true, restartingUntil: null, lastDecision: null, takeoverMs: 60_000,
    }),
    leadFor: () => null,
    lostHost: () => {},
  }),
}))

import express from 'express'
import request from 'supertest'
import { apiV1Router } from '../../../src/web/routes/api-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { writeProjectionCache, writeTranscriptCache } from '../../../src/core/projection-cache.js'
import { _resetBridgeReadHistoryForTesting } from '../../../src/web/ws/bridge-read-history.js'
import { TAIL_WINDOW_STEPS, _resetTailWindowForTesting } from '../../../src/core/sessions/transcript-tail-window.js'
import { transcriptRowsFromJsonl } from '../../../src/core/sessions/transcript-from-jsonl.js'

const SID = 'aaaaaaaa-9999-4999-8999-999999999999'
const SAVED_AT = '2026-12-11T01:00:00.000Z'
/** The phone app's own prefix for "only the Mac reads this older page" (SessionConversationStore.pageNeedsMacPrefix; transcript-tail-window-ratchet pins the two). */
const NEEDS_MAC_PREFIX = 'Older messages are read from the Mac'

/** Turn i's time: one turn a minute from 02:00. */
const at = (i: number, s: number) => new Date(Date.UTC(2026, 11, 11, 2, 0, 0) + i * 60_000 + s * 1000).toISOString()

/** A busy session: each turn is a question, a tool call with a large output, and an answer. */
function whale(turns: number, outputBytes: number): string {
  const lines: string[] = []
  for (let i = 0; i < turns; i++) {
    lines.push(JSON.stringify({ type: 'user', timestamp: at(i, 0), message: { content: `question ${i}` } }))
    lines.push(JSON.stringify({ type: 'assistant', timestamp: at(i, 1), message: { content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command: 'ls' } }] } }))
    lines.push(JSON.stringify({ type: 'user', timestamp: at(i, 2), message: { content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: 'x'.repeat(outputBytes) }] } }))
    lines.push(JSON.stringify({ type: 'assistant', timestamp: at(i, 3), message: { content: [{ type: 'text', text: `answer ${i}` }] } }))
  }
  return lines.join('\n') + '\n'
}

const app = () => {
  const a = express()
  a.use(express.json())
  a.use('/api/v1', apiV1Router)
  a.use(errorHandler)
  return a
}
const get = (path: string) => request(app()).get(`/api/v1/sessions/${SID}/transcript${path}`)
const texts = (body: { messages: Array<{ text: string; kind?: string }> }) => body.messages.filter((m) => !m.kind).map((m) => m.text)

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  _resetBridgeReadHistoryForTesting()
  _resetTailWindowForTesting()
  k.olderDaemon = false
  k.reads.length = 0
  // 200 turns of ~100 KB each: 20 MB, about 5 turns (10 text rows) in the first 512 KB window.
  k.file = whale(200, 100_000)
  await writeProjectionCache('sessions', {
    version: 1, exportedAt: SAVED_AT,
    sessions: [{ id: SID, host: 'devbox', title: 'Focus big instance', process_status: 'running', started_at: SAVED_AT, last_active_at: SAVED_AT, message_count: 1600 }],
  })
  // The synced copy, hours old: it ends long before the newest window starts.
  await writeTranscriptCache(SID, {
    version: 1, sessionId: SID, exportedAt: SAVED_AT, truncated: true,
    messages: [{ role: 'user', text: 'question 0', timestamp: at(0, 0) }, { role: 'assistant', text: 'answer 0', timestamp: at(0, 3) }],
  })
})

describe('a long session on a host, the Mac away', () => {
  it('the first page grows its window until it holds the text rows asked for, and says it is cut and pages', async () => {
    const res = await get('?fresh=1&rich=1&visible=20')
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200)
    expect(texts(res.body).length).toBeGreaterThanOrEqual(20)
    expect(texts(res.body).at(-1)).toBe('answer 199')
    expect(res.body).toMatchObject({ truncated: true, pageable: true, rich: false })
    expect(res.body.degraded).toBeUndefined()
    // More than the first window was needed, and no window past the largest.
    expect(k.reads.length).toBeGreaterThan(1)
    expect(Math.max(...k.reads)).toBeLessThanOrEqual(TAIL_WINDOW_STEPS.at(-1)!)
  })

  it('a poll reaches back to the newest row the phone holds, so what it holds and the answer overlap', async () => {
    const since = at(190, 3)
    const res = await get(`?fresh=1&rich=1&since=${encodeURIComponent(since)}`)
    expect(res.status).toBe(200)
    expect(res.body.messages[0].timestamp <= since).toBe(true)
    expect(texts(res.body)).toContain('answer 190')
    expect(texts(res.body).at(-1)).toBe('answer 199')
    // Ten turns of 100 KB: the 1 MB window reaches it, and no larger one is read.
    expect(k.reads).toEqual(TAIL_WINDOW_STEPS.slice(0, 2))
    expect(res.body.sinceReached).toBe(true)
  })

  // 2026-12-16: a catch-up read whose `since` is older than the largest window reaches was
  // answered pageable with the rows the windows held, and nothing said it stopped short: the
  // phone replaced the rows it held with them.
  it('a poll whose since the largest window does not reach says so', async () => {
    const since = at(100, 3)
    const res = await get(`?fresh=1&rich=1&since=${encodeURIComponent(since)}`)
    expect(res.status).toBe(200)
    expect(res.body.messages[0].timestamp > since).toBe(true)
    expect(res.body).toMatchObject({ pageable: true, truncated: true, sinceReached: false })
    expect(Math.max(...k.reads)).toBe(TAIL_WINDOW_STEPS.at(-1)!)
  })

  it('an older page is read from the same file: only rows strictly older than the cursor, so nothing shows twice', async () => {
    const newest = await get('?fresh=1&rich=1&visible=20')
    const cursor = newest.body.messages[0].timestamp as string
    const older = await get(`?fresh=1&rich=1&visible=50&before=${encodeURIComponent(cursor)}`)
    expect(older.status, JSON.stringify(older.body).slice(0, 300)).toBe(200)
    expect(older.body).toMatchObject({ truncated: true, pageable: true })
    expect(older.body.messages.length).toBeGreaterThan(0)
    for (const m of older.body.messages) expect(m.timestamp < cursor).toBe(true)
    // It ends right before the page the phone holds: no hole between the two.
    const all = transcriptRowsFromJsonl(k.file)
    const first = all.findIndex((r) => r.timestamp >= cursor)
    expect(older.body.messages.at(-1).timestamp).toBe(all[first - 1].timestamp)
  })

  it('an older page the largest window does not reach is the 503 the phone shows as needing the Mac', async () => {
    const res = await get(`?fresh=1&rich=1&visible=50&before=${encodeURIComponent(at(5, 0))}`)
    expect(res.status).toBe(503)
    expect(res.body.error.code).toBe('page_unavailable')
    expect(res.body.error.message.startsWith(NEEDS_MAC_PREFIX)).toBe(true)
  })

  it('a daemon from before `cut` is judged from the size it sent', async () => {
    k.olderDaemon = true
    const res = await get('?fresh=1&rich=1&visible=20')
    expect(res.status).toBe(200)
    expect(texts(res.body).length).toBeGreaterThanOrEqual(20)
    expect(res.body.truncated).toBe(true)
  })

  it('a short session is read once and is not cut', async () => {
    k.file = whale(3, 100)
    const res = await get('?fresh=1&rich=1&visible=20')
    expect(res.status).toBe(200)
    expect(texts(res.body)).toEqual(['question 0', 'answer 0', 'question 1', 'answer 1', 'question 2', 'answer 2'])
    expect(res.body.truncated).toBe(false)
    expect(k.reads).toEqual([TAIL_WINDOW_STEPS[0]])
  })
})
