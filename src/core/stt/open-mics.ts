/**
 * The microphones open for voice input on this machine, and which of them take words for a box.
 *
 * Every voice input says so by its media hold (media-hold.ts: the page's mic keys and the quick
 * bar, the Mac app's dictation key, the server's own recorder, a camera recording with sound),
 * and it is kept here whether or not the music setting is on. Two readers:
 *   - background voice work waits while any of them is open (`any()`);
 *   - a voice conversation in a window stands aside while one that is NOT a voice conversation's
 *     is open (`dictating()`; `stt:dictation-mics` says that the list changed, and a window of
 *     this machine then reads it): one room, one voice. What is dictated into a box, with the
 *     Mac's dictation key or in another window, would otherwise also be heard and sent by the
 *     conversation as a message of its own (2026-12-28).
 *
 * An entry lives until its owner releases it, or for its TTL after the last renewal, so a window
 * that crashed keeps no conversation aside for long. It lives as long as it is renewed: the cap on
 * how long the music stays off (media-hold.ts HOLD_MAX_MS) is the music's, not the microphone's.
 *
 * Nothing is kept across a restart: every open microphone says so again with its next renewal.
 * So a list read from a server that has listened for less than one renewal period may miss one,
 * and `knownForMs()` says how long that has been (a window keeps standing aside meanwhile).
 */

/** The source a voice conversation's own microphone holds under (web/src/voice/voice-mic.ts). */
export const VOICE_CONVERSATION_SOURCE = 'voice-conversation'

export interface OpenMic {
  /** Its media hold's id: a page leaves its own out by it. */
  id: string
  source: string
}

export interface OpenMicsDeps {
  now: () => number
  /** Told the dictating microphones whenever their list changes. */
  emit?: (mics: OpenMic[]) => void
}

export class OpenMics {
  private readonly open = new Map<string, { source: string; until: number }>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private told = ''
  private readonly since: number

  constructor(private readonly deps: OpenMicsDeps) {
    this.since = deps.now()
  }

  /** How long this has heard holds and renewals: under one renewal period, an open microphone may not have said so yet. */
  knownForMs(): number {
    return Math.max(0, this.deps.now() - this.since)
  }

  /** A microphone opened, or renewed (the same id again): it counts until `until`. */
  note(id: string, source: string, until: number): void {
    this.open.set(id, { source: this.open.get(id)?.source ?? source.slice(0, 40), until })
    this.changed()
  }

  /** Its owner closed it. Unknown ids are fine. */
  close(id: string): void {
    if (this.open.delete(id)) this.changed()
  }

  /** A microphone is open for voice input, a voice conversation's included. */
  any(): boolean {
    this.sweep()
    return this.open.size > 0
  }

  /** The open microphones that take words for a box: every one but a voice conversation's own. */
  dictating(): OpenMic[] {
    this.sweep()
    const out: OpenMic[] = []
    for (const [id, mic] of this.open) if (mic.source !== VOICE_CONVERSATION_SOURCE) out.push({ id, source: mic.source })
    return out
  }

  /** Stop the timer (tests, shutdown). */
  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private sweep(): void {
    const now = this.deps.now()
    for (const [id, mic] of this.open) if (mic.until <= now) this.open.delete(id)
  }

  private changed(): void {
    const mics = this.dictating()
    this.arm()
    const key = mics.map((m) => m.id).join(' ')
    if (key === this.told) return
    this.told = key
    try { this.deps.emit?.(mics) } catch { /* a listener's failure is not the microphone's */ }
  }

  /** One timer for the entry that ends first: a microphone nobody renews is told as closed when it ends. */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    let next = Infinity
    for (const mic of this.open.values()) next = Math.min(next, mic.until)
    if (next === Infinity) return
    this.timer = setTimeout(() => {
      this.timer = null
      this.changed()
    }, Math.max(0, next - this.deps.now()) + 50)
    this.timer.unref?.()
  }
}
