/**
 * Repairs of what Walnut itself derived and saved, run when asked.
 *
 *   POST /api/maintenance/archive-senders
 *     { backup_dir, dry_run?, after?, limit?, budget_ms?, session_ids? }
 *     → 200 ArchiveSenderRepairResult (core/sessions/archive-sender-repair.ts)
 *
 * The saved tails of stopped sessions keep the sender each row had when it was saved; this takes
 * the sender the parse gives now for a row saved as the person's that nobody typed, and nothing
 * else. Each file is copied to `backup_dir` before its first change. One call reads at most
 * `limit` sessions within `budget_ms` and answers `next`; call again with `after: next` until
 * `done`. `dry_run` counts and writes nothing.
 *
 * Leader only (the saved tails are the leader's export), one call at a time (a read that outlived
 * its deadline keeps the next call out until it ends: 409 busy), and `backup_dir` is a folder under
 * the home directory of the user the server runs as, outside Walnut's own folder.
 */
import os from 'node:os';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { isFollower } from '../../core/server-role.js';
import { log } from '../../logging/index.js';
import { REPAIR_MAX_LIMIT, repairArchiveSenders } from '../../core/sessions/archive-sender-repair.js';
import { awakeBetween } from '../../lib/sleep-ledger.js';

export const maintenanceRouter = Router();

let repairRunning = false;
/** A session read that outlived its deadline and still runs. */
let stalled: Promise<void> | null = null;
let stalledAt = 0;
/** A read that never ends must not close the route for good: past this long awake, the next call goes ahead. */
const STALLED_HOLD_MS = 5 * 60_000;

/** `dir` as an absolute folder under the home directory, or undefined. */
function homeFolder(dir: unknown): string | undefined {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return undefined;
  const resolved = path.resolve(dir);
  const home = path.resolve(os.homedir());
  return resolved !== home && resolved.startsWith(home + path.sep) ? resolved : undefined;
}

maintenanceRouter.post('/archive-senders', async (req: Request, res: Response) => {
  if (isFollower()) {
    res.status(409).json({ error: 'leader_only', message: 'The saved session tails are written on the primary Walnut: ask it.' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  const dryRun = body.dry_run === true;
  const backupDir = homeFolder(body.backup_dir);
  if (!backupDir) {
    res.status(400).json({ error: 'bad_backup_dir', message: 'backup_dir must be an absolute folder under the home directory of the user Walnut runs as; each changed file is copied there first.' });
    return;
  }
  const num = (v: unknown, max: number): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 1 ? Math.min(Math.floor(v), max) : undefined);
  const sessionIds = Array.isArray(body.session_ids) ? body.session_ids.filter((v): v is string => typeof v === 'string').slice(0, 1000) : undefined;
  // Awake time: a read makes no progress while this machine sleeps (lib/sleep-ledger.ts).
  if (stalled && awakeBetween(stalledAt, Date.now()) > STALLED_HOLD_MS) {
    log.session.warn('archive sender repair: a session read never ended; the next call goes ahead', { heldMs: Date.now() - stalledAt });
    stalled = null;
  }
  if (repairRunning || stalled) {
    res.status(409).json({ error: 'busy', message: repairRunning ? 'A repair call is running: wait for its answer, then go on from its next.' : 'A session read of the last call is still running on its host: ask again in a minute.' });
    return;
  }
  repairRunning = true;
  try {
    const { buildSessionTranscript } = await import('../../core/session-projection.js');
    const { getSessionByClaudeId } = await import('../../core/session-tracker.js');
    const { writeTranscriptCacheIf, pushProjectionToCloud } = await import('../../core/projection-cache.js');
    const { engineCaps } = await import('../../core/agents/engine-registry.js');
    const { handOverMarks } = await import('../../core/session-channel/handover-marks.js');
    const result = await repairArchiveSenders({
      backupDir, dryRun,
      ...(typeof body.after === 'string' ? { after: body.after } : {}),
      ...(sessionIds ? { sessionIds } : {}),
      ...(num(body.limit, REPAIR_MAX_LIMIT) ? { limit: num(body.limit, REPAIR_MAX_LIMIT)! } : {}),
      ...(num(body.budget_ms, 120_000) ? { budgetMs: Math.max(1_000, num(body.budget_ms, 120_000)!) } : {}),
    }, {
      build: (sid) => buildSessionTranscript(sid),
      sessionOf: async (sid) => {
        const record = await getSessionByClaudeId(sid);
        if (!record) return undefined;
        // As the export sweep leaves them: a hand-over in flight is its host's to read, and another
        // engine's journal is read whole and holds no scheduler fire.
        const skip = (handOverMarks() ?? []).some((m) => m.sid === sid) ? 'handedOver' as const
          : engineCaps(record.engine).historySource === 'acp-journal' ? 'otherEngine' as const : undefined;
        return { status: record.process_status, ...(skip ? { skip } : {}) };
      },
      writeIf: writeTranscriptCacheIf,
      push: (sid, data) => pushProjectionToCloud('transcript-upsert', { sid, data }),
      // The read is still running on its host: no other call starts one before it ends.
      onStalled: (read) => {
        const held = read.then(() => undefined, () => undefined).finally(() => { if (stalled === held) stalled = null; });
        stalled = held;
        stalledAt = Date.now();
      },
    });
    log.session.info('archive sender repair', {
      dryRun, scanned: result.scanned, read: result.read, rowsChanged: result.rowsChanged, files: result.changed.length,
      unreadable: result.unreadable.length, changedMeanwhile: result.changedMeanwhile.length, stalledOn: result.stalledOn, done: result.done,
    });
    res.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.startsWith('backupDir is inside')) {
      res.status(400).json({ error: 'bad_backup_dir', message: 'backup_dir is inside Walnut\'s own folder: name a folder outside it.' });
      return;
    }
    log.session.warn('archive sender repair failed', { error: message });
    res.status(500).json({ error: 'repair_failed', message });
  } finally {
    repairRunning = false;
  }
});
