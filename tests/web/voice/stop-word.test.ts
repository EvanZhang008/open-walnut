/**
 * The rules of the stop word (web/src/voice/stop-word.ts) that need no sound: which words stop
 * the answer, whether the answer itself said them, what becomes of a clip, the clip's WAV, the
 * tap on the audio thread, the hook's lines and the switch. The sound itself (the answer taken
 * out of the mic, short sounds cut out of what is left) is in echo-subtract.test.ts and
 * stop-word-sounds.test.ts.
 *
 * The class this guards: a sound under an answer that is not a stop phrase never stops it
 * (words that are not a stop phrase, a reading that comes back after the answer ended, the
 * answer's own words), and a stop phrase said over it does.
 */
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { EXPERIMENTAL_FEATURES, experimentalEnabled } from '../../../src/core/experimental.js';
import { answerUnderWay, beginsAnswer, openVoice, reduceVoice, type VoiceEvent } from '../../../web/src/voice/conversation-machine.js';
import { SUBTRACT_RATE } from '../../../web/src/voice/echo-subtract.js';
import { answerNearText, answerSaid, ClipCutter, clipToWav, Downsampler, isStopPhrase, SOUND_VIEWS, soundOnly } from '../../../web/src/voice/stop-word.js';
import { StopWordOff } from '../../../web/src/voice/stop-word-off.js';
import { StopWordReader, type ClipWords } from '../../../web/src/voice/stop-word-reader.js';

const RATE = SUBTRACT_RATE;


describe('the stream brought down to 16 kHz', () => {
  it('48 kHz: each sample is the mean of three', () => {
    const d = new Downsampler(48000);
    const out = new Float32Array(6);
    expect(d.push(Float32Array.from([3, 6, 9, 1, 1, 1, 5]), out)).toBe(2);
    expect(Array.from(out.subarray(0, 2))).toEqual([6, 1]);
    // The seventh sample waits for its span.
    expect(d.push(Float32Array.from([5, 5]), out)).toBe(1);
    expect(out[0]).toBe(5);
  });

  it('44.1 kHz: two streams fed the same chunks give the same count every time, the right count overall, and the sound itself', () => {
    const a = new Downsampler(44100);
    const b = new Downsampler(44100);
    const out = new Float32Array(2048);
    const other = new Float32Array(2048);
    let total = 0;
    let worst = 0;
    for (let i = 0; i < 100; i++) {
      // A 100 Hz tone: slow enough that the mean over a span is the tone at the span's middle.
      const chunk = Float32Array.from({ length: 2048 }, (_, k) => Math.sin(2 * Math.PI * 100 * (i * 2048 + k) / 44100));
      const n = a.push(chunk, out);
      expect(b.push(chunk, other)).toBe(n);
      for (let k = 0; k < n; k++) worst = Math.max(worst, Math.abs(out[k]! - Math.sin(2 * Math.PI * 100 * ((total + k + 0.5) / 16000 - 0.5 / 44100))));
      total += n;
    }
    expect(Math.abs(total - Math.round(204800 * 16000 / 44100))).toBeLessThanOrEqual(1);
    expect(worst).toBeLessThan(0.01);
  });
});

describe('which words stop the answer', () => {
  it.each(['Stop.', 'stop', ' STOP! ', 'Stop it.', 'Wait.', 'Hold on.', 'Pause.', 'OK, stop.', 'Stopp.', '\u30b9\u30c8\u30c3\u30d7', '\u505c', '\u505c\u4e00\u4e0b\u3002', '\u7b49\u4e00\u4e0b', '\u522b\u8bf4\u4e86\uff01', '\u5225\u8aaa\u4e86', '\u6682\u505c', '\u66ab\u505c', '\u597d\u4e86\u597d\u4e86'])('%s does', (text) => {
    expect(isStopPhrase(text)).toBe(true);
  });

  // What a speech engine wrote for noises and for pieces of the answer on the recorded takes, and near misses.
  it.each(['', 'a.', 'Stunt.', 'Top.', 'Up.', 'Thank you.', 'The session.', 'Itself.', 'Agree.', "It's not.", 'Cancel this.', 'Stop the server first.', 'I will wait for you.', "Don't stop.", '\u55ef\u3002', '\u662f\u7684\u3002', '\u4e86\u89e3\u3002', '\u4e0d\u8981\u505c', '\u505c\u8f66\u573a'])('%s does not', (text) => {
    expect(isStopPhrase(text)).toBe(false);
  });
});

// 2026-12-22 review: the first rule looked for the heard word as letters anywhere in the text near the voice,
// spaces taken out, so "the first option" held a "stop" and the person's own word was taken for the speaker's.
describe('whether the answer itself says the heard words', () => {
  it.each([
    ['You can stop here.', 'Stop.'],
    ['Please stop it now', 'Stop it.'],
    ['OK, stop. Next', 'OK stop'],
    ['then it will wait.', 'Wait.'],
    ['Hold on, I will check', 'hold on'],
    ['\u8bf7\u7b49\u4e00\u4e0b\uff0c\u6211\u770b\u770b', '\u7b49\u4e00\u4e0b'],
    ['\u597d\u4e86\uff0c\u8fd9\u6837\u5c31\u53ef\u4ee5', '\u597d\u4e86\u3002'],
    // A file or a flag read aloud is said as its parts.
    ['Run stop.sh now', 'Stop.'],
    ['the flag voice_stop_word is', 'stop'],
    ["That's enough for now", "That's enough."],
    // Chinese has no sure word ends: a neighbouring character joined to the phrase by the word breaking still counts,
    ['\u8bf7\u7a0d\u7b49\u4e00\u4e0b', '\u7b49\u4e00\u4e0b'],
    ['\u505c\u5728\u8fd9\u91cc', '\u505c'],
    // and so does a phrase that is the end of a longer word ("it ran" ends in "that will do"): within a few seconds
    // of text the person's own word is then taken for the speaker's, and a repeat a moment later is heard.
    ['\u7a0b\u5e8f\u8fd0\u884c\u4e86\u4e09\u6b21', '\u884c\u4e86'],
  ])('%s says %s', (near, words) => {
    expect(answerSaid(near, words)).toBe(true);
  });

  it.each([
    ['the first option', 'Stop.'],
    ['the last operation', 'Stop.'],
    ['the best option is', 'stop'],
    ['it stopped there', 'Stop.'],
    ['we await the result', 'Wait.'],
    ['still waiting for it', 'Wait.'],
    ['stop the server', 'Stop it.'],
    ['it stops. It then', 'Stop it.'],
    ['', 'Stop.'],
    ['You can stop here.', ''],
  ])('%s does not say %s', (near, words) => {
    expect(answerSaid(near, words)).toBe(false);
  });
});

