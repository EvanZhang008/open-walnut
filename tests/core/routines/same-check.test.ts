/**
 * trigger_create warns when an armed trigger of the same task already runs the same check on the
 * same host (src/core/routines/same-check.ts).
 *
 * 2026-12-07, the org reflection: a session told that nothing would wake it read its armed watch as
 * gone (its last check said `"idle": true`) and armed a second trigger with the same script a minute
 * later; both would fire together.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants())
vi.mock('../../../src/providers/daemon-connection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/providers/daemon-connection.js')>()),
  pushTriggersToHost: () => {},
}))

import { WALNUT_HOME } from '../../../src/constants.js'
import { CronService } from '../../../src/core/cron/service.js'
import type { CronJob, CronJobCreate } from '../../../src/core/cron/types.js'
import { setCronService } from '../../../src/web/routes/cron.js'
import { sameCheckNow, sameCheckTriggers, sameCheckWarning } from '../../../src/core/routines/same-check.js'
import { getOp } from '../../../src/ops/index.js'

const ROOT = path.resolve(import.meta.dirname, '..', '..', '..')
const TASK = 'task-dup'
const RUN = 'bash /home/u/tasks/t/triggers/deploy/check.sh'
const quietLog = () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() }) as any

function trigger(over: Partial<CronJobCreate> & { run?: string; host?: string } = {}): CronJobCreate {
  const { run, host, ...rest } = over
  return {
    name: 'Deploy watch', enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 600_000 },
    executor: { type: 'session', config: { target: TASK, prompt: 'Check the deploy' } },
    check: { run: run ?? RUN, host: host ?? 'clouddev' },
    ...rest,
  } as CronJobCreate
}

let service: CronService
beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  service = new CronService({
    log: quietLog(), storePath: path.join(WALNUT_HOME, 'cron-jobs.json'), cronEnabled: false,
    broadcastCronNotification: vi.fn(), runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(),
  } as any)
  setCronService(service)
})
afterEach(() => { setCronService(null) })

describe('an armed copy of the check is found', () => {
  it('the 12-07 case: the same script for the same task on the same host', async () => {
    const old = await service.add(trigger())
    expect(await sameCheckNow({ run: RUN, host: 'clouddev', cwd: '', target: TASK })).toEqual([{ id: old.id, name: old.name }])
  })

  it('not a paused one, another task\'s, another host\'s or another script', async () => {
    await service.add(trigger({ enabled: false }))
    await service.add(trigger({ executor: { type: 'session', config: { target: 'other-task', prompt: 'p' } } } as Partial<CronJobCreate>))
    await service.add(trigger({ host: '__local__' }))
    await service.add(trigger({ run: 'bash /home/u/tasks/t/triggers/ci/check.sh' }))
    // A relative script run from another directory, and a main-agent routine naming the task, are not its copies.
    await service.add(trigger({ check: { run: RUN, host: 'clouddev', cwd: '/home/u/other-worktree' } } as Partial<CronJobCreate>))
    await service.add(trigger({ executor: { type: 'main-agent', config: { target: TASK, prompt: 'p' } } } as Partial<CronJobCreate>))
    expect(await sameCheckNow({ run: RUN, host: 'clouddev', cwd: '', target: TASK })).toEqual([])
  })

  it('a check with no host is this machine\'s; spaces around the run line do not hide it', () => {
    const jobs = [{ id: 'a', name: 'n', enabled: true, check: { run: ` ${RUN} ` }, executor: { type: 'session', config: { target: TASK } } }] as unknown as CronJob[]
    expect(sameCheckTriggers(jobs, { run: RUN, host: '__local__', cwd: '', target: TASK }).map((j) => j.id)).toEqual(['a'])
    expect(sameCheckTriggers(jobs, { run: RUN, host: 'clouddev', cwd: '', target: TASK })).toEqual([])
  })
})

describe('trigger_create says so', () => {
  it('its outcome carries the warning naming the armed copy', () => {
    const op = getOp('trigger_create') as unknown as { mapResult: (x: { body: unknown; args: unknown }) => { outcome?: string } }
    const body = { job: { id: 'new-1', name: 'Deploy watch', schedule: { everyMs: 600_000 } }, host: 'clouddev', wait: { parked: false, reason: 'wait_false' }, sameCheck: [{ id: 'old-1', name: 'Deploy watch' }] }
    const out = op.mapResult({ body, args: { run: RUN } })
    expect(out.outcome).toContain('WARNING: Trigger old-1 ("Deploy watch") of the same task already runs this same check on clouddev')
    expect(out.outcome).toMatch(/trigger_delete the copy you do not want/)
    const none = op.mapResult({ body: { ...body, sameCheck: undefined }, args: { run: RUN } })
    expect(none.outcome).not.toMatch(/same check/)
    expect(sameCheckWarning([], 'clouddev')).toBe('')
  })

  it('the create reads the store before it writes, and returns what it found', () => {
    const api = fs.readFileSync(path.join(ROOT, 'src/core/routines/trigger-api.ts'), 'utf8')
    const read = api.indexOf('await sameCheckNow({ run, host, cwd, target: resolved.target })')
    expect(read).toBeGreaterThan(0)
    expect(read).toBeLessThan(api.indexOf('const created = await createRoutine({'))
    expect(api).toMatch(/return \{ job: created\.job, host, nextCheckAt: null, wait, timeLimit, \.\.\.\(sameCheck\.length \? \{ sameCheck \} : \{\}\)[^\n]* \}/)
  })
})
