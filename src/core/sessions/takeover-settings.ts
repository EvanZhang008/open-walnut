/**
 * What the session a switch or a move starts takes over from the one it replaces, besides the
 * conversation (engine-switch-context.ts), the work (transfer/task-work.ts) and the permission
 * (carried-permission.ts): the settings picked for it, and what a person left on it.
 *
 * TAKEOVER names every field of SessionRecord, so a new one fails to compile, and fails
 * tests/core/sessions/takeover-settings.test.ts, until someone says which it is. Until 2026-12-30 only
 * a Claude session's model, effort and mode went along: a Codex task moved to another host changed
 * its model, and the reply style, the pins, the notes and comments not sent yet stayed on the old row.
 *
 *   'start'  a setting the new session starts with (keptSettings, carried-permission.ts, the launch)
 *   'row'    a person's, on the row: copied to the new session's
 *   'fork'   points into the transcript: copied only when the new session continues that transcript
 *   'own'    the session's own state: its successor makes its own
 */
import type { EngineSwitchState, SessionEffort, SessionEngine, SessionPassageComment, SessionPinnedMessage, SessionRecord } from '../types.js';
import { matchSessionModelCatalogEntry, resolveModelSwitchValue, SESSION_MODEL_FAMILIES, SESSION_MODELS, VALID_SESSION_EFFORT_IDS } from '../types.js';
import { engineCaps, isAcpEngine, resolveEngine } from '../agents/engine-registry.js';
import { LOCAL_HOST } from '../transfer/planner.js';
import { importNoteOf } from './imported-mode.js';

export type Takeover = 'start' | 'row' | 'fork' | 'own';
const S = 'start' as const;
const R = 'row' as const;
const F = 'fork' as const;
const O = 'own' as const;

export const TAKEOVER = {
  engine: S, cliModel: S, effort: S, subagentModel: S, modelTemporary: S, acpModel: S, acpConfig: S,
  mode: S, modeChosen: S, modeFromImport: S, modeFromLaunch: S, acpStartMode: S, profile: S,
  output_mode: R, human_note: R, pinnedMessages: R, passageComments: R,
  threadAnchors: F, threadMeta: F,
  // Who and where it is, and how it runs.
  claudeSessionId: O, taskId: O, legacyTaskId: O, project: O, process_status: O, autoPermissionDenial: O, provider: O, acpRuntimeId: O,
  acpJournalPath: O, acpCapabilities: O, acpControlCut: O, acpContextAfterCompact: O, acpModelName: O, lastAcceptedAcpCommandId: O,
  type: O, activity: O, last_status_change: O, startedAt: O, lastActiveAt: O, messageCount: O, cwd: O, host: O, hostname: O, host_label: O,
  title: O, description: O, pid: O, outputFile: O, planFile: O, planCompleted: O, planContent: O, fromPlanSessionId: O, forkedFromSessionId: O,
  startedIdle: O, lane: O, judge: O, archived: O, archive_reason: O, cwdGone: O, cwdByPerson: O, ownFolderMove: O, folderMoved: O, workspaceTold: O,
  // The switch's own marks on both rows.
  engineSwitch: O, 'supersededBy': O /* quoted: the replaced-session guard reads an unquoted key as a write of the mark */, leftContext: O, wentOn: O, resumedBySwitch: O, switchContext: O, leaderSwitch: O,
  // Points and cuts of its own transcript, its compactions and its window.
  rewoundAtMessageUuid: O, rewoundAtRowId: O, inPlaceRewinds: O, pendingResumeSessionAt: O, lastCompactUuid: O, lastCompactAt: O,
  idleCompaction: O, idleCompactionLog: O, contextRecovery: O, contextStopsAt: O, autoCompactAt: O, contextTokens: O, modelMaxWindow: O,
  modelMaxWindowSource: O, modelMaxWindowModel: O, promptCache: O, promptRefresh: O,
  // What it was told: the new session is told anew.
  appliedAppendSystemPrompt: O, appliedPromptLayers: O, appliedHooksVersion: O, appliedAppendSystemPromptRef: O, placeNoted: O, taskRoutingNoted: O,
  taskRoutingNotedByLeader: O, placeNotedByLeader: O, outputModeHookAt: O, outputModeHookAtByLeader: O, workspaceToldByLeader: O,
  restartToldByLeader: O, ownFolderMoveToldByLeader: O, output_mode_injected: O, hintState: O, triggerPromptsTold: O, followupSaidV: O,
  // What it did and what Walnut noted of it.
  asksSent: O, commitShas: O, mcpMountStatus: O, mcpToolsCalled: O, model: O, effectiveEffort: O, safeguardSwitch: O, summary: O, summaryGeneratedAt: O,
  recap: O, recapAt: O, overview: O, overviewAt: O, lastTurnSpeed: O, speedTotals: O, firstTurnAt: O, humanInputAt: O, personInputs: O, chatInputAt: O,
  turnEnds: O, openEnds: O, threadsReadAt: O, promptAnswerLines: O,
  // Its status, stops, errors and counters. A person's stop goes along by itself (person-stop.ts carryPersonStop).
  errorMessage: O, errorKind: O, autoRecover: O, restartLoss: O, endpointWait: O, turn: O, usageLimit: O, usageLimitContinued: O, heldElsewhere: O,
  startRefused: O, personStop: O, endCause: O, stopRequest: O, taskCompleteStop: O, hostLost: O, workLeft: O, memoryFolder: O, status_reason: O, status_changed_by: O,
  status_history: O, errorCount: O, statusRevision: O, statusUpdatedAt: O, pendingPermission: O, consumedOffset: O, streamEpoch: O,
  costWatermark: O, costWatermarkPid: O, lineLifecyclePid: O, lineQueuedPid: O,
} as const satisfies Record<keyof SessionRecord, Takeover>;

