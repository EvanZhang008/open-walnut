import { useState, useEffect, useMemo, useRef, useContext, type RefObject, type SetStateAction } from 'react';
import type {
  Routine, CreateRoutineInput, RoutineSchedule, RoutineExecutorRef, RoutineCheck,
  RoutineCheckTestResult, RoutineCheckTimeLimit, ExecutorInfo, ExecutorOptions, ExecutorFieldSpec,
} from '@/api/routines';
import { testRoutineCheck } from '@/api/routines';
import { CUSTOM_SCHEDULE, describeSchedule, describeWake, isViewerZone, viewerZone, zoneName } from '@/utils/routine-format';
import '@/styles/routine-description.css';
import '@/styles/routine-mic.css';
import '@/styles/header-fit.css';
import { BoxMic, MicField, type BoxMicHandle, MicInput } from '@/components/common/BoxMic';
import { useSendAfterDictation, dictationWaitProps, useDictationGroup } from '@/hooks/useSendAfterDictation';
import { useDraftValue } from '@/hooks/useDraft';
import { draftHash, draftKey } from '@/utils/drafts';
import { RoutineTaskField } from './RoutineTaskField';
import { editKey } from './routine-groups';
import { ConfirmDialog } from '@/components/common/ConfirmDialog';
import { Radio, SegmentedControl, type SegmentedOption } from '@/components/controls';
import { localHostLabel } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import { ICON_CLOSE } from '@/components/common/Icons';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { usePhoneLayout } from '@/hooks/usePhoneLayout';
import { RouteShownContext } from '@/contexts/RouteShownContext';

interface RoutineFormProps {
  /** Prefill from an AI draft or an existing routine (edit mode). */
  draft?: CreateRoutineInput;
  routine?: Routine;
  executors: ExecutorInfo[];
  options: ExecutorOptions;
  onSave: (input: CreateRoutineInput) => Promise<void>;
  onCancel: () => void;
}

// ── Trigger presets (Claude-cloud-app style segmented control) ──────────────

type TriggerPreset = 'once' | 'hourly' | 'daily' | 'weekdays' | 'weekly' | 'custom';

