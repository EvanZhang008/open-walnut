/**
 * Post-push housekeeping of the companion's bare hub: `gc --auto`, asked for after every push, both
 * the smart-HTTP one (web/routes/git-http.ts) and a bundle (web/routes/git-bundle-push.ts).
 *
 * Nobody else maintains the hub between the daily passes, and a pack file accumulates on every push:
 * the 2026-08 incident hub reached 32 packs/9.9GB, which made every fetch's object walk slower than
 * the Mac's 15s client timeout, and the retry loop then buried the box. `gc --auto` is a cheap
 * threshold check that no-ops almost always; the -c overrides force consolidation at 8 packs (default
 * 50 is far too lax for a push-every-30s repo) and write bitmaps so fetch stays O(refs). gc
 * self-daemonizes (setsid): spawn-and-forget, it never blocks a request.
 *
 * It rewrites every pack once it does act, so it is skipped while the disk has no room for that
 * (git-repack-room.ts). The next push asks again, and the daily pass (git-maintenance.ts), which
 * measures what the hub really needs and frees what it can meanwhile, keeps its own wait.
 */

import { spawn } from '../lib/spawn-off-thread.js';
import { gitChildEnv } from '../lib/git-env.js';
import { log } from '../logging/index.js';
import { estimateLooseBytes } from './git-loose-space.js';
import { packBytesToRewrite, readDisk, repackFloor, type ReadDisk } from './git-repack-room.js';

/** Said once per wait, not once per push (one every 30 s). */
let waiting = false;

/** Starts the hub's `gc --auto` when its disk has room for a full repack. Never throws. */
export async function autoGcHub(hubRepo: string, read: ReadDisk = readDisk): Promise<'started' | 'no-room' | 'failed'> {
  try {
    const disk = await read(hubRepo);
    if (disk) {
      const needBytes = packBytesToRewrite(hubRepo) + await estimateLooseBytes(hubRepo);
      if (disk.freeBytes - needBytes < repackFloor(needBytes, disk, true)) {
        if (!waiting) log.web.warn('hub gc --auto waits: not enough free disk for a full repack', { needBytes, freeBytes: disk.freeBytes });
        waiting = true;
        return 'no-room';
      }
    }
    waiting = false;
    const gc = spawn('git', [
      '-C', hubRepo,
      '-c', 'gc.auto=6700', '-c', 'gc.autoPackLimit=8', '-c', 'repack.writeBitmaps=true',
      'gc', '--auto', '--quiet',
    ], { stdio: 'ignore', detached: true, env: gitChildEnv() });
    gc.on('error', (err) => log.web.warn('hub gc --auto failed to spawn', { error: err.message }));
    gc.unref();
    return 'started';
  } catch (err) {
    log.web.warn('hub gc --auto failed to start', { error: err instanceof Error ? err.message : String(err) });
    return 'failed';
  }
}
