/**
 * Post-push housekeeping of the companion's bare hub: `gc --auto`, asked for after every push, both
 * the smart-HTTP one (web/routes/git-http.ts) and a bundle (web/routes/git-bundle-push.ts).
 *
 * Nobody else maintains the hub between the daily passes, and a pack file accumulates on every push:
 * the 2026-08 incident hub reached 32 packs/9.9GB, which made every fetch's object walk slower than
 * the Mac's 15s client timeout, and the retry loop then buried the box. `gc --auto` is a cheap
 * threshold check that no-ops almost always; the -c overrides force consolidation at 8 packs (default
 * 50 is far too lax for a push-every-30s repo). gc
 * self-daemonizes (setsid): spawn-and-forget, it never blocks a request.
 *
 * Packs over 512 MB stay as they are (gc.bigPackThreshold), or every eighth push would write the
 * whole hub anew; what dies in them is the weekly pass's (git-maintenance.ts DEAD_SHARE). Bitmaps are
 * left to git, which writes them for a bare repo whenever it packs all of it: asked for by name while
 * a big pack stays, git warns, the warning lands in gc.log, and a gc.log stops every gc --auto for a day.
 *
 * Once it does act it can still take the hub's size a second time on the disk (git-repack-room.ts). The check for that room is the hub's own `pre-auto-gc` hook: git runs it
 * before every `gc --auto` that would act, whoever asked, so the box's 6-hourly systemd timer
 * (scripts/cloud/setup.sh), which this server does not start, is held too. A gc it holds back is
 * asked for again by the next push, and the daily pass (git-maintenance.ts), which measures what the
 * hub really needs and frees what it can meanwhile, keeps its own wait.
 */

import { randomBytes } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from '../lib/spawn-off-thread.js';
import { noteDiskWrite } from '../core/observability/disk-writes.js';
import { gitChildEnv } from '../lib/git-env.js';
import { log } from '../logging/index.js';
import { LAST_RESORT_MAX_BYTES, LAST_RESORT_PCT, SMALL_SHARE } from './git-repack-room.js';

const HOOK_MARKER = '# Written by the Walnut server (git-hub-gc.ts); rewritten when it changes.';

/** repackFloor's last resort in shell, in KiB. A hook runs in the bare repo's own folder. A size it cannot read refuses nothing. */
export const PRE_AUTO_GC_HOOK = `#!/bin/sh
${HOOK_MARKER}
# A gc writes the new pack beside the old ones: no gc while the disk cannot hold both.
need=$(du -sk objects 2>/dev/null | cut -f1)
set -- $(df -Pk objects 2>/dev/null | tail -n 1)
total=$2 avail=$4
case "$need$total$avail" in ''|*[!0-9]*) exit 0 ;; esac
[ -n "$need" ] && [ -n "$total" ] && [ -n "$avail" ] || exit 0
[ $((need * ${Math.round(1 / SMALL_SHARE)})) -le "$avail" ] && exit 0
floor=$((total * ${LAST_RESORT_PCT} / 100))
[ "$floor" -gt ${LAST_RESORT_MAX_BYTES / 1024} ] && floor=${LAST_RESORT_MAX_BYTES / 1024}
[ $((avail - need)) -ge "$floor" ]
`;

/** Puts the hook in the hub. A `pre-auto-gc` someone else wrote is left as it is. Throws when it cannot be written. */
export async function ensureHubGcHook(hubRepo: string): Promise<'ready' | 'custom'> {
  const hook = path.join(hubRepo, 'hooks', 'pre-auto-gc');
  const now = await fsp.readFile(hook, 'utf-8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (now === PRE_AUTO_GC_HOOK) return 'ready';
  if (now !== null && !now.includes(HOOK_MARKER)) return 'custom';
  await fsp.mkdir(path.dirname(hook), { recursive: true });
  const tmp = `${hook}.${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    await fsp.writeFile(tmp, PRE_AUTO_GC_HOOK, 'utf-8');
    noteDiskWrite(hook, PRE_AUTO_GC_HOOK.length);
    await fsp.chmod(tmp, 0o755); // explicit: git skips a hook that is not executable
    await fsp.rename(tmp, hook);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
  return 'ready';
}

/** The hub's own gc settings: the box's systemd timer (scripts/cloud/setup.sh) runs with the same. */
export const HUB_GC_SETTINGS = ['gc.auto=6700', 'gc.autoPackLimit=8', 'gc.bigPackThreshold=512m'];

let customSaid = false;

/** Starts the hub's `gc --auto`, its hook in place first. Never throws. */
export async function autoGcHub(hubRepo: string): Promise<void> {
  try {
    if (await ensureHubGcHook(hubRepo) === 'custom' && !customSaid) {
      customSaid = true;
      log.web.warn('hub gc --auto: the hub has a pre-auto-gc hook of its own, so free disk space is not checked', { hubRepo });
    }
    const gc = spawn('git', [
      '-C', hubRepo,
      ...HUB_GC_SETTINGS.flatMap((s) => ['-c', s]),
      'gc', '--auto', '--quiet',
    ], { stdio: 'ignore', detached: true, env: gitChildEnv() });
    gc.on('error', (err) => log.web.warn('hub gc --auto failed to spawn', { error: err.message }));
    gc.unref();
  } catch (err) {
    log.web.warn('hub gc --auto not started', { error: err instanceof Error ? err.message : String(err) });
  }
}
