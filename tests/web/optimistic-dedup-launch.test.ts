/**
 * The launch-prompt bubble (session:get-queue's launchPrompt) and the history row
 * that replaces it.
 *
 * A fresh session used to show nothing above "Claude Code is working…" until the
 * CLI had booted and written the prompt to its transcript (13s on the reported
 * session). The server now hands the prompt to the panel as it opens; these pin
 * how that bubble leaves: by POSITION (the first typed user row), since its text
 * can differ from the row and it can arrive after the watermark passed the row.
 */
import { describe, it, expect } from 'vitest';
import { dedupeOptimisticMessages, launchRowIndex } from '@/components/sessions/optimistic-dedup';
import { headsAsLaunch } from '@/components/sessions/parked-bubbles';
import { launchBubbleOf } from '@/hooks/useSessionSend';
import { bubbleIndexOf } from '@/stream/chat-order';

type Row = { role: 'user' | 'assistant'; text: string; injected?: boolean; timestamp?: string };
type Bubble = { text: string; status: string; queueId: string; launch?: boolean; fork?: boolean; timestamp?: string };

const launch = (text: string): Bubble => ({ text, status: 'delivered', queueId: 'launch-sid-1', launch: true });
const sent = (text: string, queueId: string): Bubble => ({ text, status: 'received', queueId });
const ids = (bs: Bubble[]) => bs.map((b) => b.queueId);

describe('launch bubble absorption', () => {
  it('stays while history holds no user row (the CLI is still booting)', () => {
    const out = dedupeOptimisticMessages([launch('who owns the VM?')], [], 0);
    expect(ids(out)).toEqual(['launch-sid-1']);
  });

  it('stays while history holds only assistant rows or injected user rows', () => {
    const rows: Row[] = [
      { role: 'user', text: 'Base directory for this skill: …', injected: true },
      { role: 'assistant', text: '' },
    ];
    expect(ids(dedupeOptimisticMessages([launch('hi')], rows, 0))).toEqual(['launch-sid-1']);
  });

  it('is absorbed by the first typed user row even when its text differs', () => {
    // The row carries Walnut's image preamble; the bubble shows the typed words.
    const rows: Row[] = [{ role: 'user', text: '[Images attached — use the Read tool to view them]\n- /tmp/a.png\n\nwhat is this?' }];
    expect(dedupeOptimisticMessages([launch('what is this?')], rows, 0)).toEqual([]);
  });

  it('is absorbed when the watermark is already past its row (panel opened after the line landed)', () => {
    const rows: Row[] = [
      { role: 'user', text: 'launch words' },
      { role: 'assistant', text: 'working on it' },
    ];
    // First load seeded the watermark at the full length.
    expect(dedupeOptimisticMessages([launch('launch words')], rows, rows.length)).toEqual([]);
  });

  it('retires its row first, so a later send with the same words keeps its bubble until ITS row lands', () => {
    const rows: Row[] = [{ role: 'user', text: 'again' }];
    const out = dedupeOptimisticMessages([launch('again'), sent('again', 'qm-2')], rows, 0);
    expect(ids(out)).toEqual(['qm-2']);
    const both: Row[] = [...rows, { role: 'assistant', text: 'ok' }, { role: 'user', text: 'again' }];
    expect(dedupeOptimisticMessages([launch('again'), sent('again', 'qm-2')], both, 0)).toEqual([]);
  });

  it('never hides an ordinary bubble by position', () => {
    const rows: Row[] = [{ role: 'user', text: 'something else' }];
    expect(ids(dedupeOptimisticMessages([sent('mine', 'qm-1')], rows, 0))).toEqual(['qm-1']);
  });

  it('a tail window: the launch row is above it, and its first user row is some later send', () => {
    // A long first turn read as a bounded tail: the first loaded user row is a
    // mid-turn send whose own bubble must still be matched by it.
    const rows: Row[] = [
      { role: 'assistant', text: 'step 400' },
      { role: 'user', text: 'also check the logs' },
    ];
    const out = dedupeOptimisticMessages(
      [launch('the launch words'), sent('also check the logs', 'qm-9')], rows, 0, { historyFromStart: false });
    expect(out).toEqual([]);
    // A tail with no user row at all: the launch still does not head the window.
    expect(dedupeOptimisticMessages([launch('x')], [{ role: 'assistant', text: 'y' }], 0, { historyFromStart: false })).toEqual([]);
  });

  it('launchRowIndex skips injected, empty and assistant rows', () => {
    const rows: Row[] = [
      { role: 'assistant', text: 'x' },
      { role: 'user', text: '   ' },
      { role: 'user', text: 'meta', injected: true },
      { role: 'user', text: 'the prompt' },
    ];
    expect(launchRowIndex(rows)).toBe(3);
    expect(launchRowIndex([])).toBe(-1);
  });
});

