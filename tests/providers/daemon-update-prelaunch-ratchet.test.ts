/**
 * Class guard (2026-12-11, Walnut Health "Background errors keep happening"): a deploy restarted
 * the server while a dev host's update wrote its runner script (update.sh), the link closed, and
 * the plain Error that write threw was logged as "host network daemon update failed" although
 * nothing had changed on the host. Every step of an update before its runner is launched must
 * throw DaemonUpdateStageError (or NetUpdateHeldError, a hold), so stageCutByLink and the SSH path's
 * stage postponement see a dropped link there as a retry. A new pre-launch throw of another kind
 * fails here until it is one of them.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { runDetachedUpdate } from '../../src/providers/daemon-net-update-io.js'
import { stageCutByLink } from '../../src/providers/daemon-update-readback.js'

const SRC = path.resolve(__dirname, '../..', 'src/providers')
const ALLOWED = new Set(['DaemonUpdateStageError', 'NetUpdateHeldError'])

/** The source of `fn` in `file` from its declaration to the first `until` after it. */
function beforeLaunch(file: string, fn: string, until: string): string {
  const text = fs.readFileSync(path.join(SRC, file), 'utf8')
  const start = text.indexOf(`async function ${fn}(`)
  expect(start, `${fn} in ${file}`).toBeGreaterThanOrEqual(0)
  const end = text.indexOf(until, start)
  expect(end, `${until} in ${fn}`).toBeGreaterThan(start)
  return text.slice(start, end)
}

const thrown = (code: string) => [...code.matchAll(/throw new (\w+)\(/g)].map((m) => m[1])

describe('every end of an update before its launch is a stage failure', () => {
  it('runDetachedUpdate and the SSH path throw only stage failures or holds before the runner starts', () => {
    const parts = [
      beforeLaunch('daemon-net-update-io.ts', 'runDetachedUpdate', 'launcherScript('),
      beforeLaunch('daemon-service-update.ts', 'updateOverSsh', 'runDetachedUpdate('),
    ]
    const kinds = parts.flatMap(thrown)
    expect(kinds.length).toBeGreaterThanOrEqual(3)
    expect(kinds.filter((k) => !ALLOWED.has(k))).toEqual([])
  })

  const DIR = '/tmp/open-walnut-update.abc123'
  const spec = { command: '/x walnut daemon update --yes', directory: DIR, executable: '/x', scope: 'cron' as const }

  it.each([
    ['the write is refused', async () => false],
    ['the link drops under the write', async () => { throw new Error('the host link closed') }],
  ])('the runner script not put on the host (%s) is a stage failure, and the launcher never runs', async (_why, writeFile) => {
    const run = vi.fn(async () => '')
    const err = await runDetachedUpdate({ run, writeFile, readText: async () => null }, spec).catch((e: Error) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).name).toBe('DaemonUpdateStageError')
    expect((err as Error).message).toContain('nothing was changed')
    expect(run).not.toHaveBeenCalled()
    // With the link down this is the postponement the host network path takes.
    expect(stageCutByLink(err, false)).toBe(true)
  })

  it('a dir that is not a staging dir is a stage failure too', async () => {
    const err = await runDetachedUpdate({ run: async () => '', writeFile: async () => true, readText: async () => null }, { ...spec, directory: '/etc' }).catch((e: Error) => e)
    expect((err as Error).name).toBe('DaemonUpdateStageError')
  })
})
