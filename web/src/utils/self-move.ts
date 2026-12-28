/**
 * A page nobody is looking at moves itself to the build the server serves (`createSelfMove`), and
 * once it is looked at again it checks that everything stands where it stood (`checkSelfMove`).
 *
 * 2026-12-28: a window ran one old build through 46 deploys of a day, so not one of that day's fixes
 * reached its reader. A hidden page did reload itself until 2026-12-24, 20 seconds after it was
 * hidden: 54 times a day, and each time the list the reader came back to stood at its top. So:
 *  - a page in view never reloads itself, however long nobody touches it: no input is not nobody
 *    reading. It says a newer build is there (StaleBuildPill), and the reload is the reader's press;
 *  - a hidden one does only after AWAY_MS hidden without a break, at most once in GAP_MS, with nothing
 *    typed, recorded, spoken or open on it that a reload would end (self-move-page.ts `holds`), and
 *    only when the server answers right then that it serves another build;
 *  - the reader's place is written down before (`look`) and read again once he is back. A row he read that
 *    is on the page and stands elsewhere turns this off in this browser for the build that did it: the
 *    notice is all that is left, until his own reload brings a newer build. What only changed meanwhile
 *    (the row is gone, another window left the full screen) is no fault of the move and turns nothing off.
 *
 * To turn it on again by hand: `localStorage.removeItem('walnut.selfMove.off')`. There is no other switch.
 *
 * Any doubt means no move: storage that cannot keep the time of the last move, the note or the off
 * mark, a server that does not answer, a timer that ran out while the machine slept.
 */

/** Hidden this long without a break before the page may move. */
export const AWAY_MS = 10 * 60_000;
/** At most one move in this long, in one tab. */
export const GAP_MS = 2 * 60 * 60_000;
/** Held back by something, it looks again this much later while still hidden. */
export const RETRY_MS = 60_000;
/** A timer this late slept with the machine: the reader may be opening the lid, so it waits once more. */
export const WOKE_MS = 2 * 60_000;
/** Back in view, what was on screen has this long to stand where it stood (rows still being read). */
export const CHECK_MS = 10_000;
export const CHECK_EVERY_MS = 200;
/**
 * Nothing is judged sooner after the page is back. A hidden tab draws no frame, so a list fills and a chat
 * takes its late lines only then: at once, every place still stood where the restore put it.
 */
export const SETTLE_MS = 2_000;
/** A reload that did not happen in this long never will: its note is of no move. */
export const NEVER_LEFT_MS = 30_000;

/** localStorage: `{ at, why, build }` once the check failed on `build`. It holds while a page runs that build. */
export const SELF_MOVE_OFF_KEY = 'walnut.selfMove.off';
/** sessionStorage: when this tab moved last. */
export const SELF_MOVE_LAST_KEY = 'walnut.selfMove.last';
/** sessionStorage: what was on screen as this tab moved, until it is checked. */
export const SELF_MOVE_NOTE_KEY = 'walnut.selfMove.note';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The page's side: what keeps it from moving, what is on its screen, and what of that stands elsewhere. */
export interface SelfMovePage<Look = unknown> {
  /** Why it may not be reloaded now, in a few words; null: nothing would be lost. */
  holds: () => string | null;
  look: () => Look;
  /** What of `was` does not stand on the page now as it stood; null: all of it does. */
  moved: (was: Look) => Moved | null;
}

/** `lost`: it is on the page, elsewhere. Else it cannot be said: it is gone, changed meanwhile, or not drawn yet. */
export interface Moved { part: string; lost: boolean }

export interface SelfMoveDeps {
  hidden: () => boolean;
  onVisibility: (cb: () => void) => () => void;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  session: () => Store;
  local: () => Store;
  /** The build served now, asked of the server; null: no answer. */
  served: () => Promise<string | null>;
  page: SelfMovePage;
  /** The tab's own budget of automatic reloads, shared with the lost-file recovery. */
  count: () => 'reload' | 'give-up' | 'uncounted';
  reload: () => void;
  say: (level: 'info' | 'warn' | 'error', line: string, data?: Record<string, unknown>) => void;
}

