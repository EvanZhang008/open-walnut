/**
 * A mode pick the server refused is said to the person in the server's own sentence, and the pill
 * goes back to the mode the session really runs in (web/src/components/sessions/session-mode-change.ts,
 * called by the session panel's pill and the side chat drawer's).
 *
 * The bug (2026-12-25): a mode picked in the first moments of a session another machine runs was
 * refused by the server ("... so nothing was changed. Pick again in a moment."). Each surface only
 * logged the refusal and put its pill back: the person saw the pill move and move back, with no
 * word on why or whether to pick again.
 *
 * Review 3 (2026-12-25), three more: a change the session's machine did not confirm was titled
 * "failed" though it may still take effect; of two picks in a row, the older one's failure took
 * the newer pick off the pill and told the person to pick again; and the server's answer to a
 * taken change put the pill back to the mode before it for a moment.
 *
 * The walk of 2026-12-25: in a session's first moments the pill also went back before the answer
 * came, on the session's own event of its start landing, which still said the mode it started in.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ updateSession: vi.fn() }));
const logged = vi.hoisted(() => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock('@/api/sessions', () => api);
vi.mock('@/utils/log', () => ({ log: logged }));

import { changeSessionMode } from '../../web/src/components/sessions/session-mode-change';
import { seedSessionStatus, sessionStatusStore } from '../../web/src/stores/session-status-store';

const SID = '00000000-0000-4000-8000-0000000000ab';
/** The server's refusal of a change its host is not ready for (src/core/sessions/host-judged-controls.ts HOST_NOT_READY). */
const REFUSAL = 'The host that runs this session is not ready to take the change yet, so nothing was changed. Pick again in a moment.';
/** The server's word for a change its host did not confirm (src/core/sessions/host-judged-mode.ts MODE_UNCONFIRMED). */
const UNCONFIRMED = 'The host that runs this session did not confirm the change, so it may still take effect. Check the mode in a moment before picking again.';

/** A refusal as the page's API client throws it: the status, and the body the route answered with. */
const refused = (message: string, body: unknown) => Object.assign(new Error(message), { status: 409, body });

/** The session as the server last said it: running in Bypass. */
const running = () => sessionStatusStore.applyVersioned({
  sessionId: SID, taskId: 'task-1', process_status: 'running', activity: null, mode: 'bypass', planCompleted: false,
  archived: false, errorMessage: null, provider: 'cli', engine: 'claude', statusRevision: 4, statusUpdatedAt: '2026-12-25T00:00:00.000Z',
} as never, 'ws');
const shownMode = () => sessionStatusStore.getStatus(SID)?.mode;

/** A promise and the hands that settle it. */
function gate<T>() {
  let open!: (v: T) => void;
  let fail!: (e: unknown) => void;
  const wait = new Promise<T>((resolve, reject) => { open = resolve; fail = reject; });
  return { wait, open, fail };
}

