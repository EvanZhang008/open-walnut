/**
 * On the leader, a task of a sync plugin held here because its backend runs on the machine that led
 * before (experiment plugin_backend_on_host): a person's edit is no "plugin not loaded" error and no
 * card. The stamp says where the change goes out from, and the placed backend's poll pushes every
 * task carrying a sync_error (plugins/placed-push.ts). Found by the writes fork (2026-11-29).
 *
 * Real: task-manager's push path, the registry, the loader's question (backend-elsewhere.ts).
 * Mocked: constants (temp home). Fake plugin ids only.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-test-held-plugin-push'))

import { addTask, autoPushIfConfigured, getTask, updateTaskRaw, _resetForTesting } from '../../../src/core/task-manager.js'
import { WALNUT_HOME } from '../../../src/constants.js'
import { registry } from '../../../src/core/integration-registry.js'
import { log } from '../../../src/logging/index.js'
import { setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'

const HELD = 'acme-tracker'

async function seed(): Promise<string> {
  const { task } = await addTask({ title: 'an edit made on the leader', project: 'marina-held', source: HELD, _skipPluginOps: true })
  await updateTaskRaw(task.id, { ext: { remoteId: 'r-1' } })
  return task.id
}

describe('a push of a plugin held on the leader', () => {
  beforeEach(async () => {
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
    _resetForTesting()
    registry.beginLoading()
    registry.endLoading()
  })
  afterEach(async () => {
    setPluginBackendAnswers(null)
    vi.restoreAllMocks()
    await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  })

  it('is no error and no card: the stamp says it goes out from where the plugin runs, for that poll to push', async () => {
    setPluginBackendAnswers({ elsewhere: (id) => (id === HELD ? 'Its backend runs on oldmac, the machine that led before the switch.' : null), heldOn: () => 'oldmac' })
    const id = await seed()
    const errors = vi.spyOn(log.task, 'error')
    const result = await autoPushIfConfigured(await getTask(id))
    expect(result).toMatchObject({ success: false, deferred: true })
    expect(errors.mock.calls.filter(([msg]) => msg === 'sync skipped: plugin not loaded')).toHaveLength(0)
    expect((await getTask(id)).sync_error).toMatch(/does not run on this machine now \(Its backend runs on oldmac.*\); this change goes out from where it runs/)
  })

  it('a plugin that is simply not loaded is still the error it was', async () => {
    const id = await seed()
    const errors = vi.spyOn(log.task, 'error')
    await autoPushIfConfigured(await getTask(id))
    expect(errors.mock.calls.filter(([msg]) => msg === 'sync skipped: plugin not loaded')).toHaveLength(1)
    expect((await getTask(id)).sync_error).toBe(`Plugin "${HELD}" not loaded — task not synced`)
  })
})
