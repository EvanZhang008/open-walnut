/**
 * The stop word's second read by language (web/src/voice/stop-word-reader.ts `readAgainAsEnglish`).
 *
 * Left to pick the language of half a second of sound, the speech engine often picks wrong: a lone
 * "Stop." came back as "Stadt" (German), as a Cantonese or a Russian word. So a clip the engine says
 * it read in another language than English, as words that are no stop phrase, is read once more as
 * English, and a stop phrase in that read counts as one in the first.
 *
 * The class this guards: the second read is asked exactly when the engine named another language for
 * words that stop nothing, and never does more than a first read may: it stops only the answer the
 * clip was cut from, never the answer's own words, and a refusal of it is a refusal like any other.
 */
import { describe, expect, it } from 'vitest';
import { SUBTRACT_RATE } from '../../../web/src/voice/echo-subtract.js';
import { SOUND_VIEWS, soundOnly } from '../../../web/src/voice/stop-word.js';
import { AGAIN_LANGUAGE, readAgainAsEnglish, StopWordReader, type ClipWords } from '../../../web/src/voice/stop-word-reader.js';

const clip = new Float32Array(SUBTRACT_RATE / 2);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** An engine whose answer to each read is given by hand, in the order the reads were asked. */
const setup = () => {
  const state = { armed: true, now: 0, stops: [] as { view: number }[], offs: 0, backs: 0, unread: 0, answer: 1, near: '' };
  const reads: { clip: Float32Array; language: string | undefined; say: (text: string, language?: string) => void; refuse: (err: unknown) => void }[] = [];
  const reader = new StopWordReader({
    armed: () => state.armed,
    read: (c, language) => new Promise<ClipWords>((say, refuse) => {
      reads.push({ clip: c, language, say: (text, said) => say({ text, ...(said ? { language: said } : {}) }), refuse });
    }),
    answer: () => state.answer,
    answerNear: () => state.near,
    onStop: (heard) => { state.stops.push({ view: heard.view }); },
    onOff: () => { state.offs++; },
    onBack: () => { state.backs++; },
    onUnread: () => { state.unread++; },
    now: () => state.now,
  });
  let answered = 0;
  /** The oldest read not yet answered comes back as these words. */
  const say = async (text: string, language?: string) => {
    reads[answered++]!.say(text, language);
    await settle();
  };
  return { state, reader, reads, say };
};
/** Which language each read named, in order (undefined: the engine's own pick). */
const asked = (reads: { language: string | undefined }[]) => reads.map((read) => read.language);

describe('whether a clip is read once more as English', () => {
  it('yes for words that are no stop phrase, read in another language; no for English, a stop phrase, or a language nobody told', () => {
    expect(AGAIN_LANGUAGE).toBe('en');
    for (const language of ['German', 'Cantonese', 'Russian', 'Chinese', 'Dutch', 'Czech', 'de', 'zh']) {
      expect(readAgainAsEnglish({ text: 'Stadt', language }), language).toBe(true);
    }
    // English in the model's own name, or as a code.
    for (const language of ['English', 'english', ' English ', 'en', 'EN', 'eng', 'en-US', 'en_GB']) {
      expect(readAgainAsEnglish({ text: 'The session.', language }), language).toBe(false);
    }
    // A language that only begins like it is another one.
    expect(readAgainAsEnglish({ text: 'ja', language: 'Esperanto' })).toBe(true);
    // A stop phrase stops as it is, in whatever language it was read.
    expect(readAgainAsEnglish({ text: '\u7b49\u4e00\u4e0b', language: 'Chinese' })).toBe(false);
    expect(readAgainAsEnglish({ text: 'Stopp.', language: 'German' })).toBe(false);
    // An engine, or an older server, that names no language: nothing to go by.
    expect(readAgainAsEnglish({ text: 'Stadt' })).toBe(false);
    expect(readAgainAsEnglish({ text: 'Stadt', language: '' })).toBe(false);
    // A sound with no words that the engine put in a language is asked again too: the words are what is wrong.
    expect(readAgainAsEnglish({ text: '', language: 'Russian' })).toBe(true);
  });
});