describe('the answer\'s text around where the voice is', () => {
  it('is about three seconds behind the voice and one ahead, never cut inside a word', () => {
    const said = 'First run the build. Then check the log for errors, and only when it is clean go on to the deploy step';
    const near = answerNearText(said, 'stopped the server before it finished, so start it again.');
    // Three seconds of English are about forty letters; the word the cut fell in is kept whole, on both ends.
    expect(near).toBe('only when it is clean go on to the deploy step stopped the server');
    expect(answerSaid(near, 'Stop.')).toBe(false);
    expect(answerSaid(answerNearText('you can stop', ' it there'), 'Stop it.')).toBe(true);
  });

  it('measures in time, not characters: Chinese said fifteen seconds ago is not near', () => {
    // "the log, wait wait" and then sixty more characters of answer: the person's "wait wait" now is their own.
    const said = '\u65e5\u5fd7\u7b49\u7b49' + '\u6211\u4eec\u7ee7\u7eed\u68c0\u67e5\u4e0b\u4e00\u4e2a\u6587\u4ef6'.repeat(5);
    const near = answerNearText(said, '');
    expect([...near.trim()].length).toBe(12);
    expect(answerSaid(near, '\u7b49\u7b49')).toBe(false);
    expect(answerSaid(answerNearText('\u65e5\u5fd7\u7b49\u7b49\u6211\u4eec\u7ee7\u7eed', ''), '\u7b49\u7b49')).toBe(true);
  });

  it('with nothing said and nothing coming it is empty', () => {
    expect(answerNearText('', '').trim()).toBe('');
  });
});

