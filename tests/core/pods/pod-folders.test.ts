/**
 * A folder in a task's own pod is that task's alone: no list of folders offers it to another task, whether
 * the pod is awake, asleep, or gone with its host row. Guards every reader at once: the launcher, the phone
 * and the @ mentions all read these two stores.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-pod-folders'))
const hosts = {
  devbox: { hostname: 'dev.example.com' },
  'pod-lab': { hostname: 'lab.example.com' },
  'pod-t1': { hostname: 'pod-t1.walnut-net.invalid', pod: { backend: 'east', task: 't1' } },
  'pod-t2': { hostname: 'pod-t2.walnut-net.invalid', enabled: false, pod: { backend: 'east', task: 't2' } },
}
vi.mock('../../../src/core/config-kept.js', () => ({ getConfigKept: async () => ({ hosts }) }))

import { FREQUENT_DIRS_FILE, MENTION_DIRS_FILE } from '../../../src/constants.js'
import { getFrequentDirs } from '../../../src/core/frequent-dirs.js'
import { getMentionDirs } from '../../../src/core/mention-dirs.js'

const rows = [null, 'devbox', 'pod-lab', 'pod-t1', 'pod-t2', 'pod-gone'].map((host) => ({ cwd: '/srv/marina', host, count: 1, lastUsed: '2026-12-01T00:00:00Z', projectVotes: {} }))
const write = (file: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ version: 1, compiledAt: '2026-12-01T00:00:00Z', directories: rows })) }

describe('folders offered for a new task', () => {
  beforeEach(() => { write(FREQUENT_DIRS_FILE); write(MENTION_DIRS_FILE) })

  it('leave out every pod, also one whose row is gone, and keep a machine that is only named like one', async () => {
    expect((await getFrequentDirs()).map((d) => d.host)).toEqual([null, 'devbox', 'pod-lab'])
    expect((await getMentionDirs()).map((d) => d.host)).toEqual([null, 'devbox', 'pod-lab'])
  })
})