// ── The settings it starts with ──

/** The model and effort a start takes, and in words what could not go along. */
export interface KeptSettings { model?: string; effort?: SessionEffort; subagentModel?: string; left?: string }

/**
 * The settings the new session starts with: the switch's own, else, on the same engine (a move, a new
 * folder), the ones the old session has at the moment it hands over, so a pick made in its picker while
 * the move waited goes with the work (2026-11-15: a move started its new session on the default model,
 * dropping the Opus the user had just picked). Another engine has models of its own.
 * A Claude model id the target host does not list goes as its family's alias ("opus"), which every
 * host's CLI resolves to its own newest of that family; one with no family stays behind (`left` says
 * so), and so does its effort (an effort fits a model, not a host).
 */
export async function keptSettings(
  old: Pick<SessionRecord, 'engine' | 'cliModel' | 'effort' | 'subagentModel' | 'modelTemporary' | 'acpModel' | 'acpConfig'>, state: Pick<EngineSwitchState, 'to'>, engine: SessionEngine, host: string,
): Promise<KeptSettings> {
  const named = { ...(state.to.model ? { model: state.to.model } : {}), ...(state.to.effort ? { effort: state.to.effort } : {}) };
  if (resolveEngine(old.engine) !== resolveEngine(engine)) return named;
  if (isAcpEngine(engine)) {
    const model = state.to.model ? undefined : await pickedAcpModel(old);
    return { ...named, ...(model ? { model } : {}) };
  }
  // The default model of its subagents is its own setting, whatever model it runs on.
  const subModel = old.subagentModel ? await modelOnHost(old.subagentModel, host) : undefined;
  const sub = subModel ? { subagentModel: subModel } : {};
  const subLeft = old.subagentModel && !subModel ? `The default model of its subagents, ${old.subagentModel}, is not offered on the new host, so they run on the default there.` : undefined;
  if (state.to.model) return { ...named, ...sub, ...(subLeft ? { left: subLeft } : {}) };
  // A model that holds for one turn (model-restore.ts) is not the session's: its own one goes.
  const current = old.modelTemporary ? old.modelTemporary.from ?? undefined : old.cliModel;
  const own = current && current !== 'default' ? current : undefined;
  const model = own ? await modelOnHost(own, host) : undefined;
  // Its effort goes with the model it was picked for: the same one, or the host's default for both.
  const effort = state.to.effort ?? (old.effort && VALID_SESSION_EFFORT_IDS.has(old.effort) && (model === own) ? old.effort : undefined);
  return {
    ...(model ? { model } : {}), ...(effort ? { effort } : {}), ...sub,
    ...(own && !model || subLeft ? { left: [own && !model ? `Its model ${own} is not offered on the new host, so it runs on the default model there.` : '', subLeft ?? ''].filter(Boolean).join(' ') } : {}),
  };
}