/** Whether the move is off in this browser for a page that runs `running`, and why. Storage that cannot be read counts: it could not be turned off. */
export function selfMoveOff(local: () => Store, running: string | null): string | null {
  let raw: string | null;
  try { raw = local().getItem(SELF_MOVE_OFF_KEY); } catch { return 'storage'; }
  if (raw === null) return null;
  try {
    const off = JSON.parse(raw) as { why?: unknown; build?: unknown };
    // The fault was that build's own: another one, the reader's reload brought it, tries again.
    return typeof off.build === 'string' && off.build !== running ? null : String(off.why ?? 'off');
  } catch { return 'off'; }
}

const offListeners = new Set<() => void>();
/** Told when this page turned the move off. Returns the unsubscribe. */
export function onSelfMoveOff(cb: () => void): () => void {
  offListeners.add(cb);
  return () => { offListeners.delete(cb); };
}

/** Written and read back: a value a browser drops without a word is not kept. */
function keep(store: () => Store, key: string, value: string): boolean {
  try { store().setItem(key, value); return store().getItem(key) === value; } catch { return false; }
}
function drop(store: () => Store, key: string): void {
  try { store().removeItem(key); } catch { /* storage off: nothing is kept there */ }
}

export interface SelfMove {
  /** The server serves another build than `running`. */
  behind: (running: string) => void;
  /** The page runs the build served. */
  current: () => void;
  stop: () => void;
}

export function createSelfMove(d: SelfMoveDeps): SelfMove {
  let running: string | null = null;
  let hiddenSince: number | null = d.hidden() ? d.now() : null;
  let timer: unknown = null;
  let trying = false;
  let stopped = false;
  /** The reason said last: a page held for hours by one draft says so once. */
  let said: string | null = null;

  const disarm = () => { if (timer !== null) { d.clearTimeout(timer); timer = null; } };
  const arm = (ms: number) => {
    disarm();
    const due = d.now() + ms;
    timer = d.setTimeout(() => {
      timer = null;
      if (d.now() - due > WOKE_MS) { arm(RETRY_MS); return; }
      void attempt();
    }, ms);
  };
  /** The wait still to go, from how long it has been hidden. */
  const plan = () => {
    if (stopped || running === null || hiddenSince === null || trying) return;
    arm(Math.max(0, AWAY_MS - (d.now() - hiddenSince)));
  };

  /** Everything but the server's word. */
  const whyNot = (): string | null => {
    if (stopped || running === null) return 'no newer build';
    if (!d.hidden() || hiddenSince === null) return 'in view';
    if (d.now() - hiddenSince < AWAY_MS) return 'hidden too short';
    if (selfMoveOff(d.local, running) !== null) return 'turned off';
    let last: string | null;
    try { last = d.session().getItem(SELF_MOVE_LAST_KEY); } catch { return 'storage'; }
    // A time ahead of the clock (it was set back) is no time to wait for.
    const since = last === null ? null : d.now() - Number(last);
    if (since !== null && since >= 0 && since < GAP_MS) return 'moved lately';
    return d.page.holds();
  };
  const heldBy = (why: string) => {
    if (why !== said) { said = why; d.say('info', 'a newer build is served; this hidden page does not move to it yet', { why, running }); }
    // Shown again, or off: nothing to look for until it is hidden, or loaded, again.
    if (d.hidden() && why !== 'turned off' && why !== 'no newer build') arm(RETRY_MS);
  };

  const attempt = async () => {
    if (trying) return;
    trying = true;
    let why: string | null = null;
    try {
      why = whyNot();
      if (why) return;
      const from = running!;
      const served = await d.served().catch(() => null);
      if (!served) { why = 'the server does not answer'; return; }
      if (served === from) { why = 'no newer build'; return; }
      // The reader may have come back, or a dictation begun, while the server answered.
      why = whyNot();
      if (why) return;
      if (!keep(d.session, SELF_MOVE_NOTE_KEY, JSON.stringify({ at: d.now(), from, to: served, look: d.page.look() }))) { why = 'storage'; return; }
      if (!keep(d.session, SELF_MOVE_LAST_KEY, String(d.now())) || d.count() !== 'reload') { drop(d.session, SELF_MOVE_NOTE_KEY); why = 'storage'; return; }
      d.say('warn', 'this hidden page moves itself to the build served', { from, to: served, hiddenMs: d.now() - hiddenSince! });
      d.reload();
      timer = d.setTimeout(() => { timer = null; drop(d.session, SELF_MOVE_NOTE_KEY); }, NEVER_LEFT_MS);
    } catch (err) {
      // A look that failed: it stays as it is.
      drop(d.session, SELF_MOVE_NOTE_KEY);
      why = `failed: ${String((err as Error)?.message ?? err)}`;
    } finally {
      trying = false;
      if (why && !stopped) heldBy(why);
    }
  };

  const offVisibility = d.onVisibility(() => {
    if (d.hidden()) { hiddenSince ??= d.now(); plan(); }
    else { hiddenSince = null; said = null; disarm(); }
  });

  return {
    behind: (now) => {
      const first = running === null;
      running = now;
      // A later build of a deploy storm keeps the wait under way.
      if (first || timer === null) plan();
    },
    current: () => { running = null; said = null; disarm(); },
    stop: () => { stopped = true; disarm(); offVisibility(); },
  };
}

