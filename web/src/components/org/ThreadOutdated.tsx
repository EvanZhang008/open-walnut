/**
 * "Outdated" on a thread card (experiment threads_organize): its agent was asked to bring its words
 * up to date and answered instead that they no longer hold, in one sentence of why. One quiet line
 * with the card's other lines under its title, on the node's own card and on the card of a task
 * below alike. The card stays what it was: nothing closes by itself, Close thread is his key.
 *
 * Drawn only from the server's one rule (core/org/organize/outdated.ts outdatedOf): the flag holds
 * while the card is open and its node wrote nothing on it since.
 */
import type { OrgThread } from '@/api/org-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { outdatedOf } from '../../../../src/core/org/organize/outdated';
import { ORGANIZE_ID } from '../../../../src/core/org/organize/types';
import { OUTDATED_WORD } from './thread-organize-model';
import '@/styles/thread-organize.css';

export function ThreadOutdated({ t }: { t: OrgThread }) {
  const on = useExperimental(ORGANIZE_ID);
  const flag = on ? outdatedOf(t) : undefined;
  if (!flag) return null;
  return (
    <p className="org-thread-follows org-thread-outdated" data-testid="org-thread-outdated">
      <strong className="org-thread-outdated-word">{OUTDATED_WORD}</strong> <span data-testid="org-thread-outdated-why">{flag.why}</span>
    </p>
  );
}