const PRESETS: ReadonlyArray<SegmentedOption<TriggerPreset>> = [
  { value: 'once', label: 'Once' },
  { value: 'hourly', label: 'Hourly' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekdays', label: 'Weekdays' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'custom', label: 'Custom' },
];

const CUSTOM_KINDS: ReadonlyArray<SegmentedOption<'cron' | 'every'>> = [
  { value: 'cron', label: 'Cron expression' },
  { value: 'every', label: 'Interval' },
];

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

interface TriggerState {
  preset: TriggerPreset;
  time: string;          // "HH:MM" for daily/weekdays/weekly
  minute: number;        // for hourly (:MM)
  weeklyDay: number;     // 0-6 for weekly
  at: string;            // datetime-local for once
  customKind: 'cron' | 'every';
  expr: string;
  tz: string;
  everyMin: number;
  /**
   * The stored interval, kept exact: the field counts whole minutes, so a 10s
   * or 90s trigger would otherwise be saved as 1 or 2 minutes by an edit that
   * never touched the interval (raising "Fires per day", say).
   */
  everyMsStored?: number;
}

function defaultTrigger(): TriggerState {
  return {
    preset: 'weekdays', time: '09:00', minute: 0, weeklyDay: 1, at: '',
    customKind: 'cron', expr: '0 9 * * 1-5', tz: viewerZone(), everyMin: 60,
  };
}

const pad = (n: number) => n.toString().padStart(2, '0');

const everyMinOf = (everyMs: number) => Math.max(1, Math.round(everyMs / 60_000));

/** Map an existing schedule back onto the closest preset (else Custom). */
function scheduleToTrigger(s: RoutineSchedule | undefined): TriggerState {
  const t = defaultTrigger();
  if (!s) return t;
  if (s.kind === 'at') {
    const d = new Date(s.at);
    t.preset = 'once';
    t.at = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return t;
  }
  if (s.kind === 'every') {
    t.preset = 'custom';
    t.customKind = 'every';
    t.everyMin = everyMinOf(s.everyMs);
    t.everyMsStored = s.everyMs;
    return t;
  }
  t.tz = s.tz ?? viewerZone();
  t.expr = s.expr;
  const m = s.expr.trim().match(/^(\d{1,2})\s+(\S+)\s+\*\s+\*\s+(\S+)$/);
  if (m) {
    const [, min, hour, dow] = m;
    if (hour === '*' && dow === '*') {
      t.preset = 'hourly'; t.minute = Number(min); return t;
    }
    if (/^\d{1,2}$/.test(hour)) {
      t.time = `${pad(Number(hour))}:${pad(Number(min))}`;
      if (dow === '*') { t.preset = 'daily'; return t; }
      if (dow === '1-5') { t.preset = 'weekdays'; return t; }
      if (/^\d$/.test(dow)) { t.preset = 'weekly'; t.weeklyDay = Number(dow); return t; }
    }
  }
  t.preset = 'custom';
  t.customKind = 'cron';
  return t;
}

function triggerToSchedule(t: TriggerState): RoutineSchedule | null {
  const tz = t.tz || viewerZone();
  if (t.preset === 'once') {
    if (!t.at) return null;
    return { kind: 'at', at: new Date(t.at).toISOString() };
  }
  if (t.preset === 'hourly') {
    return { kind: 'cron', expr: `${t.minute} * * * *`, tz };
  }
  if (t.preset === 'custom') {
    if (t.customKind === 'every') {
      if (!t.everyMin || t.everyMin <= 0) return null;
      if (t.everyMsStored && everyMinOf(t.everyMsStored) === t.everyMin) return { kind: 'every', everyMs: t.everyMsStored };
      return { kind: 'every', everyMs: t.everyMin * 60_000 };
    }
    if (!t.expr.trim()) return null;
    return { kind: 'cron', expr: t.expr.trim(), tz };
  }
  const [h, m] = t.time.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  const dow = t.preset === 'daily' ? '*' : t.preset === 'weekdays' ? '1-5' : String(t.weeklyDay);
  return { kind: 'cron', expr: `${m} ${h} * * ${dow}`, tz };
}

// ── Check script (walnut-trigger) ────────────────────────────────────────────

interface CheckDraft {
  run: string;
  host: string;
  cwd: string;
  timeoutSeconds: string;
  /** The fire budget; empty = the default. The server replaces `check` wholesale on save. */
  maxFiresPerDay: string;
}

function checkToDraft(c: RoutineCheck | undefined): CheckDraft {
  return {
    run: c?.run ?? '',
    host: c?.host && c.host !== '__local__' ? c.host : '',
    cwd: c?.cwd ?? '',
    timeoutSeconds: typeof c?.timeoutSeconds === 'number' ? String(c.timeoutSeconds) : '',
    maxFiresPerDay: typeof c?.maxFiresPerDay === 'number' ? String(c.maxFiresPerDay) : '',
  };
}

function draftToCheck(d: CheckDraft): RoutineCheck | null {
  const run = d.run.trim();
  if (!run) return null;
  const timeout = Number(d.timeoutSeconds);
  const cap = d.maxFiresPerDay.trim() === '' ? NaN : Number(d.maxFiresPerDay);
  return {
    run,
    host: d.host || '__local__',
    ...(d.cwd.trim() ? { cwd: d.cwd.trim() } : {}),
    ...(d.timeoutSeconds && Number.isFinite(timeout) && timeout > 0 ? { timeoutSeconds: timeout } : {}),
    // An empty field is the default (24); 0 means no limit.
    ...(Number.isFinite(cap) && cap >= 0 ? { maxFiresPerDay: Math.floor(cap) } : {}),
  };
}

/** A multi-line executor field with the composer's mic. `resetKey` changes when the form is refilled. */
function FieldMicTextarea({ id, value, onChange, placeholder, resetKey, draftKey: keptUnder, fieldMic }: {
  id: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  resetKey: unknown;
  /** The form's draft, which keeps this field's words. */
  draftKey: string | null;
  /** This field's mic handle, owned by the form so its Save waits on it. */
  fieldMic: RefObject<BoxMicHandle | null>;
}) {
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => { fieldMic.current?.clear(); }, [resetKey, fieldMic]);
  return (
    <MicField boxRef={boxRef} text={value} setText={onChange} handleRef={fieldMic}>
      <textarea
        ref={boxRef}
        id={id}
        data-draft-key={keptUnder ?? undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        rows={6}
        style={{ resize: 'vertical' }}
      />
    </MicField>
  );
}

// ── Form ─────────────────────────────────────────────────────────────────────

/** Every field the form edits, kept as ONE draft until Save or Cancel. */
interface KeptRoutine {
  name: string;
  description: string;
  trigger: TriggerState;
  executorType: string;
  config: Record<string, unknown>;
  check: CheckDraft;
  checkOpen: boolean;
  /** The saved routine an edit's draft started from (editKey): a draft of an older one is stale. */
  base?: string;
}

function keptFrom(source: CreateRoutineInput | undefined): KeptRoutine {
  return {
    name: source?.name ?? '',
    description: source?.description ?? '',
    trigger: scheduleToTrigger(source?.schedule),
    executorType: source?.executor?.type ?? 'claude-code',
    config: source?.executor?.config ?? {},
    check: checkToDraft(source?.check ?? undefined),
    checkOpen: !!source?.check,
  };
}


/**
 * The choices, plus the value the routine holds when it is not one of them: a host the
 * list no longer offers (a ~/.ssh/config row whose machine joined since) still shows as
 * what the routine runs on, never as Local.
 */
function withCurrent(opts: Array<{ value: string; label: string }>, value: unknown): Array<{ value: string; label: string }> {
  return typeof value === 'string' && value && !opts.some((o) => o.value === value) ? [...opts, { value, label: value }] : opts;
}

export function RoutineForm({ draft, routine, executors, options, onSave, onCancel }: RoutineFormProps) {
  useServerPlatform();
  const source: CreateRoutineInput | undefined = routine
    ? {
        name: routine.name, description: routine.description, schedule: routine.schedule,
        executor: routine.executor ?? { type: 'claude-code', config: {} }, check: routine.check ?? undefined,
      }
    : draft;

  // The form is a draft of this routine (or of the new one) until Save or a close:
  // a reload keeps it; closing a changed form (Esc, the close button, a click
  // outside, Cancel) asks first (2026-11-04, a review: Esc dropped the edits with
  // no word).
  const savedKey = routine ? editKey(routine) : undefined;
  const baseline: KeptRoutine = { ...keptFrom(source), ...(savedKey ? { base: savedKey } : {}) };
  // An AI-drafted routine is its own draft, so it never takes over the words of
  // one typed by hand (or of another AI draft).
  const draftId = routine?.id ?? (draft ? `ai-${draftHash(JSON.stringify(draft))}` : 'new');
  const kept = useDraftValue<KeptRoutine>(draftKey('routine-form', draftId), baseline);
  // Over the baseline, so a draft kept by an older form never lacks a field.
  // Unsaved edits of this routine kept from earlier (this tab, another, another device)
  // are said, never filled in silently; edits made before the routine was saved again
  // are not used unless asked for (2026-11-05, a review: another tab's unsaved name was
  // saved with this tab's change).
  const [restored, setRestored] = useState<{ stale: boolean; words: KeptRoutine } | null>(() => (
    routine && kept.dirty ? { stale: kept.value.base !== savedKey, words: kept.value } : null
  ));
  useEffect(() => {
    if (restored?.stale) kept.clear();
    // Once, for what the form opened with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A stale draft is not shown, even for the one render before it is put aside.
  const staleShown = restored?.stale === true && kept.dirty;
  const { name, description, trigger, executorType, config, check, checkOpen } = staleShown ? baseline : { ...baseline, ...kept.value };
  const setKept = kept.setValue;
  const slice = <K extends keyof KeptRoutine>(field: K) => (next: SetStateAction<KeptRoutine[K]>) =>
    setKept((prev) => ({
      ...prev,
      [field]: typeof next === 'function' ? (next as (p: KeptRoutine[K]) => KeptRoutine[K])(prev[field]) : next,
    }));
  const setName = slice('name');
  const setDescription = slice('description');
  const setTrigger = slice('trigger');
  const setExecutorType = slice('executorType');
  const setConfig = slice('config');
  const setCheck = slice('check');
  const setCheckOpen = slice('checkOpen');
  const [checkTest, setCheckTest] = useState<{
    busy: boolean; result?: RoutineCheckTestResult & { timeLimit?: RoutineCheckTimeLimit }; error?: string
  }>({ busy: false });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A required field left empty: said under that field, which gets the focus
  // (2026-11-04, a review: the one line at the top of a long form was out of sight).
  const [fieldError, setFieldError] = useState<{ id: string; text: string } | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const descRef = useRef<HTMLTextAreaElement | null>(null);
  const descMic = useRef<BoxMicHandle | null>(null);
  const instrRef = useRef<HTMLTextAreaElement | null>(null);
  const instrMic = useRef<BoxMicHandle | null>(null);
  const nameMic = useRef<BoxMicHandle | null>(null);
  // Each executor textarea field has its own mic; Save waits on all of them as one.
  const { micOf: fieldMicOf, group: fieldMic } = useDictationGroup<BoxMicHandle>();

  // A new draft arrives (user drafted again): its own key brings its fields.
  useEffect(() => {
    if (!draft) return;
    nameMic.current?.clear();
    descMic.current?.clear();
    instrMic.current?.clear();
    setCheckTest({ busy: false });
    setError(null);
  }, [draft]);

  const dirty = JSON.stringify({ ...baseline, ...kept.value }) !== JSON.stringify(baseline);
  const [askDiscard, setAskDiscard] = useState(false);
  const discard = () => { setAskDiscard(false); kept.clear(); onCancel(); };
  const requestClose = () => { if (dirty) setAskDiscard(true); else discard(); };
  const closeRef = useRef(requestClose);
  closeRef.current = askDiscard ? () => {} : requestClose;

  // Escape closes it, the page under it does not scroll, and the panel's shortcuts stay quiet, as
  // under every dialog (the discard question, opened later, answers its own Escape first).
  useModalOverlay(() => closeRef.current());
  const phone = usePhoneLayout();
  // Home stays mounted, out of the window, while another page shows (RouteShownContext), and this
  // form is in its tree: left open there it would hold Escape, the scroll lock and the shortcuts
  // of a page it is not on. It closes when its page goes away; what was typed is kept for next time.
  const pageShown = useContext(RouteShownContext);
  const leave = useRef(onCancel);
  leave.current = onCancel;
  useEffect(() => { if (pageShown === false) leave.current(); }, [pageShown]);

  const executorInfo = executors.find((e) => e.type === executorType);
  const setField = (fieldName: string, value: unknown) => {
    setFieldError((prev) => (prev?.id === `routine-f-${fieldName}` ? null : prev));
    setConfig((prev) => ({ ...prev, [fieldName]: value }));
  };
  /** Stop the save at one field: its words under it, the cursor in it. */
  function failAt(id: string, text: string) {
    setError(null);
    setFieldError({ id, text });
    requestAnimationFrame(() => {
      const el = document.getElementById(id) ?? document.getElementById(`${id}-change`);
      el?.scrollIntoView({ block: 'center' });
      el?.focus({ preventScroll: true });
    });
  }
  /** A save that failed: said beside the buttons, where the person pressed Save. */
  function failSave(text: string) {
    setFieldError(null);
    setError(text);
    requestAnimationFrame(() => formRef.current?.querySelector('.routine-save-error')?.scrollIntoView({ block: 'nearest' }));
  }

  /**
   * A watcher POLLS, so its natural trigger is an interval, not a wall clock:
   * the form's own default (weekdays 9:00) would make a hand-built mail watcher
   * look at the inbox once a day. The drafter already knows this rule, so the
   * manual path has to know it too.
   *
   * Only ever rewrites a trigger the user has NOT touched: switching executor
   * must never silently move a schedule they picked, and a drafted routine
   * already arrives with its own schedule.
   */
  function defaultUntouchedTriggerToInterval(everyMin: number) {
    setTrigger((prev) => (
      JSON.stringify(prev) === JSON.stringify(defaultTrigger())
        ? { ...prev, preset: 'custom', customKind: 'every', everyMin }
        : prev
    ));
  }

  function pickExecutor(next: string) {
    setExecutorType(next);
    // What it should do carries over: one kind calls it Instructions, a session Prompt.
    const fields = executors.find((e) => e.type === next)?.configSchema.map((f) => f.name) ?? [];
    const words = [config.instructions, config.prompt].find((v): v is string => typeof v === 'string' && v.trim() !== '');
    if (words) {
      setConfig((prev) => ({
        ...prev,
        ...(fields.includes('prompt') && !(typeof prev.prompt === 'string' && prev.prompt.trim()) ? { prompt: words } : {}),
        ...(fields.includes('instructions') && !(typeof prev.instructions === 'string' && prev.instructions.trim()) ? { instructions: words } : {}),
      }));
    }
    setFieldError(null);
    if (next !== 'watcher') return;
    defaultUntouchedTriggerToInterval(10);
  }

  /** A check is a poll too: opening the section moves an untouched trigger to every 5 min. */
  function openCheck() {
    setCheckOpen(true);
    defaultUntouchedTriggerToInterval(5);
  }

  function removeCheck() {
    setCheckOpen(false);
    setCheck(checkToDraft(undefined));
    setCheckTest({ busy: false });
  }

  async function runCheckTest() {
    const spec = draftToCheck(check);
    if (!spec) { setCheckTest({ busy: false, error: 'Enter a command to test' }); return; }
    setCheckTest({ busy: true });
    try {
      const result = await testRoutineCheck(spec, routine?.id);
      setCheckTest({ busy: false, result });
    } catch (err) {
      setCheckTest({ busy: false, error: err instanceof Error ? err.message : 'Test failed' });
    }
  }

  /**
   * The counter half of the trigger, shown but NOT edited here. Deliberately
   * read-only: it is set by whoever built the routine (the triage installer, an
   * agent), and the save path omits `wake` entirely so the server's merge-by-key
   * leaves it untouched. Rendering it as a control would mean sending it back,
   * and then any form quirk could silently drop a counter the user never saw.
   */
  const wakeLine = useMemo(() => describeWake(routine?.wake), [routine?.wake]);

  const schedule = useMemo(() => triggerToSchedule(trigger), [trigger]);
  const headerLine = useMemo(() => {
    if (!schedule) return 'Pick when it runs';
    // "Runs every day", "Runs weekdays", but "Runs Mondays": a day keeps its capital. The words
    // carry the zone just as the list row does (only when it is not this computer's).
    const said = describeSchedule(schedule);
    const lead = /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat)/.test(said) ? said : said.replace(/^./, (c) => c.toLowerCase());
    // The person editing a schedule the words cannot say still sees what they wrote, and its zone.
    const zone = schedule.kind === 'cron' && !isViewerZone(schedule.tz) ? ` ${zoneName(schedule.tz!)}` : '';
    const custom = schedule.kind === 'cron' && said === CUSTOM_SCHEDULE ? ` (${schedule.expr}${zone})` : '';
    return `Runs ${lead}${custom}`;
  }, [schedule]);

  // Instructions + model are hoisted into the prominent top section; the
  // remaining executor fields (cwd, host, timeouts…) render under "Run with".
  const instructionsField = executorInfo?.configSchema.find((f) => f.name === 'instructions');
  const modelField = executorInfo?.configSchema.find((f) => f.name === 'model');
  const restFields = (executorInfo?.configSchema ?? []).filter((f) => f.name !== 'instructions' && f.name !== 'model');

  async function submitNow() {
    if (!name.trim()) { failAt('routine-name', 'Give it a name'); return; }
    if (!schedule) { failSave('Pick when it runs'); return; }
    for (const f of executorInfo?.configSchema ?? []) {
      const v = config[f.name];
      if (f.required && (typeof v !== 'string' || !v.trim())) {
        const label = executorType === 'session' && f.name === 'target' ? 'Task' : f.label;
        // Only the words a run is given get the "say what it should do" hint; a
        // working directory or a watch target is just required.
        const says = f.name === 'instructions' || f.name === 'prompt';
        failAt(`routine-f-${f.name}`, f.name === 'target' ? 'Pick the task it runs in' : says ? `${label} is required: say what it should do each run` : `${label} is required`);
        return;
      }
    }
    const executor: RoutineExecutorRef = { type: executorType, config: config as RoutineExecutorRef['config'] };
    const checkSpec = checkOpen ? draftToCheck(check) : null;
    if (checkOpen && !checkSpec) { failAt('routine-check-run', 'Enter the check command, or remove the check'); return; }
    if (checkSpec && schedule.kind !== 'every') {
      failSave('A check trigger polls on an interval: pick Custom, then Interval');
      return;
    }
    // Only send `check` when it changes something: null clears an existing one.
    const checkField: Pick<CreateRoutineInput, 'check'> = checkSpec
      ? { check: checkSpec }
      : routine?.check ? { check: null } : {};
    setSaving(true);
    setError(null);
    setFieldError(null);
    const sentKey = kept.key;
    try {
      // Sent even when empty: on an edit that is how a cleared description is removed.
      // A transcription still on its way lands after the save, unsaved: drop it now.
      nameMic.current?.clear();
      descMic.current?.clear();
      instrMic.current?.clear();
      await onSave({ name: name.trim(), description: description.trim(), schedule, executor, ...checkField });
      kept.clear(sentKey);
    } catch (err) {
      failSave(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  }
  // Save while a mic records waits for the final words, then saves.
  const gate = useSendAfterDictation([nameMic, descMic, instrMic, fieldMic], () => void submitNow());
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    gate.send();
  };

  function renderField(f: ExecutorFieldSpec) {
    const value = config[f.name];
    if (executorType === 'session' && f.name === 'target') {
      return <RoutineTaskField id={`routine-f-${f.name}`} value={typeof value === 'string' ? value : ''} onChange={(next) => setField(f.name, next)} />;
    }
    if (f.kind === 'textarea') {
      return (
        <FieldMicTextarea
          id={`routine-f-${f.name}`}
          value={typeof value === 'string' ? value : ''}
          onChange={(next) => setField(f.name, next)}
          placeholder={f.placeholder}
          resetKey={draft}
          draftKey={kept.key}
          fieldMic={fieldMicOf(f.name)}
        />
      );
    }
    if (f.kind === 'select') {
      const opts = withCurrent(f.optionsKey === 'hosts' ? options.hosts : f.optionsKey === 'models' ? options.models : [], value);
      const defaultLabel = f.optionsKey === 'hosts' ? localHostLabel() : 'Default';
      return (
        <select
          id={`routine-f-${f.name}`}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => setField(f.name, e.target.value || undefined)}
        >
          <option value="">{defaultLabel}</option>
          {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      );
    }
    if (f.kind === 'number') {
      return (
        <input
          data-draft-key={kept.key ?? undefined}
          id={`routine-f-${f.name}`}
          type="number"
          min={String(f.min ?? 1)}
          value={typeof value === 'number' ? value : ''}
          onChange={(e) => setField(f.name, e.target.value ? Number(e.target.value) : undefined)}
        />
      );
    }
    if (f.kind === 'text' && !['tools', 'target'].includes(f.name)) {
      return <MicInput
        data-draft-key={kept.key ?? undefined}
        id={`routine-f-${f.name}`}
        value={typeof value === 'string' ? value : ''}
        setText={(next) => setField(f.name, next)}
        placeholder={f.placeholder}
        micRef={fieldMicOf(f.name)}
        target={kept.key}
        micDisabled={saving}
        onEnter={gate.send}
      />;
    }
    return (
      <input
        data-draft-key={kept.key ?? undefined}
        id={`routine-f-${f.name}`}
        type="text"
        value={typeof value === 'string' ? value : ''}
        onChange={(e) => setField(f.name, e.target.value)}
        placeholder={f.placeholder}
        className={f.kind === 'path' ? 'font-mono' : undefined}
      />
    );
  }

  return (
    // The family's dialog (overlay-family.css: wn-scrim, wn-dialog, wn-dialog-head). It stays in the
    // page's own tree, not a portal: the Routines page's phone rules reach the form's fields by it.
    <div className={`app-modal-overlay routine-modal-overlay wn-scrim${phone ? ' is-phone-layer' : ''}`} onMouseDown={(e) => { if (e.target === e.currentTarget && !saving) requestClose(); }}>
      <div className="app-modal routine-modal wn-dialog" role="dialog" aria-modal="true" aria-label={routine ? 'Edit routine' : 'New routine'}>
        <div className="routine-modal-header wn-dialog-head" data-fit-header="">
          <div className="app-modal-title" data-fit-title="">{routine ? 'Edit routine' : 'New routine'}</div>
          <button type="button" className="btn btn-icon wn-dialog-close" onClick={requestClose} disabled={saving} aria-label="Close">{ICON_CLOSE}</button>
        </div>
        <form onSubmit={handleSubmit} ref={formRef}>
          {restored && (
            <div className="routine-restored" role="status" data-testid="routine-restored">
              {restored.stale ? (
                <>
                  <span>You left unsaved edits here, but this routine was saved again since, so this shows what is saved now.</span>
                  <button type="button" className="btn btn-sm" onClick={() => { setKept({ ...restored.words, base: savedKey }); setRestored(null); }}>Bring my edits back</button>
                </>
              ) : (
                <>
                  <span>These are your unsaved edits from earlier.</span>
                  <button type="button" className="btn btn-sm" onClick={() => { kept.clear(); setRestored(null); }}>Start from saved</button>
                </>
              )}
            </div>
          )}

          <div className="form-group">
            <label htmlFor="routine-name">Name *</label>
            <MicInput
              data-draft-key={kept.key ?? undefined}
              id="routine-name"
              type="text"
              value={name}
              setText={(text) => { setName(text); setFieldError((p) => (p?.id === 'routine-name' ? null : p)); }}
              micRef={nameMic}
              onEnter={gate.send}
              placeholder="e.g. Briefing"
              aria-invalid={fieldError?.id === 'routine-name' || undefined}
            />
            {fieldError?.id === 'routine-name' && <FieldError text={fieldError.text} />}
          </div>

          {/* 600: the limit trigger_create holds an agent to (TRIGGER_DESCRIPTION_MAX). */}
          <div className="form-group">
            <label htmlFor="routine-description">Description</label>
            <MicField boxRef={descRef} text={description} setText={(t) => setDescription(t.slice(0, 600))} handleRef={descMic}>
              <textarea
                data-draft-key={kept.key ?? undefined}
                ref={descRef}
                id="routine-description"
                className="routine-description-input"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="What it does, in a sentence or two. Shown when its row is opened."
                rows={3}
                maxLength={600}
              />
            </MicField>
          </div>

          {instructionsField && (
            <div className="form-group">
              <label htmlFor="routine-f-instructions">Instructions</label>
              <div className="routine-instructions-box">
                <textarea
                  data-draft-key={kept.key ?? undefined}
                  ref={instrRef}
                  id="routine-f-instructions"
                  value={typeof config.instructions === 'string' ? config.instructions : ''}
                  onChange={(e) => setField('instructions', e.target.value)}
                  placeholder={instructionsField.placeholder ?? 'What should this routine do each run?'}
                  rows={5}
                />
                <div className="routine-instructions-footer">
                  {modelField && (
                    <select
                      className="routine-model-select"
                      value={typeof config.model === 'string' ? config.model : ''}
                      onChange={(e) => setField('model', e.target.value || undefined)}
                      title="Model"
                    >
                      <option value="">Default model</option>
                      {options.models.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  )}
                  <BoxMic
                    boxRef={instrRef}
                    text={typeof config.instructions === 'string' ? config.instructions : ''}
                    setText={(t) => setField('instructions', t)}
                    handleRef={instrMic}
                  />
                </div>
              </div>
              {fieldError?.id === 'routine-f-instructions' && <FieldError text={fieldError.text} />}
            </div>
          )}

          <div className="form-group routine-trigger">
            <label>When it runs</label>
            <div className="routine-trigger-box">
              <div className="routine-trigger-header">
                <span>{headerLine}</span>
              </div>
              <SegmentedControl<TriggerPreset>
                aria-label="Schedule"
                className="routine-trigger-presets"
                fill
                value={trigger.preset}
                options={PRESETS}
                onChange={(preset) => setTrigger({ ...trigger, preset })}
              />

              {(trigger.preset === 'daily' || trigger.preset === 'weekdays' || trigger.preset === 'weekly') && (
                <div className="routine-trigger-row">
                  {trigger.preset === 'weekly' && (
                    <select
                      value={trigger.weeklyDay}
                      onChange={(e) => setTrigger({ ...trigger, weeklyDay: Number(e.target.value) })}
                      aria-label="Day of week"
                    >
                      {DAY_NAMES.map((d, i) => <option key={d} value={i}>{d}</option>)}
                    </select>
                  )}
                  <span className="routine-trigger-at">At</span>
                  <input
                    data-draft-key={kept.key ?? undefined}
                    type="time"
                    value={trigger.time}
                    onChange={(e) => setTrigger({ ...trigger, time: e.target.value })}
                    aria-label="Time"
                  />
                </div>
              )}

              {trigger.preset === 'hourly' && (
                <div className="routine-trigger-row">
                  <span className="routine-trigger-at">At minute</span>
                  <input
                    data-draft-key={kept.key ?? undefined}
                    type="number" min="0" max="59" value={trigger.minute}
                    onChange={(e) => setTrigger({ ...trigger, minute: Math.min(59, Math.max(0, Number(e.target.value) || 0)) })}
                    aria-label="Minute of the hour"
                    style={{ width: 72 }}
                  />
                </div>
              )}

              {trigger.preset === 'once' && (
                <div className="routine-trigger-row">
                  <span className="routine-trigger-at">At</span>
                  <input
                    data-draft-key={kept.key ?? undefined}
                    type="datetime-local"
                    value={trigger.at}
                    onChange={(e) => setTrigger({ ...trigger, at: e.target.value })}
                    aria-label="Date and time"
                  />
                </div>
              )}

              {trigger.preset === 'custom' && (
                <div className="routine-trigger-custom">
                  <div className="routine-trigger-row">
                    <SegmentedControl<'cron' | 'every'>
                      aria-label="Custom schedule"
                      name="routine-custom-kind"
                      value={trigger.customKind}
                      options={CUSTOM_KINDS}
                      onChange={(customKind) => setTrigger({ ...trigger, customKind })}
                    />
                  </div>
                  {trigger.customKind === 'cron' ? (
                    <div className="form-row">
                      <div className="form-group">
                        <input data-draft-key={kept.key ?? undefined} type="text" className="font-mono" value={trigger.expr}
                          onChange={(e) => setTrigger({ ...trigger, expr: e.target.value })} placeholder="0 9 * * 1-5"
                          aria-label="Cron expression" />
                      </div>
                      <div className="form-group">
                        <input data-draft-key={kept.key ?? undefined} type="text" value={trigger.tz}
                          onChange={(e) => setTrigger({ ...trigger, tz: e.target.value })} placeholder="America/Los_Angeles"
                          aria-label="Timezone" />
                      </div>
                    </div>
                  ) : (
                    <div className="routine-trigger-row">
                      <span className="routine-trigger-at">Every</span>
                      <input data-draft-key={kept.key ?? undefined} type="number" min="1" value={trigger.everyMin}
                        onChange={(e) => setTrigger({ ...trigger, everyMin: Number(e.target.value), everyMsStored: undefined })}
                        aria-label="Interval minutes" style={{ width: 88 }} />
                      <span className="routine-trigger-at">minutes</span>
                    </div>
                  )}
                </div>
              )}

              {wakeLine && (
                <p className="routine-wake-line text-xs text-muted" data-testid="routine-wake-line">
                  Also runs {wakeLine}
                </p>
              )}
            </div>
          </div>

          <div className="form-group routine-check">
            <label>Check script</label>
            {!checkOpen ? (
              <button type="button" className="btn btn-sm routine-check-add" onClick={openCheck}>
                Add a check script (run only when it finds something)
              </button>
            ) : (
              <div className="routine-check-box">
                <p className="text-xs text-muted routine-check-help">
                  Runs on the host every tick. Its last stdout line must be{' '}
                  <code>{'{"fire": true|false, "items"?: [{"id": ...}], "input"?: "...", "state"?: ...}'}</code>.
                  Item ids are deduped, so the same thing never wakes the routine twice.
                </p>
                <div className="form-group">
                  <label htmlFor="routine-check-run">Command *</label>
                  <input
                    data-draft-key={kept.key ?? undefined}
                    id="routine-check-run"
                    type="text"
                    className="font-mono"
                    value={check.run}
                    onChange={(e) => { setCheck({ ...check, run: e.target.value }); setFieldError((p) => (p?.id === 'routine-check-run' ? null : p)); }}
                    placeholder="bash ~/.open-walnut/triggers/pr-comments/check.sh"
                  />
                  {fieldError?.id === 'routine-check-run' && <FieldError text={fieldError.text} />}
                </div>
                <div className="form-row">
                  <div className="form-group">
                    <label htmlFor="routine-check-host">Host</label>
                    <select
                      id="routine-check-host"
                      value={check.host}
                      onChange={(e) => setCheck({ ...check, host: e.target.value })}
                    >
                      <option value="">{localHostLabel()}</option>
                      {withCurrent(options.hosts, check.host).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                  </div>
                  <div className="form-group">
                    <label htmlFor="routine-check-timeout">Timeout (seconds)</label>
                    <input
                      data-draft-key={kept.key ?? undefined}
                      id="routine-check-timeout"
                      type="number"
                      min="1"
                      max="300"
                      value={check.timeoutSeconds}
                      onChange={(e) => setCheck({ ...check, timeoutSeconds: e.target.value })}
                      placeholder="30"
                    />
                  </div>
                  <div className="form-group">
                    <label htmlFor="routine-check-fires" title="Up to this many fires in a burst, refilling at this many per day. A held fire arrives later with everything new; nothing is dropped. 0 = no limit.">
                      Fires per day
                    </label>
                    <input
                      data-draft-key={kept.key ?? undefined}
                      id="routine-check-fires"
                      type="number"
                      min="0"
                      value={check.maxFiresPerDay}
                      onChange={(e) => setCheck({ ...check, maxFiresPerDay: e.target.value })}
                      placeholder="24"
                    />
                  </div>
                </div>
                <div className="form-group">
                  <label htmlFor="routine-check-cwd">Working directory</label>
                  <input
                    data-draft-key={kept.key ?? undefined}
                    id="routine-check-cwd"
                    type="text"
                    className="font-mono"
                    value={check.cwd}
                    onChange={(e) => setCheck({ ...check, cwd: e.target.value })}
                    placeholder="Empty = the home folder on its host"
                  />
                </div>
                <div className="routine-check-actions">
                  <button aria-busy={checkTest.busy ? true : undefined} type="button" className="btn btn-sm" onClick={runCheckTest} disabled={checkTest.busy}>
                    {checkTest.busy ? 'Testing…' : 'Test check'}
                  </button>
                  <button type="button" className="btn btn-sm btn-ghost" onClick={removeCheck}>
                    Remove check
                  </button>
                </div>
                {checkTest.error && <div className="wn-form-error cron-form-error routine-check-test">{checkTest.error}</div>}
                {checkTest.result && (
                  <div className={`routine-check-test ${checkTest.result.error ? 'error' : checkTest.result.wouldFire ? 'fired' : 'quiet'}`}>
                    <div className="routine-check-test-verdict">
                      {checkTest.result.error
                        ? `Check error: ${checkTest.result.error}`
                        : checkTest.result.wouldFire
                          ? `Would fire now (${checkTest.result.newItemCount} new item${checkTest.result.newItemCount === 1 ? '' : 's'})`
                          : 'Would stay quiet now'}
                      {` · ${checkTest.result.timeLimit?.line ?? `${checkTest.result.durationMs} ms`}`}
                    </div>
                    {/* A check near its limit is killed on a slower day: say so before it is armed. */}
                    {checkTest.result.timeLimit?.warning && (
                      <div className="routine-check-test-limit" data-testid="routine-check-test-limit">{checkTest.result.timeLimit.warning}</div>
                    )}
                    {checkTest.result.stdoutTail && (
                      <pre className="routine-check-test-output">{checkTest.result.stdoutTail}</pre>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="form-group">
            <label>Run with</label>
            <div className="cron-form-radio-group">
              {executors.filter((ex) => !ex.internal || ex.type === executorType).map((ex) => (
                <Radio key={ex.type} rowClassName="cron-form-radio" title={ex.description} name="routine-executor"
                  checked={executorType === ex.type} onChange={() => pickExecutor(ex.type)} label={ex.label} />
              ))}
            </div>
            {executorInfo && <p className="text-xs text-muted">{executorInfo.description}</p>}
          </div>
          {restFields.map((f) => (
            <div className="form-group" key={f.name}>
              <label htmlFor={`routine-f-${f.name}`}>{executorType === 'session' && f.name === 'target' ? 'Task' : f.label}{f.required ? ' *' : ''}</label>
              {renderField(f)}
              {fieldError?.id === `routine-f-${f.name}` && <FieldError text={fieldError.text} />}
            </div>
          ))}

          {/* Always in sight at the dialog's bottom edge, with what the last Save answered. */}
          <div className="routine-form-footer">
            {error && <div className="wn-form-error cron-form-error routine-save-error" role="alert">{error}</div>}
            <div className="form-actions">
              <button type="button" className="btn btn-ghost" onClick={requestClose} disabled={saving}>Cancel</button>
              <button aria-busy={saving ? true : undefined} type="submit" className="btn btn-primary" disabled={saving} {...dictationWaitProps(gate)}>
                {saving ? 'Saving…' : routine ? 'Save' : 'Create'}
              </button>
            </div>
          </div>
        </form>
      </div>
      {askDiscard && (
        <ConfirmDialog
          title="Discard changes?"
          message="Your edits to this routine are not saved."
          confirmLabel="Discard changes"
          cancelLabel="Keep editing"
          danger
          focusCancel
          onConfirm={discard}
          onCancel={() => setAskDiscard(false)}
        />
      )}
    </div>
  );
}

function FieldError({ text }: { text: string }) {
  return <div className="routine-field-error" role="alert">{text}</div>;
}
