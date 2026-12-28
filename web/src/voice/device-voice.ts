/**
 * The device's own voice (speechSynthesis), only where it is made on this device.
 *
 * A browser also lists voices a service makes (Chrome's "Google ..." voices, Edge's "Online"
 * ones): speaking with one sends the words of the answer to that service, which nobody agreed
 * to. Such a voice says so (`localService` false). An utterance with no voice set is spoken by
 * the browser's default, which may be one of them, so there is none here either: no local voice
 * for the language, and the piece is not read (it is on the screen).
 *
 * The only file that makes an utterance (tests/web/voice/device-voice.test.ts).
 */

/** Chrome lists no voices at first; they come soon after they are first asked for. */
const VOICES_WAIT_MS = 1_500;
/** Waited for once and none came: a device without voices is not waited for at every piece. */
let waited = false;

/** What says `text` on this device, or null when no voice of its own can; at once when the voices are listed. */
export function deviceUtterance(text: string, language: string, speed = 1): SpeechSynthesisUtterance | null | Promise<SpeechSynthesisUtterance | null> {
  if (typeof speechSynthesis === 'undefined') return null;
  const made = (voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisUtterance | null => {
    const voice = pickVoice(voices, language);
    if (!voice) return null;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language;
    utterance.voice = voice;
    if (speed !== 1) utterance.rate = speed;
    return utterance;
  };
  const voices = speechSynthesis.getVoices();
  return voices.length || waited ? made(voices) : voicesSoon().then(made);
}

function voicesSoon(): Promise<SpeechSynthesisVoice[]> {
  return new Promise((resolve) => {
    const done = () => {
      waited = true;
      clearTimeout(timer);
      speechSynthesis.removeEventListener?.('voiceschanged', done);
      resolve(speechSynthesis.getVoices());
    };
    const timer = setTimeout(done, VOICES_WAIT_MS);
    speechSynthesis.addEventListener?.('voiceschanged', done);
  });
}

/** The best voice of this device for a language: a "Premium"/"Enhanced" one first. */
export function pickVoice(voices: readonly SpeechSynthesisVoice[], language: string): SpeechSynthesisVoice | null {
  const tag = (lang: string) => lang.toLowerCase().replace('_', '-');
  const base = tag(language).split('-')[0]!;
  const score = (v: SpeechSynthesisVoice) =>
    (/premium/i.test(v.name) ? 4 : /enhanced/i.test(v.name) ? 2 : 0)
    + (tag(v.lang) === tag(language) ? 1 : 0);
  return voices
    .filter((v) => v.localService === true && tag(v.lang).split('-')[0] === base)
    .sort((a, b) => score(b) - score(a))[0] ?? null;
}
