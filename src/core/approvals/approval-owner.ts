/**
 * Which store owns an approval, told by the shape of its id alone.
 *
 * An ask is answered, waited on, spent and withdrawn only by the store that made it. Two stores make
 * asks: the leader's (store.ts on the Mac, `approvals/approvals.json`) and, while it leads a host, a
 * box with the `lead-approvals` capability (the cloud companion, `local/led-asks.json`). The owner is
 * fixed when the ask is made and never changes, so every other server routes by the id:
 *
 *   the leader's   `apr-` and 12 base64url characters, 16 in all (as every ask before this file)
 *   a led ask      `apr-C1` and 16 base64url characters, 22 in all
 *
 * This file is the only reader and the only writer of that shape
 * (tests/core/approvals/approval-owner-ratchet.test.ts): everything else asks ownerOfApprovalId.
 * No imports, so the forward's policy (web/v1-forward/policy.ts) loads it on both boxes.
 */

export type ApprovalOwner = 'mac' | 'companion'

const LED_MARK = 'C1'
const LED_LENGTH = 22
const LED_ID = /^apr-C1[A-Za-z0-9_-]{16}$/

/** The store that owns `id`: a led ask's shape is the companion's, every other id the leader's. */
export function ownerOfApprovalId(id: unknown): ApprovalOwner {
  return typeof id === 'string' && id.length === LED_LENGTH && id.startsWith(LED_MARK, 4) && LED_ID.test(id) ? 'companion' : 'mac'
}

/**
 * A new id for `owner`, from random base64url text the store made: 12 characters for the leader's
 * (9 random bytes), 16 for a led ask (12 random bytes). Throws on any other text, so neither store
 * can mint the other's shape by a slip.
 */
export function approvalIdFor(owner: ApprovalOwner, random: string): string {
  const want = owner === 'companion' ? 16 : 12
  if (!new RegExp(`^[A-Za-z0-9_-]{${want}}$`).test(random)) throw new Error(`approval id: ${owner} ids take ${want} base64url characters`)
  return owner === 'companion' ? `apr-${LED_MARK}${random}` : `apr-${random}`
}

/** The random bytes approvalIdFor's text is made from, per owner. */
export function approvalIdBytes(owner: ApprovalOwner): number {
  return owner === 'companion' ? 12 : 9
}
