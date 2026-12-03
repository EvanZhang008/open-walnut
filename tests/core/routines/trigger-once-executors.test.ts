/**
 * Every executor delivers a trigger fire once by its message id with the leader switch's automatic takeover on
 * (ExecutorRunContext.onceById), so a fire another machine began and left no result for is delivered again here and
 * never runs twice when that machine's run reached the data this server started from:
 *  - claude-code and walnut-agent hand the starter the fire's message id: it launches under the fire's own session ids
 *    (routine-run-ids.ts triggerRunSessionIds), whose records, written before the spawn, tell a later delivery that it
 *    ran (run-start.ts, tested in run-start.test.ts);
 *  - main-agent goes into the Main task's queue by the id, both wake modes (the queue takes the id once);
 *  - with the takeover off, nothing changes.
 */
import { describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-trigger-once-executors'))
vi.mock('../../../src/core/config-manager.js', () => ({ getConfig: async () => ({ hosts: {} }) }))

import { createClaudeCodeExecutor } from '../../../src/core/routines/executors/claude-code.js'
import { createMainAgentExecutor } from '../../../src/core/routines/executors/main-agent.js'
import { createWalnutAgentExecutor } from '../../../src/core/routines/executors/walnut-agent.js'
import { triggerRunSessionId, triggerRunSessionIds } from '../../../src/core/routines/routine-run-ids.js'
import { OnceRefusedError } from '../../../src/core/routines/run-start.js'
import type { CronJob } from '../../../src/core/cron/types.js'

const ID = 'qm-trigger-f00112233445566778899'
const job = (over: Partial<CronJob> = {}) => ({ id: 'job-1', name: 'Watch', wakeMode: 'now', state: {}, ...over }) as CronJob

describe('the fire\'s own session id', () => {
  it('is a UUID, the same on every machine for the same message id, and another for another id', () => {
    const a = triggerRunSessionId(ID)
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(triggerRunSessionId(ID)).toBe(a)
    expect(triggerRunSessionId('qm-trigger-fffffffffffffffffffff')).not.toBe(a)
    // The next ids of the same fire, for a run that never started under the first.
    const ids = triggerRunSessionIds(ID)
    expect(ids[0]).toBe(a)
    expect(new Set(ids).size).toBe(ids.length)
  })
})

describe('claude-code: the launch goes by the fire\'s message id (its own session ids)', () => {
  const capture = () => {
    const inputs: Array<{ onceKey?: string }> = []
    const starter = async () => ({ start: async (input: { onceKey?: string }) => { inputs.push(input); return { task: { id: 't1' }, confirmed: true } } }) as never
    return { inputs, def: createClaudeCodeExecutor({ starter }) }
  }
  const config = { instructions: 'Write the report.', cwd: '/tmp' }

  it('with the takeover on', async () => {
    const { inputs, def } = capture()
    await def.run(job(), { type: 'claude-code', config } as never, 'Write the report.', { messageId: ID, onceById: true })
    expect(inputs[0].onceKey).toBe(ID)
  })

  it('a run the starter found already (its session is here) is said to have run, not started again', async () => {
    const starter = async () => ({ start: async () => ({ task: { id: 't1' }, confirmed: true, sessionId: triggerRunSessionId(ID), ranAlready: true }) }) as never
    const r = await createClaudeCodeExecutor({ starter }).run(job(), { type: 'claude-code', config } as never, 'Write the report.', { messageId: ID, onceById: true })
    expect(r).toMatchObject({ status: 'ok', ranAlready: true })
    expect(r.summary).toMatch(/ran already/)
  })

  it('a run the starter found begun and still starting is said to be followed', async () => {
    const starter = async () => ({ start: async () => ({ task: { id: 't1' }, confirmed: false, followed: true }) }) as never
    const r = await createClaudeCodeExecutor({ starter }).run(job(), { type: 'claude-code', config } as never, 'Write the report.', { messageId: ID, onceById: true })
    expect(r).toMatchObject({ status: 'ok', followed: true })
    expect(r.summary).toMatch(/followed here/)
  })

  it('a run the starter refuses to launch again (run-start.ts OnceRefusedError) is a final error, never retried', async () => {
    const starter = async () => ({ start: async () => { throw new OnceRefusedError('not launched again') } }) as never
    const r = await createClaudeCodeExecutor({ starter }).run(job(), { type: 'claude-code', config } as never, 'Write the report.', { messageId: ID, onceById: true })
    expect(r).toMatchObject({ status: 'error', error: 'not launched again' })
    expect(r.retryable).toBeUndefined()
  })

  it('with the takeover off: no id', async () => {
    const { inputs, def } = capture()
    await def.run(job(), { type: 'claude-code', config } as never, 'Write the report.', { messageId: ID })
    expect(inputs[0].onceKey).toBeUndefined()
  })
})

describe('walnut-agent: the isolated run goes by the fire\'s message id (its own session ids)', () => {
  it('with the takeover on, and none with it off', async () => {
    const seen: Array<{ onceKey?: string }> = []
    const def = createWalnutAgentExecutor({ runIsolatedAgentJob: async (p) => { seen.push(p); return { status: 'ok' } } })
    await def.run(job(), { type: 'walnut-agent', config: { instructions: 'x' } } as never, 'x', { messageId: ID, onceById: true })
    await def.run(job(), { type: 'walnut-agent', config: { instructions: 'x' } } as never, 'x', { messageId: ID })
    expect(seen.map((p) => p.onceKey)).toEqual([ID, undefined])
  })
})

describe('main-agent: into the Main task\'s queue by the id, in both wake modes', () => {
  const deps = () => ({
    broadcastCronNotification: vi.fn(async () => {}),
    runMainAgentWithPrompt: vi.fn(async () => undefined),
    queueCronNotificationForAgent: vi.fn(),
  })

  it('a fire for the agent\'s next cycle goes by the id once with the takeover on, in doubt too: never set aside', async () => {
    for (const inDoubt of [false, true]) {
      const d = deps()
      const r = await createMainAgentExecutor(d).run(job({ wakeMode: 'next-cycle' }), { type: 'main-agent', config: {} } as never, 'news', { messageId: ID, onceById: true, ...(inDoubt ? { inDoubt: true as const } : {}) })
      expect(r.status).toBe('ok')
      expect(r.setAside).toBeUndefined()
      expect(d.queueCronNotificationForAgent).not.toHaveBeenCalled()
      expect(d.runMainAgentWithPrompt).toHaveBeenCalledWith('news', 'Watch', expect.anything(), expect.objectContaining({ messageId: ID, onceById: true }))
    }
  })

  it('with the takeover off a next-cycle fire is queued for the agent as before', async () => {
    const d = deps()
    await createMainAgentExecutor(d).run(job({ wakeMode: 'next-cycle' }), { type: 'main-agent', config: {} } as never, 'news', { messageId: ID })
    expect(d.queueCronNotificationForAgent).toHaveBeenCalledWith('news', 'Watch')
    expect(d.runMainAgentWithPrompt).not.toHaveBeenCalled()
    expect(d.broadcastCronNotification).toHaveBeenCalled()
  })
})
