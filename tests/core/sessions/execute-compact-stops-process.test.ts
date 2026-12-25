import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-execute-compact-stop'))

// Every step records into one log, so the test reads the order the steps ran in.
const steps: string[] = []

vi.mock('../../../src/core/session-tracker.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/session-tracker.js')>(),
  getSessionByClaudeId: vi.fn(async () => ({
    claudeSessionId: 'plan-session', taskId: 'task-1', cwd: '/tmp/compact-fixture', process_status: 'idle',
  })),
  updateSessionRecord: vi.fn(async () => ({})),
}))
vi.mock('../../../src/utils/plan-message.js', () => ({
  readPlanFromSession: vi.fn(async () => ({ content: 'Plan body', planFile: '/tmp/compact-fixture/plan.md' })),
  buildPlanExecutionMessage: vi.fn(() => 'Execute the plan'),
}))
vi.mock('../../../src/core/session-file-reader.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/session-file-reader.js')>(),
  findLocalJsonlPath: vi.fn(async () => '/tmp/compact-fixture/plan-session.jsonl'),
}))
vi.mock('../../../src/utils/compact-inject.js', () => ({
  buildCompactSummary: vi.fn(() => 'Summary'),
  injectCompactBoundary: vi.fn(async () => { steps.push('inject'); return true }),
}))
vi.mock('../../../src/core/session-message-queue.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/core/session-message-queue.js')>(),
  sendMessageToSession: vi.fn(async () => { steps.push('send'); return { messageId: 'qm-1' } }),
}))

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { executeCompactSession } from '../../../src/core/sessions/session-extras.js'
import { findLocalJsonlPath } from '../../../src/core/session-file-reader.js'
import { MANIFEST_SUFFIX, archiveTranscripts, setRemoteFetcher } from '../../../src/providers/transcript-archive.js'
import { resetRemoteFailures } from '../../../src/providers/transcript-remote-retry.js'
import { sessionRunner, type ClaudeCodeSession } from '../../../src/providers/claude-code-session.js'

describe('execute-compact on a live session', () => {
  afterEach(() => {
    steps.length = 0
    vi.restoreAllMocks()
  })

  it('stops the CLI process and waits for the stop before rewriting its transcript', async () => {
    // A live CLI keeps its history in memory; interrupting only its turn would let it
    // keep running on the old context, so compact needs the process gone first.
    const live = {
      stopProcess: vi.fn(async () => {
        steps.push('stop requested')
        await new Promise((resolve) => setTimeout(resolve, 20))
        steps.push('stop confirmed')
      }),
      interrupt: vi.fn(async () => { steps.push('turn interrupted') }),
    }
    vi.spyOn(sessionRunner, 'findByClaudeId').mockReturnValue(live as unknown as ClaudeCodeSession)

    await executeCompactSession('plan-session', {}, 'web-api')

    expect(steps).toEqual(['stop requested', 'stop confirmed', 'inject', 'send'])
    expect(live.interrupt).not.toHaveBeenCalled()
  })

  it('the injected boundary forgets the trigger prompts the session was told, before the plan is sent', async () => {
    const { updateSessionRecord } = await import('../../../src/core/session-tracker.js')
    vi.mocked(updateSessionRecord).mockImplementation((async () => { steps.push('record'); return {} }) as never)
    vi.spyOn(sessionRunner, 'findByClaudeId').mockReturnValue(undefined as never)
    await executeCompactSession('plan-session', {}, 'web-api')
    const patch = vi.mocked(updateSessionRecord).mock.calls.at(-1)![1] as Record<string, unknown>
    expect('triggerPromptsTold' in patch && patch.triggerPromptsTold === undefined).toBe(true)
    expect(steps).toEqual(['inject', 'record', 'send'])
  })

  it('a failed stop leaves the transcript untouched', async () => {
    const live = { stopProcess: vi.fn(async () => { throw new Error('Daemon did not confirm the stop') }) }
    vi.spyOn(sessionRunner, 'findByClaudeId').mockReturnValue(live as unknown as ClaudeCodeSession)

    await expect(executeCompactSession('plan-session', {}, 'web-api')).rejects.toThrow('Daemon did not confirm the stop')
    expect(steps).toEqual([])
  })

  it('an archived session whose history cannot come back: refused with the reason, nothing stopped or rewritten', async () => {
    // A made-up session, archived, its `.gz` only in a remote storage this test never answers for.
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-compact-archived-')))
    try {
      const proj = path.join(dir, 'made-up-project')
      fs.mkdirSync(proj)
      const main = path.join(proj, 'plan-session.jsonl')
      fs.writeFileSync(main, Array.from({ length: 4000 }, (_, i) => JSON.stringify({ type: 'assistant', uuid: `u-${i}`, text: `line ${i} ${(i * 2654435761 % 1e9).toString(36)}` }) + '\n').join(''))
      const old = (Date.now() - 5 * 86_400_000) / 1000
      fs.utimesSync(main, old, old)
      const pass = { olderThanMs: 60 * 86_400_000, now: Date.now() + 100 * 86_400_000 }
      expect((await archiveTranscripts([dir], pass)).sessions).toBe(1)
      await archiveTranscripts([dir], pass)
      expect(fs.existsSync(main)).toBe(false)
      const gz = fs.readFileSync(main + '.gz')
      const manifest = path.join(proj, 'plan-session' + MANIFEST_SUFFIX)
      const m = JSON.parse(fs.readFileSync(manifest, 'utf8'))
      fs.writeFileSync(manifest, JSON.stringify({ ...m, remote: { bucket: 'made-up', uploadedAt: 1, offloadedAt: 2, files: [{ rel: 'plan-session.jsonl', key: 'made-up/plan-session.jsonl.gz', gzSize: gz.length, gzSha256: createHash('sha256').update(gz).digest('hex'), md5: 'unused' }] } }))
      fs.rmSync(main + '.gz')
      setRemoteFetcher(async () => { throw new Error('storage unreachable') })
      vi.mocked(findLocalJsonlPath).mockResolvedValueOnce(main)
      const live = { stopProcess: vi.fn(async () => { steps.push('stop requested') }), interrupt: vi.fn() }
      vi.spyOn(sessionRunner, 'findByClaudeId').mockReturnValue(live as unknown as ClaudeCodeSession)

      await expect(executeCompactSession('plan-session', {}, 'web-api')).rejects.toMatchObject({ statusCode: 503, message: expect.stringMatching(/archived and could not be brought back/) })

      expect(steps).toEqual([])
      expect(fs.existsSync(manifest)).toBe(true)
    } finally {
      setRemoteFetcher(null)
      resetRemoteFailures()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
