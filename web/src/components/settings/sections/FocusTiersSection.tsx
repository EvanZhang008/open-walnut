/**
 * FocusTiersSection: Settings CRUD card for custom pinned-task tiers.
 *
 * Self-contained (no config/onSave props): talks straight to the
 * /api/focus/tiers registry. The four built-ins render as read-only rows so
 * the section shows the FULL tier lineup, not just the editable tail.
 */

import { useState, useEffect, useRef, type KeyboardEvent } from 'react';
import {
  SettingsGroup,
  SettingsNotice,
  SettingsRow,
  SettingsSection,
  SettingsTag,
} from '../SettingsSection';
import { EmptyState, LoadingState } from '../../common/EmptyState';
import { SettingsButton } from '../inputs/SettingsButton';
import { useSettingsSaved } from '../settings-pane-context';
import { useEvent } from '@/hooks/useWebSocket';
import {
  fetchCustomTiers,
  createCustomTier,
  renameCustomTier,
  deleteCustomTier,
  type CustomTierDef,
} from '@/api/focus';
import {
  ICON_TIER_FOCUS,
  ICON_TIER_SATELLITE,
  ICON_TIER_CUSTOM,
} from '@/components/common/Icons';
import { useConfirm } from '@/hooks/useConfirm';
import { useDraft } from '@/hooks/useDraft';
import { draftKey } from '@/utils/drafts';
import { useFocusBarContextSafe } from '@/contexts/FocusBarContext';
import { MicInput, type BoxMicHandle } from '@/components/common/BoxMic';
import { dictationWaitProps, useSendAfterDictation } from '@/hooks/useSendAfterDictation';

const BUILTIN_ROWS = [
  { id: 'focus', label: 'Focus', icon: ICON_TIER_FOCUS },
  { id: 'satellite', label: 'Satellite', icon: ICON_TIER_SATELLITE },
] as const;

/** Server-enforced too; mirrored here so the input can't even type past it. */
const LABEL_MAX = 40;

