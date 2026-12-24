/**
 * The line at the top of a fork whose earlier part this chat cannot show (`earlierInSource`,
 * src/core/sessions/fork-join.ts), so it is one click away in the source's own chat.
 *
 * A source too long to read whole is read at the fork point and paged on from there
 * (src/core/sessions/fork-prefix.ts, the answers' `olderFrom`), so this line is left for a source
 * that cannot be read there at all: one that went back in place or keeps a journal, or whose
 * host is away. The person must not take what is in the source for lost.
 */
import { keepPress } from '@/components/controls/press-keeps-target';
import { useStableNavigate } from '@/hooks/useStableNavigate';
import { markOpenedOnPurpose } from './EngineSwitch';

/** Shown only when the fork's own first row is the top of the chat: nothing older is held undrawn or left to load. */
export function showsEarlierInSource(at: {
  earlierInSource: boolean; undrawnRows: number; olderHidden: number; olderWindowed: boolean; olderUnavailable: boolean;
}): boolean {
  return at.earlierInSource && at.undrawnRows === 0 && at.olderHidden === 0 && !at.olderWindowed && !at.olderUnavailable;
}

export function EarlierInSourceLine({ sourceId, onSessionClick }: { sourceId: string; onSessionClick?: (sessionId: string) => void }) {
  const navigate = useStableNavigate();
  // A source that an engine switch or a move put away opens as it is: its panel does not go on to the task's current session.
  const open = () => {
    markOpenedOnPurpose(sourceId);
    // As a session link in a message opens (useEntityClickHandler.ts): the panel's own way, else the session's page.
    if (onSessionClick) onSessionClick(sourceId);
    else navigate(`/sessions?id=${sourceId}`);
  };
  return (
    <div className="session-fork-divider session-fork-earlier" data-testid="session-fork-earlier">
      <span className="session-fork-divider-label">Earlier messages are in the original session</span>
      {/* The rows around it change height while a reply streams: a press stays on it (web/src/AGENTS.md, "A press keeps its control"). */}
      <button type="button" className="btn btn-sm" onPointerDown={(e) => keepPress(e.currentTarget, e)} onClick={open}>
        Open it
      </button>
    </div>
  );
}
