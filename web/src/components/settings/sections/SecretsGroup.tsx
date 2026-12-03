/**
 * "Secrets" under Remote Hosts > More settings: the secrets the user keeps on this Mac and the
 * hosts each is copied to, so a task there keeps working while the Mac is away
 * (src/core/secrets/fleet-secrets.ts). The value goes up once, in the save, and never comes back:
 * a row shows only where each copy stands. A rotate is a new value; unticking a host removes its
 * copy; Delete removes every copy, after "Delete <name>?" (RemoveConfirmRow, the page's one way
 * of asking). Each host's Details also has its own switch per secret (HostThisPart.tsx); the
 * data is the page's one read (host-settings-data.tsx).
 *
 * The form (2026-11-04 review): Escape is Cancel and gives the focus back to Add; a refused
 * Save scrolls to the first field it refuses, focuses it and says why next to it. Add and Edit open
 * it the same way (2026-11-05 review: Edit opened it at the window's foot, the focus left on Edit
 * and the pinned Save across its first row): Edit opens it under the secret's own row, Add at the
 * list's end; its start lands right below the page bar, the focus on its first control, and Save
 * and Cancel sit at its own end, never pinned over a row of it. While a Save runs, Escape does what
 * the disabled Cancel does (nothing), and a save's answer acts only on the edit it was made for.
 */
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { localHostLabel, localHostWords } from '@/utils/host-display-label';
import { useServerPlatform } from '@/hooks/useHostDisplayLabel';
import type { FleetSecret, SecretChange } from '@/api/secrets';
import { SettingsGroup, SettingsRow } from '../SettingsSection';
import { SettingsButton } from '../inputs/SettingsButton';
import { SettingsCheckbox } from '../inputs/SettingsCheckbox';
import { SecretInput } from '../inputs/SecretInput';
import { focusLanded } from '@/utils/focus-landed';
import { BELOW_BAR_PX, landOnRow } from '@/utils/scroll-land';
import { RemoveConfirmRow } from './RemoveConfirmRow';
import { useHostSettings } from './host-settings-data';
import { mergeSecretHosts, tickSecretHost } from './secret-hosts';
import { MicInput, type BoxMicHandle } from '@/components/common/BoxMic';
import { dictationWaitProps, useSendAfterDictation } from '@/hooks/useSendAfterDictation';
import { EmptyState } from '@/components/common/EmptyState';
import { useLeaderAway } from './leader/LeaderHostsContext';

const LOCAL = '__local__';
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * Where each copy stands, one clause per host. This Mac keeps every secret either way: its clause
 * says whether its sessions get it, never a copy (2026-11-05 review).
 */
export function copiesLine(s: FleetSecret, label: (host: string) => string): string {
  const hosts = [...new Set([...s.hosts, ...Object.keys(s.copies)])];
  const parts = hosts.flatMap((h) => {
    const c = s.copies[h];
    const shared = s.hosts.includes(h);
    const current = !!c && c.version === s.version && !c.error;
    if (h === LOCAL) {
      if (shared) return [`${label(h)}: ${current ? 'given to its sessions' : c?.error ? `not given to its sessions yet (${c.error})` : 'turning on'}`];
      if (c && c.version !== null) return [`${label(h)}: ${c.error ? `its sessions still get it (${c.error})` : 'turning off'}`];
      return [];
    }
    if (shared && current) return [`${label(h)}: copied`];
    if (shared) return [`${label(h)}: ${c?.error ? `not copied yet (${c.error})` : 'sending'}`];
    if (c && c.version !== null) return [`${label(h)}: ${c.error ? `still there, removed when it connects (${c.error})` : 'removing'}`];
    return [];
  });
  // A host's part can carry its own commas (an error), so the parts are kept apart by a semicolon.
  if (s.deletedAt) return `Deleted. ${parts.join('; ')}`;
  return parts.length ? parts.join('; ') : `Kept on ${localHostWords()} only: no session gets it until you tick a host`;
}

/** Which field a refusal is about: it shows under that field, which takes the focus. */
type Field = 'name' | 'value' | 'env' | 'form';
const FIELD_ID: Record<Exclude<Field, 'form'>, string> = { name: 'secret-name', value: 'secret-value', env: 'secret-env' };

interface Draft {
  name: string;
  value: string;
  description: string;
  /** The ticks under Copy to, and the server's hosts they were made against (secret-hosts.ts). */
  hosts: string[];
  opened: string[];
  env: string;
  sessions: boolean;
}

function draftOf(s: FleetSecret | null): Draft {
  return s
    ? { name: s.name, value: '', description: s.description ?? '', hosts: [...s.hosts], opened: [...s.hosts], env: s.env ?? '', sessions: s.sessions === true }
    : { name: '', value: '', description: '', hosts: [], opened: [], env: '', sessions: false };
}

