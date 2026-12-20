/**
 * useBulkTaskSettings — the Pinned row and the plugin field rows (Sprint, …) for a folder's or a
 * project's right-click menu, wired to the shared stores. The rows themselves are built by the pure
 * functions in `bulk-task-settings.ts`; this hook supplies the live data (task store, focus bar,
 * declared plugin fields), asks before a large write, and owns the field picker, which outlives the
 * menu that opened it (running a row closes the menu).
 *
 * Every surface that draws a folder or project menu gets these rows from the hook inside that
 * menu, so no surface threads pin or field handlers of its own.
 */
import { type ReactNode } from 'react';
import type { Task } from '@open-walnut/core';
import type { ContextMenuItem } from '@/utils/context-menu';
import type { FocusTier } from '@/api/focus';
import { useTaskStoreLatest, useTasksContextWhile } from '@/contexts/TasksContext';
import { useFocusBarContextWhile } from '@/contexts/FocusBarContext';
import { useConfirm } from '@/hooks/useConfirm';
import { folderSubtreeIds } from '@/hooks/useTasks';
import * as ICONS from '../common/Icons';
import { TIER_COLORS, TIER_OPTIONS } from './TaskKebabMenu';
import { isRetiredTier } from '@/api/focus';
import { PluginFieldFlyout, readPluginFieldValue, usePluginTaskFields, type PluginTaskField } from './PluginFieldPicker';
import { useCursorFlyout, type CursorPoint } from './CursorFlyout';
import {
  buildFieldRows, buildPinnedPills, bulkConfirmCopy, commonTier, commonValue,
  folderMemberTasks, projectMemberTasks, type BulkNoun, type CommonValue, type TierPillOption,
} from './bulk-task-settings';

/** Which tasks a menu acts on. */
export type BulkScope = { kind: 'folder'; groupId: string } | { kind: 'project'; project: string };

export interface BulkTaskSettingsHandle {
  /** The menu's rows for this scope, read when the menu opens. `point` anchors the field picker;
   *  `origin` is the row the menu was opened on, so only a scroll that moves that row closes the
   *  picker (useCursorFlyout), never a pane that scrolls on its own. */
  rows: (scope: BulkScope, point: CursorPoint, origin?: HTMLElement | null) => { pinned: ContextMenuItem[]; fields: ContextMenuItem[] };
  /** The field picker; render it beside the menu. */
  node: ReactNode;
  /** The scope whose field picker is open, else null: the key of the menu that led to it stays open. */
  openScope: BulkScope | null;
}

const fieldId = (field: PluginTaskField) => `${field.pluginId}.${field.key}`;

/** `menuOpen`: the host's menu is on screen, so `rows` is asked for while drawing it. */
export function useBulkTaskSettings(menuOpen: boolean): BulkTaskSettingsHandle {
  // While the host's menu shows the rows they follow the store and the focus bar, drawn again on
  // each task write or pin; closed, the host (every project header of the task list) draws for
  // neither. `rows` is asked for only while the menu is open; the field picker, which outlives the
  // menu, reads the store as it is when a value is picked.
  const shownStore = useTasksContextWhile(menuOpen);
  const latestStore = useTaskStoreLatest();
  const focusBar = useFocusBarContextWhile(menuOpen);
  const fields = usePluginTaskFields();
  const confirm = useConfirm();
  const picker = useCursorFlyout<{ field: PluginTaskField; ids: string[]; common: CommonValue; scope: BulkScope }>();

  // The rows the store holds now (liveTasks), not the list on screen: that one waits while he
  // types, and the press that opens the menu is handled before what waited is shown. From the
  // list on screen, a task the server had moved out of the project meanwhile was pinned with the
  // others, and one it had made there was left out (review r3 R3-I1).
  const membersOf = (scope: BulkScope): Task[] => {
    const store = shownStore;
    if (!store) return [];
    const held = store.liveTasks();
    return scope.kind === 'folder'
      ? folderMemberTasks(held, folderSubtreeIds(scope.groupId, store.folderMeta))
      : projectMemberTasks(held, scope.project);
  };

  const tierOptions = (): TierPillOption[] => [
    // The retired Parked tier is never offered (RETIRED_TIERS), whichever list carries it.
    ...TIER_OPTIONS.filter((t) => !isRetiredTier(t.value))
      .map((t) => ({ value: t.value, label: t.label, icon: t.icon, color: TIER_COLORS[t.value] })),
    ...(focusBar?.customTiers ?? []).map((ct) => ({
      value: ct.id, label: ct.label, icon: ICONS.ICON_TIER_CUSTOM, color: 'var(--tier-custom)',
    })),
  ];

  const asked = async (copy: ReturnType<typeof bulkConfirmCopy>): Promise<boolean> =>
    copy === null || await confirm(copy);

  const rows: BulkTaskSettingsHandle['rows'] = (scope, point, origin) => {
    const members = membersOf(scope);
    const ids = members.map((t) => t.id);
    const noun: BulkNoun = scope.kind;
    const options = tierOptions();
    const pinned = focusBar
      ? buildPinnedPills({
        options,
        common: commonTier(members, (t) => focusBar.tierOf(t.id)),
        count: ids.length,
        noun,
        onPick: (tier: FocusTier | null) => {
          const tierLabel = tier === null ? null : options.find((o) => o.value === tier)?.label ?? tier;
          void asked(bulkConfirmCopy({ kind: 'tier', tierLabel }, ids.length))
            .then((ok) => { if (ok) void focusBar.setTierBulk(ids, tier); });
        },
      })
      : [];
    const fieldRows = shownStore
      ? buildFieldRows({
        fields: fields.map((field) => ({
          id: fieldId(field),
          label: field.label,
          common: commonValue(members, (t) => readPluginFieldValue(t, field)),
        })),
        count: ids.length,
        noun,
        onOpen: (id) => {
          const field = fields.find((f) => fieldId(f) === id);
          if (!field) return;
          picker.open({ field, ids, common: commonValue(members, (t) => readPluginFieldValue(t, field)), scope }, point, origin);
        },
      })
      : [];
    return { pinned, fields: fieldRows };
  };

  const open = picker.state;
  const node = open && (
    <PluginFieldFlyout
      open
      anchorRef={picker.noTrigger}
      anchorPoint={open.point}
      field={open.payload.field}
      current={open.payload.common.kind === 'same' ? open.payload.common.value : undefined}
      mixed={open.payload.common.kind === 'mixed'}
      onPick={(value) => {
        const { field, ids, common } = open.payload;
        // Re-picking what every task already has is a dismiss, not a write.
        const unchanged = common.kind === 'same' ? value === common.value : common.kind === 'none' && value === null;
        const store = latestStore();
        if (!store || unchanged) return;
        void asked(bulkConfirmCopy({ kind: 'field', fieldLabel: field.label, valueLabel: value }, ids.length))
          .then((ok) => { if (ok) void store.batchSetPluginField(ids, field, value); });
      }}
      onClose={picker.close}
    />
  );

  return { rows, node, openScope: picker.state?.payload.scope ?? null };
}
