/**
 * A session Walnut would resume by itself (after a restart, a recovery, a folder that moved) on the
 * server's own machine, which is no Mac, when its task strongly needs a Mac's tools (a tag, an iOS
 * folder, a Mac-only command its title names: hosts/mac-tools-place.ts macToolsNeed). Walnut does not
 * resume it there: its queued messages wait, and the session says why once, naming the Macs that
 * task_move could take it to. A person's send, or the session's own flow, goes on as before: the
 * host was theirs to keep (2026-11-29 review: a recovery skipped the Mac rule).
 *
 * The SESSION_SEND sources and what each does here are WALNUT_RESUME_SOURCES (Walnut's own resume,
 * held) and every other source (delivered); tests/core/hosts/mac-tools-place-ratchet.test.ts holds
 * each SESSION_SEND source in src/ to one of the two.
 */
import { log } from '../../logging/index.js';
import { bus, EventNames } from '../event-bus.js';
import { thisMachine } from '../own-machine.js';
import { defaultMacHostsDeps, macHostsFor, macToolsHead, macToolsMustLeave, macToolsNeed, type MacCandidate, type MacHostsDeps } from '../hosts/mac-tools-place.js';

/** The sends that resume a session by Walnut's own choice: held for Mac-tools work on a server that is no Mac. */
export const WALNUT_RESUME_SOURCES: ReadonlySet<string> = new Set(['auto-recover', 'restart', 'recovery', 'folder-moved']);

/**
 * Why Walnut does not resume this session by itself here, or null: its host is the server's own
 * machine, which is no Mac, and its task strongly needs a Mac's tools.
 */
export async function macToolsResumeHold(
  record: { host?: string | null; taskId?: string | null; cwd?: string | null },
  deps: MacHostsDeps = defaultMacHostsDeps(),
): Promise<string | null> {
  if (!record.taskId || !macToolsMustLeave(record.host)) return null;
  const { getTask } = await import('../task-manager.js');
  const task = await getTask(record.taskId).catch(() => null);
  if (!task) return null;
  const need = macToolsNeed([task.title, task.description ?? ''].join('\n'), record.cwd ?? task.cwd ?? undefined, task.tags ?? [], task.title);
  if (!need?.strong) return null;
  const { candidates } = await macHostsFor({}, deps).catch(() => ({ candidates: [] as MacCandidate[] }));
  const macs = candidates.length
    ? `task_move takes it to a Mac: ${candidates.map((c) => `${c.label}${c.why ? ` (${c.why})` : ''}`).join(', ')}`
    : 'no host Walnut knows is a Mac';
  return `Walnut did not resume this on ${thisMachine()} by itself: ${macToolsHead(need.why)} Its messages wait; a message of yours goes on with it here, or ${macs}.`;
}

/** Sessions already told this run: a resume source that fires again says nothing new. */
const told = new Set<string>();

/** Whether this send is a resume Walnut holds (macToolsResumeHold); says why once per session. */
export async function macToolsResumeHeld(sessionId: string, source: string | undefined): Promise<boolean> {
  if (!source || !WALNUT_RESUME_SOURCES.has(source)) return false;
  const { getSessionByClaudeId } = await import('../session-tracker.js');
  const record = await getSessionByClaudeId(sessionId).catch(() => null);
  if (!record) return false;
  const why = await macToolsResumeHold(record).catch(() => null);
  if (!why) return false;
  log.session.info('mac tools: a resume by Walnut is held on a server that is no Mac', { sessionId, taskId: record.taskId, source });
  if (!told.has(sessionId)) {
    told.add(sessionId);
    bus.emit(EventNames.SESSION_SYSTEM_EVENT, { sessionId, ...(record.taskId ? { taskId: record.taskId } : {}), variant: 'info' as const, message: why },
      ['main-ai'], { source: 'mac-tools-hold', urgency: 'urgent' });
  }
  return true;
}
