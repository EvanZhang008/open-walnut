/**
 * Does the adapter still answer? Asked before each prompt, so a message is never given to one that hears nothing.
 *
 * An adapter can stay alive and stop answering for good: OpenCode 1.19 installs a package inside its own process as it
 * starts, and that install could take its main thread into an endless loop some ten seconds later (engine-registry.ts
 * OPENCODE). The next message went in, no word ever came back, and the chat showed a running turn until the turn's own
 * bound, a quarter of an hour. Such an adapter is ended and the message goes to a fresh one.
 *
 * The question is an extension request no adapter knows: any answer, "method not found" included, is a sign of life. One
 * that never answered it is not judged by it (an adapter may leave requests it does not know unanswered).
 */
import { setAwakeTimeout, type AwakeTimer } from '../../lib/awake-deadline.js'

const PULSE_METHOD = '_walnut/pulse'

/** How long a busy machine may leave the question unanswered. A wrong no costs one cold start, never the message. */
function pulseWaitMs(env: NodeJS.ProcessEnv): number {
  const n = Number(env.WALNUT_ADAPTER_PULSE_MS)
  return Number.isFinite(n) && n > 0 ? n : 10_000
}

export class AdapterPulse {
  /** It answered the question once in this process. */
  private answers = false

  constructor(
    private readonly request: (method: string) => Promise<unknown>,
    private readonly env: NodeJS.ProcessEnv,
  ) {
    void this.ask().then(() => { this.answers = true })
  }

  private ask(): Promise<true> {
    return this.request(PULSE_METHOD).then(() => true as const, () => true as const)
  }

  /** False: it answered before and does not now. */
  async beats(): Promise<boolean> {
    if (!this.answers) return true
    let timer: AwakeTimer | undefined
    const silent = new Promise<false>((resolve) => { timer = setAwakeTimeout(() => resolve(false), pulseWaitMs(this.env)) })
    try { return await Promise.race([this.ask(), silent]) } finally { timer?.clear() }
  }
}