export interface CheckDeps extends Pick<SelfMoveDeps, 'hidden' | 'onVisibility' | 'now' | 'setTimeout' | 'clearTimeout' | 'session' | 'local' | 'page' | 'say'> {
  /** The build this page runs. */
  running: () => string | null;
  /** The reader's own first input (a press, a key, a wheel, a touch): from there on the page is where he puts it. */
  onInput: (cb: () => void) => () => void;
}

/** On the page a self-move loaded: once it is in view, whether it stands as the page before did. Returns the stop. */
export function checkSelfMove(d: CheckDeps): () => void {
  let note: { from: string; to: string; look: unknown };
  try {
    const raw = d.session().getItem(SELF_MOVE_NOTE_KEY);
    if (raw === null) return () => {};
    note = JSON.parse(raw) as typeof note;
  } catch { drop(d.session, SELF_MOVE_NOTE_KEY); return () => {}; }

  let timer: unknown = null;
  let done = false;
  let shownAt: number | null = null;
  const offs: Array<() => void> = [];
  const stop = () => {
    done = true;
    if (timer !== null) d.clearTimeout(timer);
    for (const off of offs.splice(0)) off();
  };
  /** `early`: the reader took the page in hand before it had settled. */
  const judge = (moved: Moved | null, early = false) => {
    if (done) return;
    stop();
    drop(d.session, SELF_MOVE_NOTE_KEY);
    const data = { from: note.from, to: note.to, afterMs: d.now() - shownAt!, ...(moved ? { moved: moved.part } : {}) };
    if (early || (moved && !moved.lost)) { d.say('info', 'moved to a newer build by itself; whether everything stands where it stood cannot be said', { ...data, early }); return; }
    if (!moved) { d.say('info', 'moved to a newer build by itself; everything stands where it stood', data); return; }
    const kept = keep(d.local, SELF_MOVE_OFF_KEY, JSON.stringify({ at: new Date(d.now()).toISOString(), why: moved.part, build: d.running() ?? note.to, from: note.from }));
    d.say('error', 'moved to a newer build by itself and did not come back as it was: turned off in this browser for this build', { ...data, kept, key: SELF_MOVE_OFF_KEY });
    for (const cb of [...offListeners]) cb();
  };
  const movedNow = (): Moved | null => {
    try { return d.page.moved(note.look); } catch (err) { return { part: `the check failed: ${String((err as Error)?.message ?? err)}`, lost: false }; }
  };
  const look = () => {
    timer = null;
    const moved = movedNow();
    if (moved === null || d.now() - shownAt! >= CHECK_MS) judge(moved);
    else timer = d.setTimeout(look, CHECK_EVERY_MS);
  };
  const begin = () => {
    if (done) return;
    if (d.hidden()) { shownAt = null; if (timer !== null) { d.clearTimeout(timer); timer = null; } return; }
    if (shownAt !== null) return;
    shownAt = d.now();
    timer = d.setTimeout(look, SETTLE_MS);
  };
  offs.push(d.onVisibility(begin), d.onInput(() => {
    if (shownAt !== null) judge(movedNow(), d.now() - shownAt < SETTLE_MS);
  }));
  begin();
  return stop;
}
