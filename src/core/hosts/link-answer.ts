/**
 * What a request answers when the link to a host failed it: the one place that says which HTTP
 * status and code each kind of link failure (providers/link-failure.ts) is.
 *
 *  - 503 `host_reconnecting` for a read, and for a command that never reached the host
 *    (`no-link`): nothing happened, ask again;
 *  - 504 `host_no_answer` for a write whose command went out (`lost`, `no-answer`): it may have
 *    run there, so a client must not take it for "not sent".
 *
 * The app's error handler answers a thrown link failure with it (web/middleware/
 * link-failure-answer.ts, which has the history), and a door that answers in its own words takes
 * the status and code from here (the plugin job route door, core/plugin-jobs/serve.ts). No
 * imports but the kinds: core loads it without the web layer.
 */
import type { LinkFailureKind } from '../../providers/link-failure.js'

export interface LinkFailureAnswer {
  status: 503 | 504
  code: 'host_reconnecting' | 'host_no_answer'
  kind: LinkFailureKind
  message: string
}

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** The answer for a link failure of `kind` to a request of `method`. */
export function linkFailureAnswerOf(kind: LinkFailureKind, method = 'GET'): LinkFailureAnswer {
  if (kind === 'no-link') {
    return { status: 503, code: 'host_reconnecting', kind, message: 'The host is not connected right now. Try again in a moment.' }
  }
  const words = kind === 'lost' ? 'The connection to the host dropped before it answered.' : 'The host did not answer in time.'
  if (READ_METHODS.has(method.toUpperCase())) {
    return { status: 503, code: 'host_reconnecting', kind, message: `${words} Try again in a moment.` }
  }
  return { status: 504, code: 'host_no_answer', kind, message: `${words} The change may have gone through there; check before trying again.` }
}
