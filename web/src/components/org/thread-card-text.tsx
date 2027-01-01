/**
 * The words on a thread card (OrgThreads.tsx): its summary, the node's answer as its chat shows it
 * and the user's own messages, every one whole on an open card, with no fold: a fold would cut an
 * answer behind "Show all" and could leave later messages out of scroll reach.
 * Only the card above a chat folds them (CardTextFolds, given by TopThread.tsx alone): one
 * compact card by design, its long words a few lines with the rest one click away
 * (common/TextFold.tsx). A long path or address in any of them reads as a short name, the whole
 * one its tooltip (utils/short-link-labels.ts; tests/web/thread-card-words-guard.test.ts,
 * tests/web/thread-card-whole-text.test.ts).
 */
import { createContext, useCallback, useContext, useMemo, useRef, type ReactNode } from 'react';
import { RichMarkdown } from '@/components/chat/RichBlocks';
import { TextFold } from '@/components/common/TextFold';
import { AgentText } from '@/components/common/AgentText';
import { MessageAbout, rowAbout } from '@/components/sessions/message-about';
import { stripTurnMarker } from '@/utils/turn-end-marker';
import { stripQuestionTag } from '@/utils/question-tag';
import { useEntityClickHandler } from '@/hooks/useEntityClickHandler';
import { useAgentFileOpener } from '@/hooks/useAgentFileOpener';
import type { AgentTextSource } from '@/utils/agent-text-source';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { cardAnswerWordsOn } from '@open-walnut/user-status';
import { summaryAt, type SummaryLine } from '@open-walnut/thread-view';
import { clockTime, pointInTime } from '@/utils/time';
import { THREAD_WORDS_SOURCE } from './thread-text-source';
import { HisOwnWords } from './card-id-words';
import { useHadOnScreen, type Drawn } from './had-on-screen';
import { bodyWithoutHead, bodyWithoutTitle } from './thread-tldr';

/** A clock time today, a day and time before: when an answer came, the way a chat shows it (every card part's one rule). */
export function clock(at: string, now: number): string {
  const words = pointInTime(at, { now });
  return words.startsWith('today ') ? clockTime(at) : words;
}

/**
 * Whether a card's long words fold here: only in the card above a chat (TopThread.tsx), which is one
 * compact card by design; every other place draws a card's words whole, at their natural height.
 */
export const CardTextFolds = createContext(false);

/**
 * The line a card's head draws under its title (thread-tldr.ts headTldrOf), given by the card around
 * its boxes and conversation: a reply or answer drawn in it never opens with that line again
 * (bodyWithoutHead). None outside a card that names its thread.
 */
export const CardHeadLine = createContext<string | null>(null);

/**
 * Whether a card's boxes behind Load earlier are open, kept by the card (its head counts only the
 * replies it draws: thread-tldr.ts drawnOnNodeCard `earlierOpen`) and read by its boxes
 * (thread-card-boxes.tsx BoxesGround). None outside a card: the boxes keep their own.
 */
export const CardEarlierOpen = createContext<readonly [boolean, (open: boolean) => void] | null>(null);

/** Long words, whole; above a chat folded to a few lines, the toggle under them at the left (org-threads.css cuts them). */
function Fold({ children, className, testId }: { children: ReactNode; className: string; testId: string }) {
  if (!useContext(CardTextFolds)) return <div className={className} data-testid={testId}>{children}</div>;
  return <TextFold className={`org-thread-fold ${className}`} testId={testId} toggleClassName="org-thread-toggle">{children}</TextFold>;
}

/** Which answer of the thread the card's words round here are, on a card drawn without boxes: with them on his screen he has had it (had-on-screen.ts). None: no answer, or the box round them says it. */
export const WordsSayContext = createContext<Drawn | null>(null);
/** The node's summary, whole, as that: the answer it was taken from, else the summary's own. A line cut from an answer stands for none. */
export const summarySays = (t: OrgThread, s: SummaryLine<OrgThreadMessage>): Drawn => {
  const his = s.exchange?.messages.at(-1)?.id;
  return { thread: t.id, ids: [his ?? 'description'], at: (his && s.exchange?.answer?.at) || s.at || summaryAt(t) };
};

/**
 * A card's own words (the node's summary, Walnut's stand-in for it, a held ask's question and
 * reply), shown whole: never a line clamp and never a fold, since a cut card hides its words
 * (only the card above a chat may shorten them). A long path or address in them
 * reads short (shortLinks), which is what keeps a long card short. Every
 * card body goes through here (tests/web/thread-card-words-guard.test.ts).
 */
export function CardWords({ children, testId, className = '', data }: {
  children: ReactNode; testId: string; className?: string; data?: Record<`data-${string}`, string | undefined>;
}) {
  const root = useRef<HTMLDivElement>(null);
  useHadOnScreen(root, useContext(WordsSayContext));
  return <div ref={root} className={`org-thread-summary${className ? ` ${className}` : ''}`} data-testid={testId} {...data}>{children}</div>;
}

/**
 * The node's answer as its chat shows it, whole (folded above a chat: Fold). A
 * path or a picture in it is its writer's (`source`): this block opens and loads from that machine
 * itself and keeps the click, so nothing around it opens the same link a second time.
 */
