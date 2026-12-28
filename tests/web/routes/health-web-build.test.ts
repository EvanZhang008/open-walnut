/**
 * GET /api/health (and /api/system/health) names the web app it serves, not only the server's build:
 * a deploy that changes only the web app swaps it under the running server, so build.commit stays
 * where it was (2026-12-06: a lead read build.commit there, judged a web change not live, and told
 * the user so three times over). build.webCommit is the web app's commit, and webWindows counts the
 * person's open windows on the bundle served now and on an older one (each socket names its bundle).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import request from 'supertest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())
vi.mock('../../../src/web/server.js', () => ({ getSystemHealth: () => ({ claudeCliAvailable: true, hasReadyProvider: true }) }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({ getDaemonPoolStatus: () => [], getConnectedDaemonConnection: () => null }))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({}) }))
vi.mock('../../../src/lib/build-info.js', () => ({ getBuildInfo: () => ({ version: '1.0.0', commit: 'e6a640e73', branch: 'main', builtAt: null, dirty: false }) }))
const web = vi.hoisted(() => ({ report: null as null | { staticDir: string; bundle: string | null }, windows: [] as Array<{ bundle: string; client: 'browser' | 'mac-app'; hidden: boolean | null; behindMs: number | null; selfMoveOff: boolean | null }> }))
vi.mock('../../../src/web/routes/config.js', () => ({ getWebAssetsReport: () => web.report }))
vi.mock('../../../src/web/ws/handler.js', () => ({ webWindowList: () => web.windows }))

const { systemRouter, livenessAliasRouter, webWindowsOn } = await import('../../../src/web/routes/system.js')
const { WEB_SWAP_MARKER } = await import('../../../src/web/web-swap-marker.js')
const app = express().use('/api/system', systemRouter).use('/api', livenessAliasRouter)

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); web.report = null; web.windows = [] })
/** Windows on `bundle`, `n` of them, as pages that said nothing of themselves yet. */
const on = (bundle: string, n = 1) => Array.from({ length: n }, () => ({ bundle, client: 'browser' as const, hidden: null, behindMs: null, selfMoveOff: null }))
/** The same windows as the answer lists them. */
const seen = (windows: Array<Record<string, unknown>>, older: boolean) => windows.map((w) => ({ ...w, older }))
const staticDir = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'health-web-')); dirs.push(d); return d }

describe('/api/health names the web app served', () => {
  it('after a web-only deploy: build.commit is the server, build.webCommit the web app, and the windows by bundle', async () => {
    const d = staticDir()
    fs.writeFileSync(path.join(d, WEB_SWAP_MARKER), '3e17374bdb12\n')
    web.report = { staticDir: d, bundle: '-BsTX2oP' }
    web.windows = [...on('-BsTX2oP', 2), { bundle: 'Old1abcd', client: 'mac-app', hidden: true, behindMs: 3_600_000, selfMoveOff: true }]
    for (const p of ['/api/health', '/api/system/health', '/api/version']) {
      const res = await request(app).get(p).expect(200)
      expect(res.body.build, p).toMatchObject({ commit: 'e6a640e73', webCommit: '3e17374bdb12' })
      expect(res.body.webWindows, p).toEqual({ bundle: '-BsTX2oP', current: 2, older: 1, windows: [...seen(on('-BsTX2oP', 2), false), ...seen([{ bundle: 'Old1abcd', client: 'mac-app', hidden: true, behindMs: 3_600_000, selfMoveOff: true }], true)] })
    }
  })

  it('right after a swap: the bundle served is read off index.html, not the server copy that lags it', async () => {
    const d = staticDir()
    fs.writeFileSync(path.join(d, 'index.html'), '<script type="module" src="/assets/index-New2wxyz.js"></script>')
    web.report = { staticDir: d, bundle: '-BsTX2oP' }
    web.windows = [...on('-BsTX2oP'), ...on('New2wxyz', 3)]
    expect((await request(app).get('/api/health').expect(200)).body.webWindows).toEqual({ bundle: 'New2wxyz', current: 3, older: 1, windows: [...seen(on('-BsTX2oP'), true), ...seen(on('New2wxyz', 3), false)] })
  })

  it('a full deploy: the web app is the server build; nothing served, no window count', async () => {
    web.report = { staticDir: staticDir(), bundle: '-BsTX2oP' }
    expect((await request(app).get('/api/health').expect(200)).body.build.webCommit).toBe('e6a640e73')
    web.report = null
    const res = await request(app).get('/api/health').expect(200)
    expect(res.body.build.webCommit).toBe('e6a640e73')
    expect(res.body.webWindows).toBeUndefined()
  })
})

describe('webWindowsOn', () => {
  it('splits the windows into the bundle served and any other', () => {
    expect(webWindowsOn('a1b2', [])).toEqual({ bundle: 'a1b2', current: 0, older: 0, windows: [] })
    expect(webWindowsOn('a1b2', [...on('a1b2'), ...on('c3d4', 2), ...on('e5f6')])).toEqual({ bundle: 'a1b2', current: 1, older: 3, windows: [...seen(on('a1b2'), false), ...seen([...on('c3d4', 2), ...on('e5f6')], true)] })
  })
})
