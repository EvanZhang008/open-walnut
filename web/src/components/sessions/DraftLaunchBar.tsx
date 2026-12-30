/**
 * DraftLaunchBar: the draft column's launch config, stacked directly ABOVE the
 * composer (bottom-up, the approved v4 layout): a normal chat has no
 * folder/project controls inside its composer, so these live just outside it,
 * closest to the two verbs they configure.
 *
 * Rows, top → bottom (R6 order):
 *   1. quick access: a "Quick folders" caption, then the folder chips (label =
 *      the folder BASENAME), then a divider. TOPMOST because this is the row whose
 *      CONTENT changes most across launches (top-4-by-use + 4-most-recent, see
 *      `quickDirsFor`): a row that moves between sessions must not sit where the
 *      user aims for a fixed control. Within one draft the row is STABLE:
 *      membership is a pure function of the cache, picks never reshuffle it (the
 *      current folder's chip just renders active). The caption + divider are what
 *      let the row hold eight chips: unlabelled and flush against the rows below,
 *      the whole stack read as one wall of buttons with no way to tell which button
 *      answered which question (user feedback).
 *   2. folder/host + project: "Folder/Host: x · host", then (once there is one)
 *      "Project: y", then More (DraftLaunchPills). FIXED as the last row: "where
 *      does this run" is the statement the composer answers, so it stays glued
 *      to it and never moves. The project follows the folder and is changed in
 *      More (2026-09-24: the always-present "Inbox" pill read as noise, and
 *      neither pill said what it was).
 * Plus:  the folder picker, POPPED OUT of the column: portalled to <body>
 *        (a ~300px column can't contain a browsing surface, and any in-column
 *        placement gets painted over by sibling panels) but ANCHORED to the
 *        cwd pill via useMenuPlacement, so it opens from where you clicked.
 *
 * Between the two, only when there is something to say:
 *    . the legend "✦ = decided by Walnut", over non-empty text while anything on
 *      the bar carries a ✦ (draftDecisionsKeyVisible);
 *    . the decision chips (tier, priority, start, due, unread; draft-decisions.ts),
 *      each decided field on its own fixed slot, ✦ when the background parse
 *      decided it. Their OWN row above the pills, so a parse that adds chips
 *      pushes only the rows above it and the folder pill never moves.
 *   The pills row ends with More. More and every chip open the ONE draft menu
 *   (DraftTaskMenuPopover, controller in DraftDecisionRow) anchored where the
 *   click was; its rows are the board kebab's. The old always-visible tier row
 *   (removed 2026-09-15 for its complexity) and the header ⋮ that
 *   replaced it (2026-09-23) are both gone: a decision is shown only once one
 *   was made, and questioned where it is shown.
 *   Ask Walnut (with its tab) gets its own row, `.draft-walnut-meta-row`, with
 *   the chips the user set and More, and no folder/project pills. Bound, fork
 *   and pinned-walnut drafts get neither (the owner omits onTaskFieldChange): a
 *   bound draft's task already exists and its header shows the real task's
 *   kebab; a fork inherits the source task's meta. A repair (Fix Walnut)
 *   gets More without its Project row: the server files it under 'Walnut'. The folder
 *   picker (SessionPathSelector) picks only a folder and a host (user,
 *   2026-10-29: the engine and Pin rows it used to carry moved out); it hands
 *   back the row's meta plus the folder's launch memory, rebased per field on
 *   confirm (the snapshot taken when it opened rides along as onPathChange's 4th
 *   argument). Tier, priority and dates live in More; the permission mode and
 *   the model + engine stay in the composer's controls row, where a real
 *   session's mode and model pills sit.
 *
 * With the experiment `project_first_start` a plain new draft has no launch bar: its Project +
 * Where row sits above the composer and its lower row under it (DraftSessionPanel's v6 layout,
 * DraftWhereRow, DraftLowerRow). This bar is every other draft's (and all of them with it off).
 *
 * The pills keep their original class names AND the `.draft-composer-bar`
 * container marker: that pair is the documented DOM hook the browser specs use to
 * reach them, and moving the row must not force every spec to re-learn where it
 * lives.
 */

