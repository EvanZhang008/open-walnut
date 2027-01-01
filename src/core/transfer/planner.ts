/**
 * What a transfer will do, decided before anything is touched.
 *
 * A transfer moves a task's conversation to another engine, host or folder, in the
 * same task (in-task.ts, 2026-12-18); planTransfer checks the pick:
 *   carry: the conversation comes along.
 *   brief: the next session starts from a handoff brief written from the
 *          conversation, not from the conversation itself.
 * When the host changes, the work moves with it (a task move, engine-switch.ts).
 */
import { VALID_SESSION_EFFORT_IDS, VALID_SESSION_MODE_IDS, type SessionEffort, type SessionEngine, type SessionMode, type SessionRecord, type Task } from '../types.js';
import { engineCaps, isAcpEngine, resolveEngine } from '../agents/engine-registry.js';
import { thisMachine } from '../own-machine.js';
import { revokedWhy } from '../session-channel/revoked-hosts.js';

export const LOCAL_HOST = '__local__';
export type TransferMode = 'carry' | 'brief';

export interface TransferRequest {
  taskId: string;
  engine?: SessionEngine;
  host?: string;
  /** Absolute path on the target host, or 'auto' to let Walnut choose one. */
  cwd?: string;
  mode?: TransferMode;
  /** 'default' = the engine's default, not the source session's model. */
  model?: string;
  /** Reasoning effort for the new session (Claude Code; an ACP engine's effort rides its model id). */
  effort?: SessionEffort;
  /** Permission mode the new session starts in. */
  permissionMode?: SessionMode;
  /** What the new task should do first, after taking the work over. */
  message?: string;
  callerSid?: string;
  /** Who wrote `message` as the route judged it (send-sent-by.ts startRouteSource): the person's typed words are his. */
  source?: string;
  /** Its host's daemon could not prove `callerSid` (lib/caller-unproven.ts): the ceiling reads an outside caller. */
  callerUnproven?: boolean;
}

export interface TransferPlan {
  source: { task: Task; session: SessionRecord; engine: SessionEngine; host: string; cwd: string };
  target: {
    engine: SessionEngine; host: string; cwd: string | 'auto';
    /** Unset = the engine's default. On the same engine it defaults to the source session's. */
    model?: string; effort?: SessionEffort; permissionMode?: SessionMode;
  };
  mode: TransferMode;
  changesHost: boolean;
  changesEngine: boolean;
}

export class TransferError extends Error {
  /** `detail`: more fields of the answer, for an agent that reads it (the technical line, a sign-in's engine and host). */
  constructor(message: string, readonly status: number, readonly code: string, readonly detail?: Record<string, unknown>) {
    super(message);
    this.name = 'TransferError';
  }
}

/** A host a move names that no row of config holds, or one turned off. */
export const unknownHostWords = (host: string): string => `Walnut has no host named ${host}: it may have been removed or turned off in Settings > Remote Hosts.`;

export function normalizeHost(host: string | undefined | null): string {
  return !host || host === 'local' || host === LOCAL_HOST ? LOCAL_HOST : host;
}

/**
 * Why `engine` cannot run on `host`, or null when it can: the ONE host rule for an
 * engine, a named pick's and an inherited default's alike (agents/default-engine.ts).
 * Only a local-only engine (web/routes/engines.ts localOnly) is refused on another host.
 */
export function engineHostBlocker(engine: SessionEngine, host: string): string | null {
  // Every ACP engine runs on another host through that host's daemon, which finds the
  // engine's CLI there (providers/acp-host-artifacts.ts). Not the custom engine: its
  // adapter command is this machine's config. Whether the host HAS the CLI is the
  // host's answer (agents/host-engines.ts), not this rule's.
  if (isAcpEngine(engine) && engineCaps(engine).acpAdapter?.source === 'config' && normalizeHost(host) !== LOCAL_HOST) {
    return `${engineCaps(engine).displayName} runs on ${thisMachine()} only`;
  }
  return null;
}

