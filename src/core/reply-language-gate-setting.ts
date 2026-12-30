/**
 * The one reading of what Walnut holds words for the user to: his Reply language setting, and the
 * script it asks for while the `reply_language_gate` experiment is on (null: no gate). Read by the
 * route the send gate asks (GET /api/v1/me/reply-language) and by the approval dialog's reason
 * (approvals/asker-context.ts), and the language of words for other people (the outward hook,
 * ops/reply-language-check.ts). Config only.
 */
import { getConfig } from './config-manager.js'
import type { Config } from './types.js'
import { experimentalEnabled } from './experimental.js'
import { replyLanguageText } from './sessions/output-mode.js'
import { gateScript, type Script } from '../lib/reply-language.js'
import { outwardSettingOf, type OutwardSetting } from '../lib/outward-language.js'

/** `outward`: the language of words for other people and where it is held (lib/outward-language.ts); null when unset. */
export interface ReplyLanguageGate { rule: string | null; script: Script | null; on: boolean; outward: OutwardSetting | null }

/** `settings`: read these instead of this server's own (the companion's copy of the user's). */
export async function readReplyLanguageGate(settings?: Config): Promise<ReplyLanguageGate> {
  const config = settings ?? await getConfig().catch(() => null)
  const rule = replyLanguageText(config)
  const on = experimentalEnabled(config?.experimental, 'reply_language_gate')
  return { rule, script: on ? gateScript(rule) : null, on, outward: outwardSettingOf(config?.session?.outward_language) }
}

/** How long the live views' copy of the script is used before it is read again. */
const LIVE_SCRIPT_MS = 30_000
let liveScript: { script: Script | null; at: number } | null = null
let liveScriptLoading: Promise<void> | null = null

/**
 * The script the live views hold a streaming reply to (lib/reply-language-live.ts), without waiting:
 * a bus handler must not await between two events of one stream. Read again in the background every
 * LIVE_SCRIPT_MS; null (nothing held) until the first read lands, so a view primes it when it opens.
 * WALNUT_REPLY_LANGUAGE_GATE=0 turns it off with the turn-end check.
 */
export function liveHoldScript(): Script | null {
  if ((!liveScript || Date.now() - liveScript.at > LIVE_SCRIPT_MS) && !liveScriptLoading) {
    liveScriptLoading = readReplyLanguageGate()
      .then((g) => { liveScript = { script: process.env.WALNUT_REPLY_LANGUAGE_GATE === '0' ? null : g.script, at: Date.now() } })
      .catch(() => { /* the copy kept, read again next time */ })
      .finally(() => { liveScriptLoading = null })
  }
  return liveScript?.script ?? null
}

/** The same, once its read landed: for a view that opens (a stream, a turn) before its first word. */
export async function primeLiveHoldScript(): Promise<Script | null> {
  liveHoldScript()
  if (liveScriptLoading) await liveScriptLoading
  return liveScript?.script ?? null
}

/** Test seam: forget the copy. */
export function resetLiveHoldScript(): void {
  liveScript = null
}
