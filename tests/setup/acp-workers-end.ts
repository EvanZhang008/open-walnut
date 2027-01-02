/**
 * A test file leaves no ACP worker behind.
 *
 * A worker outlives the process manager that started it on purpose (src/providers/acp-survive.ts), so a test that
 * ends its process manager ended none of them: one run of tests/e2e/acp-session-server-e2e.test.ts left fourteen, each
 * with its agent, idle for a day, and a test machine filled up with them. A surviving worker whose folder is deleted
 * ends by itself (acp-worker/worker.ts), so a file that removes what it made in its own afterAll passes here (the temp
 * reaper of this config runs later than this check). One that fails: stop its sessions, or end its process manager for
 * a worker on stdio, or remove its streams folder, in its afterAll.
 *
 * Every process a file starts inherits its mark, so nobody else's worker is counted. Linux only (/proc).
 */
import { afterAll } from 'vitest'
import fs from 'node:fs'

const MARK = 'WALNUT_TEST_FILE_MARK'
const mark = `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
process.env[MARK] = mark
/** Two looks of the worker (ORPHAN_LOOK_MS), and its agent's end. */
const WAIT_MS = 20_000

/** The ACP workers started with this mark that run now. */
export function markedAcpWorkers(of = mark): string[] {
  if (process.platform !== 'linux') return []
  const read = (pid: string, file: string) => { try { return fs.readFileSync(`/proc/${pid}/${file}`, 'utf8') } catch { return '' } }
  return fs.readdirSync('/proc').filter((pid) => /^\d+$/.test(pid))
    .filter((pid) => read(pid, 'cmdline').includes('.acp.jsonl') && read(pid, 'environ').includes(`${MARK}=${of}`))
    .map((pid) => `${pid} ${read(pid, 'cmdline').replaceAll('\0', ' ').slice(0, 300)}`)
}

// Registered before the file's own hooks, so it runs after them.
afterAll(async () => {
  const until = Date.now() + WAIT_MS
  let left = markedAcpWorkers()
  while (left.length > 0 && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 200))
    left = markedAcpWorkers()
  }
  if (left.length > 0) throw new Error(`this file left ${left.length} ACP worker(s) running:\n${left.join('\n')}`)
}, WAIT_MS + 10_000)
