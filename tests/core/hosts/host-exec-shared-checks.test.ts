/**
 * The trigger checks of every task with a pod run on one machine under one account (src/core/pods/checks.ts),
 * so a check there could make a call in another task's name. What the user refused to one of those tasks is
 * then refused to all of them there (src/core/hosts/host-exec-grant.ts), and nowhere else.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-shared-checks'))
vi.mock('../../../src/core/config-manager.js', async (orig) => ({
  ...(await orig<object>()),
  getConfig: async () => ({ hosts: { 'checks-box': { pod: { backend: 'checks', controller: true } }, 'pod-b': { pod: { backend: 'c1', task: 'b' } }, box: { hostname: 'box.example.test' } }, pods: { checks_host: 'checks-box' } }),
}))
const withPod = new Set(['a', 'b'])
vi.mock('../../../src/core/task-manager.js', async (orig) => ({ ...(await orig<object>()), getTask: async (id: string) => ({ id, title: id, ...(withPod.has(id) ? { pod: { name: `pod-${id}`, state: 'asleep' } } : id === 'done' ? { pod: { name: 'pod-done', state: 'closed' } } : {}) }) }))

let jobs: unknown[] = []
vi.mock('../../../src/web/routes/cron.js', () => ({ getCronService: () => ({ listKept: async () => jobs }) }))

import * as grants from '../../../src/core/hosts/exec-grants.js'
import { grantFor, mayTendRuns, pinnedGrant } from '../../../src/core/hosts/host-exec-grant.js'

const on = (host: string) => ({ sid: 's', taskId: 'b', taskTitle: 'b', host })
let dir: string
beforeEach(() => { jobs = []; dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-checks-')); grants.setExecGrantsFileForTest(path.join(dir, 'exec-grants.json')) })
afterEach(() => { grants.setExecGrantsFileForTest(null); fs.rmSync(dir, { recursive: true, force: true }) })
const refuse = async (task: string) => { await grants.revokeGrant((await grants.grant(task, 'box', 'letter')).id) }

describe('a host the user refused to one task with a pod', () => {
  it('is refused to another task\'s check on the shared machine, by its own grant or a named one, and not to its session', async () => {
    const mine = await grants.grant('b', 'box', 'letter')
    expect(await grantFor(on('checks-box'), 'box', 'uptime')).toBe(mine.id)
    await refuse('a')
    await expect(grantFor(on('checks-box'), 'box', 'uptime')).rejects.toMatchObject({ code: 'exec_grant_denied' })
    await expect(grantFor(on('checks-box'), 'box', null)).rejects.toMatchObject({ code: 'exec_grant_denied' })
    await expect(pinnedGrant(on('checks-box'), 'box', mine.id)).rejects.toMatchObject({ code: 'exec_grant_denied' })
    await expect(mayTendRuns(on('checks-box'), 'box')).rejects.toMatchObject({ code: 'exec_grant_denied' })
    expect(await grantFor(on('pod-b'), 'box', 'uptime')).toBe(mine.id)
    // Allowed again: nothing stands in the way.
    await grants.grant('a', 'box', 'letter')
    expect(await grantFor(on('checks-box'), 'box', 'uptime')).toBe(mine.id)
  })

  it('refused to a task with no script there, it changes nothing: one with no pod or a pod that is gone, until a check there acts for it', async () => {
    const mine = await grants.grant('b', 'box', 'letter')
    await refuse('lead'); await refuse('done')
    expect(await grantFor(on('checks-box'), 'box', 'uptime')).toBe(mine.id)
    jobs = [{ enabled: true, check: { run: 'x', host: 'checks-box' }, checkActsFor: 'lead' }]
    await expect(grantFor(on('checks-box'), 'box', 'uptime')).rejects.toMatchObject({ code: 'exec_grant_denied' })
  })
})
