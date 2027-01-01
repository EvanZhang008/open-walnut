/**
 * Keeps every host's read copy fresh (host-slice.ts): a round of pushes after task, session,
 * request and Board changes (DaemonConnection.pushHostSliceOnChange builds a copy only when
 * something it holds changed), and at once for a session's start.
 */

import { log } from '../logging/index.js';

/** Moves on every event that changes an input no store generation counts (a Board, the config, a rename). */
let eventGen = 0;
export function hostSliceEventGeneration(): number { return eventGen; }

let syncStarted = false;
/** A round waits for this much quiet after the last change: a task_update fires several events. */
const PUSH_QUIET_MS = 1_000;
/** No change waits longer than this for its round, and rounds are at least this far apart. */
const PUSH_DEBOUNCE_MS = 3_000;
/**
 * The round task churn asks for (pushHostSliceOnChangeToAllHosts): a trailing debounce held to
 * the old bounds. A round runs once the changes have been quiet PUSH_QUIET_MS, no sooner than
 * PUSH_DEBOUNCE_MS after the last round, and no later than PUSH_DEBOUNCE_MS after the first change
 * it carries. Until 2026-12-14 the first change armed a fixed 3 s timer, so a burst that began
 * just before it fired took two rounds, and an isolated change waited the full 3 s.
 */
const round = {
  pending: false,
  quietDone: false,
  quiet: null as ReturnType<typeof setTimeout> | null,
  cap: null as ReturnType<typeof setTimeout> | null,
  gap: null as ReturnType<typeof setTimeout> | null,
};
function unrefd(t: ReturnType<typeof setTimeout>): ReturnType<typeof setTimeout> { t.unref?.(); return t; }

function armRound(): void {
  if (!round.pending) {
    round.pending = true;
    round.cap = unrefd(setTimeout(runRound, PUSH_DEBOUNCE_MS));
  }
  round.quietDone = false;
  if (round.quiet) clearTimeout(round.quiet);
  round.quiet = unrefd(setTimeout(() => {
    round.quiet = null;
    round.quietDone = true;
    if (!round.gap) runRound();
  }, PUSH_QUIET_MS));
}

function runRound(): void {
  if (!round.pending) return;
  round.pending = false;
  round.quietDone = false;
  if (round.quiet) { clearTimeout(round.quiet); round.quiet = null; }
  if (round.cap) { clearTimeout(round.cap); round.cap = null; }
  if (round.gap) clearTimeout(round.gap);
  round.gap = unrefd(setTimeout(() => {
    round.gap = null;
    if (round.pending && round.quietDone) runRound();
  }, PUSH_DEBOUNCE_MS));
  void import('../providers/daemon-connection.js')
    .then(({ pushHostSliceOnChangeToAllHosts }) => pushHostSliceOnChangeToAllHosts())
    .catch((err) => log.session.warn('host slice: re-push failed', { error: err instanceof Error ? err.message : String(err) }));
}

/** Sessions a status change already checked, so one no copy lists (past its cap, say) costs one look, not one per change. */
const checkedForStatus = new Map<string, number>();
/**
 * A session looked at is looked at again after this: one too old for a copy then may be resumed
 * later, and task churn no longer builds a remote copy every round to bring it in (host-slice-pace.ts
 * changeRoundWaitMs), so this look is what pushes its host.
 */
const STATUS_RECHECK_MS = 60_000;

/**
 * A session's host learns about it at once, not after the debounce: the host answers
 * the session's `walnut` calls while this server is away only once its copy names the
 * session, and the Mac may go away right after the start (2026-10-23, tests/fleet).
 * A start that knows its session's id (task start, quick start, a lane, a rewind)
 * writes the record, host and task included, before `session:started`, and an ACP
 * start writes it on establish, before the event too, so the copy pushed then names
 * them. A CLI start without an id writes the record at the CLI's init line; the
 * session's first `session:status-changed` follows that write and pushes while no
 * copy names the session yet.
 */
