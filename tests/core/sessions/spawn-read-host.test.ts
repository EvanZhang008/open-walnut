/**
 * A spawn reads its session's files by the name that reaches them (session-row-owner.ts
 * spawnReadHost): on a host replica, this host's own key, through its follower link.
 *
 * 2026-12-16 (clouddev): the spawn read by its CLI's host, undefined for this machine, as
 * '__local__', and a host replica's link refuses '__local__' at once. Every resume probe of the
 * host's own sessions answered "could not be told" in 0 to 1 ms (323 in three days) and every
 * restored cost read failed with "needs your Mac" (341). The ratchet: no reader in the spawn
 * module is built from the CLI's host or from '__local__' directly.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../../helpers/mock-constants.js'

const role = vi.hoisted(() => ({ replica: false }))
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-spawn-read-host'))
vi.mock('../../../src/core/server-role.js', async (orig) => ({
  ...(await orig<object>()),
  isHostReplica: () => role.replica,
  isHostReplicaProgram: () => role.replica,
}))

import { spawnReadHost, thisMachineReadHost } from '../../../src/core/sessions/session-row-owner.js'
import { clearSelfHost, installSelfHost, type SelfHostLink } from '../../../src/replica/self-host.js'
import { DaemonFileReader } from '../../../src/core/daemon-file-reader.js'
import { DEFAULT_CLAUDE_PROJECTS_ROOT } from '../../../src/core/claude-config-dir.js'
import type { TranscriptUnknownNote } from '../../../src/core/transcript-lookup.js'

const SID = '8b6dc196-0000-4000-8000-000000000003'
const CWD = '/home/me/repo'
const OWN = `${DEFAULT_CLAUDE_PROJECTS_ROOT}/-home-me-repo/${SID}.jsonl`

/** A follower link as the daemon answers it: its own transcript seen, anything out of scope absent. */
function followerLink(seen: string[]): SelfHostLink {
  return {
    state: () => 'up',
    capabilities: () => ['replica-reads-v1'],
    async request(cmd, params = {}) {
      if (cmd === 'fs.stat') return { ok: true, exists: seen.includes(String(params.path)) }
      if (cmd === 'fs.find') return { ok: true, files: [] }
      return { ok: false, error: 'not_found' }
    },
  }
}

const keyBefore = process.env.WALNUT_HOST_KEY
// link() loads the connection module on its first call; loaded here, so no deadline below is spent on it.
beforeAll(async () => { await import('../../../src/providers/daemon-connection.js') }, 60_000)
beforeEach(() => { role.replica = false; delete process.env.WALNUT_HOST_KEY })
afterEach(() => {
  clearSelfHost()
  if (keyBefore === undefined) delete process.env.WALNUT_HOST_KEY
  else process.env.WALNUT_HOST_KEY = keyBefore
})

describe('spawnReadHost', () => {
  it('a CLI on another host is read there; this machine on a leader is __local__', () => {
    expect(spawnReadHost('devbox')).toBe('devbox')
    expect(spawnReadHost(undefined)).toBe('__local__')
    expect(spawnReadHost('__local__')).toBe('__local__')
  })

  it('on a host replica, this machine is read by its own host key once its follower link serves reads', () => {
    role.replica = true
    process.env.WALNUT_HOST_KEY = 'devbox'
    expect(spawnReadHost(undefined)).toBe('__local__')
    installSelfHost({ aliases: ['devbox'], link: followerLink([]) })
    expect(spawnReadHost(undefined)).toBe('devbox')
    expect(spawnReadHost('__local__')).toBe('devbox')
    expect(spawnReadHost('otherbox')).toBe('otherbox')
  })

  it('the resume probe on a host replica: __local__ is refused at once, its own name finds the transcript', async () => {
    role.replica = true
    process.env.WALNUT_HOST_KEY = 'devbox'
    installSelfHost({ aliases: ['devbox'], link: followerLink([OWN]) })
    const refused: TranscriptUnknownNote = {}
    expect(await new DaemonFileReader('__local__').probeSessionPath(SID, CWD, 10_000, refused)).toBeUndefined()
    // The link's own refusal (NeedsLeaderError), never the deadline running out.
    expect(refused.why).toBe('no-link')
    expect(refused.detail).not.toMatch(/within/)
    const note: TranscriptUnknownNote = {}
    expect(await new DaemonFileReader(spawnReadHost(undefined)).probeSessionPath(SID, CWD, 10_000, note)).toBe(OWN)
    expect(note).toEqual({})
  })

  it('the own-path lookup through the follower link never answers absent (another Walnut\'s file reads as absent there)', async () => {
    role.replica = true
    process.env.WALNUT_HOST_KEY = 'devbox'
    installSelfHost({ aliases: ['devbox'], link: followerLink([DEFAULT_CLAUDE_PROJECTS_ROOT]) })
    const note: TranscriptUnknownNote = {}
    expect(await new DaemonFileReader('devbox').ownSessionPath(SID, CWD, 10_000, note)).toBeUndefined()
    expect(note.why).toBe('scoped-miss')
  })

  it('this machine\'s reader name: __local__ on a leader, the host key on a replica with its follower link', () => {
    expect(thisMachineReadHost()).toBe('__local__')
    role.replica = true
    process.env.WALNUT_HOST_KEY = 'devbox'
    installSelfHost({ aliases: ['devbox'], link: followerLink([]) })
    expect(thisMachineReadHost()).toBe('devbox')
  })
})

describe('the spawn module reads its session\'s files by spawnReadHost', () => {
  it('builds no file reader from its CLI\'s host or from __local__ directly', () => {
    const text = fs.readFileSync(path.resolve(__dirname, '../../../src/providers/claude-code-session.ts'), 'utf8')
    expect(text.match(/new DaemonFileReader\(\s*(host\b|'__local__')/g) ?? []).toEqual([])
    expect(text.match(/streamPathsOf\([^)]*,\s*host\)/g) ?? []).toEqual([])
    expect((text.match(/new DaemonFileReader\(spawnReadHost\(host\)\)|new DaemonFileReader\(readHost\)/g) ?? []).length).toBeGreaterThanOrEqual(3)
  })
})
