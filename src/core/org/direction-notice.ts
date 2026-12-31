/**
 * A leader that is not a worker's own leader gives that worker direction: the worker's leader hears
 * it at once, in one line (who, what, the request id). Behind the experimental switch
 * leader_hears_outside_direction (experimental.ts); off, the VP's paced team note alone tells it.
 *
 * 2026-12-08: one VP relayed a new decision of Main's straight to another VP's worker
 * (rq-cdc6e022e63c). The worker's VP never heard: its team note holds an outside ask up to an hour
 * (team-note.ts TEAM_NOTE_GAP_MS), and that message was delivered by the host itself, where no
 * ask was recorded at all. Nine minutes later the VP undid the step Main had allowed, by the old
 * decision, and redid it a minute after; the user read four messages about one step.
 *
 *   who       the sender is a leader (Main, a VP, a Director, a Pure leader, or a task with an open subtask) outside the
 *             worker's leader's own line: never the leader itself, nor one of its own team
 *             (that is the team working), nor the worker's own subtask
 *   leader    the worker's parent task; a top-level team task's is its project's VP (team-asks.ts teamOf)
 *   what      a peer note only: a reply answers the worker's own ask, and Walnut's notices hand no work
 *   how       into a turn the leader runs now: a Walnut notice delivered at once (wake=true), one row
 *             per message (its id is the message's). A leader between turns: held as a batched quiet
 *             notice (DIRECTION_BATCH, sessions/quiet-notes.ts), so it rides the leader's next message,
 *             or goes on its own once 10 wait or the oldest waited 15 minutes: a same-host task's
 *             message goes in by the host alone and carries nothing the server holds, so the lap's
 *             clock bounds the wait. 2026-12-12 (the org reflection): one sender's direction to two
 *             grandchildren reached their parent as 42 notices in a day, about 18 lone wakes in an
 *             hour, each turn only an agent-ack.
 *
 * Every way a peer note enters a session calls it through noteTeamAsk (team-asks.ts): the server's
 * queue (session-message-queue.ts), a start that carries a message (task-start.ts), and a host's own
 * delivery, read off its journal (offline-handover.ts). The team note then leaves such an ask out
 * for the same leader: it was told already. Ratchet: tests/core/org/direction-notice.test.ts.
 */
import { createHash } from 'node:crypto';
import { log } from '../../logging/index.js';
import type { Task } from '../types.js';
import { leadsProject } from '../inbox-project.js';
import { leadsOthers, type LeaderTask } from './leads-others.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { QUIET_NOTE_KEY } from '../sessions/held-notices-store.js';
import { QUIET_NOTES_OUTCOME } from '../sessions/quiet-notes.js';

export const DIRECTION_NOTICE_SOURCE = 'direction-notice';
const GIST_MAX = 200;
/** The held notice's key: one per leader session, every worker's direction in it. */
export const DIRECTION_HELD_KEY = `${QUIET_NOTE_KEY}direction`;
/** A held batch goes on its own after this long or this many (held-notices-store.ts batchDue). */
export const DIRECTION_BATCH = { afterMs: 15 * 60_000, count: 10 } as const;


type OrgTask = Pick<Task, 'id' | 'title' | 'phase' | 'parent_task_id' | 'org_role' | 'plugin_only' | 'project' | 'org_leads'>;

const open = (t: OrgTask | undefined): t is OrgTask => !!t && t.phase !== 'COMPLETE';

/** The task and every task under it by parent links. */
function lineOf(rootId: string, tasks: readonly OrgTask[]): Set<string> {
  const kids = new Map<string, string[]>();
  for (const t of tasks) if (t.parent_task_id) kids.set(t.parent_task_id, [...(kids.get(t.parent_task_id) ?? []), t.id]);
  const out = new Set<string>([rootId]);
  const stack = [rootId];
  while (stack.length) for (const k of kids.get(stack.pop()!) ?? []) if (!out.has(k)) { out.add(k); stack.push(k); }
  return out;
}

/** A leader (leads-others.ts, the one rule): the main agent, a VP, a Director or Pure leader, or a task that leads an open subtask. */
export function isLeader(task: OrgTask & LeaderTask, tasks: readonly OrgTask[]): boolean {
  return leadsOthers(task, tasks.some((t) => t.parent_task_id === task.id && t.phase !== 'COMPLETE'));
}

/**
 * The leader to tell of `from`'s note to `to`, or null when there is none to tell. `teamLead` is the
 * VP whose team holds `to` and that team's ids (team-asks.ts teamOf), for a top-level team task.
 */
