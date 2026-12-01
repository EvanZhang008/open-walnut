import { describe, expect, it } from 'vitest';
import { joinedInstruction, joinedLetterOf, sameSender, senderWords } from '../../src/core/human-inbox/joined-letter.js';
import type { LetterSender } from '../../src/core/human-inbox/types.js';

const task = (taskId: string, sessionId = `s-${taskId}`): LetterSender => ({ sessionId, taskId, taskTitle: `Task ${taskId}` });
const walnut: LetterSender = { sessionId: 'external', host: 'local' };
const script: LetterSender = { sessionId: 'external', via: 'api' };
const plugin = (pluginId: string): LetterSender => ({ sessionId: 'external', pluginId, pluginName: 'Acme' });

describe('joined-letter', () => {
  it('only a proven same sender owns the letter', () => {
    expect(sameSender(task('a'), task('a', 'other-session'))).toBe(true);
    expect(sameSender(task('a'), task('b'))).toBe(false);
    expect(sameSender(plugin('p'), plugin('p'))).toBe(true);
    expect(sameSender(plugin('p'), plugin('q'))).toBe(false);
    // No identity is never "yours": Walnut's own letters, a script with no session.
    expect(sameSender(walnut, walnut)).toBe(false);
    expect(sameSender(script, script)).toBe(false);
    expect(sameSender(walnut, task('a'))).toBe(false);
  });

  it('names who sent the letter', () => {
    expect(senderWords(task('a'))).toBe('task a "Task a"');
    expect(senderWords(walnut)).toBe('Walnut itself');
    expect(senderWords(script)).toBe('a script with no session');
    expect(senderWords(plugin('p'))).toBe('plugin Acme');
  });

  it('another sender\'s letter is said to be none of the caller\'s', () => {
    const j = joinedLetterOf({ id: 'lt-x', sender: task('owner') }, task('later'), false);
    expect(j).toEqual({ id: 'lt-x', why: 'same_sign_in', yours: false, sentBy: 'task owner "Task owner"', sentByTaskId: 'owner', turnAdded: false, answerHere: false });
    const words = joinedInstruction(j);
    expect(words).toContain('none of yours');
    expect(words).toContain('do not treat lt-x as one you sent');
    expect(words).toContain('nothing new was added');
    // Never a promise it cannot keep: a quiet send or no device notifies nobody.
    expect(words).not.toMatch(/notified/);
    expect(words).toContain('ask task owner');
    expect(words).not.toMatch(/continue the thread/);
  });

  it('the caller\'s own letter is named as its own', () => {
    const words = joinedInstruction(joinedLetterOf({ id: 'lt-y', sender: task('a') }, task('a'), true));
    expect(words).toContain('your own letter lt-y');
    expect(words).toContain('added to it as a new turn');
    expect(words).toContain('arrives in this session');
  });

  it('a letter from an earlier session of the same task is the task\'s, but its answer goes to that session', () => {
    const j = joinedLetterOf({ id: 'lt-z', sender: task('a', 's1') }, task('a', 's2'), false);
    expect(j).toMatchObject({ yours: true, answerHere: false });
    expect(joinedInstruction(j)).toContain('goes to that session, not to this one');
    expect(joinedInstruction(j)).not.toContain('arrives in this session');
  });
});
