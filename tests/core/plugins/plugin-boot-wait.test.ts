/**
 * A request for a plugin that is not active because of a restart is answered "coming back", never
 * "not found" (src/core/plugins/plugin-boot-wait.ts). 2026-11-30: 12 of the day's 13 page errors
 * were walnut-drawing's App saving its state, answered 404 "Active Plugin was not found" by a
 * server shutting down for a deploy (it disposes its plugins while HTTP still answers).
 *
 * The ratchet at the end finds every place in src/ that answers a missing active plugin, so a new
 * one that skips the wait fails here.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import request from 'supertest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-plugin-boot-wait'))

import { IntegrationRegistry } from '../../../src/core/integration-registry.js'
import type { PluginLifecycleRecord } from '../../../src/core/plugins/plugin-manager.js'
import { createPluginRuntimeRouter } from '../../../src/web/routes/plugin-runtime.js'
import { findAfterBoot, type PluginBootWaitDeps } from '../../../src/core/plugins/plugin-boot-wait.js'
import { isComingBackAnswer } from '../../../web/src/api/coming-back-codes.js'
import { createMockPlugin } from '../plugin-test-utils.js'

/** A plugin on its way up until `finish()` is called; settle() resolves then (or at its time). */
function boot() {
  let starting = true
  let release!: () => void
  const done = new Promise<void>((r) => { release = r })
  const deps: PluginBootWaitDeps = {
    starting: () => starting,
    closing: () => false,
    settle: (ms) => Promise.race([done, new Promise((r) => setTimeout(r, ms))]),
  }
  return { deps, finish: () => { starting = false; release() } }
}

describe('findAfterBoot', () => {
  it('found at once, or not coming back: answers at once', async () => {
    const settle = vi.fn(async () => {})
    expect(await findAfterBoot(() => 'p', { starting: () => true, closing: () => false, settle })).toEqual({ found: 'p', starting: false })
    expect(await findAfterBoot(() => undefined, { starting: () => false, closing: () => false, settle })).toEqual({ found: undefined, starting: false })
    expect(settle).not.toHaveBeenCalled()
  })

  it('a plugin on its way up is waited for and found', async () => {
    const b = boot()
    let there: string | undefined
    setTimeout(() => { there = 'p'; b.finish() }, 50)
    expect(await findAfterBoot(() => there, b.deps, 5_000)).toEqual({ found: 'p', starting: false })
  })

  it('the walk ends without it: not found; still starting past the wait: starting', async () => {
    const b = boot()
    setTimeout(() => b.finish(), 30)
    expect(await findAfterBoot(() => undefined, b.deps, 5_000)).toEqual({ found: undefined, starting: false })
    expect(await findAfterBoot(() => undefined, boot().deps, 60)).toEqual({ found: undefined, starting: true })
  })

  it('a server closing: coming back, at once (nothing returns in this process)', async () => {
    const settle = vi.fn(async () => {})
    expect(await findAfterBoot(() => undefined, { starting: () => true, closing: () => true, settle })).toEqual({ found: undefined, starting: true })
    expect(settle).not.toHaveBeenCalled()
  })
})

describe('the plugin-runtime routes around a restart', () => {
  const active: PluginLifecycleRecord = { id: 'tickets', name: 'Tickets', state: 'active', builtin: false, failureCount: 0 }
  function app(records: PluginLifecycleRecord[], bootWait?: PluginBootWaitDeps, registry = new IntegrationRegistry()) {
    registry.register('tickets', createMockPlugin({ id: 'tickets', name: 'Tickets' }))
    const a = express()
    a.use(express.json())
    a.use('/api/plugin-runtime', createPluginRuntimeRouter({
      registry, list: () => records, ...(bootWait ? { bootWait } : {}),
      discover: vi.fn(), reload: vi.fn(), disable: vi.fn(), clearQuarantine: vi.fn(),
    } as unknown as Parameters<typeof createPluginRuntimeRouter>[0]))
    return a
  }

  it('a call made while its plugin starts is answered once it is active, never a 404', async () => {
    const b = boot()
    const records: PluginLifecycleRecord[] = []
    setTimeout(() => { records.push(active); b.finish() }, 100)
    expect((await request(app(records, b.deps)).get('/api/plugin-runtime/tickets/ops')).status).toBe(200)
  })

  it('a server shutting down for a deploy (its real registry closing, the plugin disposed): 503 plugin_starting the page reads as coming back', async () => {
    const registry = new IntegrationRegistry()
    registry.beginClosing()
    const res = await request(app([], undefined, registry)).post('/api/plugin-runtime/tickets/app-state').send({})
    expect(res.status).toBe(503)
    expect(res.headers['retry-after']).toBe('2')
    expect(res.body).toEqual({ code: 'plugin_starting', error: 'tickets is starting after a restart. Try again in a moment.' })
    expect(isComingBackAnswer(res.status, res.body)).toBe(true)
  })

  it('a plugin that is simply not there: 404 at once, as before, also on a registry that never walked its plugins (a trial start, a test)', async () => {
    const registry = new IntegrationRegistry()
    const waited = vi.spyOn(registry, 'waitForPlugins')
    const res = await request(app([], undefined, registry)).post('/api/plugin-runtime/tickets/app-state').send({})
    expect(res.status).toBe(404)
    // At once: the answer never waited for the plugins to settle.
    expect(waited).not.toHaveBeenCalled()
  })

  it('a boot still walking its plugins (the real registry loading): the call waits and is served once its plugin is active', async () => {
    const registry = new IntegrationRegistry()
    registry.beginLoading()
    const records: PluginLifecycleRecord[] = []
    setTimeout(() => { records.push(active); registry.endLoading() }, 150)
    expect((await request(app(records, undefined, registry)).get('/api/plugin-runtime/tickets/ops')).status).toBe(200)
  })
})

describe('every answer for a missing active plugin waits for the boot first', () => {
  const ROOT = path.resolve(__dirname, '../../..')
  function* files(dir: string): Generator<string> {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) yield* files(p)
      else if (/\.tsx?$/.test(e.name)) yield p
    }
  }
  it('each file that answers one asks findAfterBoot as often', () => {
    const NOT_FOUND = /Active (?:native Web )?Plugin "\$\{pluginId\}" was not found/g
    const found: Record<string, { answers: number; waits: number }> = {}
    for (const f of files(path.join(ROOT, 'src'))) {
      const text = fs.readFileSync(f, 'utf8')
      const answers = text.match(NOT_FOUND)?.length ?? 0
      if (!answers) continue
      // The route's own helper (activePluginAfterBoot) is one findAfterBoot that each of its calls waits through.
      const helper = /const activePluginAfterBoot = /.test(text) ? 1 : 0
      const waits = (text.match(/\bactivePluginAfterBoot\(pluginId\)/g)?.length ?? 0) + (text.match(/\bfindAfterBoot\(\(\)/g)?.length ?? 0) - helper
      found[path.relative(ROOT, f)] = { answers, waits }
    }
    expect(found).toEqual({
      'src/web/routes/plugin-runtime.ts': { answers: 5, waits: 5 },
      'src/core/plugins/plugin-control-relay.ts': { answers: 1, waits: 1 },
      'src/core/sessions/session-controls.ts': { answers: 1, waits: 1 },
    })
  })
})