describe('what becomes of a clip', () => {
  const clip = new Float32Array(RATE / 2);
  /** An engine whose answer to each clip is given by hand, in the order the clips were read. */
  const setup = () => {
    const state = { armed: true, now: 0, stops: 0, offs: 0, backs: 0, unread: 0, answer: 1, near: '', refusals: [] as unknown[] };
    const reads: { clip: Float32Array; say: (text: string) => void; refuse: (err: unknown) => void }[] = [];
    const reader = new StopWordReader({
      armed: () => state.armed,
      // An engine that names no language (the second read by language is in stop-word-reread.test.ts).
      read: (c) => new Promise<ClipWords>((say, refuse) => { reads.push({ clip: c, say: (text) => say({ text }), refuse }); }),
      answer: () => state.answer,
      answerNear: () => state.near,
      onStop: () => { state.stops++; },
      onOff: (refusal) => { state.offs++; state.refusals.push(refusal); },
      onBack: () => { state.backs++; },
      onUnread: () => { state.unread++; },
      now: () => state.now,
    });
    return { state, reader, reads };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** Both ways the clip is cut down (SOUND_VIEWS) read as words that are no stop phrase: reads `at` and `at + 1`. */
  const noStop = async (reads: { say: (text: string) => void }[], at: number, text = '') => {
    reads[at]!.say(text);
    await settle();
    reads[at + 1]!.say(text);
    await settle();
  };

  it('a stop phrase under an answer stops it, once', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    reads[0]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
    expect(reader.counts).toEqual({ clips: 1, read: 1, asked: 1, stops: 1, failed: 0, own: 0, letGo: 0, wentOff: 0, cameBack: 0, retries: 0, reread: 0, rereadStops: 0, heldSkipped: 0 });
  });

  it('other words stop nothing', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    await noStop(reads, 0, 'The session.');
    expect(state.stops).toBe(0);
    expect(reads).toHaveLength(2);
    expect(reader.counts).toMatchObject({ clips: 1, read: 1, asked: 2, stops: 0 });
  });

  it('the clip is read cut down to its sound, wide first; a stop phrase only the narrow cut reads stops the answer too', async () => {
    const { state, reader, reads } = setup();
    const word = new Float32Array(RATE);
    // Half a second of what was left of the answer, then a word ten times as loud.
    for (let i = 0; i < word.length; i++) word[i] = (i % 2 ? 1 : -1) * (i < RATE / 2 ? 0.01 : i < RATE * 0.8 ? 0.1 : 0.01);
    reader.onClip(word);
    expect(reads[0]!.clip).toEqual(soundOnly(word, SOUND_VIEWS[0]!));
    reads[0]!.say('Conversation.');
    await settle();
    expect(reads[1]!.clip).toEqual(soundOnly(word, SOUND_VIEWS[1]!));
    expect(reads[1]!.clip.length).toBeLessThan(reads[0]!.clip.length);
    reads[1]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
    expect(reader.counts).toEqual({ clips: 1, read: 1, asked: 2, stops: 1, failed: 0, own: 0, letGo: 0, wentOff: 0, cameBack: 0, retries: 0, reread: 0, rereadStops: 0, heldSkipped: 0 });
  });

  it('the answer ended while the first cut was with the engine: the second is not read', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    state.armed = false;
    reads[0]!.say('');
    await settle();
    expect(reads).toHaveLength(1);
    expect(state.stops).toBe(0);
  });

  it('no answer is under way: the clip is not read at all', async () => {
    const { state, reader, reads } = setup();
    state.armed = false;
    reader.onClip(clip);
    await settle();
    expect(reads).toHaveLength(0);
    expect(state.stops).toBe(0);
  });

  it('the answer ended while the engine read the clip: nothing is stopped', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    state.armed = false;
    reads[0]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(0);
  });

  it('another answer is read by the time the words come back: it is not the one the word was said over', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    state.answer = 2;
    reads[0]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(0);
  });

  it('the answer itself was saying the word when the clip came (the speaker was heard, not the person): nothing is stopped', async () => {
    const { state, reader, reads } = setup();
    state.near = 'and then it will wait. After that';
    reader.onClip(clip);
    // By the time the words come back the voice has moved on: what counts is what it said when the clip came.
    state.near = 'the next step is to build';
    reads[0]!.say('Wait.');
    await settle();
    expect(state.stops).toBe(0);
    expect(reader.counts).toMatchObject({ stops: 0, own: 1 });
    // The same word over text that does not say it is the person's.
    reader.onClip(clip);
    reads[1]!.say('Wait.');
    await settle();
    expect(state.stops).toBe(1);
  });

  it('a clip that waited keeps the text of the moment it came, not of the moment it is read', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    state.near = 'you can stop it there';
    reader.onClip(clip);
    state.near = 'something else entirely';
    reads[0]!.say('');
    await settle();
    reads[1]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(0);
    expect(reader.counts.own).toBe(1);
  });

  it('one clip at a time: those that came meanwhile wait, and the newest is read first', async () => {
    const { state, reader, reads } = setup();
    const [first, cough, stop] = [new Float32Array(1), new Float32Array(2), new Float32Array(3)];
    reader.onClip(first);
    state.now = 300;
    reader.onClip(cough);
    state.now = 600;
    reader.onClip(stop);
    expect(reads.map((x) => x.clip.length)).toEqual([1]);
    state.now = 900;
    reads[0]!.say('');
    await settle();
    // A "stop" said right after a cough is the one read next. The first clip is not read a second way: the
    // engine's time goes to the clips that wait.
    expect(reads.map((x) => x.clip.length)).toEqual([1, 3]);
    reads[1]!.say('');
    await settle();
    // Then the cough, which waited too: with one place to wait it was never read, and neither was a "Stop." in its place.
    expect(reads.map((x) => x.clip.length)).toEqual([1, 3, 2]);
    reads[2]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
    expect(reader.counts).toMatchObject({ clips: 3, read: 3, asked: 3, letGo: 0 });
  });

  it('more sounds than places to wait (a slow engine): the oldest is let go unread, and the person is told', async () => {
    const { state, reader, reads } = setup();
    for (let n = 1; n <= 5; n++) reader.onClip(new Float32Array(n));
    // The first is with the engine; of the four that came meanwhile three wait.
    expect(reader.counts.letGo).toBe(1);
    expect(state.unread).toBe(1);
    reads[0]!.say('');
    await settle();
    reads[1]!.say('');
    await settle();
    reads[2]!.say('');
    await settle();
    expect(reads.map((x) => x.clip.length)).toEqual([1, 5, 4, 3]);
    // One let go that was said under an answer that is over tells nobody.
    for (let n = 6; n <= 8; n++) reader.onClip(new Float32Array(n));
    state.answer = 2;
    reader.onClip(new Float32Array(9));
    expect(reader.counts.letGo).toBe(2);
    expect(state.unread).toBe(1);
  });

  it('a clip that waited is read however long the engine took over the one before it, while its answer is still being read', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    state.now = 100;
    reader.onClip(clip);
    // A slow engine: four seconds over the first clip. The word that waited is still worth reading: the answer goes on.
    state.now = 100 + 4000;
    reads[0]!.say('');
    await settle();
    expect(reads).toHaveLength(2);
    state.now += 4000;
    reads[1]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
  });

  it('a clip that waited is not read once another answer began, or none is read: its word was said over an answer that is gone', async () => {
    for (const gone of ['another', 'none'] as const) {
      const { state, reader, reads } = setup();
      reader.onClip(clip);
      reader.onClip(clip);
      if (gone === 'another') state.answer = 2;
      else state.armed = false;
      reads[0]!.say('');
      await settle();
      expect(reads).toHaveLength(1);
      // The engine is free again: the next clip is read at once.
      state.armed = true;
      reader.onClip(clip);
      expect(reads).toHaveLength(2);
    }
  });

  it('words that come back late still stop the answer they were said over (2026-12-27: an engine of 4 s a clip stopped nothing), and never the next one', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    state.now = 8000;
    reads[0]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
    reader.onClip(clip);
    state.now = 16_000;
    state.answer = 2;
    reads[1]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
  });

  it('a clip the engine did not read in time, or refused, under an answer still being read: the person is told; not when that answer is over', async () => {
    const { state, reader, reads } = setup();
    const late = () => Object.assign(new Error('the clip was not read in time'), { late: true });
    reader.onClip(clip);
    reads[0]!.refuse(late());
    await settle();
    expect(state.unread).toBe(1);
    reader.onClip(clip);
    state.answer = 2;
    reads[1]!.refuse(late());
    await settle();
    reader.onClip(clip);
    state.armed = false;
    reads[2]!.refuse(late());
    await settle();
    state.armed = true;
    expect(state.unread).toBe(1);
    // A refusal is told at once too: they said "stop", nothing came of it, and the bar must not go on saying "Speaking".
    reader.onClip(clip);
    reads[3]!.refuse(new Error('no engine of your own'));
    await settle();
    expect(state.unread).toBe(2);
    // Read once as other words, then out of time or refused the second way: it was read.
    reader.onClip(clip);
    reads[4]!.say('Start.');
    await settle();
    reads[5]!.refuse(late());
    await settle();
    reader.onClip(clip);
    reads[6]!.say('Start.');
    await settle();
    reads[7]!.refuse(new Error('no engine of your own'));
    await settle();
    expect(state.unread).toBe(2);
  });

  it('a stop that was heard drops the clip that waited: the answer it was said over is gone', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    reader.onClip(clip);
    reads[0]!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
    expect(reads).toHaveLength(1);
  });

  it('an engine that refuses three times in a row is off, and says so once; one success in between starts the count afresh', async () => {
    const { state, reader, reads } = setup();
    const next = async (how: 'refuse' | 'ok') => {
      state.now += 1000;
      reader.onClip(clip);
      const read = reads.at(-1)!;
      if (how === 'ok') await noStop(reads, reads.length - 1);
      else read.refuse(new Error('no engine of your own'));
      await settle();
    };
    await next('refuse');
    await next('refuse');
    await next('ok');
    await next('refuse');
    await next('refuse');
    expect(reader.off).toBe(false);
    expect(state.offs).toBe(0);
    await next('refuse');
    expect(reader.off).toBe(true);
    expect(state.offs).toBe(1);
    // Off: the clips that come before the pause is over are not read.
    reader.onClip(clip);
    reader.onClip(clip);
    // Five refusals and the one clip that was read, both ways.
    expect(reads).toHaveLength(7);
    expect(state.offs).toBe(1);
    expect(state.stops).toBe(0);
    expect([reader.counts.wentOff, reader.counts.cameBack, reader.counts.retries]).toEqual([1, 0, 0]);
  });

  /** A reader the engine just refused three clips in a row: off, at `state.now`. */
  const refusedThrice = async () => {
    const made = setup();
    for (let i = 0; i < 3; i++) {
      made.state.now += 1000;
      made.reader.onClip(clip);
      made.reads.at(-1)!.refuse(new Error(`no engine of your own (${i + 1})`));
      await settle();
    }
    expect([made.reader.off, made.state.offs, made.reads.length]).toEqual([true, 1, 3]);
    // Each of the three was told as it was refused, and the last refusal goes with the word that it is off.
    expect(made.state.unread).toBe(3);
    expect(made.state.refusals).toEqual([new Error('no engine of your own (3)')]);
    return made;
  };
  const refuse = async (read: { refuse: (err: unknown) => void }) => {
    read.refuse(new Error('no engine of your own'));
    await settle();
  };

  it('off: a clip is tried once the pause is over, each pause twice the one before up to five minutes, and the tries never end', async () => {
    const { state, reader, reads } = await refusedThrice();
    let asked = 3;
    for (const pause of [10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000]) {
      state.now += pause - 1;
      reader.onClip(clip);
      expect(reads, `no try ${pause - 1} ms after the last refusal`).toHaveLength(asked);
      state.now += 1;
      reader.onClip(clip);
      expect(reads, `a try ${pause} ms after it`).toHaveLength(++asked);
      // While the try is with the engine the other clips are let go, not kept to be read after it.
      reader.onClip(clip);
      await refuse(reads.at(-1)!);
      expect(reads).toHaveLength(asked);
    }
    // Still off, told once, and an engine that comes back an hour later is found by the next try.
    expect([reader.off, state.offs, state.backs]).toEqual([true, 1, 0]);
    state.now += 3_600_000;
    reader.onClip(clip);
    await noStop(reads, asked);
    expect([reader.off, state.backs]).toEqual([false, 1]);
    expect([reader.counts.wentOff, reader.counts.cameBack, reader.counts.retries, reader.counts.failed]).toEqual([1, 1, 9, 11]);
  });

  it('off: a try the engine answers puts it back on, told once, and the clips after it are read as before', async () => {
    const { state, reader, reads } = await refusedThrice();
    state.now += 10_000;
    reader.onClip(clip);
    await noStop(reads, 3);
    expect([reader.off, state.offs, state.backs]).toEqual([false, 1, 1]);
    // On again: the very next clip is read, with no pause, and a stop phrase in it stops the answer.
    reader.onClip(clip);
    reads[5]!.say('Stop.');
    await settle();
    expect([state.stops, state.backs]).toEqual([1, 1]);
    // Three more refusals in a row put it off again, told again, with the first pause.
    for (let i = 0; i < 3; i++) {
      reader.onClip(clip);
      await refuse(reads.at(-1)!);
    }
    expect([reader.off, state.offs, reads.length]).toEqual([true, 2, 9]);
    state.now += 9_999;
    reader.onClip(clip);
    expect(reads).toHaveLength(9);
    state.now += 1;
    reader.onClip(clip);
    expect(reads).toHaveLength(10);
    expect([reader.counts.wentOff, reader.counts.cameBack, reader.counts.retries]).toEqual([2, 1, 2]);
  });

  it('off: the word said in a new clip that is tried stops the answer when the engine reads it', async () => {
    const { state, reader, reads } = await refusedThrice();
    state.now += 10_000;
    reader.onClip(clip);
    reads[3]!.say('Stop.');
    await settle();
    expect([reader.off, state.backs, state.stops]).toEqual([false, 1, 1]);
  });

  it('off: the first clip under another answer is tried without waiting; the next under that answer waits for the pause', async () => {
    const { state, reader, reads } = await refusedThrice();
    reader.onClip(clip);
    expect(reads).toHaveLength(3);
    state.answer = 2;
    reader.onClip(clip);
    expect(reads).toHaveLength(4);
    await refuse(reads[3]!);
    // It was a try like any other: the pause after it is the second one, 20 s.
    state.now += 19_999;
    reader.onClip(clip);
    expect(reads).toHaveLength(4);
    state.answer = 3;
    reader.onClip(clip);
    expect(reads).toHaveLength(5);
    await noStop(reads, 4);
    expect([reader.off, state.offs, state.backs]).toEqual([false, 1, 1]);
  });

  it('off: a try the engine did not answer in time is a try with no answer: it stays off and the next waits longer', async () => {
    const { state, reader, reads } = await refusedThrice();
    state.now += 10_000;
    reader.onClip(clip);
    reads[3]!.refuse(Object.assign(new Error('the clip was not read in time'), { late: true }));
    await settle();
    expect([reader.off, state.backs, reader.counts.retries]).toEqual([true, 0, 1]);
    state.now += 19_999;
    reader.onClip(clip);
    expect(reads).toHaveLength(4);
    state.now += 1;
    reader.onClip(clip);
    expect(reads).toHaveLength(5);
  });

  it('off: with no answer being read no new clip is tried, and a reader that was closed tells nothing more', async () => {
    const { state, reader, reads } = await refusedThrice();
    state.now += 60_000;
    state.armed = false;
    reader.onClip(clip);
    expect(reads).toHaveLength(3);
    state.armed = true;
    reader.onClip(clip);
    expect(reads).toHaveLength(4);
    reader.close();
    reads[3]!.say('');
    await settle();
    expect(state.backs).toBe(0);
    reader.onClip(clip);
    reader.tick();
    expect(reads).toHaveLength(4);
  });

  // With headphones in a quiet room no sound is left of the answer, so no clip comes: the engine came back and
  // the bar went on saying that the word cannot be heard.
  it('off, and no clip comes: time alone tries the engine with the clip it refused last, and its answer puts the reader back on', async () => {
    const { state, reader, reads } = await refusedThrice();
    const unread = state.unread;
    // Not before the pause is over, however often time is told.
    state.now += 9_999;
    reader.tick();
    reader.tick();
    expect(reads).toHaveLength(3);
    state.now += 1;
    reader.tick();
    expect(reads).toHaveLength(4);
    // The clip the engine refused last, as it was sent then (the first way it is cut down).
    expect(reads[3]!.clip).toEqual(reads[2]!.clip);
    // One at a time: time told again while it is with the engine asks nothing more, and a new clip is let go.
    reader.tick();
    reader.onClip(clip);
    expect(reads).toHaveLength(4);
    await refuse(reads[3]!);
    // Refused: the next waits twice as long, and nobody is told of a sound not read (there was no new sound).
    expect([reader.off, state.unread]).toEqual([true, unread]);
    state.now += 19_999;
    reader.tick();
    expect(reads).toHaveLength(4);
    state.now += 1;
    reader.tick();
    expect(reads).toHaveLength(5);
    reads[4]!.say('');
    await settle();
    // It answered: on again, told once, with one reading (the clip is not read the second way).
    expect([reader.off, state.backs, reads.length]).toEqual([false, 1, 5]);
    reader.tick();
    expect(reads).toHaveLength(5);
    expect([reader.counts.read, reader.counts.asked, reader.counts.retries, reader.counts.failed]).toEqual([3, 5, 2, 4]);
  });

  it('off: the clip sent again asks the engine only. A stop phrase it reads in it stops nothing, whichever answer is being read', async () => {
    const { state, reader, reads } = await refusedThrice();
    state.now += 10_000;
    reader.tick();
    reads[3]!.say('Stop.');
    await settle();
    expect([reader.off, state.backs, state.stops, reader.counts.stops]).toEqual([false, 1, 0, 0]);
    // The same under another answer, where a try is due at once, and with no answer being read at all.
    const next = await refusedThrice();
    next.state.answer = 2;
    next.state.armed = false;
    next.reader.tick();
    expect(next.reads).toHaveLength(4);
    next.state.armed = true;
    next.reads[3]!.say('Stop.');
    await settle();
    expect([next.reader.off, next.state.backs, next.state.stops]).toEqual([false, 1, 0]);
  });

  it('on: time told asks the engine nothing', async () => {
    const { reader, reads, state } = setup();
    state.now += 3_600_000;
    reader.tick();
    reader.onClip(clip);
    await refuse(reads[0]!);
    reader.tick();
    expect(reads).toHaveLength(1);
  });

  it('an engine that only ran out of time is asked again: a model still loading answers the next clip', async () => {
    const { state, reader, reads } = setup();
    for (let i = 0; i < 5; i++) {
      state.now += 5000;
      reader.onClip(clip);
      reads.at(-1)!.refuse(Object.assign(new Error('the clip was not read in time'), { late: true }));
      await settle();
    }
    expect(reader.off).toBe(false);
    expect(state.offs).toBe(0);
    expect(reader.counts.failed).toBe(5);
    state.now += 5000;
    reader.onClip(clip);
    reads.at(-1)!.say('Stop.');
    await settle();
    expect(state.stops).toBe(1);
  });

  it('the second cut refused or out of time after the first was read: the engine did answer this clip, so it is no refusal in a row', async () => {
    const { state, reader, reads } = setup();
    for (let i = 0; i < 4; i++) {
      state.now += 5000;
      reader.onClip(clip);
      reads.at(-1)!.say('');
      await settle();
      reads.at(-1)!.refuse(new Error('no engine of your own'));
      await settle();
    }
    expect(reads).toHaveLength(8);
    expect([reader.off, state.offs, reader.counts.failed]).toEqual([false, 0, 4]);
  });

  it('closed, or another answer begun, while the first cut was with the engine and read as other words: the second is not read', async () => {
    const closed = setup();
    closed.reader.onClip(clip);
    closed.reader.close();
    closed.reads[0]!.say('The session.');
    await settle();
    expect(closed.reads).toHaveLength(1);
    const next = setup();
    next.reader.onClip(clip);
    next.state.answer = 2;
    next.reads[0]!.say('The session.');
    await settle();
    expect(next.reads).toHaveLength(1);
    expect(next.state.stops).toBe(0);
  });

  it('closed: nothing more is read or stopped', async () => {
    const { state, reader, reads } = setup();
    reader.onClip(clip);
    reader.onClip(clip);
    reader.close();
    reads[0]!.say('Stop.');
    await settle();
    reader.onClip(clip);
    expect(state.stops).toBe(0);
    expect(reads).toHaveLength(1);
  });
});