async function pushStartingSession(event: { name: string; data: unknown }): Promise<void> {
  const d = (event.data ?? {}) as { sessionId?: string; claudeSessionId?: string; host?: string };
  const sid = d.claudeSessionId || d.sessionId;
  const started = event.name === 'session:started';
  if (!started && (!sid || Date.now() - (checkedForStatus.get(sid) ?? -Infinity) < STATUS_RECHECK_MS)) return;
  const [{ getSessionByClaudeId }, { pushHostSliceToHost, hostSliceNamesSession }, { inHostCopy, normalizeHostKey }] = await Promise.all([
    import('./session-tracker.js'),
    import('../providers/daemon-connection.js'),
    import('./host-slice.js'),
  ]);
  if (started) {
    // A CLI start names its host (none: this machine) and no id; an ACP start only its id.
    const host = d.host ?? (sid ? (await getSessionByClaudeId(sid))?.host : undefined);
    pushHostSliceToHost(normalizeHostKey(host));
    return;
  }
  if (!sid || hostSliceNamesSession(sid)) return;
  if (checkedForStatus.size >= 2_000) checkedForStatus.clear();
  checkedForStatus.set(sid, Date.now());
  const record = await getSessionByClaudeId(sid);
  if (record && inHostCopy(record, Date.now())) pushHostSliceToHost(normalizeHostKey(record.host));
}

/** A field of this session its host reads by itself changed (a person's Stop, whose task it is): its host's copy goes now. */
export function pushHostSliceForSession(sid: string): void {
  if (!syncStarted) return;
  void (async () => {
    const [{ getSessionByClaudeId }, { pushHostSliceToHost }, { normalizeHostKey }] = await Promise.all([
      import('./session-tracker.js'), import('../providers/daemon-connection.js'), import('./host-slice.js')]);
    const record = await getSessionByClaudeId(sid);
    if (record) pushHostSliceToHost(normalizeHostKey(record.host), { urgent: true });
  })().catch((err) => log.session.warn('host slice: push for a session failed', { sessionId: sid, error: err instanceof Error ? err.message : String(err) }));
}

/** How long a switch waits for the old host to know the session it replaces is no longer the task's. */
const LEAVE_COPY_MS = 5_000;

/**
 * `sid` was just taken from its task (a switch or a move, archived, before its CLI is stopped): its host is
 * told first. That host answers for this Walnut while this server restarts, from its copy; one that still
 * names the session starts it again with whatever comes for the task, which runs elsewhere by then.
 * Never throws; a host that could not be told keeps the wait short, and gets the copy with the next round.
 */
export async function takeSessionFromHostCopy(sid: string): Promise<boolean> {
  try {
    const [{ getSessionByClaudeId }, { takeFromHostCopy }, { inHostCopy, normalizeHostKey }] = await Promise.all([
      import('./session-tracker.js'), import('../providers/daemon-connection.js'), import('./host-slice.js')]);
    const record = await getSessionByClaudeId(sid);
    if (!record || inHostCopy(record, Date.now())) return false;
    const host = normalizeHostKey(record.host);
    const told = await takeFromHostCopy(host, sid, LEAVE_COPY_MS);
    if (!told) log.session.warn('host slice: the host does not know yet that a session was replaced', { sessionId: sid, host });
    return told;
  } catch (err) {
    log.session.warn('host slice: the host could not be told that a session was replaced', { sessionId: sid, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
}

export function ensureHostSliceSync(): void {
  if (syncStarted) return;
  syncStarted = true;
  void import('./event-bus.js').then(({ bus }) => {
    bus.subscribe('host-slice', (event) => {
      if (event.name === 'session:started' || event.name === 'session:status-changed') {
        void pushStartingSession(event).catch((err) => log.session.warn('host slice: push for a starting session failed', { error: err instanceof Error ? err.message : String(err) }));
      }
      // A task or session write moves its store's generation; the rest move this one.
      if (!event.name.startsWith('task:') && event.name !== 'session:status-changed') eventGen += 1;
      // The rest of the burst (the task's link, its phase) still rides the debounce.
      armRound();
    // config:changed: the hints each session's replyTail carries.
    }, { global: true, interest: ['task:', 'session:started', 'session:status-changed', 'session:renamed', 'session-request:', 'board:changed', 'config:changed'] });
  });
  // A host marked shared (or no longer) in the settings: its copy loses or gains the local tasks now, not
  // behind the size pace (host-slice-pace.ts, up to 3 minutes). Only for the setting, never for each change of a local task.
  void import('./replication/host-private.js').then(({ onHostPrivacyChange }) => onHostPrivacyChange((moved) => {
    if (!moved.hosts) return;
    eventGen += 1;
    void import('../providers/daemon-connection.js').then(({ pushHostSliceToAllHosts }) => pushHostSliceToAllHosts({ urgent: true })).catch(() => {});
  })).catch(() => {});
}
