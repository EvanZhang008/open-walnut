import { ICON_WARNING, ICON_CHECK, ICON_CLOSE, ICON_PHASE_TODO, ICON_STATE_DOT, ICON_REFRESH } from '@/components/common/Icons';
import React from 'react';
import { createPortal } from 'react-dom';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { useInRouterContext, useNavigate } from 'react-router-dom';
import { EmptyState, LoadingState, UnavailableState } from '@/components/common/EmptyState';
import {
  SESSION_EFFORTS,
  DEFAULT_SESSION_EFFORT,
  sessionModelsAsCatalog,
  modelSupportsEffort,
  modelSupportsXhighEffort,
  modelSupportsMaxEffort,
  matchSessionModelCatalogEntry,
  normalizeSessionModelCatalogId,
} from '@open-walnut/core';
import type { SessionEffort, SessionModelCatalogEntry } from '@open-walnut/core';
import { fetchCodexModelCatalog, fetchEngineModelCatalog, getCachedEngineModelCatalog, getEngineModelCacheGeneration, subscribeEngineModelCache, fetchSessionLiveSettings, fetchSessionModelCatalog } from '@/api/sessions';
import type { CodexModelInfo, SessionLiveSettings, SessionModelCatalog } from '@/api/sessions';
import type { SessionEngine } from '@/types/session';
import { useEngineCatalog } from '@/hooks/useEngineCatalog';
import { getHostEngineAvailability } from '@/hooks/useHostEngineAvailability';
import { engineAvailabilityReason, pickerRailEngines, shortLockReason } from '@/utils/engines';
import { engineCaps, engineLabel } from '@/utils/engine-capabilities';
import { useHostModelCatalog, seedHostCatalog } from '@/hooks/useModelCatalog';
import { useMenuPlacement, menuPlacementStyle } from '@/hooks/useMenuPlacement';
import { useOverlayLayer } from '@/hooks/useOverlayLayer';
import { keepKeysInside } from '@/utils/keep-keys-inside';
import { isImeKey } from '@/utils/ime-key';
import { formatModelName } from '@/utils/model-name';
import { sortByModelStrength } from '@/utils/model-strength-order';
import { parseAcpModelId, acpProviderGroupId, shortAcpModelName, acpModelDisplayName, groupAcpModels, acpFilterMatch, acpEffortLadder, acpEffortLabel, acpEffortOptionName } from './acp-model-id';
import type { AcpModelFamily } from './acp-model-id';
import { SessionCostBlock, BudgetPausedMark, costToggleLabel, type CompareModel } from './SessionCostBlock';
import { useSessionCost } from '@/hooks/useSessionCost';
import { PickerFoldBar, type PickerFold } from './PickerFoldBar';
import { Tab, TabList } from '@/components/controls';
import { PickerRow } from './PickerRow';
import { placeRailNames } from './rail-names-left';
import { LockedEngineNote, type LockedPick } from './LockedEngineNote';
import { oneRowPerModel, rowNamedLike } from './model-row-dedupe';

const EFFORTS = SESSION_EFFORTS;

/** What every effort level trades, after the level's own line: one sentence for every engine. */
const EFFORT_NOTE = 'Higher effort: more reasoning, slower and costlier; applies from the next message.';
/** An effort row's tooltip: "X-High: Extended exploration (select models only). Higher effort: ...". */
export function effortTitle(label: string, description?: string | null): string {
  const what = description && description !== label ? `${label}: ${description.replace(/\.$/, '')}.` : `${label}.`;
  return `${what} ${EFFORT_NOTE}`;
}
/** Context at or past this share of the window puts a dot on the Details toggle. */
const CONTEXT_WARN_PCT = 90;

/** Row label with the REAL version — "Opus 4.8 1M", not "Opus". The catalog's
 *  displayName is bare family (upstream generates it that way), but the row
 *  value/resolvedModel carries the full ID, so derive the versioned name from
 *  it. Falls back to displayName when no version is derivable (legacy alias
 *  rows like 'opus', GPT rows whose displayName is already right). */
/** The ACP list's empty line: a filter that matches nothing, or an engine that lists no model. */
function acpEmptyLine(needle: string, engineName: string, inSession: boolean): string {
  if (needle) return `No models match “${needle}”`;
  return `${engineName} reports no models${inSession ? ' for this session' : ''}`;
}

export function catalogRowLabel(m: SessionModelCatalogEntry): string {
  const derived = formatModelName(m.resolvedModel ?? m.value);
  const versioned = /^(Opus|Sonnet|Haiku|Fable) \d/.test(derived) ? derived : null;
  if (m.value === 'default') {
    return versioned ? `Default (${versioned})` : (m.displayName || 'Default');
  }
  // A display name that is itself an id ("opus-5-5", "sonnet-1m", "opus") is read as one.
  const name = m.displayName || m.value;
  return versioned ?? (/^[a-z]/.test(name) ? shortModelLabel(name) : name);
}

// ── Provider rail (the picker's LEFT pane) ──────────────────────────────────
// One pattern for every session surface: provider | models. On a LIVE session
// the other providers are greyed out + locked (an engine is a spawn-time fact —
// switching means a new session); a DRAFT passes onSwitch and every installed
// engine is clickable. Rows come from the engine catalog (GET /api/engines), so
// a newly registered engine appears here without a code change.
// Stroke/fill SVGs, no emoji (house rule).

/** An engine id, as the rail and the picker's pane selector speak it. */
export type ProviderId = SessionEngine;

function ClaudeMark({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="#d97757" aria-hidden>
      <path d="M12 3l1.2 5.1L17 4.9l-2.2 4.7 5.2-.4-4.5 2.8 4.5 2.8-5.2-.4L17 19.1l-3.8-3.2L12 21l-1.2-5.1L7 19.1l2.2-4.7-5.2.4 4.5-2.8-4.5-2.8 5.2.4L7 4.9l3.8 3.2z" />
    </svg>
  );
}

function CodexMark({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <circle cx="12" cy="12" r="7.5" />
      <path d="M12 4.5v15M4.9 8.2l14.2 7.6M4.9 15.8l14.2-7.6" />
    </svg>
  );
}

/** Four-point spark in the provider's blue — Gemini's signature shape. */
function GeminiMark({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="#4E86F7" aria-hidden>
      <path d="M12 2c.9 5.3 4.7 9.1 10 10-5.3.9-9.1 4.7-10 10-.9-5.3-4.7-9.1-10-10 5.3-.9 9.1-4.7 10-10z" />
    </svg>
  );
}

/** An arrow rising over an arc: a neutral mark for Antigravity (not Google's own logo). */
function AntigravityMark({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 19.5c2.2-2.6 4.9-3.9 8-3.9s5.8 1.3 8 3.9" />
      <path d="M12 13V4.5M8.6 7.9 12 4.5l3.4 3.4" />
    </svg>
  );
}

/** Terminal frame with a solid block cursor — OpenCode's block-cursor motif. */
function OpenCodeMark({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
      <rect x="7" y="12" width="4.4" height="7.5" fill="currentColor" stroke="none" />
      <path d="M14.2 16h3.4" strokeLinecap="round" />
    </svg>
  );
}