describe('a clip cut down to its sound', () => {
  const level = (x: Float32Array, from: number, to: number) => Math.sqrt(x.subarray(from, to).reduce((a, v) => a + v * v, 0) / (to - from));
  /** 300 ms of what the subtraction left (0.008), a soft start of 60 ms (0.02), 240 ms of a word (0.1), 200 ms left again. */
  const cut = () => {
    const clip = new Float32Array(RATE * 0.8);
    for (let i = 0; i < clip.length; i++) {
      const t = i / RATE;
      clip[i] = (i % 2 ? 1 : -1) * (t < 0.3 ? 0.008 : t < 0.36 ? 0.02 : t < 0.6 ? 0.1 : 0.008);
    }
    return clip;
  };
  const SILENCE = RATE * 0.3;

  it('silence on both sides, and of the half second around the word only what the view keeps', () => {
    for (const view of SOUND_VIEWS) {
      const out = soundOnly(cut(), view);
      expect(level(out, 0, SILENCE)).toBe(0);
      expect(level(out, out.length - SILENCE, out.length)).toBe(0);
      // The sound and what is kept around it: far shorter than the clip, and the word is in it at its level.
      expect(out.length - 2 * SILENCE).toBeLessThan(RATE * 0.62);
      expect(Math.max(...out)).toBeCloseTo(0.1, 5);
    }
  });

  it('the wide cut keeps a soft start the narrow one leaves out', () => {
    const [wide, narrow] = SOUND_VIEWS.map((view) => soundOnly(cut(), view));
    // Wide: blocks from a sixth of the loudest count (the 0.02 start does), 150 ms kept around them.
    expect(wide!.length - 2 * SILENCE).toBe(RATE * (0.3 + 0.3));
    // Narrow: only blocks from a third of the loudest, 60 ms around them (the soft start falls inside that).
    expect(narrow!.length - 2 * SILENCE).toBe(RATE * (0.24 + 0.12));
  });

  it('both ends fade in over one block: no click at the cut', () => {
    const out = soundOnly(cut(), SOUND_VIEWS[1]!);
    expect(Math.abs(out[SILENCE]!)).toBe(0);
    expect(Math.abs(out[SILENCE + 1]!)).toBeLessThan(0.001);
    expect(Math.abs(out[out.length - SILENCE - 1]!)).toBe(0);
  });

  it('a clip shorter than one block is left as it is, and a clip that is one sound from end to end keeps all of it', () => {
    const tiny = new Float32Array(100).fill(0.1);
    expect(soundOnly(tiny, SOUND_VIEWS[0]!)).toBe(tiny);
    const whole = new Float32Array(RATE / 2).fill(0.1);
    expect(soundOnly(whole, SOUND_VIEWS[0]!).length).toBe(whole.length + 2 * SILENCE);
  });
});

