/**
 * Every mic the web app opens asks for the dictation constraints, and those
 * keep echo cancellation off. One mic plays while it listens, voice mode's: it
 * asks for echo cancellation where the browser does it without the stall
 * (Chromium), and for the dictation constraints in WebKit. Beside a mic the
 * browser cancels, voice mode may open the same device a second time with all
 * of the browser's processing off (the stop word is listened for in it).
 *
 * 2026-11-01, the user on the Mac app: the mic went silent while he talked and
 * came back seconds later. In WebKit, echo cancellation runs the capture
 * through Apple's voice processing unit, which builds an aggregate device from
 * the input and output devices and rebuilds it whenever the output changes (any
 * app starting or stopping sound) or a Bluetooth headset switches profile. The
 * user's Mac app logged "Unable to build a valid aggregate after 10 tries" at
 * the recordings that lost seconds of audio; a test copy of the Mac app with
 * AirPods as input stalled mid-recording when another app started playing,
 * and stopped stalling with echo cancellation off. A new capture that leaves
 * it on brings the stall back, so this test lists every call that opens one
 * (openCapture, web/src/utils/capture-open.ts; found by capture-open-scan.ts).
 */
import { describe, it, expect } from 'vitest';
import { conversationAudioConstraints, DICTATION_AUDIO_CONSTRAINTS, unprocessedAudioConstraints } from '../../web/src/utils/mic-constraints.js';
import { renderingEngine } from '../../web/src/utils/webkit-engine.js';
import { cameraVideoConstraints } from '../../web/src/components/chat/camera/camera-model.js';
import { captureCalls } from './capture-open-scan';

describe('mic constraints', () => {
  it('keep echo cancellation off', () => {
    expect(DICTATION_AUDIO_CONSTRAINTS.echoCancellation).toBe(false);
  });

  it('every capture the page opens passes DICTATION_AUDIO_CONSTRAINTS as its audio, but voice mode\'s', () => {
    const calls = captureCalls().filter((c) => c.fn === 'openCapture');
    expect(calls.length).toBeGreaterThan(0);
    // The chat camera's picture is one other call, and it opens no mic (its sound is asked for as dictation is).
    // Voice mode's mic is the other: what it asks for depends on the browser (the cases below).
    for (const c of calls) {
      // and beside it the same device with no processing at all (the stop word's stream): echo cancellation is off there too.
      if (c.file === 'web/src/voice/voice-mic.ts') expect(c.firstArg, `${c.file}:${c.line}`).toMatch(/^\{\s*audio:\s*(?:conversationAudioConstraints\(\)|unprocessedAudioConstraints\(deviceId\))\s*,?\s*\}$/);
      else expect(c.firstArg, `${c.file}:${c.line}`).toMatch(/^(?:\{\s*audio:\s*DICTATION_AUDIO_CONSTRAINTS\s*,?\s*\}|cameraVideoConstraints\(\w+\))$/);
    }
  });

  it('the stop word\'s stream is the one device the conversation holds, with none of the browser\'s processing', () => {
    expect(unprocessedAudioConstraints('mic-1')).toEqual({ deviceId: { exact: 'mic-1' }, channelCount: { ideal: 1 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false });
    // A device the browser gave no id for: still unprocessed, on whichever device it picks.
    const anyDevice = unprocessedAudioConstraints(undefined);
    expect(anyDevice).toMatchObject({ echoCancellation: false, noiseSuppression: false, autoGainControl: false });
    expect(anyDevice).not.toHaveProperty('deviceId');
  });

  const UA = {
    macApp: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
    safari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
    iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.0.0 Mobile/15E148 Safari/604.1',
    chrome: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    firefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:130.0) Gecko/20100101 Firefox/130.0',
  };

  // The stall is WebKit's (see the header): voice mode never asks WebKit for echo cancellation, whatever the browser's brand.
  it.each([['the Mac app', UA.macApp], ['Safari', UA.safari], ['Chrome on an iPhone (drawn by WebKit)', UA.iphoneChrome]])('voice mode in %s keeps echo cancellation off', (_name, ua) => {
    for (const blinkSign of [false, true]) expect(conversationAudioConstraints(renderingEngine(ua), blinkSign)).toBe(DICTATION_AUDIO_CONSTRAINTS);
  });

  // 2026-12-21, the user in Chrome on a Mac, through its own speakers: the mic read the answer as loud
  // as the output itself on every answer, and talking over it was heard only close to the mic.
  it('voice mode in a Chromium browser asks for echo cancellation, with noise suppression and gain control', () => {
    expect(conversationAudioConstraints(renderingEngine(UA.chrome), true)).toMatchObject({ echoCancellation: true, noiseSuppression: true, autoGainControl: true });
  });

  it('a browser that only says it is Chromium, or another engine, keeps the dictation constraints', () => {
    expect(conversationAudioConstraints(renderingEngine(UA.chrome), false)).toBe(DICTATION_AUDIO_CONSTRAINTS);
    expect(conversationAudioConstraints(renderingEngine(UA.firefox), false)).toBe(DICTATION_AUDIO_CONSTRAINTS);
    expect(conversationAudioConstraints(undefined, true)).toBe(DICTATION_AUDIO_CONSTRAINTS);
  });

  it('the chat camera\'s picture asks for no sound', () => {
    expect(cameraVideoConstraints('user').audio).toBe(false);
    expect(cameraVideoConstraints('environment').audio).toBe(false);
  });
});
