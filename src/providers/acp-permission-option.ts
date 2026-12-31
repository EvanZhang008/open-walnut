/** Which option of an engine's permission request a plain yes or no is. No imports: the server and a host's process manager both read it. */

/**
 * The option that answers a permission request with allow (allow_once, else another
 * allow kind) or reject (reject_once, else another reject kind); null when there is none.
 * Amendment options (accept_execpolicy_amendment, apply_network_policy_amendment:*) also
 * carry kind allow_always but mean "change durable policy", not "approve this call", so a
 * kind-based picker never selects one (reference study 2026-08-12).
 */
export function permissionOptionFor(options: ReadonlyArray<{ optionId?: string; kind?: string }>, allow: boolean): string | null {
  if (allow) {
    const isAmendment = (o: { optionId?: string }) => typeof o.optionId === 'string' && o.optionId.includes('amendment')
    return options.find((o) => o.kind === 'allow_once')?.optionId
      ?? options.find((o) => o.kind?.startsWith('allow') && !isAmendment(o))?.optionId
      ?? null
  }
  return options.find((o) => o.kind === 'reject_once')?.optionId
    ?? options.find((o) => o.kind?.startsWith('reject'))?.optionId
    ?? null
}
