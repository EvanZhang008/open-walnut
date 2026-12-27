/**
 * Puts a request that says it is a test run (`x-walnut-test-run`) in the test-run scope, so
 * every task and project it creates is a test object (src/core/test-run.ts). Decided once at
 * boot: a throwaway server ignores the header, and the user's own Walnut takes only its reads (changesNothing)
 * unless the label says it means that Walnut (heldOffMessage).
 */
import type { RequestHandler } from 'express'
import { getOp } from '../../ops/registry.js'
import { TEST_RUN_CODE, TEST_RUN_HEADER, heldOffMessage, meansProduction, parseTestRunLabel, testRunMarkingEnabled, testRunsHeldOff, withTestRun } from '../../core/test-run.js'

const READS = new Set(['GET', 'HEAD', 'OPTIONS'])

/**
 * Requests that are no GET and still change nothing of the user's: a look at his Walnut needs them. Two
 * reads whose list of paths goes in a body, the page's own log lines, and the page's layout, which a test
 * run writes to its own copy (core/test-run-prefs.ts).
 */
const READS_BY_BODY = new Set(['POST /api/files/exists', 'POST /api/files/list-many', 'POST /api/browser-logs', 'PUT /api/ui-prefs'])
const PLUGIN_OP = /^\/api\/plugin-runtime\/[^/]+\/ops\/([a-z0-9_]+)$/

function changesNothing(method: string, path: string): boolean {
  if (READS.has(method) || READS_BY_BODY.has(`${method} ${path}`)) return true
  const op = method === 'POST' ? PLUGIN_OP.exec(path)?.[1] : undefined
  return !!op && getOp(op)?.tags.readonly === true
}

export async function testRunMiddleware(): Promise<RequestHandler> {
  const heldOff = await testRunsHeldOff()
  const on = heldOff || await testRunMarkingEnabled()
  return (req, res, next) => {
    const label = on ? parseTestRunLabel(req.headers[TEST_RUN_HEADER]) : undefined
    if (!label) { next(); return }
    if (heldOff && !meansProduction(label) && !changesNothing(req.method, req.originalUrl.replace(/\?.*$/, '').replace(/\/$/, ''))) {
      const message = heldOffMessage(label)
      // The frozen API keeps its code inside `error`.
      res.status(409).json(req.originalUrl.startsWith('/api/v1/') ? { error: { code: TEST_RUN_CODE, message } } : { error: message, code: TEST_RUN_CODE })
      return
    }
    // Only while the request is open: work it leaves armed (a timer) is not the test run's.
    let open = true
    const end = () => { open = false }
    res.once('finish', end)
    res.once('close', end)
    withTestRun(label, () => next(), () => open)
  }
}
