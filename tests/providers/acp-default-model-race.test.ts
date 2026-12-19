/**
 * A cold-loaded ACP session nobody picked a model for moves to the engine's default model
 * (acp-session.ts followEngineDefaultModel). It judged "nobody picked" on a read of the row before
 * a catalog probe of up to a few seconds, and then wrote the default as the record's model: a
 * model set on the record while the probe ran (acpConfig.model, by a writer other than this
 * object: a person's pick through this object waits for establish, which runs the move) was
 * followed by the default anyway. A pick seen before the move now keeps the engine off the default,
 * and the record write judges acpConfig.model in its own section; either way the engine is put on
 * the pick, so the engine and the record agree.
 *
 * Real: the tracker and its SQLite store, AcpSession.followEngineDefaultModel. Faked: the catalog
 * probe and the daemon connection (each can write the pick while it runs).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-acp-default-model-race'))

const probe = vi.hoisted(() => ({ during: null as null | (() => Promise<void>) }))
vi.mock('../../src/providers/engine-model-probe.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getEngineModelCatalog: async () => {
    await probe.during?.()
    return { currentModelId: 'engine-default' }
  },
}))

import { WALNUT_HOME } from '../../src/constants.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord, _resetSessionTrackerForTesting } from '../../src/core/session-tracker.js'
import { closeDb } from '../../src/core/session-db.js'
import { AcpSession } from '../../src/providers/acp-session.js'

const SID = '7c000000-0000-4000-8000-0000000000c1'

interface Internals {
  _providerSessionId: string
  _models: { currentModelId?: string; availableModels: unknown[] }
  _configOptions: Array<{ id: string; options: Array<{ value: string }> }>
  followEngineDefaultModel(conn: unknown): Promise<void>
}

function loaded(): { session: AcpSession } {
  const session = new AcpSession({ taskId: '', project: '', cwd: '/tmp', mode: 'default', engine: 'opencode', runtimeId: 'acp-default-model-race' } as never)
  const inner = session as unknown as Internals
  inner._providerSessionId = SID
  inner._models = { currentModelId: 'old-model', availableModels: [] }
  inner._configOptions = [{ id: 'model', options: [{ value: 'old-model' }, { value: 'engine-default' }, { value: 'picked-model' }] }]
  return { session }
}

beforeEach(async () => {
  probe.during = null
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await createSessionRecord(SID, '', 'proj', '/tmp', { engine: 'opencode', initialProcessStatus: 'idle' } as never)
  await updateSessionRecord(SID, { acpModel: 'old-model' } as never)
})

afterEach(async () => {
  closeDb()
  _resetSessionTrackerForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a cold load that follows the engine default model', () => {
  /** A daemon whose engine takes each model it is sent (but `refuse`); `during` runs while the default's move is out. */
  const conn = (sends: Array<{ value?: string }>, during?: () => Promise<void>, refuse?: string) => ({
    send: async (_command: string, args: { value?: string }) => {
      sends.push(args)
      if (args.value === 'engine-default') await during?.()
      if (args.value === refuse) return { ok: false, error: 'the engine refused the model' }
      return { ok: true, result: { models: { currentModelId: args.value, availableModels: [] } } }
    },
  })
  const engineModel = (session: AcpSession) => (session as unknown as Internals)._models.currentModelId

  it('a model set for the session while the probe ran: the engine takes the pick, never the default', async () => {
    const { session } = loaded()
    const sends: Array<{ value?: string }> = []
    probe.during = async () => { await updateSessionRecord(SID, { acpConfig: { model: 'picked-model' } } as never) }
    await (session as unknown as Internals).followEngineDefaultModel(conn(sends))
    expect(sends.map((s) => s.value)).toEqual(['picked-model'])
    const row = await getSessionByClaudeId(SID)
    expect(row?.acpConfig).toEqual({ model: 'picked-model' })
    expect(row?.acpModel).toBe('picked-model')
    expect(engineModel(session)).toBe(row?.acpModel)
  })

  it('a model set for the session while the engine moved: the engine is put back on the pick', async () => {
    const { session } = loaded()
    const sends: Array<{ value?: string }> = []
    await (session as unknown as Internals).followEngineDefaultModel(conn(sends, async () => {
      await updateSessionRecord(SID, { acpConfig: { model: 'picked-model' } } as never)
    }))
    expect(sends.map((s) => s.value)).toEqual(['engine-default', 'picked-model'])
    const row = await getSessionByClaudeId(SID)
    expect(row?.acpModel).toBe('picked-model')
    expect(engineModel(session)).toBe(row?.acpModel)
  })

  it('a pick the engine refuses after the move: the record names the model the engine is on', async () => {
    const { session } = loaded()
    const sends: Array<{ value?: string }> = []
    await (session as unknown as Internals).followEngineDefaultModel(conn(sends, async () => {
      await updateSessionRecord(SID, { acpConfig: { model: 'picked-model' } } as never)
    }, 'picked-model'))
    expect(sends.map((s) => s.value)).toEqual(['engine-default', 'picked-model'])
    const row = await getSessionByClaudeId(SID)
    expect(engineModel(session)).toBe('engine-default')
    expect(row?.acpModel).toBe(engineModel(session))
    // The pick stays chosen, replayed again at the next load.
    expect(row?.acpConfig).toEqual({ model: 'picked-model' })
  })

  it('moves the record to the engine default when nobody picked one', async () => {
    const { session } = loaded()
    const sends: Array<{ value?: string }> = []
    await (session as unknown as Internals).followEngineDefaultModel(conn(sends))
    expect(sends.map((s) => s.value)).toEqual(['engine-default'])
    expect((await getSessionByClaudeId(SID))?.acpModel).toBe('engine-default')
    expect(engineModel(session)).toBe('engine-default')
  })
})
