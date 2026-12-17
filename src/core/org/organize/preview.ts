/**
 * The preview of Organize on one node (the menu's counts): what a run of each action would touch,
 * with no model call, nothing changed and nothing sent.
 *
 * What the actions read is read ONCE for the whole preview (the node's threads, the rules' context,
 * the node's record: PreviewShared), and the preview has one deadline: at it, it answers what it has,
 * an action that is not done counted as zero, with `partial: true`. An action that counts over many
 * pairs yields to the event loop between them (merge.action.ts), so a long list never holds the
 * server.
 */
import { fitToCaller } from '../../fast-model-call.js';
import { ORGANIZE_ACTIONS } from './registry.js';
import type { OrganizeAction, OrganizeActionId, PreviewShared, PreviewWho } from './types.js';

/** How long one preview may take, and the least it is given when its caller is about to stop waiting. */
export const PREVIEW_MS = 8_000;
const PREVIEW_MIN_MS = 500;

/**
 * Each action's counts under its id, and `partial` when the deadline cut a count short. `who`: for an
 * action that asks agents, who a run would reach by name (its confirm says them); absent for an
 * action cut short, and for a node with nobody to name.
 */
export type OrganizePreview = { [K in OrganizeActionId]?: Record<string, number> } & { partial?: true; who?: { [K in OrganizeActionId]?: PreviewWho } };

const once = <T>(read: () => Promise<T>): (() => Promise<T>) => {
  let hit: Promise<T> | undefined;
  return () => (hit ??= read());
};

/** What one preview shares among its actions. `ms`: the time it has. */
export function previewShared(node: string, now: number, ms: number): PreviewShared & { partial: boolean } {
  const file = once(async () => (await import('../threads-store.js')).readThreads(node));
  const shared = {
    now,
    until: now + ms,
    partial: false,
    file,
    context: once(async () => (await import('./close.action.js')).closeContext(node, now)),
    record: once(async () => {
      const { readAudit, emptyNode } = await import('../thread-audit-store.js');
      return (await readAudit()).nodes[node] ?? emptyNode();
    }),
    cut() { shared.partial = true; },
  };
  return shared;
}

/** The counts of every action for `node`. Never past its deadline: `partial` says some counts are not whole. `actions`: the registry (tests hand their own). */
export async function organizePreview(node: string, opts: { now?: number; ms?: number; actions?: readonly OrganizeAction[] } = {}): Promise<OrganizePreview> {
  const now = opts.now ?? Date.now();
  const ms = opts.ms ?? Math.max(PREVIEW_MIN_MS, fitToCaller(PREVIEW_MS, now) ?? 0);
  const shared = previewShared(node, now, ms);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); timer.unref?.(); });
  try {
    const rows = await Promise.all((opts.actions ?? ORGANIZE_ACTIONS).map(async (a) => {
      // The names ride the counts: one race, so an action cut short names nobody rather than half of them.
      const run = Promise.all([a.preview(node, shared), a.who ? a.who(node, shared) : undefined]);
      // A count that fails after the deadline answered for it is nobody's to hear.
      run.catch(() => undefined);
      const got = await Promise.race([run, late]);
      if (got === null) shared.cut();
      return [a.id, got?.[0] ?? Object.fromEntries(a.counts.map((k) => [k, 0])), got?.[1]] as const;
    }));
    const who = Object.fromEntries(rows.filter((r) => r[2] && (r[2].agents.length || r[2].unreached.length)).map((r) => [r[0], r[2]]));
    return {
      ...(Object.fromEntries(rows.map((r) => [r[0], r[1]])) as { [K in OrganizeActionId]?: Record<string, number> }),
      ...(Object.keys(who).length ? { who } : {}),
      ...(shared.partial ? { partial: true as const } : {}),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