describe('the clip as the transcribe route takes it', () => {
  it('is a 16-bit mono WAV at 16 kHz', async () => {
    const wav = clipToWav(Float32Array.from([0, 0.5, -0.5, 1, -1]));
    const bytes = new DataView(await wav.arrayBuffer());
    const text = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map((i) => bytes.getUint8(at + i)));
    expect(wav.size).toBe(44 + 10);
    expect([text(0), text(8), text(12), text(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(bytes.getUint32(4, true)).toBe(36 + 10);
    // PCM, one channel, 16 000 samples a second of two bytes each.
    expect([bytes.getUint16(20, true), bytes.getUint16(22, true), bytes.getUint32(24, true), bytes.getUint32(28, true), bytes.getUint16(32, true), bytes.getUint16(34, true)]).toEqual([1, 1, 16000, 32000, 2, 16]);
    expect(bytes.getUint32(40, true)).toBe(10);
    expect([0, 1, 2, 3, 4].map((i) => bytes.getInt16(44 + i * 2, true))).toEqual([0, 16384, -16384, 32767, -32768]);
  });
});

describe('the tap on the audio thread (stop-word.worklet.ts)', () => {
  type Tap = { port: { onmessage: ((event: { data: unknown }) => void) | null }; process(inputs: Float32Array[][]): boolean };
  // (The module registers its processor once, when it is first loaded.)
  let made: (new () => Tap) | null = null;
  const load = async (): Promise<new () => Tap> => {
    if (made) return made;
    const scope = globalThis as unknown as Record<string, unknown>;
    scope.AudioWorkletProcessor = class { port = { onmessage: null }; };
    scope.registerProcessor = (name: string, processor: new () => Tap) => { expect(name).toBe('stop-word-tap'); made = processor; };
    try {
      await import('../../../web/src/voice/stop-word.worklet.js');
    } finally {
      delete scope.AudioWorkletProcessor;
      delete scope.registerProcessor;
    }
    return made!;
  };
  const frame = (value: number) => [new Float32Array(128).fill(value)];

  it('hands both inputs on in step, 2048 frames at a time, an input with nothing connected as silence, and ends on stop', async () => {
    const Processor = await load();
    const tap = new Processor();
    const sent: { mic: Float32Array; played: Float32Array }[] = [];
    let closed = 0;
    // Before the worker's end of the line arrives, chunks go nowhere and nothing breaks.
    for (let i = 0; i < 16; i++) expect(tap.process([frame(0.5), frame(0.25)])).toBe(true);
    expect(sent).toHaveLength(0);
    tap.port.onmessage!({ data: { port: { postMessage: (chunk: { mic: Float32Array; played: Float32Array }) => { sent.push(chunk); }, close: () => { closed++; } } } });
    for (let i = 0; i < 15; i++) tap.process([frame(i + 1), frame(-(i + 1))]);
    expect(sent).toHaveLength(0);
    // Nothing plays: the second input has no channel.
    expect(tap.process([frame(16), []])).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.mic).toHaveLength(2048);
    expect([sent[0]!.mic[0], sent[0]!.mic[127], sent[0]!.mic[128], sent[0]!.mic[2047]]).toEqual([1, 1, 2, 16]);
    expect([sent[0]!.played[0], sent[0]!.played[128], sent[0]!.played[1919], sent[0]!.played[1920], sent[0]!.played[2047]]).toEqual([-1, -2, -15, 0, 0]);
    // The next chunk is a new one, not the one handed over.
    for (let i = 0; i < 16; i++) tap.process([[], frame(1)]);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.mic).not.toBe(sent[0]!.mic);
    expect([sent[1]!.mic[5], sent[1]!.played[5]]).toEqual([0, 1]);
    tap.port.onmessage!({ data: { stop: true } });
    expect(closed).toBe(1);
    expect(tap.process([frame(1), frame(1)])).toBe(false);
  });

  // The page names a moment on the context's clock; the cutter must hear of it as seconds after the last chunk it was
  // handed, counted in the tap's own frames. A wrong sign, or seconds taken for frames, moves the mark by seconds.
  it('passes the page\'s mark of a sound on in frames of its own stream, and the worker (stop-word.worker.ts) tells the cutter that long after the last chunk', async () => {
    const Processor = await load();
    const scope = globalThis as unknown as Record<string, unknown>;
    const told = vi.spyOn(ClipCutter.prototype, 'answerBegins');
    const worker = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: () => {} };
    scope.self = worker;
    scope.currentTime = 10;
    scope.sampleRate = 48_000;
    try {
      await import('../../../web/src/voice/stop-word.worker.js');
      // The line between the two, as the page hands its ends over.
      const line = { onmessage: null as ((event: { data: unknown }) => void) | null };
      worker.onmessage!({ data: { rate: 48_000, port: line } });
      const tap = new Processor();
      tap.port.onmessage!({ data: { port: { postMessage: (data: unknown) => line.onmessage!({ data }), close: () => {} } } });
      // 640 frames of the next chunk are in hand when the page says a sound starts a quarter second from now.
      for (let i = 0; i < 5; i++) tap.process([frame(0), frame(0)]);
      tap.port.onmessage!({ data: { answerAt: 10.25 } });
      expect(told).toHaveBeenLastCalledWith((640 + 12_000) / 48_000);
      // A moment already past is now, never before the frames in hand.
      tap.port.onmessage!({ data: { answerAt: 9.5 } });
      expect(told).toHaveBeenLastCalledWith(640 / 48_000);
      expect(told).toHaveBeenCalledTimes(2);
      // The chunk the mark lies after goes over the same line, after the mark.
      for (let i = 0; i < 11; i++) tap.process([frame(0), frame(0)]);
      expect(told).toHaveBeenCalledTimes(2);
    } finally {
      told.mockRestore();
      delete scope.self;
      delete scope.currentTime;
      delete scope.sampleRate;
    }
  });
});

