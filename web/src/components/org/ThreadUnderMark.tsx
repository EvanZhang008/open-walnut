/**
 * "Under <parent>" on a card drawn alone (experiment threads_layers, rule 5 and the lone branch):
 * the branch waiting on him in Needs you, a lone open branch, a closed one. When the parent card is
 * in this list the mark jumps to it (thread-layers-context.ts jumpToParent); otherwise it only says
 * where the thread belongs. The parent's own thread, drawn alone, says it has branches instead.
 */
import type { UnderMark } from '@open-walnut/thread-groups';
import { jumpToParent, useThreadLayers } from './thread-layers-context';

export function ThreadUnderMark({ under }: { under: UnderMark }) {
  const layers = useThreadLayers();
  const words = under.self ? 'Its branches are in a card below' : `Under “${under.title}”`;
  if (!under.card) return <p className="org-thread-under" data-testid="org-thread-under" data-parent-id={under.id}>{words}</p>;
  return (
    <p className="org-thread-under" data-testid="org-thread-under" data-parent-id={under.id}>
      {under.self ? words : <>Belongs to <b>{`“${under.title}”`}</b></>}{' \u00b7 '}
      <button
        type="button" className="btn btn-sm btn-link btn-link-inline" data-testid="org-thread-under-jump"
        title={`Show the card of "${under.title}" with its other threads`}
        onClick={(e) => jumpToParent(e.currentTarget.closest<HTMLElement>('[data-testid="org-threads"]'), `parent-${under.id}`, layers?.reveal)}
      >Show</button>
    </p>
  );
}
