/**
 * What leaves this computer, or changes there, by a session naming a project needs the user's own
 * words (src/core/sessions/caller-placement.ts), read from fields: the project's row, the service a
 * plugin was set up to own the name with, the service the create names, the task's own source.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-outside-project-consent'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { projectElsewhereRefusal, workerMoveRefusal, type CallerPlacement } from '../../../src/core/sessions/caller-placement.js'
import { addTask, ensureProject } from '../../../src/core/task-manager.js'
import { registry } from '../../../src/core/integration-registry.js'
import { createMockPlugin } from '../plugin-test-utils.js'

const callerOf = (task: { id: string; title: string; project?: string }): CallerPlacement => ({
  kind: 'worker', task: { id: task.id, title: task.title, project: task.project ?? '' }, session: { id: 's-1', host: '', cwd: '/repo' },
})

beforeAll(() => {
  registry.register('acme-tracker', createMockPlugin({ id: 'acme-tracker', claim: { priority: 10, fn: async (p: string) => p.toLowerCase() === 'orchard' } } as never))
})

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  await fs.mkdir(WALNUT_HOME, { recursive: true })
})

describe('a create in a project a service was set up to own', () => {
  const caller = callerOf({ id: 't-1', title: 'Planting plan', project: 'Garden' })

  it('asks for the user\'s words though no project of that name exists yet', async () => {
    expect(await projectElsewhereRefusal({ project: 'Orchard' }, caller)).toContain('may go to an outside service')
    expect(await projectElsewhereRefusal({ project: 'Orchard', user_words: 'put my notes in Orchard' }, caller)).toBeNull()
  })

  it('goes through where nothing leaves: a name nobody owns, a project kept local', async () => {
    expect(await projectElsewhereRefusal({ project: 'Shed' }, caller)).toBeNull()
    await ensureProject('Orchard', 'local')
    expect(await projectElsewhereRefusal({ project: 'Orchard' }, caller)).toBeNull()
  })

  it('asks when the create itself names the service', async () => {
    expect(await projectElsewhereRefusal({ project: 'Shed', source: 'acme-tracker' }, caller)).toContain('user_words')
    expect(await projectElsewhereRefusal({ project: 'Shed', source: 'local' }, caller)).toBeNull()
  })
})

describe('a move of a worker', () => {
  async function team() {
    const lead = (await addTask({ title: 'Orchard work', project: 'Meadow' })).task
    const own = (await addTask({ title: 'Prune the trees', project: 'Meadow', parent_task_id: lead.id })).task
    return { lead, own }
  }

  it('out of the service it is on asks for the user\'s words: its item there would be renamed and completed', async () => {
    const { own } = await team()
    const move = (task: object, userWords?: string) => workerMoveRefusal({ task: { ...own, ...task }, project: 'Garden', caller: callerOf(own), ...(userWords ? { userWords } : {}) })
    expect(await move({ source: 'acme-tracker' })).toContain('it is on an outside service')
    expect(await move({ source: 'acme-tracker' }, 'move the pruning to Garden')).toBeNull()
    expect(await move({ source: 'local' })).toBeNull()
  })

  it('into a project a service was set up to own asks too; the Inbox can be named', async () => {
    const { own } = await team()
    expect(await workerMoveRefusal({ task: own, project: 'Orchard', caller: callerOf(own) })).toContain('project "Orchard" may go to an outside service')
    expect(await workerMoveRefusal({ task: { ...own, source: 'acme-tracker' }, project: '', caller: callerOf(own), userWords: 'put it in the inbox' })).toBeNull()
  })
})
