import { EXPERIMENT_CATEGORIES, experimentCategory, EXPERIMENTAL_FEATURES, EVERY_EXPERIMENT, everyExperimentOn, experimentalEnabled, experimentSummary, needsThreads, THREADS_EXPERIMENT, threadsExperimentOn, type Config } from '@open-walnut/core';
import type { ReactNode } from 'react';
import { SettingsGroup, SettingsRow, SettingsSection } from '../SettingsSection';
import { ToggleSwitch } from '../inputs/ToggleSwitch';
import { useOptimisticSetting } from '../inputs/useOptimisticSetting';
import { useSerialSave, type OnSave } from './GeneralSection';
import { setHiddenPartsEngine, useHiddenPartsEngine } from '@/hooks/useHiddenPartsEngine';
import { setHiddenPartsUnseen, useHiddenPartsUnseen } from '@/hooks/useHiddenPartsUnseen';
import type { SettingsRowRef } from '../settings-filter';
import { SettingsRowFilterNote, useSettingsRowFilter } from '../settings-row-filter';

const EVERY_EXPERIMENT_LABEL = 'Every experiment on';
const HIDDEN_PARTS_EXPERIMENT = 'chat_hidden_parts';
const HIDDEN_PARTS_ENGINE_LABEL = "The engine's own lines too";
const HIDDEN_PARTS_UNSEEN_LABEL = 'Lines the model does not see too';
const HIDDEN_PARTS_ENGINE_ID = 'hidden-parts-engine';
const HIDDEN_PARTS_UNSEEN_ID = 'hidden-parts-unseen';

/**
 * One switch: `key` is an experiment's id, or EVERY_EXPERIMENT for the switch over all of them.
 * Its help is one short line; an experiment's full description, when longer, is the row's hover
 * (2026-11-22 audit: forty rows of three-line paragraphs made the page a wall of text).
 */
function ExperimentalRow({ label, help, more, note, flagKey, value, save }: {
  label: string; help: string; more?: string; note?: ReactNode; flagKey: string; value: boolean;
  save: (key: string, enabled: boolean) => Promise<unknown>;
}) {
  const rowKey = `experimental.${flagKey}`;
  const setting = useOptimisticSetting(value, (enabled) => save(flagKey, enabled), { rowKey });
  const id = `experimental-${flagKey}`;
  return <SettingsRow label={label} help={help} title={more} htmlFor={id} error={setting.error}
    control={<ToggleSwitch id={id} checked={setting.value} busy={setting.busy} onChange={setting.set} />}>{note}</SettingsRow>;
}

/**
 * Under the Threads row while Threads read on, from the same config the switch beside it reads: its
 * parts come with it as one set and have no row here.
 */
function ThreadsPartsNote() {
  return <p className="settings-row-help" data-testid="experimental-threads-parts">The parts of Threads have no switch here: each can still be set in config.yaml.</p>;
}

/**
 * Under "Hidden parts shown in session chats", while it is on: everything, or only what Walnut
 * hides (2026-12-05, the user: a setting that picks, everything by default). Its own write
 * (`ui.hidden_parts_engine`), read by every chat row.
 */
function HiddenPartsEngineRow() {
  const on = useHiddenPartsEngine();
  return <>
    <SettingsRow indent label={HIDDEN_PARTS_ENGINE_LABEL} htmlFor={HIDDEN_PARTS_ENGINE_ID} data-testid="experimental-hidden-parts-engine"
      help="On: the engine's own lines show too (a turn's duration, hook summaries). Off: only what Walnut hides."
      control={<ToggleSwitch id={HIDDEN_PARTS_ENGINE_ID} checked={on} onChange={(v) => setHiddenPartsEngine(v)} />} />
    {on && <HiddenPartsUnseenRow />}
  </>;
}

/**
 * Under the engine's switch, while it is on (only the engine writes a line the model does not
 * see): those lines too, in the duller colour, or left out (2026-12-21, the user: "a sub option to turn the
 * modelnot see one hideen"). Its own write (`ui.hidden_parts_unseen`), read by every chat row.
 */
function HiddenPartsUnseenRow() {
  const on = useHiddenPartsUnseen();
  return <SettingsRow indent={2} label={HIDDEN_PARTS_UNSEEN_LABEL} htmlFor={HIDDEN_PARTS_UNSEEN_ID} data-testid="experimental-hidden-parts-unseen"
    more="The lines the model does not see: copies of its requests, a turn's duration, hook summaries, a hook's output that was not sent, the engine's own records of the session (title, mode, costs), and a branch you rewound."
    help="On: lines the model does not see show too, in a duller colour (request copies). Off: they are left out."
    control={<ToggleSwitch id={HIDDEN_PARTS_UNSEEN_ID} checked={on} onChange={(v) => setHiddenPartsUnseen(v)} />} />;
}

/**
 * The experiments Settings lists: Threads is ONE row (the switch named Threads), never its parts
 * (2026-12-19, the owner: "keep the setting easy ... open thread or not"). On, the parts in the set
 * come with it (experimental.ts `inThreadsSet`); a choice saved in config.yaml still wins.
 * tests/web/experimental-section-rows.test.ts.
 */
export const SETTINGS_EXPERIMENTS = EXPERIMENTAL_FEATURES.filter((feature) => !needsThreads(feature.id));

