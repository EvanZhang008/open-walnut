/**
 * His message filed as reading nothing before it (ThreadMessage.readsNothing, threads-model.ts
 * readsNothingNow), read only while threads_reply_is_card is in force (review round 3, S3): every
 * place that skips such a message as a receipt, or honours it, asks readsNothing here, so data written
 * while the switch was on reads as today once it is off. Each side hands its reader of the switch in
 * (setReadsNothingRead): the server's (reply-is-card-switch.ts replyIsCardNow), the web's experiment
 * flags (web/src/components/org/reads-nothing-switch.ts). Pure but for that reader; no imports: the
 * web bundles it through thread-view.ts. Guard: tests/core/org/thread-reaction-readers-guard.test.ts.
 */

let inForce: () => boolean = () => false;

/** Where the switch is read: the server and the web each hand theirs in. */
export function setReadsNothingRead(fn: () => boolean): void {
  inForce = fn;
}

/** `m` was filed as reading nothing before it, and the switch that wrote the mark is in force now. */
export function readsNothing(m: { readsNothing?: boolean }): boolean {
  return m.readsNothing === true && inForce();
}
