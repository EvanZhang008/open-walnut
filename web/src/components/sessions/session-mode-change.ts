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
 *
 * Only the newest pick of a session may take the pill back or say a word: the server takes a
 * session's picks one at a time, so an older pick can fail after a newer one was made. Its
 * failure took the newer pick off the pill and told the person to pick again, while the server
 * carried the newer one out (2026-12-25, review 3). The model and effort pills keep the same
 * count (ComposerModelPill.tsx pickSeq).
 *
 * A change the session's machine did not confirm (the server's code `host_mode_unconfirmed`) may
 * still take effect there, so it is never titled as failed: the sentence asks the person to look
 * at the mode before picking again.
 *
 * Until the newest pick is answered it is marked as out in the store: a session event that was on
 * its way before the change reached the session still says the mode before, and took the pill back
 * to it for a moment (2026-12-25: Plan, Default for a tenth of a second as the start landed, Plan).
 */
import { updateSession } from '@/api/sessions';
import type { NotificationActions } from '@/contexts/notifications';
import { applySessionSettings, clearSessionSettings, markSessionModeOut, type SessionSettingsPatch } from '@/stores/session-status-store';
import { log } from '@/utils/log';

/** The number of the newest pick still out, a session: gone once that pick was answered. */
const newestPick = new Map<string, number>();
let picks = 0;

/** The server's code for a mode change the machine that runs the session did not confirm (core/sessions/host-judged-mode.ts). */
const UNCONFIRMED = 'host_mode_unconfirmed';

/** The code a refusal carries, in either shape a route says it: `{ error, code }` or `{ error: { code } }`. */
function refusalCode(err: unknown): string | undefined {
  const body = (err as { body?: unknown } | null | undefined)?.body as { code?: unknown; error?: unknown } | null | undefined;
  if (typeof body?.code === 'string') return body.code;
  const said = body?.error as { code?: unknown } | null | undefined;
  return typeof said === 'object' && said !== null && typeof said.code === 'string' ? said.code : undefined;
}

/** `surface`: the log's name for the surface that asked. */
export function changeSessionMode(sessionId: string, next: SessionSettingsPatch['mode'], notify: NotificationActions['notify'], surface: string): void {
  const mine = ++picks;
  newestPick.set(sessionId, mine);
  applySessionSettings(sessionId, { mode: next });
  markSessionModeOut(sessionId, true);
  updateSession(sessionId, { mode: next }).then(() => {
    // An older pick's answer says nothing of the newer one, which is still out.
    if (newestPick.get(sessionId) !== mine) return;
    newestPick.delete(sessionId);
    markSessionModeOut(sessionId, false);
  }, (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    if (newestPick.get(sessionId) !== mine) {
      // A mode picked since is on the pill, and its own answer decides what the pill shows.
      log.info(surface, 'an older mode change failed after a newer pick: the newer pick stands', { sessionId, mode: next, error: message });
      return;
    }
    newestPick.delete(sessionId);
    clearSessionSettings(sessionId, ['mode']);
    const unconfirmed = refusalCode(err) === UNCONFIRMED;
    log.warn(surface, unconfirmed ? 'mode change not confirmed' : 'mode change failed', { sessionId, mode: next, error: message });
    notify({
      kind: 'operation-error',
      toastReason: 'failure', severity: 'error',
      title: unconfirmed ? 'Mode change not confirmed' : 'Mode change failed',
      body: message,
      persistent: false,
      dedupKey: `mode-change:${sessionId}:${Date.now()}`,
      sessionId,
    });
  });
}
