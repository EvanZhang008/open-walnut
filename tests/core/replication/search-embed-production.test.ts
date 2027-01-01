/**
 * What search-replica.ts hands the leader's side of the embed step: the copy rounds' own filter and the
 * fleet's own always-on tag. The leader is captured; what it is given runs for real on a temp home.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import type { SearchEmbedLeaderDeps } from '../../../src/core/replication/search-embed-leader.js'

vi.mock('../../../src/constants.js', () => createMockConstants('search-embed-production-test'))
let given: SearchEmbedLeaderDeps | null = null
vi.mock('../../../src/core/replication/search-embed-leader.js', () => ({
  createSearchEmbedLeader: (deps: SearchEmbedLeaderDeps) => {
    given = deps
    return { queryReady: () => false, query: async () => null, passagesReady: () => false, passages: async () => null }
  },
}))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { hostPrivacyOf } from '../../../src/core/replication/host-private.js'
import type { ReplicaTarget } from '../../../src/core/replication/replica-targets.js'
import { startSearchReplicaSync } from '../../../src/core/replication/search-replica.js'

const PRIVATE = '11111111-1111-4111-8111-111111111111'
const PUBLIC = '22222222-2222-4222-8222-222222222222'
let stop: () => void = () => {}
afterEach(() => { stop(); fs.rmSync(WALNUT_HOME, { recursive: true, force: true }) })

it('gives it the rounds\' filter, the always-on tag, and the index to keep its comparisons in', async () => {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, [
    'version: 1', 'user:', '  name: Tester', 'hosts:',
    '  server:', '    hostname: server.example.test', '    capabilities: [always-on]',
    '  laptop:', '    hostname: laptop.example.test', 'shared_hosts: { server: true }', '',
  ].join('\n'))
  const target = (id: string): ReplicaTarget => ({
    id, kind: id === 'companion' ? 'companion' : 'host', label: id, available: async () => false, post: async () => ({ ok: false, outcome: 'unsupported' }),
  })
  const [companion, server, laptop] = ['companion', 'host:server', 'host:laptop'].map(target)
  const meta = new Map<string, string | null>()
  let index: unknown = null
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  try {
    stop = startSearchReplicaSync({
      index: () => index as never, model: () => null, home: WALNUT_HOME, mode: async () => 'auto', targets: () => [companion!, server!, laptop!],
      privacy: async () => hostPrivacyOf([{ id: PRIVATE, sync_hold: 'local' } as never, { id: PUBLIC } as never], []),
      keep: async () => ({ notes: true, memory: true, skills: true, notesExclude: ['diary'] }), notePrefix: 'note:~/notes/',
    }).stop
    // The first round, a minute after the start, sets it up.
    await vi.advanceTimersByTimeAsync(61_000)
  } finally {
    vi.useRealTimers()
  }
  await expect.poll(() => given).not.toBeNull()
  // No index open: nothing is kept, and nothing throws.
  given!.verdicts!.write('lost')
  expect(given!.verdicts!.read()).toBeNull()
  index = { readHostMeta: (k: string) => meta.get(k) ?? null, writeHostMeta: (k: string, v: string | null) => { meta.set(k, v) } }
  given!.verdicts!.write('kept')
  expect(given!.verdicts!.read()).toBe('kept')
  expect([...meta.values()]).toEqual(['kept'])
  const holds = async (t: ReplicaTarget, key: string) => (await given!.filterFor(t)).mayHold(key)
  expect(await holds(companion!, `task:${PRIVATE}`)).toBe(true)
  expect(await holds(server!, `task:${PRIVATE}`)).toBe(false)
  expect(await holds(server!, `task:${PUBLIC}`)).toBe(true)
  // A host only the user uses takes a local task's passages as any other's.
  expect(await holds(laptop!, `task:${PRIVATE}`)).toBe(true)
  expect(await holds(companion!, 'note:~/notes/diary/a.md')).toBe(false)
  expect(await given!.takesBackground(companion!)).toBe(true)
  expect(await given!.takesBackground(server!)).toBe(true)
  expect(await given!.takesBackground(laptop!)).toBe(false)
})
