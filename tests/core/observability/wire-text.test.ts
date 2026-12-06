import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { MAX_LABELS, WIRE_TEXT_WINDOW_MS, _resetWireTextForTesting, noteWireText, wireTextTop, wireTextTotals } from '../../../src/core/observability/wire-text.js';

const MB = 1048576;

describe('wire text meter', () => {
  afterEach(() => _resetWireTextForTesting());

  it('names the wires and labels that moved the most text, biggest first', () => {
    const t = 1_800_000_000_000;
    noteWireText('daemon-in', 'clouddev reply:history.readyView', 3 * MB, t);
    noteWireText('daemon-in', 'clouddev reply:history.readyView', 2 * MB, t + 1000);
    noteWireText('http-out', 'GET /api/tasks', 1 * MB, t + 2000);
    noteWireText('daemon-out', 'clouddev replica.put', 0.5 * MB, t + 3000);
    const top = wireTextTop(10, t + 4000);
    expect(top[0]).toEqual({ wire: 'daemon-in', label: 'clouddev reply:history.readyView', n: 2, mb: 5 });
    expect(top.map((r) => r.wire)).toEqual(['daemon-in', 'http-out', 'daemon-out']);
    expect(wireTextTotals(t + 4000)).toEqual({ 'daemon-in': 5, 'http-out': 1, 'daemon-out': 0.5 });
  });

  it('forgets what is older than the window', () => {
    const t = 1_800_000_000_000;
    noteWireText('daemon-in', 'old', MB, t);
    noteWireText('daemon-in', 'new', MB, t + WIRE_TEXT_WINDOW_MS + 120_000);
    expect(wireTextTop(10, t + WIRE_TEXT_WINDOW_MS + 120_000).map((r) => r.label)).toEqual(['new']);
  });

  it('keeps a bucket to MAX_LABELS labels and counts the rest under other', () => {
    const t = 1_800_000_000_000;
    for (let i = 0; i < MAX_LABELS + 50; i++) noteWireText('http-out', `GET /r${i}`, 10, t);
    const top = wireTextTop(MAX_LABELS + 10, t);
    expect(top).toHaveLength(MAX_LABELS + 1);
    expect(top.find((r) => r.label === 'other')?.n).toBe(50);
  });

  // Guard: every place this server parses a daemon or channel frame, or sends one, notes its text.
  // A new JSON.parse of a link frame without a meter is a source of big strings nobody can see.
  it('every link frame parse and send in the server notes the wire meter', () => {
    const root = path.resolve(__dirname, '../../../src');
    const dc = fs.readFileSync(path.join(root, 'providers/daemon-connection.ts'), 'utf8');
    const parses = dc.split('\n').filter((l) => /JSON\.parse\((raw|typeof data)/.test(l)).length;
    expect(parses).toBe(2);
    expect((dc.match(/noteWireText\('daemon-in'/g) ?? []).length).toBe(parses);
    expect((dc.match(/noteWireText\('daemon-out'/g) ?? []).length).toBeGreaterThanOrEqual(3);
    const ls = fs.readFileSync(path.join(root, 'core/session-channel/leader-side.ts'), 'utf8');
    expect(ls).toContain("noteWireText('channel-in'");
    const rl = fs.readFileSync(path.join(root, 'web/middleware/request-logger.ts'), 'utf8');
    expect(rl).toContain("noteWireText('http-out'");
  });
});
