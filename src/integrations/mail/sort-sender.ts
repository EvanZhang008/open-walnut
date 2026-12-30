/**
 * Who sent a mail, in the three ways sorting needs: its kind, its key (one row per sender in a group
 * view) and a short label.
 *
 * The kind is read from records only: the headers a machine puts on its mail, the provider's own
 * category, and whether the person has written to the sender. Never from the words or the shape of an
 * address or a name: `team@`, `Survey Desk` or a name in another script says nothing sure about who
 * wrote, and a person taken for a machine is mail nobody reads.
 */
import type { SenderKind } from './sort-types.js'

export function splitAddress(address: string): { local: string; domain: string } {
  const at = address.lastIndexOf('@')
  if (at < 0) return { local: address.toLowerCase(), domain: '' }
  return { local: address.slice(0, at).toLowerCase(), domain: address.slice(at + 1).toLowerCase() }
}

/** Whitespace trimmed and collapsed, lowercased: how names are compared everywhere. */
export function normalizeName(name: string | undefined | null): string {
  return (name ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

export interface SenderKindInput {
  precedence?: string
  autoSubmitted?: string
  gmailCategory?: 'promotions' | 'social'
  /** It carries a List-Unsubscribe or List-Id header. */
  list?: boolean
  /** The person has written to this sender. */
  correspondent?: boolean
}

/** First rule that holds wins; `unknown`: nothing on record says who, never "not a person". */
export function senderKindOf(input: SenderKindInput): SenderKind {
  if (input.gmailCategory === 'promotions') return 'bulk'
  if (input.gmailCategory === 'social') return 'transactional'
  const precedence = (input.precedence ?? '').trim().toLowerCase()
  if (input.list || precedence === 'bulk' || precedence === 'list' || precedence === 'junk') return 'bulk'
  const auto = (input.autoSubmitted ?? '').trim().toLowerCase()
  if (auto && auto !== 'no') return 'transactional'
  return input.correspondent ? 'person' : 'unknown'
}

// ── key and label ──

/** Lowercased address; else `name:<normalized name>`; else `unknown`. */
export function senderKey(fromAddr: string | undefined | null, fromName: string | undefined | null): string {
  const addr = (fromAddr ?? '').trim().toLowerCase()
  if (addr) return addr
  const name = normalizeName(fromName)
  return name ? `name:${name}` : 'unknown'
}

/** A short name for one sender: the display name when there is one, else the address. */
export function senderLabel(fromAddr: string | undefined | null, fromName: string | undefined | null): string {
  return (fromName ?? '').trim().replace(/\s+/g, ' ') || (fromAddr ?? '').trim().toLowerCase() || 'Unknown sender'
}

/**
 * Two senders in one list with the same label get ` · <domain>` so a person can tell them apart
 * (two `Support` desks from different companies). Returns labels in input order.
 */
export function disambiguateLabels(items: ReadonlyArray<{ label: string; key: string }>): string[] {
  const counts = new Map<string, number>()
  for (const item of items) counts.set(item.label.toLowerCase(), (counts.get(item.label.toLowerCase()) ?? 0) + 1)
  return items.map((item) => {
    if ((counts.get(item.label.toLowerCase()) ?? 0) < 2) return item.label
    const domain = item.key.includes('@') ? splitAddress(item.key).domain : ''
    return domain ? `${item.label} · ${domain}` : item.label
  })
}
