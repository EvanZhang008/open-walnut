/**
 * A page nobody is looking at moves itself to the build the server serves (`createSelfMove`), and
 * once it is looked at again it checks that everything stands where it stood (`checkSelfMove`).
 *
 * 2026-12-28: a window ran one old build through 46 deploys of a day, so not one of that day's fixes
 * reached its reader. A hidden page did reload itself until 2026-12-24, 20 seconds after it was
 * hidden: 54 times a day, and each time the list the reader came back to stood at its top. So:
 *  - a page in view says a newer build is there (StaleBuildPill), and the reload is the reader's press. By
 *    itself it moves only once he is away: IDLE_MS with no key, pointer, wheel or touch in it while it has
 *    the keyboard the whole time. A window without the keyboard may stand beside the one he works in, or be
 *    covered by it: nothing in the page tells the two apart, so it stays however long that is;
 *  - a hidden one does only after AWAY_MS hidden without a break. Both only with nothing typed, recorded,
 *    spoken or open on it that a reload would end (self-move-page.ts `holds`), and only when the server
 *    answers right then that it serves another build. Those are the only limits in time: a page counts its
 *    own, so a tab nobody looks at moves again after AWAY_MS at the soonest, and follows each deploy;
 *  - a reload for a build that brought the old one again is not made a second time for that build: nothing
 *    else ends that loop. Another build served, or one that comes with the reader's own reload, ends the wait;
 *  - the reader's place is written down before (`look`) and read again once he is back. Moved again
 *    before he was, the place written down first is the one judged: the page in between was drawn only in
 *    part, and nobody saw it. Anything of it that stands elsewhere or is not there turns this off in this
 *    window, and in the browser for the build that did it: the notice is all that is left, until his own
 *    reload brings a newer build. Only a row that is gone from its list, which cannot be judged, does not.
 *
 * One switch for every window (`SELF_MOVE_SWITCH_KEY`), an entry of the prefs the server keeps, so it is one
 * place for every browser and device. The server is asked for it right before each move, never a copy in the
 * browser: turned off, no window that is open moves from then on, whether or not a push reached it, and with
 * no reload. An answer that does not come counts as off. Where nobody set it, SELF_MOVE_DEFAULT holds:
 * off since 2026-12-30, when both of the first two moves in real use came back with a chat's row away from
 * where it was read for the first seconds. Off, the notice and the reader's own reload are all there is.
 *   off: curl -X PUT <server>/api/ui-prefs -H 'Content-Type: application/json' -d '{"prefs":{"open-walnut-self-move":{"v":"off","ts":<now, ms>}}}'
 *
 * To turn it on again by hand after a failed check: remove `walnut.selfMove.off` from localStorage and sessionStorage.
 *
 * Any doubt means no move: storage that cannot keep what the last move was, the note or the off
 * mark, a server that does not answer, a timer that ran out while the machine slept.
 */

/**
 * Hidden this long without a break before the page may move. Our own number: most trips to another tab or
 * app end within it, and the few seconds a load takes are then unlikely to be the ones he comes back in.
 */
export const AWAY_MS = 10 * 60_000;
/**
 * In view and with the keyboard, this long without an input before he counts as away. Our own number, six
 * times the hidden one: he may read or listen without a touch, and a load in view would be seen.
 */
export const IDLE_MS = 60 * 60_000;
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
/** A reload that did not happen in this long never will: the note is again what it was before. */
export const NEVER_LEFT_MS = 30_000;

/** localStorage, and this tab's sessionStorage: `{ at, why, build }` once the check failed on `build`. It holds while a page runs that build. */
export const SELF_MOVE_OFF_KEY = 'walnut.selfMove.off';
/** The switch's entry in the server's prefs (/api/ui-prefs): `on` or `off`. ui-prefs-sync.ts brings a copy to localStorage at a page's start, read for the report alone. */
export const SELF_MOVE_SWITCH_KEY = 'open-walnut-self-move';
/** Whether windows move themselves while the switch was never set. This one line turns it on, or off, for everyone. */
export const SELF_MOVE_DEFAULT = false;
/** sessionStorage: `{ from, to }`, the builds of this tab's last move, until a page of it runs another than `from`. */
export const SELF_MOVE_LAST_KEY = 'walnut.selfMove.last';
/**
 * sessionStorage: `{ at, from, to, look }`, what was on screen as this tab moved, until it is checked.
 * Over several moves nobody looked between, `at`, `from` and `look` are the first one's and `to` the last one's.
 */
export const SELF_MOVE_NOTE_KEY = 'walnut.selfMove.note';

/** He is here, or has not been away for long enough: no reason worth a line in the log. */
const HERE = 'in view';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The page's side: what keeps it from moving, what is on its screen, and what of that stands elsewhere. */
export interface SelfMovePage<Look = unknown> {
  /** Why it may not be reloaded now, in a few words; null: nothing would be lost. */
  holds: () => string | null;
  look: () => Look;
  /** Writes down what this window shows of the stores all windows share, for the page that comes (window-own.ts). Throws when it is not kept. Returns the undo. */
  leave: () => () => void;
  /** What of `was` does not stand on the page now as it stood; null: all of it does. */
  moved: (was: Look) => Moved | null;
}