export function FocusTiersSection() {
  const confirm = useConfirm();
  const [tiers, setTiers] = useState<CustomTierDef[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // A tier name typed and not added yet survives leaving the pane; a successful Add ends it.
  const newTier = useDraft(draftKey('focus-tier', 'new'));
  const { text: newLabel, setText: setNewLabel } = newTier;
  const [busy, setBusy] = useState(false);
  const newMic = useRef<BoxMicHandle | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editValue, setEditValue] = useState('');
  // Escape cancels the inline edit; the input's blur then fires and must not commit.
  const editCancelledRef = useRef(false);
  // Pinned-task counts per tier: for the delete confirm's "N tasks move back".
  // Safe hook: absent (isolated render) the dialog just says "Its tasks".
  const customTierIds = useFocusBarContextSafe()?.customTierIds;
  const { track } = useSettingsSaved();

  useEffect(() => {
    fetchCustomTiers()
      .then((r) => setTiers(r.tiers))
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load tiers'))
      .finally(() => setLoading(false));
  }, []);

  // Another client's tier CRUD emits config:changed{focus_tiers}: refetch so
  // this list matches the kebab menus on the same screen (those go through
  // FocusBarContext, which already refetches on the same event).
  useEvent('config:changed', (data: unknown) => {
    if ((data as { key?: string } | null)?.key !== 'focus_tiers') return;
    fetchCustomTiers().then((r) => setTiers(r.tiers)).catch(() => {});
  });

  const handleAdd = async () => {
    const label = newLabel.trim();
    if (!label || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const sentKey = newTier.key;
    try {
      const res = await track(createCustomTier(label));
      setTiers(res.tiers);
      newTier.clear(sentKey);
    } catch (err) {
      // Server rejections (duplicate label, tier cap) arrive as {error} to message.
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const addGate = useSendAfterDictation([newMic], () => void handleAdd(), newTier.key);

  const startEdit = (tier: CustomTierDef) => {
    editCancelledRef.current = false;
    setEditingId(tier.id);
    setEditValue(tier.label);
    setError(null);
    setNotice(null);
  };

  // Enter commits and unmounts the input, whose blur handler then calls
  // commitRename AGAIN before the first PUT resolves: dedupe with a ref.
  const renameInFlightRef = useRef(false);
  const commitRename = async (id: string) => {
    if (editCancelledRef.current || renameInFlightRef.current) return;
    const label = editValue.trim();
    const current = tiers.find((t) => t.id === id);
    setEditingId(null);
    if (!current || !label || label === current.label) return;
    renameInFlightRef.current = true;
    try {
      const res = await track(renameCustomTier(id, label));
      setTiers(res.tiers);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      renameInFlightRef.current = false;
    }
  };

  const handleEditKeyDown = (e: KeyboardEvent<HTMLInputElement>, id: string) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitRename(id);
    } else if (e.key === 'Escape') {
      editCancelledRef.current = true;
      setEditingId(null);
    }
  };

  const handleDelete = async (tier: CustomTierDef) => {
    if (busy) return;
    const count = customTierIds?.[tier.id]?.length;
    const taskPhrase = count === undefined
      ? 'Its tasks move back to Satellite.'
      : `Its ${count} task${count === 1 ? '' : 's'} move back to Satellite.`;
    if (!(await confirm({
      title: `Delete tier "${tier.label}"?`,
      message: taskPhrase,
      confirmLabel: 'Delete',
      danger: true,
    }))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await track(deleteCustomTier(tier.id));
      setTiers(res.tiers);
      setNotice(res.moved > 0 ? `${res.moved} task${res.moved === 1 ? '' : 's'} moved to Satellite` : null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection id="focus-tiers" title="Focus Tiers" description="The tiers pinned tasks are sorted into.">
      <SettingsGroup>
        {loading ? <LoadingState title="Loading focus tiers..." /> : (
          <>
            {BUILTIN_ROWS.map((b) => (
              <SettingsRow
                key={b.id}
                className="focus-tiers-row"
                label={
                  <span className="focus-tiers-name">
                    <span className={`focus-tiers-icon todo-tier-icon-${b.id}`} aria-hidden="true">{b.icon}</span>
                    <span className="focus-tiers-label">{b.label}</span>
                  </span>
                }
                control={<SettingsTag>Built-in</SettingsTag>}
              />
            ))}
            {tiers.map((t) => (
              <SettingsRow
                key={t.id}
                className="focus-tiers-row"
                label={
                  <span className="focus-tiers-name">
                    <span className="focus-tiers-icon todo-tier-icon-custom" aria-hidden="true">{ICON_TIER_CUSTOM}</span>
                    {editingId === t.id ? (
                      <MicInput fieldClassName="settings-mic-field settings-mic-field-short"
                        data-no-draft="rename"
                        className="focus-tiers-edit-input settings-input settings-input--short"
                        aria-label={`Rename ${t.label}`}
                        value={editValue}
                        maxLength={LABEL_MAX}
                        autoFocus
                        setText={setEditValue}
                        onKeyDown={(e) => handleEditKeyDown(e, t.id)}
                        onBlur={() => void commitRename(t.id)}
                      />
                    ) : (
                      <button
                        type="button"
                        className="focus-tiers-label focus-tiers-label-editable"
                        title="Click to rename"
                        onClick={() => startEdit(t)}
                      >
                        {t.label}
                      </button>
                    )}
                  </span>
                }
                control={
                  <SettingsButton variant="danger" onClick={() => void handleDelete(t)}>
                    Delete
                  </SettingsButton>
                }
              />
            ))}
            {tiers.length === 0 && <EmptyState size="row" title="No custom tiers yet" />}
            <SettingsRow
              className="focus-tiers-add-row"
              label="New tier"
              htmlFor="focus-tiers-new"
              control={
                <>
                  <MicInput fieldClassName="settings-mic-field settings-mic-field-short"
                    id="focus-tiers-new"
                    type="text"
                    data-draft-key={newTier.key ?? undefined}
                    className="settings-input settings-input--short"
                    value={newLabel}
                    maxLength={LABEL_MAX}
                    placeholder="For example Icebox"
                    setText={setNewLabel}
                    micRef={newMic}
                    target={newTier.key}
                    onEnter={addGate.send}
                  />
                  <SettingsButton
                    variant="primary"
                    busy={busy}
                    busyLabel="Adding..."
                    disabled={!newLabel.trim() && !addGate.micBusy && !addGate.waiting}
                    {...dictationWaitProps(addGate, newLabel.trim() ? undefined : 'Name the tier first.')}
                    onClick={addGate.send}
                  >
                    Add tier
                  </SettingsButton>
                </>
              }
            />
          </>
        )}
      </SettingsGroup>
      {error && <SettingsNotice kind="error" role="alert">{error}</SettingsNotice>}
      {notice && <SettingsNotice kind="success">{notice}</SettingsNotice>}
    </SettingsSection>
  );
}