export function planTransfer(
  task: Task,
  session: SessionRecord,
  req: TransferRequest,
  knownHosts: ReadonlySet<string>,
): TransferPlan {
  const sourceEngine = resolveEngine(session.engine);
  const sourceHost = normalizeHost(session.host);
  const sourceCwd = session.cwd ?? task.cwd ?? '';
  const engine = req.engine ? resolveEngine(req.engine) : sourceEngine;
  const host = req.host !== undefined ? normalizeHost(req.host) : sourceHost;
  if (host !== LOCAL_HOST && !knownHosts.has(host)) {
    throw new TransferError(unknownHostWords(host), 400, 'unknown_host');
  }
  // Before any workspace byte or conversation is packed for it (revoked-reach.ts op:task_transfer).
  const revoked = revokedWhy(host, 'The work was not moved');
  if (revoked) throw new TransferError(revoked, 403, 'host_revoked');
  const blocker = engineHostBlocker(engine, host);
  if (blocker) throw new TransferError(`${blocker}. Pick another engine.`, 409, 'engine_host_unsupported');

  const changesHost = host !== sourceHost;
  const changesEngine = engine !== sourceEngine;
  let cwd: string | 'auto';
  if (req.cwd === 'auto') cwd = 'auto';
  else if (req.cwd) {
    if (!req.cwd.startsWith('/') && !req.cwd.startsWith('~/')) {
      throw new TransferError('The folder must be a full path, starting with / or ~/.', 400, 'bad_cwd', { detail: 'cwd must be an absolute path (or "auto")' });
    }
    cwd = sameDir(req.cwd, sourceCwd) ? sourceCwd : req.cwd.replace(/(.)\/+$/, '$1');
  } else cwd = changesHost ? 'auto' : sourceCwd;
  if (!changesHost && !changesEngine && cwd === sourceCwd && !req.model && !req.effort && !req.permissionMode && req.mode !== 'brief') {
    throw new TransferError('Nothing would change: pick another engine, host, folder, model, effort or permission mode.', 400, 'nothing_to_transfer');
  }
  if (!sourceCwd && changesHost) {
    throw new TransferError('This task has no folder to take along, so it cannot move to another host.', 400, 'no_source_cwd');
  }

  if (req.effort !== undefined && !VALID_SESSION_EFFORT_IDS.has(req.effort)) {
    throw new TransferError('effort is one of low, medium, high, xhigh, max', 400, 'bad_effort');
  }
  if (req.permissionMode !== undefined && !VALID_SESSION_MODE_IDS.has(req.permissionMode)) {
    throw new TransferError(`Unknown permission mode: ${req.permissionMode}`, 400, 'bad_permission_mode');
  }
  // What the new session runs with: the request's pick, else the source's own
  // settings when they still mean something (the same engine). An ACP engine
  // has no separate effort: its model id carries it.
  const launch = targetLaunch(session, sourceEngine, engine, req);

  const mode: TransferMode = req.mode ?? 'carry';
  return {
    source: { task, session, engine: sourceEngine, host: sourceHost, cwd: sourceCwd },
    target: { engine, host, cwd, ...launch },
    mode,
    changesHost,
    changesEngine,
  };
}

/** The model, effort and permission mode the target session launches with. */
export function targetLaunch(
  session: SessionRecord, sourceEngine: SessionEngine, engine: SessionEngine,
  req: Pick<TransferRequest, 'model' | 'effort' | 'permissionMode'>,
): { model?: string; effort?: SessionEffort; permissionMode?: SessionMode } {
  const sameEngine = engine === sourceEngine;
  const model = req.model ?? (sameEngine ? (session.cliModel || session.model || undefined) : undefined);
  const effort = isAcpEngine(engine) ? undefined : req.effort ?? (sameEngine ? session.effort : undefined);
  const sourceMode = session.mode && VALID_SESSION_MODE_IDS.has(session.mode) ? session.mode : undefined;
  const permissionMode = req.permissionMode ?? sourceMode;
  return {
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(permissionMode ? { permissionMode } : {}),
  };
}

export interface TransferOption {
  engine: SessionEngine;
  host: string;
  /** Present when this pair cannot be picked. */
  blockedReason?: string;
}

/** Every engine × host pair, with a reason on the ones that cannot run: the rule's, else `known` (what the machines last said, transfer-known.ts). */
export function transferOptions(engines: readonly SessionEngine[], hosts: readonly string[], known?: (engine: SessionEngine, host: string) => string | null): TransferOption[] {
  const out: TransferOption[] = [];
  for (const engine of engines) {
    for (const host of [LOCAL_HOST, ...hosts.filter((h) => normalizeHost(h) !== LOCAL_HOST)]) {
      const blockedReason = engineHostBlocker(engine, host) ?? known?.(engine, host);
      out.push({ engine, host, ...(blockedReason ? { blockedReason } : {}) });
    }
  }
  return out;
}

/** Two spellings of one directory: trailing slashes do not make another place. */
function sameDir(a: string, b: string): boolean {
  const trim = (p: string): string => p.replace(/(.)\/+$/, '$1');
  return trim(a) === trim(b);
}
