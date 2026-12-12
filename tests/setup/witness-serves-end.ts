/**
 * A test ends with no serve of a local witness file still under way (src/core/leader/switch/local-witnesses.ts).
 *
 * The class (2026-12-11): a permit client's request to a witness directory of this machine was still served after
 * the test's cleanup removed that tree (ENOENT on `permit-record.json.lock` in removeTree), or after it set the
 * witnesses up again (a fresh witness took a stopped client's old record). Each file used to be fixed on its own,
 * by a retried removal that hid it; this hook fails any test, in any file, whose serves outlive its cleanup, however
 * it removes its tree (removeTree, fs.rmSync, or not at all). It runs after the file's own afterEach hooks
 * (vitest's default hook order "stack" runs this file's hook, registered first, last). The fix in a test: stop what
 * sends to the witnesses, then `await localWitnessesIdle()` before the tree goes.
 *
 * Read through the module's globalThis key, so this file imports nothing of the app.
 */
import { afterEach } from 'vitest'

const SERVES_KEY = Symbol.for('open-walnut.localWitnessServes')

/** How many serves of a local witness file were still under way; resolves once they all ended. */
export async function witnessServesStillRunning(): Promise<number> {
  const serving = (globalThis as { [k: symbol]: Set<Promise<unknown>> | undefined })[SERVES_KEY]
  const n = serving?.size ?? 0
  // Waited out, so the next test starts with none of them.
  while (serving?.size) await Promise.allSettled([...serving])
  return n
}

afterEach(async () => {
  const n = await witnessServesStillRunning()
  if (n) {
    throw new Error(`${n} serve(s) of a local witness file still ran when this test's cleanup ended: stop what sends to the witnesses, then await localWitnessesIdle() (src/core/leader/switch/local-witnesses.ts) before the witness tree is removed or set up again`)
  }
})