/**
 * The model someone picked for an ACP session (acpConfig, what a respawn replays), as a start takes one:
 * the base id with its effort in brackets. Undefined when nobody picked one: the engine's default stands,
 * as it does for a session loaded again (acp-session.ts followEngineDefaultModel).
 */
async function pickedAcpModel(old: Pick<SessionRecord, 'acpModel' | 'acpConfig'>): Promise<string | undefined> {
  const base = old.acpConfig?.model;
  if (!base) return undefined;
  const { splitAcpModelId } = await import('../../providers/acp-session.js');
  if (splitAcpModelId(base).effort || base.startsWith('[')) return base;
  const shown = old.acpModel ? splitAcpModelId(old.acpModel) : undefined;
  // codex names the control `reasoning_effort`, the Gemini family `thought_level` (acp-effort.ts).
  const effort = old.acpConfig?.reasoning_effort ?? old.acpConfig?.thought_level ?? (shown?.base === base ? shown.effort : undefined);
  return effort ? `${base}[${effort}]` : base;
}

/** An ACP session's model changed with the move (the new host's engine does not offer it, or has another default): said, never silent. */
export async function acpModelChanged(old: Pick<SessionRecord, 'acpModel'>, now: Pick<SessionRecord, 'acpModel' | 'engine'> | null | undefined): Promise<string | undefined> {
  if (!old.acpModel || !now?.acpModel) return undefined;
  const { splitAcpModelId } = await import('../../providers/acp-session.js');
  const [was, is] = [splitAcpModelId(old.acpModel).base, splitAcpModelId(now.acpModel).base];
  // An endpoint's prefix is one host's setting (codex-engine-config.ts model_prefix), not another model.
  if (was === is || was.endsWith(`.${is}`) || is.endsWith(`.${was}`)) return undefined;
  return `Its model changed: ${engineCaps(now.engine).displayName} ran on ${was} before the move and runs on ${is} on the new host, which does not offer the old one or has another default.`;
}

/** `model` as the CLI on `host` takes it: as it is when that host lists it (or it is an alias), else its family's alias. */
async function modelOnHost(model: string, host: string): Promise<string | undefined> {
  if (!resolveModelSwitchValue(model)) return undefined;
  if (SESSION_MODELS.some((m) => m.cliModel === model)) return model;
  const { getHostModelCatalog } = await import('../host-model-catalog.js');
  const catalog = await getHostModelCatalog(host === LOCAL_HOST ? null : host).catch(() => null);
  if (catalog && matchSessionModelCatalogEntry(catalog.models, model)) return model;
  const lower = model.toLowerCase();
  const family = SESSION_MODEL_FAMILIES.find((f) => lower.includes(f));
  const is1m = /\[1m\]$/.test(lower);
  return family ? SESSION_MODELS.find((m) => m.family === family && m.is1m === is1m)?.cliModel
    ?? SESSION_MODELS.find((m) => m.family === family)?.cliModel : undefined;
}

// ── What a person left on its row ──

