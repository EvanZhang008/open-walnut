import { hasBlinkSign, renderingEngine, type RenderingEngine } from './webkit-engine';

/**
 * What the dictation mic asks the browser for.
 *
 * Echo cancellation is OFF on purpose. In WebKit (the Mac app, Safari) it makes
 * the capture run through Apple's voice processing unit, which builds an
 * aggregate audio device out of the input and the output device. With Bluetooth
 * headphones as the input (2026-11-01: AirPods as the Mac's default input) that
 * build fails and is retried while the headphones switch profile: the Mac app's
 * GPU process logged "Unable to build a valid aggregate after 10 tries" at the
 * start of each recording that came up seconds late, so the first words were
 * never captured and the level read silence while the user talked. Dictation
 * plays nothing back while it records, so there is no echo to cancel; without
 * it WebKit opens the plain input unit, and no browser ducks the user's music.
 * Noise suppression and gain control are left at the browser's default (Chrome
 * keeps both; WebKit's came with the voice processing unit, so it hands over
 * the raw mic, which the speech model takes as it is).
 */
export const DICTATION_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: { ideal: 1 },
  sampleRate: { ideal: 16000 },
  echoCancellation: false,
};

/**
 * What voice mode's mic asks the browser for. Voice mode does play while it
 * listens: the answer read aloud reaches the mic, and through a laptop's own
 * speakers it arrives as loud as the person does (2026-12-21, Chrome on a Mac:
 * the mic read the answer at 1.0 to 1.4 times the output's own level on every
 * answer, so talking over it was heard only close to the mic or in a pause).
 * A Chromium browser cancels what it plays itself out of the mic in its own
 * audio processing, with no audio device rebuilt, so there it is asked for,
 * with the noise suppression and gain control that come with it (a voice from
 * further away is brought up). WebKit keeps dictation's constraints: its echo
 * cancellation is the voice processing unit that stalls the mic (above), and
 * the answer is told from the person by loudness instead (voice-activity.ts).
 */
export function conversationAudioConstraints(engine: RenderingEngine | undefined = renderingEngine(), blink: boolean = hasBlinkSign()): MediaTrackConstraints {
  if (engine !== 'blink' || !blink) return DICTATION_AUDIO_CONSTRAINTS;
  return { channelCount: { ideal: 1 }, sampleRate: { ideal: 16000 }, echoCancellation: true, noiseSuppression: true, autoGainControl: true };
}

/**
 * A second stream of voice mode's microphone with none of the browser's processing, for the
 * page's own subtraction of the answer (voice/echo-subtract.ts): the browser's echo cancelling
 * takes most of a person out with the answer, and its gain control would change how loud the
 * answer arrives from one moment to the next, which a subtraction cannot follow. Asked for only
 * beside a mic the browser cancels (a Chromium browser, so never WebKit's voice processing).
 */
export function unprocessedAudioConstraints(deviceId: string | undefined): MediaTrackConstraints {
  return { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), channelCount: { ideal: 1 }, echoCancellation: false, noiseSuppression: false, autoGainControl: false };
}
