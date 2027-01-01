/**
 * ComposerModelPill — the composer's model / context / effort pill, plus the
 * ModelPicker it opens.
 *
 * Extracted from SessionPanel so a SECOND surface (the side-thread drawer) can
 * render the identical control instead of growing a near-copy. The component is
 * self-contained: it owns the open state, the anchor ref and the three switch
 * calls, so a caller just drops it into a controls row.
 *
 * Two modes:
 *  · LIVE (default) — `sessionId` + `session` given. Switching a model / effort
 *    hits the session API, optimistically patched through `onOptimistic` and
 *    reverted on failure.
 *  · PENDING — `pending` given. The session does not exist yet, so NOTHING is
 *    sent: picks are reported to the caller and the picker closes. The picker
 *    runs in its draft shape (an "Auto" row, no live get_settings pull).
 */
import { ICON_WARNING } from '@/components/common/Icons';
import { useCallback, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react';
import { ModelPicker, acpModelDisplayName } from './ModelPicker';
import { SessionSpeedReadout, SessionSpeedHeadline } from './SessionSpeedReadout';
import { SubscriptionLimitPillHint, SubscriptionLimitReadout } from './SubscriptionLimitReadout';
import { modelSupportsEffort, SESSION_EFFORTS } from '@open-walnut/core';
import type { SessionEffort } from '@open-walnut/core';
import { setSessionEffort, setSessionModel, setCodexSessionModel } from '@/api/sessions';
import { useSessionUsage, formatModelName, sessionContextWindow, contextBadgeTitle } from '@/hooks/useSessionUsage';
import { useSessionCostPrefetch } from '@/hooks/useSessionCost';
import { shortModelName } from '@/utils/model-name';
import { useComposerRowFit } from '@/components/chat/ComposerControlsBar';
import { useHostModelCatalog } from '@/hooks/useModelCatalog';
import { useShownModel } from './shown-model';
import { refreshSessionControls } from '@/hooks/useSessionControls';
import { useNotificationActions } from '@/contexts/notifications';
import { log } from '@/utils/log';
import type { EngineUiCaps } from '@/utils/engine-capabilities';
import type { SessionRecord } from '@/types/session';
import type { SessionControl } from '@/api/sessions';
import { sessionModeLabel } from './SessionControlPills';
import { acpFamilyName, parseAcpModelId } from './acp-model-id';
import { MenuCaret } from '@/components/controls';

/** A surface whose session does not exist yet — the pick is the caller's to keep. */
export interface ComposerModelPillPending {
  /** Model chosen so far; undefined = Auto (no --model at spawn). */
  model?: string;
  /** Effort chosen so far. */
  effort?: SessionEffort;
  /** A model row was picked. `undefined` = the picker's "Auto" row. */
  onPick: (model: string | undefined) => void;
  /** An effort row was picked. */
  onPickEffort: (effort: SessionEffort) => void;
  /** Host the session will launch on — selects the host-level catalog cache. */
  host?: string;
  /** Folder the session will launch in — the ACP engine probe runs there. */
  cwd?: string;
  /** Offer the picker's "Auto" row (default true). Set false on a surface where
   *  "no pick" already MEANS something else — a fork inherits its parent's model,
   *  which is not the CLI's Auto, and both would report the same `undefined`. */
  allowAuto?: boolean;
}

export interface ComposerModelPillProps {
  /** The LIVE session the pill acts on. undefined = no session yet (see `pending`). */
  sessionId: string | undefined;
  /** That session's record (model, acpModel, effort, host, window fields). */
  session: SessionRecord | null | undefined;
  /** The session's engine capability view — `engineCaps(...)`, never an engine id. */
  engineUi: EngineUiCaps;
  /** Apply an optimistic (or reverted / reconciled) patch to the caller's own
   *  copy of the record. Called with the same field sets the switch handlers
   *  used to write straight into SessionPanel's `setSession`.
   *  SHALLOW MERGE semantics: a key that is absent must stay unchanged, a key
   *  set to `undefined` must be cleared (both cases are used below). */
  onOptimistic: (patch: Partial<SessionRecord>) => void;
  /** Last assistant message carrying a model + usage, for the context-percent
   *  fallback on a session with no live usage event yet. A caller without
   *  history omits it and simply gets no fallback. */
  fallbackAssistant?: { model?: string; usage?: unknown; timestamp?: string };
  /** PENDING mode: no session exists yet, so no switch API is ever called. */
  pending?: ComposerModelPillPending;
  /** Extra sentence appended to the pill's tooltip (what the pick applies to). */
  title?: string;
  /** Bump to OPEN the picker from outside — SessionPanel's `/model` command.
   *  Only the pill that receives it opens. */
  openNonce?: number;
  /** The last `openNonce` a pill opened for, kept by the CALLER so it outlives
   *  the pill (see `useOpenRequest`). */
  openServedRef?: MutableRefObject<number>;
  /** ACP session: the adapter's config options (approval mode, reasoning effort),
   *  shown in the picker's Live strip and, for an engine whose model ids carry no
   *  effort, as its Effort column. */
  controls?: SessionControl[];
  /** Set one of `controls` (the panel's useSessionControls setter). */
  onControl?: (id: string, value: string) => Promise<void>;
  /** Unlocks the picker's engine rail: a task session switches engines inside the
   *  task on its next message (core/sessions/engine-switch.ts). Omitted = locked. */
  onProviderSwitch?: (provider: string) => void;
  /** The task is leaving its engine, so picking that one says something (ModelPicker ProviderRail). */
  railPickActive?: boolean;
  /** Per-engine lock reason for the rail (null = pickable). */
  providerLockReason?: (provider: string) => string | null;
  /** The picker closed: a task session's pick of another engine switches then (EngineSwitch.tsx). */
  onPickerClose?: () => void;
  /** The picker closed without the user meaning it (its pill left the page): a pick is dropped. */
  onPickerCancel?: () => void;
  /** What closing the picker does now (an engine switch picked), shown inside the picker. */
  pickerNote?: string;
  /** Where the session's engine, model and mode came from (LaunchSourceNote), inside the picker. */
  sourceNote?: ReactNode;
}

/**
 * An outside request to open the picker: `/model` bumps `openNonce`, and each
 * value opens the picker once. `servedRef` is the caller's record of the last
 * value a pill opened for. It has to outlive the pill: SessionPanel mounts the
 * pill only once the session record has loaded, and the composer takes `/model`
 * before that, so the pill that mounts then still opens for it, while a pill
 * that remounts after serving a value (or a re-render with the same value) does
 * not reopen. 2026-10-03: the pill counted the value it mounted with as served,
 * so a `/model` picked during the load was dropped (input cleared, no picker).
 * Without a `servedRef`, the value at mount counts as served.
 */
/**
 * An ACP engine's pill names the engine before the model ("Pi · Claude Opus 5.5"): one model runs
 * on several engines, and on Pi a pill that read only "Claude Opus 5.5" left the user unable to
 * tell which engine he was on (2026-11-05). The condensed pill keeps the engine word
 * (shortModelName cuts at " · ").
 */
export function withEngineName(engine: string, model: string | null | undefined): string {
  if (!model) return engine;
  return model.toLowerCase().startsWith(engine.toLowerCase()) ? model : `${engine} \u00b7 ${model}`;
}

export function useOpenRequest(
  openNonce: number | undefined,
  servedRef: MutableRefObject<number> | undefined,
  open: () => void,
): void {
  const lastOpenNonce = useRef(servedRef ? servedRef.current : openNonce);
  useEffect(() => {
    if (openNonce === undefined || openNonce === lastOpenNonce.current) return;
    lastOpenNonce.current = openNonce;
    if (servedRef) servedRef.current = openNonce;
    open();
  }, [openNonce, servedRef, open]);
}

export function ComposerModelPill({
  sessionId, session, engineUi, onOptimistic, fallbackAssistant, pending, title, openNonce, openServedRef,
  controls, onControl, onProviderSwitch, railPickActive, providerLockReason, onPickerClose, onPickerCancel, pickerNote, sourceNote,
}: ComposerModelPillProps) {
  const { notify } = useNotificationActions();
  const [pickerOpen, setPickerOpen] = useState(false);
  // A click on the pill that closes the picker closes it like Escape does (an engine pick switches).
  const togglePicker = () => {
    if (!pickerOpen) { setPickerOpen(true); return; }
    setPickerOpen(false);
    onPickerClose?.();
  };
  // The model pill — the popout picker anchors here (portal to <body>, so a
  // narrow session column can't clip the panel). Kept live by a callback ref as
  // well as the click, because the picker can also be opened WITHOUT a click
  // (the composer's `/model` command → openNonce): a null anchor makes
  // useMenuPlacement park the panel off-screen with nothing to recover it.
  const pillRef = useRef<HTMLElement | null>(null);
  const setPillEl = useCallback((el: HTMLButtonElement | null) => { pillRef.current = el; }, []);

  // External open request (`/model`): each value opens once, so a re-render with
  // the same value can't re-open a picker the user just closed.
  const openPicker = useCallback(() => setPickerOpen(true), []);
  useOpenRequest(openNonce, openServedRef, openPicker);

  // Real-time model + context window usage
  const liveUsage = useSessionUsage(sessionId ?? null);
  // The picker's Cost toggle draws a known number in its first frame (SessionCostStore).
  useSessionCostPrefetch(pending ? null : sessionId ?? null);
  // A pick shows at once: the newer of the usage stream's and the session's model wins (shown-model.ts).
  const liveModel = useShownModel(sessionId, liveUsage.model, session?.model);
  const rawModel = pending
    ? pending.model
    : (liveModel || fallbackAssistant?.model);
  // Auto launch before the CLI reports its model (idle todo-launcher session):
  // the host catalog's 'default' row already knows what Auto resolves to on
  // this host — show "Auto (Opus 5 1M)" instead of a bare "Auto" so the user
  // knows what they're running from second zero.
  const hostCatalog = useHostModelCatalog(session?.host ?? pending?.host);
  const autoResolved = !rawModel
    ? formatModelName(hostCatalog?.models.find((m) => m.value === 'default')?.resolvedModel)
    : '';
  const displayModel = formatModelName(rawModel);
  let contextPercent = liveUsage.contextPercent;
  // Fallback for a page loaded with no live usage event yet (server restart, or
  // a session idle since before this mount): derive it from the last assistant
  // message's tokens. Both halves come from the SERVER when available — the
  // model string can't reveal a custom proxy model's window, and guessing 200K
  // for one was 5x wrong (2026-08-23).
  let badgeUsage = liveUsage;
  // An ACP engine reports context as two numbers the server keeps on the record
  // (contextTokens / modelMaxWindow), not as transcript usage.
  if (contextPercent == null && engineUi.isAcp && session?.contextTokens && session.modelMaxWindow) {
    contextPercent = Math.round(session.contextTokens / session.modelMaxWindow * 100);
    badgeUsage = { ...liveUsage, inputTokens: session.contextTokens, contextWindow: session.modelMaxWindow };
  }
  // A compaction since that reply (Walnut's quiet one writes no reply of its own): the record's prompt
  // cache facts hold what the context is now (2026-11-04 review: the pill read the 89% from before it).
  // A panel open through the compaction still holds the live reading from before it: the compaction wins
  // over a reading older than it.
  const liveSeen = useRef<{ pct: number | null | undefined; at: number }>({ pct: undefined, at: 0 });
  if (liveSeen.current.pct !== liveUsage.contextPercent) liveSeen.current = { pct: liveUsage.contextPercent, at: Date.now() };
  const compactedAt = session?.promptCache?.compactedAt ? Date.parse(session.promptCache.compactedAt) : NaN;
  const replyAt = fallbackAssistant?.timestamp ? Date.parse(fallbackAssistant.timestamp) : NaN;
  const liveBeforeCompaction = contextPercent == null || liveSeen.current.at < compactedAt;
  if (liveBeforeCompaction && Number.isFinite(compactedAt) && !(replyAt > compactedAt) && session?.promptCache) {
    const totalInput = session.promptCache.tokens;
    const ctx = sessionContextWindow(session.modelMaxWindow, rawModel, totalInput, session.autoCompactAt, session.modelMaxWindowSource);
    if (totalInput > 0 && ctx != null) {
      // Auto-compact off: 100% is where the session stops (the server's stopsAt, kept on the record).
      contextPercent = Math.round(totalInput / (session.contextStopsAt ?? ctx.window) * 100);
      badgeUsage = {
        ...liveUsage, inputTokens: totalInput, contextWindow: ctx.window, contextWindowEstimate: ctx.estimate,
        autoCompactAt: liveUsage.autoCompactAt ?? session.autoCompactAt,
        stopsAt: liveUsage.stopsAt ?? session.contextStopsAt,
      };
    }
  }
  if (contextPercent == null && fallbackAssistant?.usage) {
    const u = fallbackAssistant.usage as Record<string, number>;
    const totalInput = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
    const ctx = sessionContextWindow(session?.modelMaxWindow, rawModel, totalInput, session?.autoCompactAt, session?.modelMaxWindowSource);
    if (totalInput > 0 && ctx != null) {
      contextPercent = Math.round(totalInput / (session?.contextStopsAt ?? ctx.window) * 100);
      badgeUsage = {
        ...liveUsage, inputTokens: totalInput, contextWindow: ctx.window, contextWindowEstimate: ctx.estimate,
        autoCompactAt: liveUsage.autoCompactAt ?? session?.autoCompactAt,
        stopsAt: liveUsage.stopsAt ?? session?.contextStopsAt,
      };
    }
  }

  // The newest pick of each kind: an older pick's late answer (a host can take a minute to say
  // it did not confirm one) never puts the pill back over a pick made since.
  const pickSeq = useRef({ model: 0, effort: 0 });

  const handleModelSwitch = useCallback((model: string) => {
    setPickerOpen(false);
    if (pending) {
      // No session to switch — the caller keeps the pick. '' is the picker's
      // "Auto" row (autoRow calls onSwitch('')), which means "no --model".
      pending.onPick(model || undefined);
      // Picking a model closes the picker: the same close as Escape or a click outside.
      onPickerClose?.();
      return;
    }
    if (!sessionId) return;
    // Live switch via apply_flag_settings (no respawn, no message send) — same
    // mechanism as effort. Optimistically reflect it, then reconcile from the
    // get_settings read-back (effectiveModel = the CLI's true runtime model).
    const prevModel = session?.model;
    const mine = ++pickSeq.current.model;
    const newest = () => pickSeq.current.model === mine;
    onOptimistic({ model });
    // The pill already named the pick: when it goes back, say why.
    const sayFailed = (body: string) => notify({
      kind: 'operation-error',
      toastReason: 'failure', severity: 'error',
      title: 'Model switch failed',
      body,
      persistent: false,
      dedupKey: `model-switch:${sessionId}:${Date.now()}`,
      sessionId,
    });
    setSessionModel(sessionId, model).then((res) => {
      if (res.effectiveModel && newest()) {
        onOptimistic({ model: res.effectiveModel });
      }
      // A read-back that names another model: Claude Code kept it (session-controls.ts rejectedByCli).
      if (!res.appliedLive && res.effectiveModel) {
        log.warn('session-panel', 'model switch not taken by the CLI', { sessionId, model, effectiveModel: res.effectiveModel });
        sayFailed(`Claude Code kept ${formatModelName(res.effectiveModel) || res.effectiveModel}.`);
      }
    }).catch((error) => {
      if (newest()) onOptimistic({ model: prevModel });
      const message = error instanceof Error ? error.message : String(error);
      log.error('session-panel', 'model switch failed', { sessionId, model, error: message });
      sayFailed(message);
    });
  }, [sessionId, session?.model, onOptimistic, pending, onPickerClose, notify]);

  // ACP model switch — optimistic, revert + notify on failure. Same contract
  // the retired standalone Codex picker had, now driven from the shared
  // two-pane picker's ACP pane for every ACP engine.
  const handleAcpModelSwitch = useCallback((modelId: string) => {
    setPickerOpen(false);
    if (pending) {
      pending.onPick(modelId || undefined);
      onPickerClose?.();
      return;
    }
    if (!sessionId) return;
    const previous = session?.acpModel;
    const previousName = session?.acpModelName;
    if (modelId === previous) return;
    // Drop the advertised name with the id: it belongs to the OLD model, and the
    // pill prefers it, so keeping it would label the new model with the old name
    // until the server record comes back.
    const mine = ++pickSeq.current.model;
    onOptimistic({ acpModel: modelId, acpModelName: undefined });
    setCodexSessionModel(sessionId, modelId).then(() => {
      void refreshSessionControls(sessionId).catch((error) => {
        log.warn('session-controls', 'failed to refresh controls after model change', { sessionId, error: String(error) });
      });
    }).catch((error) => {
      if (pickSeq.current.model === mine) onOptimistic({ acpModel: previous, acpModelName: previousName });
      log.error('session-panel', 'acp model switch failed', {
        sessionId,
        modelId,
        engine: engineUi.id,
        error: error instanceof Error ? error.message : String(error),
      });
      notify({
        kind: 'operation-error',
        toastReason: 'failure', severity: 'error',
        title: `${engineUi.displayName} model switch failed`,
        body: error instanceof Error ? error.message : String(error),
        persistent: false,
        dedupKey: `acp-model-switch:${sessionId}:${Date.now()}`,
        sessionId,
      });
    });
  }, [sessionId, session?.acpModel, session?.acpModelName, notify, engineUi.id, engineUi.displayName, onOptimistic, pending, onPickerClose]);

  const handleEffortSwitch = useCallback((effort: SessionEffort) => {
    setPickerOpen(false);
    if (pending) {
      pending.onPickEffort(effort);
      onPickerClose?.();
      return;
    }
    if (!sessionId) return;
    // Optimistically reflect the requested effort so the pill/badge updates immediately.
    // Backend delivers it via apply_flag_settings, then READS BACK the CLI's true effort.
    // Reconcile effectiveEffort from the response so the badge shows what the CLI actually
    // uses (and flags an env/model override). Revert on failure (model rejected the level).
    const prevEffort = session?.effort;
    const prevEffective = session?.effectiveEffort;
    const mine = ++pickSeq.current.effort;
    const newest = () => pickSeq.current.effort === mine;
    onOptimistic({ effort });
    setSessionEffort(sessionId, effort).then((res) => {
      // Trust the CLI read-back: effectiveEffort is what actually took (may differ).
      if (newest()) onOptimistic({ effort, ...(res.effectiveEffort ? { effectiveEffort: res.effectiveEffort } : {}) });
    }).catch((error) => {
      if (newest()) onOptimistic({ effort: prevEffort, effectiveEffort: prevEffective });
      // The pill already named the pick: when it goes back, say why (as a model switch does).
      const message = error instanceof Error ? error.message : String(error);
      log.error('session-panel', 'effort switch failed', { sessionId, effort, error: message });
      notify({
        kind: 'operation-error',
        toastReason: 'failure', severity: 'error',
        title: 'Effort switch failed',
        body: message,
        persistent: false,
        dedupKey: `effort-switch:${sessionId}:${Date.now()}`,
        sessionId,
      });
    });
  }, [sessionId, session?.effort, session?.effectiveEffort, onOptimistic, pending, onPickerClose, notify]);

  const extraTitle = title ? ` ${title}` : '';

  // ACP picker facts: the adapter's own effort select and approval mode.
  const effortControl = controls?.find((control) => control.category === 'thought_level');
  const modeControl = controls?.find((control) => control.id === 'mode');
  const acpEffort = effortControl?.currentValue
    ?? (session?.acpModel ? parseAcpModelId(session.acpModel).effort ?? undefined : undefined);
  const acpLive = engineUi.isAcp && !pending && sessionId ? {
    live: session?.process_status === 'running' || session?.process_status === 'idle',
    ...(acpEffort ? { effort: acpEffort } : {}),
    ...(modeControl ? { mode: sessionModeLabel(modeControl) } : {}),
  } : undefined;
  // Names the model a turn ran on (the user may have switched since): the
  // catalog's family name, else an advertised name seen for that family with
  // its effort tail cut ("GPT-6.1 Sol (high)" → "GPT-6.1 Sol"), else the id.
  const acpCurrentFamily = session?.acpModel ? parseAcpModelId(session.acpModel).familyId : undefined;
  const acpAdvertised = session?.acpModel && session.acpModelName
    ? acpModelDisplayName(session.acpModel, session.acpModelName)?.replace(/\s*\([^)]*\)\s*$/, '')
    : undefined;
  // An effort switch clears the advertised name until the engine answers, so
  // names already learned for a family are kept (idempotent, safe in render).
  const acpFamilyNamesRef = useRef(new Map<string, string>());
  if (acpCurrentFamily && acpAdvertised) acpFamilyNamesRef.current.set(acpCurrentFamily, acpAdvertised);
  const acpTurnModelLabel = useCallback((catalogLabel: (familyId: string) => string | undefined) => (model: string | undefined) => {
    if (!model) return undefined;
    const familyId = parseAcpModelId(model).familyId;
    return catalogLabel(familyId) || acpFamilyNamesRef.current.get(familyId) || acpFamilyName(familyId);
  }, [acpCurrentFamily, acpAdvertised]);
  const acpContextUsed = liveUsage.inputTokens ?? session?.contextTokens;
  const acpContext = engineUi.isAcp && acpContextUsed
    ? { used: acpContextUsed, size: liveUsage.contextWindow ?? session?.modelMaxWindow }
    : undefined;
  const handleAcpEffortControl = useCallback((value: string) => {
    setPickerOpen(false);
    onPickerClose?.();
    if (!effortControl || !onControl) return;
    void onControl(effortControl.id, value).catch((error) => {
      log.warn('session-controls', 'effort change failed', { sessionId, error: String(error) });
    });
  }, [effortControl, onControl, sessionId, onPickerClose]);

  // In a condensed controls row the pill is one family word ("Opus"), followed
  // by the percentage only while the row has room for it; the effort badge
  // waits for a wider column. The row decides (ComposerControlsBar measures the
  // short form and the detail apart); the pill only renders what it is told.
  const fit = useComposerRowFit();
  // A condensed pill shows one family word ("Codex"); its name still says the whole model, so a
  // screen reader (and a test looking for "GPT Fast") hears which one is picked.
  const condensedName = (label: string) => fit.condensed && shortModelName(label) !== label
    ? `${label}${contextPercent != null ? `, ${contextPercent}% context used` : ''}` : undefined;
  const acpLabel = withEngineName(engineUi.displayName, acpModelDisplayName(pending ? pending.model : session?.acpModel, pending ? undefined : session?.acpModelName));
  const cliLabel = displayModel || (autoResolved ? `Auto (${autoResolved})` : 'Auto');
  const renderLabel = (label: string, detail: ReactNode) => fit.condensed ? (
    <>
      <span className="composer-model-pill-short">{shortModelName(label)}</span>
      {fit.showDetail && detail}
    </>
  ) : (
    <>
      <span className="composer-model-pill-label">{label}</span>
      {detail}
    </>
  );

  // EVERY engine opens the SAME two-pane picker (provider rail | models) — an
  // ACP session just opens it on the ACP pane, with the others greyed.
  const pill = engineUi.isAcp ? (
    <button
      type="button"
      className={`btn btn-sm btn-ghost${fit.condensed ? ' btn-tight' : ''} composer-model-pill`}
      ref={setPillEl}
      aria-haspopup="dialog"
      aria-expanded={pickerOpen}
      title={`Switch ${engineUi.displayName} model${extraTitle}`}
      aria-label={condensedName(acpLabel)}
      onClick={(e) => { pillRef.current = e.currentTarget; togglePicker(); }}
    >
      {/* 3 tiers: the provider's own name (minus its provider prefix — a pill
          reading "Amazon Bedrock/Claude…" is all provider, no model), else
          prettify the id, else the engine. */}
      {renderLabel(
        acpLabel,
        contextPercent != null && (
          <span className="session-detail-context-pct" data-condensed-detail title={`Context ${contextPercent}% used`}> {contextPercent}%</span>
        ),
      )}
      {!fit.condensed && <MenuCaret />}
    </button>
  ) : (
    // No rawModel yet ≠ no pill: a todo-launcher quick start (empty first
    // message) idles with a model-less record until its first real turn, and
    // hiding the pill would hide the ONLY model/effort entry point. Render
    // "Auto"; the picker itself live-pulls the truth.
    <button
      type="button"
      className={`btn btn-sm btn-ghost${fit.condensed ? ' btn-tight' : ''} composer-model-pill`}
      ref={setPillEl}
      aria-haspopup="dialog"
      aria-expanded={pickerOpen}
      title={`${rawModel || (autoResolved ? `Auto — CLI default resolves to ${autoResolved} on this host` : 'Model not reported yet (Auto)')} — click to switch model / effort${extraTitle}`}
      aria-label={condensedName(cliLabel)}
      onClick={(e) => { pillRef.current = e.currentTarget; togglePicker(); }}
    >
      {renderLabel(
        cliLabel,
        contextPercent != null && (
          <span
            className="session-detail-context-pct"
            data-condensed-detail
            style={{
              color: contextPercent > 80 ? 'var(--error)'
                : contextPercent > 50 ? 'var(--warning, #ff9500)'
                : 'var(--fg-muted)',
            }}
            title={contextBadgeTitle(badgeUsage, contextPercent)}
          >
            {' '}{badgeUsage.contextWindowEstimate && badgeUsage.stopsAt == null ? '~' : ''}{contextPercent}%
          </span>
        ),
      )}
      {!pending && sessionId && <SubscriptionLimitPillHint host={session?.host} sessionId={sessionId} />}
      {!fit.condensed && modelSupportsEffort(rawModel) && (() => {
        // Badge shows the CLI's TRUE effort (effectiveEffort, read back via
        // get_settings) — falling back to the requested level. When the CLI
        // overrode the request (env / downgrade), flag it.
        //
        // NO fabricated default. This used to fall back to DEFAULT_SESSION_EFFORT
        // ('high') and render it exactly like a confirmed reading — which is how
        // the pill came to say "High" while the picker said "X-High" for the same
        // session: the user's level lives in the CLI's OWN settings.json
        // (effortLevel), which Walnut never requests, so record.effort is
        // undefined and the guess was simply wrong. An honest gap beats a
        // confident wrong number: render nothing until a real value exists (the
        // session-start read-back fills it in ~1.5s via session:settings-applied).
        const shown = pending ? pending.effort : (session?.effectiveEffort ?? session?.effort);
        if (!shown) return null;
        const overridden = !pending && session?.effectiveEffort != null && session?.effort != null
          && session.effectiveEffort !== session.effort;
        const badgeTitle = overridden
          ? `Reasoning effort: ${session!.effectiveEffort} (requested ${session!.effort}, overridden by env/model)`
          : !pending && session?.effectiveEffort
          ? `Reasoning effort: ${session.effectiveEffort} (confirmed by CLI)`
          : `Reasoning effort: ${shown} (requested — not yet confirmed by the CLI)`;
        // Same label table the picker's segments use, so one truth reads the same
        // on both surfaces ("X-High", not the raw id "xhigh").
        const label = SESSION_EFFORTS.find((e) => e.id === shown)?.label ?? shown;
        return (
          <span className="session-detail-effort-badge" title={badgeTitle}>
            {' · '}{label}{overridden && <>{' '}<span className="wn-glyph">{ICON_WARNING}</span></>}
          </span>
        );
      })()}
      {!fit.condensed && <MenuCaret />}
    </button>
  );

  return (
    <>
      {pill}
      {pickerOpen && (
        <ModelPicker
          currentModel={rawModel}
          currentEffort={pending ? pending.effort : (session?.effectiveEffort ?? session?.effort)}
          // PENDING: no sessionId ⇒ no get_settings / live-catalog pull, and the
          // ACP pane runs its DRAFT probe instead of asking a live adapter.
          sessionId={pending ? undefined : sessionId}
          host={pending ? pending.host : session?.host}
          cwd={pending?.cwd}
          onSwitch={handleModelSwitch}
          onEffortSwitch={handleEffortSwitch}
          onClose={() => { setPickerOpen(false); onPickerClose?.(); }}
          onAnchorLost={() => { setPickerOpen(false); onPickerCancel?.(); }}
          switchNote={pickerNote}
          sourceNote={sourceNote}
          // A task session's rail is unlocked (onProviderSwitch): another engine
          // takes over when the picker closes, in a new session of the same task.
          // Without it (a side thread) the others stay locked.
          engine={engineUi.id}
          onProviderSwitch={onProviderSwitch}
          railPickActive={railPickActive}
          providerLockReason={providerLockReason}
          acpCurrentModelId={pending ? pending.model : session?.acpModel}
          onAcpSwitch={engineUi.isAcp ? handleAcpModelSwitch : undefined}
          // PENDING: "Auto" is a real choice (no --model at spawn) — the picker's
          // draft affordance reports it as onSwitch('').
          autoRow={pending && pending.allowAuto !== false
            ? { resolvedLabel: autoResolved, active: !pending.model }
            : undefined}
          anchorRef={pillRef}
          acpLive={acpLive}
          acpContext={acpContext}
          acpEffortControl={effortControl}
          onAcpEffortControl={onControl ? handleAcpEffortControl : undefined}
          speedReadout={!pending && sessionId
            ? (engineUi.isAcp
              ? (catalogLabel) => <SessionSpeedReadout sessionId={sessionId} session={session} modelLabel={acpTurnModelLabel(catalogLabel)} />
              : <><SessionSpeedReadout sessionId={sessionId} session={session} /><SubscriptionLimitReadout host={session?.host} /></>)
            : undefined}
          speedHeadline={!pending && sessionId ? <SessionSpeedHeadline sessionId={sessionId} session={session} /> : undefined}
        />
      )}
    </>
  );
}
