/**
 * A stop an engine switch or a move asks for is no word on the task's messages (switch-stop.ts). One rule
 * answers "did a stop overtake this message" on the leader and on the companion; a place that compares the
 * fences itself refuses a message sent during a move (2026-12-30).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isSwitchStop, overtakenByStop } from '../../../src/core/sessions/switch-stop.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');

describe('overtakenByStop', () => {
  it('a person\'s stop: only a message sent under it, once it settled, is current', () => {
    expect(overtakenByStop(null, null)).toBe(false);
    expect(overtakenByStop(null, 's0')).toBe(true);
    expect(overtakenByStop({ id: 's1', state: 'confirmed' }, 's1')).toBe(false);
    expect(overtakenByStop({ id: 's1', state: 'failed' }, 's1')).toBe(false);
    expect(overtakenByStop({ id: 's1', state: 'confirmed' }, null)).toBe(true);
    expect(overtakenByStop({ id: 's1', state: 'pending', why: 'asked' }, 's1')).toBe(true);
  });

  it.each(['pending', 'confirmed', 'failed'])('a switch\'s stop (%s): one sent under it, or under the stop before it, is current', (state) => {
    const stop = { id: 's2', state, why: 'session_replaced', over: 's1' };
    expect(overtakenByStop(stop, 's2')).toBe(false);
    expect(overtakenByStop(stop, 's1')).toBe(false);
    // A person's stop came between: that one stands.
    expect(overtakenByStop(stop, 's0')).toBe(true);
    expect(overtakenByStop(stop, null)).toBe(true);
    expect(overtakenByStop({ ...stop, over: null }, null)).toBe(false);
  });

  it('a switch\'s stop from a host of an older version names no stop before it: the message goes on', () => {
    expect(isSwitchStop({ id: 's2', why: 'session_replaced' })).toBe(true);
    expect(overtakenByStop({ id: 's2', state: 'pending', why: 'session_replaced' }, 's1')).toBe(false);
  });
});

/** Every place that refuses or drops a message because of a stop, by its sentence or its code: each asks the one rule. */
const REFUSES = /predates the latest stop|Wait for \$\{hostName\} to confirm the stop|return STOPPED_AFTER_SEND/;
const ASKS = /overtakenByStop\(|isSwitchStop\(/;
/** Files that hold such a sentence and compare nothing: they repeat the rule's answer, or word it. */
const REPEATS: Record<string, string> = {
  'src/core/sessions/direct-host-send.ts': 'the host\'s own answer (session_stopped), and stopSupersedes',
  'src/core/send-queue-sweep.ts': 'a log line; it asks stopSupersedes',
};

function tsFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? tsFiles(p) : /\.ts$/.test(e.name) ? [p] : [];
  });
}

describe('one rule', () => {
  const found = tsFiles(path.join(ROOT, 'src')).map((f) => ({ f: path.relative(ROOT, f), code: fs.readFileSync(f, 'utf8') }));

  it('every file that refuses a message over a stop asks switch-stop.ts', () => {
    const refusing = found.filter(({ code }) => REFUSES.test(code.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')));
    expect(refusing.length).toBeGreaterThan(3);
    expect(refusing.filter(({ f, code }) => !ASKS.test(code) && !(f in REPEATS)).map(({ f }) => f)).toEqual([]);
  });

  it('a row of a session its task is leaving is queued without waiting for that session\'s stop', () => {
    const code = found.find(({ f }) => f === 'src/core/session-message-queue.ts')!.code;
    const body = code.slice(code.indexOf('export async function enqueueMessage('), code.indexOf('export async function enqueueUntilStored('));
    // Its own check, and again at the write itself.
    expect(body.match(/switchingFrom\(sessionId\)/g)?.length).toBeGreaterThanOrEqual(3);
  });
});
