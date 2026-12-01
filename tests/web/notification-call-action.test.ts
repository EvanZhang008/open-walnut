/**
 * A `call` button is the person's click on a Health item ("I checked, start again" for the solo send ledger,
 * src/core/leader/switch/local-sends-notices.ts). Only Walnut itself writes one into a record (a plugin's notice can make a
 * link, an op or a dialog only), the console draws only a path on the server's own list (src/lib/notification-call-paths.ts),
 * and the click never posts a path read from a record: it goes to POST /api/notifications/<id>/actions/<n>, where the
 * server runs the button of the record it holds.
 */
import { describe, expect, it, vi } from 'vitest';
import { callActionPath, opActionPath, runOpAction, wireActionsOf } from '../../web/src/contexts/notifications/notification-actions';
import { NOTIFICATION_CALL_PATHS } from '../../src/lib/notification-call-paths';
import { pluginNoticeActions } from '../../src/core/plugins/plugin-notifications';

const button = { kind: 'call', label: 'I checked, start again', path: '/api/plugin-runtime/send-ledger/reset', args: { checked: true } };

describe('a call button', () => {
  it('is read from the wire without its arguments, and its click goes to the server\'s action route with its place in the record', async () => {
    const [, call] = wireActionsOf([{ kind: 'navigate', label: 'x', to: '/y' }, button]);
    expect(call).toEqual({ label: button.label, kind: 'call', path: button.path, at: 1 });
    expect(opActionPath(call!)).toBeNull();
    expect(callActionPath('n 1', call!)).toBe('/api/notifications/n%201/actions/1');
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as unknown as typeof fetch;
    expect(await runOpAction(call!, fetchImpl, 'n 1')).toEqual({ ok: true });
    expect(vi.mocked(fetchImpl).mock.calls[0]![0]).toBe('/api/notifications/n%201/actions/1');
    expect(JSON.parse(String(vi.mocked(fetchImpl).mock.calls[0]![1]!.body))).toEqual({});
  });

  it('keeps the index of the record even when a button before it is dropped', () => {
    const [call] = wireActionsOf([{ kind: 'bogus', label: 'z' }, button]);
    expect(call).toMatchObject({ kind: 'call', at: 1 });
  });

  it('runs nothing without a notification to name', async () => {
    const [call] = wireActionsOf([button]);
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    expect(await runOpAction(call!, fetchImpl)).toEqual({ ok: false, message: 'This button has nothing to run' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('is dropped when its path is not on the server\'s list, or it carries what another kind carries', () => {
    expect(NOTIFICATION_CALL_PATHS).toContain(button.path);
    for (const bad of [
      { ...button, path: 'https://example.test/api/x' }, { ...button, path: '/settings' }, { ...button, path: '/api/../etc' }, { ...button, path: undefined },
      { ...button, path: '/api/tasks' }, { ...button, path: '/api/plugin-runtime/send-ledger/reset/' },
      { ...button, op: 'x' }, { ...button, to: '/apps' }, { ...button, label: ' ' },
    ]) expect(wireActionsOf([bad]), JSON.stringify(bad)).toEqual([]);
  });

  it('a failed call shows its reason (the server\'s refusal), not a silent nothing', async () => {
    const [a] = wireActionsOf([button]);
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: 'The record of sends is not damaged' }), { status: 409 })) as unknown as typeof fetch;
    expect(await runOpAction(a!, fetchImpl, 'n1')).toEqual({ ok: false, message: 'The record of sends is not damaged' });
  });

  it('a plugin can never make one: its notice buttons are links, ops and dialogs of its own', () => {
    expect(() => pluginNoticeActions('acme', [button as never] as never)).toThrow(/exactly one of op or dialog/);
  });
});
