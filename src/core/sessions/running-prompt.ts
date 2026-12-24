/**
 * The prompt a session's model reads right after a compaction, asked while the compaction's hooks run.
 *
 * Claude Code sends the prompt its conversation recorded until it compacts, then the one the running
 * process was launched on (cli-prompt-record.ts). The row moves to that one only when the server reads
 * the boundary (place-notice.ts notePlaceCompaction), often after the hooks ran. Measured against the
 * row, the hooks restated about 12 KB the launch prompt already held (2026-12-24), and what they
 * recorded as told named a prompt the row then left, so it counted for nothing. So the hooks measure
 * against the launch prompt, found the way the boundary's reader finds it.
 *
 * Reads only: a fork's compaction runs the same hooks, and what those record is settled by
 * hook-statement.ts, on the row's own prompt and boundary.
 */
import type { SessionRecord } from '../types.js';
import { hash } from './instruction-diff.js';
import { launchFromLiveArgs } from './spawn-prefix.js';

/** A row as its model reads it from now on; `toldOnHash`: the row's own prompt, which its told records name (instruction-held.ts). */
export type RunningPromptRecord = SessionRecord & { toldOnHash?: string };

type LaunchReader = (sessionId: string) => string | undefined;
let runnerLaunch: LaunchReader | null = null;

/**
 * Installed by the session runner when it starts (claude-code-session.ts): its live process's launch
 * prompt ('' none), undefined for one it did not launch. A module of its own, so a reader needs no
 * import of the runner.
 */
export function setRunnerLaunchReader(fn: LaunchReader | null): void {
  runnerLaunch = fn;
  asked.clear();
}

/** The launch prompt of a CLI this server runs: its runner's, else its argv (an adopted one). */
export async function launchPromptHere(record: SessionRecord): Promise<string | undefined> {
  return runnersOwn(record.claudeSessionId) ?? launchFromLiveArgs(record);
}

function runnersOwn(sessionId: string): string | undefined {
  try { return runnerLaunch?.(sessionId); } catch { return undefined; }
}

/** How long the leader waits for a host's answer: the host's own argv probe takes at most 2 s. */
const HOST_ANSWER_MS = 3_000;

/** The same, asked of the host that runs and judges the session. No answer (a host before this member, a link down): unknown. */
async function launchOnHost(sessionId: string): Promise<string | undefined> {
  try {
    const { onJudgingHost } = await import('./host-judged-controls.js');
    const launch = await onJudgingHost(sessionId, 'launchPromptOf', [], { timeoutMs: HOST_ANSWER_MS });
    return typeof launch === 'string' ? launch : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The hooks of one compaction run at once, each at most 20 s (compact-open-items-hook.ts). They share
 * one lookup that leaves this process (the argv probe, at most 2 s: daemon-connection.ts
 * probeDaemonSessionArgs; or the host's answer), an unanswered one included, so every part is cut
 * from the same text.
 */
const ASKED_KEPT_MS = 30_000;
const asked = new Map<string, { at: number; launch: Promise<string | undefined> }>();

function askedLaunch(record: SessionRecord, now: number): Promise<string | undefined> {
  for (const [k, a] of asked) if (now - a.at > ASKED_KEPT_MS) asked.delete(k);
  // The process too: one respawned since (a new pid) may have been launched on another prompt.
  const key = `${record.claudeSessionId}:${record.lastCompactUuid ?? ''}:${record.pid ?? ''}`;
  let ask = asked.get(key);
  if (!ask) asked.set(key, ask = { at: now, launch: record.judge === 'host' ? launchOnHost(record.claudeSessionId) : launchFromLiveArgs(record) });
  return ask.launch;
}

/**
 * `record` with the prompt its running CLI was launched on in place of the row's. The row itself when
 * they are the same or the launch prompt is not known (no runner in this process, no answer in time, a
 * host on an older Walnut): the hook then restates against the row's prompt, as it always did.
 * A row its host judges is asked of that host: the leader cannot read that process's argv, and a
 * runner here may be one from before the host took the session over.
 * Also the row itself when the CLI was launched with no Walnut prompt ('' or a caller's own) and the
 * row holds one: measured against that, nothing would be restated and the model would hold no rule.
 */
export async function onRunningPrompt(record: SessionRecord, now = Date.now()): Promise<RunningPromptRecord> {
  if (!runnerLaunch) return record;
  const launch = (record.judge === 'host' ? undefined : runnersOwn(record.claudeSessionId)) ?? await askedLaunch(record, now);
  const stored = record.appliedAppendSystemPrompt ?? '';
  if (launch === undefined || launch === stored) return record;
  // Read here only: the runner imports this module, and never session-context (session-port.ts).
  const { WALNUT_PROMPT_MARK } = await import('./session-context.js');
  if (!launch.includes(WALNUT_PROMPT_MARK) && stored.includes(WALNUT_PROMPT_MARK)) return record;
  return { ...record, appliedAppendSystemPrompt: launch, toldOnHash: hash(stored) };
}