describe('a clip the engine read in another language', () => {
  it('is read once more as English, the same sound; a stop phrase in that read stops the answer as one in the first would', async () => {
    const { state, reader, reads, say } = setup();
    reader.onClip(clip);
    await say('Stadt', 'German');
    expect(asked(reads)).toEqual([undefined, 'en']);
    expect(reads[1]!.clip).toEqual(reads[0]!.clip);
    expect(reads[1]!.clip).toEqual(soundOnly(clip, SOUND_VIEWS[0]!));
    expect(state.stops).toEqual([]);
    await say('Stop.', 'English');
    expect(state.stops).toEqual([{ view: 0 }]);
    expect(reads).toHaveLength(2);
    expect(reader.counts).toEqual({ clips: 1, read: 1, asked: 2, stops: 1, failed: 0, own: 0, letGo: 0, wentOff: 0, cameBack: 0, retries: 0, reread: 1, rereadStops: 1, heldSkipped: 0 });
  });

  it('read in English, as a stop phrase, or in a language nobody told: no second read', async () => {
    for (const [text, language, readsOfClip] of [
      ['The session.', 'English', 2], // its two cuts, each read once
      ['The session.', 'en', 2],
      ['The session.', undefined, 2],
      ['Stop.', 'English', 1],
      ['\u7b49\u4e00\u4e0b', 'Chinese', 1],
      ['Stopp.', 'German', 1],
    ] as const) {
      const { state, reader, reads, say } = setup();
      reader.onClip(clip);
      for (let n = 0; n < readsOfClip; n++) await say(text, language);
      expect(asked(reads), `${text} (${language})`).toEqual(Array(readsOfClip).fill(undefined));
      expect(state.stops.length, `${text} (${language})`).toBe(readsOfClip === 1 ? 1 : 0);
      expect(reader.counts).toMatchObject({ reread: 0, rereadStops: 0 });
    }
  });

  it('that is no stop phrase as English either goes on to its second cut, which is asked the same way', async () => {
    const { state, reader, reads, say } = setup();
    reader.onClip(clip);
    await say('\u662f\u554a', 'Cantonese');
    await say('Yeah.', 'English');
    await say('\u0441\u0442\u043e\u043f', 'Russian');
    expect(asked(reads)).toEqual([undefined, 'en', undefined, 'en']);
    expect(reads[2]!.clip).toEqual(soundOnly(clip, SOUND_VIEWS[1]!));
    expect(reads[3]!.clip).toEqual(reads[2]!.clip);
    await say('Stop.', 'English');
    expect(state.stops).toEqual([{ view: 1 }]);
    expect(reader.counts).toMatchObject({ clips: 1, read: 1, asked: 4, stops: 1, reread: 2, rereadStops: 1 });
  });

  it('is read again as English though a newer clip waits (that word may be this one), and the newer one is read after it', async () => {
    const { state, reader, reads, say } = setup();
    reader.onClip(clip);
    reader.onClip(new Float32Array(3));
    await say('Stadt', 'German');
    expect(asked(reads)).toEqual([undefined, 'en']);
    await say('Start.', 'English');
    // No second cut of the first while another waits: the engine's time goes to the one that waits.
    expect(reads).toHaveLength(3);
    expect(reads[2]!.clip.length).toBe(3);
    await say('Stop.', 'English');
    expect(state.stops).toHaveLength(1);
    expect(reader.counts).toMatchObject({ clips: 2, read: 2, asked: 3, reread: 1, rereadStops: 0 });
  });
});

