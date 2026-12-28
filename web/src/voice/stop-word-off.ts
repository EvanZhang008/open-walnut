/**
 * Whether saying "stop" over an answer does nothing right now, though the experiment
 * `voice_stop_word` is on and the microphone is one it is listened for beside: the voice keys say
 * so for as long as it holds (VoiceConversationBar.tsx), since the person cannot tell otherwise.
 *
 * Two things say it, each for itself, and it holds while either does:
 *  - the listener: the speech engine refuses its clips, or the listener ended itself, or none
 *    came up (no unprocessed stream of the microphone, a browser that cannot run it, a module
 *    that did not load);
 *  - the voice: the device's own voice reads the answer. It is not in what the page plays, so
 *    nothing of it can be taken out of the microphone and no word is looked for under it.
 *
 * It decides nothing about a sound: it only keeps what the two said last.
 */
export class StopWordOff {
  private listenerOff = false;
  private voiceOff = false;

  get off(): boolean {
    return this.listenerOff || this.voiceOff;
  }

  /** The listener cannot hear the word (`true`), or hears it again. */
  listener(off: boolean): void {
    this.listenerOff = off;
  }

  /**
   * The answer's loudness in what the page plays while an answer is read (voice-speaker.ts
   * `outputLevel`): null while the device's own voice speaks. It holds until the page plays
   * something again: between two pieces of an answer the device's voice is silent, and it is
   * still the one reading.
   */
  voice(level: number | null): void {
    if (level === null) this.voiceOff = true;
    else if (level > 0) this.voiceOff = false;
  }

  /** The microphone closed: the next one, and its listener, start afresh. */
  clear(): void {
    this.listenerOff = false;
    this.voiceOff = false;
  }
}
