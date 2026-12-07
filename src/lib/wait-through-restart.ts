/**
 * A command that waits on a person through repeated calls to Walnut (`walnut approve`, `walnut
 * pass`, `walnut browser` on a needs_ok, `open-walnut wait`) keeps waiting while Walnut is away
 * for a moment (2026-11-20: a deploy restarted the server during `walnut browser
 * request-sign-in`, and the first refused call ended the command with "Walnut server not running";
 * production restarts about 60 times a day). It says so once per outage on stderr, pauses with a
 * growing backoff (1 s, 2 s, ... at most 10 s, never past its deadline, cut short by Ctrl-C), and
 * calls again with the same request id; the server keeps the ask across the restart
 * (core/kept-asks.ts, approvals.json). A definite answer (a 4xx: unknown id, used, denied, a bad
 * token) still ends the wait at once: only a call that got no answer is waited out.
 *
 * Every such loop goes through here (guard: tests/core/wait-through-restart-guard.test.ts).
 */
import { CALL_ID_ARG, newCallId } from './op-call-id.js'

/** What a poll answered, as the CLI loops see it. */
export interface PollAnswer { ok: boolean; status?: number }

/** Walnut answered and refused for certain (4xx): never waited out. */
export function definiteRefusal(r: PollAnswer): boolean {
  return !r.ok && r.status !== undefined && r.status >= 400 && r.status < 500
}

export interface WaitThroughRestart {
  /** A poll got no answer (Walnut away): said once per outage, then a pause before the next call. */
  lost(message: string | undefined): Promise<void>
  /** A poll answered: the next outage is said again. */
  answered(): void
}

export function waitThroughRestart(o: {
  /** The command's name, the start of its line ("walnut approve"). */
  who: string
  say: (line: string) => void
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** The pause never runs past it. */
  deadline?: number
  /** Resolves on Ctrl-C: the pause ends at once. */
  stop?: Promise<unknown>
}): WaitThroughRestart {
  // Never unref'd: the pause is what keeps a waiting command alive.
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => { setTimeout(r, ms) }))
  const now = o.now ?? Date.now
  let failures = 0
  return {
    async lost(message) {
      failures++
      if (failures === 1) o.say(`${o.who}: lost Walnut for a moment (${message ?? 'no answer'}); still waiting.`)
      const left = o.deadline === undefined ? Infinity : Math.max(0, o.deadline - now())
      const pause = Math.min(10_000, 1_000 * failures, left)
      await (o.stop ? Promise.race([sleep(pause), o.stop]) : sleep(pause))
    },
    answered() { failures = 0 },
  }
}

/** How long an ask is sent again at most, whatever the caller's own wait: a deploy has Walnut back well inside it. */
export const ASK_AGAIN_MS = 3 * 60_000

/**
 * The call that asks a person (`walnut approve`'s approval_request, `walnut pass`'s password_use),
 * made so an answer lost on the way never becomes a second ask (2026-12-02: a Git push's ask was
 * made, the answer never came back, the asker asked again and the person approved the same push
 * twice). Every copy goes as one call, under one call id (`_call_id`, src/lib/op-call-id.ts), and
 * Walnut answers a copy of a call that already asked with that same ask
 * (src/core/approvals/ask-again.ts). A copy that gets no definite answer (Walnut away for a
 * restart, its own call to its API timed out, the link dropped) is sent again after the same
 * pause a wait takes, until one comes, `settled` says it is one, or the deadline passes (at most
 * ASK_AGAIN_MS). Ctrl-C (`stop`) ends it at once, mid-call too: null, nothing more is sent.
 */
export async function askOnce<R extends PollAnswer & { message?: string }>(o: {
  call: (name: string, args: Record<string, unknown>) => Promise<R>
  name: string
  args: Record<string, unknown>
  who: string
  say: (line: string) => void
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  deadline: number
  /** An answer that ends it although it is no 4xx (a held ask's words). */
  settled?: (r: R) => boolean
  /** Ctrl-C: the call or the pause ends at once, and askOnce answers null. */
  stop?: { interrupted: boolean; wake: Promise<unknown> }
  /** The answer of the call Ctrl-C left running, when it comes back after all (to withdraw what it asked). */
  late?: (r: R) => void
}): Promise<R | null> {
  const now = o.now ?? Date.now
  const deadline = Math.min(o.deadline, now() + ASK_AGAIN_MS)
  const sent = { ...o.args, [CALL_ID_ARG]: newCallId() }
  const away = waitThroughRestart({ who: o.who, say: o.say, ...(o.sleep ? { sleep: o.sleep } : {}), now, deadline, ...(o.stop ? { stop: o.stop.wake } : {}) })
  const stopped = o.stop ? o.stop.wake.then(() => null) : undefined
  for (;;) {
    if (o.stop?.interrupted) return null
    const call = o.call(o.name, sent)
    const r = await (stopped ? Promise.race([call, stopped]) : call)
    if (r === null || o.stop?.interrupted) {
      if (r === null && o.late) void call.then((x) => { if (x.ok) o.late!(x) }, () => undefined)
      return null
    }
    if (r.ok || definiteRefusal(r) || o.settled?.(r) || now() >= deadline) return r
    await away.lost(r.message)
  }
}