import { shownFolderName } from '@/utils/home-folder';
import { onHomeDefault } from './draft-home-default';
import { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { useDraftMoreMenu } from './useDraftMoreMenu';
import type { WorkingDirEntry } from '@/api/sessions';
import { serverNow, useAllHostStatus, useHostStatusHydration } from '@/hooks/useHostStatus';
import { hostDotOf, type HostDot } from '@open-walnut/host-problem';
import { HostStatusDot } from './path-selector/HostStatusDot';
import { hostDisplayLabel, localHostLabel } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { SessionPathSelector, type QuickStartPath, type QuickStartTaskMeta } from './SessionPathSelector';
import {
  applyLaunchMemory, quickDirsFor,
  type DraftAiField, type DraftColumn, type DraftTaskField, type DraftTaskFieldPatch,
} from './draft-column';
import { DraftDecisionChips, DraftMoreButton } from './DraftDecisionRow';
import { DraftTaskMenuPopover } from './DraftTaskMenu';
import { DraftFolderPill, DraftPillsBreak, DraftProjectChip } from './DraftLaunchPills';
import { DraftWorkspaceAutoChip, DraftWorkspaceRow } from '@/components/workspaces/DraftWorkspaceRow';
import { DraftWorkspaceMenuItem } from '@/components/workspaces/DraftWorkspaceMenuItem';
import { draftProjectChip, draftProjectIsNew, draftProjectProvenance } from './draft-project-chip';
import { SyncChoiceChip } from '@/components/tasks/SyncChoice';
import { Chip, ChipGroup } from '@/components/controls';
import { ICON_CLOSE } from '@/components/common/Icons';
import '@/styles/pods.css';
import { POD_HOST_PREFIX, podOptionLine, useDraftPod, type PodPick } from './draft-pod';

/** `host::cwd`: one directory's identity (same as draft-column's dirKey). */
function chipKey(d: { cwd: string; host: string | null }): string {
  return `${d.host || '__local__'}::${d.cwd}`;
}

interface Props {
  draft: DraftColumn;
  pickerOpen: boolean;
  onOpenPicker: () => void;
  onClosePicker: () => void;
  /** `openedMeta`: the row's meta when the folder picker OPENED, so the owner can
   *  rebase per field (a parse that landed meanwhile is not overwritten by the
   *  picker's stale copy). Absent for a quick folder chip. */
  onPathChange: (draftId: string, path: QuickStartPath, meta: QuickStartTaskMeta, openedMeta?: QuickStartTaskMeta) => void;
  onProjectChange: (draftId: string, project: string) => void;
  /** Registry membership (case-insensitive): a project the launch will create
   *  reads "New project: x" (folder-derived or AI-invented name). */
  isKnownProject: (name: string) => boolean;
  /** Bound draft: a project pick MOVES the existing task now (its launch reuses
   *  the task and never refiles it). */
  onBoundProjectMove?: (project: string) => void;
  /** Called after a chip pick so the owner can put the caret back in the composer. */
  onAfterQuickPick?: () => void;
  /** A More or chip edit of task fields. Present = decision chips + More + the
   *  menu; absent (bound, fork, repair, pinned walnut drafts) = none of them. */
  onTaskFieldChange?: (draftId: string, patch: DraftTaskFieldPatch) => void;
  /** "Use Walnut's pick": hand one field back to the background parse. */
  onReturnFieldToWalnut?: (draftId: string, field: DraftTaskField) => void;
  /** The composer's current text: gates the ✦ legend, and typing closes the menu. */
  composerText: string;
  /** The composer textarea: a mouse-opened menu puts the caret back there. */
  getComposer: () => HTMLTextAreaElement | null;
  /** Bumped by the composer's Mod+. shortcut: opens the menu from More. */
  openMenuNonce?: number;
  /** The folder pill's words with no folder picked, where a start needs none (DraftFolderPill). */
  emptyFolder?: string;
  /** The project chip shows before a project is set ("Project: Inbox"). */
  alwaysProject?: boolean;
  /** With `emptyFolder`: a picked folder gets a × that goes back to none. */
  onClearFolder?: (draftId: string) => void;
  /** false: the host's launch makes no isolated workspace (the browser extension), so none is offered. */
  workspaces?: boolean;
}

/** The chip label: the folder's name, the host's home as `~` (utils/home-folder.ts). */
function chipName(d: { cwd: string; host?: string | null }): string {
  return shownFolderName(d.cwd, d.host);
}

export function DraftLaunchBar({
  draft, pickerOpen, onOpenPicker, onClosePicker,
  onPathChange, onProjectChange, isKnownProject, onBoundProjectMove, onAfterQuickPick,
  onTaskFieldChange, onReturnFieldToWalnut, composerText, getComposer, openMenuNonce, emptyFolder, alwaysProject, onClearFolder, workspaces = true,
}: Props) {
  useServerPlatform();
  // Anchor for the folder picker's POPOUT: the panel portals to <body> (so the
  // column can't clip it and siblings can't paint over it) but opens FROM this
  // pill: "pops from where you clicked", not a centered modal.
  const cwdPillRef = useRef<HTMLButtonElement>(null);
  const {
    menu, moreRef, decisionsOn, priorityVisible, decisionChips, keyVisible, walnutPicks, handleTaskFieldChange, handleReturnToWalnut,
  } = useDraftMoreMenu(draft, { getComposer, composerText, openMenuNonce, onTaskFieldChange, onReturnFieldToWalnut });

  // The row's meta at the moment the folder picker opened: the owner rebases
  // the picker's returned meta against it field by field (onPathChange's 4th
  // argument). Captured in the commit that opens it, the same one whose
  // `initialMeta` the picker hands back.
  const pickerOpenMetaRef = useRef<QuickStartTaskMeta | null>(null);
  useLayoutEffect(() => {
    pickerOpenMetaRef.current = pickerOpen ? draft.meta : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- snapshot at open only
  }, [pickerOpen]);

  // A quick chip is a full path pick: it goes through the SAME onPathChange the
  // picker uses (so it pins the cwd and can't be overwritten by a late project
  // default), carrying that folder's remembered model/engine unless the user has
  // already edited the meta. The PROJECT rides the same write: the owner's
  // handleDraftPathChange derives it from the folder (registry owner, else the
  // basename the launch will auto-create; see projectForFolderPick), so one click
  // configures both, which is the whole point of the row.
  const pickDir = useCallback((d: WorkingDirEntry) => {
    onPathChange(
      draft.id,
      { cwd: d.cwd, host: d.host, ...(d.hostLabel ? { hostLabel: d.hostLabel } : {}) },
      draft.metaTouched ? draft.meta : applyLaunchMemory(draft.meta, d.lastLaunch),
    );
    onAfterQuickPick?.();
  }, [draft.id, draft.meta, draft.metaTouched, onPathChange, onAfterQuickPick]);

  const isFork = !!draft.forkOf;
  // Ask Walnut: folder and project are server-owned facts (WALNUT_HOME /
  // 'Walnut'), so the pills render read-only, the same treatment as a fork.
  const isWalnut = !!draft.walnut;
  // Fix Walnut: the server files the repair under 'Walnut' whatever the
  // client sends, so its More edits the task fields but offers no project.
  const isRepair = draft.intent === 'fix-walnut';
  const projectMenu = decisionsOn && !isRepair;
  const projectChip = draftProjectChip(draft, { isKnownProject, hasMenu: projectMenu, always: alwaysProject });
  const pickProject = useCallback((project: string) => {
    if (draft.taskId) onBoundProjectMove?.(project);
    else onProjectChange(draft.id, project);
  }, [draft.taskId, draft.id, onBoundProjectMove, onProjectChange]);
  const menuProject = projectMenu && !isWalnut ? {
    value: draft.project ?? '',
    isNew: draftProjectIsNew(draft, isKnownProject),
    why: draftProjectProvenance(draft, isKnownProject),
    onPick: (project: string) => onProjectChange(draft.id, project),
  } : undefined;
  // No quick chips on a fork draft: the folder is immutable, so a row of other
  // folders would be five inert buttons (or worse, five ways to break the fork).
  // Same for Ask Walnut.
  const chipDot = useQuickChipHostDots();
  // A host that is off (a test server) never runs a session: its chips would only be refused.
  const chips = (isFork || isWalnut ? [] : quickDirsFor({ cwd: draft.cwd, host: draft.host ?? null, hostLabel: draft.hostLabel }))
    .filter((d) => !d.host || chipDot(d.host)?.kind !== 'off');
  const currentKey = chipKey({ cwd: draft.cwd, host: draft.host ?? null });
  const chipHostLabel = useQuickChipHostLabels(chips);
  const isAi = (field: DraftAiField) => !!draft.aiFields?.has(field);
  // A Kubernetes pod of its own, for a repository set up for it (draft-pod.ts): in the picker after the
  // machines, and on the pill while it is where the task runs.
  const machineName = hostDisplayLabel(draft.host, undefined, draft.hostLabel);
  const pod = useDraftPod({ id: draft.id, cwd: draft.cwd, host: draft.host ?? null, project: draft.project }, isFork || isWalnut || isRepair || !!draft.orgLead || !workspaces);
  const podTabs = useMemo(() => pod.options.map((o) => ({ key: `${POD_HOST_PREFIX}${o.backend}`, label: o.label, kind: 'pod' as const, line: podOptionLine(o, machineName) })), [pod.options, machineName]);

  return (
    <div className="draft-launch-bar">
      {/* ROW 1: the volatile row goes on top (see the header note).
          The row's MEMBERSHIP never changes on a pick: the chip for the draft's
          current folder stays, rendered active, and clicking it is a no-op. The
          first shape removed it, which reshuffled every other chip under the
          cursor 21ms after a pick; a double-click then re-picked the folder the
          user had just left. */}
      {chips.length > 0 && (
        <div className="draft-quick-block">
          {/* The group's CAPTION, on its own line ABOVE the chips.
              Not decoration: these chips are folders and the row below is folder
              + project: eight unlabelled pills stacked on another unlabelled row
              is where the panel stopped being readable (user feedback). It sits
              above rather than inline because an inline key indents only the
              FIRST wrapped line: at eight chips the row wraps, and rows two and
              three then started a key-width to the left of row one while the
              pills started somewhere else again. Above the group, every row in
              the stack shares ONE left edge and the chips get the full width. A
              caption, not a control: no tab stop, no click target. */}
          <span className="draft-quick-key">Quick folders</span>
          <ChipGroup className="draft-quick-chips" role="group" aria-label="Quick folders">
            {chips.map(d => {
              const active = chipKey({ cwd: d.cwd, host: d.host ?? null }) === currentKey;
              const dot = d.host ? chipDot(d.host, d.hostLabel) : null;
              const saysSomething = !!dot && CHIP_DOT_KINDS.includes(dot.kind);
              return (
                <Chip
                  key={chipKey({ cwd: d.cwd, host: d.host ?? null })}
                  className={`draft-quick-chip${active ? ' draft-quick-chip-active' : ''}`}
                  pressed={active}
                  // Truly disabled (not a click-less button): a focusable control
                  // that ignores Enter is a keyboard dead end. The active style
                  // reads on (the shared chip never dims a picked chip that is disabled).
                  disabled={active}
                  onClick={() => pickDir(d)}
                  // The same one sentence as the host's picker tab when the host has something to say.
                  title={saysSomething ? dot!.title : d.host ? `${d.cwd} (on ${hostDisplayLabel(d.host, undefined, d.hostLabel)})` : d.cwd}
                >
                  {chipName(d)}
                  {chipHostLabel(d) && <>{' '}<span className="draft-quick-chip-host">· {chipHostLabel(d)}</span></>}
                  {saysSomething && <HostStatusDot dot={dot!} host={d.host ?? undefined} className="draft-pill-dot" />}
                </Chip>
              );
            })}
          </ChipGroup>
        </div>
      )}

      {/* The ✦ legend: a key, not a heading. It explains the mark and claims no
          pill, so a folder the user picked (no ✦) is not read as Walnut's. */}
      {keyVisible && (
        <span className="draft-decisions-key">
          <span className="draft-decisions-key-mark">✦</span> = decided by Walnut
        </span>
      )}

      {/* The decision chips: their OWN row above the pills (see the header). */}
      {decisionsOn && !isWalnut && <DraftDecisionChips chips={decisionChips} menu={menu} />}

      {/* Ask Walnut: the chips the user set, and More. Deliberately NOT a
          `.draft-composer-bar` (that marker means "the folder/project row"). */}
      {decisionsOn && isWalnut && (
        <div className="draft-launch-pills draft-walnut-meta-row">
          <DraftDecisionChips chips={decisionChips} menu={menu} />
          <DraftMoreButton menu={menu} moreRef={moreRef} priorityVisible={priorityVisible} />
        </div>
      )}

      {/* ROW 2, FIXED last: directly above the composer, always.
          A FORK draft resumes the source conversation in place, so its folder
          and project are facts, not choices; both pills render read-only.
          Ask Walnut renders NO pills at all: folder and project are server
          facts ('Ask Walnut' / WALNUT_HOME), and a read-only pill in the
          folder pill's usual slot read as "runs in that folder" (user). */}
      {/* The "Isolated workspace" body, right above the folder it isolates: nothing
          while off (the switch is in More), so a folder pick never grows the bar.
          A bound draft has no More: its inline toggle shows from the first paint. */}
      {!isWalnut && !isFork && workspaces && !pod.current && <DraftWorkspaceRow draftId={draft.id} cwd={draft.cwd} host={draft.host ?? null} boundTaskId={draft.taskId} project={draft.project} />}

      {/* The pill names the cluster; that it has no room, and what happens then, reads whole over it. */}
      {pod.current?.full && <div className="draft-pod-full" role="status" data-testid="draft-pod-full">{podOptionLine(pod.current, machineName)}.</div>}

      {!isWalnut && (
        <div className="draft-launch-pills draft-composer-bar">
          <DraftFolderPill
            draft={draft}
            pillRef={cwdPillRef}
            pickerOpen={pickerOpen}
            ai={isAi('cwd')}
            onOpenPicker={onOpenPicker}
            {...(emptyFolder ? { emptyFolder } : {})}
            {...(pod.current ? { pod: { label: pod.current.label, line: podOptionLine(pod.current, machineName) } } : {})}
          />
          {emptyFolder && onClearFolder && draft.cwd && !isFork && (
            <button
              type="button"
              className="btn btn-icon btn-sm session-action-chip draft-folder-clear"
              data-testid="draft-folder-clear"
              aria-label={`Use ${emptyFolder} folder instead`}
              title={`The task works in a folder of its own instead of ${draft.cwd}`}
              onClick={() => { onClearFolder(draft.id); onAfterQuickPick?.(); }}
            >{ICON_CLOSE}</button>
          )}
          {!isFork && workspaces && draft.cwd && !pod.current && <DraftWorkspaceAutoChip draftId={draft.id} />}
          <DraftPillsBreak />
          {projectChip && (
            <DraftProjectChip
              chip={projectChip}
              menu={projectMenu ? menu : undefined}
              project={draft.project ?? ''}
              onPick={pickProject}
            />
          )}
          {/* Local or the project's service: only in a project that syncs, never for a draft
              bound to an existing task (its source is already decided). */}
          {decisionsOn && !isFork && !draft.taskId && (
            <SyncChoiceChip
              project={draft.project}
              local={draft.meta.sync !== 'project'}
              onChange={(local) => handleTaskFieldChange({ sync: local ? 'local' : 'project' })}
            />
          )}
          {/* LAST element child of the row, unwrapped (the specs assert it). */}
          {decisionsOn && <DraftMoreButton menu={menu} moreRef={moreRef} priorityVisible={priorityVisible} withProject={!isRepair} />}
        </div>
      )}

      {decisionsOn && (
        <DraftTaskMenuPopover
          open={menu.open}
          anchorEl={menu.anchor}
          menuRef={menu.menuRef}
          meta={draft.meta}
          priorityVisible={priorityVisible}
          walnutPicks={walnutPicks}
          onChange={handleTaskFieldChange}
          onReturnToWalnut={onReturnFieldToWalnut ? handleReturnToWalnut : undefined}
          onClose={menu.close}
          onAnchorLost={menu.onAnchorLost}
          // Only a keyboard open moves focus into the menu (C26, C40).
          focusNonce={menu.mode === 'keyboard' ? menu.focusNonce : 0}
          focusTarget={menu.anchor?.classList.contains('draft-project-chip') ? 'project' : 'tier'}
          project={menuProject}
          workspace={!isWalnut && !isFork && workspaces
            ? <DraftWorkspaceMenuItem draftId={draft.id} hasFolder={!!draft.cwd} onDone={() => menu.close('select')} />
            : undefined}
        />
      )}

      <SessionPathSelector
        open={pickerOpen}
        onClose={onClosePicker}
        {...(podTabs.length ? { pods: {
          tabs: podTabs, selected: pod.current ? `${POD_HOST_PREFIX}${pod.current.backend}` : null,
          onPick: (key: string) => { pod.pick(key as PodPick); onClosePicker(); },
        } } : {})}
        onSelect={(path, meta) => {
          if (path.machinePicked) pod.pick('machine');
          onPathChange(draft.id, path, meta, pickerOpenMetaRef.current ?? undefined);
          onClosePicker();
        }}
        // POP OUT of the column (user: the panel need not stay inside this one
        // component, it should jump out; and it should pop from where you clicked,
        // never go fullscreen): portalled to <body> (siblings can't paint over it)
        // but anchored to the cwd pill, so it opens from the click point instead
        // of centering.
        popoutAnchor={cwdPillRef}
        // A chosen folder reopens the picker on itself; the home default opens it on the recent
        // folders, like no folder (draft-home-default.ts onHomeDefault).
        initialPath={draft.cwd && !onHomeDefault(draft) ? { cwd: draft.cwd, host: draft.host } : undefined}
        // ALWAYS the row's current meta: a tier "+" seed and any AI-filled date
        // ride `draft.meta` and nothing in this bar shows them, so a picker that
        // started from the defaults would silently reset them on the very folder
        // pick a seeded draft has to make before it can Start (the picker's
        // onSelect meta replaces the row's wholesale).
        initialMeta={draft.meta}
        // Launch memory (per-directory model/engine) keeps applying until the user
        // has edited the meta. The gate is `metaTouched`, NOT "a path was picked":
        // gating on the path would freeze the model at the first folder's memory
        // and every later folder change would launch with it.
        lockLaunchMemory={!!draft.metaTouched}
      />
    </div>
  );
}

/**
 * The host part of each quick chip's label, only where two chips share a
 * folder name: with a unique name the folder is already clear and the host
 * only adds clutter. A colliding remote chip names its host, a colliding
 * local one says "This Mac". Returns '' for "no suffix".
 */
function useQuickChipHostLabels(chips: readonly WorkingDirEntry[]): (d: WorkingDirEntry) => string {
  const statuses = useAllHostStatus();
  const platform = useServerPlatform();
  return useMemo(() => {
    const live = new Map(statuses.map((s) => [s.host, s.label]));
    const names = new Map<string, number>();
    for (const d of chips) {
      const n = chipName(d).toLowerCase();
      names.set(n, (names.get(n) ?? 0) + 1);
    }
    return (d: WorkingDirEntry) => {
      if ((names.get(chipName(d).toLowerCase()) ?? 0) < 2) return '';
      return d.host ? hostDisplayLabel(d.host, live.get(d.host), d.hostLabel) : localHostLabel();
    };
  }, [statuses, chips, platform]);
}

/** Dots worth drawing on a chip: a healthy host stays quiet (no row of green dots). */
const CHIP_DOT_KINDS: readonly string[] = ['warn', 'failed', 'off', 'connecting', 'checking'];

/** The picker tab's verdict for a chip's host (hostDotOf), or null for an unknown host. */
function useQuickChipHostDots(): (host: string, label?: string) => HostDot | null {
  const statuses = useAllHostStatus();
  const hydration = useHostStatusHydration();
  const platform = useServerPlatform();
  return useMemo(() => {
    const byHost = new Map(statuses.map((s) => [s.host, s]));
    const hydrating = hydration === 'never' || hydration === 'pending';
    return (host: string, label?: string) => {
      const s = byHost.get(host);
      if (!s) return null;
      return hostDotOf(s, { hydrating, now: serverNow(), label: hostDisplayLabel(host, s.label, label) });
    };
  }, [statuses, hydration, platform]);
}