/**
 * Find a setting's index of this page's rows, from the list it draws: a search for a row's name opens
 * the page at that row and flashes it (2026-12-20 QA: "thread" opened the page at its top, 85
 * switches down to look for one), and while Find a setting names rows here the page draws only
 * those (settings-row-filter.tsx). The switches under Hidden parts are drawn only while that one is
 * on, so their hits land on the row above them, and they are drawn or left out together with it.
 * tests/web/experimental-section-rows.test.ts holds every
 * switch the page draws to an entry here.
 */
export const EXPERIMENTAL_ROWS: readonly SettingsRowRef[] = [
  { rowLabel: EVERY_EXPERIMENT_LABEL, anchor: `experimental-${EVERY_EXPERIMENT}` },
  ...SETTINGS_EXPERIMENTS.flatMap((feature) => {
    const row = { rowLabel: feature.name, anchor: `experimental-${feature.id}` };
    return feature.id === HIDDEN_PARTS_EXPERIMENT ? [row, { rowLabel: HIDDEN_PARTS_ENGINE_LABEL, anchor: row.anchor, rowId: HIDDEN_PARTS_ENGINE_ID }, { rowLabel: HIDDEN_PARTS_UNSEEN_LABEL, anchor: row.anchor, rowId: HIDDEN_PARTS_UNSEEN_ID }] : [row];
  }),
];

export function ExperimentalSection({ config, onSave }: { config: Config; onSave: OnSave }) {
  const save = useSerialSave(config, onSave);
  const write = (key: string, enabled: boolean) =>
    save((c) => {
      const next = { ...c.experimental, [key]: enabled };
      // Threads read on only through another switch stay his choice when that switch goes off: written
      // down, so they never leave without his word. Here that switch is Every experiment on (the parts
      // of Threads have no row); a part saved on by hand keeps them on until the Threads row is set.
      const pin = key !== THREADS_EXPERIMENT && threadsExperimentOn(c.experimental) && !threadsExperimentOn(next);
      return { experimental: pin ? { ...next, [THREADS_EXPERIMENT]: true } : next };
    }, { rowKey: `experimental.${key}` });
  // While Find a setting finds this page by rows, only those are drawn; a group left with none is not.
  const { shown, clear } = useSettingsRowFilter();
  const engineOn = useHiddenPartsEngine();
  const drawn = (id: string) => !shown || shown.has(id);
  const everyId = `experimental-${EVERY_EXPERIMENT}`;
  /** Every switch the page has now, drawn or left out by the search: the note counts the left out. */
  const switches: string[] = [everyId];
  const rowsOf = (feature: (typeof SETTINGS_EXPERIMENTS)[number]): ReactNode[] => {
    const on = experimentalEnabled(config.experimental, feature.id);
    const id = `experimental-${feature.id}`;
    const sub = feature.id === HIDDEN_PARTS_EXPERIMENT && on;
    // The switch under the engine's one shows while that one reads on (HiddenPartsEngineRow).
    switches.push(id, ...(sub ? [HIDDEN_PARTS_ENGINE_ID, ...(engineOn ? [HIDDEN_PARTS_UNSEEN_ID] : [])] : []));
    const rows: ReactNode[] = [];
    if (drawn(id)) {
      rows.push(<ExperimentalRow key={feature.id} label={feature.name}
        help={experimentSummary(feature)} more={experimentSummary(feature) === feature.description ? undefined : feature.description}
        flagKey={feature.id} value={on} save={write}
        note={feature.id === THREADS_EXPERIMENT && on ? <ThreadsPartsNote /> : undefined} />);
    }
    if (sub && drawn(HIDDEN_PARTS_ENGINE_ID)) rows.push(<HiddenPartsEngineRow key={HIDDEN_PARTS_ENGINE_ID} />);
    return rows;
  };
  // One box per category (2026-12-21, the user: "can u category the experimental, too messy"); a switch nobody placed goes last, under More.
  const groups = [...EXPERIMENT_CATEGORIES, { id: 'more', title: 'More' }].map((category) => ({
    category,
    rows: SETTINGS_EXPERIMENTS.filter((feature) => (experimentCategory(feature.id) ?? 'more') === category.id).flatMap(rowsOf),
  }));
  const hidden = switches.filter((id) => !drawn(id)).length;
  return <SettingsSection id="experimental" title="Experimental">
    {/* A builder's switch in a small group of its own, so the experiments stay the page (2026-11-22 audit). */}
    {drawn(everyId) && <SettingsGroup heading="For people who build or test Walnut" data-testid="experimental-builders">
      <ExperimentalRow label={EVERY_EXPERIMENT_LABEL} flagKey={EVERY_EXPERIMENT}
        help="Turns on every experiment below, new ones too, except ones you switch off and ones that copy your data or move sessions."
        value={everyExperimentOn(config.experimental)} save={write} />
    </SettingsGroup>}
    {groups.map(({ category, rows }) => (rows.length === 0 ? null
      : <SettingsGroup key={category.id} heading={category.title} data-testid={`experimental-category-${category.id}`}>{rows}</SettingsGroup>))}
    {shown && <SettingsRowFilterNote hidden={hidden} onClear={clear} />}
  </SettingsSection>;
}
