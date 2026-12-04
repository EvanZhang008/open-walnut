/**
 * The answer a server gives a relayed call whose own call to its API went out and got no answer:
 * `hub_timeout`, the answer lost, one shape for every server that answers a host (the leader's
 * relay, capability-router.ts; the companion's, leader/backup-gateway.ts).
 *
 * A read says so (`readOnly`), so its client sends it again under its call id at once
 * (providers/lost-call-follow.ts); any other op's client asks op_result first. Only a core op's
 * `readonly` tag counts: a plugin's op says what it is, and a plugin op that writes behind a
 * readonly tag must not be run twice because of it.
 */
import type { GatewayError } from '../../providers/gateway-core.js'

export function lostSelfCallError(
  op: { name: string; tags: { readonly: boolean } },
  r: { message?: string; result?: unknown },
  owner: string | undefined,
): GatewayError {
  return {
    code: 'hub_timeout',
    message: `the Walnut server's own call to its API got no answer, so ${op.name} may have run: ${r.message ?? `${op.name} failed`}`,
    ...(r.result === undefined ? {} : { detail: r.result }),
    ...(op.tags.readonly && owner === 'core' ? { readOnly: true as const } : {}),
  }
}
