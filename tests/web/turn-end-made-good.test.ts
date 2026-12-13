/**
 * A refusal made good does not keep a turn drawn (lib/turn-end-marker.ts noActionRows, madeGood).
 * Replays of two turns Walnut's thread reminder started (2026-12-13, shapes only, garden words):
 *   A: thread_update refused by the readback hook, a Bash read of the commit, the same op again: ok.
 *   B: thread_update refused by the server (bad_input), the same op reworded: ok.
 * Both ended on the ack line alone and stayed drawn for the refused call. A refusal never made
 * good, or one followed by another op's success, still keeps the turn drawn.
 */
import { describe, expect, it } from 'vitest';
import { NO_ACTION_TAG, noActionRows } from '@/utils/turn-end-marker';

type Row = Parameters<typeof noActionRows>[0][number];
const NOTE = '<walnut-message kind="notification" from="Walnut: threads" outcome="threads-overdue">These threads are due a check.</walnut-message>';
const notice: Row = { role: 'user', text: NOTE };
const call = (name: string, isError?: boolean, result?: string): Row => ({ role: 'assistant', text: '', tools: [{ name, ...(isError ? { isError } : {}), ...(result ? { result } : {}) }] });
const ack: Row = { role: 'assistant', text: NO_ACTION_TAG };
const words: Row = { role: 'assistant', text: 'The orchard card is rewritten, nothing for you to do.' };
const hidden = (rows: Row[]) => [...noActionRows(rows, false)];

const READBACK_REFUSAL = 'PreToolUse:mcp__walnut__thread_update hook error: read the commit the summary names before you write it.';
const SERVER_REFUSAL = 'bad_input: the summary asks him to decide, but the thread would not be in his Needs you.';
const UPDATE = 'mcp__walnut__thread_update';

const turnA = (end: Row): Row[] => [notice, call(UPDATE, true, READBACK_REFUSAL), call('Bash'), call(UPDATE), end];
const turnB = (end: Row): Row[] => [notice, call(UPDATE, true, SERVER_REFUSAL), call(UPDATE), end];

describe('a refused Walnut op that a later call of it made good', () => {
  it('turn A (readback hook refusal, a read, the same op through) ending on the ack line is hidden', () => {
    const rows = turnA(ack);
    expect(hidden(rows)).toEqual([rows.length - 1]);
  });

  it('turn B (server refusal, the same op reworded) ending on the ack line is hidden', () => {
    const rows = turnB(ack);
    expect(hidden(rows)).toEqual([rows.length - 1]);
  });

  it('the same rows ending in words are not hidden: the words are an answer', () => {
    expect(hidden(turnA(words))).toEqual([]);
    expect(hidden(turnB(words))).toEqual([]);
  });

  it('a refused call never made good keeps the turn drawn', () => {
    expect(hidden([notice, call(UPDATE, true, SERVER_REFUSAL), call(UPDATE, true, SERVER_REFUSAL), ack])).toEqual([]);
    expect(hidden([notice, call(UPDATE, true, SERVER_REFUSAL), ack])).toEqual([]);
  });

  it('a success that came BEFORE the refusal makes nothing good', () => {
    expect(hidden([notice, call(UPDATE), call(UPDATE, true, SERVER_REFUSAL), ack])).toEqual([]);
  });

  it('a refused thread_update followed by a successful call of ANOTHER op keeps the turn drawn', () => {
    expect(hidden([notice, call(UPDATE, true, SERVER_REFUSAL), call('mcp__walnut__task_send'), ack])).toEqual([]);
  });

  it('a failed tool that is not a Walnut op is never made good by its own retry', () => {
    expect(hidden([notice, call('Bash', true), call('Bash'), ack])).toEqual([]);
  });

  it('two refused ops, each made good by its own later call, hide the turn; one left unmade keeps it', () => {
    const SEND = 'mcp__walnut__task_send';
    expect(hidden([notice, call(UPDATE, true), call(SEND, true), call(SEND), call(UPDATE), ack])).toEqual([5]);
    expect(hidden([notice, call(UPDATE, true), call(SEND, true), call(UPDATE), ack])).toEqual([]);
  });
});