// The hook cannot be run in a unit test (the mic, the audio context, the socket), so its side is held the way
// this repository holds the hook elsewhere: the lines that decide, as they are.
describe('the hook (useVoiceConversation.ts)', () => {
  const hook = readFileSync('web/src/hooks/useVoiceConversation.ts', 'utf8');
  const body = hook.slice(hook.indexOf('const listenForStop = ('), hook.indexOf('const closeMic = ('));

  it('listens only with the experiment on, through a mic the browser cancels, with a voice read through the page', () => {
    expect(body).toContain("if (!ctx || !speaker || !mic.echoCancelled || !experimentalOn('voice_stop_word')) return;");
    // The device's own voice is not in what the page plays: no listener (the bar says the word is not heard, below).
    expect(body).toContain('if (!speaker.throughPage) return;');
    expect(body.indexOf('if (!speaker.throughPage) return;')).toBeLessThan(body.indexOf('openUnprocessed'));
    // Nothing of the feature before that line: no second stream, no worker, no module of it.
    const before = body.slice(0, body.indexOf("experimentalOn('voice_stop_word')"));
    expect(before).not.toMatch(/openUnprocessed|import\(|StopWordListener/);
    // The one other read loads the phrase list for `onlyAsksToStop`, behind the experiment too.
    expect(hook).toContain("experimentalOn('voice_stop_word') ? import('../voice/stop-word').then((m) => m.isStopPhrase, () => null) : Promise.resolve(null);");
    expect(hook.match(/experimentalOn\('voice_stop_word'\)/g)).toHaveLength(2);
    expect(hook.match(/import\('\.\.\/voice\/stop-word[^']*'\)/g)).toHaveLength(2);
  });

  it('judges the words of a take over the answer before they become a message, on every way a take is heard', () => {
    expect(hook).toContain('const onlyAsksToStop = async (take: number, text: string, cut = false): Promise<boolean> => overAnswerRef.current.take === take && !!text.trim() && !!(await stopPhrase(cut))?.(text);');
    const effect = hook.slice(hook.indexOf("case 'finish-take': {"), hook.indexOf("case 'send': {"));
    // Heard ahead, heard whole: both ask the judge, no words reach the machine beside these, and a take with no voice
    // in it is asked for a stop before it is taken for a noise. (A take heard
    // again from its line over the composer is never sent on its own, so nothing judges it.)
    expect(effect.match(/(= |await )heardAs\(/g)).toHaveLength(2);
    expect(effect.match(/await onlyAsksToStop\(/g)).toHaveLength(2);
    // The third: a take with no voice in it (a low, short "stop" has as little as a knock) is let go only when its words are not the stop.
    expect(effect).toContain('const saysStop = !!soon && await onlyAsksToStop(take, soon.text, true);\n            if (clip && noVoice && !saysStop) {');
    expect(effect).toContain('const stop = await onlyAsksToStop(take, text, !!cutBy || saysStop);');
    expect(effect.match(/type: 'transcribed', take, text[ ,]/g)).toHaveLength(2);
    expect(effect).toContain("dispatch({ type: 'transcribed', take, text, stop: true });");
    expect(effect.indexOf('if (stop) {')).toBeLessThan(effect.indexOf("dispatch({ type: 'transcribed', take, text });"));
  });

  it('a take over the answer is the sound that opened it only while its speech begins at once, and no longer once voice mode closed', () => {
    expect(hook).toContain("else if (event.type === 'speech-start' && step.state.heard && !current.heard && overAnswerRef.current.take === step.state.take && performance.now() - overAnswerRef.current.at > OVER_ANSWER_MS) overAnswerRef.current = { take: 0, at: 0, between: false };");
    expect(hook).toContain('bySoundRef.current = 0;\n    overAnswerRef.current = { take: 0, at: 0, between: false };');
  });

  it('after the stop word, the line of where the reading stopped goes with the next thing they say', () => {
    // The word was what the person had to say, whether it cut the reading or let go of an answer its own sound held.
    expect(hook).toContain("if (event.type === 'stop-word' && (current.phase === 'speaking' || current.hold)) { stoppedTakeRef.current = -1; stopCutAtRef.current = performance.now(); }");
    expect(hook).toContain("if (event.type === 'speech-start' && step.state.heard && step.state.take !== stoppedTakeRef.current && performance.now() - stopCutAtRef.current > STOP_WORD_TAIL_MS) setStoppedReading(null);");
    expect(hook).toContain('else if (stoppedTakeRef.current === -1) setStoppedReading(null);');
  });

  it('loads the listener only there, and nowhere by a static import: with the experiment off none of it is fetched', () => {
    expect(hook.match(/stop-word-listener/g)).toHaveLength(2); // the import below and a comment that names the file
    expect(body).toContain("const { StopWordListener } = await import('../voice/stop-word-listener');");
    expect(hook).not.toMatch(/^import .*stop-word-listener/m);
    expect(hook).not.toMatch(/^import .*(?:stop-word\.worker|stop-word\.worklet|echo-subtract|echo-delay|echo-before)/m);
  });

  it('is asked for wherever a microphone is handed to the conversation, after it was', () => {
    const calls = [...hook.matchAll(/^(\s*)listenForStop\(mic, gen\);$/gm)];
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(hook.slice(0, call.index).trimEnd().endsWith('micRef.current = mic;')).toBe(true);
  });

  it('the word cuts the answer through the machine alone, and is under an answer only where the machine has one to cut', () => {
    expect(body).toContain("onStop: () => dispatch({ type: 'stop-word' }),");
    expect(body).toContain("if (s.phase === 'speaking') return speakerRef.current?.outputLevel() !== null;");
    expect(body).toContain('return answerUnderWay(s);');
    // A listener that ended itself (its worker failed): the second stream goes off again; else it ends with the mic.
    const ended = body.slice(body.indexOf('onOff: () => {'), body.indexOf('onReads:'));
    expect(ended).toContain('mic.closeUnprocessed();');
    expect(body).toContain('if (listener) { mic.closesWith(listener); if (current()) stopListenerRef.current = listener; }');
    // The listener is told where the speaker starts to sound after standing still, not at each later piece of the same run (echo-delay.ts ANSWER_WAIT).
    expect(hook).toContain('if (genRef.current === gen && begins) stopListenerRef.current?.answerBegins(ctx.currentTime + inSeconds);');
    expect(hook).not.toContain('toldAnswerRef');
    // No listener came of it (a browser that cannot run one, a module that did not load): the second stream is not left open.
    expect(body).toContain('else { mic.closeUnprocessed(); hears(false); }');
    expect(body).toMatch(/\.catch\(\(err\) => \{\s*mic\.closeUnprocessed\(\);/);
  });

  it('one answer is everything read with an answer under way all the while: its pieces are one, and a message sent, a replay or a turn the session starts begins another', () => {
    expect(hook).toContain('if (beginsAnswer(current, event, step.state)) newAnswer();');
    const send = hook.slice(hook.indexOf("case 'send': {"));
    expect(send.indexOf('newAnswer();')).toBeGreaterThan(0);
    expect(send.indexOf('newAnswer();')).toBeLessThan(send.indexOf('return;'));
    // A turn the session starts itself may begin while the answer before is still read: no gap says so, the answer reader does.
    expect(hook).toContain('() => { speakerRef.current?.forget(); newAnswer(); }');
    expect(hook.match(/answerSeqRef\.current\+\+/g)).toHaveLength(1);
    expect(body).toContain('answer: () => answerSeqRef.current,');
  });

  it('a sound that was not read is told for a few seconds, and no longer once another answer begins or the microphone closes', () => {
    expect(body).toContain('setUnheard(true);');
    expect(body).toContain('unheardTimerRef.current = setTimeout(() => setUnheard(false), UNHEARD_SHOWN_MS);');
    const fresh = hook.slice(hook.indexOf('const newAnswer = () => {'), hook.indexOf('const duckRef'));
    expect(fresh).toContain('setUnheard(false);');
    const closing = hook.slice(hook.indexOf('const closeMic = () => {'));
    expect(closing.slice(0, closing.indexOf('};'))).toContain('setUnheard(false);');
    // The bar says it only over an answer that sounds, in its status word.
    const bar = readFileSync('web/src/components/sessions/VoiceConversationBar.tsx', 'utf8');
    expect(bar).toContain("const unheard = voice.unheard && phase === 'speaking' && !gettingReady;");
    expect(bar).toContain("const UNHEARD = { title: 'Did not catch that', hint: 'Tap to interrupt' };");
  });

  it('a stop word that cannot be heard is told for as long as that is so, across answers, by every way it comes about', () => {
    // The listener tells through one line, only while it is still the conversation's microphone.
    const hears = body.slice(body.indexOf('const hears = (word: boolean) => {'));
    expect(hears.slice(0, hears.indexOf('};'))).toContain('if (!current()) return;\n      stopOffRef.current.listener(!word);\n      setStopWordOff(stopOffRef.current.off);');
    // The engine refuses the clips, or reads them again.
    expect(body).toContain('onReads: hears,');
    // The listener ended itself, or none came up: no unprocessed stream, a browser that cannot run one, a module that did not load.
    const ended = body.slice(body.indexOf('onOff: () => {'), body.indexOf('onReads:'));
    expect(ended).toContain('hears(false);');
    expect(body).toContain('if (!unprocessed || !current()) { hears(false); return; }');
    expect(body).toContain('else { mic.closeUnprocessed(); hears(false); }');
    expect(body).toMatch(/\.catch\(\(err\) => \{\s*mic\.closeUnprocessed\(\);\s*hears\(false\);/);
    // The device's own voice reads the answer (the server's failed, or there is none): told from the mic's samples,
    // only beside a microphone the stop word is asked for.
    expect(body).toContain('stopMicRef.current = mic;');
    expect(body.indexOf('stopMicRef.current = mic;')).toBeLessThan(body.indexOf('if (!speaker.throughPage) return;'));
    expect(hook).toContain("if (s.phase === 'speaking' && stopMicRef.current === mic) {\n          stopOffRef.current.voice(echo);\n          setStopWordOff(stopOffRef.current.off);");
    // No timer takes it away, and another answer does not: the reader tries the engine again by itself and tells.
    const fresh = hook.slice(hook.indexOf('const newAnswer = () => {'), hook.indexOf('const duckRef'));
    expect(fresh).not.toMatch(/setStopWordOff|stopOffRef/);
    // The next microphone has a listener of its own, which asks the engine afresh; so does the next conversation.
    const closing = hook.slice(hook.indexOf('const closeMic = () => {'));
    expect(closing.slice(0, closing.indexOf('};'))).toContain('stopMicRef.current = null;\n    stopOffRef.current.clear();\n    setStopWordOff(false);');
    expect(hook.match(/stopOffRef\.current\.clear\(\);\n    setStopWordOff\(false\);/g)).toHaveLength(2);
    // The bar says it only over an answer that sounds, in its status word, before the word for one sound not read.
    const bar = readFileSync('web/src/components/sessions/VoiceConversationBar.tsx', 'utf8');
    expect(bar).toContain("const stopWordOff = voice.stopWordOff && phase === 'speaking' && !gettingReady;");
    expect(bar).toContain("const STOP_WORD_OFF = { title: 'Tap to stop', hint: 'Can\\'t hear \"stop\": tap, or say a whole sentence, to interrupt' };");
    expect(bar.indexOf('stopWordOff ? {')).toBeLessThan(bar.indexOf('unheard ? {'));
  });
});

// What the hook keeps of it (stop-word-off.ts), as it behaves.
describe('whether the stop word can be heard now', () => {
  it('is off while the listener says so or the device\'s own voice reads, each for itself', () => {
    const now = new StopWordOff();
    expect(now.off).toBe(false);
    // The engine refuses, then reads again.
    now.listener(true);
    expect(now.off).toBe(true);
    now.listener(false);
    expect(now.off).toBe(false);
    // The device's voice reads (no level to measure), is silent between two pieces, and reads on: off all the while.
    now.voice(null);
    expect(now.off).toBe(true);
    now.voice(0);
    expect(now.off).toBe(true);
    // The engine reading a clip again does not make a word under the device's voice heard.
    now.listener(true);
    now.listener(false);
    expect(now.off).toBe(true);
    // The page plays the answer again (a voice of the server for this language): heard again.
    now.voice(0.2);
    expect(now.off).toBe(false);
    // And the other way round: the page's voice does not make a refusing engine read.
    now.listener(true);
    now.voice(0.2);
    expect(now.off).toBe(true);
  });

  it('starts afresh with the next microphone', () => {
    const now = new StopWordOff();
    now.listener(true);
    now.voice(null);
    now.clear();
    expect(now.off).toBe(false);
  });
});

// With the machine as it is and the reader as it is: the hook's rule for which answer a word was said over.
describe('words that come back late', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  /** The hook's own line: the machine says when another answer begins. (The hook also counts one when the answer reader says the session started a turn: no machine event tells that.) */
  const conversation = () => {
    const at = { state: openVoice().state, answer: 0, stops: 0 };
    const send = (event: VoiceEvent) => {
      const step = reduceVoice(at.state, event);
      if (beginsAnswer(at.state, event, step.state)) at.answer++;
      at.state = step.state;
    };
    const reads: { say: (text: string) => void }[] = [];
    const reader = new StopWordReader({
      armed: () => answerUnderWay(at.state),
      answer: () => at.answer,
      read: () => new Promise<ClipWords>((say) => { reads.push({ say: (text) => say({ text }) }); }),
      onStop: () => { at.stops++; send({ type: 'stop-word' }); },
    });
    for (const event of [{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'What is on today?' }, { type: 'reply', spoken: 'Two meetings and a review.' }] as VoiceEvent[]) send(event);
    return { at, send, reader, reads };
  };

  it('stop the answer they were said over, however late', async () => {
    const { at, reader, reads } = conversation();
    expect(at.state.phase).toBe('speaking');
    reader.onClip(new Float32Array(8000));
    reads[0]!.say('Stop.');
    await settle();
    expect([at.stops, at.state.phase]).toEqual([1, 'listening']);
  });

  it('never stop an answer that waited for this one to end and is read right behind it', async () => {
    const { at, send, reader, reads } = conversation();
    reader.onClip(new Float32Array(8000));
    send({ type: 'reply', spoken: 'And one more thing.' });
    expect(at.state.pending).toBe('And one more thing.');
    send({ type: 'speech-done' });
    expect(at.state.phase).toBe('speaking');
    reads[0]!.say('Stop.');
    await settle();
    expect([at.stops, at.state.phase]).toEqual([0, 'speaking']);
  });

  it('never stop a replay asked for between two pieces of the answer', async () => {
    const at = { state: openVoice().state, answer: 0, stops: 0 };
    const send = (event: VoiceEvent) => { const step = reduceVoice(at.state, event); if (beginsAnswer(at.state, event, step.state)) at.answer++; at.state = step.state; };
    const reads: { say: (text: string) => void }[] = [];
    const reader = new StopWordReader({ armed: () => answerUnderWay(at.state), answer: () => at.answer, read: () => new Promise<ClipWords>((say) => { reads.push({ say: (text) => say({ text }) }); }), onStop: () => { at.stops++; send({ type: 'stop-word' }); } });
    for (const event of [{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'What is on today?' }, { type: 'piece', spoken: 'Two meetings.' }] as VoiceEvent[]) send(event);
    expect(at.state.phase).toBe('speaking');
    reader.onClip(new Float32Array(8000));
    send({ type: 'speech-done' });
    expect([at.state.phase, answerUnderWay(at.state)]).toEqual(['waiting', true]);
    const before = at.answer;
    send({ type: 'replay', spoken: 'Two meetings.' });
    expect([at.state.phase, at.answer]).toEqual(['speaking', before + 1]);
    reads[0]!.say('Stop.');
    await settle();
    expect(at.stops).toBe(0);
  });

  it('never stop the answer to a message sent meanwhile, whose first piece is read right behind the end of the answer before', async () => {
    const at = { state: openVoice().state, answer: 0, stops: 0 };
    // As the hook counts: where the machine says another answer begins, and on a message sent.
    const send = (event: VoiceEvent) => { const step = reduceVoice(at.state, event); if (beginsAnswer(at.state, event, step.state) || step.effects.some((e) => e.type === 'send')) at.answer++; at.state = step.state; };
    const reads: { say: (text: string) => void }[] = [];
    const reader = new StopWordReader({ armed: () => answerUnderWay(at.state), answer: () => at.answer, read: () => new Promise<ClipWords>((say) => { reads.push({ say: (text) => say({ text }) }); }), onStop: () => { at.stops++; send({ type: 'stop-word' }); } });
    for (const event of [{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'First question?' }, { type: 'piece', spoken: 'A one.' }, { type: 'speech-done' }, { type: 'tap' }, { type: 'speech-start' }, { type: 'end-of-speech' }] as VoiceEvent[]) send(event);
    send({ type: 'transcribed', take: at.state.take, text: 'Second question?' });
    // The first answer goes on, and a "Stop." is said over it; its turn ends, and the second answer's first piece joins the reading.
    send({ type: 'piece', spoken: 'A two.' });
    reader.onClip(new Float32Array(8000));
    send({ type: 'reply', spoken: null, streamed: true, continues: true });
    send({ type: 'piece', spoken: 'B one.' });
    expect(at.state.phase).toBe('speaking');
    reads[0]!.say('Stop.');
    await settle();
    expect([at.stops, at.state.phase]).toEqual([0, 'speaking']);
  });

  it('still stop the answer they were said over when its next piece is being read by then', async () => {
    const at = { state: openVoice().state, answer: 0, stops: 0 };
    const send = (event: VoiceEvent) => { const step = reduceVoice(at.state, event); if (beginsAnswer(at.state, event, step.state)) at.answer++; at.state = step.state; };
    const reads: { say: (text: string) => void }[] = [];
    const reader = new StopWordReader({ armed: () => answerUnderWay(at.state), answer: () => at.answer, read: () => new Promise<ClipWords>((say) => { reads.push({ say: (text) => say({ text }) }); }), onStop: () => { at.stops++; send({ type: 'stop-word' }); } });
    for (const event of [{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'What is on today?' }, { type: 'piece', spoken: 'Two meetings.' }] as VoiceEvent[]) send(event);
    reader.onClip(new Float32Array(8000));
    send({ type: 'speech-done' });
    send({ type: 'piece', spoken: 'And a review.' });
    expect(at.state.phase).toBe('speaking');
    reads[0]!.say('Stop.');
    await settle();
    expect(at.stops).toBe(1);
  });

  it.each(['a replay', 'a turn the session started', 'an answer read whole at its end'] as const)('never stop %s that began after the answer was over', async (next) => {
    const { at, send, reader, reads } = conversation();
    reader.onClip(new Float32Array(8000));
    send({ type: 'speech-done' });
    expect(answerUnderWay(at.state)).toBe(false);
    if (next === 'a replay') send({ type: 'replay', spoken: 'Two meetings and a review.' });
    else if (next === 'a turn the session started') send({ type: 'piece', spoken: 'One more thing.' });
    else send({ type: 'reply', spoken: 'One more thing.' });
    expect(at.state.phase).toBe('speaking');
    reads[0]!.say('Stop.');
    await settle();
    expect([at.stops, at.state.phase]).toEqual([0, 'speaking']);
  });
});

// 2026-12-22 review: the first version sent its clips to /api/stt/draft, which runs whatever engine is
// configured, a hosted one included: a bill for every cough. The v1 route refuses a hosted engine (tests/web/routes/stt-v1-draft.test.ts).
describe('the clips go to the user\'s own engine only', () => {
  it('the listener reads a clip through ownEngineTranscribe and no other transcribe call, and that one posts to the route that refuses a hosted engine', () => {
    const listener = readFileSync('web/src/voice/stop-word-listener.ts', 'utf8');
    expect(listener).toContain("import { ownEngineTranscribe, SttDraftError } from '@/api/stt';");
    expect(listener.match(/from '@\/api\//g)).toHaveLength(1);
    expect(listener).not.toMatch(/\bfetch\(|draftTranscribe|transcribeAudio/);
    const api = readFileSync('web/src/api/stt.ts', 'utf8');
    const own = api.slice(api.indexOf('export async function ownEngineTranscribe('));
    const body = own.slice(0, own.indexOf('\n}\n'));
    expect(body).toContain("sttFetch('/api/v1/stt/draft', {");
    expect(body.match(/\/api\//g)).toHaveLength(1);
    // Without the vocabulary as context: with it the engine writes nothing for one short word (tests/core/stt-no-context.test.ts).
    // And in the language set for dictation, or the one the reader names for a second read (stop-word-reread.test.ts):
    // that one is forced, since a language named alone is a hint the Linux engine leaves to the model.
    expect(body).toContain('body: JSON.stringify({ audio: audioBase64, format, configuredLanguage: true, noContext: true, ...(language ? { language, forceLanguage: true } : {}) }),');
  });
});

describe('the switch', () => {
  it('is off by default, and "Every experiment on" does not turn it on', () => {
    const feature = EXPERIMENTAL_FEATURES.find((f) => f.id === 'voice_stop_word')!;
    expect(feature.default).toBe(false);
    expect(experimentalEnabled({}, 'voice_stop_word')).toBe(false);
    expect(experimentalEnabled({ every_experiment: true }, 'voice_stop_word')).toBe(false);
    expect(experimentalEnabled({ voice_stop_word: true }, 'voice_stop_word')).toBe(true);
  });
});
