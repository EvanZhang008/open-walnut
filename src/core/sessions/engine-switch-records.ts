/**
 * A move that carries Claude Code's own records of the session's folder (transfer/engine-records.ts):
 * whether it does, and how its new session's start is settled when its answer was lost.
 *
 * A move carries them when its asker says so (an org node following a new leader: org/agents-follow.ts)
 * or the `move_carries_engine_data` experiment is on, decided once when the move is asked for and kept on
 * the switch (`carry_records`), so a move that waits for its turn or runs again after a restart does the
 * same. Only between Claude Code sessions: another engine keeps its records elsewhere.
 *
 * Such a move never puts the old session back while its new one may still run (design: leader switch,
 * section 11, "结果不明就暂停，不恢复旧会话、不重发"). A start whose answer did not come (a lost link, a
 * timeout) is stopped through its owner first, and the move stays in flight meanwhile: messages for the
 * task wait on the old session (MOVE_HELD), no start of the task goes ahead, and nothing goes to either
 * session. The check is tried again until its owner confirms (this server's stop ends the wait: the next
 * boot stops the start, engine-switch-restart.ts); then the move fails the usual way and the old session
 * is the task's again.
 */
import { log } from '../../logging/index.js';
import type { EngineSwitchState, SessionEngine, SessionRecord } from '../types.js';
import { engineCaps, resolveEngine } from '../agents/engine-registry.js';
import { interruptedByShutdown, isServerStopping, ServerStoppingError } from '../server-stopping.js';

/**
 * Refuse a move that must continue the old conversation itself (EngineSwitchState `same_conversation`) and cannot:
 * before the old session is touched when the target says so already, else once its transcript did not come.
 */
export function notContinuedText(host: string, why: string): string {
  return `The move did not happen: it was asked to continue the same conversation, and on ${host} it cannot (${why}). The task stays where it was. Without same_conversation it moves with the conversation as text, which leaves out the oldest turns of a long one.`;
}

/** Whether a move asked for now carries the records: asked by the move, or the experiment is on. */
export async function carryRecordsWanted(asked: boolean | undefined): Promise<boolean> {
  if (asked) return true;
  try {
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')]);
    return experimentalEnabled((await getConfig({ view: true })).experimental, 'move_carries_engine_data');
  } catch {
    return false;
  }
}

/** Whether both engines keep their conversation in Claude Code's own transcript file, so one can go on in the other's. */
export function continuesTranscript(from: SessionEngine | undefined, to: SessionEngine): boolean {
  return [from, to].every((e) => engineCaps(resolveEngine(e)).historySource === 'provider-jsonl');
}

/** Whether this run of `state` carries them: a move between Claude Code sessions that asked for it. */
export function carriesRecords(state: Pick<EngineSwitchState, 'move' | 'carry_records' | 'from_host_lost'>, from: SessionEngine | undefined, to: SessionEngine): boolean {
  return !!state.move && !!state.carry_records && !state.from_host_lost && continuesTranscript(from, to);
}

/**
 * Claude Code versions checked to continue a moved session's own transcript (the second tier, design: leader
 * switch, section 11): a copy of `<old id>.jsonl` placed under the new folder's engine name, then
 * `--resume <old id> --fork-session --session-id <new id>` in the new folder (evidence: the move's real-CLI proof
 * with fake data, and ab0066cd's home-cwd resume proof, both on 2.1.322; on 2.1.355 and 2.1.356 the CLI alone, with a compacted
 * conversation of fake data: a fork with a first prompt, a later turn on it, and an idle fork over stream input).
 * Not the transfer's file resume (transfer/planner.ts CLI_RESUME_FILE_VERSIONS, `--resume <path>`), which no version
 * passed yet.
 */
export const MOVE_RESUME_VERSIONS: readonly string[] = ['2.1.322', '2.1.355', '2.1.356'];

/**
 * Claude Code's version on `host`. This machine's probe answers "installed" at once and reads the version behind it
 * (engine-probe.ts), so its first ask says none: asked again for a moment before the version counts as unknown.
 */
async function claudeVersionOn(host: string): Promise<string | null> {
  const { hostEngineAvailability } = await import('../agents/host-engines.js');
  for (let i = 0; i < 20; i++) {
    const v = (await hostEngineAvailability(host, 'claude'))?.version;
    if (v) return v;
    await new Promise((r) => { setTimeout(r, 500); });
  }
  return null;
}

