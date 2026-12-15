import { defineCapability } from './manifest.js'

/**
 * The box keeps the approval asks of a host it leads (src/core/approvals/led-asks.ts): while the
 * Mac is away and this box leads a host (`backup-leader`), an `approval_request` a session on that
 * host makes is created in this box's own store (`local/led-asks.json`), with an id whose shape
 * names this box as its owner (approval-owner.ts). The phone lists and answers it here, by the same
 * person check the Mac's route makes, and the host's waiting command reads and spends the answer
 * here. An ask's owner never changes: the Mac never answers one of these, and this box never
 * serves or decides one of the Mac's.
 *
 * Off on every box until it names it, and it acts only with the `companion_owns_asks` experiment
 * on and a Mac that drains the journal kind the hand-back uses (led-asks.ts). It opens no door and
 * mounts no route of its own: the asks come over the host's bridge (`bridge-door`), the phone's
 * calls over /api/v1 with its device token. Its one job (`led-ask-ring`) rings the phones for a
 * new led ask (approvals/notify.ts), from the box's copy of the Mac's phone rows and with an APNs
 * key of the box's own; with no key it sends nothing.
 */
export const leadApprovals = defineCapability({
  name: 'lead-approvals',
  summary: 'While it leads a host, it keeps the approvals that host\'s sessions ask for, and the phone answers them here.',
  companionDefault: false,
  jobs: ['led-ask-ring'],
  doors: [],
  routes: [],
  reads: [
    'src/core/approvals/led-asks.ts',
  ],
})