/** The row fields a takeover writes: `marks` on the switch's mark says the row was given them. */
export type CarriedRow = Partial<Pick<SessionRecord, 'output_mode' | 'human_note' | 'pinnedMessages' | 'passageComments' | 'threadAnchors' | 'threadMeta'>>;

type RowSource = Pick<SessionRecord, 'output_mode' | 'human_note' | 'pinnedMessages' | 'passageComments' | 'threadAnchors' | 'threadMeta'>;

const pinKey = (p: SessionPinnedMessage): string => p.id ?? `${p.msgId}\u0000${p.quote?.exact ?? ''}`;

/** Two copies of one comment list: every comment once, sent and taken out are one-way, the later edit wins. */
function joinComments(a: readonly SessionPassageComment[], b: readonly SessionPassageComment[]): SessionPassageComment[] {
  const out = new Map<string, SessionPassageComment>();
  for (const c of [...b, ...a]) {
    const was = out.get(c.id);
    if (!was) { out.set(c.id, c); continue; }
    const later = (c.updatedAt ?? c.createdAt) >= (was.updatedAt ?? was.createdAt) ? c : was;
    out.set(c.id, { ...later, ...(was.sentAt ?? c.sentAt ? { sentAt: was.sentAt ?? c.sentAt } : {}), ...(was.removedAt ?? c.removedAt ? { removedAt: was.removedAt ?? c.removedAt } : {}) });
  }
  return [...out.values()];
}

/** The new session was started as a fork of the old one's transcript (carriedRow `sameTranscript`). */
export const continuesTranscript = (row: Pick<SessionRecord, 'forkedFromSessionId'>, old: Pick<SessionRecord, 'claudeSessionId'>): boolean => row.forkedFromSessionId === old.claudeSessionId;

/**
 * What the row of a new session takes from the one it replaces. `sameTranscript`: it continues that
 * transcript itself (a fork), so its questions point into it too; as text, only the comments still to
 * be sent go along (a sent one is in the conversation), and the pins keep their words and place in time.
 */
export function carriedRow(old: RowSource, opts: { sameTranscript?: boolean } = {}): CarriedRow {
  const comments = (old.passageComments ?? []).filter((c) => opts.sameTranscript || (!c.sentAt && !c.removedAt));
  return {
    ...(old.output_mode ? { output_mode: old.output_mode } : {}),
    // An import's note says where that one record came from, and its mode is read by it (imported-mode.ts).
    ...(old.human_note && !importNoteOf(old.human_note) ? { human_note: old.human_note } : {}),
    ...(old.pinnedMessages?.length ? { pinnedMessages: old.pinnedMessages } : {}),
    ...(comments.length ? { passageComments: comments } : {}),
    ...(opts.sameTranscript && old.threadAnchors?.length ? { threadAnchors: old.threadAnchors } : {}),
    ...(opts.sameTranscript && old.threadMeta?.length ? { threadMeta: old.threadMeta } : {}),
  };
}

/**
 * The same for an earlier session a switch back resumes (`into`), which has a row of its own.
 * `given`: the row left had been given `into`'s (or its successor's) when it took over, so what it has
 * now is the newest word, a pin taken off included; else the two are joined.
 */
export function carriedRowInto(old: RowSource, into: RowSource, given: boolean): CarriedRow {
  const note = importNoteOf(old.human_note) || importNoteOf(into.human_note) ? {} : given ? { human_note: old.human_note } : old.human_note ? { human_note: old.human_note } : {};
  const pins = given ? old.pinnedMessages ?? []
    : [...new Map([...(into.pinnedMessages ?? []), ...(old.pinnedMessages ?? [])].map((p) => [pinKey(p), p])).values()];
  const comments = joinComments(old.passageComments ?? [], into.passageComments ?? []);
  return {
    ...(given || old.output_mode ? { output_mode: old.output_mode } : {}), ...note,
    ...(pins.length || into.pinnedMessages?.length ? { pinnedMessages: pins } : {}),
    ...(comments.length ? { passageComments: comments } : {}),
  };
}