/** Long-necked bird silhouette — goose. */
function GooseMark({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 19.5c5.5-.8 8-3.4 8-8V8.2c0-1.5 1.1-2.7 2.6-2.7 1.1 0 2 .6 2.4 1.6l1.5.6-1.5.9v2.9c0 4.6-3.5 8-8.5 8H5z" />
      <circle cx="15.8" cy="7.4" r="0.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** The Greek letter π — pi's wordmark. */
function PiMark({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4.5 8h15" />
      <path d="M8.5 8v10.5" />
      <path d="M15.5 8v8.2c0 1.4.8 2.3 2.1 2.3.7 0 1.3-.3 1.9-.8" />
    </svg>
  );
}

/** Whale silhouette — DeepSeek's mark, drawn as a simple outline. */
function DshMark({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="#4D6BFE" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3.5 12.5c1.2-3.6 4.4-5.8 8.3-5.8 3 0 5.5 1.3 7 3.4l2.2-1.6-.6 3.2.6 3.2-2.2-1.6c-1.5 2.1-4 3.4-7 3.4-3.9 0-7.1-2.2-8.3-5.8z" />
      <circle cx="9" cy="11.6" r="0.5" fill="#4D6BFE" stroke="none" />
    </svg>
  );
}

/** Sliders — the operator-configured `custom` adapter. */
function CustomEngineMark({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
      <path d="M4 7.5h9M17 7.5h3M4 16.5h3M11 16.5h9" />
      <circle cx="15" cy="7.5" r="2" />
      <circle cx="9" cy="16.5" r="2" />
    </svg>
  );
}

/** Neutral CLI-agent glyph for engines with no bespoke mark of their own. */
function GenericEngineMark({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect x="3.5" y="4.5" width="17" height="15" rx="3.5" />
      <path d="M8.5 10l2.4 2.4-2.4 2.4M13.4 14.8h2.6" />
    </svg>
  );
}

/** Engines that ship a hand-drawn mark; everything else gets the generic glyph. */
const PROVIDER_ICONS: Partial<Record<string, React.FC<{ size?: number }>>> = {
  claude: ClaudeMark,
  codex: CodexMark,
  antigravity: AntigravityMark,
  gemini: GeminiMark,
  opencode: OpenCodeMark,
  goose: GooseMark,
  pi: PiMark,
  dsh: DshMark,
  custom: CustomEngineMark,
};

/** An engine's mark on its own, its name as the tooltip (a session's title row). */
export const EngineMark = React.memo(function EngineMark({ engine, name, className }: { engine: string; name: string; className?: string }) {
  const Icon = PROVIDER_ICONS[engine] ?? GenericEngineMark;
  return <span className={className} role="img" aria-label={name} title={name} data-engine={engine}><Icon size={14} /></span>;
});

export function ProviderRail({ active, pickActive, onSwitch, lockReason, onClose, onLockedPick }: {
  active: ProviderId;
  /** The task is leaving the active engine (a switch that runs), so picking it says something too. */
  pickActive?: boolean;
  /** A locked engine was pressed: gets "<engine>: <why>", so a touch (no hover, no focus ring)
   *  still reads the reason the widened rail and the tooltip give. */
  onLockedPick?: (pick: LockedPick) => void;
  /** Closes the picker before "More engines" opens Settings (a Home column stays mounted): the
   *  cancel path, so an engine picked but not yet switched to is dropped, never started. */
  onClose?: () => void;
  /** Called when the user picks ANOTHER provider. Omitted = the other
   *  providers are locked (live session: the engine can't change in place). */
  onSwitch?: (provider: ProviderId) => void;
  /** Per-provider lock override — e.g. ACP engines are local-only, so a remote
   *  draft locks them even though the draft could otherwise switch. Return a
   *  reason string to lock that provider, or null to leave it switchable. */
  lockReason?: (provider: ProviderId) => string | null;
}) {
  const catalog = useEngineCatalog();
  const rows = React.useMemo(() => {
    // The engines shown in the picker (Settings, Sessions turns the others on), and the one in use.
    const list = pickerRailEngines(catalog, active).map((entry) => ({
      id: entry.id,
      label: engineLabel(entry),
      // Host-less: only the availability half of the lock applies here, the
      // local-only half arrives from the caller's lockReason (it knows the host).
      unavailable: engineAvailabilityReason(entry),
    }));
    // The ACTIVE engine always gets a row, even when this build's catalog has
    // no record for it (a session record written by a newer server).
    if (!list.some((row) => row.id === active)) {
      const caps = engineCaps(active, catalog);
      list.unshift({ id: caps.id, label: caps.displayName, unavailable: null });
    }
    return list;
  }, [catalog, active]);
  const activeLabel = rows.find((row) => row.id === active)?.label ?? active;

  // The slot keeps the rail's narrow width in the layout; the rail itself widens out of the
  // picker on hover or keyboard focus to show each engine's name (rail-names-left.ts, globals.css).
  return (
    // The rail is laid over the slot, so the slot keeps the height the rail's rows need
    // (40px rows, 6px apart, 12px padding), "More engines" included.
    <div
      className="model-picker-rail-slot"
      style={{ minHeight: 24 + (rows.length + 1) * 46 - 6 }}
      onPointerEnter={(e) => placeRailNames(e.currentTarget)}
      onFocus={(e) => placeRailNames(e.currentTarget)}
    >
    <TabList className="model-picker-rail" aria-orientation="vertical" flush aria-label="Engine" data-testid="provider-rail">
      {rows.map(({ id, label, unavailable }) => {
        const isActive = id === active;
        const ownReason = isActive ? null : lockReason?.(id) ?? unavailable;
        const reason = isActive ? null
          : ownReason
          ?? (onSwitch ? null : `This session runs on ${activeLabel} — start a new session to use ${label}`);
        const locked = !isActive && reason !== null;
        // The selected engine stays selected, but says so when the host cannot run it (a draft on
        // a host without Claude Code, 2026-11-05: it read as available, with no reason).
        const activeUnavailable = isActive ? lockReason?.(id) ?? null : null;
        // Why it is locked, in a few plain words under its name (the widened rail shows them, and
        // a press says them in the pane); the whole reason is the tooltip and the accessible
        // description.
        const fullWhy = activeUnavailable ?? (locked ? reason : null);
        const why = fullWhy ? shortLockReason(fullWhy) : null;
        const Icon = PROVIDER_ICONS[id] ?? GenericEngineMark;
        return (
          <Tab
            key={id}
            selected={isActive}
            aria-disabled={locked || undefined}
            aria-label={label}
            aria-description={locked ? reason ?? undefined : activeUnavailable ?? undefined}
            className={`provider-rail-item${locked ? ' provider-rail-item-locked' : ''}${activeUnavailable ? ' provider-rail-item-unavailable' : ''}`}
            // The engine's name, and why it cannot be picked when it cannot.
            title={fullWhy ? (fullWhy.startsWith(label) ? fullWhy : `${label}: ${fullWhy}`) : label}
            data-provider={id}
            onClick={() => {
              if (locked) onLockedPick?.({ text: `${label}: ${why}`, engine: id, why: why ?? '' });
              else if (!isActive || pickActive) onSwitch?.(id);
            }}
          >
            <span className="provider-rail-icon">
              <Icon />
              {(locked || activeUnavailable) && (
                <span className="provider-rail-lock" aria-hidden>
                  <svg viewBox="0 0 24 24" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="2.4">
                    <rect x="5" y="11" width="14" height="9" rx="2" />
                    <path d="M8 11V7a4 4 0 018 0v4" />
                  </svg>
                </span>
              )}
            </span>
            <span className="provider-rail-text" aria-hidden>
              <span className="provider-rail-label">{label}</span>
              {why && <span className="provider-rail-why">{why}</span>}
            </span>
          </Tab>
        );
      })}
      <RailMoreEngines onClose={onClose} />
    </TabList>
    </div>
  );
}

/** A ref that reads the session column around the pill when asked (the menu's bounds). Built here,
 *  outside the render, so the memo holding it keeps no render alive (lean-callback-ratchet). */
function sessionColumnOf(anchorRef: React.RefObject<HTMLElement | null> | undefined): React.RefObject<HTMLElement | null> {
  return { get current() { return anchorRef?.current?.closest<HTMLElement>('.session-panel') ?? null; } };
}

/** The rail's last row: the other engines are turned on in Settings, Sessions. Drawn only
 *  inside the app's router (the browser extension's popout has no Settings page). */
function RailMoreEngines({ onClose }: { onClose?: () => void }) {
  if (!useInRouterContext()) return null;
  return <RailMoreEnginesLink onClose={onClose} />;
}

function RailMoreEnginesLink({ onClose }: { onClose?: () => void }) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      className="provider-rail-item provider-rail-more"
      aria-label="More engines in Settings"
      title="More engines in Settings"
      data-testid="provider-rail-more"
      onClick={() => { onClose?.(); navigate('/settings#sessions'); }}
    >
      <span className="provider-rail-icon">
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden>
          <path d="M12 5v14M5 12h14" />
        </svg>
      </span>
      <span className="provider-rail-label" aria-hidden>More engines</span>
    </button>
  );
}

/** Short display form of a full runtime model ID (e.g. "us.anthropic.claude-sonnet-4-6[1m]" → "sonnet-4-6 1M"). */
// The last catalog each live ACP session answered, so reopening its picker
// shows the list (and the names in its Live strip and readout) at once while
// the fresh answer loads. Bounded: oldest session dropped first.
const LIVE_ACP_CATALOG_CAP = 32;
const liveAcpCatalogs = new Map<string, CodexModelInfo[]>();
function rememberLiveAcpCatalog(sessionId: string, models: CodexModelInfo[]): void {
  liveAcpCatalogs.delete(sessionId);
  liveAcpCatalogs.set(sessionId, models);
  while (liveAcpCatalogs.size > LIVE_ACP_CATALOG_CAP) liveAcpCatalogs.delete(liveAcpCatalogs.keys().next().value!);
}

/**
 * A model id as a row, the mismatch line or a capability note names it: the display name every
 * other row uses ("global.anthropic.claude-opus-5-5[1m]" → "Opus 5.5 1M", beside "Opus 1M"; the
 * raw "opus-5-5 1M" read as a different model, 2026-11-21), else the id without its provider
 * prefix and version tail ("mythos-1", a custom model with no family to name).
 */
export function shortModelLabel(raw?: string | null): string {
  if (!raw) return '—';
  const named = formatModelName(raw);
  if (named && named !== raw) return named;
  const is1m = raw.includes('[1m]');
  const short = raw.replace(/^.*\.claude-/, '').replace(/[-_]v\d+.*$/, '').replace(/\[1m\]/g, '');
  return `${short}${is1m ? ' 1M' : ''}`;
}

