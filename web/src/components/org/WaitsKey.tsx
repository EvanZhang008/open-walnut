/**
 * A key of the bar above a chat to what waits on him and is not in sight there: the strip's items with no room (SessionActionStrip
 * StripKey), a decision on another thread, or another decision of the card on show (TopThread.tsx). One look: a red dot, how many
 * or where, an arrow. `short` (a row with no room for its words): they are its name and its tooltip (`tip`, else they and `title`).
 */
import { ICON_CHEVRON_RIGHT } from '@/components/common/Icons';

/** How many more wait; `onCard`: on this card, beside a key that counts what waits elsewhere. Pure. */
export const waitsWords = (n: number, onCard = false): string => (onCard ? `${n} more on this card` : `${n} more ${n === 1 ? 'waits' : 'wait'} on you`);

export function WaitsKey({ words, title, tip, testId, className = '', short = false, onShow }: { words: string; title: string; tip?: string; testId: string; className?: string; short?: boolean; onShow: () => void }) {
  return (
    <button type="button" className={`btn btn-link btn-sm top-thread-elsewhere${className && ` ${className}`}`} data-testid={testId} onClick={onShow}
      {...(short ? { 'aria-label': words, 'data-short': 'true', 'data-hover-tip': tip ?? `${words}: ${title}` } : { title })}>
      <i className="top-thread-dot is-needs" aria-hidden="true" />
      {/* Short in the row: its words hidden there by its fit (top-thread-row.css), never taken out, so it measures the same. */}
      <span className="top-thread-elsewhere-words">{words}</span><span className="wn-dir-mark" aria-hidden="true">{ICON_CHEVRON_RIGHT}</span>
    </button>
  );
}
