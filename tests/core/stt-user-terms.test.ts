/**
 * The user's own terms as speech context, and the correction list learning from
 * dictations the user fixed by hand before sending.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = vi.hoisted(() => ({ dir: '' }));
vi.mock('../../src/constants.js', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return { ...orig, get WALNUT_HOME() { return home.dir; } };
});
const config = vi.hoisted(() => ({ value: {} as Record<string, unknown>, writes: [] as unknown[] }));
vi.mock('../../src/core/config-manager.js', () => ({
  migrateStoredConfig: async (mutate: (doc: Record<string, unknown>) => boolean) => {
    const doc = structuredClone(config.value);
    if (!mutate(doc)) return false;
    config.writes.push({ stt_corrections: doc.stt_corrections });
    config.value = doc;
    return true;
  },
}));
const role = vi.hoisted(() => ({ follower: false }));
vi.mock('../../src/core/server-role.js', () => ({ isFollower: () => role.follower }));

import { termsFromTitles, mergeTerms, speechContext, _setTitleTermsForTest, MAX_TERMS } from '../../src/core/stt/user-terms.js';
import { editPairs, noteDictation, learnFromSend, phoneTakesFor, startLearningFromSends, _resetLearningForTest } from '../../src/core/stt/learn-from-sends.js';
import { bus, EventNames } from '../../src/core/event-bus.js';
import type { Config } from '../../src/core/types.js';

describe('terms from task titles', () => {
  it('takes English words of mixed zh/en titles, most used first, in their usual spelling', () => {
    const titles = [
      '给 gardenbed 浇水的 timer', 'gardenbed 松土', 'Gardenbed 除草', '把 Lantern 擦亮', 'lantern 挂好', '门口 Lantern',
      'Set the timer for bread', 'Set the timer again', 'Set it', // no Chinese: not mixed speech
      '一次性的 Rarely 词',
    ];
    expect(termsFromTitles(titles)).toEqual(['gardenbed', 'Lantern']);
  });

  it('leaves out function words and counts a word once per title', () => {
    expect(termsFromTitles(['的 the the the', '和 the', '与 the'])).toEqual([]);
    expect(termsFromTitles(['bun bun bun 编译'])).toEqual([]);
  });

  it('merges sources in order without case duplicates, at most MAX_TERMS', () => {
    expect(mergeTerms([['Walnut', 'Claude'], ['claude', 'typo'], ['TYPO', 'bun']])).toEqual(['Walnut', 'Claude', 'typo', 'bun']);
    const many = Array.from({ length: 100 }, (_, i) => `term${i}`);
    expect(mergeTerms([many])).toHaveLength(MAX_TERMS);
  });

  it('builds the context from vocab, correction terms, then title words; auto_context false drops the titles', () => {
    _setTitleTermsForTest(['gardenbed', 'Lantern']);
    const cfg = { stt_corrections: { typo: ['泰普'] } } as unknown as Config;
    expect(speechContext(cfg, ['Walnut'])).toBe('Walnut, typo, gardenbed, Lantern');
    expect(speechContext({ ...cfg, stt: { auto_context: false } } as unknown as Config, ['Walnut'])).toBe('Walnut, typo');
  });
});

describe('learning from edited dictations', () => {
  beforeEach(async () => {
    home.dir = await mkdtemp(join(tmpdir(), 'stt-learn-'));
    config.value = {};
    config.writes = [];
    role.follower = false;
    _resetLearningForTest();
    _setTitleTermsForTest([]);
  });
  afterEach(async () => { await rm(home.dir, { recursive: true, force: true }); });

  it('finds the span the user replaced, in any language', () => {
    expect(editPairs('\u6d47\u82b1\uff0c\u518d\u6d47\u8d1d\u7279\u3002', '\u6d47\u82b1\uff0c\u518d\u6d47bed')).toEqual([{ heard: '\u8d1d\u7279', term: 'bed' }]);
    expect(editPairs('今天早上我们要在 Garden Bell 里面浇水', '今天早上我们要在 gardenbed 里面浇水')).toEqual([{ heard: 'Garden Bell', term: 'gardenbed' }]);
    expect(editPairs('花园里种了一排风树', '花园里种了一排枫树')).toEqual([{ heard: '风', term: '枫' }]);
  });

  it('finds nothing in a rewrite, an addition or the same words', () => {
    expect(editPairs('我们明天再看这个问题吧', '完全不同的一句话 about something else')).toBeNull();
    expect(editPairs('把这些种子放到上面', '把这些种子放到 gardenbed 上面')).toEqual([]);
    expect(editPairs('我们今天给 Garden Bed 浇了一次水', '我们今天给 gardenbed 浇了一次水')).toEqual([]);
  });

  const note = (text: string, at = Date.now()) => noteDictation(text, at, { kind: 'recording', id: 'take-1' });
  /** A send that names the take it was dictated in. */
  const learn = (sent: string, at = Date.now(), messageId?: string) => learnFromSend(sent, ['take-1'], at, messageId);

  const DAY = 86_400_000;
  /** One hand-fixed take on day `d` (0 = today). */
  const fixOn = async (d: number, n: string) => {
    const at = Date.now() + d * DAY;
    note(`${n}: rake the garden bell again`, at);
    return learn(`${n}: rake the garden bed again`, at);
  };

  it('one hand-fixed dictation is only counted; the same fix on a second day joins the list, and with it the context', async () => {
    note('water the garden bell tonight');
    expect(await learn('water the garden bed tonight')).toEqual([{ heard: 'bell', term: 'bed' }]);
    expect(config.writes).toEqual([]);

    await fixOn(0, 'one'); // the same day again: still only counted
    expect(config.writes).toEqual([]);
    await fixOn(1, 'two');
    expect(config.writes).toEqual([{ stt_corrections: { bed: ['bell'] } }]);
    expect(speechContext(config.value as Config, [])).toBe('bed');
    const stored = JSON.parse(await readFile(join(home.dir, 'local', 'stt-learned-corrections.json'), 'utf8'));
    expect(stored.pairs).toMatchObject([{ term: 'bed', heard: 'bell', count: 3 }]);

    // A third day does not write again, and a form already listed is not added twice.
    await fixOn(2, 'three');
    expect(config.writes).toHaveLength(1);
  });

  it('keeps the user list as it is when adding, and never writes config on a follower', async () => {
    config.value = { stt_corrections: { bed: ['bet'], gardenbed: ['Garden Bell'] } };
    await fixOn(0, 'a');
    await fixOn(1, 'b');
    expect(config.writes).toEqual([{ stt_corrections: { bed: ['bet', 'bell'], gardenbed: ['Garden Bell'] } }]);

    _resetLearningForTest();
    await rm(join(home.dir, 'local'), { recursive: true, force: true });
    config.writes = [];
    role.follower = true;
    await fixOn(0, 'c');
    await fixOn(1, 'd');
    expect(config.writes).toEqual([]);
  });

  it('one dictation teaches once: a retry, a resend, or a take sent as heard learns nothing more', async () => {
    note('water the garden bell tonight');
    expect(await learn('water the garden bed tonight', Date.now(), 'qm-1')).toHaveLength(1);
    note('weed the garden bell first');
    expect(await learn('weed the garden bed first', Date.now(), 'qm-1')).toEqual([]); // same message id
    expect(await learn('water the garden bed tonight', Date.now(), 'qm-2')).toEqual([]); // its dictation is used up
    note('paint the shed green');
    expect(await learn('paint the shed green', Date.now(), 'qm-3')).toEqual([]);
    const stored = JSON.parse(await readFile(join(home.dir, 'local', 'stt-learned-corrections.json'), 'utf8'));
    expect(stored.pairs[0].count).toBe(1);
  });

  it('a take he spoke again is no mishearing: one of the named takes went as it was heard', async () => {
    noteDictation('water the beans on Monday afternoon', Date.now(), { kind: 'recording', id: 'r-1' });
    noteDictation('water the beans on Tuesday afternoon', Date.now(), { kind: 'recording', id: 'r-2' });
    expect(await learnFromSend('Water the beans on Tuesday afternoon.', ['r-1', 'r-2'])).toEqual([]);
  });

  describe('the phone', () => {
    const take = (id: string, text: string, surface?: string) => noteDictation(text, Date.now() - 1000, { kind: 'archive', id }, surface);
    const phoneSends = async (sessionId: string, message: string, more: object = {}, source = 'mobile') => {
      bus.emit(EventNames.SESSION_MESSAGE_QUEUED, { sessionId, message, source, sentBy: 'person', messageId: `m-${Math.random()}`, ...more } as never, ['*'], { source: 'test' });
      await new Promise((r) => setTimeout(r, 50));
    };
    const pairs = async (): Promise<unknown[]> => JSON.parse(await readFile(join(home.dir, 'local', 'stt-learned-corrections.json'), 'utf8').catch(() => '{"pairs":[]}')).pairs;

    it('a take the send names teaches, an archive one too', async () => {
      take('p-1', 'water the garden bell tonight');
      expect(await learnFromSend('water the garden bed tonight', ['p-1'])).toEqual([{ heard: 'bell', term: 'bed' }]);
    });

    it('an app that names none: every take since its last send there is read, but not one said into another session\'s box', async () => {
      await startLearningFromSends();
      take('p-1', 'water the garden bell tonight', 'session:s-2');
      await phoneSends('s-1', 'water the garden bed tonight');
      expect(await pairs()).toEqual([]);
      take('p-2', 'weed the garden bell tonight', 'session:s-1');
      take('p-3', 'and feed the birds');
      // Said before that send, and after it: only the second is the next one's.
      expect(phoneTakesFor('s-1', Date.now())).not.toContain('p-1');
      await phoneSends('s-2', 'water the garden bed tonight', {}, 'ui');
      expect(await pairs()).toEqual([]);
      await phoneSends('s-2', 'water the garden bed tonight');
      expect(await pairs()).toMatchObject([{ heard: 'bell', term: 'bed', count: 1 }]);
    });

    it('its takes from before its last send there are that send\'s, not this one\'s', async () => {
      await startLearningFromSends();
      take('p-1', 'water the garden bell tonight', 'session:s-1');
      await phoneSends('s-1', 'something else altogether');
      expect(phoneTakesFor('s-1')).toEqual([]);
      noteDictation('rake the garden bell first', Date.now() + 5, { kind: 'archive', id: 'p-2' }, 'session:s-1');
      expect(phoneTakesFor('s-1', Date.now() + 10)).toEqual(['p-2']);
    });
  });

  it('a store that does not parse is left alone', async () => {
    await mkdir(join(home.dir, 'local'), { recursive: true });
    await writeFile(join(home.dir, 'local', 'stt-learned-corrections.json'), '{broken');
    note('water the garden bell tonight');
    expect(await learn('water the garden bed tonight')).toEqual([]);
    expect(await readFile(join(home.dir, 'local', 'stt-learned-corrections.json'), 'utf8')).toBe('{broken');
  });

  it('a send that names another take, or none, teaches nothing', async () => {
    note('water the garden bell tonight');
    expect(await learnFromSend('water the garden bed tonight', ['take-2'])).toEqual([]);
    expect(await learnFromSend('water the garden bed tonight', [])).toEqual([]);
  });

  it('only a recent dictation counts', async () => {
    note('rake the garden bell', Date.now() - 20 * 60_000);
    expect(await learn('rake the garden bed')).toEqual([]);
    note('rake the garden bell');
    expect(await learn('rake the garden bed', Date.now() + 16 * 60_000)).toEqual([]);
  });
});
