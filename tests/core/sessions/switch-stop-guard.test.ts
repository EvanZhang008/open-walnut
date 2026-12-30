/**
 * A stop an engine switch or a move asks for is no word on the task's messages (switch-stop.ts). One rule
 * answers "did a stop overtake this message" on the leader and on the companion; a place that compares the
 * fences itself refuses a message sent during a move (2026-12-30).
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isSwitchStop, overOf, overtakenByStop } from '../../../src/core/sessions/switch-stop.js';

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
    const stop = { id: 's2', state, why: 'session_replaced', over: ['s1'] };
    expect(overtakenByStop(stop, 's2')).toBe(false);
    expect(overtakenByStop(stop, 's1')).toBe(false);
    // A person's stop came between: that one stands.
    expect(overtakenByStop(stop, 's0')).toBe(true);
    expect(overtakenByStop(stop, null)).toBe(true);
    expect(overtakenByStop({ ...stop, over: [null] }, null)).toBe(false);
  });

  it('switches in a row, each failed or asked again: a message from before the first is current still', () => {
    const first = { id: 's2', state: 'failed', over: overOf(null) };
    const second = { id: 's3', state: 'confirmed', over: overOf(first) };
    expect([null, 's2', 's3'].map((sent) => overtakenByStop(second, sent))).toEqual([false, false, false]);
    // A person's stop starts over: what came before it stays behind it.
    expect(overOf({ id: 'his', state: 'confirmed', why: 'asked' })).toEqual(['his']);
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

/**
 * Every caller of sessionStops.fence(), which throws while any stop waits for its host: right for a delivery into
 * the session's own CLI, wrong for taking a message in (2026-12-30: enqueueMessage refused one so).
 */
const FENCE_CALLERS: Record<string, { count: number; why: string }> = {
  'src/core/session-message-queue.ts': { count: 1, why: 'enqueueMessage, for a session its task is not leaving' },
  'src/core/session-queue-park.ts': { count: 3, why: 'a Retry on a session its task is not leaving; rows that ride with a delivery' },
  'src/core/sessions/ask-answer.ts': { count: 1, why: 'an answer to a session its task is not leaving' },
  'src/core/sessions/agent-wait-resend.ts': { count: 1, why: 'puts waiting rows back in line' },
  'src/core/sessions/context-full-recovery.ts': { count: 1, why: 'a recovery of the session itself' },
  'src/core/sessions/delivery-retry.ts': { count: 3, why: 'tries a stored row again' },
  'src/core/sessions/engine-config-resend.ts': { count: 1, why: 'puts waiting rows back in line' },
  'src/core/sessions/folder-wait.ts': { count: 1, why: 'puts waiting rows back in line' },
  'src/core/sessions/queue-after-turn.ts': { count: 1, why: 'releases stored rows' },
  'src/core/sessions/safeguard-switch.ts': { count: 1, why: 'a recovery of the session itself' },
  'src/core/sessions/session-supervision.ts': { count: 1, why: 'a setting of the session, no message' },
  'src/providers/acp-session.ts': { count: 1, why: 'a delivery into the CLI' },
  'src/providers/claude-code-session.ts': { count: 5, why: 'starts and deliveries into the CLI' },
  'src/providers/host-start-seed.ts': { count: 1, why: 'a start on its host' },
};

describe('one rule', () => {
  const found = tsFiles(path.join(ROOT, 'src')).map((f) => ({ f: path.relative(ROOT, f), code: fs.readFileSync(f, 'utf8') }));

  it('every file that refuses a message over a stop asks switch-stop.ts', () => {
    const refusing = found.filter(({ code }) => REFUSES.test(code.replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')));
    expect(refusing.length).toBeGreaterThan(3);
    expect(refusing.filter(({ f, code }) => !ASKS.test(code) && !(f in REPEATS)).map(({ f }) => f)).toEqual([]);
  });

  it('nothing new waits for the stop to be confirmed before it takes a message in', () => {
    const counts = Object.fromEntries(found.map(({ f, code }) => [f, code.match(/sessionStops\)?\.fence\(/g)?.length ?? 0] as const).filter(([, n]) => n > 0));
    // A new caller: say here why a message sent while its task moves is not refused by it.
    expect(counts).toEqual(Object.fromEntries(Object.entries(FENCE_CALLERS).map(([f, { count }]) => [f, count])));
  });

  it('a row of a session its task is leaving is queued without waiting for that session\'s stop', () => {
    const code = found.find(({ f }) => f === 'src/core/session-message-queue.ts')!.code;
    const body = code.slice(code.indexOf('export async function enqueueMessage('), code.indexOf('export async function enqueueUntilStored('));
    // Its own check, and again at the write itself.
    expect(body.match(/switchingFrom\(sessionId\)/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