/** `lost`: it is on the page, elsewhere. Else it cannot be said: it is gone, changed meanwhile, or not drawn yet. */
export interface Moved { part: string; lost: boolean; /** How far it stands from where it stood, px, where that is known. */ px?: number }

export interface SelfMoveDeps {
  hidden: () => boolean;
  onVisibility: (cb: () => void) => () => void;
  /** This window has the keyboard. */
  focused: () => boolean;
  /** Each key, pointer, wheel and touch in the page, and each time the window gets or loses the keyboard. Heard only while a newer build is served. */
  onActivity: (cb: () => void) => () => void;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (id: unknown) => void;
  session: () => Store;
  local: () => Store;
  /** The build served now, asked of the server; null: no answer. */
  served: () => Promise<string | null>;
  /** What the server keeps for the switch now; null: nothing. Throws when it does not answer. */
  switched: () => Promise<string | null>;
  page: SelfMovePage;
  /** The tab's own budget of automatic reloads, shared with the lost-file recovery. */
  count: () => 'reload' | 'give-up' | 'uncounted';
  reload: () => void;
  say: (level: 'info' | 'warn' | 'error', line: string, data?: Record<string, unknown>) => void;
}

/** What the switch says: `v` as the server keeps it (null: never set, or taken back). Only `on` is on: a word nobody knows is no yes. */
export const switchSays = (v: string | null, byDefault: boolean = SELF_MOVE_DEFAULT): boolean => (v === null ? byDefault : v === 'on');

/** For the report (window-report.ts): whether this window moves itself, as far as the page knows without asking. */
export function selfMoveOff(local: () => Store, running: string | null): string | null {
  try { if (!switchSays(local().getItem(SELF_MOVE_SWITCH_KEY))) return 'switched off'; } catch { return 'storage'; }
  return turnedOffHere(local, running);
}

