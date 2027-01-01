/**
 * Handled conversations in By conversation of the lighter cards (threads_light_card), folded as the List folds them, so that handled
 * Requests take no room from open ones: one quiet line where each stands, and neighbours of one thread one line together,
 * "3 handled Requests", which a press opens to a line each. Never one that waits for the user, nor one with a draft begun; one
 * handled while the list is in view stays as it is until the user comes back to it (ThreadTimeList.tsx keptOf).
 */
import type { ReactNode } from 'react';
import { DisclosureButton } from '@/components/controls';
import { fullTime, timeAgo } from '@/utils/time';
import { draftHolds } from '@/utils/drafts';
import { cardHeads } from './request-runs';
import { cardDraftKey, wroteAnswer } from './thread-box-draft';
import { unsentIn } from './unsent-in';
import { handledWords } from './thread-light-foot';
import { boxesIn, requestOf, type Conversation } from './thread-time-model';

/** A draft the user began, or a picture alone, stands in `c`, so it is never a line: in a Reply of it, for its question, or, in its thread's `first`, in "Reply to thread". */
export const wroteIn = (c: Conversation, first: boolean): boolean =>
  !!c.b && (unsentIn(c.t, boxesIn(c)).length > 0 || (boxesIn(c).some((b) => b.kind === 'decision') && wroteAnswer(c.t.id)) || (first && draftHolds(cardDraftKey(c.t.id))));

/** Handled neighbours of one thread. */
export interface Handled { key: string; list: Conversation[] }
export type Row = Conversation | Handled;
export const isHandled = (r: Row): r is Handled => 'list' in r;
/** The conversations a row holds. */
export const heldIn = (r: Row): readonly Conversation[] => (isHandled(r) ? r.list : [r]);

const sameThread = (a: Conversation, b: Conversation): boolean => a.t.id === b.t.id && a.t.owner?.task_id === b.t.owner?.task_id;
/** `list` as rows: handled ones (`through`) that follow each other and are of one thread share one. Pure. */
export function handledRows(list: readonly Conversation[], through: (c: Conversation) => boolean): Row[] {
  const out: Row[] = [];
  let run: Conversation[] = [];
  const end = () => { if (run.length > 1) out.push({ key: `handled ${run[0]!.id}`, list: run }); else out.push(...run); run = []; };
  for (const c of list) {
    if (!c.b || !through(c)) { end(); out.push(c); continue; }
    if (run.length && !sameThread(run[0]!, c)) end();
    run.push(c);
  }
  end();
  return out;
}

/** As many of `rows` as hold `n` conversations, a row whole. Pure. */
export function firstRows(rows: readonly Row[], n: number): Row[] {
  const out: Row[] = [];
  let held = 0;
  for (const r of rows) { if (held >= n) break; out.push(r); held += heldIn(r).length; }
  return out;
}

/** The line of `h`, and what it opens (`children`), each a line of its own. `thread`: what a jump to its thread finds, where that one is behind it. */
export function HandledLine({ h, open, onTurn, now, thread, children }: { h: Handled; open: boolean; onTurn: () => void; now: number; thread: Readonly<Record<string, string>>; children: ReactNode }) {
  const { t } = h.list[0]!, n = h.list.length, heads = cardHeads(t), only = h.list.every((c) => !!requestOf(c, heads)), at = h.list.reduce((a, c) => (c.at > a ? c.at : a), '');
  return <>
    <li className="thread-time-item is-read is-line is-handled" data-testid="thread-time-handled" data-thread-id={t.id} data-within={open ? undefined : h.list.map((c) => c.id).join('\n')} {...thread}>
      <DisclosureButton expanded={open} block className="thread-time-line light-time-line" data-testid="thread-time-handled-key" onClick={onTurn}
        trailing={<span className="thread-time-when" title={fullTime(at)}>{timeAgo(at, { now })}</span>}>
        <span className="thread-time-line-name">{handledWords(n, only)}</span>
        <span className="thread-time-line-words">{t.title}</span>
      </DisclosureButton>
    </li>
    {open && children}
  </>;
}
