/**
 * Nothing but a person's word starts work in a session a person stopped (src/core/sessions/person-stop.ts).
 * On 2026-12-27 each engine was woken about four minutes after the user's Stop by a reminder nobody had
 * told about the Stop; a fix in that reminder alone would have left every other wake as it was. So the
 * class is enumerated from the source here, and a new way of waking a session fails until it is held:
 *   1. every send source named in src/ is sent for real into a stopped session: nothing goes out, unless
 *      the source is on the short list of a person's own words;
 *   2. the CLI gets a queued row only from the two hand-out functions, and both ask the stop;
 *   3. a host writes into a session past the queue only through the two functions that ask it;
 *   4. every stop says who pressed it, so a person's is never taken for a machine's or the reverse.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/constants.js')>();
  return { ...actual, ...createMockConstants('walnut-person-stop-guard') };
});

import { WALNUT_HOME } from '../../../src/constants.js';
import { sessionRunner } from '../../../src/providers/claude-code-session.js';
import { deleteMessage, enqueueMessage, getQueue, markNextProcessing, markProcessing, resetCache, sendMessageToSession } from '../../../src/core/session-message-queue.js';
import { createSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { endsPersonStop, GO_ON_SOURCES, markPersonStop, personStopNow, _resetPersonStopForTesting } from '../../../src/core/sessions/person-stop.js';
import { stopColdHold } from '../../../src/core/sessions/cold-hold.js';

const ROOT = path.resolve(__dirname, '../../..');
const SID = 'cccccccc-1111-4222-8333-888888888888';

/** The only sources that end a person's Stop, and whose words they are. Add one only when a person typed or pressed it. */
const A_PERSONS_WORDS: Record<string, string> = {
  ui: 'a message typed in the web console', mobile: 'a message typed on the phone', cli: 'the user\'s own shell',
  'web-api': 'the console\'s HTTP send', 'api-v1': 'the apps\' send', chat: 'a chat line of the user',
  'human-inbox': 'a letter the user answered', 'side-thread': 'a side question the user asked',
  'cloud-fallback': 'the user\'s chat on the companion', 'web-ui-retry': 'the user\'s Retry button',
  // The first message of a task, typed by the user in a composer.
  'quick-start': 'the console\'s composer', 'quick-input': 'the quick input', 'mobile-launch': 'the phone\'s composer',
  'mobile-launch-bridge': 'the phone\'s composer, relayed', 'cloud-exec-launch': 'the companion\'s composer',
};
/** Sends that only say "go on": not made at all. One more here is a send whose words are dropped, so say why it has none. */
const NO_WORDS_IN_IT = ['auto-continue', 'auto-recover', 'context-compact', 'idle-compact', 'nothing-wakes'];

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? files(p) : /\.ts$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });
}
const SRC = files(path.join(ROOT, 'src')).map((p) => ({ file: path.relative(ROOT, p).replace(/\\/g, '/'), text: fs.readFileSync(p, 'utf8') }));
const read = (file: string) => SRC.find((f) => f.file === file)!.text;

/**
 * Every word a send could name as its source: an `X_SOURCE` constant or an `X_SOURCES` list anywhere, and in
 * a file that sends, a `source:` or `...Source =` expression (both sides of a `person ? a : b`). Wider than the
 * sends, so none is missed.
 */
const SENDS = /sendMessageToSession|SESSION_SEND\b|enqueueMessage|sendToSession|send-sent-by/;
function sendSources(): string[] {
  const found = new Set<string>();
  const words = (expression: string) => { for (const q of expression.matchAll(/'([a-z][\w-]*)'/g)) found.add(q[1]!); };
  for (const { text } of SRC) {
    if (SENDS.test(text)) for (const m of text.matchAll(/\b(?:source|[a-z]\w*Source)\s*[:=]\s*([^\n]*)/g)) words(m[1]!);
    for (const m of text.matchAll(/\b[A-Z][A-Z_]*_SOURCES?\b[^=\n]*=\s*([^;]*?)(?:;|\n\n)/g)) words(m[1]!);
  }
  return [...found].sort();
}

/** The body of the function that starts at `head`, to the first line that closes it at its own indent. */
function body(text: string, head: string): string {
  const at = text.indexOf(head);
  expect(at, `${head} is there`).toBeGreaterThan(-1);
  const indent = /[ \t]*$/.exec(text.slice(0, at))![0];
  return text.slice(at, text.indexOf(`\n${indent}}\n`, at));
}

beforeEach(async () => {
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME, { recursive: true });
  resetCache();
  _resetSessionTrackerForTesting();
  _resetPersonStopForTesting();
  vi.spyOn(sessionRunner, 'isTurnRunning').mockReturnValue(false);
  await createSessionRecord(SID, 't-stop', 'Acme', '/tmp', { initialProcessStatus: 'idle' });
  await markPersonStop(SID, 'person', 'turn');
});
afterEach(async () => {
  stopColdHold();
  vi.restoreAllMocks();
  resetCache();
  await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {});
});

