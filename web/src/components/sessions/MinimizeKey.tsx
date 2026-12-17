/**
 * A session panel's Minimize key, and the same key's row in the session menu. A panel whose
 * session keeps its minimized state (a chip opened back: pushed out, it returns to the chips;
 * pages/sessionTaskbarStore.ts isKeptMinimized) wears it in blue, the theme's own accent even
 * inside the chat's grey palette (2026-12-17, the user: "the minimized if marked, like save the
 * minized state shoudl be high lighted, liek idk manybe wiht some blue").
 */
import '@/styles/minimize-key.css';
import { ICON_MINIMIZE } from '@/components/common/Icons';
import { useKeptMinimized } from '@/pages/sessionTaskbarStore';

const KEPT_TITLE = 'Kept minimized: it goes back to the taskbar when another session pushes it out. Click to minimize now.';

export function MinimizeKey({ sessionId, hidden, onMinimize }: { sessionId: string; hidden: 'true' | 'false'; onMinimize: () => void }) {
  const kept = useKeptMinimized(sessionId);
  return (
    <button
      className={`btn btn-icon btn-ghost task-action-btn session-panel-minimize${kept ? ' is-kept' : ''}`}
      data-header-id="minimize"
      data-hidden={hidden}
      data-kept={kept || undefined}
      onClick={onMinimize}
      title={kept ? KEPT_TITLE : 'Minimize to the taskbar (it keeps running)'}
      aria-label="Minimize session to the taskbar"
      aria-description={kept ? 'Kept minimized' : undefined}
    >
      {ICON_MINIMIZE}
    </button>
  );
}

/** The menu row's trailing word while the session keeps its minimized state. */
export function KeptMinimizedTag({ sessionId }: { sessionId: string }) {
  const kept = useKeptMinimized(sessionId);
  if (!kept) return null;
  return <span className="task-kebab-row-why session-menu-kept" data-testid="session-menu-minimize-kept" title={KEPT_TITLE}>Kept</span>;
}
