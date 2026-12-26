import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useSliverRoomStyle } from '@/contexts/SliverRoomContext';
import { lineStart, pointInTime } from '@/utils/time';
import { ICON_CHEVRON_LEFT, ICON_CROSS, ICON_QUOTE } from '@/components/common/Icons';
import { useRowPresence, type RowPresence } from '@/hooks/useRowPresence';

/**
 * The transcript outline: one tick per pinned message, parked in the timeline's
 * top-left corner.
 *
 * Collapsed it is a stack of short dashes — enough to say "this conversation has
 * marked places, and roughly where they are" while costing almost no pixels of a
 * reading surface. Hovering (or focusing) expands it into the labelled list;
 * moving away collapses it again, so it never has to be dismissed.
 *
 * Clicking a row jumps to that message and arms "Back", which returns to exactly
 * the scroll position the jump left from. A jump you can't undo is a trap in a
 * long transcript: you lose your place to look at a pin.
 *
 * The rail is `position: sticky` INSIDE the scroll container rather than absolute
 * over it, so it rides along without stacking above the composer or the panel
 * header (both of which own their own layers).
 */

export interface TocEntry {
  /** Pin identity (`pinKeyOf`) — what a jump/unpin acts on. One message can hold
   *  a whole-message pin plus any number of quote pins, so the msgId below is an
   *  anchor, not an identity. */
  key: string;
  /** Anchor: SessionHistoryMessage.msgId. The special value '' = top of session. */
  msgId: string;
  label: string;
  role: 'user' | 'assistant' | 'system';
  /** Rendered as the row's secondary text when present. */
  timestamp?: string;
  /** A pinned PASSAGE rather than the whole message (its row draws the quote mark, and
   *  its tick reads lighter so the rail still says which kind is where). */
  isQuote?: boolean;
}

interface SessionPinnedTocProps {
  entries: TocEntry[];
  onJump: (pinKey: string) => void;
  onUnpin?: (pinKey: string) => void;
  /** A jump happened and the previous position is still restorable. */
  canGoBack: boolean;
  onBack: () => void;
  /** Pins on other question pages (spec 5.11): one faint row that opens the
   *  drawer on Pinned. */
  moreCount?: number;
  onMore?: () => void;
  /** The timeline's rows that wear a question's bar. While one is in the page the rail,
   *  which floats over those bars, takes a backing (`is-over-bars`, thread-stack-page.css). */
  barRows?: RowPresence;
  /** The timeline draws such a row in this very render (hooks/useRowPresence.ts drawsRow), or holds
   *  one its window has not opened yet: the backing is there in the commit that brings the row, so
   *  the rail never fades into it. */
  barRowDrawn?: boolean;
  /** As the outline's box comes into the page, such a row comes with it, inside a fold that is
   *  open too: read once, as the box mounts, for the same reason (a fold opens and shuts later
   *  without the timeline knowing). */
  barRowComing?: boolean;
}

/** Whether the outline draws its box at all: with nothing pinned here and nowhere else it draws
 *  nothing. The timeline asks the same question before it works out what to tell the box. */
export const outlineDraws = (entries: readonly TocEntry[], moreCount: number): boolean => entries.length > 0 || moreCount > 0;

/** Close-out delay: a diagonal mouse path from the rail to a row would otherwise
 *  leave the panel for a frame and collapse it under the cursor. */
const COLLAPSE_DELAY_MS = 140;

/** A row's day and clock: a bare "3:08 PM" on a row from two days ago read as this afternoon. */
const timeLabel = (ts: string | undefined): string => lineStart(pointInTime(ts));

/**
 * The outline's box. A component of its own because it comes into the page later than the outline
 * does: the outline is mounted with the chat and draws nothing until the first pin. What the box
 * wears from its first commit (useRowPresence reads `barRowComing` as its caller mounts) has to be
 * read when the box mounts, not when the outline did.
 */
