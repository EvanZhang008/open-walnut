/**
 * A remote session's first paint from its disk copy shows the same images as its full read: the
 * copy holds the rows as the host sent them, and the route rewrites their image paths to the local
 * mirror (rewriteHistoryRemoteImages, copy on write) before it answers. Before the rewrite became
 * copy on write, a disk copy written from rows rewritten in place usually held local paths already;
 * a raw copy painted broken images until the full read replaced them (2026-12-08 review).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'
vi.mock('../../../src/constants.js', () => createMockConstants())
import { sessionsRouter } from '../../../src/web/routes/sessions.js'
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js'
import { _resetHistoryViewsForTesting } from '../../../src/core/history-view-snapshot.js'
import { deleteHistoryCache, flushHistoryCacheWrites, readHistoryCache, writeHistoryCache } from '../../../src/core/history-disk-cache.js'
import { REMOTE_IMAGES_DIR, WALNUT_HOME } from '../../../src/constants.js'
import type { SessionHistoryMessage } from '../../../src/core/session-history.js'

function app() { const a = express(); a.use('/api/sessions', sessionsRouter); return a }
const SID = 'disk-first-paint-images'
const SHOT = '/workspace/acme/charts/result-shot.png'

beforeEach(async () => { await fs.mkdir(WALNUT_HOME, { recursive: true }); _resetHistoryViewsForTesting() })
afterEach(async () => {
  await deleteHistoryCache(SID)
  _resetSessionTrackerForTesting()
  _resetHistoryViewsForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a remote first paint from the disk copy', () => {
  it('shows local mirror paths for its images, as the full read does, and leaves the disk copy as written', async () => {
    await createSessionRecord(SID, '', 'p', '/work/project', { host: 'remote-dev' })
    const rows: SessionHistoryMessage[] = [
      { role: 'user', text: 'Draw the chart', timestamp: '2026-12-08T10:00:00.000Z', msgId: 'u1' } as SessionHistoryMessage,
      { role: 'assistant', text: `Saved the chart to ${SHOT}`, timestamp: '2026-12-08T10:00:01.000Z', msgId: 'a1' } as SessionHistoryMessage,
    ]
    writeHistoryCache(SID, rows)
    flushHistoryCacheWrites()
    const res = await request(app()).get(`/api/sessions/${SID}/history?source=streams&tail=400`)
    expect(res.status).toBe(200)
    expect(res.body.firstPaintSource).toBe('snapshot')
    const shown = (res.body.messages as SessionHistoryMessage[]).find((m) => m.msgId === 'a1')!
    expect(shown.text).not.toContain(SHOT)
    expect(shown.text).toContain(REMOTE_IMAGES_DIR)
    expect(shown.text).toContain('result-shot.png')
    // Copy on write: what the disk keeps is still the host's row.
    expect((await readHistoryCache(SID))!.messages.find((m) => m.msgId === 'a1')!.text).toContain(SHOT)
  })
})
