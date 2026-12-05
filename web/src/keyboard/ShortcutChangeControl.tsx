/**
 * The control of a settings row whose key a person can change (Settings > Keyboard shortcuts,
 * the dictation key in Settings > Voice): the key caps, then Reset once the key is not the
 * default, then Change at the row's end. While the row listens the caps give way to
 * "Press keys…" and Change reads Cancel. One control for both pages, so they look and read the same.
 *
 * Change never moves, and nothing else ever takes its place: it is the last key of the row,
 * it keeps its width when it reads Cancel (`.btn-reserve`), and Reset comes in before it and
 * keeps its room, unseen, while the row listens. Reset used to come after Change: once a first
 * change made it appear, it sat where Change had been, under the pointer that had just pressed
 * Change, and one more click there put the default back.
 */
import type { ReactNode } from 'react';

interface Props {
  /** The key now, as key caps (ShortcutKeys) or the words for none. */
  keys: ReactNode;
  listening: boolean;
  /** What the key is for, as the buttons' names end: "the key for New task". */
  what: string;
  onToggle: () => void;
  /** Given when the key is the person's own: Reset shows (never while listening). */
  onReset?: () => void;
  changeTestId: string;
  resetTestId: string;
}

export function ShortcutChangeControl({ keys, listening, what, onToggle, onReset, changeTestId, resetTestId }: Props) {
  return (
    <span className="shortcuts-settings-control">
      {listening ? <span className="shortcuts-settings-listening" aria-live="polite">Press keys…</span> : keys}
      {onReset && (
        <button
          type="button"
          className={`btn btn-sm${listening ? ' shortcuts-settings-held' : ''}`}
          data-testid={resetTestId}
          aria-label={`Reset ${what}`}
          aria-hidden={listening || undefined}
          tabIndex={listening ? -1 : undefined}
          disabled={listening}
          onClick={onReset}
        >
          Reset
        </button>
      )}
      <button
        type="button"
        className="btn btn-sm"
        data-testid={changeTestId}
        aria-label={listening ? `Cancel changing ${what}` : `Change ${what}`}
        onClick={onToggle}
      >
        <span className="btn-reserve" data-r1="Change" data-r2="Cancel"><span className="btn-label">{listening ? 'Cancel' : 'Change'}</span></span>
      </button>
    </span>
  );
}