describe('every way of waking a session a person stopped', () => {
  it('the scan finds the sends, the one that woke both sessions among them', () => {
    const found = sendSources();
    expect(found.length).toBeGreaterThan(200);
    for (const s of ['nothing-wakes', 'background-work-ended', 'peer', 'auto-recover', 'held-notes', 'delivery-retry', 'ui']) expect(found, s).toContain(s);
  });

  it('only a person\'s words end the stop', () => {
    const stop = { id: '1', at: new Date().toISOString(), by: 'person' as const, how: 'turn' as const };
    const ends = [...new Set([...sendSources(), ...Object.keys(A_PERSONS_WORDS)])].filter((s) => endsPersonStop(stop, s));
    expect(ends.filter((s) => !A_PERSONS_WORDS[s])).toEqual([]);
  });

  it('no source of src/ gets a turn out of it, and none ends the stop', async () => {
    const got: string[] = [];
    const lost: string[] = [];
    const sources = sendSources().filter((s) => !A_PERSONS_WORDS[s]);
    const BATCH = 20;
    for (let i = 0; i < sources.length; i += BATCH) {
      const batch = sources.slice(i, i + BATCH);
      const namedIn = (rows: { message: string }[]) => batch.filter((s) => rows.some((m) => m.message.includes(`says [${s}]`)));
      await Promise.all(batch.map((source) => sendMessageToSession(SID, `go on, says [${source}]`, { source, taskId: 't-stop' }).catch(() => undefined)));
      got.push(...namedIn(await markProcessing(SID)), ...namedIn(await markNextProcessing(SID)));
      if (!await personStopNow(SID)) { got.push(`one of ${batch.join(', ')} ended the stop`); break; }
      const waiting = await getQueue(SID);
      const held = namedIn(waiting);
      lost.push(...batch.filter((s) => !held.includes(s) && !NO_WORDS_IN_IT.includes(s)));
      for (const m of waiting) await deleteMessage(SID, m.id);
    }
    expect(got).toEqual([]);
    // Held, not lost. The router's own wake is refused outside its own grant (router/delivery-scope.ts), stopped or not.
    expect(lost.filter((s) => !s.startsWith('router-'))).toEqual([]);
  }, 180_000);

  it('a send that names no source at all is held too', async () => {
    await sendMessageToSession(SID, 'who am I', { taskId: 't-stop' } as never).catch(() => undefined);
    await enqueueMessage(SID, 'put in the queue by hand');
    expect(await markProcessing(SID)).toEqual([]);
    expect(await markNextProcessing(SID)).toEqual([]);
  });

  it('the sends dropped instead of held are the ones with no word of anyone in them', () => {
    expect([...GO_ON_SOURCES].sort()).toEqual(NO_WORDS_IN_IT);
  });
});

describe('the places a turn starts', () => {
  it('a queued row goes to a CLI only from the two hand-outs, and both ask the stop', () => {
    const queue = read('src/core/session-message-queue.ts');
    const handOuts = ['export async function markProcessing(', 'export async function markNextProcessing('].map((h) => body(queue, h));
    for (const b of handOuts) {
      expect(b).toContain('await personStopped(sessionId)');
      expect(b).toContain('parkForPersonStop(queue)');
    }
    const marks = SRC.flatMap(({ file, text }) => [...text.matchAll(/\.status = 'processing'/g)].map(() => file));
    // session-queue-lines.ts puts a row back that a CLI already took (a cancellation it refused): it starts nothing.
    expect(marks.sort()).toEqual(['src/core/session-message-queue.ts', 'src/core/session-message-queue.ts', 'src/core/session-queue-lines.ts']);
  });

  it('the send and the runner\'s own kick ask it before anything else is decided', () => {
    expect(body(read('src/core/session-message-queue.ts'), 'export async function sendMessageToSession(')).toContain('await personStopHolds(sessionId, opts?.source, areaRecord ?? null)');
    const runner = read('src/providers/claude-code-session.ts');
    const send = runner.slice(runner.indexOf('case EventNames.SESSION_SEND: {'), runner.indexOf('case EventNames.SESSION_SEND: {') + 6_000);
    expect(send).toContain('personStopHolds(');
  });

  it('a host writes into a session past the queue only through the two functions that ask it', () => {
    const host = read('src/providers/offline-host-core.ts');
    const gated = ['async function deliverWithTaskRouting(', 'async function resumeWithTaskRouting('].map((h) => body(host, h));
    for (const b of gated) expect(b).toContain('heldForPerson(home, sid');
    const writes = (t: string) => [...t.matchAll(/deps\.(?:deliver|resume)!?\(/g)].length;
    expect(writes(host)).toBe(gated.reduce((n, b) => n + writes(b), 0));
  });

  it('only the session runner\'s transport writes a line into a CLI', () => {
    const senders = SRC.filter(({ text }) => /\bconn!?\.send\('send'/.test(text)).map((f) => f.file);
    expect(senders).toEqual(['src/providers/remote-session-manager.ts']);
  });
});

describe('every stop says who pressed it', () => {
  it('no emit of a session\'s interrupt leaves it out', () => {
    const bad = SRC.flatMap(({ file, text }) => [...text.matchAll(/emit\(EventNames\.SESSION_INTERRUPT,\s*(\{[\s\S]*?\})/g)]
      .filter((m) => !/\bstoppedBy\b/.test(m[1]!)).map(() => file));
    expect(bad).toEqual([]);
    expect(SRC.filter(({ text }) => text.includes('emit(EventNames.SESSION_INTERRUPT,')).length).toBeGreaterThan(3);
  });
});
