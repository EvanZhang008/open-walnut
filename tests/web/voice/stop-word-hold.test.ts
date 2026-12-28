/**
 * The stop word while the answer is held (web/src/voice/stop-word-reader.ts `onClip`).
 *
 * A sound over the answer holds it: the voice stops, and the take that follows says whether it goes
 * on. A lone stop word there can only be the first thing said after the voice stopped; what follows
 * is the person's sentence, which the take itself judges. The reader used to send every short sound
 * of that sentence to the engine (in ten minutes of real use, 93 of 202 reads, about 15 a hold),
 * the same engine that was hearing the sentence, and the sentence waited for it.
 *
 * The class this guards: in one hold the engine is asked for the first clip only, and a hold never
 * takes that read from another hold, from the answer when it sounds again, or from another answer.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { answerUnderWay, beginsAnswer, openVoice, reduceVoice, type VoiceEffect, type VoiceEvent } from '../../../web/src/voice/conversation-machine.js';
import { SUBTRACT_RATE } from '../../../web/src/voice/echo-subtract.js';
import { StopWordReader, type ClipWords } from '../../../web/src/voice/stop-word-reader.js';

const clip = new Float32Array(SUBTRACT_RATE / 2);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A reader told by hand which answer sounds and which hold holds it, over an engine answered by hand. */
const setup = () => {
  const state = { armed: true, now: 0, stops: 0, unread: 0, answer: 1, hold: null as number | null };
  const reads: { language: string | undefined; say: (text: string, language?: string) => void; refuse: (err: unknown) => void }[] = [];
  const reader = new StopWordReader({
    armed: () => state.armed,
    read: (_clip, language) => new Promise<ClipWords>((say, refuse) => {
      reads.push({ language, say: (text, said) => say({ text, ...(said ? { language: said } : {}) }), refuse });
    }),
    answer: () => state.answer,
    hold: () => state.hold,
    onStop: () => { state.stops++; },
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
  return { state, reader, reads, say, noStop };
};

describe('clips cut while the answer is held', () => {
  it('the first is read, and a stop phrase in it stops the answer', async () => {
    const { state, reader, reads, say } = setup();
    state.hold = 7;
    reader.onClip(clip);
    expect(reads).toHaveLength(1);
    await say('Stop.', 'English');
    expect(state.stops).toBe(1);
    expect(reader.counts).toMatchObject({ clips: 1, read: 1, asked: 1, stops: 1, heldSkipped: 0 });
  });

  it('a first clip that is no stop phrase: the later clips of that hold are not sent to the engine, while it is read or after', async () => {
    const { state, reader, reads, noStop } = setup();
    state.hold = 7;
    reader.onClip(clip);
    // The person talks on while the first is still with the engine: none of it waits to be read.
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

  it('the first clip gets its second read as English, and no more than that', async () => {
    const { state, reader, reads, say } = setup();
    state.hold = 7;
    reader.onClip(clip);
    await say('Stadt', 'German');
    expect(reads.map((read) => read.language)).toEqual([undefined, 'en']);
    reader.onClip(clip);
    await say('Stop.', 'English');
    expect(state.stops).toBe(1);
    expect(reader.counts).toMatchObject({ read: 1, asked: 2, reread: 1, rereadStops: 1, heldSkipped: 1 });
  });

  it('once the answer sounds again its clips are read as before, and a new hold starts afresh', async () => {
    const { state, reader, reads, noStop, say } = setup();
    state.hold = 7;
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
    // Held again: the first clip of this hold is read, the next is not.
    state.hold = 8;
    reader.onClip(clip);
    expect(reads).toHaveLength(7);
    await noStop();
    reader.onClip(clip);
    expect(reads).toHaveLength(8);
    // A hold right behind another, with no clip while the answer sounded between them, is still another hold.
    state.hold = 9;
    reader.onClip(clip);
    expect(reads).toHaveLength(9);
    await say('Stop.', 'English');
    expect(state.stops).toBe(1);
    expect(reader.counts).toMatchObject({ clips: 7, read: 5, heldSkipped: 2 });
  });

  it('another answer held is another hold', async () => {
    const { state, reader, reads, noStop } = setup();
    state.hold = 7;
    reader.onClip(clip);
    await noStop();
    state.answer = 2;
    state.hold = 12;
    reader.onClip(clip);
    expect(reads).toHaveLength(3);
  });

  it('a hold\'s first clip that waits behind a clip of the sounding answer is read after it; one the engine refuses is not made up for', async () => {
    const waited = setup();
    waited.reader.onClip(clip);
    waited.state.hold = 7;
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
    refused.state.hold = 7;
    refused.reader.onClip(clip);
    refused.reads[0]!.refuse(new Error('no engine of your own'));
    await settle();
    refused.reader.onClip(clip);
    expect(refused.reads).toHaveLength(1);
    expect(refused.reader.counts).toMatchObject({ failed: 1, heldSkipped: 1 });
    expect(refused.state.unread).toBe(1);
  });

  it('a clip that came while no answer was under way is not the hold\'s first', async () => {
    const { state, reader, reads } = setup();
    state.armed = false;
    state.hold = 7;
    reader.onClip(clip);
    state.armed = true;
    reader.onClip(clip);
    expect(reads).toHaveLength(1);
    expect(reader.counts).toMatchObject({ clips: 2, read: 1, heldSkipped: 0 });
  });
});

describe('with the conversation\'s own states', () => {
  /** The hook's own lines: the machine says when another answer begins, whether one is under way, and which take holds it. */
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
      hold: () => (at.state.hold ? at.state.take : null),
      read: () => new Promise<ClipWords>((say) => { reads.push({ say: (text) => say({ text, language: 'English' }) }); }),
      onStop: () => { at.stops++; send({ type: 'stop-word' }); },
    });
    for (const event of [{ type: 'speech-start' }, { type: 'end-of-speech' }, { type: 'transcribed', take: 1, text: 'What is on today?' }, { type: 'reply', spoken: 'Two meetings and a review.' }] as VoiceEvent[]) send(event);
    const heard = async (text: string) => { reads.at(-1)!.say(text); await settle(); };
    return { at, send, reader, reads, heard };
  };

  it('the hook names the hold by the take that holds the answer', () => {
    const hook = readFileSync('web/src/hooks/useVoiceConversation.ts', 'utf8');
    const body = hook.slice(hook.indexOf('const listenForStop = ('), hook.indexOf('const closeMic = ('));
    expect(body).toContain('hold: () => { const s = stateRef.current; return s?.hold ? s.take : null; },');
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

  it('a talk-over of a sentence: one clip is read, the rest of the hold none; the answer resumed is heard again, and so is the next hold', async () => {
    const { at, send, reader, reads, heard } = conversation();
    send({ type: 'barge-in' });
    reader.onClip(clip);
    await heard('Actually');
    await heard('Actually');
    for (let n = 0; n < 15; n++) reader.onClip(clip);
    expect(reads).toHaveLength(2);
    expect(reader.counts.heldSkipped).toBe(15);
    // Nobody spoke after all: the answer goes on.
    send({ type: 'take-quiet' });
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
    expect(reader.counts).toMatchObject({ clips: 18, read: 3, stops: 1, heldSkipped: 15 });
  });
});
