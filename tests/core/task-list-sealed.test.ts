/**
 * The whole task list a reader is handed is sealed (lib/frozen-list.ts), never put through
 * Object.freeze outside tests: a new list is made after every task write, Bun stores a frozen array
 * differently, and on a board of 9,000 tasks that was two thirds of the CPU of one status write
 * (2026-12-25, an isolated server). Under tests the same lists are really frozen, so an edit throws there.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-list-sealed'))

import { WALNUT_HOME } from '../../src/constants.js'
import { isFrozenList } from '../../src/lib/frozen-list.js'
import { orgTasks } from '../../src/core/org/org-store.js'
import { withTestRun } from '../../src/core/test-run.js'
import { _resetForTesting, addTask, taskStoreSnapshot } from '../../src/core/task-manager.js'

const VITEST = process.env.VITEST
beforeEach(async () => {
  _resetForTesting()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
})
afterEach(() => { process.env.VITEST = VITEST; _resetForTesting() })

const lists = async () => ({ snapshot: await taskStoreSnapshot(), org: await orgTasks(), testRun: await withTestRun('seal', () => orgTasks()) })

it('outside tests every whole task list is sealed and none is frozen', async () => {
  await addTask({ title: 'one', category: '', project: 'p' } as never)
  await withTestRun('seal', () => addTask({ title: 'two', category: '', project: 'p' } as never))
  delete process.env.VITEST
  const got = await lists()
  process.env.VITEST = VITEST
  expect(got.snapshot).toHaveLength(2)
  // The hidden test task makes the org's list one of its own.
  expect(got.org).toHaveLength(1)
  for (const [name, list] of Object.entries(got)) expect([name, isFrozenList(list), Object.isFrozen(list)]).toEqual([name, true, false])
})

it('under tests they are frozen: an edit throws', async () => {
  await addTask({ title: 'one', category: '', project: 'p' } as never)
  for (const list of Object.values(await lists())) expect(() => { (list as unknown[]).push(1) }).toThrow()
})
