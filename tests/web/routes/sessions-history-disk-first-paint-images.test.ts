/**
 * A remote session's first paint from its disk copy shows the same images as its full read: the
 * copy holds the rows as the host sent them, and the route plans their pictures and starts their
 * fetches (rewriteHistoryRemoteImages) before it answers, so the browser's request for a path as
 * written finds its file. The rows keep the words written, as in every read a browser makes.
 * Before the rewrite became copy on write, a disk copy written from rows rewritten in place
 * usually held local paths already; a raw copy painted broken images until the full read
 * replaced them (2026-12-08 review).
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
import { sessionMirrorPath } from '../../../src/core/remote-image-mirror.js'
import { plannedPictureFor, _resetPlannedPicturesForTesting } from '../../../src/core/planned-pictures.js'

function app() { const a = express(); a.use('/api/sessions', sessionsRouter); return a }
const SID = 'disk-first-paint-images'
const SHOT = '/workspace/acme/charts/result-shot.png'

beforeEach(async () => { await fs.mkdir(WALNUT_HOME, { recursive: true }); _resetHistoryViewsForTesting(); _resetPlannedPicturesForTesting() })
afterEach(async () => {
  await deleteHistoryCache(SID)
  _resetSessionTrackerForTesting()
  _resetHistoryViewsForTesting()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
})

describe('a remote first paint from the disk copy', () => {
  it('plans its pictures, as the full read does, and shows the rows as written', async () => {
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
    expect(shown.text).toBe(`Saved the chart to ${SHOT}`)
    // The request the browser then makes for that path, on the session's host, has a plan to be answered from.
    const planned = plannedPictureFor('remote-dev', SHOT)
    expect(planned?.slot).toBe(sessionMirrorPath(SID, SHOT))
    expect(planned!.slot.startsWith(REMOTE_IMAGES_DIR)).toBe(true)
    // What the disk keeps is still the host's row.
    expect((await readHistoryCache(SID))!.messages.find((m) => m.msgId === 'a1')!.text).toContain(SHOT)
  })
})
