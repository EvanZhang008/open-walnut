/**
 * "Part of <parent title>" on a card (experiment threads_layers; 2026-12-03, the user: show every
 * thread as its own card; it may carry its parent thread's title, a link, and nothing else of the
 * parent). One quiet line of plain text under the card's own title: the parent's title is the link
 * and is never cut (it is the only name of where the link goes), so a long one wraps inside the card.
 * A click asks the node's Threads to bring the parent's card into view and mark it, the folded group it
 * sits in opening first (askThreadFocus, as a chat message's thread line does); on the card at the top
 * of a chat whose Threads pane is closed it opens that pane too (the chat's `showOwn`), unless the
 * parent is itself on the top. A thread Walnut put there by itself (threads_layers_auto) adds
 * " · put here by Walnut · Take out" on the same line, the one-click undo (mod+z takes it back too).
 * A named parent, or one that is no card of this list, has no card to go to: plain text.
 * The rule of which line a card gets is core/org/thread-layers-view.ts `parentLines`; every surface
 * that draws a thread's card reads it here (the lists, the top of a chat).
 */
import { useContext } from 'react';
import { parentLines, type ParentLine } from '@open-walnut/thread-groups';
import { useExperimental } from '@/hooks/useExperimental';
import type { OrgThread } from '@/api/org-threads';
import { ReplyThreadContext } from '@/components/sessions/reply-thread-line';
import { askThreadFocus, topShows } from './thread-focus';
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
  const host = useContext(ReplyThreadContext);
  const line = on && !t.owner ? linesOf(all, walnutOn).get(t.id) : undefined;
  if (!line) return null;
  const show = () => {
    if (!node) return;
    askThreadFocus(node, line.id);
    // The card on top of a chat: the Threads pane may be closed, and only it can show the parent's card.
    if (host && host.chat === node && !topShows(node, line.id)) host.showOwn();
  };
  return (
    <p className="org-thread-parent-line" data-testid="org-thread-parent-line" data-parent-id={line.id}>
      Part of{' '}
      {line.linkable && node
        ? <button type="button" className="btn btn-sm btn-link btn-link-inline org-thread-parent-title" data-testid="org-thread-parent-link" onClick={show}>{line.title}</button>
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
