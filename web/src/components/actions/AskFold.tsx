/**
 * A card that waits on the user, folded by its × (NoticeClose) to one line (2026-11-23, the user, of
 * a question card that kept showing over his chat: asking for a way to collapse it). Closing never
 * answers: the line says what still waits and Show opens the card again where it was.
 *
 * One line for every such fold: the strip above a chat (SessionActionStrip), a task row's Action
 * needed, the Org page's Needs you rows and thread cards, a Board card's prompt. Its look is the top
 * thread's folded line (top-thread.css), so a folded ask reads the same everywhere.
 */
import { useEffect, type ReactNode } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { keepViewIds, usePageViewOf, viewKey } from '@/utils/view-memory';
import '@/styles/top-thread.css';
import './ask-fold.css';

const isText = (v: unknown): v is string => typeof v === 'string';
const SAME = (kept: string, now: string) => kept === now;
/**
 * What a fold kept with the news it covered looks like: `<signature>|@<tokens>` (useAskFold `news`:
 * the unread words on the card then, one short token each, NEWS_SEP between). A fold kept without it
 * (an older build's, a place that passes no news) or with an older build of it (a time: it holds a ':')
 * covers what the card shows now.
 */
export const FOLD_NEWS = '|@';
export const NEWS_SEP = '.';
const splitFold = (v: string): { sig: string; news?: string } => {
  const i = v.lastIndexOf(FOLD_NEWS);
  if (i < 0) return { sig: v };
  const news = v.slice(i + FOLD_NEWS.length);
  return { sig: v.slice(0, i), ...(news.includes(':') ? {} : { news }) };
};
const tokens = (v: string): string[] => (v ? v.split(NEWS_SEP) : []);
/** Whether `now` holds unread words his fold did not cover (any token not among the kept ones), whatever their time. */
const hasNewWords = (now: string, kept: string): boolean => { const was = new Set(tokens(kept)); return tokens(now).some((x) => !was.has(x)); };

/** The name his Show on a card that starts folded is kept under, beside its place's fold. */
export const OPENED = '-opened';

/**
 * A place with more cards than view-memory's usual VIEW_IDS_MAX keeps up to `max` folds and as many
 * Shows, the oldest dropped first. The empty pair an older build stored for a Show means nothing
 * (a missing pair reads the same), so the key's next write clears them.
 */
export function keepAskFolds(place: string, max: number): void {
  const empty = (v: unknown) => v === '';
  keepViewIds(viewKey('ask-fold', place), max, empty);
  keepViewIds(viewKey('ask-fold', `${place}${OPENED}`), max, empty);
}

/**
 * Whether the user folded this card, kept per card id (a view choice, utils/view-memory.ts): the
 * same ask stays one line in every place that shows it and over a reload. `signature` is what it
 * asks now: a new ask on the same card (another question, a new state) opens again by itself, and
 * the fold kept for the old one is dropped then, so the card coming back later to the words it had
 * when folded (a thread back in Needs you with a new question) never arrives folded. `signature` ''
 * is not known now (its live status still loading): the fold is kept, as over a reload. `id` '' is
 * a place with no card: nothing to fold or drop. `same(kept, now)`: whether what it asks now is
 * still what was folded (default: the same words); a card of several asks folds while it asks
 * nothing it did not ask then (one answered keeps it folded, a new one opens it).
 *
 * `startsFolded` (a Threads card, experiment threads_fold_by_state; left out, a card starts open
 * as before): whether the card starts folded with no choice of his. His Show on it is kept as
 * "opened for this signature" under a name of its own (`<place>-opened`), so the fold's stored
 * value keeps its one meaning (folded for this signature: an older client's folds stay folded) and
 * an older client, which reads only the fold, never sees the new value. Each choice clears the
 * other, and a new signature drops both, so the card's new word starts as its rule says.
 *
 * A choice is cleared by removing its pair, never by storing an empty one: each key holds only so
 * many ids, and an empty pair would push one of his real choices out.
 *
 * `news` (a Threads card with threads_holding_ack in force): the unread words on it, a token each
 * ('' for none, thread-fold-default.ts unreadNewsOf). His fold is kept with them and holds for what the
 * card showed then: any unread words not among them open the card again, whatever their time (a turn
 * end heard late keeps its own time; 2026-12-08, the lead's ruling: new words are new content for him),
 * and his Acknowledge of some of them keeps it folded (what is kept narrows to what is left). A fold kept
 * without them (written before this) covers what the card shows now, and is kept from then on with
 * them. A kept value's news part is never a reason to lose his fold: read with no `news` (the switch
 * off, another tab on an older state) the fold holds by its signature and the kept value is left as it
 * is. His Show is unaffected.
 */
