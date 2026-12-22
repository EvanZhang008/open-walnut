/**
 * Output-mode pill — the session's reply STYLE: plain markdown (`MD`) or rich
 * HTML (`Rich`). Shared by the session composer's mode bar and the main-chat
 * lane composer, which is a session under the hood and takes the same PATCH.
 *
 * It shows the EFFECTIVE mode: the record's own `output_mode` when the human
 * picked one, otherwise the configured default (Settings → Sessions →
 * Output mode). Clicking always writes an EXPLICIT per-session value — pinning
 * this session's style is the whole point of the pill, so it must not keep
 * drifting with the config afterwards.
 *
 * Optimistic-then-revert like the permission-mode pill beside it. Flipping is
 * cheap: the server prefixes its full instruction only when the mode actually
 * CHANGED, and while rich holds it appends one short reminder line per message
 * (src/core/sessions/output-mode.ts).
 */

import { useEffect } from 'react';
import type { SessionOutputMode } from '@open-walnut/core';
import { DEFAULT_SESSION_OUTPUT_MODE } from '@open-walnut/core';
import { updateSession } from '@/api/sessions';
import { fetchConfig } from '@/api/config';
import { useSetOnChange } from '@/hooks/useSetOnChange';
import { useEvent } from '@/hooks/useWebSocket';
import { log } from '@/utils/log';

interface OutputModePillProps {
  /** Session to PATCH. Omitted only together with `pending` — a subject that does
   *  not exist yet has nothing to write to. */
  sessionId?: string;
  /** Mode from the fetched record. Undefined ⇒ follow the configured default. */
  mode: SessionOutputMode | undefined;
  /** Apply a value locally — called again with the previous one if PATCH fails. */
  onOptimistic: (mode: SessionOutputMode) => void;
  /** PENDING subject (e.g. a side thread the user has not asked yet): the pick is
   *  only reported through `onOptimistic`, never PATCHed, and the caller carries it
   *  into creation. Without this a click would 404 against a session id that has
   *  not been minted. */
  pending?: boolean;
  /** Appended to the tooltip — lets a caller say WHAT the pick applies to. */
  titleSuffix?: string;
}

// "markdown + HTML" rather than "rich HTML": rich mode never meant answering IN
// HTML, and describing it that way is what produced hand-built tables and code
// blocks for content markdown renders better.
const STYLE_LABEL: Record<SessionOutputMode, string> = {
  markdown: 'plain markdown',
  rich: 'markdown + HTML where it helps',
};

// ── Configured default (config.session.output_mode) ──
//
// ONE /api/config read for the whole page, shared by every pill: the homepage
// renders a session column (hence a pill) per open session, and a fetch each
// would be N reads of the same file for one small string. Refreshed on
// config:changed, so changing the Settings control moves every pill that has no
// per-session override without a reload.

let sharedDefault: SessionOutputMode = DEFAULT_SESSION_OUTPUT_MODE;
let loaded = false;
let inflight: Promise<void> | null = null;
const subscribers = new Set<(mode: SessionOutputMode) => void>();
const pendingWrites = new Map<string, { tail: Promise<void>; confirmed: SessionOutputMode; sequence: number }>();

function loadSharedDefault(force = false): Promise<void> {
  if (inflight) return inflight;
  if (loaded && !force) return Promise.resolve();
  inflight = fetchConfig()
    .then((c) => {
      const configured = c.session?.output_mode;
      sharedDefault = configured === 'rich' || configured === 'markdown'
        ? configured
        : DEFAULT_SESSION_OUTPUT_MODE;
      loaded = true;
      for (const notify of subscribers) notify(sharedDefault);
    })
    .catch(() => { /* keep the last known default — never blank the pill */ })
    .finally(() => { inflight = null; });
  return inflight;
}

function useConfiguredOutputMode(): SessionOutputMode {
  // Every config change reads the default again and tells every pill, in any key: a pill that
  // holds it already is not set to it (useSetOnChange.ts tells why a set of the value held costs a run).
  const [mode, setMode] = useSetOnChange<SessionOutputMode>(sharedDefault);
  useEffect(() => {
    subscribers.add(setMode);
    setMode(sharedDefault);   // a later pill adopts the already-loaded value
    void loadSharedDefault();
    return () => { subscribers.delete(setMode); };
  }, []);
  useEvent('config:changed', () => { void loadSharedDefault(true); });
  return mode;
}

export function OutputModePill({
  sessionId, mode, onOptimistic, pending, titleSuffix,
}: OutputModePillProps) {
  const configured = useConfiguredOutputMode();
  // Effective mode. An unrecognized stored value falls back to the default rather
  // than silently reading as markdown.
  const current: SessionOutputMode = mode === 'rich' || mode === 'markdown' ? mode : configured;
  const next: SessionOutputMode = current === 'rich' ? 'markdown' : 'rich';
  const inherited = mode !== 'rich' && mode !== 'markdown';

  const toggle = () => {
    onOptimistic(next);
    if (pending || !sessionId) return;
    const previous = pendingWrites.get(sessionId);
    const entry = previous ?? { tail: Promise.resolve(), confirmed: current, sequence: 0 };
    const sequence = ++entry.sequence;
    pendingWrites.set(sessionId, entry);
    const write = () => updateSession(sessionId, { output_mode: next }).then(() => {
      entry.confirmed = next;
      if (entry.sequence === sequence) onOptimistic(next);
    }).catch((err: Error) => {
      if (entry.sequence === sequence) onOptimistic(entry.confirmed);
      log.warn('session', 'output mode toggle failed', { sessionId, next, error: err.message });
    });
    entry.tail = previous ? previous.tail.then(write) : write();
    void entry.tail.finally(() => {
      if (pendingWrites.get(sessionId) === entry && entry.sequence === sequence) pendingWrites.delete(sessionId);
    });
  };

  return (
    <button
      type="button"
      className="btn btn-sm btn-ghost mode-toggle-pill"
      data-compact-label={current === 'rich' ? 'R' : 'M'}
      // The style itself, for the "+" menu's Reply style row (the label is the short "MD").
      data-output-mode={current}
      aria-label={`Output mode: ${current === 'rich' ? 'Rich' : 'MD'}`}
      onClick={toggle}
      // Accent (not the amber .plan-active) marks the non-default state: rich
      // output is a formatting choice, not a permission warning.
      style={current === 'rich' ? { color: 'var(--accent)' } : undefined}
      title={`Output mode: model replies in ${STYLE_LABEL[current]}`
        + `${inherited ? ' (default from Settings)' : ''}. Click for ${STYLE_LABEL[next]}`
        + `${titleSuffix ? `. ${titleSuffix}` : ''}`}
    >
      <span className="mode-toggle-pill-label">{current === 'rich' ? 'Rich' : 'MD'}</span>
    </button>
  );
}
