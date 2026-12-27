/**
 * GET /api/v1/sessions/launch-mode: the mode the phone's draft shows is the one its start runs in.
 * Every case asks the route, then makes the same start (POST /api/v1/sessions) and compares the two:
 * the engine, the host, the folder and the model the settings were read for are the started ones.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  isDaemonConnected: () => false,
  getDaemonDisconnectedSince: () => null,
  clearDaemonFailureCache: () => {},
  getDaemonConnection: async () => ({ send: async () => ({ ok: true }) }),
  getDaemonConnectState: (host: string) => ({ host, connected: false, phase: 'idle', phaseElapsedMs: 0, connectElapsedMs: 0 }),
  cancelReconnectBackoff: () => false,
}))
vi.mock('../../../src/providers/claude-code-session.js', () => ({ sessionRunner: null }))
vi.mock('../../../src/core/ssh-config-scanner.js', () => ({ scanSshConfig: async () => new Map() }))
vi.mock('../../../src/core/sessions/folder-gone.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/sessions/folder-gone.js')>()),
  missingStartFolder: async () => null,
}))
// Which engines a computer has: devbox has said it runs Codex once it was asked, cloudbox has not it.
const asked = vi.hoisted(() => new Set<string>())
const silent = vi.hoisted(() => new Set<string>())
vi.mock('../../../src/core/agents/host-engines.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/agents/host-engines.js')>()),
  hostEnginesFresh: (host: string) => asked.has(host),
  hostEnginesAvailability: async (host: string) => { if (!silent.has(host)) asked.add(host); return {} },
  cachedHostEngineAvailability: (host: string) => asked.has(host) ? { installed: host === 'devbox', version: null, reason: host === 'devbox' ? null : 'not found' } : undefined,
  hostSaysInstalled: (host: string) => host === 'devbox' && asked.has(host),
}))
// A project's code source, on devbox.
vi.mock('../../../src/core/workspaces/project-source.js', async (orig) => ({
  ...(await orig<typeof import('../../../src/core/workspaces/project-source.js')>()),
  resolveProjectStart: async (project: string, o: { host?: string } = {}) => ({ project, cwd: '/src/app', host: o.host ?? 'devbox', workspace: { auto: true } }),
}))
const localFile = vi.hoisted(() => ({ text: null as string | null, asked: '' }))
vi.mock('../../../src/core/daemon-file-reader.js', () => ({
  DaemonFileReader: class {
    constructor(private host: string) {}
    async readFileBytes(file: string) { localFile.asked = `${this.host}:${file}`; return localFile.text === null ? null : Buffer.from(localFile.text) }
  },
}))
// The engine's own settings, with the place they were read for recorded.
const reads = vi.hoisted(() => [] as Array<{ engine: string; host?: string; cwd?: string; model?: string }>)
const own = vi.hoisted(() => ({ answer: {} as Record<string, unknown> }))
vi.mock('../../../src/providers/engine-launch-mode.js', () => ({
  resolveEngineLaunchMode: async (engine: string, host?: string, cwd?: string, model?: string) => {
    reads.push({ engine, host, cwd, model })
    return own.answer
  },
}))

import express from 'express'
import request from 'supertest'
import { sessionLaunchV1Router } from '../../../src/web/routes/session-launch-v1.js'
import { errorHandler } from '../../../src/web/middleware/error-handler.js'
import { addTask, setProjectMetadata, _resetForTesting as resetTaskManager } from '../../../src/core/task-manager.js'
import { WALNUT_HOME, CONFIG_FILE } from '../../../src/constants.js'
import { bus, EventNames, type BusEvent } from '../../../src/core/event-bus.js'

const app = express().use(express.json()).use('/api/v1', sessionLaunchV1Router).use(errorHandler)
let starts: BusEvent[]

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(path.dirname(CONFIG_FILE), { recursive: true })
  await fs.writeFile(CONFIG_FILE, [
    'hosts:', '  devbox:', '    hostname: devbox.example.com', '  cloudbox:', '    hostname: cloud.example.com',
    '  retired:', '    hostname: old.example.com', '    enabled: false', '',
  ].join('\n'), 'utf-8')
  resetTaskManager()
  bus.clear()
  starts = []
  bus.subscribe('session-runner', (e) => { if (e.name === EventNames.SESSION_START) starts.push(e) })
  reads.length = 0
  asked.clear()
  silent.clear()
  own.answer = { mode: 'auto', source: 'fallback' }
})

afterEach(async () => {
  bus.clear()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const ask = async (fields: Record<string, string>) => request(app).get('/api/v1/sessions/launch-mode').query(fields)
const start = async (fields: Record<string, unknown>) => {
  const res = await request(app).post('/api/v1/sessions').send({ message: 'hi', sessionIdOptional: true, ...fields })
  expect(res.status, JSON.stringify(res.body)).toBe(201)
  return starts.at(-1)!.data as { engine?: string; host?: string; cwd?: string; model?: string; mode?: string }
}

describe('GET /api/v1/sessions/launch-mode', () => {
  it('reads the settings of the engine, host, folder and model the same start runs on', async () => {
    await addTask({ title: 'Seed', project: 'Codexy' })
    await setProjectMetadata('Codexy', { default_engine: 'codex' })
    const cases: Array<{ fields: Record<string, string>; engine: string }> = [
      { fields: { cwd: '/tmp/a' }, engine: 'claude' },
      { fields: { cwd: '/tmp/a', host: 'devbox', model: 'sonnet' }, engine: 'claude' },
      { fields: { cwd: '/tmp/a', project: 'Codexy' }, engine: 'codex' },
      { fields: { cwd: '/tmp/a', project: 'Codexy', host: 'devbox' }, engine: 'codex' },
      { fields: { cwd: '/tmp/a', project: 'Codexy', host: 'cloudbox' }, engine: 'claude' },
      { fields: { cwd: '/tmp/a', project: 'Codexy', model: 'opus', engine: 'claude' }, engine: 'claude' },
      { fields: { walnutAgent: 'true' }, engine: 'claude' },
    ]
    for (const { fields, engine } of cases) {
      const answer = await ask(fields)
      expect(answer.status).toBe(200)
      expect(answer.body, JSON.stringify(fields)).toEqual({ engine, mode: 'auto', source: 'fallback' })
      const read = reads.at(-1)!
      // A restart between the two forgets what each host said: the start asks it again.
      asked.clear()
      const { walnutAgent, ...rest } = fields
      const started = await start({ ...rest, ...(walnutAgent ? { walnutAgent: true } : {}) })
      expect(started.mode, 'a start that names no mode leaves it to the engine').toBeUndefined()
      expect({ engine: read.engine, host: read.host, cwd: read.cwd, model: read.model }, JSON.stringify(fields))
        .toEqual({ engine: started.engine ?? 'claude', host: started.host || undefined, cwd: started.cwd, model: started.model })
    }
  })

  it("a project's default mode is the answer, for a new task in it and for a task of it", async () => {
    const { task } = await addTask({ title: 'Seed', project: 'Careful' })
    await setProjectMetadata('Careful', { default_mode: 'plan' })
    for (const fields of [{ project: 'Careful' }, { taskId: task.id }]) {
      expect((await ask({ cwd: '/tmp/a', ...fields })).body).toEqual({ engine: 'claude', mode: 'plan', source: 'project' })
      expect((await start({ cwd: '/tmp/a', ...fields })).mode).toBe('plan')
    }
    expect(reads).toEqual([])
  })

  it("a start from a project's code source reads that folder, and no mode its git-ignored settings name", async () => {
    own.answer = { mode: 'plan', source: 'settings' }
    localFile.text = null
    const fields = { project: 'Sourced', fromProject: 'true' }
    expect((await ask(fields)).body).toEqual({ engine: 'claude', mode: 'plan', source: 'settings' })
    expect(reads.at(-1)).toMatchObject({ host: 'devbox', cwd: '/src/app' })
    localFile.text = '{"permissions":{"defaultMode":"plan"}}'
    expect((await ask({ ...fields, host: 'cloudbox' })).body).toMatchObject({ degraded: true })
    expect(localFile.asked).toBe('cloudbox:/src/app/.claude/settings.local.json')
  })

  it('a source moved to the primary computer is read there, not on the project\'s own host', async () => {
    await ask({ project: 'Sourced', fromProject: 'true', host: '__local__' })
    expect(reads.at(-1)).toMatchObject({ host: undefined, cwd: '/src/app' })
    await ask({ cwd: '/tmp/a', host: '__local__' })
    expect(reads.at(-1)).toMatchObject({ host: undefined, cwd: '/tmp/a' })
  })

  it("a host that has not said whether it runs the project's engine: no mode is claimed, and Claude Code never starts in its place", async () => {
    await addTask({ title: 'Seed', project: 'Codexy' })
    await setProjectMetadata('Codexy', { default_engine: 'codex' })
    silent.add('devbox')
    const fields = { cwd: '/tmp/a', project: 'Codexy', host: 'devbox' }
    expect((await ask(fields)).body).toMatchObject({ engine: 'codex', degraded: true })
    const refused = await request(app).post('/api/v1/sessions').send({ ...fields, message: 'hi', sessionIdOptional: true })
    expect([refused.status, refused.body.error.code]).toEqual([409, 'conflict'])
    expect(starts).toEqual([])
    expect((await start({ ...fields, engine: 'claude' })).engine ?? 'claude').toBe('claude')
    silent.clear()
    expect((await start(fields)).engine).toBe('codex')
  })

  it("names Walnut's own default model, which the start's session takes", async () => {
    await fs.appendFile(CONFIG_FILE, 'launch_defaults:\n  model: sonnet\n')
    await ask({ cwd: '/tmp/a' })
    expect(reads.at(-1)?.model).toBe('sonnet')
    await ask({ cwd: '/tmp/a', model: 'opus' })
    expect(reads.at(-1)?.model).not.toBe('sonnet')
  })

  it('passes on Codex\'s preset and an unread host, and refuses a host that is gone', async () => {
    own.answer = { mode: 'default', preset: 'read-only', source: 'settings', degraded: true }
    expect((await ask({ cwd: '/tmp/a' })).body).toEqual({ engine: 'claude', mode: 'default', preset: 'read-only', source: 'settings', degraded: true })
    for (const host of ['retired', 'nowhere', 'constructor']) {
      const res = await ask({ host })
      expect([res.status, res.body.error.code]).toEqual([404, 'not_found'])
    }
  })
})