export function useAskFold(place: string, id: string, signature: string, same: (kept: string, now: string) => boolean = SAME, startsFolded?: boolean, news?: string): { folded: boolean; byDefault: boolean; fold: () => void; show: () => void; unshow: () => void } {
  const [at, setAt, clearAt] = usePageViewOf('ask-fold', place, id, '', isText);
  const byRule = startsFolded !== undefined;
  const [opened, setOpened, clearOpened] = usePageViewOf('ask-fold', `${place}${OPENED}`, byRule ? id : '', '', isText);
  const kept = !!id && at !== '' && !!signature;
  // What is kept is the signature, and the news the fold covered when there is any (always split off).
  const keptFold = splitFold(at);
  const value = news !== undefined ? `${signature}${FOLD_NEWS}${news}` : signature;
  const newWords = news !== undefined && keptFold.news !== undefined && hasNewWords(news, keptFold.news);
  const foldedByHim = kept && same(keptFold.sig, signature) && !newWords;
  const openKept = byRule && !!id && opened !== '' && !!signature;
  const openedByHim = openKept && opened === signature;
  const byDefault = !foldedByHim && !openedByHim && !!startsFolded && !!id && !!signature;
  // A new ask drops the fold; a folded card whose asks narrowed (one answered) keeps only the rest,
  // so one of them asked again later is new to it.
  // Read with no news, a fold kept with news is left as it is (P1: never cleared nor rewritten for it).
  const next = !kept || at === value || (news === undefined && foldedByHim && keptFold.sig === signature) ? null : foldedByHim ? value : '';
  useEffect(() => { if (next === null) return; if (next) setAt(next); else clearAt(); }, [next, setAt, clearAt]);
  // A new ask drops his Show too.
  const dropOpened = openKept && !openedByHim;
  useEffect(() => { if (dropOpened) clearOpened(); }, [dropOpened, clearOpened]);
  // Show and fold run this render's values whenever they are called (useLeanCallback): a holder that keeps
  // Show past his fold (the stay's Undo of his x, useAckStay `unfolds`) called a Show made before the fold,
  // which saw no fold to clear and left the card folded (QA 2026-12-14: back from its grey as one line, 900 px to 50 px).
  const fold = useLeanCallback(() => { if (!id || !signature) return; setAt(value); if (byRule && opened !== '') clearOpened(); }, [id, signature, value, byRule, opened, setAt, clearOpened]);
  const show = useLeanCallback(() => {
    if (!id) return;
    // Only a fold he made is cleared: a card folded by its rule has no pair to clear.
    if (at !== '') clearAt();
    if (startsFolded && signature) setOpened(signature);
  }, [id, at, startsFolded, signature, clearAt, setOpened]);
  // His Show goes, his fold stays as it is: the card starts by its rule again.
  const unshow = useLeanCallback(() => { if (byRule && opened !== '') clearOpened(); }, [byRule, opened, clearOpened]);
  return { folded: foldedByHim || byDefault, byDefault, fold, show, unshow };
}

/** `same` for a card of several asks whose signature is their ids, one per line (foldIds). */
export const foldIds = (ids: readonly string[]): string => ids.join('\n');
export const asksNothingNew = (kept: string, now: string): boolean => {
  const was = new Set(kept.split('\n'));
  return now.split('\n').every((x) => was.has(x));
};

/** The class a fold line's words take, so a long one ends in an ellipsis and Show stays whole. */
export const FOLD_WORDS = 'top-thread-line-title';

/**
 * One folded ask: its dot (red: it waits on him) or its own `mark` (a thread's state), `lead`
 * ("Waits on you"), its words, `extra` (a count, a pager) and Show. The words are the agent's,
 * drawn beside the Show button, never inside a button (their links open on their own); a click
 * elsewhere on the line shows the card too.
 */
export function AskFoldLine({ testId, showTestId, words, mark, lead, extra, title = 'Show it again', onShow, live, className = '', goesTo }: {
  /** Marks Show as a key that works on a greyed row (utils/stay-live.ts STAY_LIVE). */
  live?: object;
  testId: string;
  showTestId: string;
  /** What it asks, in a span or AgentText with the FOLD_WORDS class. */
  words: ReactNode;
  /** In place of the red dot: what the card says it is (a thread's group dot and word). */
  mark?: ReactNode;
  lead?: string;
  extra?: ReactNode;
  title?: string;
  onShow: () => void;
  className?: string;
  /** Show takes him somewhere else (a Tree row goes to its card in the List): its name for a screen reader, and it opens nothing here. */
  goesTo?: string;
}) {
  return (
    <div className={`top-thread-line ask-fold-line ${className}`.trim()} data-testid={testId}
      onClick={(e) => { if (!(e.target as HTMLElement).closest('a, button')) onShow(); }}>
      {mark ?? <i className="top-thread-dot is-needs" aria-hidden="true" />}
      {lead && <><span className="ask-fold-lead">{lead}</span><span aria-hidden="true">{' · '}</span></>}
      {words}
      {extra}
      <button type="button" className="btn btn-link btn-sm ask-fold-show" data-testid={showTestId} {...(goesTo ? { 'aria-label': goesTo } : { 'aria-expanded': false })} {...live}
        onClick={(e) => { e.stopPropagation(); onShow(); }} title={title}>Show</button>
    </div>
  );
}