export function directionLeadOf<T extends OrgTask>(
  tasks: readonly T[], from: T | undefined, to: T | undefined,
  teamLead?: { lead: T; team: ReadonlySet<string> } | null,
): T | null {
  if (!open(from) || !open(to) || from.id === to.id) return null;
  // Main and the VPs are told by their own org channels; a plugin's own task is no one's team.
  if (to.org_role === 'main' || to.org_role === 'lead' || to.plugin_only) return null;
  const parent = to.parent_task_id ? tasks.find((t) => t.id === to.parent_task_id) : undefined;
  const lead = parent ?? teamLead?.lead;
  if (!open(lead) || lead.id === from.id) return null;
  // The leader's own line (and a VP's whole team) talking among itself is the team working.
  if (lineOf(lead.id, tasks).has(from.id)) return null;
  if (teamLead?.lead.id === lead.id && teamLead.team.has(from.id)) return null;
  // A VP's team is every task of the projects it leads, its own subtasks or not (org-tree.ts).
  if (!from.org_role && from.project !== undefined && leadsProject(lead, from.project)) return null;
  if (!isLeader(from, tasks)) return null;
  return lead;
}

/** One line of what the note said: its title, else its first words. */
export function directionGist(title: string, words: string): string {
  const line = (title.trim() || words.split('\n').map((l) => l.trim()).find(Boolean) || '').replace(/\s+/g, ' ');
  return line.length > GIST_MAX ? `${line.slice(0, GIST_MAX - 1)}…` : line;
}

/** The note's words (English: the models read them). Exported for tests. */
export function directionNoticeText(p: {
  from: Pick<Task, 'id' | 'title'>; to: Pick<Task, 'id' | 'title'>; gist: string; requestId?: string; atMs: number;
}): string {
  const at = `${new Date(p.atMs).toISOString().slice(11, 16)} UTC`;
  const what = p.gist ? `: "${p.gist}"` : '';
  const ask = p.requestId ? `, request ${p.requestId}` : '';
  return `"${p.from.title}" (${p.from.id}) gave your worker "${p.to.title}" (${p.to.id}) direction directly, not through you, `
    + `at ${at}${ask}${what}. Read it (task_history ${p.to.id}) before you direct that worker on the same matter. No reply needed.`;
}

/** One held direction notice: its line (directionNoticeText) and the batch rule it goes by. */
export interface DirectionPart {
  at: number;
  /** Held once by it: the message on that leader. */
  mid: string;
  /** The worker that was given direction. */
  task: string;
  text: string;
  batch: { afterMs: number; count: number };
}

/** The held notice the leader reads: each direction its workers were given from outside its line. */
export function renderDirections(parts: readonly DirectionPart[], dropped = 0): string {
  const count = parts.length === 1 ? 'Once' : `${parts.length} times`;
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut', outcome: QUIET_NOTES_OUTCOME, note: 'direction your workers were given from outside your line, batched: not a request' },
    body: `${count} a leader outside your line gave a worker of yours direction directly, held instead of starting a turn each`
      + `${dropped > 0 ? ` (${dropped} older one${dropped === 1 ? '' : 's'} could not be kept: read the workers' histories)` : ''}. `
      + 'Read each before you direct that worker on the same matter; nothing waits on an answer. '
      + 'Unless it changes what you must do now, answer with the agent-ack line alone.\n\n'
      + parts.map((p) => `- ${p.text}`).join('\n'),
  });
}

/**
 * Should the notice wait for the leader's next message: the server keeps held notes here, and the
 * leader's session is alive between turns (idle with its process, or running only background work).
 * A turn that runs may direct that worker before it ends, and a stopped session is resumed for it
 * (the held-notes lap never starts a stopped session for a batch alone): both hear now. Never throws:
 * unknown goes now.
 */
async function holdsForLater(rec: import('../types.js').SessionRecord): Promise<boolean> {
  try {
    const { storeOpened } = await import('../sessions/held-notices-store.js');
    if (!storeOpened()) return false;
    const sid = rec.claudeSessionId;
    const { sessionRunner } = await import('../../providers/claude-code-session.js');
    if (rec.process_status === 'running') return sessionRunner.onlyBackgroundRuns(sid);
    // A session another host runs: its host reports its status (an idle one is alive there).
    const { execHostOf } = await import('../sessions/session-row-owner.js');
    if (rec.process_status !== 'idle' || !(execHostOf(rec) !== undefined || sessionRunner.holdsLiveSession(sid))) return false;
    const { turnRunning } = await import('../sessions/cold-hold.js');
    return !(await turnRunning(sid, rec.process_status));
  } catch {
    return false;
  }
}

export interface DirectionSend {
  fromTaskId: string;
  to: Task;
  title: string;
  words: string;
  requestId?: string;
  /** The delivered message's id: the notice is told once per message. */
  messageId?: string;
  atMs?: number;
}

/** The switch (experimental.ts leader_hears_outside_direction). Never throws: unread is off. */
export async function directionNoticeOn(): Promise<boolean> {
  try {
    const { getConfig } = await import('../config-manager.js');
    const { experimentalEnabled } = await import('../experimental.js');
    return experimentalEnabled((await getConfig({ view: true })).experimental, 'leader_hears_outside_direction');
  } catch {
    return false;
  }
}