/**
 * Whether a move to `host` continues the old transcript itself: the move asks for it or the experiment is on, the start
 * goes through the CLI path that forks (not the SDK session server: it starts a fresh session, which would lose the
 * conversation), and that host's Claude Code is a checked version. A host that runs its own sessions forks too, once
 * its build takes what this server read of the old session (session-channel/host-api.ts StartBundle, 2026-12-23): the host holds no
 * row of a session that ran elsewhere, so an older build refuses the start. SESSION_BIND_CAP is the first capability
 * named by a later build than that.
 */
export async function resumeTranscriptOn(host: string, o: {
  version?: (host: string) => Promise<string | null>; enabled?: () => Promise<boolean>; forkPath?: (host: string) => Promise<string | null>;
  /** The move must continue the conversation (`same_conversation`): asked for, whatever the experiment says. */
  asked?: boolean;
} = {}): Promise<{ ok: boolean; why: string }> {
  const enabled = o.enabled ?? (async () => {
    const [{ getConfig }, { experimentalEnabled }] = await Promise.all([import('../config-manager.js'), import('../experimental.js')]);
    return experimentalEnabled((await getConfig({ view: true })).experimental, 'move_resumes_transcript');
  });
  if (!o.asked && !await enabled().catch(() => false)) return { ok: false, why: 'the move_resumes_transcript experiment is off' };
  const forkPath = o.forkPath ?? (async (h: string) => {
    const [{ startGoesToHost }, { startsThroughSessionServer }, { hostBindsSessions }] = await Promise.all([
      import('../../providers/host-judged-runner.js'), import('./session-server-state.js'), import('./session-binding.js')]);
    if (startGoesToHost(h === '__local__' ? undefined : h)) return hostBindsSessions(h) ? null : `the Walnut server on ${h} has not said it can take a copy of a session from another machine (an older build, or it has not reported since this server started)`;
    return startsThroughSessionServer() ? 'sessions start through the session server, which does not fork' : null;
  });
  const noFork = await forkPath(host).catch((e: unknown) => `the start path could not be checked (${e instanceof Error ? e.message : String(e)})`);
  if (noFork) return { ok: false, why: noFork };
  const version = o.version ?? claudeVersionOn;
  const said = await version(host).catch(() => null);
  const v = said?.match(/\d+\.\d+\.\d+/)?.[0];
  if (!v) return { ok: false, why: `the Claude Code version on ${host} is not known` };
  return MOVE_RESUME_VERSIONS.includes(v) ? { ok: true, why: `Claude Code ${v} is checked` } : { ok: false, why: `Claude Code ${v} on ${host} is not a version checked to continue a copied transcript` };
}

/**
 * Whether a move of `old` to `host` continues its transcript: that host can (resumeTranscriptOn), and the conversation may be
 * copied at all. One that may not is never forked (the runner refuses it: copy-scope.ts), so it goes as text.
 */
export async function continuesOn(host: string, old: SessionRecord, asked = true): Promise<{ ok: boolean; why: string }> {
  const can = await resumeTranscriptOn(host, { asked });
  if (!can.ok) return can;
  const { copyScopeOf } = await import('./copy-scope.js');
  const { scope } = await copyScopeOf(old).catch((): { scope: 'unreadable' } => ({ scope: 'unreadable' }));
  if (scope === 'shared') return can;
  return { ok: false, why: scope === 'scoped' ? 'a scoped conversation is not forked' : 'whether the conversation may be forked could not be read' };
}

let FIRST_WAIT_MS = 5_000;
const MAX_WAIT_MS = 60_000;
/** How long the old session stays stopped for a host that answers but does not confirm the stop of the new one. */
export const IN_DOUBT_MAX_MS = Number(process.env.WALNUT_MOVE_IN_DOUBT_MAX_MS) || 5 * 60_000;
let doubtMaxMs = IN_DOUBT_MAX_MS;
/** Tests: the first wait between checks of a start in doubt, and how long they go on. */
export function __setInDoubtWaitForTesting(ms: number | null, maxMs?: number): void { FIRST_WAIT_MS = ms ?? 5_000; doubtMaxMs = maxMs ?? IN_DOUBT_MAX_MS; }

