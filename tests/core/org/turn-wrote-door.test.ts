/**
 * The turn door (src/core/org/turn-wrote.ts writtenByTurn) through the real store: only a write the
 * door itself runs gets the turn's mark. A write of another caller (a person's press, another
 * session's op) that runs while the door is open, started outside it, gets none, whether it lands
 * while the door waits or queues behind the door's own write on the store's lock.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-turn-wrote-door'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { closeThreadsDb } from '../../../src/core/org/threads-db.js'
import { _resetThreadsBackendForTesting } from '../../../src/core/org/threads-backend.js'
import * as store from '../../../src/core/org/threads-store.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { turnThreadsOn, writtenByTurn } from '../../../src/core/org/turn-wrote.js'

let NODE = 'node-turn-door'
let n = 0
const now = () => new Date().toISOString()

beforeEach(async () => {
  NODE = `node-turn-door-${++n}`
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true })
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { reply_turn_threads: true } })
  expect(await turnThreadsOn()).toBe(true)
})

afterAll(async () => {
  _resetThreadsBackendForTesting(undefined)
  closeThreadsDb()
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

async function twoThreads(): Promise<{ bulbs: string; barrel: string }> {
  const bulbs = (await store.fileThreadMessage(NODE, { text: 'when do the tulip bulbs go in?', via: 'chat', at: now() })).thread.id
  const barrel = (await store.fileThreadMessage(NODE, { text: 'is the rain barrel full yet?', via: 'chat', at: now() })).thread.id
  expect(bulbs).not.toBe(barrel)
  return { bulbs, barrel }
}

const marksOf = async (id: string) => (await store.readThreads(NODE)).threads.find((t) => t.id === id)?.turnWrites?.map((w) => w.sid)

describe('a write of another caller while a turn door is open', () => {
  it('lands while the door waits: no mark of that turn', async () => {
    const { bulbs, barrel } = await twoThreads()
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    let entered!: () => void
    const inside = new Promise<void>((r) => { entered = r })
    const door = writtenByTurn({ sid: 'sid-garden-turn' }, async () => {
      entered()
      await held
      return store.patchThread(NODE, bulbs, { reply: 'The bulbs go in during October.', state: 'answered' }, 'agent')
    })
    await inside
    // Started outside the door, while it is open.
    await store.patchThread(NODE, barrel, { reply: 'The barrel filled in last night\'s rain.', state: 'answered' }, 'agent')
    release()
    await door
    expect(await marksOf(bulbs)).toEqual(['sid-garden-turn'])
    expect(await marksOf(barrel)).toBeUndefined()
  })

  it('queues behind the door\'s own write on the lock: no mark of that turn', async () => {
    const { bulbs, barrel } = await twoThreads()
    const door = writtenByTurn({ sid: 'sid-garden-turn' }, () => store.patchThread(NODE, bulbs, { reply: 'The bulbs go in during October.', state: 'answered' }, 'agent'))
    const other = store.patchThread(NODE, barrel, { reply: 'The barrel filled in last night\'s rain.', state: 'answered' }, 'agent')
    await Promise.all([door, other])
    expect(await marksOf(bulbs)).toEqual(['sid-garden-turn'])
    expect(await marksOf(barrel)).toBeUndefined()
  })
})