/** Tell the worker's leader of a leader's direction it was not on. Returns the leader told. Never throws. */
export async function noticeDirection(
  tasks: readonly Task[], send: DirectionSend, teamLead?: { lead: Task; team: ReadonlySet<string> } | null, orgOn = true,
): Promise<string | null> {
  try {
    const from = tasks.find((t) => t.id === send.fromTaskId);
    const lead = directionLeadOf(tasks, from, send.to, teamLead);
    if (!lead || !from) return null;
    // The org is off (org-enabled.ts): Main and the VPs are woken by nothing; a plain parent still hears.
    if (!orgOn && (lead.org_role === 'main' || lead.org_role === 'lead')) return null;
    // The whole text loses its codes first: a code's label may sit on another line than the code.
    const { withoutCredentials } = await import('../credential-text.js');
    const gist = directionGist(withoutCredentials(send.title), withoutCredentials(send.words));
    const text = directionNoticeText({ from, to: send.to, gist, requestId: send.requestId, atMs: send.atMs ?? Date.now() });
    const key = send.messageId || `${from.id}|${send.to.id}|${send.requestId ?? ''}|${gist}`;
    // One row per message: the same delivery read again (a drain retried) merges into the row still queued.
    const messageId = `qm-dir-${createHash('sha256').update(`${key}|${lead.id}`).digest('hex').slice(0, 24)}`;
    const { leadSession } = await import('./org-store.js');
    const target = await leadSession(lead.id);
    if (!target) return null; // no session to tell: the VP's team note keeps the ask
    // A machine without the write permission wakes no session (leader switch): the team note keeps it.
    const { leaderPermitActive, outwardDoorRefusal } = await import('../leader/switch/doors.js');
    if (leaderPermitActive() && outwardDoorRefusal('session-wake', `direction:${messageId}`)) return null;
    // A replay right after boot is told apart from a new one only once the held file is read.
    const { storeLoading } = await import('../sessions/held-notices-store.js');
    const loading = storeLoading();
    if (loading) await loading;
    const sid = target.claudeSessionId;
    const { holdFoldedNotice, noteKnown, recordToldNow } = await import('../sessions/held-notices.js');
    const mid = `${messageId}@${sid}`;
    // Held before (and maybe delivered with a batch), or told at once: the same message read again tells nothing more.
    if (noteKnown(mid)) return lead.id;
    if (await holdsForLater(target)) {
      const part: DirectionPart = { at: send.atMs ?? Date.now(), mid, task: send.to.id, text, batch: { ...DIRECTION_BATCH } };
      await holdFoldedNotice<DirectionPart>(sid, DIRECTION_HELD_KEY, part, (parts, dropped) => renderDirections(parts, dropped), { now: part.at });
      void import('../sessions/cold-hold.js').then((m) => m.noteQuietHold()).catch(() => {});
      log.session.info('direction notice held', { sessionId: sid, fromTaskId: from.id, toTaskId: send.to.id, leadTaskId: lead.id, requestId: send.requestId ?? null, messageId });
      // Kept on disk and sent by the lap: told, so the VP's team note leaves it out.
      return lead.id;
    }
    const { createEnvelopeKit } = await import('../peers/envelope-kit.js');
    const kit = createEnvelopeKit();
    const envelope = kit.buildWalnutMessage({
      kind: 'notification',
      // Its outcome wakes the leader (sessions/wake-policy.ts NOTICE_WAKES): only into a turn it runs now.
      attrs: { from: 'Walnut', about: kit.sessionHandle(send.to.title, undefined) || 'worker', 'about-task': send.to.id, outcome: 'direction-elsewhere', note: 'automated Walnut notice' },
      body: text,
    });
    // Into the turn it runs now: that turn may direct the worker before it ends.
    const { deliverToSession } = await import('../sessions/session-send-core.js');
    const { delivery } = await deliverToSession(target, {
      busText: envelope, enqueueText: envelope, source: DIRECTION_NOTICE_SOURCE, taskId: lead.id, messageId,
      wakeReason: 'another leader gave its worker direction directly',
    });
    // Queued into the turn: known by its id from now, so a replay between turns holds it no more and a
    // replay in a turn tells it no more. One parked behind a prompt ('deferred') may still be cancelled unread.
    if (delivery === 'queued') await recordToldNow(mid, sid, messageId);
    log.session.info('direction notice told', { fromTaskId: from.id, toTaskId: send.to.id, leadTaskId: lead.id, requestId: send.requestId ?? null, messageId, delivery });
    // Parked behind the leader's permission prompt: not read yet, so the VP's team note keeps it too.
    return delivery === 'queued' ? lead.id : null;
  } catch (err) {
    log.session.info('direction notice not told', { fromTaskId: send.fromTaskId, toTaskId: send.to.id, error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
