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
import type { OrganizeAction, OrganizeActionId, PreviewShared } from './types.js';

/** How long one preview may take, and the least it is given when its caller is about to stop waiting. */
export const PREVIEW_MS = 8_000;
const PREVIEW_MIN_MS = 500;

/** Each action's counts under its id, and `partial` when the deadline cut a count short. */
export type OrganizePreview = { [K in OrganizeActionId]?: Record<string, number> } & { partial?: true };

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
      const run = a.preview(node, shared);
      // A count that fails after the deadline answered for it is nobody's to hear.
      run.catch(() => undefined);
      const counts = await Promise.race([run, late]);
      if (counts === null) shared.cut();
      return [a.id, counts ?? Object.fromEntries(a.counts.map((k) => [k, 0]))] as const;
    }));
    return { ...(Object.fromEntries(rows) as { [K in OrganizeActionId]?: Record<string, number> }), ...(shared.partial ? { partial: true as const } : {}) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