describe('a second read never does more than a first read may', () => {
  it('one that comes back after the answer ended, under another answer, or after the listener closed stops nothing', async () => {
    const ended = setup();
    ended.reader.onClip(clip);
    await ended.say('Stadt', 'German');
    ended.state.armed = false;
    await ended.say('Stop.', 'English');
    expect(ended.state.stops).toEqual([]);

    const next = setup();
    next.reader.onClip(clip);
    await next.say('Stadt', 'German');
    next.state.answer = 2;
    await next.say('Stop.', 'English');
    expect(next.state.stops).toEqual([]);
    expect(next.reader.counts).toMatchObject({ stops: 0, reread: 1, rereadStops: 0 });

    const closed = setup();
    closed.reader.onClip(clip);
    await closed.say('Stadt', 'German');
    closed.reader.close();
    await closed.say('Stop.', 'English');
    expect(closed.state.stops).toEqual([]);
  });

  it('is not asked at all once the answer the clip was cut from is over when the first read comes back', async () => {
    for (const over of [
      (made: ReturnType<typeof setup>) => { made.state.armed = false; },
      (made: ReturnType<typeof setup>) => { made.state.answer = 2; },
      (made: ReturnType<typeof setup>) => { made.reader.close(); },
    ]) {
      const made = setup();
      made.reader.onClip(clip);
      over(made);
      await made.say('Stadt', 'German');
      expect(made.reads).toHaveLength(1);
      expect(made.reader.counts.reread).toBe(0);
    }
  });

  it('words the answer itself was saying are not read again: as English they would come back translated, and no longer be found in the answer', async () => {
    // The answer says a Chinese word that alone is no stop phrase; the mic hears it and the engine reads it right.
    // Read again as English it came back as "Wait.", which is in no Chinese sentence: the answer stopped itself.
    const { state, reader, reads, say } = setup();
    state.near = '\u6211\u4eec\u7b49\u7ed3\u679c\u51fa\u6765\u518d\u8bf4';
    reader.onClip(clip);
    await say('\u7b49', 'Chinese');
    await say('\u7b49\u3002', 'Chinese');
    // Its two cuts, each read once as the engine picks: no request names a language.
    expect(asked(reads)).toEqual([undefined, undefined]);
    expect(state.stops).toEqual([]);
    expect(reader.counts).toMatchObject({ asked: 2, reread: 0, stops: 0, own: 0 });

    // The same word when the answer says nothing of the kind is the person's: read again, and "Wait." stops the answer.
    const other = setup();
    other.state.near = '\u4eca\u5929\u6709\u4e24\u4e2a\u4f1a';
    other.reader.onClip(clip);
    await other.say('\u7b49', 'Chinese');
    expect(asked(other.reads)).toEqual([undefined, 'en']);
    await other.say('Wait.', 'English');
    expect(other.state.stops).toHaveLength(1);
  });

  it('a stop phrase the answer itself was saying when the clip came is the speaker\'s in the second read too', async () => {
    const { state, reader, say } = setup();
    state.near = 'Press the button and then stop. After that';
    reader.onClip(clip);
    await say('Stadt', 'German');
    await say('Stop.', 'English');
    expect(state.stops).toEqual([]);
    expect(reader.counts).toMatchObject({ stops: 0, own: 1, reread: 1, rereadStops: 0 });
  });

  it('a probe of the engine while the word is off gets no second read, whatever language its answer names', async () => {
    const { state, reader, reads } = setup();
    for (let n = 0; n < 3; n++) {
      state.now += 1000;
      reader.onClip(clip);
      reads.at(-1)!.refuse(new Error('no engine of your own'));
      await settle();
    }
    expect([reader.off, state.offs, reads.length]).toEqual([true, 1, 3]);
    state.now += 10_000;
    reader.tick();
    expect(reads).toHaveLength(4);
    reads[3]!.say('Stadt', 'German');
    await settle();
    // The engine answered: the word is on again, and the probe's own words go nowhere.
    expect([reader.off, state.backs, reads.length]).toEqual([false, 1, 4]);
    expect(asked(reads)).toEqual([undefined, undefined, undefined, undefined]);
    expect(reader.counts).toMatchObject({ reread: 0, stops: 0 });
  });

  it('a clip that is the try of an engine that was off is read again as English like any other, and stops the answer', async () => {
    const { state, reader, reads } = setup();
    for (let n = 0; n < 3; n++) {
      state.now += 1000;
      reader.onClip(clip);
      reads.at(-1)!.refuse(new Error('no engine of your own'));
      await settle();
    }
    state.now += 10_000;
    reader.onClip(clip);
    reads[3]!.say('slaap', 'Dutch');
    await settle();
    expect([reader.off, state.backs]).toEqual([false, 1]);
    expect(reads[4]!.language).toBe('en');
    reads[4]!.say('Stop.', 'English');
    await settle();
    expect(state.stops).toHaveLength(1);
    expect(reader.counts).toMatchObject({ retries: 1, cameBack: 1, reread: 1, rereadStops: 1 });
  });
});

