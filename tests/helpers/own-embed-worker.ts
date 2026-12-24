/**
 * An embed worker file for a test that runs the real search wiring with a model name set.
 *
 * The wiring looks for the worker beside the entry (wiring.ts embedWorkerCandidates). A tree with no dist
 * build has none, and the index then takes no vectors at all, so such a test passes where someone built
 * and fails in CI. The file here is a fixture that never loads a model.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** Points the entry at a folder that holds the worker file; returns the undo. */
export function useOwnEmbedWorker(): () => void {
  const entry = process.argv[1]
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'walnut-own-embed-worker-'))
  const worker = path.join(dir, 'lib', 'hybrid-search', 'embed-worker.js')
  fs.mkdirSync(path.dirname(worker), { recursive: true })
  fs.copyFileSync(new URL('../lib/fixtures/busy-embed-worker.cjs', import.meta.url).pathname, worker)
  process.argv[1] = path.join(dir, 'cli.js')
  return () => {
    process.argv[1] = entry!
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
