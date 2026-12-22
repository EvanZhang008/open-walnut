/**
 * The rule for the letters a host alert archives itself (ssh-cert-expiry, host-sign-in,
 * local-network-blocked, mac-battery-low, machine-stopped): still needed while an alert's episode holds the letter, settled once none
 * does. The alert archives its letter when its episode ends; this rule is what keeps that promise
 * when something opened the letter again afterwards, or the archive itself failed.
 *
 * 2026-11-29: a certificate letter was archived on renewal, then an agent's correction turn on it
 * (store.ts agentReply) put it back in the inbox, and it stayed there, unread, until it was closed
 * by hand a day later: its kind had no rule, so the sweep never looked at it again.
 *
 * Read by the letter sweep (sweep.ts) and by agentReply before it reopens an archived letter. Asks
 * only the alerts running in this process: with its own alert not running (a replica, the alert
 * turned off, the server still starting) a letter is kept, since nothing here knows its episode.
 */
import type { LetterRecord } from '../types.js';
import type { StillNeededRule } from './kind.js';
import type { ByLang } from './languages.js';
import { credentialAskLeft, type CredentialKind } from '../credential-ask.js';

export type LetterAlert = 'cert' | 'hostAuth' | 'localNetwork' | 'battery' | 'machineStop';

interface HoldsLetters { holdsLetter: (ref: { id: string; op?: string }) => Promise<boolean> }

let forTest: Partial<Record<LetterAlert, HoldsLetters | null>> | null = null;

/** Tests: the alerts "running" in this process, in place of the ones the server starts. */
export function setLetterAlertsForTest(alerts: Partial<Record<LetterAlert, HoldsLetters | null>> | null): void {
  forTest = alerts;
}

async function runningAlert(name: LetterAlert): Promise<HoldsLetters | null> {
  if (forTest) return forTest[name] ?? null;
  switch (name) {
    case 'cert': return (await import('../../hosts/ssh-cert-expiry-alert.js')).runningCertExpiryAlert();
    case 'hostAuth': return (await import('../../hosts/host-auth-alert.js')).runningHostAuthAlert();
    case 'localNetwork': return (await import('../../hosts/local-network-alert.js')).runningLocalNetworkAlert();
    case 'machineStop': return (await import('../../sessions/machine-stop.js')).runningMachineStops();
    case 'battery': return (await import('../../battery-alert.js')).runningBatteryAlert();
  }
}

/**
 * `own`: the alert that sends and archives this kind. `lends`: alerts whose episode may hold a
 * letter of this kind as well (a sign-in failure joined to the certificate letter, or the expiry told
 * in the sign-in letter that came first). `scope`: the part of a sign-in this kind asks; a letter of
 * it that other senders' asks folded into still asks for theirs once its own is done (store.ts
 * archiveAlertLetter narrows it), so it is kept for them.
 */
export function heldByAlert(own: LetterAlert, lends: readonly LetterAlert[], done: ByLang<string>,
  scope?: { host: string; kinds: readonly CredentialKind[] }): StillNeededRule {
  return {
    check: async (letter: LetterRecord, ctx) => {
      if (scope && letter.credentialAsk && credentialAskLeft(letter.credentialAsk, scope)) return null;
      const mine = await runningAlert(own);
      if (!mine) return null;
      const ref = { id: letter.id, ...(letter.createdByOp ? { op: letter.createdByOp } : {}) };
      for (const alert of [mine, ...await Promise.all(lends.map(runningAlert))]) {
        if (alert && await alert.holdsLetter(ref)) return null;
      }
      return done[ctx.lang];
    },
  };
}
