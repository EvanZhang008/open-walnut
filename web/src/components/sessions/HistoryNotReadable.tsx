/**
 * A conversation kept in the history storage that cannot be read right now: the one look and the
 * one sentence for the three places it shows (stored-history-words.ts holds the sentence).
 * The page asks again by itself, so "Try again" is only for whoever does not want to wait.
 */
import { UnavailableState } from '../common/EmptyState';
import { storedHistoryFailure } from '../../../../src/core/history-remote/stored-history-words';

const PLACES = {
  /** The whole conversation, in the middle of its panel. */
  conversation: { size: 'pane', title: "This conversation can't be loaded right now", retry: 'Try again' },
  /** A fork's earlier part, one line above the rows it has. */
  earlier: { size: 'row', title: "Earlier messages can't be loaded right now", retry: 'Try again' },
  /** A message that waits to continue it, under its bubble. */
  message: { size: 'row', title: "Not sent yet: this conversation can't be loaded right now", retry: 'Send again' },
} as const;

export function HistoryNotReadable({ what, reason, nextTry, onRetry, onDiscard, className }: {
  what: keyof typeof PLACES;
  /** The server's text (storedHistoryText): its sentence is the hint, a raw reason folds under Details. */
  reason: string;
  /** `message` only: when Walnut tries it again by itself ("Next try at 9:40."). */
  nextTry?: string;
  onRetry(): void;
  /** `message` only: throw the waiting message away. */
  onDiscard?(): void;
  className?: string;
}) {
  const place = PLACES[what];
  const said = storedHistoryFailure(reason) ?? { words: reason, detail: undefined };
  const kept = nextTry ? ` Your message is kept, and Walnut tries it again by itself. ${nextTry}` : ' Your message is kept.';
  return (
    <UnavailableState
      size={place.size}
      className={className}
      testId={`history-not-readable-${what}`}
      role="status"
      // Under a bubble the words wrap: an icon would stand on a line of its own.
      icon={what === 'message' ? null : undefined}
      title={place.title}
      hint={what === 'message' ? said.words + kept : said.words}
      detail={said.detail}
      action={{ label: place.retry, onClick: () => onRetry(), testId: 'history-not-readable-retry' }}
      secondaryAction={onDiscard ? { label: 'Discard message', onClick: () => onDiscard() } : undefined}
    />
  );
}
