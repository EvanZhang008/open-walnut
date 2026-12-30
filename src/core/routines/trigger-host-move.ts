/**
 * A check trigger moved to another host keeps what it has seen (its `seen` items and its script's
 * cursor live in a file on the host that runs it, providers/daemon-trigger-store.ts). Armed on the
 * new host with nothing, its first run would report every old item again.
 *
 * The order: the trigger is held off every push (`heldForMove`) before its new host is saved, so
 * neither host runs it meanwhile; the old host drops it and hands over the memory; the new host
 * takes it; then the hold ends and the new host arms it. Any step that fails ends the hold all the
 * same: a watch that repeats an old item is better than one that is off. The hold is in memory, so
 * a restart half way arms it on the new host the same way.
 */
import { WALNUT_HOME } from '../../constants.js';
import { log } from '../../logging/index.js';
import type { TriggerMemory } from '../../providers/service-set-move-checks.js';

/** Per trigger, how many moves of it hold it: one started over another ends only its own hold. */
const held = new Map<string, number>();
export const heldForMove = (triggerId: string): boolean => (held.get(triggerId) ?? 0) > 0;

const SNAPSHOT_CAPABILITY = 'trigger-state-snapshot-v1';

/** One host's daemon, as this uses it. */
export interface TriggerHostLink {
  send(cmd: string, params: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  hasCapability(cap: string): boolean;
  pushTriggersNow(): Promise<void>;
}

export interface TriggerHostMoveDeps {
  link(host: string): Promise<TriggerHostLink | null>;
  sleep(ms: number): Promise<void>;
}

const realDeps: TriggerHostMoveDeps = {
  link: async (host) => (await import('../../providers/daemon-connection.js')).getConnectedDaemonConnection(host) as TriggerHostLink | null,
  sleep: (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); }),
};

/** Hold the trigger off every push from now on. Answers what ends this hold (once). */
export function holdForMove(triggerId: string): () => void {
  held.set(triggerId, (held.get(triggerId) ?? 0) + 1);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const left = (held.get(triggerId) ?? 1) - 1;
    if (left > 0) held.set(triggerId, left); else held.delete(triggerId);
  };
}

/** Moves of one trigger run one after another: a second change of its host reads where the first one left it. */
const chains = new Map<string, Promise<unknown>>();

/**
 * Carry a held trigger's memory from one host to the other and arm it there. Answers whether the memory
 * came along: `nothing` when the old host kept none. Never throws, and always ends the hold (`release`).
 */
export function moveTriggerMemory(triggerId: string, from: string, to: string, release: () => void, deps: TriggerHostMoveDeps = realDeps): Promise<'carried' | 'nothing' | 'lost'> {
  const run = (chains.get(triggerId) ?? Promise.resolve()).then(() => carry(triggerId, from, to, release, deps));
  chains.set(triggerId, run);
  void run.finally(() => { if (chains.get(triggerId) === run) chains.delete(triggerId); });
  return run;
}

async function carry(triggerId: string, from: string, to: string, release: () => void, deps: TriggerHostMoveDeps): Promise<'carried' | 'nothing' | 'lost'> {
  let outcome: 'carried' | 'nothing' | 'lost' = 'lost';
  let source: TriggerHostLink | null = null;
  let target: TriggerHostLink | null = null;
  try {
    const { takeTriggerMemory, seedTriggerMemory } = await import('../../providers/service-set-move-checks.js');
    source = await deps.link(from);
    target = await deps.link(to);
    const as = (hostKey: string, l: TriggerHostLink) => ({
      hostKey, home: WALNUT_HOME, send: l.send.bind(l), hasCapability: l.hasCapability.bind(l), workUnderWay: () => 0, walnutId: async () => '',
    });
    await source?.pushTriggersNow();
    if (source?.hasCapability(SNAPSHOT_CAPABILITY)) {
      const memory: TriggerMemory[] = await takeTriggerMemory(as(from, source), [triggerId], deps.sleep);
      if (!memory.length) outcome = 'nothing';
      else if (target) {
        const { left, refused, kept } = await seedTriggerMemory(as(to, target), memory);
        if (!left.length && !refused.length && !kept?.length) outcome = 'carried';
        else log.cron.warn('trigger moved to another host without what it had seen', { jobId: triggerId, from, to, why: refused[0] ?? (kept?.length ? 'the new host kept another memory of it' : 'the new host did not take it') });
      } else log.cron.warn('trigger moved to another host without what it had seen', { jobId: triggerId, from, to, why: 'its new host is not connected' });
    } else log.cron.warn('trigger moved to another host without what it had seen', { jobId: triggerId, from, to, why: source ? 'its old host cannot hand it over' : 'its old host is not connected' });
  } catch (err) {
    log.cron.warn('trigger moved to another host without what it had seen', { jobId: triggerId, from, to, why: err instanceof Error ? err.message : String(err) });
  } finally {
    release();
    // The old host again too: a drop it did not take the first time would leave both running it.
    await Promise.all([source, target].map((l) => l?.pushTriggersNow().catch(() => {})));
  }
  if (outcome !== 'lost') log.cron.info('trigger moved to another host', { jobId: triggerId, from, to, memory: outcome });
  return outcome;
}
