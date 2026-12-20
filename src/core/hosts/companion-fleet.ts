/**
 * The fleet as the cloud companion sees it: listFleet and getFleetHost on the companion (fleet.ts),
 * so the phone's Overview there and a host's host_list / host_get while the companion leads
 * (core/leader/backup-gateway.ts LEADER_OPS). The companion holds no daemon link of its own: all it
 * knows of a host is whether that host's bridge is linked to it now. A card says that, marked as the
 * companion's view (`seenBy`), and nothing it cannot know reads as a fact:
 *   - a host not linked to it "may still be up": its link to the Mac is not the companion's to see,
 *     so it never reads as down;
 *   - no readings, sessions, Walnut server, spend or placement: none is read, and `long_running_ok`
 *     is false with why (the plain card would judge a linked host fit on no evidence);
 *   - the Mac is left out of the list, and its own card (host_get "__local__") says the Mac gives it;
 *   - the cloud box's own entry is the companion itself: it runs none of the Mac's sessions while it
 *     leads (its `__cloudbox__` lane is the Mac's), so its card carries no tag a `@tag` selector could
 *     pick (host-select.ts pickFromFleet), as before the companion kept the user's tags.
 * Pure: the caller says which hosts are linked.
 */
import { buildFleetHost, withPlacement, type FleetConnectionKind, type FleetHost, type FleetInputs } from './fleet-model.js'
import { capabilityWords } from './capabilities.js'
import { ITSELF_WORDS, LINKED_WORDS, MAC_CARD_WORDS, NOT_LINKED_WORDS, NO_READINGS } from './companion-fleet-words.js'

export interface CompanionEntry {
  host: string
  label: string
  local: boolean
  kind: FleetConnectionKind
  /** The user's own tags for the host: config, so the companion knows them as the Mac does. */
  declaredCapabilities?: unknown
}

function statusOf(e: CompanionEntry, linked: boolean): FleetInputs['status'] {
  if (e.local) return { connected: false, phase: 'idle', phaseLabel: MAC_CARD_WORDS }
  if (e.kind === 'bridge') return { connected: true, phase: 'connected', phaseLabel: ITSELF_WORDS }
  return linked
    ? { connected: true, phase: 'connected', phaseLabel: LINKED_WORDS }
    : { connected: false, phase: 'idle', phaseLabel: NOT_LINKED_WORDS }
}

/** Walnut's words for its leader ("your Mac", replication/leader-words.ts), as the caller gives them; the words as they are by default. */
export type LeaderWords = (text: string) => string
const asIs: LeaderWords = (t) => t

/** One host's card in the companion's view. */
export function companionCard(e: CompanionEntry, linked: boolean, now: number, words: LeaderWords = asIs): FleetHost {
  const plain = statusOf(e, linked)
  // The companion itself (kind 'bridge'): linked, but no placement may pick it, so it offers no tags.
  const tags = e.kind === 'bridge' ? undefined : e.declaredCapabilities
  const status = { ...plain, phaseLabel: words(plain.phaseLabel) }
  const card = withPlacement(buildFleetHost({
    host: e.host, label: e.local ? words('Your Mac') : e.label, local: e.local, kind: e.local ? 'local' : 'bridge', status,
    rttMs: null, profile: null, vitals: null, spendUsd: null, spendFrom: null, server: null, daemon: null,
    ...(tags !== undefined ? { declaredCapabilities: tags } : {}),
    now,
  }))
  return {
    ...card,
    seenBy: 'companion',
    sessions: { running: null, source: null, why: NO_READINGS },
    placement: { ...card.placement, longRunning: { ok: false, reasons: [`${NO_READINGS[0]!.toUpperCase()}${NO_READINGS.slice(1)}, so it cannot judge it.`] } },
    line: [`${card.label} (${e.host}): ${status.phaseLabel}`, can(card), 'the cloud companion\'s view, no readings'].filter(Boolean).join('; '),
  }
}

/** The tags a task picks the host by (the user's own, from config), as the plain card's line says them. */
function can(card: FleetHost): string {
  const w = card.capabilities ? capabilityWords(card.capabilities, { os: true }) : ''
  return w ? `can: ${w}` : ''
}

/** Every host but the Mac, in the companion's view (the Mac is named absent: companion-fleet-words.ts COMPANION_VIEW_NOTE). */
export function companionFleet(entries: CompanionEntry[], linked: (host: string) => boolean, now: number, words: LeaderWords = asIs): FleetHost[] {
  return entries.filter((e) => !e.local).map((e) => companionCard(e, linked(e.host), now, words))
}
