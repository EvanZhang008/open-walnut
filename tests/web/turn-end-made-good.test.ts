/**
 * A refusal made good does not keep a turn drawn (lib/turn-end-marker.ts noActionRows, madeGood),
 * with the option the web passes from the experiment threads_reminder_quiet; without it, every
 * failure keeps the turn drawn, as before.
 * Replays of two turns Walnut's thread reminder started (2026-12-13, shapes only, garden words):
 *   A: thread_update refused by the readback hook, a Bash read of the commit, the same op again: ok.
 *   B: thread_update refused by the server (bad_input), the same op reworded: ok.
 * Both wrote the same thread again and ended on the ack line alone, and stayed drawn for the refused
 * call. A refusal never made good, one followed by another op's success, or by the same op's success
 * on ANOTHER target (another task, another thread), or one whose call names no target, still keeps
 * the turn drawn.
 */
import { describe, expect, it } from 'vitest';
import { NO_ACTION_TAG, noActionRows } from '@/utils/turn-end-marker';

type Row = Parameters<typeof noActionRows>[0][number];
const NOTE = '<walnut-message kind="notification" from="Walnut: threads" outcome="threads-overdue">These threads are due a check.</walnut-message>';
const notice: Row = { role: 'user', text: NOTE };
const call = (name: string, input: unknown, isError?: boolean, result?: string): Row => ({
  role: 'assistant', text: '', tools: [{ name, input, ...(isError ? { isError } : {}), ...(result ? { result } : {}) }],
});
const ack: Row = { role: 'assistant', text: NO_ACTION_TAG };
const words: Row = { role: 'assistant', text: 'The orchard card is rewritten, nothing for you to do.' };
const hidden = (rows: Row[]) => [...noActionRows(rows, false, undefined, undefined, undefined, undefined, { madeGood: true })];
const hiddenByDefault = (rows: Row[]) => [...noActionRows(rows, false)];

const READBACK_REFUSAL = 'PreToolUse:mcp__walnut__thread_update hook error: read the commit the summary names before you write it.';
const SERVER_REFUSAL = 'bad_input: the summary asks him to decide, but the thread would not be in his Needs you.';
const UPDATE = 'mcp__walnut__thread_update';
const SEND = 'mcp__walnut__task_send';
const THREAD_1 = { id: 'th-00000000aa01', reply: 'The hedge is trimmed.', state: 'answered' };
const THREAD_1_AGAIN = { id: 'th-00000000aa01', reply: 'The hedge is trimmed to the gate.', state: 'answered' };
const THREAD_2 = { id: 'th-00000000aa02', reply: 'The pond is clear.', state: 'answered' };

const turnA = (end: Row): Row[] => [notice, call(UPDATE, THREAD_1, true, READBACK_REFUSAL), call('Bash', { command: 'git show' }), call(UPDATE, THREAD_1), end];
const turnB = (end: Row): Row[] => [notice, call(UPDATE, THREAD_1, true, SERVER_REFUSAL), call(UPDATE, THREAD_1_AGAIN), end];

describe('a refused Walnut op that a later call of it on the same target made good', () => {
  it('turn A (readback hook refusal, a read, the same thread written) ending on the ack line is hidden with the option on', () => {
    const rows = turnA(ack);
    expect(hidden(rows)).toEqual([rows.length - 1]);
  });

  it('turn B (server refusal, the same thread written reworded) ending on the ack line is hidden with the option on', () => {
    const rows = turnB(ack);
    expect(hidden(rows)).toEqual([rows.length - 1]);
  });

  it('with the option off (the default, the experiment off), turns A and B stay drawn, as before', () => {
    expect(hiddenByDefault(turnA(ack))).toEqual([]);
    expect(hiddenByDefault(turnB(ack))).toEqual([]);
  });

  it('the same rows ending in words are not hidden: the words are an answer', () => {
    expect(hidden(turnA(words))).toEqual([]);
    expect(hidden(turnB(words))).toEqual([]);
  });

  it('a refused call never made good keeps the turn drawn', () => {
    expect(hidden([notice, call(UPDATE, THREAD_1, true, SERVER_REFUSAL), call(UPDATE, THREAD_1, true, SERVER_REFUSAL), ack])).toEqual([]);
    expect(hidden([notice, call(UPDATE, THREAD_1, true, SERVER_REFUSAL), ack])).toEqual([]);
  });

  it('a success that came BEFORE the refusal makes nothing good', () => {
    expect(hidden([notice, call(UPDATE, THREAD_1), call(UPDATE, THREAD_1, true, SERVER_REFUSAL), ack])).toEqual([]);
  });

  it('a refused thread_update followed by a successful call of ANOTHER op keeps the turn drawn', () => {
    expect(hidden([notice, call(UPDATE, THREAD_1, true, SERVER_REFUSAL), call(SEND, { to: 'a1b2c3d4' }), ack])).toEqual([]);
  });

  it('task_send to task A refused, then task_send to task B through: A is still unsent, the turn stays drawn', () => {
    expect(hidden([notice, call(SEND, { to: 'aaaa1111', text: 'water the beds' }, true), call(SEND, { to: 'bbbb2222', text: 'water the beds' }), ack])).toEqual([]);
    // The same receiver written again: made good.
    expect(hidden([notice, call(SEND, { to: 'aaaa1111', text: 'water the beds' }, true), call(SEND, { to: 'aaaa1111', text: 'water the beds today' }), ack])).toEqual([3]);
  });

  it('thread 1 refused and never written again, thread 2 written: the turn stays drawn', () => {
    expect(hidden([notice, call(UPDATE, THREAD_1, true, SERVER_REFUSAL), call(UPDATE, THREAD_2), ack])).toEqual([]);
  });

  it('a failed call that names no target is never made good by the same op succeeding', () => {
    const EXEC = 'mcp__walnut__host_exec';
    expect(hidden([notice, call(EXEC, { command: 'ls /beds' }, true), call(EXEC, { command: 'ls /pond' }), ack])).toEqual([]);
    expect(hidden([notice, call(EXEC, { command: 'ls /beds' }, true), call(EXEC, { command: 'ls /beds' }), ack])).toEqual([]);
    // A row that carries no input at all.
    expect(hidden([notice, call(UPDATE, undefined, true), call(UPDATE, undefined), ack])).toEqual([]);
  });

  it('a failed tool that is not a Walnut op is never made good by its own retry', () => {
    expect(hidden([notice, call('Bash', { command: 'ls' }, true), call('Bash', { command: 'ls' }), ack])).toEqual([]);
  });

  it('two refused ops, each made good by its own later call on its target, hide the turn; one left unmade keeps it', () => {
    const toA = { to: 'aaaa1111' };
    expect(hidden([notice, call(UPDATE, THREAD_1, true), call(SEND, toA, true), call(SEND, toA), call(UPDATE, THREAD_1), ack])).toEqual([5]);
    expect(hidden([notice, call(UPDATE, THREAD_1, true), call(SEND, toA, true), call(UPDATE, THREAD_1), ack])).toEqual([]);
  });
});