/** Whether a failed check turned the move off in this browser for a page that runs `running`, and why. Storage that cannot be read counts: it could not be turned off. */
export function turnedOffHere(local: () => Store, running: string | null): string | null {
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
/** Undoes `wrote`, unless the key holds something else by now: a note checked meanwhile stays gone. */
function putBack(store: () => Store, key: string, wrote: string, before: string | null): void {
  try { if (store().getItem(key) !== wrote) return; } catch { return; }
  if (before === null || !keep(store, key, before)) drop(store, key);
}
/** The fields of a kept value; none of what is no JSON. */
function parsed(raw: string | null): Record<string, unknown> {
  try { return (JSON.parse(raw ?? 'null') as Record<string, unknown> | null) ?? {}; } catch { return {}; }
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
  /** The last input while in view, or when its wait began. */
  let quietSince = d.now();
  let offActivity: (() => void) | null = null;
  let timer: unknown = null;
  let trying = false;
  /** The wait for a reload under way: no other is begun beside it. */
  let leaving: unknown = null;
  let stopped = false;
  /** The reason said last: a page held for hours by one draft says so once. */
  let said: string | null = null;

  const hear = (on: boolean) => {
    if (on === (offActivity !== null)) return;
    if (!on) { offActivity!(); offActivity = null; return; }
    quietSince = d.now();
    // One number, nothing else: this runs at every move of the pointer.
    offActivity = d.onActivity(() => { quietSince = d.now(); });
  };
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
  /** How long until he counts as away, were nothing to happen meanwhile: 0 once he does. */
  const wait = (): number => Math.max(0, hiddenSince !== null ? AWAY_MS - (d.now() - hiddenSince) : IDLE_MS - (d.now() - quietSince));
  /** The wait still to go, and `atLeast` this long. */
  const plan = (atLeast = 0) => {
    if (stopped || running === null || trying || leaving !== null) return;
    arm(Math.max(atLeast, wait()));
  };

  /** Everything but the server's word; with it (`to`, the build it serves), whether that one was tried. */
  const whyNot = (to?: string): string | null => {
    if (stopped || running === null) return 'no newer build';
    if (d.hidden() !== (hiddenSince !== null) || wait() > 0) return HERE;
    if (hiddenSince === null && !d.focused()) { quietSince = d.now(); return HERE; }
    // In this tab too: another window's failure on another build writes over the browser's one mark.
    if ((turnedOffHere(d.local, running) ?? turnedOffHere(d.session, running)) !== null) return 'turned off';
    let last: string | null;
    try { last = d.session().getItem(SELF_MOVE_LAST_KEY); } catch { return 'storage'; }
    const { from, to: tried } = parsed(last);
    if (to !== undefined && from === running && tried === to) return 'the last move to it changed nothing';
    return d.page.holds();
  };
  const heldBy = (why: string) => {
    if (why === HERE) { plan(RETRY_MS); return; }
    if (why !== said) { said = why; d.say('info', 'a newer build is served; this page nobody uses does not move to it yet', { why, running, hidden: d.hidden() }); }
    // Off: nothing to look for until it is hidden, shown or loaded again. The build served tried
    // already: only another one changes that, and `behind` tells of it, so the server is not asked each minute.
    if (!['turned off', 'switched off', 'no newer build', 'the last move to it changed nothing'].includes(why)) arm(RETRY_MS);
  };

  const attempt = async () => {
    if (trying) return;
    trying = true;
    let why: string | null = null;
    let undo = () => {};
    try {
      why = whyNot();
      if (why) return;
      const from = running!;
      // First, and alone: while it is off this is all a window asks for.
      const on = await d.switched().then((v) => switchSays(v), () => false);
      if (!on) { why = 'switched off'; return; }
      const served = await d.served().catch(() => null);
      if (!served) { why = 'the server does not answer'; return; }
      if (served === from) { why = 'no newer build'; return; }
      // The reader may have come back, or a dictation begun, while the server answered.
      why = whyNot(served);
      if (why) return;
      const before = d.session().getItem(SELF_MOVE_NOTE_KEY);
      const unchecked = parsed(before);
      const note = JSON.stringify(unchecked.look !== undefined ? { ...unchecked, to: served } : { at: d.now(), from, to: served, look: d.page.look() });
      if (!keep(d.session, SELF_MOVE_NOTE_KEY, note)) { why = 'storage'; return; }
      const putNoteBack = () => putBack(d.session, SELF_MOVE_NOTE_KEY, note, before);
      undo = putNoteBack;
      const stay = d.page.leave();
      undo = () => { stay(); putNoteBack(); };
      if (d.count() !== 'reload' || !keep(d.session, SELF_MOVE_LAST_KEY, JSON.stringify({ from, to: served }))) { undo(); why = 'storage'; return; }
      d.say('warn', 'this page nobody uses moves itself to the build served', { from, to: served, hidden: hiddenSince !== null, awayMs: d.now() - (hiddenSince ?? quietSince) });
      d.reload();
      // Another build may have been served meanwhile. Not at once: this timer too may have slept with the machine.
      leaving = d.setTimeout(() => { leaving = null; undo(); plan(RETRY_MS); }, NEVER_LEFT_MS);
    } catch (err) {
      // A look that failed: it stays as it is.
      undo();
      why = `failed: ${String((err as Error)?.message ?? err)}`;
    } finally {
      trying = false;
      if (why && !stopped) heldBy(why);
    }
  };

  const offVisibility = d.onVisibility(() => {
    if (d.hidden()) hiddenSince ??= d.now();
    else { hiddenSince = null; quietSince = d.now(); said = null; }
    plan();
  });

  return {
    behind: (now) => {
      const first = running === null;
      running = now;
      hear(true);
      // A later build of a deploy storm keeps the wait under way.
      if (first || timer === null) plan();
    },
    current: () => { running = null; said = null; disarm(); hear(false); },
    stop: () => { stopped = true; disarm(); hear(false); if (leaving !== null) d.clearTimeout(leaving); offVisibility(); },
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
  // The last move brought another build: it is no reason against one, if the tab ever runs the old one again.
  try {
    const last = d.session().getItem(SELF_MOVE_LAST_KEY), running = d.running();
    if (last !== null && running !== null && parsed(last).from !== running) drop(d.session, SELF_MOVE_LAST_KEY);
  } catch { /* storage off: the move reads it too, and does not move */ }
  let note: { from: string; to: string; look: unknown };
  try {
    const raw = d.session().getItem(SELF_MOVE_NOTE_KEY);
    if (raw === null) return () => {};
    note = JSON.parse(raw) as typeof note;
  } catch { drop(d.session, SELF_MOVE_NOTE_KEY); return () => {}; }

  /** This page began about now. */
  const loadedAt = d.now();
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
    const data = { from: note.from, to: note.to, afterMs: d.now() - shownAt!, hiddenAfterMs: shownAt! - loadedAt, ...(moved ? { moved: moved.part } : {}), ...(moved?.px !== undefined ? { px: moved.px } : {}) };
    if (early || (moved && !moved.lost)) { d.say('info', 'moved to a newer build by itself; whether everything stands where it stood cannot be said', { ...data, early }); return; }
    if (!moved) { d.say('info', 'moved to a newer build by itself; everything stands where it stood', data); return; }
    const mark = JSON.stringify({ at: new Date(d.now()).toISOString(), why: moved.part, build: d.running() ?? note.to, from: note.from });
    const here = keep(d.session, SELF_MOVE_OFF_KEY, mark), kept = keep(d.local, SELF_MOVE_OFF_KEY, mark) || here;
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
