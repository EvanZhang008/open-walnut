/**
 * The transcript sweep and stopped sessions on a host Walnut does not dial
 * (src/core/sessions/transcript-refused-hosts.ts).
 *
 * 2026-12-30: a session stopped as its pod went to sleep, which turns the pod's host row off. The
 * sweep read it again every minute, 30 refused reads an hour, and each one took a re-freeze slot.
 *
 * Real: session records in SQLite, the projection export, the sweep, the refusal rule. Mocked:
 * constants (temp dirs), the hosts of the config, and the file reader (it serves this machine
 * only, so any read of another host fails, as a refused one does).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

const state = vi.hoisted(() => ({ hosts: {} as Record<string, unknown> }))
vi.mock('../../src/constants.js', () => createMockConstants('walnut-transcript-refused'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
vi.mock('../../src/core/config-manager.js', async (original) => {
  const real = await original<typeof import('../../src/core/config-manager.js')>()
  return { ...real, getConfig: async () => ({ ...(await real.getConfig()), hosts: state.hosts }) }
})

import { CLAUDE_HOME } from '../../src/constants.js'
import { log } from '../../src/logging/index.js'
import { createSessionRecord, updateSessionRecordConditionally } from '../../src/core/session-tracker.js'
import { encodeProjectPath } from '../../src/core/session-history.js'
import { exportSessionProjection, exportSessionTranscripts, readSessionTranscript, _resetTranscriptSweepForTesting } from '../../src/core/session-projection.js'
import { writeTranscriptCache } from '../../src/core/projection-cache.js'
import { RETRY_MS } from '../../src/core/sessions/transcript-refused-hosts.js'
import { link, refusalOf, resetLinkTargetsForTest, HOST_REFUSALS } from '../../src/core/hosts/link.js'
import type { Config } from '../../src/core/types.js'

const CWD = '/Users/test/transcript-refused'
const START = Date.now() - 60_000
const OFF = { hostname: 'box.example', enabled: false }

async function stopped(sid: string, o: { host?: string; at: number; archive?: boolean }): Promise<void> {
  await createSessionRecord(sid, '', '', CWD, { title: 'Subtask', initialProcessStatus: 'idle', ...(o.host ? { host: o.host } : {}) })
  if (o.archive !== false) {
    await writeTranscriptCache(sid, {
      version: 1, sessionId: sid, exportedAt: '2026-01-01T00:00:00.000Z', truncated: false,
      messages: [{ role: 'user', text: 'do it', timestamp: '2026-01-01T00:00:00.000Z' }],
    })
  }
  await updateSessionRecordConditionally(sid, { process_status: 'stopped' }, () => true, { setLastActiveAt: new Date(START + o.at * 1000).toISOString() })
}

let debug: ReturnType<typeof vi.spyOn>
/** Sessions whose read failed in one sweep. */
async function sweepFailures(): Promise<string[]> {
  debug.mockClear()
  await exportSessionProjection()
  _resetTranscriptSweepForTesting()
  await exportSessionTranscripts()
  return debug.mock.calls
    .filter(([m]) => m === 'transcript re-freeze skipped' || m === 'transcript export skipped')
    .map(([, meta]) => (meta as { sessionId: string }).sessionId)
}

beforeEach(() => { debug = vi.spyOn(log.session, 'debug') })
afterEach(() => { debug.mockRestore() })

describe('the transcript sweep and a host Walnut does not dial', () => {
  it('reads each session there once, and gives its slots to a session on a host that answers', async () => {
    state.hosts = { box: OFF }
    const away = Array.from({ length: 10 }, (_, i) => `sess-away-${i}`)
    for (const [i, sid] of away.entries()) await stopped(sid, { host: 'box', at: 10 + i })
    // The oldest end: the ten above take every slot of the first sweep.
    const here = 'sess-here'
    await stopped(here, { at: 0 })
    const file = path.join(CLAUDE_HOME, 'projects', encodeProjectPath(CWD), `${here}.jsonl`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    const line = (role: string, text: string) => JSON.stringify({ type: role, uuid: `${role}-1`, timestamp: '2026-01-01T00:00:01.000Z', message: { id: `m-${role}`, role, content: [{ type: 'text', text }] } })
    await fs.writeFile(file, `${line('user', 'do it')}\n${line('assistant', 'Final answer.')}\n`)

    expect((await sweepFailures()).sort()).toEqual(away)
    expect((await readSessionTranscript(here))!.messages.at(-1)!.text).toBe('do it')
    expect(await sweepFailures()).toEqual([])
    expect((await readSessionTranscript(here))!.messages.at(-1)!.text).toBe('Final answer.')

    // Turned on again: every one is tried again.
    state.hosts = { box: { hostname: 'box.example' } }
    expect((await sweepFailures()).sort()).toEqual(away)
  })

  it('a session with no archive is tried once per reason and per end, not every sweep', async () => {
    state.hosts = { pod: OFF }
    const sid = 'sess-no-archive'
    await stopped(sid, { host: 'pod', at: 20, archive: false })
    const mine = async () => (await sweepFailures()).filter((s) => s === sid)
    expect(await mine()).toEqual([sid])
    expect(await mine()).toEqual([])
    // Removed from Settings: a deleted pod's kept copy may answer now.
    state.hosts = {}
    expect(await mine()).toEqual([sid])
    expect(await mine()).toEqual([])
    await updateSessionRecordConditionally(sid, { process_status: 'stopped' }, () => true, { setLastActiveAt: new Date(START + 30_000).toISOString() })
    expect(await mine()).toEqual([sid])
    expect(await mine()).toEqual([])
    // Nothing changed for a while: once more, in case the failure was this machine's own.
    const later = Date.now() + RETRY_MS
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
    try { expect(await mine()).toEqual([sid]) } finally { clock.mockRestore() }
  })
})

describe('refusalOf', () => {
  it('says what the link itself refuses, for every reason', async () => {
    const rows: Record<string, unknown> = {
      off: OFF,
      waiting: { hostname: 'box.example', discovered: true, connect: 'ask' },
      empty: null,
    }
    const expected: Record<string, string> = { off: 'off', waiting: 'waiting', empty: 'unknown', missing: 'unknown' }
    expect([...new Set(Object.values(expected))].sort()).toEqual([...HOST_REFUSALS].sort())
    state.hosts = rows
    resetLinkTargetsForTest()
    for (const [host, why] of Object.entries(expected)) {
      expect(await refusalOf(host, { hosts: rows } as unknown as Config), host).toBe(why)
      await expect(link(host), host).rejects.toMatchObject({ name: 'UnknownHostError', why })
    }
    expect(await refusalOf('', { hosts: rows } as unknown as Config)).toBeNull()
    expect(await refusalOf('box', { hosts: { box: { hostname: 'box.example' } } } as unknown as Config)).toBeNull()
  })
})