/** The first refusal a Save meets, in the order the fields stand. */
export function secretRefusal(d: { name: string; value: string; sessions: boolean; env: string }, isNew: boolean, taken: (name: string) => boolean): { field: Exclude<Field, 'form'>; text: string } | null {
  const name = d.name.trim();
  if (isNew && !name) return { field: 'name', text: 'Give it a name, like github-read.' };
  if (!NAME_RE.test(name)) return { field: 'name', text: 'A name is lower case letters, digits, . _ - (like github-read).' };
  if (isNew && taken(name)) return { field: 'name', text: `${name} already exists: use its Edit to rotate it.` };
  if (isNew && !d.value) return { field: 'value', text: 'Paste the value.' };
  if (d.sessions && !d.env.trim()) return { field: 'env', text: 'Sessions get it as an environment variable: give its name (GH_TOKEN).' };
  return null;
}

export function SecretsGroup({ hostLabels }: { hostLabels: Record<string, string> }) {
  useServerPlatform();
  // The main Walnut away (leader/LeaderHostsContext.tsx): the list reads only, with no Add, Edit or Delete.
  const readOnly = useLeaderAway();
  const ctx = useHostSettings();
  const data = ctx?.secrets;
  const state = data?.state ?? null;
  // null = closed; '' = adding a new one; a name = editing that one.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(draftOf(null));
  const [busy, setBusy] = useState(false);
  // Which edit is open: a save's answer closes or refuses only the edit it was made for
  // (2026-11-05 review: a late answer closed, and emptied, a form opened after it began).
  const editSeq = useRef(0);
  const [error, setErrorState] = useState<{ field: Field; text: string } | null>(null);
  const [deleting, setDeleting] = useState<{ name: string; busy: boolean } | null>(null);
  const descriptionMic = useRef<BoxMicHandle | null>(null);
  const saveLatest = useRef<() => void>(() => {});
  const saveGate = useSendAfterDictation([descriptionMic], () => saveLatest.current(), editing);
  const root = useRef<HTMLDivElement>(null);
  const group = useRef<HTMLDivElement>(null);
  // 2026-11-04 review: a refused Save put its reason above the group, off screen, and focus stayed on Save.
  const [focusField, setFocusField] = useState<Field | 'add' | { edit: string } | null>(null);
  const setError = (text: string | null, field: Field = 'form') => {
    setErrorState(text === null ? null : { field, text });
    if (text !== null && field !== 'form') setFocusField(field);
  };
  useEffect(() => {
    if (!focusField) return;
    const raf = requestAnimationFrame(() => {
      setFocusField(null);
      if (focusField === 'add') { focusLanded(group.current?.querySelector<HTMLElement>('[data-testid="secret-add"]')); return; }
      if (typeof focusField === 'object') { focusLanded(group.current?.querySelector<HTMLElement>(`[data-secret-name="${CSS.escape(focusField.edit)}"] [data-secret-edit]`)); return; }
      const id = focusField === 'form' ? null : FIELD_ID[focusField];
      const el = id ? root.current?.querySelector<HTMLElement>(`[data-testid="${id}"]`) : null;
      // The field may sit under the sticky header or below the fold: its row comes into view first.
      (el?.closest('.settings-row') ?? el)?.scrollIntoView({ block: 'center' });
      focusLanded(el);
    });
    return () => cancelAnimationFrame(raf);
  }, [focusField]);

  // A form just opened lands with its start right below the page bar, so as much of it as fits (all
  // of it, Save included, at 700x800 for a fleet of this size) is in view, and its first control
  // takes the focus: Name for a new secret, the value's Replace for one being edited. In the same
  // commit, before the browser takes the next input: a focus moved a frame later took a field the
  // person had already reached (WebKit, 2026-11-05: what was typed into "What it is" went into Name).
  const landed = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (editing === null) { landed.current = null; return; }
    if (landed.current === editing || !root.current) return;
    landed.current = editing;
    const form = root.current;
    // It holds through late layout above until the person moves the pointer or types.
    landOnRow(form, { focus: false, topPx: BELOW_BAR_PX, stopOn: ['pointermove', 'input'] });
    if (!form.contains(document.activeElement)) {
      focusLanded(form.querySelector<HTMLElement>('input:not([disabled]), button:not([disabled]), select:not([disabled]), textarea:not([disabled])'));
    }
  }, [editing]);

  if (!data || state === null) return null;
  // A host's name, as its row says it. Ticking This Mac gives the secret to the sessions that run
  // on this Mac (it is kept here either way, where no session reads it): said in so many words
  // (2026-11-05 review: "Copy to This Mac" read as nonsense beside "kept on this Mac").
  const label = (host: string) => (host === LOCAL ? localHostLabel() : hostLabels[host] || host);
  const tickLabel = (host: string) => (host === LOCAL ? `${localHostLabel()}'s own sessions` : label(host));
  // What Copy to shows ticked: the ticks made here over the server's hosts now, so a host's own
  // copy switch flipped while this is open is not undone by its Save (review).
  const isNew = editing === '';
  const serverHosts = isNew ? [] : state.secrets.find((s) => s.name === editing && !s.deletedAt)?.hosts ?? draft.opened;
  const shownHosts = isNew ? draft.hosts : mergeSecretHosts(serverHosts, draft.opened, draft.hosts);
  // A refusal under a field goes as soon as the field is put right (or says the field's new
  // reason); a refusal of the save itself stays, and the focus never moves (2026-11-05 review: a
  // pasted value kept "Paste the value." and its red border until the next Save).
  const edit = (next: Draft) => {
    setDraft(next);
    if (!error || error.field === 'form') return;
    const now = secretRefusal(next, isNew, (n) => state.secrets.some((s) => s.name === n && !s.deletedAt));
    if (now?.field === error.field) { if (now.text !== error.text) setErrorState(now); }
    else setErrorState(null);
  };
  const tick = (h: string, on: boolean) => edit({ ...draft, hosts: tickSecretHost(shownHosts, h, on), opened: [...serverHosts] });
  // A host no longer configured but still ticked stays in the list, so it can be unticked.
  const hostKeys = [...new Set([LOCAL, ...Object.keys(hostLabels), ...shownHosts])];
  const open = (s: FleetSecret | null) => {
    editSeq.current += 1;
    setEditing(s ? s.name : '');
    setDraft(draftOf(s));
    setError(null);
    setDeleting(null);
  };
  // Cancel ends the edit and what it was refused for (2026-11-04 review: the refusal stayed on top
  // of the group after Cancel); the focus goes back to where the edit began.
  const close = (back = true) => {
    const was = editing;
    editSeq.current += 1;
    setEditing(null);
    setDraft(draftOf(null));
    setError(null);
    if (back) setFocusField(was ? { edit: was } : 'add');
  };

  const save = async () => {
    const refusal = secretRefusal(draft, isNew, (n) => state.secrets.some((s) => s.name === n && !s.deletedAt));
    if (refusal) { setError(refusal.text, refusal.field); return; }
    const name = draft.name.trim();
    const change: SecretChange = {
      hosts: shownHosts,
      env: draft.env.trim() || null,
      sessions: draft.sessions,
      description: draft.description.trim(),
      ...(draft.value ? { value: draft.value } : {}),
      ...(isNew ? { create: true } : {}),
    };
    setBusy(true);
    setError(null);
    const seq = editSeq.current;
    try {
      await data.save(name, change);
      if (seq === editSeq.current) close();
    } catch (err) {
      if (seq === editSeq.current) setError(`Could not save: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  saveLatest.current = () => void save();

  const remove = async (name: string) => {
    setError(null);
    setDeleting({ name, busy: true });
    try {
      await data.remove(name);
      if (editing === name) close(false);
      setDeleting(null);
      setFocusField('add');
    } catch (err) {
      setDeleting(null);
      setError(`Could not delete: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const footer = state.active
    ? `Walnut keeps each secret on ${localHostWords()}, where no session reads it, and gives it only to the hosts you tick (${localHostLabel()}'s own sessions included), readable only by your account there, so a task there keeps working while the Mac is away. A value is never shown again, logged or synced. A session already running keeps the environment it started with: restart it after a rotate or revoke.`
    : 'This Walnut is a test or throwaway server: secrets live with your own Walnut.';
  const invalid = (f: Field) => (error?.field === f ? true : undefined);

  // The form: under the row of the secret it edits, or at the list's end for a new one.
  const editor = editing !== null && (
    <div
      className="fleet-secret-editor"
      data-testid="secret-editor"
      ref={root}
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); if (!busy) close(); } }}
    >
      {isNew && (
        <SettingsRow label="Name" htmlFor="secret-name" help="Lower case, like github-read: sessions find it at $WALNUT_SECRETS_DIR/<name>." error={error?.field === 'name' ? error.text : undefined} control={
          <input id="secret-name" type="text" data-no-draft="secret" className="settings-input settings-input--short settings-input--mono" spellCheck={false}
            aria-invalid={invalid('name')} value={draft.name} onChange={(e) => edit({ ...draft, name: e.target.value })} data-testid="secret-name" />
        } />
      )}
      <SettingsRow label={isNew ? 'Value' : `Value of ${editing}`} help={isNew ? 'Pasted once; Walnut never shows it again.' : 'Replace to rotate: every host gets the new value.'} error={error?.field === 'value' ? error.text : undefined} control={
        <SecretInput value={draft.value} onChange={(v) => edit({ ...draft, value: v })} saved={!isNew} aria-label="Secret value" aria-invalid={invalid('value')} data-testid="secret-value" />
      } />
      <SettingsRow label="What it is" htmlFor="secret-description" help="Sessions read this to know when to use it." control={
        <MicInput id="secret-description" type="text" data-no-draft="secret" className="settings-input settings-input--short" value={draft.description}
          setText={(description) => edit({ ...draft, description })} micRef={descriptionMic} target={editing} micDisabled={busy}
          placeholder="GitHub, read only" data-testid="secret-description" />
      } />
      <SettingsRow label="Who gets it" help="Sessions on the hosts ticked here can use it; unticking one removes its copy there." />
      {hostKeys.map((h) => (
        <SettingsCheckbox key={h} checked={shownHosts.includes(h)} label={tickLabel(h)} data-testid={`secret-host-${h}`}
          onChange={(on) => tick(h, on)} />
      ))}
      <SettingsRow label="Environment name" htmlFor="secret-env" help="Optional: the variable a session on those hosts gets it as." error={error?.field === 'env' ? error.text : undefined} control={
        <input id="secret-env" type="text" data-no-draft="secret" className="settings-input settings-input--short settings-input--mono" spellCheck={false}
          aria-invalid={invalid('env')} value={draft.env} onChange={(e) => edit({ ...draft, env: e.target.value.toUpperCase() })} placeholder="GH_TOKEN" data-testid="secret-env" />
      } />
      <SettingsCheckbox checked={draft.sessions} label="Give it to every new session on those hosts" data-testid="secret-sessions"
        onChange={(on) => edit({ ...draft, sessions: on })} />
      <SettingsRow className="secret-editor-actions" error={error?.field === 'form' ? error.text : undefined} control={
        <>
          <SettingsButton variant="ghost" onClick={() => close()} disabled={busy} data-testid="secret-cancel">Cancel</SettingsButton>
          <SettingsButton variant="primary" holdFocus busy={busy} busyLabel="Saving..." onClick={saveGate.send} {...dictationWaitProps(saveGate)} data-testid="secret-save">Save</SettingsButton>
        </>
      } />
    </div>
  );

  return (
    <SettingsGroup heading="Secrets" data-testid="fleet-secrets" footer={footer}>
      <div ref={group} className="settings-rows-contents">
        {error && editing === null && <p className="hf-error" role="status">{error.text}</p>}
        {state.active && state.secrets.length === 0 && editing === null && (
          <EmptyState title="No secret yet" hint={readOnly ? undefined : 'Add one (a read-only GitHub token, say) and pick the hosts that may use it.'} />
        )}
        {state.secrets.map((s) => (
          <Fragment key={s.name}>
            <SettingsRow
              data-secret-name={s.name}
              label={s.description ? `${s.name}: ${s.description}` : s.name}
              help={`${copiesLine(s, label)}${s.env && s.sessions && s.hosts.length ? `; sessions there get $${s.env}` : ''}`}
              control={readOnly ? undefined : (
                <>
                  {/* Open already: its form is right below. */}
                  {!s.deletedAt && editing !== s.name && (
                    <SettingsButton disabled={busy} onClick={() => open(s)} aria-label={`Edit ${s.name}`} data-secret-edit="">Edit</SettingsButton>
                  )}
                  <SettingsButton variant="danger" disabled={busy || !!deleting} onClick={() => setDeleting({ name: s.name, busy: false })} aria-label={`Delete ${s.name}`} data-secret-delete="">Delete</SettingsButton>
                </>
              )}
            />
            {deleting?.name === s.name && !readOnly && (
              <RemoveConfirmRow
                question={`Delete ${s.name}?`}
                note={s.hosts.length ? 'Its copy on every host is removed too.' : `It is on ${localHostWords()} only.`}
                action="Delete"
                busy={deleting.busy}
                testId="secret-delete-confirm"
                onCancel={() => { setDeleting(null); requestAnimationFrame(() => focusLanded(group.current?.querySelector<HTMLElement>(`[data-secret-name="${CSS.escape(s.name)}"] [data-secret-delete]`))); }}
                onConfirm={() => void remove(s.name)}
              />
            )}
            {editing === s.name && !readOnly && editor}
          </Fragment>
        ))}
        {state.active && editing === null && !readOnly && (
          <SettingsRow label="Add a secret" control={<SettingsButton onClick={() => open(null)} data-testid="secret-add">Add</SettingsButton>} />
        )}
        {/* A new one, or one whose row went meanwhile (deleted elsewhere): the form stays, with what was typed. */}
        {!readOnly && (isNew || !state.secrets.some((s) => s.name === editing)) && editor}
      </div>
    </SettingsGroup>
  );
}
