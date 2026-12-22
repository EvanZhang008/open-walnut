/**
 * The model menu a session on another host read there, said again on the leader (sayHostFact): the
 * leader's own store keeps it under that host's name, since the new-task menu of the host is drawn
 * from it, and the pages hear it with the host on it. The host files its menu under '__local__' and
 * its event names no host, so as it came it would replace this machine's menu.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('leader-catalog-test'))

import { bus, EventNames, type BusEvent } from '../../../src/core/event-bus.js'
import { getHostModelCatalog, saveHostModelCatalog } from '../../../src/core/host-model-catalog.js'
import { sayHostFact } from '../../../src/core/session-channel/leader-boot.js'
import { forgetHostJudged, noteHostJudged } from '../../../src/core/sessions/judge-of.js'

const OLD = [{ value: 'opus', displayName: 'Opus', resolvedModel: 'opus-old' }]
const NEW = [{ value: 'opus', displayName: 'Opus', resolvedModel: 'opus-new' }]
const LATER = [{ value: 'opus', displayName: 'Opus', resolvedModel: 'opus-later' }]
const HERE = [{ value: 'opus', displayName: 'Opus', resolvedModel: 'opus-here' }]
const heard: BusEvent[] = []
const say = (models: typeof OLD, sourceSpawnTs?: number, sessionId = 'on-devbox'): void =>
  sayHostFact(EventNames.SESSION_MODEL_CATALOG, { sessionId, models, fetchedAt: '2026-01-01T00:00:00.000Z', ...(sourceSpawnTs ? { sourceSpawnTs } : {}) }, { late: false, to: ['main-ai'] })
const kept = async (host?: string) => (await getHostModelCatalog(host))?.models[0]?.resolvedModel

beforeEach(async () => {
  heard.length = 0
  bus.subscribe('main-ai', (e) => { if (e.name === EventNames.SESSION_MODEL_CATALOG) heard.push(e) })
  noteHostJudged('on-devbox', 'devbox')
  await saveHostModelCatalog(undefined, HERE, undefined, 50)
  await saveHostModelCatalog('devbox', OLD, undefined, 100)
})
afterEach(() => { bus.unsubscribe('main-ai'); forgetHostJudged('on-devbox') })

describe('a host-run session read its menu', () => {
  it('a newer menu is kept under the host, and said with its name; this machine\'s menu stays', async () => {
    say(NEW, 200)
    await vi.waitFor(async () => expect(await kept('devbox')).toBe('opus-new'))
    expect(await kept()).toBe('opus-here')
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    expect((heard[0]!.data as { host?: string }).host).toBe('devbox')
  })

  it('an answer older than the one kept, or of an unknown age, is neither kept nor said', async () => {
    say(NEW, 300)
    await vi.waitFor(() => expect(heard).toHaveLength(1))
    say(OLD, 250)
    say(OLD)
    // The store judges answers in order: once this later one is said, the two before it were judged.
    say(LATER, 301)
    await vi.waitFor(() => expect(heard.length).toBeGreaterThan(1))
    expect(heard.map((e) => (e.data as { models: typeof OLD }).models[0]!.resolvedModel)).toEqual(['opus-new', 'opus-later'])
    expect(await kept('devbox')).toBe('opus-later')
  })
})