/**
 * A new session whose start was not confirmed (`sid`, or with no id every session of the task started since
 * `since`) is stopped through its owner before the old session comes back, so two CLIs never share the work. A host
 * that cannot be reached ends the wait at once (host-lost.ts); one that answers and never confirms has IN_DOUBT_MAX_MS.
 * Then the stop stays owed to that host, no message reaches the new session, and the old one is the task's again: a
 * conversation someone uses never stays stopped for as long as a host is unwell. Answers which of the two it was.
 * Throws only this server's stop (the caller pauses the move for the next boot).
 */
export async function stopInDoubtStart(taskId: string, state: EngineSwitchState, sid: string | undefined, since: string, o: { sleep?: (ms: number) => Promise<void>; stopping?: () => boolean } = {}): Promise<'stopped' | 'owed'> {
  const { endUnconfirmedStarts, oweUnconfirmedStarts } = await import('./engine-switch-restart.js');
  const until = Date.now() + doubtMaxMs;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms).unref?.(); }));
  const stopping = o.stopping ?? isServerStopping;
  const probe: EngineSwitchState = { ...state, interrupted: { at: since, by: '', cause: 'start not confirmed', unconfirmed_start: { ...(sid ? { session_id: sid } : {}), since } } };
  let wait = FIRST_WAIT_MS;
  for (let n = 1; ; n++) {
    const why = await endUnconfirmedStarts(taskId, probe).catch((err: unknown) => {
      if (interruptedByShutdown(err)) throw err;
      return err instanceof Error ? err.message : String(err);
    });
    if (why === null) {
      if (n > 1) log.session.info('task move: the start in doubt is stopped; the old session is the task\'s again', { taskId, switchId: state.id, sessionId: sid, tries: n });
      return 'stopped';
    }
    if (stopping()) throw new ServerStoppingError();
    // A stop that cannot even be recorded as owed gets as long again to become so; then the old session goes on all the same.
    const last = Date.now() >= until + doubtMaxMs;
    if (Date.now() >= until && await oweUnconfirmedStarts(taskId, probe, why, MAX_WAIT_MS, last).catch((err: unknown) => { if (interruptedByShutdown(err)) throw err; return last; })) {
      log.session.warn('task move: its new session\'s start was never confirmed and its host does not confirm the stop; the old session is the task\'s again, and the stop stays owed to the host', { taskId, switchId: state.id, sessionId: sid, why, tries: n, ...(last ? { unrecorded: true } : {}) });
      return 'owed';
    }
    if (n === 1 || n % 10 === 0) {
      log.session.warn('task move: its new session\'s start is in doubt and it cannot be stopped yet; the move waits (the old session stays stopped, messages wait)', { taskId, switchId: state.id, sessionId: sid, why, tries: n });
      await noteInDoubt(taskId, state, why).catch(() => {});
    }
    await sleep(Math.max(0, Math.min(wait, until - Date.now())) || wait);
    wait = Math.min(wait * 2, MAX_WAIT_MS);
  }
}

/** How long a move or a switch waits for the host's word on a start whose answer was lost, its old session stopped meanwhile. */
export const START_ANSWER_MAX_MS = 60_000;
let answerMaxMs = START_ANSWER_MAX_MS;
/** Tests: how long that wait is. */
export function __setStartAnswerWaitForTesting(ms: number | null): void { answerMaxMs = ms ?? START_ANSWER_MAX_MS; }

/**
 * Whether the host said it has the session a move or a switch started there. A start whose answer was lost (a link
 * that dropped under it) reads as begun to its caller, and the host's own row tells later, 15 minutes when it has
 * none (host-handover.ts): fine for a new task, not for a conversation someone uses, which would be left on a session
 * nobody runs. 'never': the host answers again and said twice that it has none and runs no CLI of it, or gave it
 * back. 'unknown': no word within START_ANSWER_MAX_MS. Throws this server's stop.
 */
