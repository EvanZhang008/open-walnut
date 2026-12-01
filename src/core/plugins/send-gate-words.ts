/**
 * The words for a gate a send from another machine cannot pass (review round 4, M1), said by what the person can do
 * about it. A plugin that sends to the person's accounts runs on another machine only while the leader can count each
 * of its sends once (backend-leader-sends.ts leaderSendGate): the leader switch's write permission does the counting when
 * it is set up, and a leader with none counts them itself (leader/switch/local-sends.ts), so nothing needs setting up.
 *   `waiting`     the leader switch is set up, but the permission is not held now (the witnesses are not reached, a handover is under way).
 *   `trial`       a trial of a move: the move is not finished.
 *   `isolated`    this Walnut runs on a copy of the person's data and never changes their accounts.
 * Pure: the route, the view and the replica's refusal all say the same sentences.
 */

export type SendGateWhy = 'waiting' | 'trial' | 'isolated'

export interface SendGateWords {
  words: string
}

export function sendGateWords(why: SendGateWhy, _pluginName: string): SendGateWords {
  if (why === 'waiting') return { words: 'Waiting for Walnut to reach the machines that confirm it can send, then try again.' }
  if (why === 'isolated') return { words: 'This Walnut is a test copy of your data and never changes your real accounts, so it cannot count a send from another machine.' }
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