beforeEach(() => {
  sessionStatusStore.clearForTesting();
  api.updateSession.mockReset();
  for (const fn of Object.values(logged)) fn.mockReset();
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
    api.updateSession.mockRejectedValue(refused(REFUSAL, { error: REFUSAL, code: 'host_not_ready' }));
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

describe('a change the machine that runs the session did not confirm', () => {
  // The web route answers `{ error, code }`, the v1 route `{ error: { code, message } }`.
  for (const [shape, body] of [
    ['the web route\'s answer', { error: UNCONFIRMED, code: 'host_mode_unconfirmed' }],
    ['the v1 route\'s answer', { error: { code: 'host_mode_unconfirmed', message: UNCONFIRMED } }],
  ] as const) {
    it(`is never titled as failed, since it may still take effect: the person reads the server's sentence (${shape})`, async () => {
      api.updateSession.mockRejectedValue(refused(UNCONFIRMED, body));
      const notify = vi.fn();
      changeSessionMode(SID, 'plan', notify, 'test');
      await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
      const said = notify.mock.calls[0]![0] as Record<string, unknown>;
      expect(said).toMatchObject({ kind: 'operation-error', toastReason: 'failure', severity: 'error', persistent: false, title: 'Mode change not confirmed', body: UNCONFIRMED });
      expect(`${String(said.title)} ${String(said.body)}`).not.toMatch(/fail|nothing was changed/i);
      // The pill shows what the server last said of the session; that machine's own record moves it if the change was taken.
      expect(shownMode()).toBe('bypass');
    });
  }
});

describe('two modes picked one after the other', () => {
  it('the older one refused after the newer was picked: the pill stays on the newer one, and nothing is said', async () => {
    const plan = gate<unknown>();
    const auto = gate<unknown>();
    api.updateSession.mockImplementationOnce(() => plan.wait).mockImplementationOnce(() => auto.wait);
    const notify = vi.fn();
    changeSessionMode(SID, 'plan', notify, 'test');
    changeSessionMode(SID, 'auto', notify, 'test');
    expect(shownMode()).toBe('auto');
    plan.fail(refused(REFUSAL, { error: REFUSAL, code: 'host_not_ready' }));
    // The older pick's failure was handled: logged, and nothing else.
    await vi.waitFor(() => expect(logged.info).toHaveBeenCalledWith('test', expect.stringMatching(/older mode change failed/), expect.objectContaining({ sessionId: SID, mode: 'plan' })));
    expect(shownMode()).toBe('auto');
    expect(notify).not.toHaveBeenCalled();
    auto.open({});
    await auto.wait;
    expect(shownMode()).toBe('auto');
    expect(notify).not.toHaveBeenCalled();
  });

  it('the newer one refused: the pill goes back and the person reads why, once, whatever became of the older one', async () => {
    const plan = gate<unknown>();
    const auto = gate<unknown>();
    api.updateSession.mockImplementationOnce(() => plan.wait).mockImplementationOnce(() => auto.wait);
    const notify = vi.fn();
    changeSessionMode(SID, 'plan', notify, 'test');
    changeSessionMode(SID, 'auto', notify, 'test');
    auto.fail(refused(REFUSAL, { error: REFUSAL, code: 'host_not_ready' }));
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(shownMode()).toBe('bypass');
    expect((notify.mock.calls[0]![0] as { body: string }).body).toBe(REFUSAL);
    // The older one's failure after that says nothing more.
    plan.fail(refused(REFUSAL, { error: REFUSAL, code: 'host_not_ready' }));
    await vi.waitFor(() => expect(logged.info).toHaveBeenCalledWith('test', expect.stringMatching(/older mode change failed/), expect.anything()));
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('a pick made after the one before it was answered is the newest again, and its refusal is said', async () => {
    api.updateSession.mockResolvedValueOnce({});
    const notify = vi.fn();
    changeSessionMode(SID, 'plan', notify, 'test');
    await api.updateSession.mock.results[0]!.value;
    api.updateSession.mockRejectedValueOnce(refused(REFUSAL, { error: REFUSAL, code: 'host_not_ready' }));
    changeSessionMode(SID, 'auto', notify, 'test');
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(shownMode()).toBe('bypass');
  });
});

describe('the server\'s answer to a change of a session another machine runs', () => {
  // The record as PATCH /api/sessions/:id answers it (src/core/sessions/session-lifecycle.ts patchSession):
  // this server's row as it stands, under the revision the page already holds, saying the mode that machine took.
  const answer = (mode: string) => ({
    claudeSessionId: SID, taskId: 'task-1', project: 'p', title: 'T', cwd: '/w', host: 'devbox', judge: 'host',
    process_status: 'running', mode, planCompleted: false, archived: false, provider: 'cli', engine: 'claude',
    startedAt: '2026-12-25T00:00:00.000Z', lastActiveAt: '2026-12-25T00:00:00.000Z', messageCount: 3,
    statusRevision: 4, statusUpdatedAt: '2026-12-25T00:00:00.000Z',
  });

  it('keeps the pick on the pill: it never goes back to the mode before, and a newer word of the session retires the pick', async () => {
    // As the page's updateSession does with the answer (web/src/api/sessions.ts).
    api.updateSession.mockImplementation(async () => { const session = answer('plan'); seedSessionStatus(session, 'rest:session'); return session; });
    const notify = vi.fn();
    const seen: Array<string | null | undefined> = [];
    const unsubscribe = sessionStatusStore.subscribe(() => { seen.push(shownMode()); });
    try {
      changeSessionMode(SID, 'plan', notify, 'test');
      await api.updateSession.mock.results[0]!.value;
      expect(shownMode()).toBe('plan');
      // That machine's own record of the change comes over the socket.
      sessionStatusStore.applyVersioned({
        sessionId: SID, taskId: 'task-1', process_status: 'running', activity: null, mode: 'plan', planCompleted: false,
        archived: false, errorMessage: null, provider: 'cli', engine: 'claude', statusRevision: 5, statusUpdatedAt: '2026-12-25T00:00:01.000Z',
      } as never, 'ws');
      expect(shownMode()).toBe('plan');
      expect(sessionStatusStore.getSettings(SID)).toBeNull();
    } finally {
      unsubscribe();
    }
    // Every time the store spoke, the pill said Plan: no step back to Bypass in between.
    expect(seen.length).toBeGreaterThan(0);
    expect(new Set(seen)).toEqual(new Set(['plan']));
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('a session event that still says the mode before, while the pick is not answered yet', () => {
  /** The session's own word under a newer revision: its start landing, a turn's edge, or its record of the change. */
  const event = (mode: string, rev: number) => sessionStatusStore.applyVersioned({
    sessionId: SID, taskId: 'task-1', process_status: 'idle', activity: null, mode, planCompleted: false,
    archived: false, errorMessage: null, provider: 'cli', engine: 'claude', statusRevision: rev, statusUpdatedAt: '2026-12-25T00:00:01.000Z',
  } as never, 'ws');

  it('does not take the pill back: it reads the pick all the way, through the session\'s record of the change and the answer', async () => {
    const answer = gate<unknown>();
    api.updateSession.mockReturnValue(answer.wait);
    const notify = vi.fn();
    changeSessionMode(SID, 'plan', notify, 'test');
    const seen: unknown[] = [];
    const unsubscribe = sessionStatusStore.subscribe(() => { seen.push(shownMode()); });
    try {
      expect(event('bypass', 5)).toBe('accepted');
      expect(shownMode()).toBe('plan');
      expect(event('plan', 6)).toBe('accepted');
      answer.open({});
      await answer.wait;
    } finally {
      unsubscribe();
    }
    expect(shownMode()).toBe('plan');
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((mode) => mode !== 'plan')).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
  });

  it('refused after such an event: the pill still goes back, and the person reads why', async () => {
    const answer = gate<unknown>();
    api.updateSession.mockReturnValue(answer.wait);
    const notify = vi.fn();
    changeSessionMode(SID, 'plan', notify, 'test');
    expect(event('bypass', 5)).toBe('accepted');
    expect(shownMode()).toBe('plan');
    answer.fail(refused(REFUSAL, { error: REFUSAL, code: 'host_not_ready' }));
    await vi.waitFor(() => expect(notify).toHaveBeenCalledTimes(1));
    expect(shownMode()).toBe('bypass');
    expect((notify.mock.calls[0]![0] as { body: string }).body).toBe(REFUSAL);
  });

  it('once the pick was answered, the next newer event is the server\'s word again', async () => {
    api.updateSession.mockResolvedValue({});
    changeSessionMode(SID, 'plan', vi.fn(), 'test');
    await vi.waitFor(() => expect(api.updateSession).toHaveBeenCalledTimes(1));
    await api.updateSession.mock.results[0]!.value;
    expect(shownMode()).toBe('plan');
    expect(event('bypass', 5)).toBe('accepted');
    expect(shownMode()).toBe('bypass');
  });

  it('of two picks, the older one\'s answer leaves the newer pick out', async () => {
    const plan = gate<unknown>();
    const auto = gate<unknown>();
    api.updateSession.mockImplementationOnce(() => plan.wait).mockImplementationOnce(() => auto.wait);
    changeSessionMode(SID, 'plan', vi.fn(), 'test');
    changeSessionMode(SID, 'auto', vi.fn(), 'test');
    plan.open({});
    await plan.wait;
    expect(event('bypass', 5)).toBe('accepted');
    expect(shownMode()).toBe('auto');
    auto.open({});
    await auto.wait;
    expect(event('bypass', 6)).toBe('accepted');
    expect(shownMode()).toBe('bypass');
  });
});
