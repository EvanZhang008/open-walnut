/**
 * The model-title rule (src/core/title-answer.ts): a plain-text answer names a title only inside
 * the title tag its prompt asks for, so a reply, a refusal or the echoed question never becomes
 * one, in any language; an error line, Walnut's placeholder and a bare secret are refused there too.
 */
import { describe, expect, it } from 'vitest';
import { TITLE_TAG_ASK, cleanTitle, cleanTitleAnswer, screenTitle, titleRefusal } from '../../src/core/title-answer.js';
import { isCliErrorText } from '../../src/core/sessions/cli-error-reply.js';
import { buildTitleQuestion } from '../../src/core/session-title-backend.js';

const tag = (s: string) => `<title>${s}</title>`;

describe('a plain-text title answer', () => {
  it.each([
    ['Hello! I processed your message:'],
    ["I'm sorry, I can't help with that"],
    ['\u62b1\u6b49\uff0c\u6211\u65e0\u6cd5\u786e\u5b9a\u6807\u9898'], // a refusal in Chinese
    ['Not logged in \u00b7 Please run /login'],
    [TITLE_TAG_ASK],
    [''],
  ])('outside the tag is no title: %s', (answer) => {
    expect(cleanTitleAnswer(answer)).toBeNull();
  });

  it('the question echoed back carries only an empty tag', () => {
    expect(cleanTitleAnswer(buildTitleQuestion('fix the login redirect', 'Session: demo', null))).toBeNull();
  });

  it('is what the tag holds, whatever its words and whatever stands around it', () => {
    expect(cleanTitleAnswer(tag('Garden fence paint schedule'))).toBe('Garden fence paint schedule');
    expect(cleanTitleAnswer(`Sure! ${tag('**"Hello world app"**')} Hope this helps.`)).toBe('Hello world app');
    expect(cleanTitleAnswer(tag('Here is the thing we ship'))).toBe('Here is the thing we ship');
    expect(cleanTitleAnswer(tag('\u5929\u6c14\u9884\u62a5'))).toBe('\u5929\u6c14\u9884\u62a5');
  });
});

describe('what Walnut itself can tell is no title', () => {
  it.each([
    ['Not logged in \u00b7 Please run /login', 'cli_error'],
    ['Claude Code: Prompt is too long', 'cli_error'],
    ['Invalid API key \u00b7 Please run /login', 'cli_error'],
    ['API Error: 529 {"type":"overloaded_error"}', 'cli_error'],
    ['Claude AI usage limit reached|1762000000', 'cli_error'],
    ['Session: projects', 'placeholder'],
  ])('%s is refused (%s)', (text, reason) => {
    expect(titleRefusal(text)).toBe(reason);
    expect(cleanTitle(text)).toBeNull();
    expect(cleanTitleAnswer(tag(text))).toBeNull();
    expect(screenTitle(text)).toBeNull();
  });
});

describe('isCliErrorText', () => {
  it('reads the CLI error lines, never an answer that discusses one', () => {
    expect(isCliErrorText('Not logged in \u00b7 Please run /login')).toBe(true);
    expect(isCliErrorText('Why the login page says not logged in')).toBe(false);
    expect(isCliErrorText(`API Error: ${'x'.repeat(400)}`)).toBe(false);
  });
});
