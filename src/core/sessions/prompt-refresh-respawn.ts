/**
 * After a compaction, a long-lived session whose stored prompt is far behind moves onto its
 * current prompt: once its turn has ended and it stayed quiet, Walnut respawns its CLI with no
 * turn (the Restart path), keeping the conversation, and the new process runs on the current
 * default instructions.
 *
 * Why (2026-11-11, the org review): a resume replays the spawn-time prompt to keep its cache, and
 * prompt-refresh.ts gave that up only for an expired cache, which a busy node never reaches. The
 * Walnut VP, spawned 2026-10-24 on a 3 KB prompt, was restated about 33 KB of instructions after
 * each compaction (the hook's part, then a 31 KB notice in front of its next message), 4 to 6
 * times a day for weeks. The respawn writes the conversation to the cache once; it is tried right
 * after a compaction, where the conversation is smallest. Below MIN_REFRESH_DEBT_BYTES it waits for
 * an expired cache (`replayBuysNothing`), where the replay reads nothing back; from it on, see below.
 * A VP or lead still running in a repository always pays: the spawn
 * moves it to its own folder (org-own-folder.ts), which takes the repository's instruction files,
 * tens of thousands of tokens, off every later request (2026-11-12: the Walnut VP was judged
 * not worth it twice, at 429K and 286K of context, while each request carried about 62K of them).
 * So does any task session 4 KB or more behind (`restatementTooLarge`: 2026-11-21 for Main, a VP or a
 * lead, the Walnut VP restated 14 KB and 17 KB 98 minutes apart; 2026-12-11 for every other one, a
 * worker restated 27.1K characters at each of 16 compactions in 2.3 days).
 *
 * The leader builds the prompt (promptRefreshable). A host's own service asks it for its sessions'
 * (leader-prompt.ts, 2026-12-22); until then it judged their debt as none and respawned them only for
 * its hooks, on the stored prompt (2026-12-10, a VP and a Director on a dev host kept their 11-21
 * prompts; 12-22, a Pure leader kept a worker's prompt and hooks). With the leader away it still does.
 *
 * Decided once per compaction boundary (`SessionRecord.promptRefresh`). Never while anything could
 * be cut: only a live idle CLI on a clean turn end, quiet for QUIET_MS, with no prompt open, no
 * queued message, no quiet turn, no idle compaction armed (its own compaction comes first, and the
 * respawn after it is free), no work that outlives the turn (a background command or subagent, a
 * wakeup or a /loop it armed, outlivingWorkOf: a respawn would end it), a task not complete, and for an org node
 * an org that is on. Any send to the session meanwhile cancels it (that message carries the notice,
 * and the next turn end decides again). Primary only (server.ts). WALNUT_PROMPT_REFRESH=0 turns it
 * off with the cold-resume refresh; WALNUT_PROMPT_REFRESH_RESPAWN=0 turns off only this.
 */
import { judgedHereOnly } from './judge-of.js';
import { bus, EventNames, type BusEvent } from '../event-bus.js';
import { log } from '../../logging/index.js';
import type { SessionRecord, Task } from '../types.js';
import type { PromptCacheFacts } from './prompt-cache.js';
import { quietTurnRunning } from './quiet-turn.js';
import { hooksOfOtherRole, type LeaderPromptAnswer } from './leader-prompt.js';
import { sessionHooksVersion } from '../../providers/claude-session-settings.js';
import { statusQuestionPending } from './status-question.js';
import {
  nothingReadSinceCompaction, promptDebtBytes, promptRefreshable, replayBuysNothing, respawnableShape, restatementTooLarge,
} from './prompt-refresh.js';

/** How long a session stays quiet after its turn end before it is respawned. */
export const QUIET_MS = 20_000;
/** A side question still on its way at the quiet time's end is waited for this many more times. */
const ASKING_RETRIES = 3;

