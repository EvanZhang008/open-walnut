/**
 * Why an engine cannot run on a machine, and why its session did not start, in words a person reads.
 * One place, because one cause is read in many: the Transfer window and the engine picker before a
 * pick, a refused switch, move or transfer, and the line of a start that failed. None of them names
 * an environment variable, a command or Walnut's own parts: that is `detail` of the same answer.
 *
 * startFailureWords: the panel's line puts "The switch to X did not start:" (or "The move to H did
 * not happen:") before them and a full stop after.
 *
 * A start's own answer is written for the agent that asked for it (task-start.ts: the task's id, the
 * cause, "retry task_start with the same id"), and an engine's worker names its failures in its own
 * terms ("acpStart failed: acp session setup failed: ACP provider executable is unavailable"). The
 * cause of the first is read here, and the kind the worker gave the second says it plainly. A kind
 * with no words here keeps the cause's own, without the steps it passed through.
 */
import { engineFullName } from '../agents/engine-names.js';
import { engineCaps } from '../agents/engine-registry.js';
import { thisMachine } from '../own-machine.js';
import { LOCAL_HOST, normalizeHost } from '../transfer/planner.js';
import type { EngineAvailability } from '../agents/engine-probe.js';
import type { SessionEngine } from '../types.js';
import { clause } from '../../utils/format.js';
import { QuickStartError } from './quick-start.js';

/** Of a worker's failure kinds (acp-worker/protocol.ts), those whose own sentence names only Walnut's parts. */
const PLAIN: Record<string, (engine: string, on: string) => string> = {
  provider_missing: (engine, on) => `${engine} is not installed on ${on}, or Walnut cannot find it there`,
  provider_incompatible: (engine, on) => `the version of ${engine} on ${on} is one Walnut cannot run`,
  acp_unsupported: (engine, on) => `Walnut on ${on} needs an update before it can run ${engine}`,
  auth_required: (engine, on) => `${engine} on ${on} needs you to sign in first`,
  adapter_spawn_failed: (engine, on) => `${engine} could not be started on ${on}`,
  protocol: (engine, on) => `${engine} on ${on} gave an error while it started`,
  internal: (engine, on) => `${engine} on ${on} stopped answering while it started`,
};

/** The steps a start's error passed through on its way here, each put in front of the one before. */
const STEPS = /^(?:acpStart failed: |acpStart: |acp (?:session setup|initialize|newSession fallback) failed: )+/;

/**
 * Why `engine` cannot run on a machine that says so (`a`, not installed), with no full stop. `on` is the
 * machine's shown name ("this Mac", "Build box"). A reason of no known kind gets the plain half; the
 * answer's `detail` carries the rest.
 */
export function engineMissingWords(engine: SessionEngine, on: string, a: Pick<EngineAvailability, 'kind' | 'reason'>): string {
  // What is installed on a machine is the program: "Claude Code", not "Claude".
  const name = engineFullName(engine);
  switch (a.kind) {
    case 'not_installed': return `${name} is not installed on ${on}`;
    case 'bad_path': return `Walnut cannot find ${name} on ${on}: the place set for it holds no program`;
    case 'walnut_part': return `Walnut on ${on} needs an update before it can run ${name}`;
    case 'not_set_up': return `${name} is not set up: add its command in Settings > Sessions`;
    case 'not_starting': return `${name} does not start on ${on}`;
    case 'other_machine': return a.reason ?? `${name} does not run on ${on}`;
    default: return `${name} cannot run on ${on} now`;
  }
}

/** An engine its own switch keeps off (agents/engine-switch-gate.ts). */
export const engineOffSentence = (engine: SessionEngine): string => `${engineCaps(engine).displayName} is turned off in Settings > Experimental`;

/** What to do about it, as the sentence after engineMissingWords. `pick`: what the person can pick instead. */
export function engineMissingNext(a: Pick<EngineAvailability, 'kind'>, pick = 'pick another engine'): string {
  const then = pick.charAt(0).toUpperCase() + pick.slice(1);
  return a.kind === 'not_installed' ? `Install it first, or ${pick}.` : a.kind === 'walnut_part' ? `Update Walnut there, or ${pick}.` : `${then}.`;
}

/** `err` in those words, with no full stop. `hostName`: the machine's shown name, when the caller has it. */
export function startFailureWords(err: unknown, to: { engine: SessionEngine; host: string; hostName?: string }): string {
  let e: unknown = err;
  // A start's own sentence is the agent's: what it wraps is the cause.
  if (e instanceof QuickStartError && e.cause instanceof Error) e = e.cause;
  const kind = (e as { startKind?: unknown } | undefined)?.startKind;
  const host = normalizeHost(to.host);
  const plain = typeof kind === 'string' && Object.hasOwn(PLAIN, kind) ? PLAIN[kind] : undefined;
  if (plain) return plain(engineCaps(to.engine).displayName, to.hostName ?? (host === LOCAL_HOST ? thisMachine() : host));
  return clause((e instanceof Error ? e.message : String(e)).replace(STEPS, ''));
}
