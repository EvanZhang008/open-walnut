/**
 * The work a move left on a host it could not reach, brought when that host answers again.
 *
 * A move off a lost host (sessions/host-lost.ts) goes on with Walnut's copy of the conversation and
 * no file: the task directory, its commits and its uncommitted changes stay there. Until 2026-12-30
 * nothing fetched them later. Now the move marks the session it left (`SessionRecord.workLeft`), and
 * each connect of that host brings what the marked sessions' tasks hold there:
 *
 *   - to the host the task runs on now (which its user chose since), never to another;
 *   - into a folder of its own under the task's directory (`from-<host>`), beside what the task made
 *     meanwhile: nothing there is replaced or merged, and nothing on the old host is changed;
 *   - once: the task's session is told what came and where, and the mark goes. A run that fails or is
 *     cut off keeps the mark, so a later try or the next connect does it again.
 *
 * It waits for the old session's end (its host ends it first when it returns, session-stop.ts), so
 * nothing is packed while a process there still writes.
 */
import { randomUUID } from 'node:crypto';
import { log } from '../../logging/index.js';
import { errClause } from '../../utils/format.js';
import type { OwedFiles } from '../sessions/task-record-types.js';
import type { SessionRecord } from '../types.js';
import { thisMachine } from '../own-machine.js';
import { LOCAL_HOST, normalizeHost } from './planner.js';
import { interruptedByShutdown } from '../server-stopping.js';
import { homeWritesStopped } from '../../lib/leader-clocks.js';
import { releaseMoveLater } from './release-later.js';
import { bringMemory, tellMemory } from './left-memory.js';

/** Tries again by itself after a connect: the old session is still ending, a move runs, a copy failed. */
const AGAIN_MS = 2 * 60_000;
const AGAIN_MAX = 5;

const label = (h: string): string => (h === LOCAL_HOST ? thisMachine() : h);

/** `kept`: the mark stays for another connect (a finished task, a revoked host); `later`: tried again soon. */
export type FetchOutcome = 'brought' | 'nothing' | 'dropped' | 'kept' | 'later';

const running = new Set<string>();
/** Asked for while a round of that host ran: a session marked since its list was read gets a round of its own. */
const asked = new Set<string>();

/** Bring what every marked session of `host` left there. Never throws; what has to wait is tried again. */
export async function fetchLeftWork(host: string, tries = 0): Promise<Record<string, FetchOutcome>> {
  const out: Record<string, FetchOutcome> = {};
  if (running.has(host)) { asked.add(host); return out; }
  running.add(host);
  asked.delete(host);
  try {
    const { listSessionsWithWorkLeft } = await import('../session-tracker.js');
    // One at a time: each packs and copies over the same link.
    for (const row of await listSessionsWithWorkLeft(host)) {
      out[row.claudeSessionId] = await fetchOne(row).catch((err: unknown) => {
        // The mark stays: the next server fetches it at that host's connect.
        if (interruptedByShutdown(err)) return 'kept' as const;
        log.session.warn('left work: it was not brought; it is tried again', { sessionId: row.claudeSessionId, taskId: row.taskId, host, error: errClause(err) });
        // Each failed try may leave a folder it had begun: after a few, only the host's next connect tries again.
        return (row.workLeft?.unfinished?.length ?? 0) >= 2 ? 'kept' as const : 'later' as const;
      });
    }
  } catch (err) {
    if (interruptedByShutdown(err)) return out;
    log.session.warn('left work: a host came back and what was left there could not be looked up', { host, error: errClause(err) });
  } finally {
    running.delete(host);
  }
  if (asked.delete(host)) return { ...out, ...await fetchLeftWork(host, tries) };
  if (Object.values(out).includes('later') && tries < AGAIN_MAX) setTimeout(() => { if (!homeWritesStopped()) void fetchLeftWork(host, tries + 1); }, AGAIN_MS).unref?.();
  return out;
}

