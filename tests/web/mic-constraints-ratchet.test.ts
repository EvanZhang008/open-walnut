/**
 * Every mic the web app opens asks for the dictation constraints, and those
 * keep echo cancellation off.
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
import { DICTATION_AUDIO_CONSTRAINTS } from '../../web/src/utils/mic-constraints.js';
import { cameraVideoConstraints } from '../../web/src/components/chat/camera/camera-model.js';
import { captureCalls } from './capture-open-scan';

describe('mic constraints', () => {
  it('keep echo cancellation off', () => {
    expect(DICTATION_AUDIO_CONSTRAINTS.echoCancellation).toBe(false);
  });

  it('every capture the page opens passes DICTATION_AUDIO_CONSTRAINTS as its audio', () => {
    const calls = captureCalls().filter((c) => c.fn === 'openCapture');
    expect(calls.length).toBeGreaterThan(0);
    // The chat camera's picture is the one other call, and it opens no mic (its sound is asked for as dictation is).
    for (const c of calls) expect(c.firstArg, `${c.file}:${c.line}`).toMatch(/^(?:\{\s*audio:\s*DICTATION_AUDIO_CONSTRAINTS\s*,?\s*\}|cameraVideoConstraints\(\w+\))$/);
  });

  it('the chat camera\'s picture asks for no sound', () => {
    expect(cameraVideoConstraints('user').audio).toBe(false);
    expect(cameraVideoConstraints('environment').audio).toBe(false);
  });
});
