/**
 * The line at the top of a fork whose earlier part this chat cannot show: its source is too long to
 * read back to where the fork left it (src/core/sessions/fork-join.ts, `earlierInSource`), so it is
 * one click away in the source's own chat.
 *
 * Temporary: once the server reads a source at the fork point there is always an earlier part to
 * show. Then this file goes, with its one use in SessionChatHistory.tsx, its rule in globals.css
 * (`.session-fork-earlier`), sourceHoldsEarlier (src/core/sessions/fork-prefix.ts) and every use of
 * `earlierInSource`: the join, the history route, the kept view (history-view-snapshot.ts), the
 * page's cache, its merge rules, its history hook and SessionPanel's initial prompt.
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