/** Compact token counts for the live-details rows: 111177 → "111.2K", 1000000 → "1M". */
function fmtTokens(n?: number | null): string {
  if (n == null) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 === 0 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n % 1_000 === 0 ? 0 : 1)}K`;
  return String(n);
}

// ACP model-id parsing lives in ./acp-model-id (pure module, unit-tested);
// re-exported here so pill callers keep their historical import path.
export { parseAcpModelId, acpProviderGroupId, shortAcpModelName, acpModelDisplayName } from './acp-model-id';

interface ModelPickerProps {
  currentModel?: string;
  /** Explicit reasoning effort saved for the session; undefined uses the CLI's configured default. */
  currentEffort?: SessionEffort;
  /** Session to pull LIVE settings from (get_settings) when the picker opens.
   *  Omitted (e.g. in tests) → no pull, record props are all we show. */
  sessionId?: string;
  /** Session's host (undefined = local) — selects the host-level catalog cache
   *  so the picker renders CLI-truth rows instantly, before any live pull. */
  host?: string;
  /** DRAFT ACP pane: the draft's folder — the engine probe runs there because
   *  opencode/goose resolve provider+model config per project. */
  cwd?: string;
  /** Switch model — applied live via apply_flag_settings (no respawn); the NEXT
   *  turn uses the new model. No Now/Next-turn split needed anymore. */
  onSwitch: (model: string) => void;
  /** Switch reasoning effort (same live apply_flag_settings mechanism).
   *  Omitted → the effort section is hidden. */
  onEffortSwitch?: (effort: SessionEffort) => void;
  /** A surface whose session does not exist yet (a draft): the Effort column leads with a
   *  "Default" row (no --effort at spawn, the CLI's own settings decide), ticked while
   *  `currentEffort` is undefined, and a level is ticked only when it was picked. */
  onEffortDefault?: () => void;
  /** What the Default row means on this surface (its tooltip). */
  effortDefaultTitle?: string;
  /** The level the Default row starts at, when Walnut knows it (a project's or Walnut's default):
   *  shown beside "Default", so the row says what applies. */
  effortDefaultLevel?: string;
  onClose: () => void;
  /** The anchor pill left the page (a re-layout): defaults to onClose. */
  onAnchorLost?: () => void;
  /** What closing the picker does now (another engine picked): shown above the models. */
  switchNote?: string;
  /** Where the engine, model and mode come from (LaunchSourceNote): shown above the models. */
  sourceNote?: React.ReactNode;
  /** Which provider's pane is showing. Default 'claude'. */
  engine?: ProviderId;
  /** Provider switch (rail click). Passed by DRAFT surfaces only — a live
   *  session's engine is a spawn-time fact, so live callers omit it and the
   *  other providers render greyed + locked. */
  onProviderSwitch?: (provider: ProviderId) => void;
  /** ProviderRail `pickActive`. */
  railPickActive?: boolean;
  /** Per-provider extra lock (e.g. ACP engines are local-only → locked on a
   *  remote draft even though the draft could otherwise switch). */
  providerLockReason?: (provider: ProviderId) => string | null;
  /** ACP pane: the session's current ACP model id (record.acpModel). */
  acpCurrentModelId?: string;
  /** ACP pane: switch the live session's ACP model. */
  onAcpSwitch?: (modelId: string) => void;
  /** DRAFT pane: prepend an "Auto" row (no --model at spawn — the CLI/config
   *  default decides). Picking it calls onSwitch('') — the draft caller maps
   *  '' back to undefined. Also hides the catalog's own 'default' row, which
   *  would duplicate it. */
  autoRow?: { resolvedLabel: string; active: boolean; label?: string; title?: string };
  /** DRAFT on the fallback engine: said after the ACP pane's current model ("· fallback"). */
  acpCurrentNote?: string;
  /** POP OUT of the host column: portal to <body>, placed by useMenuPlacement
   *  against this anchor (the clicked pill). Without it the picker renders
   *  in place (position:absolute above the mode bar) and a narrow session
   *  column CLIPS it — set the ref from the pill's onClick
   *  (`anchorRef.current = e.currentTarget`). */
  anchorRef?: React.RefObject<HTMLElement | null>;
  /** LIVE session: the turn speed readout (SessionSpeedReadout) rendered under
   *  the live-settings strip, so the speed of the model sits next to the model
   *  it describes. A caller without a session omits it. As a function it is
   *  handed the catalog's family names, so an ACP readout names the model its
   *  turn ran on the way the catalog does. */
  speedReadout?: React.ReactNode | ((familyLabel: (familyId: string) => string | undefined) => React.ReactNode);
  /** LIVE session: the Speed toggle's number, tokens per second (SessionSpeedHeadline). */
  speedHeadline?: React.ReactNode;
  /** LIVE ACP session: what the adapter reports right now, for the Live strip
   *  (Claude's comes from get_settings; an ACP adapter states it in its config
   *  options). `live` is the session's process being up. */
  acpLive?: { live: boolean; effort?: string; mode?: string };
  /** ACP: the engine's own reasoning-effort select, used for the effort column
   *  when the catalog's model ids carry no effort (an engine that keeps effort
   *  apart from the model). Codex encodes it in the id, so its ladder comes
   *  from the catalog and this stays unused. */
  acpEffortControl?: { options: { value: string; name: string; description?: string }[]; currentValue: string };
  onAcpEffortControl?: (value: string) => void;
  /** ACP: tokens in context at the last model call and the window, for the
   *  Context line (an ACP engine reports these two numbers, no breakdown). */
  acpContext?: { used: number; size?: number };
}

/** Each session's live strip as this page last pulled it (see the state below). */
const lastLiveSettings = new Map<string, SessionLiveSettings>();

export function ModelPicker({
  currentModel, currentEffort, sessionId, host, cwd, onSwitch, onEffortSwitch, onEffortDefault, effortDefaultTitle, effortDefaultLevel, onClose, onAnchorLost, switchNote, sourceNote, speedReadout, speedHeadline,
  engine = 'claude', onProviderSwitch, railPickActive, providerLockReason, acpCurrentModelId, onAcpSwitch, autoRow, acpCurrentNote,
  anchorRef, acpLive, acpEffortControl, onAcpEffortControl, acpContext,
}: ModelPickerProps) {
  // ── LIVE pull: the moment the picker opens, ask the CLI what it's ACTUALLY
  // using (get_settings → applied). Until it answers (or when the session isn't
  // live), fall back to the record props — but never present those as CLI truth.
  // Which of the two panes shows is a CAPABILITY question: an engine whose model
  // list is provider-advertised has no static catalog and no get_settings.
  const engineCatalog = useEngineCatalog();
  // The session's cost, read once per open for both the Cost toggle and its fold.
  const costRead = useSessionCost(sessionId ?? null);
  // The selected engine on a host that cannot run it: said at the top of the pane, in the lock's words.
  const activeEngineUnavailable = providerLockReason?.(engine) ?? null;
  // Why the locked engine the user just pressed cannot be picked; cleared when the engine changes.
  const [lockedNote, setLockedNote] = React.useState<LockedPick | null>(null);
  React.useEffect(() => { setLockedNote(null); }, [engine]);
  const engineUi = engineCaps(engine, engineCatalog);
  const isAcpPane = engineUi.providerModelCatalog;
  // The last strip this page pulled for the session draws in the first frame; the pull refreshes it.
  const [liveSettings, setLiveSettings] = React.useState<SessionLiveSettings | null>(() => (sessionId ? lastLiveSettings.get(sessionId) ?? null : null));
  React.useEffect(() => { if (sessionId && liveSettings) lastLiveSettings.set(sessionId, liveSettings); }, [sessionId, liveSettings]);
  const [pulling, setPulling] = React.useState(false);
  React.useEffect(() => {
    if (!sessionId || isAcpPane) return; // get_settings is a Claude-CLI protocol call
    let cancelled = false;
    setPulling(true);
    fetchSessionLiveSettings(sessionId)
      .then((s) => { if (!cancelled) setLiveSettings(s); })
      .catch(() => { /* pull failed → keep record fallback, no claim of truth */ })
      .finally(() => { if (!cancelled) setPulling(false); });
    return () => { cancelled = true; };
  }, [sessionId, isAcpPane]);

  // ── ACP pane: the provider-advertised catalog. LIVE (sessionId set): the
  // session's own adapter answers, engine-generic. DRAFT (no sessionId): the
  // server probes the engine's adapter one-shot (GET /api/engines/:id/models)
  // so real models are pickable BEFORE launch — the current selection is the
  // caller's draft state (acpCurrentModelId prop), never the probe's default.
  const acpCacheGeneration = React.useSyncExternalStore(subscribeEngineModelCache, getEngineModelCacheGeneration);
  const initialAcpCatalog = !sessionId ? getCachedEngineModelCatalog(engine, cwd) : null;
  const [acpModels, setAcpModels] = React.useState<CodexModelInfo[] | null>(
    (sessionId ? liveAcpCatalogs.get(sessionId) : initialAcpCatalog?.models) ?? null,
  );
  const [acpCurrent, setAcpCurrent] = React.useState<string | undefined>(acpCurrentModelId);
  // The engine's RESOLVED default (probe currentModelId) — lets the draft's
  // "default" row say what the default actually is, not just that one exists.
  const [acpDefaultModelId, setAcpDefaultModelId] = React.useState<string | undefined>(initialAcpCatalog?.currentModelId);
  const [acpLoading, setAcpLoading] = React.useState(false);
  const [acpError, setAcpError] = React.useState<string | null>(null);
  // Bumped by the error pane's Retry — refetches with ?refresh=1 so the
  // server's cached FAILURE (45s TTL) can't outlive the operator's fix. The
  // flag is CONSUMED by the next fetch (ref, reset on read): a later refetch
  // for an engine/cwd change must ride the cache again, not inherit the bust.
  const [acpRetryNonce, setAcpRetryNonce] = React.useState(0);
  const acpRetryRef = React.useRef(false);
  React.useEffect(() => { setAcpCurrent(acpCurrentModelId); }, [acpCurrentModelId, sessionId]);
  // Depend on the callback's PRESENCE, not its identity: draft callers pass an
  // inline arrow, and any parent re-render while the picker is open would
  // otherwise re-fire the fetch and flash the list back to "Loading…".
  const hasAcpSwitch = !!onAcpSwitch;
  React.useLayoutEffect(() => {
    if (!isAcpPane || !hasAcpSwitch) return;
    let cancelled = false;
    const cached = !sessionId ? getCachedEngineModelCatalog(engine, cwd) : null;
    const liveCached = sessionId ? liveAcpCatalogs.get(sessionId) : undefined;
    setAcpModels(cached?.models ?? liveCached ?? null);
    setAcpLoading(!cached && !liveCached);
    setAcpError(null);
    setAcpDefaultModelId(cached?.currentModelId);
    const wantRefresh = acpRetryRef.current;
    acpRetryRef.current = false;
    const pull = sessionId
      ? fetchCodexModelCatalog(sessionId).then((c) => {
          rememberLiveAcpCatalog(sessionId, c.models);
          if (cancelled) return;
          setAcpModels(c.models);
          setAcpCurrent(c.currentModelId);
        })
      : fetchEngineModelCatalog(engine, cwd, { refresh: wantRefresh }).then((c) => {
          if (cancelled) return;
          setAcpModels(c.models);
          setAcpDefaultModelId(c.currentModelId);
        });
    pull
      .catch((err: unknown) => {
        if (cancelled) return;
        if (!cached && !liveCached) setAcpModels([]);
        // Draft probes fail for OPERATOR reasons (engine not installed, no
        // credentials) — show the adapter's own words, not a blank pane.
        if (!sessionId) setAcpError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => { if (!cancelled) setAcpLoading(false); });
    return () => { cancelled = true; };
  }, [isAcpPane, sessionId, hasAcpSwitch, engine, cwd, acpRetryNonce, acpCacheGeneration]);

  // ── Catalog: instant from the host-level cache (localStorage-seeded, WS-live
  // via useHostModelCatalog — the server pushes session:model-catalog on every
  // real list_models fetch, incl. the eager one at session init). The per-open
  // HTTP fetch remains only as a REPAIR path for the cold case (host cache
  // empty — e.g. first run) and its response feeds the same rows. Because the
  // host cache and the CLI answer are the same catalog (host property), the
  // old two-shape flash (static registry → CLI rows) is gone: static rows only
  // ever render when this host has NEVER produced a catalog.
  const hostCatalog = useHostModelCatalog(host);
  // Opening the picker asks the host again which engines it has (at most once a minute); the owner's locks read it.
  React.useEffect(() => { getHostEngineAvailability(host); }, [host]);
  const [fetched, setFetched] = React.useState<SessionModelCatalog | null>(null);
  React.useEffect(() => {
    if (!sessionId || hostCatalog || isAcpPane) return; // cache hit → no round-trip needed
    let cancelled = false;
    fetchSessionModelCatalog(sessionId)
      .then((c) => {
        if (cancelled || c.source === 'fallback') return;
        setFetched(c);
        // Seed the shared host store too (manual refresh already does): on a
        // cold host the one-shot eager init fetch can miss, and this repair
        // fetch is then the FIRST real catalog — without seeding, the quick-
        // session dropdown and the "Auto (<resolved>)" labels stay unresolved.
        if (c.source === 'cli') seedHostCatalog(host, c.models, c.fetchedAt);
      })
      .catch(() => { /* keep fallback rows — degraded, never broken */ });
    return () => { cancelled = true; };
  }, [sessionId, hostCatalog, isAcpPane]);
  const models: SessionModelCatalogEntry[] = hostCatalog?.models ?? fetched?.models ?? sessionModelsAsCatalog();
  // NOTE on switch failure: the panel closes the picker on Switch, so staleness
  // recovery lives SERVER-side — the /model route invalidates the session's
  // catalog cache on a read-back mismatch, which refetches + pushes the
  // corrected catalog to this cache.

  // ── Manual refresh: the cached host catalog can go stale in ways no event
  // catches (settings.json edited/clobbered while no session respawned, another
  // machine's writer, an interrupted eager fetch). ?refresh=1 forces the CLI
  // round-trip; the response re-seeds the shared host cache directly (plus the
  // server's own push confirms it) and the live strip re-pulls too.
  // Tri-state feedback: spin while in flight, then a ✓/! flash — without it a
  // fast round-trip is indistinguishable from a dead button, and a failure
  // (or a fallback answer: CLI unreachable → NOT fresh data) looks like success.
  const [refreshState, setRefreshState] = React.useState<'idle' | 'refreshing' | 'success' | 'failed'>('idle');
  const refreshing = refreshState === 'refreshing';
  // Unmount guard: the picker is routinely closed while a refresh is in
  // flight — the settled promise must not setState on a dead component.
  const aliveRef = React.useRef(true);
  React.useEffect(() => { aliveRef.current = true; return () => { aliveRef.current = false; }; }, []);
  const refreshCatalog = () => {
    if (!sessionId || refreshing) return;
    setRefreshState('refreshing');
    // The live-settings re-pull rides along but is best-effort: only the
    // CATALOG fetch decides success/failure — a settings hiccup must not
    // report "failed" when the catalog did refresh (and vice versa the
    // catalog answer must still seed the cache).
    void fetchSessionLiveSettings(sessionId)
      .then((s) => { if (aliveRef.current) setLiveSettings(s); })
      .catch(() => {});
    fetchSessionModelCatalog(sessionId, { refresh: true })
      .then((c) => {
        if (!aliveRef.current) return;
        // Success = the CLI actually answered ('cli'). 'host' (last-known
        // store) and 'fallback' (static registry) both mean the CLI did NOT
        // answer — a refresh that re-read nothing must not flash ✓.
        if (c.source !== 'cli') {
          setRefreshState('failed');
          return;
        }
        setFetched(c);
        seedHostCatalog(host, c.models, c.fetchedAt);
        setRefreshState('success');
      })
      .catch(() => { if (aliveRef.current) setRefreshState('failed'); });
  };
  // Flash ✓/! for 2s, then return to idle. Cleared on unmount/re-trigger.
  React.useEffect(() => {
    if (refreshState !== 'success' && refreshState !== 'failed') return;
    const t = setTimeout(() => setRefreshState('idle'), 2000);
    return () => clearTimeout(t);
  }, [refreshState]);

  // ── Live details: in the Details fold, but PREFETCHED in the background
  // the moment the picker opens — the pull is slow (get_context_usage
  // tokenizes the CLI's whole tool surface, ~15s), and making the user click
  // "Details" and THEN wait it out reads as broken (user report 2026-08-16).
  // Opening the fold mid-flight just shows the loading line briefly.
  const [details, setDetails] = React.useState<SessionLiveSettings['details'] | null>(null);
  const [detailsPulling, setDetailsPulling] = React.useState(false);
  React.useEffect(() => {
    if (!sessionId || isAcpPane) return;
    let cancelled = false;
    setDetailsPulling(true);
    fetchSessionLiveSettings(sessionId, { details: true })
      .then((s) => {
        if (cancelled) return;
        setDetails(s.details ?? { contextUsage: null, usage: null, binaryVersion: null });
        setLiveSettings(s); // refresh the strip from the same round-trip
      })
      .catch(() => { if (!cancelled) setDetails({ contextUsage: null, usage: null, binaryVersion: null }); })
      .finally(() => { if (!cancelled) setDetailsPulling(false); });
    return () => { cancelled = true; };
  }, [sessionId, isAcpPane]);

  const applied = liveSettings?.live ? liveSettings.applied : null;
  // Active row = catalog row matching the LIVE model (applied wins over record).
  // No match ⇒ the session runs a model OUTSIDE the catalog — we show that
  // truthfully (synthetic row below) instead of pretending a row is active.
  // Not live, the picker shows the SAVED settings (its header says so), the same
  // way the effort column does: a pick on a stopped session lives only in the
  // record, so reading the pill's model checked nothing, or the old model.
  const savedModel = liveSettings && !liveSettings.live ? liveSettings.requested?.model : undefined;
  const liveModel = applied?.model ?? savedModel ?? currentModel;
  // A model no row matches by id is still the row that reads as the same model
  // (`claude-fable-5[1m]` runs the `global.anthropic.claude-fable-5[1m]` row).
  const activeRow = matchSessionModelCatalogEntry(models, liveModel) ?? rowNamedLike(models, liveModel);
  const requestedModel = liveSettings?.requested?.model ?? currentModel;
  const requestedRow = matchSessionModelCatalogEntry(models, requestedModel);
  // Mismatch = the CLI is NOT running what was requested. Mirrors the server's
  // read-back comparator: 'default' always counts as applied (it can resolve to
  // anything), same catalog row counts, and a legacy alias counts when the live
  // ID contains it ('sonnet' requested → 'global.anthropic.claude-sonnet-5[1m]'
  // live is the alias WORKING, not a mismatch).
  const requestApplied = (() => {
    if (!requestedModel || !liveModel) return true;
    if (requestedModel === 'default') return true;
    if (requestedRow && activeRow && requestedRow.value === activeRow.value) return true;
    const req = normalizeSessionModelCatalogId(requestedModel);
    const liv = normalizeSessionModelCatalogId(liveModel);
    return req === liv || liv.includes(req) || req.includes(liv);
  })();
  const modelMismatch = applied !== null && !requestApplied;

  // Effort is a capability of the ACTIVE model. The catalog row (CLI truth) wins
  // when it carries capability fields; otherwise fall back to the static
  // substring-based tables (which already understand full provider IDs).
  // A draft on Auto has no model yet: its levels are those of the model Auto starts (the
  // catalog's 'default' row), never the unknown-model guess that greys X-High and Max.
  const capabilityRow = activeRow ?? (onEffortDefault && !liveModel ? models.find((m) => m.value === 'default') : undefined);
  const capabilityModel = liveModel ?? capabilityRow?.resolvedModel;
  const rowLevels = capabilityRow?.supportedEffortLevels;
  const effortSupported = capabilityRow?.supportsEffort !== undefined
    ? capabilityRow.supportsEffort
    : rowLevels !== undefined ? rowLevels.length > 0 : modelSupportsEffort(capabilityModel);
  const xhighSupported = rowLevels !== undefined ? rowLevels.includes('xhigh') : modelSupportsXhighEffort(capabilityModel);
  const maxSupported = rowLevels !== undefined ? rowLevels.includes('max') : modelSupportsMaxEffort(capabilityModel);

  const requestedEffort: SessionEffort = liveSettings?.requested?.effort
    ?? currentEffort
    ?? liveSettings?.effective?.effortLevel
    ?? DEFAULT_SESSION_EFFORT;
  const appliedEffort = (applied?.effort ?? null) as SessionEffort | null;
  const configuredEffort = liveSettings?.effective?.effortLevel ?? DEFAULT_SESSION_EFFORT;
  const activeEffort: SessionEffort = appliedEffort ?? requestedEffort;
  const effortMismatch = applied !== null && appliedEffort !== null && appliedEffort !== requestedEffort;

  // ── POPOUT (anchorRef callers): portal to <body>, placed by useMenuPlacement
  // against the clicked pill — a narrow session column can no longer clip the
  // panel (user report 2026-08-15: half the picker was cut off). preferSide
  // 'up' because every pill lives in a bottom mode bar. Outside-click closes;
  // the pill's own click is exempt (it already toggles). See the overlay layer
  // below the filter state.
  const popRef = React.useRef<HTMLDivElement>(null);
  const popped = !!anchorRef;
  // Popped out it hangs on the body, outside the app shell: on a phone it joins the phone layer.
  const phoneLayer = usePhoneLayout() && popped;
  // Inside the pill's own session column when it fits there, never over the task list beside it
  // (2026-11-21 audit at 1280 px: the picker reached 49 px past the column's left edge); the hook
  // falls back to the window when the column is too narrow for it.
  const columnRef = React.useMemo(() => sessionColumnOf(anchorRef), [anchorRef]);
  const placement = useMenuPlacement(popped, anchorRef ?? popRef, popRef, {
    // Centered ON the clicked pill (user call 2026-08-15), flipped up from
    // the bottom mode bar, clamped to the column, else the viewport, by the hook.
    // The pill leaving the page is no close the user made: a host may tell it apart.
    preferSide: 'up', align: 'center', margin: 12, onAnchorLost: onAnchorLost ?? onClose, boundsRef: columnRef,
  });

  // ── ACP pane rows. ACP encodes effort into the model id (…-sol[xhigh],
  // …/claude-sonnet-4-6/high), which as raw rows is a wall — opencode
  // advertises 300+. Regroup on THREE axes: Provider (the id's provider
  // prefix; the column hides when there's only one), Model = one row per
  // family, Effort = the shared ladder (rows the active family doesn't offer
  // render disabled). A family/effort click composes the full id back
  // (family switch keeps the current effort when offered). The grouping
  // itself is pure and lives in ./acp-model-id (unit-tested directly).
  const acpGroups = React.useMemo(() => groupAcpModels(acpModels ?? []), [acpModels]);
  // The rows the cost block's "same usage on other models" prices. The Default row goes
  // last so a model's own name labels it, not "Default (…)".
  const claudeCompareModels = React.useMemo(() => models
    .filter((m) => !m.disabled)
    .map((m) => ({ id: m.resolvedModel ?? m.value, label: catalogRowLabel(m), isDefault: m.value === 'default' }))
    .sort((a, b) => Number(a.isDefault) - Number(b.isDefault))
    .map(({ id, label }) => ({ id, label })), [models]);
  // One row per model family: an effort variant (`…/high`, `…[high]`) prices like its family, and a
  // bracket id (`["provider","model"]`) names its model in the second half.
  const acpCompareModels = React.useMemo(() => {
    const seen = new Set<string>();
    const out: { id: string; label: string }[] = [];
    for (const m of acpModels ?? []) {
      let id = parseAcpModelId(m.modelId).familyId;
      if (id.startsWith('[')) {
        try { const parts: unknown = JSON.parse(id); if (Array.isArray(parts) && typeof parts[1] === 'string') id = parts[1]; } catch { /* not JSON */ }
      }
      if (!id || id.includes(',') || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, label: shortAcpModelName(id) || m.name });
    }
    return out;
  }, [acpModels]);
  const acpCatalogFamilyLabel = React.useCallback(
    (familyId: string) => acpGroups.flatMap((g) => g.families).find((f) => f.familyId === familyId)?.label,
    [acpGroups],
  );
  const renderedSpeedReadout = typeof speedReadout === 'function' ? speedReadout(acpCatalogFamilyLabel) : speedReadout;
  const acpActive = acpCurrent ? parseAcpModelId(acpCurrent) : null;
  const acpAllFamilies = React.useMemo(() => acpGroups.flatMap((g) => g.families), [acpGroups]);
  const acpActiveFamily = acpActive
    ? acpAllFamilies.find((f) => f.familyId === acpActive.familyId)
    : undefined;
  // Group NAVIGATION selection — follows the active model until the user
  // clicks a group; a click only changes which families are listed, never the
  // model itself.
  const [acpGroupSel, setAcpGroupSel] = React.useState<string | null>(null);
  const acpActiveGroupId = acpActive ? acpProviderGroupId(acpActive.familyId) : null;
  const acpSelectedGroup = acpGroups.find((g) => g.id === (acpGroupSel ?? acpActiveGroupId))
    ?? acpGroups[0];
  const acpFamilies = acpSelectedGroup?.families ?? [];
  // Hide the effort column entirely when NO family has effort variants (mock
  // catalogs) — mirrors the claude pane hiding effort for draft callers.
  const acpEffortLevels = React.useMemo(() => acpEffortLadder(acpAllFamilies), [acpAllFamilies]);
  const acpHasEfforts = acpEffortLevels.length > 0;
  // An engine whose ids carry no effort may still expose one as its own select.
  const acpControlEfforts = !acpHasEfforts && acpEffortControl && acpEffortControl.options.length > 0 && onAcpEffortControl
    ? acpEffortControl
    : undefined;
  const acpGrouped = acpGroups.length > 1;

  // ── Type-ahead filter over the whole catalog. Grouped/large catalogs only
  // (opencode's 300 rows is what it exists for; codex's ~15 families qualify
  // too) — a filter box over 2 mock rows is furniture. A non-empty query
  // searches ACROSS groups (label + raw family id, so both "sonnet" and
  // "us.anthropic" hit) and each match says which provider it came from.
  const [acpQuery, setAcpQuery] = React.useState('');
  React.useEffect(() => { setAcpQuery(''); setAcpGroupSel(null); }, [engine]);

  // One overlay layer: Escape closes the picker (a typed filter is cleared first,
  // the next Escape closes), and a popout closes on a press outside it and its
  // pill. In place (no popout) only its own × and Escape close it. The Usage &
  // Budget dialog opened from the cost block sits above: it takes Escape itself
  // (a dialog opened after the layer owns the keyboard) and a press on it or its
  // scrim leaves the picker open beneath, showing the new budget when it closes.
  // Only the popout is a layer. In place (a draft panel's picker) it is part of the page: it neither
  // traps Tab nor takes Escape from the composer beside it; Escape inside it closes it (onKeyDown below).
  useOverlayLayer({
    passOutsideClick: true,
    open: popped,
    onClose: () => onClose(),
    refs: anchorRef ? [popRef, anchorRef] : [popRef],
    exemptSelectors: ['.session-usage-overlay'],
    closeOnOutside: popped,
    onEscape: (e) => {
      const t = e.target as Element | null;
      if (!acpQuery || !t?.classList?.contains('model-picker-filter')) return false;
      setAcpQuery('');
      return true;
    },
  });
  const acpNeedle = acpQuery.trim();
  const acpEmptyTitle = acpEmptyLine(acpNeedle, engineUi.displayName, !!sessionId);
  const acpFilterable = acpGrouped || acpAllFamilies.length > 8;
  const acpMatches = React.useMemo(() => {
    if (!acpNeedle) return null;
    // Separator-insensitive (acpFilterMatch): "sonnet 4-6", "sonnet 4.6" and
    // "sonnet-4-6" all hit "Claude Sonnet 4.6" — nobody remembers which
    // punctuation a model id uses.
    return acpAllFamilies.filter((f) => acpFilterMatch(f, acpNeedle));
  }, [acpNeedle, acpAllFamilies]);
  // Rendering cap: a one-letter query over 300 models shouldn't mount 200
  // buttons — the status line says how many more the query still covers.
  const ACP_FILTER_CAP = 60;
  const acpListedFamilies = acpMatches ? acpMatches.slice(0, ACP_FILTER_CAP) : acpFamilies;
  const acpOverflow = acpMatches ? acpMatches.length - acpListedFamilies.length : 0;

  const switchAcpFamily = (fam: AcpModelFamily) => {
    if (!onAcpSwitch) return;
    // Keep the current effort when the target family offers it; else fall to
    // medium, a suffix-less id, or the family's first variant.
    const target = (acpActive?.effort ? fam.byEffort.get(acpActive.effort) : undefined)
      ?? fam.byEffort.get('medium')
      ?? fam.byEffort.get(null)
      ?? [...fam.byEffort.values()][0];
    if (target && target.modelId !== acpCurrent) onAcpSwitch(target.modelId);
  };

  type ClaudeModelRow =
    | { kind: 'current'; model: string }
    | { kind: 'auto'; resolvedLabel: string; active: boolean; label?: string; title?: string }
    | { kind: 'catalog'; model: SessionModelCatalogEntry };
  const claudeModelRows = sortByModelStrength<ClaudeModelRow>([
    ...(liveModel && !activeRow && !autoRow
      ? [{ kind: 'current' as const, model: liveModel }]
      : []),
    ...(autoRow
      ? [{ kind: 'auto' as const, ...autoRow }]
      : []),
    // One row per model: the CLI lists Opus 5.5 as its default, its `opus` alias and the raw id
    // the session runs (2026-11-06: three "Opus 5.5" rows).
    ...oneRowPerModel(
      models.filter((model) => !(autoRow && model.value === 'default')),
      activeRow?.value,
    ).map((model) => ({ kind: 'catalog' as const, model })),
  ], (row) => {
    if (row.kind === 'current') return row.model;
    if (row.kind === 'auto') return `auto ${row.resolvedLabel}`;
    return `${row.model.value} ${row.model.resolvedModel ?? ''} ${catalogRowLabel(row.model)}`;
  });

  // Draft (no session yet): a "default" row on top — active until the user
  // picks a real model; picking it back clears the draft's model choice.
  // The probe answers WHICH model the default resolves to (currentModelId),
  // so the row can say so — "default" alone made the user open the picker
  // just to learn what launching untouched would do.
  const acpDraft = !sessionId;
  // Named as its row in the list below and the composer's pill name it (the engine's own name).
  const acpDefaultLabel = acpDefaultModelId
    ? `${engineUi.displayName} default (${acpModelDisplayName(acpDefaultModelId, acpModels?.find((m) => m.modelId === acpDefaultModelId)?.name) ?? shortAcpModelName(acpDefaultModelId)})`
    : `${engineUi.displayName} default`;
  const acpDefaultRow = onAcpSwitch && acpDraft && (
    <PickerRow
      picked={!acpCurrent}
      data-testid="acp-default-row"
      title={`${engineUi.displayName} picks its configured default model at launch`}
      onClick={() => { if (acpCurrent) onAcpSwitch(''); }}
    >
      <span className="model-picker-row-name wn-title">{acpDefaultLabel}</span>
    </PickerRow>
  );

  const acpLiveStrip = sessionId && acpLive && (
        <div className="model-picker-live" data-testid="picker-live-strip">
          {acpLive.live ? (
            <>
              <span className="model-picker-live-dot wn-text-icon" aria-hidden>{ICON_STATE_DOT}</span>
              <span>
                {/* The model is the ticked row above. The effort is what the adapter reports running,
                    which can differ from the ticked (requested) one, so it stays here. */}
                Live{acpLive.effort ? <>{' · '}effort <strong>{acpEffortLabel(acpLive.effort)}</strong></> : null}
                {acpLive.mode ? <>{' · '}mode <strong>{acpLive.mode}</strong></> : null}
              </span>
            </>
          ) : (
            <span className="model-picker-live-offline" title={`The ${engineUi.displayName} process is not running. These settings apply when it starts again.`}>
              <span className="wn-text-icon" aria-hidden="true">{ICON_PHASE_TODO}</span> Not running · saved settings apply on next start
            </span>
          )}
        </div>
      );

  const acpContextBlock = sessionId && acpContext && acpContext.used > 0 && (
        <div className="model-picker-details" data-testid="picker-acp-context">
          <div className="model-picker-details-block">
            <div className="model-picker-details-title">
              <span className="model-picker-details-kicker">Context</span> {fmtTokens(acpContext.used)}
              {acpContext.size ? ` / ${fmtTokens(acpContext.size)} (${Math.round(acpContext.used / acpContext.size * 100)}%)` : ''}
            </div>
            <div className="model-picker-details-row model-picker-details-note">
              <span>{engineUi.displayName} reports the total only, not a breakdown.</span>
            </div>
          </div>
        </div>
      );

  const claudeLiveStrip = sessionId && (
        <div className="model-picker-live" data-testid="picker-live-strip">
          {pulling && !liveSettings ? (
            <span className="model-picker-live-checking">Checking live session…</span>
          ) : applied ? (
            <>
              <span className="model-picker-live-dot wn-text-icon" aria-hidden>{ICON_STATE_DOT}</span>
              <span>
                {/* The model and effort are the ticked rows above (they follow what the CLI applied). */}
                Live{appliedEffort ? null : <>{' · '}effort from settings <strong>{configuredEffort}</strong></>}
                {applied.mode ? <>{' · '}mode <strong>{applied.mode}</strong></> : null}
              </span>
            </>
          ) : (
            <span className="model-picker-live-offline" title="Session process not reachable — showing last known settings; they apply on the next (re)start.">
              <span className="wn-text-icon" aria-hidden="true">{ICON_PHASE_TODO}</span> Not live — showing saved settings (apply on next start)
            </span>
          )}
          <button
            className={`model-picker-refresh wn-text-icon model-picker-refresh-${refreshState}`}
            onClick={refreshCatalog}
            disabled={refreshing}
            type="button"
            title={refreshState === 'failed'
              ? 'Refresh failed — click to retry.'
              : refreshState === 'success'
              ? 'Model list refreshed from the CLI'
              : 'Re-read the model list and live settings from the CLI (use after editing settings.json)'}
            aria-label={refreshState === 'failed'
              ? 'Refresh model catalog — last attempt failed'
              : refreshState === 'success'
              ? 'Refresh model catalog — refreshed'
              : 'Refresh model catalog'}
            aria-busy={refreshing}
            data-refresh-state={refreshState}
            data-testid="picker-refresh"
          >
            {refreshState === 'success' ? ICON_CHECK : refreshState === 'failed' ? '!' : ICON_REFRESH}
          </button>
        </div>
      );

  const claudeDetailsBody = sessionId && (
        <div className="model-picker-details" data-testid="picker-live-details">
          {detailsPulling ? (
            <LoadingState size="row" title="Pulling live details from the CLI…" hint="This can take about 15 seconds: it counts the tokens of every tool." />
          ) : !details || (!details.contextUsage && !details.usage && !details.binaryVersion) ? (
            <UnavailableState size="row" title="Live details not available" hint="The session is not live, or its CLI is too old." />
          ) : (
            <>
              {details.contextUsage && (() => {
                // Headline divides by the MODEL'S MAX — the same denominator the
                // badge uses, so the two can't contradict each other (they did:
                // 9% on the pill vs 25% in this panel, 2026-08-23). The CLI's own
                // percentage is against the auto-compact window, which gets its
                // own row below instead of silently redefining the headline.
                const cu = details.contextUsage;
                const modelMax = details.windows?.modelMax ?? cu.maxTokens;
                const compactAt = details.windows?.autoCompactAt ?? null;
                const pct = cu.totalTokens != null && modelMax
                  ? Math.round(cu.totalTokens / modelMax * 100)
                  : cu.percentage;
                const compactPct = cu.totalTokens != null && compactAt
                  ? Math.round(cu.totalTokens / compactAt * 100)
                  : null;
                return (
                <div className="model-picker-details-block">
                  <div className="model-picker-details-title">
                    <span className="model-picker-details-kicker">Context</span> {fmtTokens(cu.totalTokens)} / {details.windows?.estimate ? '~' : ''}{fmtTokens(modelMax)}
                    {pct != null ? ` (${pct}%)` : ''}
                    {details.windows?.estimate ? ' · estimate' : ''}
                  </div>
                  {compactAt != null && (
                    <div className="model-picker-details-row model-picker-details-note">
                      <span>auto-compacts at</span>
                      <span>
                        {fmtTokens(compactAt)}{compactPct != null ? `, ${compactPct}% used` : ''}
                        {cu.autocompactSource === 'env' ? ' (CLAUDE_CODE_AUTO_COMPACT_WINDOW)' : ''}
                      </span>
                    </div>
                  )}
                  {cu.categories
                    .filter((c) => c.tokens > 0)
                    .map((c) => (
                      <div key={c.name} className="model-picker-details-row">
                        <span>{c.name}</span>
                        <span>{fmtTokens(c.tokens)}</span>
                      </div>
                    ))}
                </div>
                );
              })()}
              {(details.usage?.total_lines_added != null || details.binaryVersion?.version) && (
                <div className="model-picker-details-title model-picker-details-kicker">Session</div>
              )}
              {details.usage?.total_lines_added != null && (
                <div className="model-picker-details-row">
                  <span>Lines changed</span>
                  <span>+{details.usage.total_lines_added}/-{details.usage.total_lines_removed ?? 0}</span>
                </div>
              )}
              {details.binaryVersion?.version && (
                <div className="model-picker-details-row model-picker-details-version">
                  <span>CLI version</span>
                  <span>{details.binaryVersion.version}</span>
                </div>
              )}
            </>
          )}
        </div>
      );

  // ── Fold bar (design v2): under the choices, "Cost $X", "Speed N tok/s"
  // and "Details", each opening only its own part. Everything the picker used to stack above the
  // choices lives in one of them, each fact once: cost and budget in Cost, the turn's speed rows
  // and the subscription limits in Speed, the live strip, context, CLI facts and where the launch
  // values come from in Details.
  const foldBar = (o: { details: React.ReactNode; detailsWarn: string | null; notRunning: boolean; compare: CompareModel[]; liveApiMs?: number | null; note?: string }) => {
    const folds: PickerFold[] = [];
    if (sessionId) {
      folds.push({
        id: 'cost', label: 'Cost', title: 'What this session cost so far, priced per request', value: <><BudgetPausedMark sessionId={sessionId} />{costToggleLabel(costRead)}</>,
        content: <SessionCostBlock sessionId={sessionId} read={costRead} fold liveApiMs={o.liveApiMs ?? null} compareModels={o.compare} />,
      });
      folds.push({
        id: 'speed', label: 'Speed', title: "This session's speed on its model, in output tokens per second", value: speedHeadline ?? '—',
        content: <div className="model-picker-fold-speed">{renderedSpeedReadout}</div>,
      });
    }
    if (o.details) folds.push({ id: 'details', label: 'Details', content: o.details, warn: o.detailsWarn });
    const status = o.notRunning
      ? <span title="The session process is not running: these settings apply when it starts again.">Session not running</span>
      : o.note ? <span>{o.note}</span> : null;
    return <PickerFoldBar folds={folds} status={status} />;
  };
  const contextWarn = (pct: number | null) => (pct !== null && pct >= CONTEXT_WARN_PCT ? `Context ${pct}% full` : null);
  const acpContextPct = acpContext?.size ? Math.round(acpContext.used / acpContext.size * 100) : null;
  const acpDetails = (acpLiveStrip || acpContextBlock || sourceNote)
    ? <>{acpLiveStrip}{acpContextBlock}{sourceNote}</>
    : null;
  const acpFolds = foldBar({
    details: acpDetails,
    detailsWarn: contextWarn(acpContextPct),
    notRunning: !!(sessionId && acpLive && !acpLive.live),
    compare: acpCompareModels,
    note: acpCurrentNote ? `${engineUi.displayName} default · ${acpCurrentNote}` : undefined,
  });
  const claudeContextPct = (() => {
    const cu = details?.contextUsage;
    const modelMax = details?.windows?.modelMax ?? cu?.maxTokens;
    return cu?.totalTokens != null && modelMax ? Math.round(cu.totalTokens / modelMax * 100) : null;
  })();
  const claudeDetails = sessionId
    ? <>{claudeLiveStrip}{claudeDetailsBody}{sourceNote}</>
    : (sourceNote ?? null);
  const claudeFolds = foldBar({
    details: claudeDetails,
    detailsWarn: contextWarn(claudeContextPct),
    notRunning: !!sessionId && !(pulling && !liveSettings) && !applied,
    compare: claudeCompareModels,
    liveApiMs: details?.usage?.total_api_duration_ms ?? null,
  });

  const acpPane = (
    <>
      <div className="model-picker-columns">
        {onAcpSwitch && acpGrouped && (
          <div className="model-picker-col model-picker-col-groups" role="listbox" aria-label="Provider">
            <div className="model-picker-col-title wn-menu-heading">Provider</div>
            {acpGroups.map((group) => {
              const isSelected = group.id === acpSelectedGroup?.id;
              const holdsActive = group.id === acpActiveGroupId && !!acpActive;
              return (
                // The group whose models are listed now is the browsed one (aria-selected, the
                // quiet highlight fill); the group holding the current model is aria-current, the
                // picked colour (browsing is not picking).
                <PickerRow
                  key={group.id || '(none)'}
                  browsed={isSelected}
                  current={holdsActive}
                  title={group.label || 'Other models'}
                  onClick={() => setAcpGroupSel(group.id)}
                >
                  <span className="model-picker-row-name wn-title">{group.label || 'Other'}</span>
                </PickerRow>
              );
            })}
          </div>
        )}
        <div className="model-picker-col model-picker-col-models" role="listbox" aria-label="Model">
          <div className="model-picker-col-title wn-menu-heading">Model</div>
          {onAcpSwitch ? (
            <>
              {acpFilterable && !acpLoading && (
                <input
                  data-no-draft="search"
                  className="model-picker-filter is-sm"
                  type="text"
                  placeholder={phoneLayer ? 'Filter…' : `Filter ${acpAllFamilies.length} models…`}
                  value={acpQuery}
                  onChange={(e) => setAcpQuery(e.target.value)}
                  // Escape is the overlay layer's (it clears the query first); the
                  // other keys stay with the filter.
                  onKeyDown={keepKeysInside}
                  spellCheck={false}
                  data-testid="acp-model-filter"
                  // eslint-disable-next-line jsx-a11y/no-autofocus -- a pane
                  // named type-ahead where typing does nothing reads as broken
                  autoFocus
                />
              )}
              {acpDefaultRow}
              {acpError && (
                <UnavailableState
                  size="row"
                  title={acpListedFamilies.length ? `Couldn't refresh ${engineUi.displayName} models` : `Couldn't list ${engineUi.displayName} models`}
                  hint={acpListedFamilies.length ? `Showing the last list. ${acpError}` : acpError}
                  // Retry probes the engine again, past the cached failure.
                  action={!sessionId ? { label: 'Retry', testId: 'acp-catalog-retry', tooltip: 'Probe the engine again (bypasses the cached failure)', onClick: () => { acpRetryRef.current = true; setAcpRetryNonce((n) => n + 1); } } : undefined}
                />
              )}
              {acpLoading ? (
                <LoadingState size="row" title={`Loading ${engineUi.displayName} models…`} testId="model-picker-loading" />
              ) : acpListedFamilies.length === 0 ? (
                !acpError && <EmptyState size="row" title={acpEmptyTitle} />
              ) : (
                <>
                  {acpListedFamilies.map((fam) => {
                    const isActive = fam.familyId === acpActive?.familyId;
                    const sample = [...fam.byEffort.values()][0];
                    // A filtered list spans EVERY provider — say where each
                    // match came from, since the group column no longer does.
                    const showGroup = !!acpMatches && acpGrouped && !!fam.groupLabel;
                    return (
                      <PickerRow
                        key={fam.familyId}
                        picked={isActive}
                        title={sample?.description?.split('.')[0] ?? fam.label}
                        onClick={() => {
                          if (!isActive) switchAcpFamily(fam);
                          // A pick from a cross-group FILTERED row: follow the
                          // pick — clear the query and select its group so the
                          // ✓ lands where the user is looking, not in a list
                          // the filter was hiding.
                          if (acpMatches) { setAcpQuery(''); setAcpGroupSel(fam.groupId); }
                        }}
                      >
                        <span className="model-picker-row-name wn-title">
                          {fam.label}
                          {showGroup && <span className="model-picker-row-group"> — {fam.groupLabel}</span>}
                        </span>
                      </PickerRow>
                    );
                  })}
                  {acpOverflow > 0 && (
                    <div className="model-picker-status">…and {acpOverflow} more — keep typing.</div>
                  )}
                </>
              )}
            </>
          ) : (
            <>
              {/* Legacy caller with no selection channel at all: render the
                  one choice that IS true right now — the engine's default. */}
              <PickerRow
                picked
                title={`${engineUi.displayName} picks its configured default model at launch`}
              >
                <span className="model-picker-row-name wn-title">{engineUi.displayName} default</span>
              </PickerRow>
              <div className="model-picker-status">
                Models are discovered when the session starts — open this picker again on the running session to switch.
              </div>
            </>
          )}
        </div>
        {onAcpSwitch && acpHasEfforts && (
          <div className="model-picker-col model-picker-col-effort" role="listbox" aria-label="Reasoning effort">
            <div className="model-picker-col-title wn-menu-heading">Effort</div>
            {acpEffortLevels.map((e) => {
              const variant = acpActiveFamily?.byEffort.get(e.id);
              const disabled = !variant;
              const active = acpActive?.effort === e.id;
              return (
                <PickerRow
                  key={e.id}
                  picked={active}
                  disabled={disabled}
                  title={disabled
                    ? `Not offered by ${acpActiveFamily?.label ?? 'this model'}`
                    : effortTitle(e.label, e.description)}
                  onClick={() => {
                    if (!active && variant && variant.modelId !== acpCurrent) onAcpSwitch(variant.modelId);
                  }}
                >
                  <span className="model-picker-row-name wn-title">{e.label}</span>
                </PickerRow>
              );
            })}
          </div>
        )}
        {acpControlEfforts && (
          <div className="model-picker-col model-picker-col-effort" role="listbox" aria-label="Reasoning effort">
            <div className="model-picker-col-title wn-menu-heading">Effort</div>
            {acpControlEfforts.options.map((option) => {
              const active = option.value === acpControlEfforts.currentValue;
              return (
                <PickerRow
                  key={option.value}
                  picked={active}
                  title={effortTitle(acpEffortOptionName(option), option.description)}
                  onClick={() => { if (!active) onAcpEffortControl?.(option.value); }}
                >
                  <span className="model-picker-row-name wn-title">{acpEffortOptionName(option)}</span>
                </PickerRow>
              );
            })}
          </div>
        )}
      </div>
      {acpFolds}
    </>
  );

  const acpPaneClass = !isAcpPane || !onAcpSwitch ? '' : acpGrouped ? ' model-picker-acp model-picker-acp-grouped' : ' model-picker-acp';
  const panel = (
    <div
      className={popped ? `model-picker wn-overlay model-picker-popout${acpPaneClass}${phoneLayer ? ' is-phone-layer' : ''}` : `model-picker wn-overlay${acpPaneClass}`}
      ref={popRef}
      style={popped ? menuPlacementStyle(placement) : undefined}
      // Portal menus still bubble React events into the host row's drag
      // sensors — stop pointerdown at the boundary (menu hard rule).
      onPointerDown={popped ? (e) => e.stopPropagation() : undefined}
      onKeyDown={popped ? undefined : (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || isImeKey(e.nativeEvent)) return;
        e.preventDefault();
        e.stopPropagation();
        if (acpQuery && (e.target as Element).classList?.contains('model-picker-filter')) setAcpQuery('');
        else onClose();
      }}
    >
      <ProviderRail active={engine} pickActive={railPickActive} onSwitch={onProviderSwitch} lockReason={providerLockReason} onClose={onAnchorLost ?? onClose} onLockedPick={setLockedNote} />
      <div className="model-picker-pane">
      {switchNote && <div className="model-picker-switch-note" role="status" data-testid="model-picker-switch-note">{switchNote}</div>}
      {activeEngineUnavailable && <div className="model-picker-switch-note" role="status" data-testid="model-picker-engine-unavailable">{activeEngineUnavailable}</div>}
      {lockedNote && <LockedEngineNote pick={lockedNote} host={host} onClose={onClose} />}
      {/* In place (not a popout), one × closes the picker; a popout closes on Escape or an outside click. */}
      {!popped && (
        <div className="model-picker-header model-picker-header-bare">
          <button className="btn btn-icon btn-sm model-picker-close" onClick={onClose} type="button" aria-label="Close">{ICON_CLOSE}</button>
        </div>
      )}
      {isAcpPane ? acpPane : (<>
      {/* Only when the CLI is not running what was asked: one line above the choices. */}
      {applied && (modelMismatch || effortMismatch) && (
        <div className="model-picker-warn" role="status" data-testid="picker-mismatch"
          title="The CLI is using different settings than requested (env override or unsupported value silently downgraded/ignored).">
          <span className="model-picker-fold-dot" aria-hidden />
          <span>Requested{modelMismatch ? ` ${requestedRow ? catalogRowLabel(requestedRow) : shortModelLabel(liveSettings?.requested?.model ?? currentModel)}` : ''}{effortMismatch ? ` effort ${requestedEffort}` : ''} not applied: running {shortModelLabel(applied.model)}{appliedEffort ? ` · ${appliedEffort}` : ''}</span>
        </div>
      )}

      {/* Two flat columns: Model | Effort. One row per choice, click the row
          to switch, ✓ marks the active one — no descriptions, no per-row
          Switch buttons (design pick, 2026-08-15). The effort column hides
          when the caller has no effort channel (a draft: the CLI's own
          settings decide at spawn). */}
      <div className="model-picker-columns">
        <div className="model-picker-col model-picker-col-models" role="listbox" aria-label="Model">
          <div className="model-picker-col-title wn-menu-heading">Model</div>
          {claudeModelRows.map((row) => {
            if (row.kind === 'current') {
              return (
                <div
                  key={`current:${row.model}`}
                  className="model-picker-row wn-pick-row"
                  data-testid="picker-out-of-catalog"
                  role="option"
                  aria-selected="true"
                  title={!applied && savedModel
                    ? 'Saved model — not in this session\'s selectable catalog; it applies on the next start'
                    : 'Current model — not in this session\'s selectable catalog'}
                >
                  <span className="model-picker-row-name wn-title">{shortModelLabel(row.model)}</span>
                </div>
              );
            }
            if (row.kind === 'auto') {
              return (
                <PickerRow
                  key="auto"
                  picked={row.active}
                  data-testid="picker-auto-row"
                  title={row.title ?? 'No --model flag — the CLI/config default decides'}
                  onClick={() => { if (!row.active) onSwitch(''); }}
                >
                  <span className="model-picker-row-name wn-title">{row.label ?? (row.resolvedLabel ? `Auto (${row.resolvedLabel})` : 'Auto')}</span>
                </PickerRow>
              );
            }

            const m = row.model;
            const isActive = activeRow?.value === m.value;
            const isRequestedNotApplied = modelMismatch && requestedRow?.value === m.value;
            return (
              <PickerRow
                key={m.value}
                picked={isActive}
                className={m.disabled ? 'model-picker-row-disabled' : undefined}
                disabled={m.disabled}
                title={m.disabled
                  ? 'Restricted by your organization\'s settings'
                  : isRequestedNotApplied
                  ? 'You requested this model but the CLI is not using it'
                  : m.description ?? catalogRowLabel(m)}
                onClick={() => { if (!isActive && !m.disabled) onSwitch(m.value); }}
              >
                <span className="model-picker-row-name wn-title">
                  {catalogRowLabel(m)}
                  {isRequestedNotApplied && <>{' '}<span className="model-picker-option-requested wn-glyph">{ICON_WARNING}</span></>}
                </span>
              </PickerRow>
            );
          })}
        </div>
        {onEffortSwitch && (
          <div className="model-picker-col model-picker-col-effort" role="listbox" aria-label="Reasoning effort">
            <div className="model-picker-col-title wn-menu-heading">Effort</div>
            {onEffortDefault && (
              <PickerRow
                picked={currentEffort === undefined}
                data-effort="default"
                title={effortDefaultTitle ?? 'No --effort at start: Claude Code\'s own settings decide'}
                onClick={() => { if (currentEffort !== undefined) onEffortDefault(); }}
              >
                <span className="model-picker-row-name wn-title">
                  Default
                  {effortDefaultLevel && <span className="model-picker-row-group" data-testid="effort-default-level"> · {effortDefaultLevel}</span>}
                </span>
              </PickerRow>
            )}
            {EFFORTS.map((e) => {
              const disabled = !effortSupported
                || (e.id === 'xhigh' && !xhighSupported)
                || (e.id === 'max' && !maxSupported);
              // With no session to read it from, only a level somebody picked is ticked: the engine's own settings decide the rest.
              const active = effortSupported && (onEffortDefault || !sessionId ? e.id === currentEffort : e.id === activeEffort);
              const requestedNotApplied = effortMismatch && e.id === requestedEffort;
              const title = !effortSupported
                ? `Not supported by ${capabilityRow ? catalogRowLabel(capabilityRow) : shortModelLabel(liveModel)}`
                : e.id === 'xhigh' && !xhighSupported
                ? 'X-High needs Fable 5 / Opus 4.7+ / Sonnet 5'
                : e.id === 'max' && !maxSupported
                ? 'Max needs Fable 5 / Opus 4.6+ / Sonnet 4.6'
                : requestedNotApplied
                ? 'You requested this level but the CLI is not using it'
                : effortTitle(e.label, e.description);
              return (
                <PickerRow
                  key={e.id}
                  picked={active}
                  className={requestedNotApplied ? 'model-picker-row-requested' : undefined}
                  disabled={disabled}
                  title={title}
                  data-effort={e.id}
                  onClick={() => { if (!disabled && !active) onEffortSwitch(e.id); }}
                >
                  <span className="model-picker-row-name wn-title">{e.label}{requestedNotApplied && <>{' '}<span className="model-picker-option-requested wn-glyph">{ICON_WARNING}</span></>}</span>
                </PickerRow>
              );
            })}
          </div>
        )}
      </div>
      {claudeFolds}

      </>)}
      </div>{/* .model-picker-pane */}
    </div>
  );

  // Anchored callers get a portal (clipping-proof); legacy callers keep the
  // in-place absolute panel.
  return popped ? createPortal(panel, document.body) : panel;
}