describe('a second read the engine refuses', () => {
  it('ends that read only: the clip\'s other cut is still read, and a stop phrase in it stops the answer', async () => {
    for (const failure of [new Error('no engine of your own'), Object.assign(new Error('the clip was not read in time'), { late: true })]) {
      const { state, reader, reads } = setup();
      reader.onClip(clip);
      reads[0]!.say('Stadt', 'German');
      await settle();
      reads[1]!.refuse(failure);
      await settle();
      expect(asked(reads)).toEqual([undefined, 'en', undefined]);
      expect(reads[2]!.clip).toEqual(soundOnly(clip, SOUND_VIEWS[1]!));
      reads[2]!.say('Stop.', 'English');
      await settle();
      expect(state.stops).toEqual([{ view: 1 }]);
      expect([reader.off, state.unread]).toEqual([false, 0]);
      expect(reader.counts).toMatchObject({ clips: 1, read: 1, asked: 3, failed: 1, reread: 1, rereadStops: 0, stops: 1 });
    }
  });

  it('is not asked for the other cut once the answer is over when it fails', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    reads[0]!.say('Stadt', 'German');
    await settle();
    state.armed = false;
    reads[1]!.refuse(new Error('no engine of your own'));
    await settle();
    expect(reads).toHaveLength(2);
    expect(state.unread).toBe(0);
  });

  it('is a failed read of a clip that was read: nobody is told it went unread, it is no refusal in a row, and the next clip is read', async () => {
    const { state, reader, reads } = setup();
    for (let n = 0; n < 4; n++) {
      state.now += 5000;
      reader.onClip(clip);
      reads.at(-1)!.say('Stadt', 'German');
      await settle();
      expect(reads.at(-1)!.language).toBe('en');
      reads.at(-1)!.refuse(new Error('no engine of your own'));
      await settle();
      // The second cut, read as other words in English.
      reads.at(-1)!.say('Hm.', 'English');
      await settle();
    }
    // Each clip's first read was answered, so four refused second reads never put the word off.
    expect(reads).toHaveLength(12);
    expect([reader.off, state.offs, state.unread, state.stops.length]).toEqual([false, 0, 0, 0]);
    expect(reader.counts).toMatchObject({ clips: 4, read: 4, asked: 12, failed: 4, reread: 4, rereadStops: 0, wentOff: 0 });
    // And the word still works.
    reader.onClip(clip);
    reads.at(-1)!.say('Stop.', 'English');
    await settle();
    expect(state.stops).toHaveLength(1);
  });

  it('or that runs out of time is the same, and a clip that waited behind it is read next', async () => {
    const { state, reader, reads, say } = setup();
    reader.onClip(clip);
    reader.onClip(new Float32Array(3));
    await say('Stadt', 'German');
    reads[1]!.refuse(Object.assign(new Error('the clip was not read in time'), { late: true }));
    await settle();
    expect([reader.off, state.unread, reader.counts.failed]).toEqual([false, 0, 1]);
    expect(reads[2]!.clip.length).toBe(3);
    expect(reads[2]!.language).toBeUndefined();
  });

  it('counts toward off as any refusal does when the first reads were refused too', async () => {
    const { state, reader, reads } = setup();
    // Two clips refused outright, then one whose first read is answered: the count starts again.
    for (let n = 0; n < 2; n++) {
      state.now += 1000;
      reader.onClip(clip);
      reads.at(-1)!.refuse(new Error('no engine of your own'));
      await settle();
    }
    reader.onClip(clip);
    reads.at(-1)!.say('Hm.', 'English');
    await settle();
    // Its second cut the engine took for German, and the read of that as English is refused: the clip's last read.
    reads.at(-1)!.say('Stadt', 'German');
    await settle();
    expect(reads.at(-1)!.language).toBe('en');
    reads.at(-1)!.refuse(new Error('no engine of your own'));
    await settle();
    expect([reader.off, state.offs, state.unread]).toEqual([false, 0, 2]);
    // Two more refused outright after it: three in a row with the refused second read.
    for (let n = 0; n < 2; n++) {
      state.now += 1000;
      reader.onClip(clip);
      reads.at(-1)!.refuse(new Error('no engine of your own'));
      await settle();
    }
    expect([reader.off, state.offs]).toEqual([true, 1]);
  });
});
