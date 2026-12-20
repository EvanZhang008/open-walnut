/**
 * The words of the cloud companion's view of the fleet (companion-fleet.ts), dependency-free so the
 * fleet ops (ops/transfer.ts fleetOutcome) say them without loading the fleet model.
 */
export const LINKED_WORDS = 'linked to the cloud companion'
export const NOT_LINKED_WORDS = 'not linked to the cloud companion (may still be up)'
export const MAC_CARD_WORDS = 'not read by the cloud companion: your Mac gives its own card once it answers'
export const ITSELF_WORDS = 'the cloud companion itself'
export const NO_READINGS = 'the cloud companion reads no host\'s vitals, sessions or Walnut server'
/** What a list or a card in the companion's view says beside it (ops/transfer.ts fleetOutcome). */
export const COMPANION_VIEW_NOTE = 'This is the cloud companion\'s view: it sees only whether each host is linked to it now, and no readings; '
  + 'a host not linked to it may still be up. Your Mac (__local__) is not listed: its own card is the Mac\'s to give once it answers.'
