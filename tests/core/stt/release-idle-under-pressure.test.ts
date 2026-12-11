/**
 * Under machine memory pressure an idle dictation model gives its memory back, and the boot
 * prewarm does not load one (src/core/stt/index.ts releaseIdleSttEngines, src/web/server.ts).
 *
 * 2026-12-10 on the Mac: memory pressure read warn for 35 minutes (22:44 to 23:20Z) while the boot
 * prewarm's Qwen speech model (2.5 GB, held for a configured 30-minute idle life) sat unused, almost
 * all of it in the compressor. The next recording warms it again (POST /api/stt/warmup).
 *
 * The class: every speech engine with a shutdown() holds a model process, so each one answers
 * releaseIfIdle (an engine whose daemon unloads its own model answers false).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const daemon = vi.hoisted(() => ({
  port: null as number | null,
  starting: false,
  loading: false,
  retire: vi.fn(),
  ensure: vi.fn(async () => 7893),
}))
vi.mock('../../../src/core/stt/python-daemon.js', () => ({ createPythonDaemon: () => daemon }))

import { createMlxEngine } from '../../../src/core/stt/engine-mlx.js'
import { STT_PRESSURE_IDLE_MS } from '../../../src/core/stt/index.js'

const DIR = join(__dirname, '../../../src/core/stt')

beforeEach(() => {
  daemon.port = null
  daemon.starting = false
  daemon.retire.mockReset()
  vi.useRealTimers()
})

describe('the mlx engine under memory pressure', () => {
  it('lets an idle daemon go, and keeps one used within the idle time', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const engine = createMlxEngine({ pythonPath: '/nonexistent/python' })
    daemon.port = 7893
    // Just created (or just used): not idle yet.
    expect(engine.releaseIfIdle!(STT_PRESSURE_IDLE_MS)).toBe(false)
    expect(daemon.retire).not.toHaveBeenCalled()
    vi.setSystemTime(Date.now() + STT_PRESSURE_IDLE_MS + 1)
    expect(engine.releaseIfIdle!(STT_PRESSURE_IDLE_MS)).toBe(true)
    expect(daemon.retire).toHaveBeenCalledTimes(1)
  })

  it('a warmup counts as a use', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const engine = createMlxEngine({ pythonPath: '/nonexistent/python' })
    daemon.port = 7893
    vi.setSystemTime(Date.now() + STT_PRESSURE_IDLE_MS + 1)
    await engine.warmup!()
    expect(engine.releaseIfIdle!(STT_PRESSURE_IDLE_MS)).toBe(false)
  })

  it('no daemon, or one still starting: nothing to let go', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const engine = createMlxEngine({ pythonPath: '/nonexistent/python' })
    vi.setSystemTime(Date.now() + STT_PRESSURE_IDLE_MS + 1)
    expect(engine.releaseIfIdle!(STT_PRESSURE_IDLE_MS)).toBe(false)
    daemon.port = 7893
    daemon.starting = true
    expect(engine.releaseIfIdle!(STT_PRESSURE_IDLE_MS)).toBe(false)
    expect(daemon.retire).not.toHaveBeenCalled()
  })

  it('the idle time is at most the speech servers\' own 10-minute idle exit', () => {
    expect(STT_PRESSURE_IDLE_MS).toBeLessThanOrEqual(10 * 60_000)
  })
})

describe('ratchet: every speech engine with a shutdown() answers releaseIfIdle', () => {
  it('each engine file', () => {
    const engines = readdirSync(DIR).filter((f) => /^engine-.*\.ts$/.test(f))
    const holding = engines.filter((f) => /\bshutdown\s*(\(|:)/.test(readFileSync(join(DIR, f), 'utf8')))
    expect(holding.length).toBeGreaterThan(0)
    expect(holding.filter((f) => !/\breleaseIfIdle\s*(\(|:)/.test(readFileSync(join(DIR, f), 'utf8')))).toEqual([])
  })
})

describe('ratchet: the server sheds dictation models under memory pressure', () => {
  const src = readFileSync(join(__dirname, '../../../src/web/server.ts'), 'utf8')

  it('the pressure monitor starts the dictation release', () => {
    expect(src).toMatch(/startSttPressureRelease\(mp\.onMemoryPressureChange\)/)
  })

  it('the boot prewarm does not load a model while memory is shedding', () => {
    const at = src.indexOf('await prewarmAtBoot({')
    expect(at).toBeGreaterThan(-1)
    const body = src.slice(at, at + 1000)
    expect(body.indexOf('memoryPressureShedding()')).toBeGreaterThan(-1)
    // After the boot's first readings, not before them.
    expect(body.indexOf('MEMORY_PRESSURE_FIRST_READINGS_MS)')).toBeGreaterThan(-1)
    expect(body.indexOf('MEMORY_PRESSURE_FIRST_READINGS_MS)')).toBeLessThan(body.indexOf('memoryPressureShedding()'))
    expect(body.indexOf('memoryPressureShedding()')).toBeLessThan(body.indexOf('await prewarmSttEngines(config)'))
  })
})

describe('while the machine sheds, an idle model is looked for every minute', () => {
  it('releases at the start, again each minute while shedding, and stops when it clears', async () => {
    const { startSttPressureRelease, STT_PRESSURE_RECHECK_MS } = await import('../../../src/core/stt/pressure-release.js')
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    let listener: ((shedding: boolean) => void) | null = null
    const unsubscribed = vi.fn()
    const release = vi.fn(() => 0)
    const stop = startSttPressureRelease((fn) => { listener = fn; return unsubscribed }, release)
    expect(release).not.toHaveBeenCalled()
    listener!(true)
    expect(release).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenLastCalledWith(STT_PRESSURE_IDLE_MS)
    // A model used three minutes before the pressure began goes once it has sat idle long enough.
    vi.advanceTimersByTime(STT_PRESSURE_RECHECK_MS * 3)
    expect(release).toHaveBeenCalledTimes(4)
    listener!(false)
    vi.advanceTimersByTime(STT_PRESSURE_RECHECK_MS * 3)
    expect(release).toHaveBeenCalledTimes(4)
    listener!(true)
    expect(release).toHaveBeenCalledTimes(5)
    stop()
    vi.advanceTimersByTime(STT_PRESSURE_RECHECK_MS * 3)
    expect(release).toHaveBeenCalledTimes(5)
    expect(unsubscribed).toHaveBeenCalledTimes(1)
  })
})

describe('the whisper-server engine marks a warmup as a use', () => {
  it('its warmup and transcribe set the last use before reaching the daemon', () => {
    const src = readFileSync(join(DIR, 'engine-whisper-server.ts'), 'utf8')
    const warm = src.slice(src.indexOf('async warmup() {'), src.indexOf('async warmup() {') + 300)
    expect(warm.indexOf('lastUsedAt = Date.now()')).toBeGreaterThan(-1)
    expect(warm.indexOf('lastUsedAt = Date.now()')).toBeLessThan(warm.indexOf('ensureServerRunning()'))
    const tr = src.slice(src.indexOf('async transcribe(req'), src.indexOf('async transcribe(req') + 400)
    expect(tr.indexOf('inFlight++')).toBeLessThan(tr.indexOf('transcribeOnce('))
  })
})
