/**
 * A test run does not use the person's speech engine (src/web/middleware/stt-test-run.ts).
 * A voice test can send many clips, and each one the engine reads takes time from the person who
 * talks through it, so a request marked as a test run is refused before it reaches the engine.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import type { Request, Response } from 'express'
import { sttTestRunGuard, STT_TEST_RUN_GUARDED, STT_TEST_RUN_REFUSAL } from '../../../src/web/middleware/stt-test-run.js'
import { withTestRun } from '../../../src/core/test-run.js'

function ask(method: string, baseUrl: string, label?: string) {
  const out: { status?: number; body?: unknown; passed: boolean } = { passed: false }
  const res = { status(code: number) { out.status = code; return this }, json(body: unknown) { out.body = body; return this } } as unknown as Response
  withTestRun(label, () => sttTestRunGuard({ method, baseUrl, originalUrl: `${baseUrl}/draft` } as Request, res, () => { out.passed = true }))
  return out
}

describe('the speech API and a test run', () => {
  it('refuses a test run every request that does work, in the shape of the API it came through', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const base of ['/api/stt', '/api/audio']) expect(ask(method, base, 'voice-loop')).toEqual({ passed: false, status: 409, body: { error: STT_TEST_RUN_REFUSAL, code: 'test_run' } })
      expect(ask(method, '/api/v1/stt', 'voice-loop')).toEqual({ passed: false, status: 409, body: { error: { code: 'test_run', message: STT_TEST_RUN_REFUSAL } } })
    }
  })

  it('lets a test run read, and lets everyone else through', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(ask(method, '/api/stt', 'voice-loop').passed).toBe(true)
    for (const method of ['GET', 'POST', 'PUT', 'DELETE']) expect(ask(method, '/api/v1/stt').passed).toBe(true)
  })

  it('says what a test does instead, and never sends it to an engine on the person\'s own machine', () => {
    expect(STT_TEST_RUN_REFUSAL).toContain('read them afterwards')
    expect(STT_TEST_RUN_REFUSAL).toContain('WALNUT_STT_AUTO_SETUP=1')
    expect(STT_TEST_RUN_REFUSAL).toContain('a machine where the person\'s engine does not run')
  })
})

// The class: a route of the speech API mounted where the guard does not stand would answer a test run again.
describe('where the guard stands (src/web/server.ts)', () => {
  const root = path.resolve(__dirname, '../../..')
  const server = fs.readFileSync(path.join(root, 'src/web/server.ts'), 'utf8')
  const lines = server.split('\n')
  const at = (needle: string) => lines.findIndex((l) => l.includes(needle))
  /** Every `app.use(<path or paths>, ... <name>Router)` whose router is one of the speech API's or the recorder's, however it is imported. */
  const SPEECH_ROUTER = /\b(stt\w*Router|voiceArchiveV1Router|audioRouter)\b/
  const mounts = lines.map((l, i) => ({ l, i })).filter(({ l }) => /^\s*app\.use\(/.test(l) && SPEECH_ROUTER.test(l))
  const guarded = (p: string) => STT_TEST_RUN_GUARDED.some((g) => p === g || p.startsWith(`${g}/`))

  it('is mounted on the guarded paths, after the test-run scope and before every speech router', () => {
    const scope = at("./middleware/test-run.js')).testRunMiddleware()")
    const guard = at("(await import('./middleware/stt-test-run.js')).sttTestRunGuard)")
    expect(scope).toBeGreaterThan(-1)
    expect(guard).toBeGreaterThan(scope)
    expect(mounts.map(({ l }) => SPEECH_ROUTER.exec(l)![1]).sort()).toEqual(['audioRouter', 'sttCompareRouter', 'sttMediaHoldRouter', 'sttRouter', 'sttTakesRouter', 'sttV1Router', 'voiceArchiveV1Router'])
    for (const { i } of mounts) expect(i).toBeGreaterThan(guard)
    expect(STT_TEST_RUN_GUARDED).toEqual(['/api/stt', '/api/v1/stt', '/api/audio'])
    // The mount writes the same paths out (the tests that read server.ts's mounts read literals).
    expect(lines[guard]).toContain(`app.use([${STT_TEST_RUN_GUARDED.map((g) => `'${g}'`).join(', ')}], `)
  })

  it('every router of the speech API is mounted under a guarded path, and so is every write of a frozen one', () => {
    for (const { l } of mounts) {
      const mount = /app\.use\('([^']*)'/.exec(l)?.[1]
      expect(mount, l).toBeTruthy()
      // The frozen API's routers are mounted at /api/v1: each of their writes names its own path, checked below.
      if (mount !== '/api/v1') expect(guarded(mount!), l).toBe(true)
    }
    for (const file of ['stt-v1.ts', 'voice-archive-v1.ts']) {
      const src = fs.readFileSync(path.join(root, 'src/web/routes', file), 'utf8')
      // A path in quotes or in a template (`/stt/recordings/:id/${suffix}`).
      const paths = [...src.matchAll(/Router\.(?:post|put|patch|delete)\(\s*['`]([^'`]+)['`]/g)].map((m) => m[1])
      expect(paths.length, file).toBeGreaterThan(1)
      for (const p of paths) expect(guarded(`/api/v1${p}`), `${file} ${p}`).toBe(true)
    }
  })

  it('a file of speech routes that is not mounted through one of these routers is named here', () => {
    // A new routes file for speech (stt-*.ts) brings a router: it must be one the mounts above know.
    const files = fs.readdirSync(path.join(root, 'src/web/routes')).filter((f) => /^stt[-.]|^voice-archive-v1\.ts$|^audio\.ts$/.test(f)).sort()
    expect(files).toEqual(['audio.ts', 'stt-compare.ts', 'stt-media-hold.ts', 'stt-takes.ts', 'stt-v1.ts', 'stt.ts', 'voice-archive-v1.ts'])
  })
})
