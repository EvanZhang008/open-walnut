/**
 * The words for a gate a send from another machine cannot pass (review round 4, M1), said by what the person can do
 * about it. A plugin that sends to the person's accounts runs on another machine only while the leader can count each
 * of its sends once (backend-leader-sends.ts leaderSendGate): the leader switch's write permission does the counting.
 *   `not-set-up`  there is no write permission here: the leader switch is not set up (docs/reference/leader-switch.md,
 *                 "Setting it up": the experiment, the standby folder, the `leader_switch` section, the witnesses).
 *   `waiting`     it is set up, but the permission is not held now (the witnesses are not reached, a handover is under way).
 *   `trial`       a trial of a move: the move is not finished.
 * Pure: the route, the view and the replica's refusal all say the same sentences.
 */

export type SendGateWhy = 'not-set-up' | 'waiting' | 'trial'

export const LEADER_SWITCH_DOC_URL = 'https://github.com/EvanZhang008/open-walnut/blob/main/docs/reference/leader-switch.md#setting-it-up'

export interface SendGateWords {
  words: string
  /** Where the steps are written, only for a gate that needs something set up. */
  link?: { label: string; href: string }
}

export function sendGateWords(why: SendGateWhy, pluginName: string): SendGateWords {
  if (why === 'not-set-up') {
    return {
      words: `${pluginName} can run on another machine once the leader switch is set up: it is what lets Walnut count each send once, so nothing is sent twice.`,
      link: { label: 'How to set up the leader switch', href: LEADER_SWITCH_DOC_URL },
    }
  }
  if (why === 'waiting') return { words: 'Waiting for Walnut to reach the machines that confirm it can send, then try again.' }
  return { words: 'Finish moving Walnut, then try again.' }
}

/** The short line a greyed machine carries in the menu, the same for every reason (the note under the menu says which). */
export function sendGateMenuWords(_why: SendGateWhy): string {
  return "Unavailable: Walnut can't prevent duplicate sends from a second machine right now."
}

/** The refusal of a pick (a PUT): what cannot happen, then what to do. */
export function sendGateRefusal(why: SendGateWhy, pluginName: string, host: string): string {
  return `${pluginName} cannot run on ${host} yet. ${sendGateWords(why, pluginName).words}`
}
