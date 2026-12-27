/**
 * The watches a task's status names keep their places while their checks run. The routine list comes
 * with the next to run first, so on 2026-12-27 a task with two triggers got a status whose lines only
 * changed places each time one of them ran its check: a row written and sent to every screen for nothing.
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants())

import { WALNUT_HOME } from '../../src/constants.js'
import { CronService } from '../../src/core/cron/index.js'
import type { CronJob } from '../../src/core/cron/types.js'
import { setCronService } from '../../src/web/routes/cron.js'
import { _sweepFactSourcesForTesting, armedTriggersByTask } from '../../src/core/user-status-sync.js'
import { deriveUserStatus } from '../../src/core/user-status.js'
import { taskLines } from '../../src/core/task-lines.js'

const TASK = 'task-with-watches'
const MIN = 60_000
let service: CronService

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), trace: vi.fn(), fatal: vi.fn(), child: vi.fn().mockReturnThis() }
  service = new CronService({
    log, storePath: path.join(WALNUT_HOME, 'cron-jobs.json'), cronEnabled: false, broadcastCronNotification: vi.fn(),
    runMainAgentWithPrompt: vi.fn(), runIsolatedAgentJob: vi.fn(), runExecutor: vi.fn(), onEvent: () => {},
  } as never)
  setCronService(service)
})
afterEach(() => { setCronService(null) })

it('a status reads the same whichever of its triggers runs next', async () => {
  for (const name of ['Pull request comments', 'Deploy queue', 'Release notes']) {
    await service.add({
      name, enabled: true, wakeMode: 'now', schedule: { kind: 'every', everyMs: 2 * MIN },
      executor: { type: 'session', config: { target: TASK, prompt: 'Look' } }, check: { run: 'true' },
    } as never)
  }
  const jobs = await service.listKept({ includeDisabled: true }) as CronJob[]
  expect(jobs).toHaveLength(3)
  const readWith = async (order: number[]) => {
    vi.spyOn(service, 'listKept').mockResolvedValue(order.map((i) => jobs[i]!))
    _sweepFactSourcesForTesting()
    const names = (await armedTriggersByTask()).get(TASK)!.map((t) => t.name)
    expect(names).toHaveLength(3)
    const input = { phase: 'IN_PROGRESS', hasSession: true, processStatus: 'idle', triggers: names } as never
    const status = deriveUserStatus(input, 0)
    return JSON.stringify([status, taskLines(input, status, 0)])
  }
  const first = await readWith([0, 1, 2])
  for (const order of [[1, 2, 0], [2, 0, 1], [2, 1, 0]]) expect(await readWith(order)).toBe(first)
})
