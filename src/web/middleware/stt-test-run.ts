/**
 * A test run does not use the person's speech engine.
 *
 * 2026-12-27: a voice test rig on a dev host sent 1,324 clips in six hours to the user's own
 * Walnut through the `walnut` CLI, marked as a test run, and the engine the person talks through
 * read every one. The rule to read a test's clips elsewhere lived only in words. Now the server
 * holds it: on the user's own install, a request that says it is a test run (`x-walnut-test-run`,
 * src/core/test-run.ts) is refused by every route of the speech API and of the Mac's recorder that
 * does work (any method but a read), the same way a test run is refused the person's browser.
 *
 * What a test does instead: it keeps its clips and reads them afterwards (scripts/voice/real-page:
 * `--stt defer`), or runs against a throwaway Walnut on a machine where the person's engine does
 * not run (a dev host), started with WALNUT_STT_AUTO_SETUP=1 for an engine of its own. Not on the
 * person's own machine: a throwaway server opted in there takes over the engine already loaded on
 * the shared ports (core/stt/voice-here.ts), which is the person's.
 */
import type { RequestHandler } from 'express'
import { ambientTestRun } from '../../core/test-run.js'
import { log } from '../../logging/index.js'

export const STT_TEST_RUN_REFUSAL =
  'A test run does not use the person\'s speech engine. Keep the clips and read them afterwards, or run against a throwaway Walnut on a machine where the person\'s engine does not run (a dev host), started with WALNUT_STT_AUTO_SETUP=1.'

/** The paths the guard stands on: the speech API, old and frozen, and the Mac's recorder, which hands what it records to the same engine. */
export const STT_TEST_RUN_GUARDED = ['/api/stt', '/api/v1/stt', '/api/audio']

const READS = new Set(['GET', 'HEAD', 'OPTIONS'])
/** One log line per test run a minute, with how many it stands for: a rig asks hundreds of times. */
const LOG_EVERY_MS = 60_000
const refused = new Map<string, { at: number; more: number }>()

function noteRefusal(label: string, method: string, path: string, now = Date.now()): void {
  const last = refused.get(label)
  if (last && now - last.at < LOG_EVERY_MS) { last.more += 1; return }
  log.web.warn('a test run was refused the speech engine', { testRun: label, method, path, ...(last?.more ? { sinceLastLine: last.more } : {}) })
  if (refused.size > 200) refused.clear()
  refused.set(label, { at: now, more: 0 })
}

/** Mounted on STT_TEST_RUN_GUARDED, after the test-run scope is set (middleware/test-run.ts). */
export const sttTestRunGuard: RequestHandler = (req, res, next) => {
  const label = READS.has(req.method) ? undefined : ambientTestRun()
  if (!label) { next(); return }
  noteRefusal(label, req.method, req.originalUrl ?? req.baseUrl)
  // Each API answers in its own error shape (the frozen /api/v1 one has the code inside `error`).
  if (req.baseUrl.startsWith('/api/v1/')) res.status(409).json({ error: { code: 'test_run', message: STT_TEST_RUN_REFUSAL } })
  else res.status(409).json({ error: STT_TEST_RUN_REFUSAL, code: 'test_run' })
}
