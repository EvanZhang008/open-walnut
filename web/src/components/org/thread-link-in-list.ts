/**
 * A thread link clicked inside a Threads list goes to that thread's card in the list when the list
 * has it, a thread of a task below included (experiment threads_ref_cards). One it does not hold
 * opens where he clicked, as anywhere else (utils/thread-open-here.ts). One merged into the card he
 * clicked on is shown on that card (thread-merged-show.ts).
 */
import { useEffect, type RefObject } from 'react';
import { useExperimental } from '@/hooks/useExperimental';
import { claimAgentLinkClick, clickedThreadLink } from '@/utils/open-anywhere';
import { askThreadFocus } from './thread-focus';
import { showMergedHere } from './thread-merged-show';

export function useThreadLinkInList(root: RefObject<HTMLElement | null>, node: string | undefined, threads: ReadonlyArray<{ id: string; owner?: { task_id: string } }> | null | undefined): void {
  const on = useExperimental('threads_ref_cards');
  useEffect(() => {
    const el = root.current;
    if (!on || !el || !node || !threads) return undefined;
    const onClick = (e: MouseEvent) => {
      const link = clickedThreadLink(e);
      if (link && showMergedHere(link.id, link.anchor)) { claimAgentLinkClick(e); e.preventDefault(); return; }
      const t = link ? threads.find((x) => x.id === link.id) : undefined;
      if (!t) return;
      claimAgentLinkClick(e);
      e.preventDefault();
      askThreadFocus(node, t.id, t.owner ? { owner: t.owner.task_id } : {});
    };
    el.addEventListener('click', onClick);
    return () => el.removeEventListener('click', onClick);
  }, [on, root, node, threads]);
}