function TocBox({ open, onShow, onHide, barRows, barRowDrawn, barRowComing, children }: {
  open: boolean;
  onShow: () => void;
  onHide: () => void;
  barRows: RowPresence | undefined;
  barRowDrawn: boolean;
  barRowComing: boolean;
  children: ReactNode;
}) {
  const barRowInPage = useRowPresence(barRows, barRowComing);
  const sliverRoom = useSliverRoomStyle();
  return (
    <div
      style={sliverRoom}
      className={`session-toc${barRowDrawn || barRowInPage ? ' is-over-bars' : ''}${open ? ' is-open' : ''}`}
      onMouseEnter={onShow}
      onMouseLeave={onHide}
      onFocus={onShow}
      onBlur={onHide}
    >
      {children}
    </div>
  );
}

export const SessionPinnedToc = memo(function SessionPinnedToc({
  entries, onJump, onUnpin, canGoBack, onBack, moreCount = 0, onMore, barRows, barRowDrawn = false, barRowComing = false,
}: SessionPinnedTocProps) {
  const [open, setOpen] = useState(false);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(closeTimer.current), []);

  const show = useCallback(() => {
    clearTimeout(closeTimer.current);
    setOpen(true);
  }, []);

  const hide = useCallback(() => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), COLLAPSE_DELAY_MS);
  }, []);

  const jump = useCallback((e: React.MouseEvent, pinKey: string) => {
    e.stopPropagation();
    onJump(pinKey);
    setOpen(false);
  }, [onJump]);

  // Nothing pinned here and nowhere else: no outline at all. The feature
  // announces itself by appearing with the first mark.
  if (!outlineDraws(entries, moreCount)) return null;

  return (
    <TocBox open={open} onShow={show} onHide={hide} barRows={barRows} barRowDrawn={barRowDrawn} barRowComing={barRowComing}>
      <button
        type="button"
        className="session-toc-rail"
        aria-expanded={open}
        aria-label={`Outline — ${entries.length} marked ${entries.length === 1 ? 'place' : 'places'}`}
        onClick={() => setOpen((p) => !p)}
      >
        {entries.map((entry) => (
          <span
            key={entry.key || 'top'}
            className={`session-toc-tick session-toc-tick--${entry.role}${entry.isQuote ? ' session-toc-tick--quote' : ''}`}
          />
        ))}
        {moreCount > 0 && <span className="session-toc-tick session-toc-tick--more" />}
      </button>
      {open && (
        <div className="session-toc-panel" role="menu">
          {entries.map((entry) => (
            <div key={entry.key || 'top'} className="session-toc-row">
              <button
                type="button"
                className="session-toc-item"
                role="menuitem"
                onClick={(e) => jump(e, entry.key)}
                title={entry.label}
              >
                <span className={`session-toc-dash session-toc-dash--${entry.role}${entry.isQuote ? ' session-toc-dash--quote' : ''}`} />
                <span className="session-toc-label">{entry.isQuote && <><span className="wn-text-icon" aria-hidden="true">{ICON_QUOTE}</span> </>}{entry.label}</span>
                {timeLabel(entry.timestamp) && (
                  <span className="session-toc-time">{timeLabel(entry.timestamp)}</span>
                )}
              </button>
              {onUnpin && entry.key && (
                <button
                  type="button"
                  className="session-toc-unpin"
                  title="Remove from the outline"
                  aria-label={`Unpin ${entry.label}`}
                  onClick={(e) => { e.stopPropagation(); onUnpin(entry.key); }}
                >{ICON_CROSS}</button>
              )}
            </div>
          ))}
          {moreCount > 0 && onMore && (
            <button
              type="button"
              className="session-toc-more"
              role="menuitem"
              onClick={(e) => { e.stopPropagation(); setOpen(false); onMore(); }}
            >
              {moreCount} more in other questions
            </button>
          )}
          {canGoBack && (
            <button
              type="button"
              className="jump-back-row session-toc-back"
              onClick={(e) => { e.stopPropagation(); onBack(); setOpen(false); }}
            >
              <span className="wn-dir-mark is-lead" aria-hidden="true">{ICON_CHEVRON_LEFT}</span>Back to where I was
            </button>
          )}
        </div>
      )}
    </TocBox>
  );
});
