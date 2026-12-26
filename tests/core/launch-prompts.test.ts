/**
 * Server half of "show the launch prompt at once": the registry that
 * session:get-queue reads (src/core/sessions/launch-prompts.ts), driven through
 * the real event bus.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { bus, EventNames } from '../../src/core/event-bus';
import {
  clearLaunchPrompts, forgetLaunchPrompt, launchPromptFor, launchPromptOfStart,
  launchPromptId, noteLaunchPrompt, startLaunchPromptRegistry,
} from '../../src/core/sessions/launch-prompts';

const SID = '11111111-2222-4333-8444-555555555555';

beforeEach(() => { clearLaunchPrompts(); });
afterEach(() => { bus.unsubscribe('launch-prompts'); clearLaunchPrompts(); });

describe('launch prompt registry', () => {
  it('holds the prompt under a stable id and forgets it on demand', () => {
    noteLaunchPrompt(SID, 'who owns the VM?', 1_000);
    const p = launchPromptFor(SID, 2_000);
    expect(p).toEqual({ id: `launch-${SID}`, text: 'who owns the VM?', at: new Date(1_000).toISOString() });
    expect(launchPromptFor(SID, 3_000)).toEqual(p);
    forgetLaunchPrompt(SID);
    expect(launchPromptFor(SID)).toBeUndefined();
  });

  it('expires after its TTL', () => {
    noteLaunchPrompt(SID, 'x', 0);
    expect(launchPromptFor(SID, 29 * 60_000)).toBeDefined();
    expect(launchPromptFor(SID, 31 * 60_000)).toBeUndefined();
  });

  it('keeps nothing for an empty or oversized prompt', () => {
    noteLaunchPrompt(SID, '   ');
    expect(launchPromptFor(SID)).toBeUndefined();
    noteLaunchPrompt(SID, 'x'.repeat(100_001));
    expect(launchPromptFor(SID)).toBeUndefined();
  });

  it('is capped, evicting the oldest launch', () => {
    for (let i = 0; i < 205; i++) noteLaunchPrompt(`sid-${i}`, `m${i}`);
    expect(launchPromptFor('sid-0')).toBeUndefined();
    expect(launchPromptFor('sid-4')).toBeUndefined();
    expect(launchPromptFor('sid-5')?.text).toBe('m5');
    expect(launchPromptFor('sid-204')?.text).toBe('m204');
  });
});

describe('which starts are recorded', () => {
  it('a native start with a pre-assigned id, named by the human words', () => {
    expect(launchPromptOfStart({ message: '[persona]\n\nhello', namingMessage: 'hello', preassignedSessionId: SID }))
      .toEqual({ sessionId: SID, text: 'hello' });
    expect(launchPromptOfStart({ message: 'plain', preassignedSessionId: SID })).toEqual({ sessionId: SID, text: 'plain' });
  });

  it('not an ACP start (no id yet), a chat lane, or an init-only spawn', () => {
    expect(launchPromptOfStart({ message: 'hi' })).toBeNull();
    expect(launchPromptOfStart({ message: 'hi', preassignedSessionId: SID, lane: 'personal:general:c1' })).toBeNull();
    expect(launchPromptOfStart({ message: '', preassignedSessionId: SID })).toBeNull();
    expect(launchPromptOfStart({ message: '', preassignedSessionId: SID, forkedFromSessionId: 'parent' })).toBeNull();
  });

  it('every kind of fork, marked as one: a task fork, a move, a side thread', () => {
    const fork = { sessionId: SID, text: 'hi', fork: true };
    expect(launchPromptOfStart({ message: 'hi', preassignedSessionId: SID, forkedFromSessionId: 'parent' })).toEqual(fork);
    expect(launchPromptOfStart({ message: 'hi', preassignedSessionId: SID, forkedFromSessionId: 'parent', lane: 'side:parent:q1' })).toEqual(fork);
  });

  it('a brief from another task shows as its card, not as typed words', () => {
    const brief = '<walnut-message kind="peer-note" from="A [1234abcd]">\nbuild it\n</walnut-message>';
    expect(launchPromptOfStart({ message: brief, namingMessage: 'build it', preassignedSessionId: SID })?.text).toBe(brief);
  });

  it('an App\'s brief for the AI alone never reaches the browser, in front of a card or of typed words', () => {
    const brief = '<walnut-message kind="app-state" ai-only="true">\nSECRET PLAN\n</walnut-message>';
    const peer = '<walnut-message kind="peer-note" from="A [1234abcd]">\nbuild it\n</walnut-message>';
    for (const words of [peer, 'build it']) {
      const held = launchPromptOfStart({ message: `${brief}\n\n${words}`, preassignedSessionId: SID });
      expect(held?.text).toContain('build it');
      expect(held?.text).not.toContain('SECRET PLAN');
    }
  });

  it('not a message that is only bracketed context: no row would ever take its place', () => {
    expect(launchPromptOfStart({ message: '[Context]\nfacts\n[/Context]', preassignedSessionId: SID })).toBeNull();
  });

  it('every way into a start holds its first message: no runner entry spawns past the registry', () => {
    // handleStart (the CLI spawn) is reached from the bus, whose subscriber holds it, and from startSession.
    const src = fs.readFileSync(path.join(__dirname, '../../src/providers/claude-code-session.ts'), 'utf8');
    const calls = [...src.matchAll(/this\.handleStart\(/g)].map((m) => src.slice(0, m.index).split('\n'));
    const owners = calls.map((before) => [...before].reverse().find((l) => /^ {2}(?:private )?async \w+\(|case EventNames\.\w+:/.test(l))?.trim());
    expect(owners).toEqual(['case EventNames.SESSION_START: {', 'async startSession(data: {']);
    const entry = src.slice(src.indexOf('  async startSession(data: {'));
    expect(entry.indexOf('noteLaunchOfStart(data)')).toBeGreaterThan(0);
    expect(entry.indexOf('noteLaunchOfStart(data)')).toBeLessThan(entry.indexOf('this.handleStart('));
  });

  it('hands the panel the fork mark', () => {
    startLaunchPromptRegistry();
    bus.emit(EventNames.SESSION_START, { taskId: 't1', message: 'new words', preassignedSessionId: SID, forkedFromSessionId: 'parent' }, ['session-runner']);
    expect(launchPromptFor(SID)).toMatchObject({ text: 'new words', fork: true });
  });
});

describe('bus wiring', () => {
  it('records on session:start synchronously and forgets on the first result', () => {
    startLaunchPromptRegistry();
    bus.emit(EventNames.SESSION_START, { taskId: 't1', message: 'first words', preassignedSessionId: SID }, ['session-runner']);
    // Synchronous: the launch's HTTP answer (and the panel it opens) comes after emit returns.
    expect(launchPromptFor(SID)?.text).toBe('first words');

    bus.emit(EventNames.SESSION_RESULT, { sessionId: 'someone-else', result: 'x' }, ['web-ui']);
    expect(launchPromptFor(SID)).toBeDefined();
    bus.emit(EventNames.SESSION_RESULT, { sessionId: SID, result: 'done' }, ['web-ui']);
    expect(launchPromptFor(SID)).toBeUndefined();
  });

  it('forgets once the queue holds the prompt as a row (a start stopped on a host too), never for another row of the session', () => {
    startLaunchPromptRegistry();
    bus.emit(EventNames.SESSION_START, { taskId: 't1', message: 'first words', preassignedSessionId: SID }, ['session-runner']);
    bus.emit(EventNames.SESSION_BATCH_FAILED, { sessionId: SID, messageIds: ['qm-later'], error: 'x', parked: true }, ['main-ai']);
    expect(launchPromptFor(SID)).toBeDefined();
    bus.emit(EventNames.SESSION_BATCH_FAILED, { sessionId: SID, messageIds: [launchPromptId(SID)], error: 'x', parked: true }, ['main-ai']);
    expect(launchPromptFor(SID)).toBeUndefined();
  });

  it('forgets on session:ended and session:deleted', () => {
    startLaunchPromptRegistry();
    bus.emit(EventNames.SESSION_START, { taskId: 't1', message: 'a', preassignedSessionId: SID }, ['session-runner']);
    bus.emit(EventNames.SESSION_ENDED, { sessionId: SID }, ['web-ui']);
    expect(launchPromptFor(SID)).toBeUndefined();

    bus.emit(EventNames.SESSION_START, { taskId: 't1', message: 'b', preassignedSessionId: SID }, ['session-runner']);
    bus.emit(EventNames.SESSION_DELETED, { sessionIds: [SID] }, ['web-ui']);
    expect(launchPromptFor(SID)).toBeUndefined();
  });

  it('a second registration replaces the first (one entry per start)', () => {
    startLaunchPromptRegistry();
    startLaunchPromptRegistry();
    bus.emit(EventNames.SESSION_START, { taskId: 't1', message: 'once', preassignedSessionId: SID }, ['session-runner']);
    expect(launchPromptFor(SID)?.text).toBe('once');
  });
});
