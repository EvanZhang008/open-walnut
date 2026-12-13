/**
 * When the console mounts and what the page shows before it (main.tsx wires it to React).
 *
 * A start never waits on the server for its first paint. 2026-12-12: the Mac app opened right
 * after a wake from hibernate, with the server's event loop stalling for seconds at a time; the
 * window sat on the launch logo for 34 s, and with every answer slower than the sign-in probe's
 * 5 s deadline a start never got past "Sign in to Walnut". So:
 *
 *   - Only an answer decides the sign-in (api/sign-in-gate.ts). No answer (a timeout, a network
 *     error, a 5xx) is a slow or away server: the page keeps what this browser's last answer
 *     said and asks again, each time with a longer deadline (PROBE_DEADLINES_MS). A browser
 *     last told "signed in" mounts the console at once; one last refused shows the sign-in page
 *     with its "did not answer" line and Try again (spec D5); one never answered keeps the launch
 *     logo of index.html, with the same "did not answer" words under it once it has waited
 *     NO_ANSWER_WORDS_MS, gone at the first answer.
 *   - A refusal heard at any time (this probe, any request, the socket) takes the console down at
 *     once (main.tsx leaveConsoleIfSignedOut), and this browser's last answer becomes "sign-in",
 *     as it does when the person signs this browser out (OwnDeviceSignOut.tsx): the next start
 *     shows the sign-in page while it asks, never the stored console.
 *   - The mount waits only for MOUNT_WAITS: the app's own code and stylesheets. The user's prefs
 *     and drafts start from this browser's copy, and the server's are applied when they answer
 *     (ui-prefs-sync.ts, draft-mirror.ts). tests/web/console-boot-waits.test.ts lists every
 *     request a start makes before its mount and fails on a new wait.
 *   - One start has no copy to draw from: a first run (this browser was not last told "signed
 *     in", and holds no pref of the user's). It waits for the gate's answer in any case, so it
 *     reads the prefs next, before its render (FIRST_RUN_WAITS, at most BOOT_TIMEOUT_MS), and
 *     is drawn once when they answer in that time; past it, it is drawn on defaults and the
 *     late read applies as on any start. 2026-12-12: always drawn on defaults, it was mounted
 *     a second time when the prefs answered a moment later, and /open-ref lost the reference
 *     its first mount had taken off the address (url-taken.ts).
 * */
import type { ComponentType } from 'react';
import { lastSignInAnswer, rememberSignInAnswer, resolveSignInGate, type SignInGate } from './api/sign-in-gate';
import { getUnpairedState, subscribeUnpaired } from './api/unpaired';
import { initDraftSync } from './utils/drafts';
import { hasStoredPrefs, initUiPrefsSync } from './utils/ui-prefs-sync';

/** Each probe's deadline in turn; past the list, the last one again. A server that answers in 8 s gets in on the second ask. */
export const PROBE_DEADLINES_MS: readonly number[] = [5_000, 10_000, 20_000, 30_000];
/** The pause between a probe with no answer and the next. */
export const REPROBE_WAIT_MS = 4_000;
/** A browser with no last answer says the server did not answer once it has waited this long. */
export const NO_ANSWER_WORDS_MS = 10_000;

/** What let the console mount: this browser's stored "signed in", or the gate's answer to this start. */
export type BootStart = 'stored-answer' | 'server-answer';

export interface SignInGateHost {
  /** Mount the console (main.tsx bootApp). Called at most once by this module. */
  boot(start: BootStart): void;
  /** Show the sign-in page alone; `probeFailed`: with its "did not answer" line and Try again. */
  showSignIn(probeFailed: boolean): void;
  /** The launch logo's line: the server has not answered yet (true), or it has (false). */
  noAnswerWords(shown: boolean): void;
  /** A `#pair=` code (or one kept from a trade that got no answer) is being traded: never boot before its answer. */
  pairing: boolean;
}

export interface SignInGateRun {
  /** Ask again now (the sign-in page's Try again). */
  retry(): Promise<void>;
}

interface GateDeps {
  resolve: (timeoutMs: number) => Promise<SignInGate>;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
}