export interface PromptRefreshRespawnDeps {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer: (t: ReturnType<typeof setTimeout>) => void;
  quietMs: number;
  getSession: (sessionId: string) => Promise<SessionRecord | null>;
  saveSession: (sessionId: string, updates: Partial<SessionRecord>) => Promise<unknown>;
  getTask: (taskId: string) => Promise<Task | null>;
  /** What the live runner knows; `inTurn` null when it holds no runner for the session. */
  live: (sessionId: string) => { promptCache?: PromptCacheFacts; inTurn: boolean | null; outliving: number; asking: number };
  /** The turn-end status question is waiting for its quiet time or on its way. */
  statusQuestion: (sessionId: string) => boolean;
  /** Rows waiting in Walnut's queue for the session. */
  queued: (sessionId: string) => Promise<number>;
  /** The idle compaction has a timer set for the session. */
  idleCompactionArmed: (sessionId: string) => boolean;
  /** The org is off and this task is Main or a VP. */
  orgOffFor: (task: Task) => Promise<boolean>;
  /** Respawn on the current prompt; `stillWanted` is asked right before the old CLI is stopped.
   *  `folder`: respawn even with the prompt current, so the spawn moves it to its own folder.
   *  `hooks`: respawn even with the prompt current, so the new CLI runs this build's hooks. */
  respawn: (sessionId: string, stillWanted: () => boolean, opts: RespawnOpts) => Promise<'respawned' | 'not-due' | 'gave-way'>;
  /** The session's CLI runs another build's hooks (or one from before they were recorded): it reads them once, at start. */
  hooksBehind: (rec: SessionRecord) => boolean;
  /** A VP's or lead's session outside its own folder: its next spawn moves it (org-own-folder.ts). */
  folderDue: (rec: SessionRecord, task: Task) => Promise<boolean>;
  emitNote: (sessionId: string, taskId: string | undefined, message: string) => void;
  /** Re-read the user's profile and Reply language, which the default instructions read. */
  refreshInputs: () => Promise<void>;
  /** Bytes of the current default instructions the stored prompt lacks (prompt-refresh.ts). */
  debtBytes: (rec: SessionRecord, task: Task) => number;
  /** On a host's own service, which builds no prompt: what the leader says of this session (leader-prompt.ts), null while it is away. */
  leaderPrompt?: (rec: SessionRecord) => Promise<LeaderPromptAnswer | null>;
}

/**
 * What a respawn is for beyond a stale prompt: one type for every runner that takes it (a host's wrapper too).
 * `prompt`: the prompt the decision was made on, already built (the leader's answer on a host; null: it built none),
 * so nothing is asked a second time.
 */
export type RespawnOpts = { folder?: boolean; hooks?: boolean; prompt?: string | null };

type RunnerView = {
  promptCacheOf(id: string): PromptCacheFacts | undefined;
  isInTurn(id: string): boolean | null;
  outlivingWorkOf(id: string): readonly string[];
  controlRequestsPendingOf(id: string): number;
  respawnOnCurrentPrompt(id: string, stillWanted: () => boolean, opts?: RespawnOpts): Promise<'respawned' | 'not-due' | 'gave-way'>;
};

function defaultDeps(runner: RunnerView, idleArmed: (id: string) => boolean): PromptRefreshRespawnDeps {
  const quiet = Number(process.env.WALNUT_PROMPT_REFRESH_QUIET_MS);
  return {
    now: () => Date.now(),
    setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
    clearTimer: (t) => clearTimeout(t),
    quietMs: Number.isFinite(quiet) && quiet > 0 ? quiet : QUIET_MS,
    getSession: async (id) => (await import('../session-tracker.js')).getSessionByClaudeId(id),
    // Its own bookkeeping is no activity of the session's.
    saveSession: async (id, updates) => (await import('../session-tracker.js')).updateSessionRecordConditionally(id, updates, () => true, { preserveLastActiveAt: true }),
    getTask: async (id) => (await import('../task-manager.js')).getTask(id).catch(() => null),
    live: (id) => ({
      promptCache: runner.promptCacheOf(id),
      inTurn: runner.isInTurn(id),
      outliving: runner.outlivingWorkOf(id).length,
      asking: runner.controlRequestsPendingOf(id),
    }),
    statusQuestion: (id) => statusQuestionPending(id),
    queued: async (id) => {
      const { getQueue } = await import('../session-message-queue.js');
      return (await getQueue(id)).filter((m) => m.status === 'pending' || m.status === 'processing').length;
    },
    idleCompactionArmed: idleArmed,
    orgOffFor: async (task) => {
      const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
      return isOrgNode(task) && !(await isOrgEnabled());
    },
    respawn: (id, stillWanted, opts) => runner.respawnOnCurrentPrompt(id, stillWanted, opts),
    folderDue: async (rec, task) => (await import('./org-own-folder.js')).ownFolderMoveDue(rec, task).catch(() => false),
    hooksBehind: (rec) => hooksBehind(rec),
    emitNote: (sessionId, taskId, message) => {
      bus.emit(EventNames.SESSION_SYSTEM_EVENT, { sessionId, taskId, variant: 'info' as const, message },
        ['main-ai'], { source: 'prompt-refresh' });
    },
    debtBytes: (rec, task) => promptDebtBytes(rec, task),
    refreshInputs: async () => (await import('./prompt-inputs.js')).refreshPromptInputs(),
  };
}

