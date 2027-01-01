/**
 * Why an engine's session did not start, in words a person reads: the panel's line puts "The switch
 * to X did not start:" (or "The move to H did not happen:") before them and a full stop after.
 *
 * A start's own answer is written for the agent that asked for it (task-start.ts: the task's id, the
 * cause, "retry task_start with the same id"), and an engine's worker names its failures in its own
 * terms ("acpStart failed: acp session setup failed: ACP provider executable is unavailable"). The
 * cause of the first is read here, and the kind the worker gave the second says it plainly. A kind
 * with no words here keeps the cause's own, without the steps it passed through.
 */
import { engineCaps } from '../agents/engine-registry.js';
import { thisMachine } from '../own-machine.js';
import { LOCAL_HOST, normalizeHost } from '../transfer/planner.js';
import type { SessionEngine } from '../types.js';
import { clause } from '../../utils/format.js';
import { QuickStartError } from './quick-start.js';

/** Of a worker's failure kinds (acp-worker/protocol.ts), those whose own sentence names only Walnut's parts. */
const PLAIN: Record<string, (engine: string, on: string) => string> = {
  provider_missing: (engine, on) => `${engine} is not installed on ${on}, or Walnut cannot find it there`,
  provider_incompatible: (engine, on) => `the version of ${engine} on ${on} is one Walnut cannot run`,
  auth_required: (engine, on) => `${engine} on ${on} needs you to sign in first`,
  adapter_spawn_failed: (engine, on) => `${engine} could not be started on ${on}`,
  protocol: (engine, on) => `${engine} on ${on} gave an error while it started`,
  internal: (engine, on) => `${engine} on ${on} stopped answering while it started`,
};

/** The steps a start's error passed through on its way here, each put in front of the one before. */
const STEPS = /^(?:acpStart failed: |acpStart: |acp (?:session setup|initialize|newSession fallback) failed: )+/;

/** `err` in those words, with no full stop. */
export function startFailureWords(err: unknown, to: { engine: SessionEngine; host: string }): string {
  let e: unknown = err;
  // A start's own sentence is the agent's: what it wraps is the cause.
  if (e instanceof QuickStartError && e.cause instanceof Error) e = e.cause;
  const kind = (e as { startKind?: unknown } | undefined)?.startKind;
  const host = normalizeHost(to.host);
  const plain = typeof kind === 'string' && Object.hasOwn(PLAIN, kind) ? PLAIN[kind] : undefined;
  if (plain) return plain(engineCaps(to.engine).displayName, host === LOCAL_HOST ? thisMachine() : host);
  return clause((e instanceof Error ? e.message : String(e)).replace(STEPS, ''));
}
