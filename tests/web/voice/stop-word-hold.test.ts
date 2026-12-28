/**
 * The stop word while the answer is held (web/src/voice/stop-word-reader.ts `onClip`).
 *
 * A sound over the answer holds it: the voice stops, and the take that follows says whether it goes
 * on. Once that take hears speech the person is saying a sentence, which the take itself judges. The
 * reader used to send every short sound of that sentence to the engine (in ten minutes of real use,
 * 93 of 202 reads, about 15 a hold), the same engine that was hearing the sentence, and the sentence
 * waited for it.
 *
 * The class this guards: once the held take heard speech the engine is asked for no clip of that hold
 * but its first, and that never takes a read from a lone word said before any speech was heard (a
 * cough held the answer, then a short "Stop."), from another hold, from the answer when it sounds
 * again, or from another answer.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { answerUnderWay, beginsAnswer, openVoice, reduceVoice, type VoiceEffect, type VoiceEvent } from '../../../web/src/voice/conversation-machine.js';
import { SUBTRACT_RATE } from '../../../web/src/voice/echo-subtract.js';
import { StopWordReader, type ClipWords } from '../../../web/src/voice/stop-word-reader.js';

const clip = new Float32Array(SUBTRACT_RATE / 2);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A reader told by hand which answer sounds, which hold holds it and whether its take heard speech, over an engine answered by hand. */
const setup = () => {
  const state = { armed: true, now: 0, stops: 0, unread: 0, backs: 0, answer: 1, hold: null as number | null, speech: false };
  const reads: { language: string | undefined; say: (text: string, language?: string) => void; refuse: (err: unknown) => void }[] = [];
  const reader = new StopWordReader({
    armed: () => state.armed,
    read: (_clip, language) => new Promise<ClipWords>((say, refuse) => {
      reads.push({ language, say: (text, said) => say({ text, ...(said ? { language: said } : {}) }), refuse });
    }),
    answer: () => state.answer,
    hold: () => (state.hold === null ? null : { id: state.hold, speech: state.speech }),
    onStop: () => { state.stops++; },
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
  /** Both cuts of a clip come back as words that are no stop phrase, in English. */
  const noStop = async () => { await say('So what I meant', 'English'); await say('So what I meant', 'English'); };
  /** A sound holds the answer; the take that holds it has heard no speech yet. */
  const held = (id: number) => { state.hold = id; state.speech = false; };
  return { state, reader, reads, say, noStop, held };
};

describe('clips cut while the answer is held', () => {
  it('the first is read, and a stop phrase in it stops the answer', async () => {
    const { state, reader, reads, say, held } = setup();
    held(7);
    reader.onClip(clip);
    expect(reads).toHaveLength(1);
    await say('Stop.', 'English');
    expect(state.stops).toBe(1);
    expect(reader.counts).toMatchObject({ clips: 1, read: 1, asked: 1, stops: 1, heldSkipped: 0 });
  });

  it('a noise held the answer and its clip was read; a lone "Stop." after it, before the take heard any speech, is read and stops the answer', async () => {
    // A cough of 400 ms holds the answer. The word after it is too short for the take to hear as speech,
    // so nothing else would stop the answer: it would go on once the take turned out quiet.
    const { state, reader, reads, say, noStop, held } = setup();
    held(7);
    reader.onClip(clip);
    await noStop();
    reader.onClip(clip);
    expect(reads).toHaveLength(3);
    await say('Stop.', 'English');
    expect(state.stops).toBe(1);
    expect(reader.counts).toMatchObject({ clips: 2, read: 2, stops: 1, heldSkipped: 0 });
  });

  it('once the take heard speech, the later clips of that hold are not sent to the engine, while the first is read or after', async () => {
    const { state, reader, reads, noStop, held } = setup();
    held(7);
    reader.onClip(clip);
    // The person talks on while the first is still with the engine: none of it waits to be read.
    state.speech = true;
    reader.onClip(clip);
    reader.onClip(clip);
    await noStop();
    expect(reads).toHaveLength(2);
    for (let n = 0; n < 12; n++) reader.onClip(clip);
    await settle();
    expect(reads).toHaveLength(2);
    expect([state.stops, state.unread]).toEqual([0, 0]);
    expect(reader.counts).toMatchObject({ clips: 15, read: 1, asked: 2, letGo: 0, heldSkipped: 14 });
  });

  it('speech heard before any clip of the hold came: the first clip is still read, and only that one', async () => {
    const { state, reader, reads, say, held } = setup();
    held(7);
    state.speech = true;
    reader.onClip(clip);
    reader.onClip(clip);
    expect(reads).toHaveLength(1);
    await say('Stop.', 'English');
    expect(state.stops).toBe(1);
    expect(reader.counts).toMatchObject({ clips: 2, read: 1, heldSkipped: 1 });
  });

  it('the first clip gets its second read as English, and no more than that', async () => {
    const { state, reader, reads, say, held } = setup();
    held(7);
    state.speech = true;
    reader.onClip(clip);
    await say('Stadt', 'German');
    expect(reads.map((read) => read.language)).toEqual([undefined, 'en']);
    reader.onClip(clip);
    await say('Stop.', 'English');
    expect(state.stops).toBe(1);
    expect(reader.counts).toMatchObject({ read: 1, asked: 2, reread: 1, rereadStops: 1, heldSkipped: 1 });
  });

  it('once the answer sounds again its clips are read as before, and a new hold starts afresh', async () => {
    const { state, reader, reads, noStop, say, held } = setup();
    held(7);
    state.speech = true;
    reader.onClip(clip);
    await noStop();
    reader.onClip(clip);
    expect(reads).toHaveLength(2);
    // The held take had no words: the answer goes on, and every clip under it is read.
    state.hold = null;
    reader.onClip(clip);
    await noStop();
    reader.onClip(clip);
    await noStop();
    expect(reads).toHaveLength(6);
    // Held again, and the person talks: the first clip of this hold is read, the next is not.
    held(8);
    state.speech = true;
    reader.onClip(clip);
    expect(reads).toHaveLength(7);
    await noStop();
    reader.onClip(clip);
    expect(reads).toHaveLength(8);
    // A hold right behind another, with no clip while the answer sounded between them, is still another hold.
    held(9);
    state.speech = true;
    reader.onClip(clip);
    expect(reads).toHaveLength(9);
    await say('Stop.', 'English');
    expect(state.stops).toBe(1);
    expect(reader.counts).toMatchObject({ clips: 7, read: 5, heldSkipped: 2 });
  });

  it('another answer held is another hold', async () => {
    const { state, reader, reads, noStop, held } = setup();
    held(7);
    state.speech = true;
    reader.onClip(clip);
    await noStop();
    state.answer = 2;
    held(12);
    state.speech = true;
    reader.onClip(clip);
    expect(reads).toHaveLength(3);
  });

  it('a hold\'s first clip that waits behind a clip of the sounding answer is read after it; one the engine refuses is not made up for', async () => {
    const waited = setup();
    waited.reader.onClip(clip);
    waited.held(7);
    waited.state.speech = true;
    waited.reader.onClip(clip);
    waited.reader.onClip(clip);
    expect(waited.reads).toHaveLength(1);
    // The first clip's second cut is left out for the one that waits, which is the hold's first.
    await waited.say('Hm.', 'English');
    expect(waited.reads).toHaveLength(2);
    await waited.say('Stop.', 'English');
    expect(waited.state.stops).toBe(1);
    expect(waited.reader.counts).toMatchObject({ clips: 3, read: 2, heldSkipped: 1 });

    const refused = setup();
    refused.held(7);
    refused.state.speech = true;
    refused.reader.onClip(clip);
    refused.reads[0]!.refuse(new Error('no engine of your own'));
    await settle();
    refused.reader.onClip(clip);
    expect(refused.reads).toHaveLength(1);
    expect(refused.reader.counts).toMatchObject({ failed: 1, heldSkipped: 1 });
    expect(refused.state.unread).toBe(1);
  });

  it('a clip that came while no answer was under way is not the hold\'s first', async () => {
    const { state, reader, reads, held } = setup();
    state.armed = false;
    held(7);
    state.speech = true;
    reader.onClip(clip);
    state.armed = true;
    reader.onClip(clip);
    expect(reads).toHaveLength(1);
    expect(reader.counts).toMatchObject({ clips: 2, read: 1, heldSkipped: 0 });
  });

  it('while the engine is off, a clip of the hold that is not read does not use the hold up, and is not counted as left out', async () => {
    const { state, reader, reads, held } = setup();
    for (let n = 0; n < 3; n++) {
      state.now += 1000;
      reader.onClip(clip);
      reads.at(-1)!.refuse(new Error('no engine of your own'));
      await settle();
    }
    expect([reader.off, reads.length]).toEqual([true, 3]);
    // The answer is held and the person talks. No try of the engine is due: these clips go nowhere.
    held(7);
    state.speech = true;
    reader.onClip(clip);
    reader.onClip(clip);
    expect(reads).toHaveLength(3);
    expect(reader.counts).toMatchObject({ heldSkipped: 0, retries: 0 });
    // A try is due: the clip that comes then is the hold's first read, and "Stop." in it lets the answer go.
    state.now += 10_000;
    reader.onClip(clip);
    expect(reads).toHaveLength(4);
    // While that try is with the engine nothing else is read, by the reader being off, not by the hold.
    reader.onClip(clip);
    expect(reader.counts).toMatchObject({ heldSkipped: 0, retries: 1 });
    reads[3]!.say('Stop.', 'English');
    await settle();
    expect([reader.off, state.backs, state.stops]).toEqual([false, 1, 1]);

    // The same, the try read as other words: the engine is on again, and now the hold has had its clip.
    const other = setup();
    for (let n = 0; n < 3; n++) {
      other.state.now += 1000;
      other.reader.onClip(clip);
      other.reads.at(-1)!.refuse(new Error('no engine of your own'));
      await settle();
    }
    other.held(7);
    other.state.speech = true;
    other.reader.onClip(clip);
    other.state.now += 10_000;
    other.reader.onClip(clip);
    other.reads[3]!.say('Actually', 'English');
    await settle();
    other.reads[4]!.say('Actually', 'English');
    await settle();
    other.reader.onClip(clip);
    expect(other.reads).toHaveLength(5);
    expect(other.reader.counts).toMatchObject({ cameBack: 1, retries: 1, heldSkipped: 1 });
  });
});

describe('with the conversation\'s own states', () => {
  /** The hook's own lines: the machine says when another answer begins, whether one is under way, which take holds it and whether speech began in that take. */
  const conversation = () => {
    const at = { state: openVoice().state, answer: 0, stops: 0, effects: [] as VoiceEffect[] };
    const send = (event: VoiceEvent) => {
      const step = reduceVoice(at.state, event);
      if (beginsAnswer(at.state, event, step.state)) at.answer++;
      at.state = step.state;
      at.effects = step.effects;
    };
    const reads: { say: (text: string) => void }[] = [];
    const reader = new StopWordReader({
      armed: () => answerUnderWay(at.state),
      answer: () => at.answer,
      hold: () => (at.state.hold ? { id: at.state.take, speech: at.state.heard } : null),
      read: () => new Promise<ClipWords>((say) => { reads.push({ say: (text) => say({ text, language: 'English' }) }); }),
      onStop: () => { at.stops++; send({ type: 'stop-word' }); },
    });
    for (const event of [{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'What is on today?' }, { type: 'reply', spoken: 'Two meetings and a review.' }] as VoiceEvent[]) send(event);
    const heard = async (text: string) => { reads.at(-1)!.say(text); await settle(); };
    return { at, send, reader, reads, heard };
  };

  it('the hook names the hold by the take that holds the answer, and says whether speech began in that take', () => {
    const hook = readFileSync('web/src/hooks/useVoiceConversation.ts', 'utf8');
    const body = hook.slice(hook.indexOf('const listenForStop = ('), hook.indexOf('const closeMic = ('));
    expect(body).toContain('hold: () => { const s = stateRef.current; return s?.hold ? { id: s.take, speech: s.heard } : null; },');
  });

  it('a stop phrase in the first clip of a hold lets the held answer go, as it did', async () => {
    const { at, send, reader, reads, heard } = conversation();
    send({ type: 'barge-in' });
    expect([at.state.phase, at.state.hold]).toEqual(['listening', true]);
    reader.onClip(clip);
    await heard('Stop.');
    expect(at.stops).toBe(1);
    // The answer is not resumed: letting go of it is the cut, and the take goes on as it was.
    expect([at.state.phase, at.state.hold]).toEqual(['listening', false]);
    expect(at.effects).toContainEqual({ type: 'stop-speaking' });
    expect(at.effects.some((effect) => effect.type === 'resume-speaking')).toBe(false);
    expect(reads).toHaveLength(1);
  });

  it('a noise holds the answer, then a lone "Stop." the take hears no speech in: the second clip is read and lets the held answer go', async () => {
    const { at, send, reader, reads, heard } = conversation();
    send({ type: 'barge-in' });
    reader.onClip(clip);
    await heard('Hm.');
    await heard('Hm.');
    expect([at.state.hold, at.state.heard]).toEqual([true, false]);
    reader.onClip(clip);
    expect(reads).toHaveLength(3);
    await heard('Stop.');
    expect(at.stops).toBe(1);
    expect([at.state.phase, at.state.hold]).toEqual(['listening', false]);
    expect(at.effects).toContainEqual({ type: 'stop-speaking' });
    expect(reader.counts).toMatchObject({ clips: 2, read: 2, stops: 1, heldSkipped: 0 });
  });

  it('a talk-over of a sentence: clips are read until the take hears speech, none after; the answer resumed is heard again, and so is the next hold', async () => {
    const { at, send, reader, reads, heard } = conversation();
    send({ type: 'barge-in' });
    reader.onClip(clip);
    await heard('Actually');
    await heard('Actually');
    // The take hears the person begin to speak: the rest of the hold is their sentence.
    send({ type: 'speech-start' });
    expect([at.state.hold, at.state.heard]).toEqual([true, true]);
    for (let n = 0; n < 15; n++) reader.onClip(clip);
    expect(reads).toHaveLength(2);
    expect(reader.counts.heldSkipped).toBe(15);
    // Still none while the take is being transcribed.
    send({ type: 'end-of-speech' });
    expect([at.state.phase, at.state.hold]).toEqual(['transcribing', true]);
    reader.onClip(clip);
    expect(reads).toHaveLength(2);
    // The take held no words after all: the answer goes on, and a clip under it is read.
    send({ type: 'transcribed', take: at.state.take, text: '' });
    expect([at.state.phase, !!at.state.hold]).toEqual(['speaking', false]);
    reader.onClip(clip);
    await heard('Hm.');
    await heard('Hm.');
    expect(reads).toHaveLength(4);
    // Held once more, by another take: its first clip is read, and "stop" in it stops the answer.
    send({ type: 'barge-in' });
    reader.onClip(clip);
    expect(reads).toHaveLength(5);
    await heard('Stop.');
    expect(at.stops).toBe(1);
    expect(at.state.hold).toBe(false);
    expect(reader.counts).toMatchObject({ clips: 19, read: 3, stops: 1, heldSkipped: 16 });
  });
});