/**
 * A CLI reads its hooks once, at start: one whose spawn recorded no hooks version, or another build's,
 * runs an older set of Walnut's checks until it is respawned. WALNUT_HOOKS_RESPAWN=0 turns this off.
 */
export function hooksBehind(rec: Pick<SessionRecord, 'appliedHooksVersion' | 'profile'>, current = sessionHooksVersion()): boolean {
  if (process.env.WALNUT_HOOKS_RESPAWN === '0') return false;
  // A slim profile (a router's lane) runs no hooks, so it records none: never behind.
  if (rec.profile?.slim) return false;
  return rec.appliedHooksVersion !== current;
}

/** The words of the timeline note when the session moved onto its current prompt (and folder). */
export function promptRefreshNote(debtBytes: number, folder = false): string {
  const kb = Math.round(debtBytes / 1024);
  if (folder) {
    return `Restarted this session in its own folder after its compaction, so no repository's instruction files load into every request${debtBytes > 0 ? `, and on its current instructions (its prompt lacked ${kb} KB of them)` : ''}; the conversation is kept.`;
  }
  return `Restarted this session on its current instructions after its compaction (its prompt lacked ${kb} KB of them); the conversation is kept.`;
}

/**
 * A session the respawn looks at: one on a prompt it may refresh, or (on a host's own service too,
 * 2026-12-05: two sessions there compacted on old hooks and were never looked at, as a replica
 * refreshes no prompt) one whose hooks are behind, respawned on its stored prompt.
 */
export function respawnDue(rec: SessionRecord, hooks: boolean): boolean {
  return promptRefreshable(rec) || (hooks && respawnableShape(rec));
}

/** Why a session's respawn is not done now, or null to do it. Pure; exported for tests. */
export function respawnSkipReason(input: {
  rec: SessionRecord | null;
  task: Task | null;
  boundary: string;
  live: { inTurn: boolean | null; outliving: number; asking: number };
  /** The turn-end status question has not been answered yet. */
  statusQuestion: boolean;
  queued: number;
  quietTurn: boolean;
  idleCompactionArmed: boolean;
  orgOff: boolean;
  /** Its CLI runs an older build's hooks, or the leader built its prompt: due on a host's own service too. */
  hooks?: boolean;
}): string | null {
  const { rec, task, live } = input;
  if (!rec || rec.archived || rec.supersededBy) return 'session-gone';
  if (rec.provider === 'embedded' || !respawnDue(rec, !!input.hooks)) return 'not-refreshable';
  if (rec.lastCompactUuid !== input.boundary) return 'newer-boundary';
  if (rec.promptRefresh?.compactUuid === input.boundary) return 'decided';
  // Only a live CLI between turns: a stopped one moves onto the current prompt at its next resume.
  if (rec.process_status !== 'idle') return `status-${rec.process_status}`;
  if (rec.pendingPermission) return 'prompt-open';
  if (rec.stopRequest?.state === 'pending') return 'stop-pending';
  // A context-full recovery resends what got no answer once its compaction ends.
  if (rec.contextRecovery?.state === 'compacting') return 'context-recovery';
  if (!task || task.phase === 'COMPLETE') return 'task-complete';
  if (input.orgOff) return 'org-off';
  if (live.inTurn !== false) return live.inTurn === null ? 'no-runner' : 'turn-running';
  if (live.outliving > 0) return 'work-outlives-turn';
  // A side question in flight (the turn-end status question, a person's /btw) dies with the CLI.
  if (input.statusQuestion || live.asking > 0) return 'asking';
  if (input.quietTurn) return 'quiet-turn';
  if (input.idleCompactionArmed) return 'idle-compaction-armed';
  if (input.queued > 0) return 'messages-queued';
  return null;
}

export class PromptRefreshRespawn {
  private readonly deps: PromptRefreshRespawnDeps;
  /** sessionId → the timer and the turn end it was set at. */
  private readonly timers = new Map<string, { timer: ReturnType<typeof setTimeout>; token: string; retries: number }>();
  /** Sessions being respawned now; a send to one takes it out, and the respawn gives way. */
  private readonly firing = new Set<string>();
  /** When a send to each session last came: one during a turn end's own reads still cancels it. */
  private readonly sentAt = new Map<string, number>();
  private stopped = false;

