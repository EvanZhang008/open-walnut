/**
 * A pick of a session's permission mode, from any surface with a mode pill (the session panel, the
 * side chat drawer).
 *
 * The pick shows at once through the shared session store (stores/session-status-store.ts): its
 * pending mode gives way to the server's next word on the session. A change the server refused is
 * taken back there and said, in the server's own sentence. The pill going back is all the person
 * would see otherwise, and it does not say why (2026-12-25: a mode picked in the first moments of
 * a session another machine runs was refused with "nothing was changed", and each pill went back
 * without a word: the refusal was only logged).
 */
import { updateSession } from '@/api/sessions';
import type { NotificationActions } from '@/contexts/notifications';
import { applySessionSettings, clearSessionSettings, type SessionSettingsPatch } from '@/stores/session-status-store';
import { log } from '@/utils/log';

/** `surface`: the log's name for the surface that asked. */
export function changeSessionMode(sessionId: string, next: SessionSettingsPatch['mode'], notify: NotificationActions['notify'], surface: string): void {
  applySessionSettings(sessionId, { mode: next });
  updateSession(sessionId, { mode: next }).catch((err: unknown) => {
    clearSessionSettings(sessionId, ['mode']);
    const message = err instanceof Error ? err.message : String(err);
    log.warn(surface, 'mode change failed', { sessionId, mode: next, error: message });
    notify({
      kind: 'operation-error',
      toastReason: 'failure', severity: 'error',
      title: 'Mode change failed',
      body: message,
      persistent: false,
      dedupKey: `mode-change:${sessionId}:${Date.now()}`,
      sessionId,
    });
  });
}
