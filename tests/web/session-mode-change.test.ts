/**
 * A mode pick the server refused is said to the person in the server's own sentence, and the pill
 * goes back to the mode the session really runs in (web/src/components/sessions/session-mode-change.ts,
 * called by the session panel's pill and the side chat drawer's).
 *
 * The bug (2026-12-25): a mode picked in the first moments of a session another machine runs was
 * refused by the server ("... so nothing was changed. Pick again in a moment."). Each surface only
 * logged the refusal and put its pill back: the person saw the pill move and move back, with no
 * word on why or whether to pick again.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ updateSession: vi.fn() }));
vi.mock('@/api/sessions', () => api);
vi.mock('@/utils/log', () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { changeSessionMode } from '../../web/src/components/sessions/session-mode-change';
import { sessionStatusStore } from '../../web/src/stores/session-status-store';

const SID = '00000000-0000-4000-8000-0000000000ab';
const REFUSAL = 'The machine that runs this session was still starting it, so nothing was changed. Pick again in a moment.';

/** The session as the server last said it: running in Bypass. */
const running = () => sessionStatusStore.applyVersioned({
  sessionId: SID, taskId: 'task-1', process_status: 'running', activity: null, mode: 'bypass', planCompleted: false,
  archived: false, errorMessage: null, provider: 'cli', engine: 'claude', statusRevision: 4, statusUpdatedAt: '2026-12-25T00:00:00.000Z',
} as never, 'ws');
const shownMode = () => sessionStatusStore.getStatus(SID)?.mode;

beforeEach(() => {
  sessionStatusStore.clearForTesting();
  api.updateSession.mockReset();
  running();
});

describe('a mode picked on a pill', () => {
  it('shows at once, is sent to the server, and stays when the server took it: nothing is said', async () => {
    api.updateSession.mockResolvedValue({});
    const notify = vi.fn();
    changeSessionMode(SID, 'plan', notify, 'test');
    expect(shownMode()).toBe('plan');
    await vi.waitFor(() => expect(api.updateSession).toHaveBeenCalledWith(SID, { mode: 'plan' }));
    await api.updateSession.mock.results[0]!.value;
    expect(shownMode()).toBe('plan');
    expect(notify).not.toHaveBeenCalled();
  });

  it('refused by the server: the pill goes back to the mode the session runs in, and the person reads the server\'s sentence', async () => {
    api.updateSession.mockRejectedValue(new Error(REFUSAL));
    const notify = vi.fn();
    changeSessionMode(SID, 'plan', notify, 'test');
    expect(shownMode()).toBe('plan');
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(shownMode()).toBe('bypass');
    const said = notify.mock.calls[0]![0] as Record<string, unknown>;
    // A failure the person just caused: a toast that goes by itself, in the session it is about.
    expect(said).toMatchObject({
      kind: 'operation-error', toastReason: 'failure', severity: 'error', persistent: false,
      title: 'Mode change failed', body: REFUSAL, sessionId: SID,
    });
    expect(String(said.dedupKey)).toMatch(new RegExp(`^mode-change:${SID}:\\d+$`));
  });

  it('a failure that carries no error object is said as it came', async () => {
    api.updateSession.mockRejectedValue('offline');
    const notify = vi.fn();
    changeSessionMode(SID, 'auto', notify, 'test');
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect((notify.mock.calls[0]![0] as { body: string }).body).toBe('offline');
    expect(shownMode()).toBe('bypass');
  });
});