export function Answer({ text, title, about, at, by, known, now, testId = 'org-thread-answer', re, source }: {
  text: string; about?: string[]; at: string; by: string; known: boolean; now: number; testId?: string;
  /** The title it is drawn under, which its words never say again (thread-tldr.ts bodyWithoutTitle): words that were only the title draw no body. Nor its head's line as their opening (CardHeadLine). */
  title: string | null;
  /** His words it answers, one line, on a card (the conversation shows them in full instead). */
  re?: string;
  /** Who wrote these words (./thread-text-source.ts); unknownSource when Walnut did not record it. */
  source: AgentTextSource;
}) {
  const head = useContext(CardHeadLine);
  const body = useMemo(() => bodyWithoutHead(bodyWithoutTitle(stripTurnMarker(stripQuestionTag(text)), title), head), [text, title, head]);
  const ids = useMemo(() => rowAbout(about, text), [about, text]);
  // Its own opener: the session record is read on a click, never on mount; a lookup still in
  // flight is dropped when the source changes or the block unmounts (useAgentFileOpener).
  const file = useAgentFileOpener(source);
  // An unknown writer refuses a relative path too, as AgentText does (never a search of every host).
  const onEntityClick = useEntityClickHandler(undefined, file.onFileOpen, file.fileHost, file.fileSessionId, file.refusesAll);
  const onClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    onEntityClick(e);
    // Handled here: the list around it must not handle the same link again.
    if ((e.target as HTMLElement).closest('a')) e.stopPropagation();
  }, [onEntityClick]);
  return (
    <div className={`org-thread-answer${known ? '' : ' is-news'}`} data-testid={testId} data-known={known ? 'true' : 'false'} data-text-source={sourceAttr(source)}>
      {/* Not yet seen: a dot before who wrote it, never a coloured guide line. */}
      <div className="org-thread-answer-by" data-tone={known ? undefined : 'live'}>{!known && <span className="wn-dot" aria-hidden="true" />}{by} · {clock(at, now)}</div>
      {re && <div className="org-thread-re" data-testid="org-thread-re">{re}</div>}
      {body.trim() && <Fold className="org-thread-answer-body" testId="org-thread-answer-body">
        <RichMarkdown text={body} shortLinks cwd={file.render.cwd} host={file.render.host} inlineImages={file.render.images} onClick={onClick} />
      </Fold>}
      {ids.length > 0 && <MessageAbout ids={ids} />}
    </div>
  );
}

/** For tests and logs: which kind of writer a block names ('host', 'session' or 'unknown'). */
function sourceAttr(s: AgentTextSource): string {
  return s.unknownSource ? 'unknown' : s.host !== undefined ? 'host' : 'session';
}

/** The asks a card answers (its held ask, its own, its place's, its title): his answer to one of them is drawn as his words alone (cardAnswerWordsOn). */
export const cardAsksOf = (t: Pick<OrgThread, 'ask' | 'title' | 'heldAsk' | 'reportAsk'>): Array<string | undefined> => [t.heldAsk?.ask, t.ask, t.reportAsk?.ask, t.title];

/** His words on the card `t`: his answer to one of its own asks without the frame the session reads (cardAnswerWordsOn). Every draw of his message on a card goes through it. */
export const hisWords = (m: Pick<OrgThreadMessage, 'text'>, t: Pick<OrgThread, 'ask' | 'title' | 'heldAsk' | 'reportAsk'>): string => cardAnswerWordsOn(m.text, cardAsksOf(t));

/**
 * The user's message is its card's title and nothing more (bodyWithoutTitle, the rule a reply's body is
 * drawn by): no pictures, every word of it in the title. Without this check a closed card draws its title
 * twice, in the head and in the message under it (guard tests/web/closed-card-title-once.test.ts). Pure.
 */
export function titleOnly(m: Pick<OrgThreadMessage, 'text' | 'images'>, t: Pick<OrgThread, 'ask' | 'title' | 'heldAsk' | 'reportAsk'>): boolean {
  const words = hisWords(m, t);
  return !m.images?.length && !!words.trim() && !!t.title?.trim() && !bodyWithoutTitle(words, t.title).trim();
}

/**
 * The user's messages a box of card `t` draws as bubbles: on an old card (closed, or acknowledged:
 * `known`), each one that is only the title (titleOnly) is left out, the head says it; but never so
 * that the box says nothing (`others`: the box draws words besides them). A card still in talk keeps
 * every bubble: the message that opened the thread is the conversation, and without it a thread titled
 * with that same message would have a box showing only its time. The box's
 * Split menu lists only these (thread-card-boxes.tsx), never a message not drawn. A row that draws no
 * title (the user's words sent under a chat card) never asks. Pure.
 */
export function bubblesOf<M extends Pick<OrgThreadMessage, 'text' | 'images'>>(messages: readonly M[], t: Pick<OrgThread, 'ask' | 'title' | 'heldAsk' | 'reportAsk' | 'closed' | 'known'>, others: boolean): readonly M[] {
  if (!t.closed && !t.known) return messages;
  const kept = messages.filter((m) => !titleOnly(m, t));
  return kept.length || others ? kept : messages;
}

/**
 * His message as a card draws it. `t`: the card it is drawn on, so his answer to that card's own ask
 * reads as his words alone, never with the frame the session reads (cardAnswerWordsOn).
 */
export function Words({ m, t }: { m: OrgThreadMessage; t: Pick<OrgThread, 'ask' | 'title' | 'heldAsk' | 'reportAsk'> }) {
  // Pictures render as the chat renders them: a path on its own line becomes the image. His words
  // and pictures are his own, on this machine (the primary), whatever host the node runs on.
  const text = [hisWords(m, t), ...(m.images ?? [])].filter(Boolean).join('\n\n');
  return (
    <Fold className="org-thread-words-fold" testId="org-thread-words">
      {/* His words as he wrote them: an id he pasted stays (card-id-words.tsx). */}
      <HisOwnWords><AgentText text={text} className="org-thread-words" shortLinks {...THREAD_WORDS_SOURCE} /></HisOwnWords>
    </Fold>
  );
}
