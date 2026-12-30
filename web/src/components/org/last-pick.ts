/**
 * The last press on a decision counts, also when the pick changes again before the server has answered: requests that
 * overlap could leave the agent with an earlier pick. One pick of a decision is on its way at a time, so they are filed
 * in the order they were pressed; one pressed meanwhile waits for it, and a newer one takes the place of one that waits.
 * One the server has already is not sent again. Kept by the decision, not by the card that draws it: a card drawn anew
 * goes on with it.
 */
interface Waiting { label: string; send: () => Promise<boolean>; done: (ok: boolean | Promise<boolean>) => void }
/** `behind`: the first press that waited for the one on its way. */
interface Going { waits: Waiting | null; behind?: Promise<boolean> }

const going = new Map<string, Going>();

/**
 * Sends the pick `label` on the decision `key`, after the one on its way. `stands`: the pick the server has at the press.
 * True: the pick stands, by this press or by a later one that took its place; false: this one and the later ones did not go,
 * said of the newest first and of each before it in turn, so what each put on the card comes off in that order.
 */
export function sendPick(key: string, label: string, stands: string | undefined, send: () => Promise<boolean>): Promise<boolean> {
  const now = going.get(key);
  if (!now) {
    const g: Going = { waits: null };
    going.set(key, g);
    return goOn(key, g, { label, send }, stands);
  }
  const before = now.waits;
  const mine = new Promise<boolean>((done) => { now.waits = { label, send, done }; });
  now.behind ??= mine;
  // Never sent: what became of the one in its place is what became of it.
  before?.done(mine);
  return mine;
}

async function goOn(key: string, g: Going, one: Pick<Waiting, 'label' | 'send'>, stands: string | undefined): Promise<boolean> {
  const ok = one.label === stands || await one.send().catch(() => false);
  const next = g.waits, behind = g.behind;
  g.waits = null;
  g.behind = undefined;
  if (!next) { going.delete(key); return ok; }
  next.done(goOn(key, g, next, ok ? one.label : stands));
  return ok || behind!;
}

/** A pick whose answer is out: the decision it is on, by its card (none: it stands alone), and the card's stay before it. */
export interface PickOut<T> { asks?: string; was: T }

/**
 * The answer on the pick `mine` came: it is out no more (`outs`, a list's, oldest first). False: a later pick of the same decision
 * stands over it, so refused it changes nothing on the card, and what stood before it is what stands before that one. The later one may
 * still wait for its paint as this answer comes, so sendPick has not seen it yet and cannot hold this answer back (2026-12-30: the
 * refusal put the older stay over the later pick, and the later one's own refusal then took the card's hold away, its "Not sent" with it).
 */
export function pickAnswered<T>(outs: PickOut<T>[], mine: PickOut<T>, ok: boolean): boolean {
  const at = outs.indexOf(mine);
  if (at < 0) return true;
  outs.splice(at, 1);
  const over = mine.asks ? outs.slice(at).find((o) => o.asks === mine.asks) : undefined;
  if (over && !ok) over.was = mine.was;
  return !over;
}