  constructor(deps: PromptRefreshRespawnDeps) {
    this.deps = deps;
  }

  handleEvent = (event: BusEvent): void => {
    const d = event.data as { sessionId?: string; isError?: boolean; interrupted?: boolean; teamActive?: boolean; backgroundActive?: boolean; sessionIds?: string[] };
    switch (event.name) {
      case EventNames.SESSION_RESULT:
        if (!d.sessionId) return;
        if (d.isError || d.interrupted || d.teamActive || d.backgroundActive) { this.cancel(d.sessionId, 'turn-not-clean'); return; }
        void this.onTurnEnd(d.sessionId, this.deps.now()).catch((err) => log.session.warn('prompt refresh: turn end failed', {
          sessionId: d.sessionId, error: err instanceof Error ? err.message : String(err),
        }));
        return;
      case EventNames.SESSION_ERROR:
        if (d.sessionId) this.cancel(d.sessionId, 'session-error');
        return;
      case EventNames.SESSION_SEND:
        if (d.sessionId) { this.cancel(d.sessionId, 'send'); this.firing.delete(d.sessionId); this.sentAt.set(d.sessionId, this.deps.now()); }
        return;
      case EventNames.SESSION_DELETED:
        for (const id of d.sessionIds ?? (d.sessionId ? [d.sessionId] : [])) { this.cancel(id, 'deleted'); this.sentAt.delete(id); }
        return;
    }
  };

  /**
   * A clean turn end of a session that compacted: set the quiet timer. Everything is decided when
   * it fires, from the record then: the CLI writes the boundary just before the result of a
   * `/compact` turn, and the record learns it a moment after the result.
   */
  async onTurnEnd(sessionId: string, endedAt = this.deps.now()): Promise<void> {
    if (this.stopped || process.env.WALNUT_PROMPT_REFRESH_RESPAWN === '0') return;
    const rec = await this.deps.getSession(sessionId);
    if (!rec || !respawnDue(rec, this.deps.hooksBehind(rec) || !!this.deps.leaderPrompt)) return;
    // A send that came while the record was read (context-full recovery resends on this result).
    if ((this.sentAt.get(sessionId) ?? -Infinity) >= endedAt) return;
    const compactedAt = this.deps.live(sessionId).promptCache?.compactedAt;
    const recorded = rec.lastCompactAt ? Date.parse(rec.lastCompactAt) : NaN;
    // A compaction the record has not learnt yet is newer than its last one.
    const unseen = !!compactedAt && !(Date.parse(compactedAt) <= recorded);
    if (!unseen && (!rec.lastCompactUuid || rec.promptRefresh?.compactUuid === rec.lastCompactUuid)) return;
    const prev = this.timers.get(sessionId);
    if (prev) this.deps.clearTimer(prev.timer);
    this.arm(sessionId, String(this.deps.now()), 0);
  }

  private arm(sessionId: string, token: string, retries: number): void {
    const timer = this.deps.setTimer(() => { void this.fire(sessionId, token); }, this.deps.quietMs);
    this.timers.set(sessionId, { timer, token, retries });
  }

  private verdict(rec: SessionRecord, debtBytes: number, folder: boolean, hooks: boolean): { pays: boolean; debtBytes: number; rewriteTokens?: number } {
    const facts = this.deps.live(rec.claudeSessionId).promptCache ?? rec.promptCache;
    // The folder move takes the repository's instruction files off every later request: it pays.
    // So do hooks of an older build: a check that is not mounted holds nothing, whatever it costs.
    // A smaller debt pays only on an expired cache: on a warm one its restatement stays text, whatever
    // the rewrite would cost (refreshPays answers the same below the threshold).
    const pays = folder || hooks || restatementTooLarge(debtBytes) || (debtBytes > 0 && replayBuysNothing(facts, this.deps.now()));
    return { pays, debtBytes, ...(facts ? { rewriteTokens: nothingReadSinceCompaction(facts) ? 0 : facts.tokens } : {}) };
  }

  cancel(sessionId: string, why: string): void {
    const t = this.timers.get(sessionId);
    if (!t) return;
    this.deps.clearTimer(t.timer);
    this.timers.delete(sessionId);
    log.session.debug('prompt refresh: respawn disarmed', { sessionId, why });
  }