const realDeps: GateDeps = {
  resolve: resolveSignInGate,
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

export function startSignInGate(host: SignInGateHost, deps: GateDeps = realDeps): SignInGateRun {
  let booted = false;
  let attempt = 0;
  let asking: Promise<void> | null = null;
  let timer: unknown = null;
  let answered = false;
  let words = false;
  const boot = (start: BootStart) => {
    if (booted) return;
    booted = true;
    host.boot(start);
  };
  const heard = () => {
    answered = true;
    if (words) { words = false; host.noAnswerWords(false); }
  };
  // A refusal from anywhere is this browser's answer now: the next start shows the sign-in page
  // while it asks, and a probe with no answer keeps it there. Before the console is up, this page
  // shows the sign-in page at once (after it, main.tsx leaveConsoleIfSignedOut takes it down).
  subscribeUnpaired(() => {
    if (getUnpairedState() === 'ok') return;
    rememberSignInAnswer('sign-in');
    if (!booted) { heard(); host.showSignIn(false); }
  });
  const again = () => { timer = deps.setTimer(() => { timer = null; void ask(); }, REPROBE_WAIT_MS); };

  const ask = (): Promise<void> => {
    if (asking) return asking;
    if (timer !== null) { deps.clearTimer(timer); timer = null; }
    const deadline = PROBE_DEADLINES_MS[Math.min(attempt, PROBE_DEADLINES_MS.length - 1)]!;
    attempt++;
    asking = deps.resolve(deadline).then((gate) => {
      asking = null;
      if (gate !== 'probe-failed') heard();
      if (gate === 'app') { rememberSignInAnswer('app'); boot('server-answer'); return; }
      if (gate === 'sign-in') {
        rememberSignInAnswer('sign-in');
        // A console already up goes through the refusal's own listener (main.tsx).
        if (!booted) host.showSignIn(false);
        return;
      }
      // No answer: the page keeps what it shows; a browser last refused says the server did not answer.
      if (!booted && lastSignInAnswer() === 'sign-in') host.showSignIn(true);
      again();
    }, () => { asking = null; again(); });
    return asking;
  };

  const known = lastSignInAnswer();
  // After the caller's module has run to its end (main.tsx declares what bootApp uses below this call).
  if (!host.pairing && known === 'app') queueMicrotask(() => boot('stored-answer'));
  // A browser last refused shows the sign-in page while it asks (with its "did not answer" line
  // once a probe gets no answer).
  if (!host.pairing && known === 'sign-in') host.showSignIn(false);
  if (known === null) {
    deps.setTimer(() => {
      if (answered || booted) return;
      words = true;
      host.noAnswerWords(true);
    }, NO_ANSWER_WORDS_MS);
  }
  void ask();
  return { retry: ask };
}

/** Everything the console's first render waits for, by name: the app's own code, never an answer from the server. */
export const MOUNT_WAITS = ['app code and stylesheets'] as const;
/** What a first run waits for besides (it has heard the server once already, and holds no pref to draw from). */
export const FIRST_RUN_WAITS = ['the user\'s prefs, at most BOOT_TIMEOUT_MS'] as const;

/**
 * Start the prefs and drafts sync without waiting for the server, and resolve with the app's
 * shell once its code is in. Both syncs install their storage hooks before this returns, so every
 * write the first render makes is seen; the server's copies arrive through their late paths.
 * `start` is what let the console mount (SignInGateHost.boot): only a first run waits for more.
 */
export function whenMountReady(shellReady: Promise<ComponentType>, start: BootStart = 'stored-answer'): Promise<ComponentType> {
  // A first run (FIRST_RUN_WAITS): drawn on the user's prefs when they answer in time. Every
  // other start draws from this browser's copy at once.
  const firstRun = start === 'server-answer' && !hasStoredPrefs();
  const prefs = initUiPrefsSync({ firstRead: firstRun ? 'before-render' : 'background' }).catch(() => undefined);
  void initDraftSync({ firstRead: 'background' }).catch(() => undefined);
  return firstRun ? Promise.all([shellReady, prefs]).then(([Shell]) => Shell) : shellReady;
}
