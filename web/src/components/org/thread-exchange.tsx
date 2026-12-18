/**
 * A thread card's conversation as the card draws it with threads_card_boxes off (OrgThreads.tsx
 * ThreadCard): each exchange numbered (his words, then the answer), and the folded line of its news.
 * Moved out of OrgThreads.tsx whole; the boxed card (thread-card-boxes.tsx) draws neither.
 */
import { withoutCredentials } from '../../../../src/core/credential-text';
import { isInterim, type ThreadExchange } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { EmptyState } from '@/components/common/EmptyState';
import { answerIsDescription } from '../../../../src/core/org/thread-reply-view';
import type { OrgThreadsState } from './useOrgThreads';
import { Answer, hisWords } from './thread-card-text';
import { AnswerIsDescription } from './thread-reply-card';
import { ThreadMessageRow } from './thread-reply-entries';
import { useOpenerFrom } from './thread-opener-from';
import { threadAnswerSource, threadOpenerSource } from './thread-text-source';

/** The folded line of a card's news: "1 new answer", "2 new answers", "1 new post", "3 new". */
export function newLine(xs: readonly ThreadExchange<OrgThreadMessage>[]): string {
  const posts = xs.filter((x) => x.opener).length;
  const n = xs.length;
  if (!posts) return `${n} new ${n === 1 ? 'answer' : 'answers'}`;
  if (posts === n) return `${n} new ${n === 1 ? 'post' : 'posts'}`;
  return `${n} new`;
}
/** How much of his words the line above an answer quotes. */
const QUOTE_WORDS = 72;

/** His words an answer on the card answers, one quoted line. */
export const quoteOf = (x: ThreadExchange<OrgThreadMessage>, t: Parameters<typeof hisWords>[1]): string => `\u201c${oneLine(x.messages.map((m) => (m.text && hisWords(m, t)) || 'A picture').join(' / '), QUOTE_WORDS)}\u201d`;

function oneLine(text: string, max: number): string {
  // A quote on the card never shows a code or a password (src/core/credential-text.ts).
  const line = withoutCredentials(text).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}

export function Exchange({ x, t, name, state, now, shared, description }: { x: ThreadExchange<OrgThreadMessage>; t: OrgThread; name: string; state: OrgThreadsState; now: number; shared: boolean; description?: string | null }) {
  const closed = !!t.closed;
  const from = useOpenerFrom(x.opener ?? null);
  if (x.opener && t.opener) {
    return (
      <li className="org-thread-exchange is-opener" data-testid="org-thread-exchange" data-n={0} data-known={x.known ? 'true' : 'false'}>
        <Answer text={x.opener.text} title={t.title} at={x.opener.at} by={`${name} opened this · ${from}`} known={x.known} now={now} testId="org-thread-opener" source={threadOpenerSource(t.opener)} />
      </li>
    );
  }
  // Holding words on a thread whose result is in (heldOpen false): an earlier exchange, muted, no news.
  const held = isInterim(x);
  return (
    <li className={`org-thread-exchange${held ? ' is-held' : ''}`} data-testid="org-thread-exchange" data-n={x.n} data-known={x.known ? 'true' : 'false'} {...(held ? { 'data-held': '' } : {})}>
      {x.messages.map((m, i) => <ThreadMessageRow key={m.id} m={m} n={x.n + i} t={t} state={state} />)}
      {x.answer && description && answerIsDescription(x.answer.text, description, false) ? (
        // threads_reply_is_card: the description above is this answer, so its words are not drawn twice.
        // Only the same words: a reply that holds the description and more (its part for another thread) reads whole here.
        <AnswerIsDescription by={name} at={x.answer.at} now={now} />
      ) : x.answer ? (
        <Answer text={x.answer.text} title={t.title} about={x.answer.about} at={x.answer.at} by={held ? `${name} \u00b7 while on it` : shared ? `${name} \u00b7 one reply to this and another thread` : name} known={x.known || held} now={now} source={threadAnswerSource(x.answer)} />
      ) : (
        <EmptyState size="row" title={closed ? 'No answer' : `${name} has not answered yet`} testId="org-thread-unanswered" />
      )}
    </li>
  );
}