export async function hostTookStart(sid: string): Promise<'took' | 'never' | 'unknown'> {
  const [{ askHostOwns, cliOnHost, handOverEnded, handOverUnsettled }, { judgingHostOf }, { within }] = await Promise.all([
    import('../../providers/host-handover.js'), import('./judge-of.js'), import('../session-channel/host-judged-lines.js')]);
  if (!handOverUnsettled(sid)) return 'took';
  const until = Date.now() + answerMaxMs;
  const left = (max: number) => Math.min(max, Math.max(0, until - Date.now()));
  let none = 0;
  while (!await handOverEnded(sid, left(1_000))) {
    if (isServerStopping()) throw new ServerStoppingError();
    if (Date.now() >= until) return 'unknown';
    const host = judgingHostOf(sid);
    const owns = host ? await within(askHostOwns(sid, host), left(5_000)) : null;
    if (owns === true) return 'took';
    // Twice: one answer may come from a host that has not read its own sessions yet.
    none = host && owns === false && await within(cliOnHost(host, sid), left(5_000)) === false ? none + 1 : 0;
    if (none >= 2) return 'never';
  }
  return judgingHostOf(sid) !== null ? 'took' : 'never';
}

/** The task says why its move waits (its switch stays `switching`; the panel and task_get read `error`). */
async function noteInDoubt(taskId: string, state: EngineSwitchState, why: string): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const text = `The new session's start on ${state.to.host ?? 'the new host'} was not confirmed, and it cannot be stopped yet (${why}). `
    + `The ${state.move ? 'move' : 'switch'} waits up to ${Math.max(1, Math.round(IN_DOUBT_MAX_MS / 60_000))} minutes to tell: the old session stays stopped and messages wait, so the task never runs twice. Then the old session goes on.`;
  await updateTaskRaw(taskId, (cur) => (cur.engine_switch?.id === state.id && cur.engine_switch.state === 'switching'
    ? { engine_switch: { ...cur.engine_switch, error: text } } : null), { source: 'engine-switch', emitEvent: true });
}

/** The move's records carried for the old session, with its context's lines (engine-switch.ts prepare). */
export async function carryForMove(o: {
  old: SessionRecord; state: EngineSwitchState; host: string; cwd: string; sourceTaskDir?: string;
  messages: Parameters<typeof import('../transfer/engine-records.js').carryEngineRecords>[0]['messages'];
  /** The old host is lost: its records come from this copy (session-carry.ts orgCarryCopy). */
  copy?: { host: string; engineDir: string; memoryFolder?: string };
  /** The old folder as the move of the work found it (task-work.ts MovedWork.held). */
  held?: import('../transfer/task-work.js').MovedWork['held'];
  /** The old folder is not the task's own: its scheduled tasks stay (engine-records.ts). */
  sharedCwd?: boolean;
}) {
  const { carryEngineRecords } = await import('../transfer/engine-records.js');
  const { normalizeHost } = await import('../transfer/planner.js');
  // The second tier, decided at this run (the target's CLI may have changed since the move was asked for).
  const resume = await continuesOn(o.host, o.old, !!o.state.same_conversation);
  // A move that must continue the conversation is refused by its caller (engine-switch.ts prepare): nothing is copied first.
  if (!resume.ok && o.state.same_conversation) return { carry: { missed: [], resumeRefused: resume.why }, lines: [] };
  if (!resume.ok) log.session.info('task move: the conversation goes as text (first tier)', { sessionId: o.old.claudeSessionId, switchId: o.state.id, why: resume.why });
  return carryEngineRecords({
    sessionId: o.old.claudeSessionId, sourceHost: normalizeHost(o.old.host), targetHost: o.host,
    sourceCwd: o.old.cwd ?? o.state.from_cwd ?? '', targetCwd: o.cwd, ...(o.sourceTaskDir ? { sourceTaskDir: o.sourceTaskDir } : {}),
    moveId: `xf-${o.state.id.replace(/^es-/, '')}`, messages: o.messages, ...(resume.ok ? { resume: true } : {}), ...(o.copy ? { copy: o.copy } : {}), ...(o.held !== undefined ? { held: o.held } : {}), ...(o.sharedCwd ? { sharedCwd: true } : {}),
  });
}

/** A done move that carried no memory was looked at once more (transfer/left-memory.ts): what came, and when, on its record. */
export async function noteMemoryLooked(taskId: string, switchId: string, memory: import('../transfer/carry-types.js').EngineRecordsCarry['memory']): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  await updateTaskRaw(taskId, (cur) => (cur.engine_switch?.id === switchId ? { engine_switch: {
    ...cur.engine_switch, records: { ...(cur.engine_switch.records ?? { missed: [] }), ...(memory ? { memory } : {}), memoryLate: new Date().toISOString() },
  } } : null), { source: 'left-memory', emitEvent: true });
}
