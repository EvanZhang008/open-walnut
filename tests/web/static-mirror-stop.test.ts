/**
 * A stop that ends the process does not wait for the web-asset mirror's refresh (src/web/static-mirror.ts),
 * which goes on after the start: the stop's steps share 5 s before the bail (src/web/shutdown-steps.ts),
 * and a copy still running could take all of it ahead of the steps that write the user's data
 * (review of the change that moved the refresh off the loop, 2026-12-14). A refresh cut short is safe:
 * no generation is named before its rename, and the next refresh sweeps what it left.
 *
 * Here the refresh's copy is held until the stop has returned, under the production stop's bail.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-static-mirror-stop'))

const INDEX = '<!doctype html><script type="module" src="/assets/index-STOPHASH.js"></script>'
let tmp = ''
let staticDir = ''
let mirror = ''

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-static-mirror-stop-'))
  staticDir = path.join(tmp, 'dist', 'web', 'static')
  mirror = path.join(tmp, 'mirror')
  fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true })
  fs.writeFileSync(path.join(staticDir, 'index.html'), INDEX)
  fs.writeFileSync(path.join(staticDir, 'assets', 'index-STOPHASH.js'), 'export const x = 1\n')
  process.env.WALNUT_WEB_STATIC_DIR = staticDir
  process.env.WALNUT_WEB_STATIC_MIRROR = mirror
})

afterAll(() => {
  vi.restoreAllMocks()
  delete process.env.WALNUT_WEB_STATIC_MIRROR
  delete process.env.WALNUT_WEB_STATIC_DIR
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('a stop while the mirror\'s refresh still runs', () => {
  it('a stop that ends the process leaves the refresh to the exit, and no step overruns waiting for it', async () => {
    // The refresh's copy waits for this gate (a copy of a large build on a busy host).
    let open = (): void => {}
    const gate = new Promise<void>((resolve) => { open = resolve })
    const copyFile = fs.promises.copyFile
    vi.spyOn(fs.promises, 'copyFile').mockImplementation(async (...args: Parameters<typeof copyFile>) => {
      if (String(args[1]).startsWith(mirror)) await gate
      return copyFile(...args)
    })
    const { startServer, stopServer, _startStepsSettledForTesting } = await import('../../src/web/server.js')
    const { shutdownStepsStillRunning } = await import('../../src/web/shutdown-steps.js')
    await startServer({ port: 0, dev: false })
    let copied = false
    // Taken before the stop, which lets go of the refresh it left.
    const settled = _startStepsSettledForTesting().then(() => { copied = true })

    // The production stop's bail (commands/web.ts SHUTDOWN_BAIL_MS).
    await stopServer({ endsProcess: true, bailMs: 7_000 })
    expect(copied, 'the copy is still held: the stop did not wait for it').toBe(false)
    // Neither the mirror's wait nor the user's data after it (the steps that came after it in the stop).
    expect(shutdownStepsStillRunning().filter((step) => /mirror|thread filings|feature nodes/.test(step)), 'a step overran its budget').toEqual([])

    open()
    await settled
    // The refresh ended after the stop as it would have: the build is a whole generation.
    expect(fs.readFileSync(path.join(mirror, 'gens', 'STOPHASH', 'index.html'), 'utf-8')).toBe(INDEX)
  }, 120_000)
})
