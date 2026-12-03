/**
 * "Part of <parent title>" on a card (experiment threads_layers; 2026-12-03, the user: show every
 * thread as its own card; it may carry its parent thread's title, a link, and nothing else of the
 * parent). One quiet line under the card's own title, never wrapped: the parent's title is the link
 * (askThreadFocus: its card is brought into view and marked, the folded group it sits in opens first,
 * as a chat message's thread line does), cut with an ellipsis when long; the console's own peek
 * (utils/truncation-peek.ts) shows the whole text on hover, so no title attribute repeats it. A thread
 * Walnut put there by itself (threads_layers_auto) adds " · put here by Walnut · Take out" on the
 * same line, the one-click undo. A named parent has no card to go to: plain text.
 * The rule of which line a card gets is core/org/thread-layers-view.ts `parentLines`; every surface
 * that draws a thread's card reads it here (the lists, the top of a chat).
 */
import { parentLines, type ParentLine } from '@open-walnut/thread-groups';
import { useExperimental } from '@/hooks/useExperimental';
import type { OrgThread } from '@/api/org-threads';
import { askThreadFocus } from './thread-focus';
import { useThreadLayerMove } from './useThreadLayerMove';
import type { OrgThreadsState } from './useOrgThreads';
import '@/styles/thread-layers.css';

/** The lines of one list of threads, read once per list and switch (every card of a list asks for its own). */
const read = new WeakMap<readonly OrgThread[], [Map<string, ParentLine> | undefined, Map<string, ParentLine> | undefined]>();

export function linesOf(all: readonly OrgThread[], walnutOn: boolean): Map<string, ParentLine> {
  const slot = read.get(all) ?? [undefined, undefined];
  const at = walnutOn ? 1 : 0;
  slot[at] ??= parentLines(all, walnutOn);
  read.set(all, slot);
  return slot[at]!;
}

export function ThreadParentLine({ t, all, state, node }: {
  t: OrgThread; all: readonly OrgThread[]; state: OrgThreadsState | undefined;
  /** The node's task id: where the link goes. */
  node: string | undefined;
}) {
  const on = useExperimental('threads_layers');
  const walnutOn = useExperimental('threads_layers_auto');
  const move = useThreadLayerMove(state);
  const line = on && !t.owner ? linesOf(all, walnutOn).get(t.id) : undefined;
  if (!line) return null;
  return (
    <p className="org-thread-parent-line" data-testid="org-thread-parent-line" data-parent-id={line.id}>
      <span className="org-thread-parent-lead">Part of</span>{' '}
      {line.linkable && node
        ? <button type="button" className="btn btn-sm btn-link btn-link-inline org-thread-parent-title" data-testid="org-thread-parent-link" onClick={() => askThreadFocus(node, line.id)}>{line.title}</button>
        : <span className="org-thread-parent-name" data-testid="org-thread-parent-name">{line.title}</span>}
      {line.walnut && (
        <span className="org-thread-parent-by">
          {' \u00b7 put here by Walnut \u00b7 '}
          <button type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-parent-takeout" title="Walnut read it as part of this matter: take it out" onClick={() => { void move(t, null); }}>Take out</button>
        </span>
      )}
    </p>
  );
}