describe('a fork: its history opens with the rows it inherited', () => {
  const AT = '2026-12-24T10:00:00.000Z';
  const at = (s: number) => new Date(Date.parse(AT) + s * 1000).toISOString();
  const forkLaunch = (text: string): Bubble => ({ ...launch(text), fork: true, timestamp: AT });
  const parent: Row[] = [
    { role: 'user', text: 'the parent ask', timestamp: at(-600) },
    { role: 'assistant', text: 'the parent answer', timestamp: at(-590) },
  ];
  const own: Row[] = [{ role: 'user', text: 'preamble\n\nmine', timestamp: at(7) }, { role: 'assistant', text: 'ok', timestamp: at(9) }];
  const left = (rows: Row[], o: Parameters<typeof dedupeOptimisticMessages>[3], bubbles = [forkLaunch('mine')]) =>
    ids(dedupeOptimisticMessages(bubbles, rows, rows.length, o));

  it('stays while history holds only the inherited rows, also in a window', () => {
    expect(left(parent, { forkBoundaryIndex: 2 })).toEqual(['launch-sid-1']);
    expect(left(parent, {})).toEqual(['launch-sid-1']);
    expect(left(parent, { historyFromStart: false })).toEqual(['launch-sid-1']);
  });

  it('is absorbed by the first typed row of the fork\'s own part, whatever its words or its clock', () => {
    expect(left([...parent, ...own], { forkBoundaryIndex: 2 })).toEqual([]);
    const behind = own.map((r) => ({ ...r, timestamp: at(-300) }));
    expect(left([...parent, ...behind], { forkBoundaryIndex: 2 })).toEqual([]);
  });

  it('with no boundary (a window of its own transcript) it is told by time', () => {
    expect(left([...parent, ...own], { historyFromStart: false })).toEqual([]);
  });

  it('a boundary past the last row says nothing: told by time', () => {
    expect(left([...parent, ...own], { forkBoundaryIndex: 1000 })).toEqual([]);
    expect(left(parent, { forkBoundaryIndex: 1000 })).toEqual(['launch-sid-1']);
  });

  it('with no boundary, what the parent was asked seconds before the fork does not stand for it', () => {
    const justAsked: Row[] = [{ role: 'user', text: 'a parent ask', timestamp: at(-4) }];
    expect(left(justAsked, { historyFromStart: false })).toEqual(['launch-sid-1']);
    // Its own words on a clock a few seconds behind do.
    expect(left([...justAsked, { role: 'user', text: 'preamble\n\nmine', timestamp: at(-3) }], { historyFromStart: false })).toEqual([]);
  });

  it('a window that begins after the launch holds it no more', () => {
    const later: Row[] = [{ role: 'assistant', text: 'step 400', timestamp: at(900) }];
    expect(left(later, { historyFromStart: false })).toEqual([]);
  });

  it('the parent\'s same words do not stand for it, nor its row for a later send', () => {
    const same: Row[] = [{ role: 'user', text: 'mine', timestamp: at(-5) }, { role: 'assistant', text: 'a', timestamp: at(-3) }];
    expect(left(same, { forkBoundaryIndex: 2 })).toEqual(['launch-sid-1']);
    const landed: Row[] = [...parent, { role: 'user', text: 'mine', timestamp: at(7) }];
    expect(left(landed, { forkBoundaryIndex: 2 }, [forkLaunch('mine'), { ...sent('mine', 'qm-2'), timestamp: at(8) }])).toEqual(['qm-2']);
  });

  it('does not head the conversation, and stands before every live block', () => {
    expect(headsAsLaunch(forkLaunch('mine') as Parameters<typeof headsAsLaunch>[0])).toBe(false);
    expect(headsAsLaunch(launch('mine') as Parameters<typeof headsAsLaunch>[0])).toBe(true);
    for (const reports of [false, true]) {
      const lines = { at: new Map(), rowAt: new Map(), indices: [], reports } as Parameters<typeof bubbleIndexOf>[1];
      expect(bubbleIndexOf(forkLaunch('mine'), lines, 5, 5)).toBe(0);
    }
  });
});

describe('launchBubbleOf', () => {
  it('keeps the fork mark', () => {
    expect(launchBubbleOf({ id: 'launch-s', text: 'hi', at: 'x', fork: true })).toMatchObject({ launch: true, fork: true });
  });

  it('builds a delivered launch bubble with the display text', () => {
    const b = launchBubbleOf({ id: 'launch-s', text: 'hello there', at: '2026-09-28T00:00:00.000Z' });
    expect(b).toMatchObject({ role: 'user', text: 'hello there', queueId: 'launch-s', status: 'delivered', launch: true, timestamp: '2026-09-28T00:00:00.000Z' });
  });

  it('peels the image preamble a rehydrated row would carry', () => {
    const b = launchBubbleOf({ id: 'launch-s', text: '[Images attached — use the Read tool to view them]\n- /tmp/a.png\n\nlook', at: 'x' });
    expect(b?.text).toBe('look');
  });

  it('returns null for an empty prompt', () => {
    expect(launchBubbleOf({ id: 'launch-s', text: '  ', at: 'x' })).toBeNull();
  });
});
