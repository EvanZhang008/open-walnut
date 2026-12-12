/**
 * Remove a test's tree while something the test stopped, but did not wait for, may still write
 * into it. A permit runtime's stop() stands once a majority of witnesses released, and a standby
 * watch's stop() does not wait for the round it is in: the ask still on its way to the last
 * witness takes and releases a file lock, and a late round writes one file, while the tree goes.
 * On a loaded machine the removal then met ENOTEMPTY (a file came back) or ENOENT (a lock folder
 * went under it). 2026-12-02, 2026-12-03 and 2026-12-12: three tests of tests/core/leader/switch
 * failed this way, each with a cleanup loop of its own that covered one of the two codes.
 *
 * What still writes ends by itself and writes nothing after: the removal is tried again until the
 * tree is gone. A hang fails on the hook's own timeout. Every cleanup hook of that folder removes
 * its tree through here (tests/core/leader/switch/cleanup-until-gone-guard.test.ts).
 */
import { removeTree } from '../../src/core/standby/target-files.js'

export async function removeTreeUntilGone(dir: string): Promise<void> {
  for (;;) {
    try {
      await removeTree(dir)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTEMPTY') throw err
      // Let the late writer run before the next try.
      await new Promise((r) => setTimeout(r, 20))
    }
  }
}