/** What the task's page shows of them (Task.owed_files), while they are the ones of this host. */
async function show(old: SessionRecord, o: Partial<OwedFiles> | null): Promise<void> {
  if (!old.taskId) return;
  const from = normalizeHost(old.host);
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(old.taskId, (cur) => (cur.owed_files?.from_host === from
    ? { owed_files: o && { ...cur.owed_files, ...o } } : null), { source: 'left-work', emitEvent: true }).catch(() => {});
}

/** A move just left `host`: when that host is back already, its connect came before the mark, so this looks now. */
export async function fetchLeftWorkIfBack(host: string): Promise<void> {
  const { getConnectedDaemonConnection } = await import('../../providers/daemon-connection.js');
  if (getConnectedDaemonConnection(host)) await fetchLeftWork(host);
}

async function fetchOne(old: SessionRecord): Promise<FetchOutcome> {
  const { getTask } = await import('../task-manager.js');
  const { updateSessionRecord } = await import('../session-tracker.js');
  const { taskConversation } = await import('../sessions/task-session-claim.js');
  const { isSwitching } = await import('../sessions/switch-flight.js');
  const { revokedWhy } = await import('../session-channel/revoked-hosts.js');
  const from = normalizeHost(old.host);
  const done = () => updateSessionRecord(old.claudeSessionId, { workLeft: undefined });
  const task = old.taskId ? await getTask(old.taskId).catch(() => null) : null;
  if (!task) { await done(); return 'dropped'; }
  // A finished task needs nothing brought; reopened, the next connect brings it.
  if (task.phase === 'COMPLETE') return 'kept';
  const now = await taskConversation(task.id);
  if (!now || isSwitching(task.id)) return 'later';
  const to = normalizeHost(now.host);
  // It went back to that host: it works on the originals.
  if (to === from) { await done(); await show(old, null); return 'dropped'; }
  if (revokedWhy(from, 'Nothing was brought') || revokedWhy(to, 'Nothing was brought')) return 'kept';
  if (old.stopRequest?.state === 'pending' || (old.hostLost && !old.hostLost.endedAt)) return 'later';

  let mark = old.workLeft!;
  // Copied already, and only the word of it did not go out: the copy is where the task runs still.
  if (mark.copied && mark.copied.host === to) return tell(old, task.id, now, mark.copied);
  const { moveTaskWork } = await import('./task-work.js');
  const ws = task.workspace && normalizeHost(task.workspace.host) === from ? (task.workspace.root ?? task.workspace.cwd) : undefined;
  const moveId = `xf-${randomUUID()}`;
  await show(old, { state: 'copying', words: 'Copying its files here' });
  // It tells the session itself, and never holds up the files: what fails is looked at again at the next connect.
  let memory: string | null = null;
  if (!mark.memory) {
    try {
      await bringMemory(old, now, task.id);
      mark = { ...mark, memory: new Date().toISOString() };
      await updateSessionRecord(old.claudeSessionId, { workLeft: mark });
    } catch (err) {
      if (interruptedByShutdown(err)) throw err;
      log.session.warn('left work: the memory of the old folder did not come', { sessionId: old.claudeSessionId, taskId: task.id, from, to, error: errClause(err) });
      memory = `Claude Code's memory of the old folder did not come (${errClause(err)}).`;
    }
  }
  let base: string | undefined;
  // On record as soon as something is put in it, so a crash leaves no folder nobody is told of.
  let begun: Promise<unknown> | undefined;
  const begin = async () => { if (base) await updateSessionRecord(old.claudeSessionId, { workLeft: { ...mark, unfinished: [...(mark.unfinished ?? []), { host: to, dir: base }] } }).catch(() => {}); };
  const work = await moveTaskWork({
    task, session: old, sourceHost: from, targetHost: to, moveId, under: `from-${from === LOCAL_HOST ? 'first-host' : from}`,
    ...(ws ? { ownRoots: [ws] } : {}),
    onBase: (dir) => { base = dir; },
    onApplying: () => { begun ??= begin(); },
  }).catch(async (err: unknown) => {
    // What it had set up stays: a folder somebody may have looked into is never removed. The session is told of it with the rest.
    await begun;
    if (interruptedByShutdown(err)) throw err;
    releaseMoveLater({ moveId, sourceHost: from, targetHost: to, waiting: [] });
    await show(old, { state: 'failed', words: `They did not come: ${errClause(err)}. Tried again by itself, and when that computer connects next.` });
    throw err;
  });
  await begun;
  releaseMoveLater({ moveId, sourceHost: from, targetHost: to, waiting: work.waiting });
  const arrived = { state: 'arrived' as const, arrived_at: new Date().toISOString() };
  // What an install, a build or the remote gives again is no loss.
  if (!work.pieces.length && work.files.stays.every((s) => s.again)) {
    if (memory) await tellMemory(now, task.id, `${label(from)} answers again. ${memory}`);
    await done();
    await show(old, { ...arrived, words: 'Nothing of its own was left there.' });
    log.session.info('left work: the host came back and holds nothing of the task\'s own', { taskId: task.id, from, to });
    return 'nothing';
  }
  const steps = work.pieces.filter((p) => p.steps).map((p) => `### ${p.dest}\n${p.steps}`);
  const half = (mark.unfinished ?? []).filter((u) => u.host === to).map((u) => u.dir);
  const copied: CopiedWork = {
    host: to, message_id: `qm-left-${moveId.slice(3)}`, words: [...work.summary, ...(memory ? [memory] : [])].join(' '), ...(work.pieces.length ? { dir: work.base } : {}),
    text: (!work.pieces.length
      ? `${label(from)} answers again. Nothing of what this task had left there was copied, and some of it may be yours: ${work.summary.join(' ')} It is still there: get what you need, or tell the user.`
      : `${label(from)} answers again. What this task had left there when it moved here is now on this host, beside your own work: ${work.summary.join(' ')}\n`
      + 'It is as it was there, so it may be older than what you made since: compare, and take over what is missing. Nothing of yours was changed, and the originals stay on '
      + `${label(from)}.${steps.length ? `\nSet these up first:\n${steps.join('\n')}` : ''}`)
      + (half.length ? `\nAn earlier try was cut off and left an unfinished copy in ${half.join(', ')}: remove it if you made nothing there.` : '')
      + (memory ? `\n${memory}` : ''),
  };
  // On record before it is told, so a restart or a refused message never copies it twice.
  await updateSessionRecord(old.claudeSessionId, { workLeft: { ...mark, copied } });
  // The task may have moved on while this copied: its next host gets it on a later try.
  const still = await taskConversation(task.id);
  if (!still || normalizeHost(still.host) !== to || isSwitching(task.id)) {
    await show(old, { state: 'waiting', words: 'It moved again while its files were copied: they go to where it runs now.' });
    return 'later';
  }
  log.session.info('left work: brought to where the task runs now', { taskId: task.id, from, to, pieces: work.pieces.length, applied: work.pieces.filter((p) => p.applied).length });
  return tell(old, task.id, still, copied);
}

type CopiedWork = NonNullable<NonNullable<SessionRecord['workLeft']>['copied']>;

/** The task's session hears what came, once; then the mark goes. */
async function tell(old: SessionRecord, taskId: string, to: SessionRecord, copied: CopiedWork): Promise<FetchOutcome> {
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
  const text = buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut', 'about-task': taskId, outcome: 'left-work-brought', note: 'automated Walnut status notice' },
    body: copied.text,
  });
  const { deliverToSession } = await import('../sessions/session-send-core.js');
  await show(old, { state: 'copying', words: 'Its files are here; its session is being told' });
  await deliverToSession(to, { busText: text, enqueueText: text, source: 'walnut-notify', taskId, messageId: copied.message_id });
  const { updateSessionRecord } = await import('../session-tracker.js');
  await updateSessionRecord(old.claudeSessionId, { workLeft: undefined });
  await show(old, { state: 'arrived', arrived_at: new Date().toISOString(), ...(copied.dir ? { dir: copied.dir } : {}), words: copied.words });
  return 'brought';
}