  /** The quiet time passed: decide, and respawn if it pays and nothing could be cut. */
  async fire(sessionId: string, token: string): Promise<'respawned' | string> {
    const mine = this.timers.get(sessionId);
    if (!mine || mine.token !== token) return 'superseded';
    this.timers.delete(sessionId);
    if (this.stopped) return 'stopped';
    const rec = await this.deps.getSession(sessionId);
    const boundary = rec?.lastCompactUuid;
    if (!rec || !boundary || rec.promptRefresh?.compactUuid === boundary) return 'decided';
    const held = rec.taskId ? await this.deps.getTask(rec.taskId) : null;
    if (held?.phase === 'COMPLETE') return 'task-complete';
    await this.deps.refreshInputs();
    // Built here on the leader; a host's own service asks it (leader-prompt.ts).
    const here = promptRefreshable(rec);
    const asked = !here && this.deps.leaderPrompt && respawnableShape(rec) ? await this.deps.leaderPrompt(rec) : undefined;
    // Not decided while the leader is away: a later quiet turn end asks again. Old hooks wait for nobody.
    if (asked === null && !this.deps.hooksBehind(rec)) return 'leader-away';
    // Nor when it answered without judging: saved as "current", the session was not asked about again on this context.
    const unjudged = !!asked && asked.open === undefined;
    if (unjudged && !this.deps.hooksBehind(rec)) {
      log.session.info('prompt refresh: respawn skipped', { sessionId, taskId: rec.taskId, why: 'leader-did-not-judge' });
      return 'leader-did-not-judge';
    }
    // A host's copy may not hold the task: the leader said whether it is open.
    const task = held ?? (asked?.open && rec.taskId ? { id: rec.taskId, phase: 'IN_PROGRESS' } as Task : null);
    if (!task) {
      // Never silent: 2026-12-23 a lead stood on a worker's prompt for a day behind this exit.
      const why = asked === null ? 'leader-away' : unjudged ? 'leader-did-not-judge' : 'task-not-here';
      log.session.info('prompt refresh: respawn skipped', { sessionId, taskId: rec.taskId, why });
      return why;
    }
    if (asked?.open === false) return 'task-complete';
    const prompts = here || !!asked;
    const folder = here && await this.deps.folderDue(rec, task);
    const hooks = this.deps.hooksBehind(rec);
    // A process of another role pays whatever the debt, but only with a prompt of the new role: its hooks are read from it.
    const role = here ? hooksOfOtherRole(rec, task) : !!asked?.otherRole;
    const verdict = this.verdict(rec, here ? this.deps.debtBytes(rec, task) : asked?.debtBytes ?? 0, folder, hooks || role);
    const base = { compactUuid: boundary, debtBytes: verdict.debtBytes, ...(verdict.rewriteTokens !== undefined ? { rewriteTokens: verdict.rewriteTokens } : {}) };
    const stamp = () => new Date(this.deps.now()).toISOString();
    if (!verdict.pays) {
      // Decided for this context: its later turn ends only grow what a respawn would write again.
      const outcome = verdict.debtBytes > 0 ? 'not-worth' as const : 'current' as const;
      await this.deps.saveSession(sessionId, { promptRefresh: { ...base, at: stamp(), outcome } });
      if (outcome === 'not-worth') log.session.info('prompt refresh: not worth a respawn', { sessionId, taskId: rec.taskId, ...base });
      return outcome;
    }
    // Nothing decided on a busy moment: the next clean turn end asks again.
    const why = respawnSkipReason({
      rec, task, boundary, live: this.deps.live(sessionId),
      queued: await this.deps.queued(sessionId),
      quietTurn: quietTurnRunning(sessionId), idleCompactionArmed: this.deps.idleCompactionArmed(sessionId),
      statusQuestion: this.deps.statusQuestion(sessionId),
      orgOff: await this.deps.orgOffFor(task),
      hooks: hooks || prompts,
    });
    // The status question comes 5 s after the turn end and may still run: it ends with no turn
    // end of its own to arm this again, so wait for it here.
    if (why === 'asking' && mine.retries < ASKING_RETRIES && !this.timers.has(sessionId)) {
      this.arm(sessionId, token, mine.retries + 1);
      return 'waiting';
    }
    if (why) {
      log.session.info('prompt refresh: respawn skipped', { sessionId, taskId: rec.taskId, why });
      return why;
    }
    // Recorded before the respawn: a crash or a failure never makes it try again on this context.
    this.firing.add(sessionId);
    await this.deps.saveSession(sessionId, { promptRefresh: { ...base, at: stamp(), outcome: 'respawned' } });
    try {
      const done = await this.deps.respawn(sessionId, () => this.firing.has(sessionId) && !this.stopped, { folder, hooks, ...(asked !== undefined ? { prompt: asked?.fresh ?? null } : {}) });
      if (done === 'not-due' && (verdict.debtBytes > 0 || role)) {
        // Behind, and the current prompt was not built (over the spawn's cap, or not a prompt Walnut
        // built): its own outcome, never "current", which hid a session restated at every compaction.
        await this.deps.saveSession(sessionId, { promptRefresh: { ...base, at: stamp(), outcome: 'not-rebuilt' } });
        log.session.warn('prompt refresh: the current prompt was not built, so its restatement comes back at every compaction', { sessionId, taskId: rec.taskId, ...base });
        return 'not-rebuilt';
      }
      if (done !== 'respawned') {
        // A message came first: that context is not decided, its next quiet turn end asks again.
        if (done === 'gave-way') await this.deps.saveSession(sessionId, { promptRefresh: undefined });
        else await this.deps.saveSession(sessionId, { promptRefresh: { ...base, at: stamp(), outcome: 'current' } });
        log.session.info('prompt refresh: respawn not done', { sessionId, taskId: rec.taskId, why: done });
        return done;
      }
      // Read from what the spawn recorded: the folder it moved to (a host that did not answer, or a
      // failure it recorded, leaves it in place), and the prompt it runs on (a respawn for the hooks or
      // the folder goes on the stored one when the current one was not built).
      const after = await this.deps.getSession(sessionId);
      const trim = (p: string | null | undefined) => (p ?? '').replace(/\/+$/, '');
      const moved = folder && !!after && after.folderMoved?.why === 'own-folder'
        && trim(after.cwd) === trim(after.folderMoved.to) && trim(after.cwd) !== trim(rec.cwd);
      const onCurrent = verdict.debtBytes > 0 && !!after && (after.appliedAppendSystemPrompt ?? '') !== (rec.appliedAppendSystemPrompt ?? '');
      // Neither the prompt nor the folder changed (the move was left): nothing to tell. A respawn for the
      // hooks alone is Walnut's own upkeep, shown nowhere (the log has it).
      if (moved || onCurrent) this.deps.emitNote(sessionId, rec.taskId, promptRefreshNote(onCurrent ? verdict.debtBytes : 0, moved));
      // Said as it is (2026-12-10: a host's own service, which builds no prompt, logged "on the current
      // prompt" while a VP kept its 11-21 one).
      // A launch on the current prompt its CLI does not send yet (it keeps the prompt its conversation
      // recorded until it compacts, cli-prompt-record.ts) leaves the row as it was: the runner's own
      // line says so ("reinitialize: launches on the current prompt; ...").
      log.session.info(onCurrent ? 'prompt refresh: respawned on the current prompt' : 'prompt refresh: respawned on its stored prompt',
        { sessionId, taskId: rec.taskId, ...base, folder, moved, hooks, ...(prompts ? {} : { promptBuiltHere: false }) });
      return 'respawned';
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      await this.deps.saveSession(sessionId, { promptRefresh: { ...base, at: stamp(), outcome: 'failed', error: error.slice(0, 300) } }).catch(() => {});
      log.session.warn('prompt refresh: respawn failed', { sessionId, taskId: rec.taskId, error });
      return 'failed';
    } finally {
      this.firing.delete(sessionId);
    }
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) this.deps.clearTimer(t.timer);
    this.timers.clear();
  }

  /** Tests only. */
  armed(sessionId: string): boolean { return this.timers.has(sessionId); }
}

/** Start it on the primary. */
export function startPromptRefreshRespawn(
  runner: RunnerView,
  idleCompactionArmed: (sessionId: string) => boolean,
  deps: Partial<PromptRefreshRespawnDeps> = {},
): { stop: () => void; instance: PromptRefreshRespawn } {
  const instance = new PromptRefreshRespawn({ ...defaultDeps(runner, idleCompactionArmed), ...deps });
  bus.subscribe('prompt-refresh-respawn', judgedHereOnly(instance.handleEvent), {
    global: true,
    interest: ['session:result', 'session:error', 'session:send', 'session:deleted'],
  });
  return {
    instance,
    stop: () => {
      bus.unsubscribe('prompt-refresh-respawn');
      instance.stop();
    },
  };
}
