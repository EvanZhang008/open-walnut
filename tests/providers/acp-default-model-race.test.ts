/**
 * A cold-loaded ACP session nobody picked a model for moves to the engine's default model
 * (acp-session.ts followEngineDefaultModel). It judged "nobody picked" on a read of the row before
 * a catalog probe of up to a few seconds, and then wrote the default as the record's model: a
 * model set on the record while the probe ran (acpConfig.model, by a writer other than this
 * object: a person's pick through this object waits for establish, which runs the move) was
 * followed by the default anyway. The record write now judges acpConfig.model in its own section.
 *
 * Real: the tracker and its SQLite store, AcpSession.followEngineDefaultModel. Faked: the catalog
 * probe (it writes the pick while it runs) and the daemon connection.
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

function loaded(): { session: AcpSession; sends: unknown[][] } {
  const session = new AcpSession({ taskId: '', project: '', cwd: '/tmp', mode: 'default', engine: 'opencode', runtimeId: 'acp-default-model-race' } as never)
  const inner = session as unknown as Internals
  inner._providerSessionId = SID
  inner._models = { currentModelId: 'old-model', availableModels: [] }
  inner._configOptions = [{ id: 'model', options: [{ value: 'old-model' }, { value: 'engine-default' }] }]
  return { session, sends: [] }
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
  const conn = (sends: unknown[][]) => ({
    send: async (...args: unknown[]) => { sends.push(args); return { ok: true, result: { models: { currentModelId: 'engine-default', availableModels: [] } } } },
  })

  it('keeps the record on a model set for the session while the probe ran', async () => {
    const { session, sends } = loaded()
    probe.during = async () => { await updateSessionRecord(SID, { acpConfig: { model: 'picked-model' } } as never) }
    await (session as unknown as Internals).followEngineDefaultModel(conn(sends))
    // The probe answered and the engine was moved (this test is about the record, not the wait).
    expect(sends).toHaveLength(1)
    const row = await getSessionByClaudeId(SID)
    expect(row?.acpConfig).toEqual({ model: 'picked-model' })
    expect(row?.acpModel).toBe('old-model')
  })

  it('moves the record to the engine default when nobody picked one', async () => {
    const { session, sends } = loaded()
    await (session as unknown as Internals).followEngineDefaultModel(conn(sends))
    expect(sends).toHaveLength(1)
    expect((await getSessionByClaudeId(SID))?.acpModel).toBe('engine-default')
  })
})
