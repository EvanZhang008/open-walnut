/**
 * "Under <parent>" on a card drawn alone (experiment threads_layers, rule 5 and the lone branch):
 * the branch waiting on him in Needs you, a lone open branch, a closed one. When the parent card is
 * in this list the mark jumps to it (thread-layers-context.ts jumpToParent); otherwise it only says
 * where the thread belongs. The parent's own thread, drawn alone, says it has branches instead. One
 * Walnut put there by itself carries the row's quiet "Walnut put it here · Take out" under it
 * (WalnutPlacedMark.tsx), so the card says who placed it and undoes it in one click too.
 */
import type { UnderMark } from '@open-walnut/thread-groups';
import type { OrgThread } from '@/api/org-threads';
import { jumpToParent, useThreadLayers } from './thread-layers-context';
import type { OrgThreadsState } from './useOrgThreads';
import { WalnutPlacedMark } from './WalnutPlacedMark';

export function ThreadUnderMark({ under, t, state }: { under: UnderMark; t: OrgThread; state: OrgThreadsState | undefined }) {
  const auto = under.self ? null : <WalnutPlacedMark t={t} state={state} parentTitle={under.title} onCard />;
  return <><UnderLine under={under} />{auto}</>;
}

function UnderLine({ under }: { under: UnderMark }) {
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
