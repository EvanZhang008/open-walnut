import { EXPERIMENTAL_FEATURES, EVERY_EXPERIMENT, everyExperimentOn, experimentalEnabled, experimentSummary, needsThreads, THREADS_EXPERIMENT, threadsExperimentOn, type Config } from '@open-walnut/core';
import type { ReactNode } from 'react';
import { SettingsGroup, SettingsRow, SettingsSection } from '../SettingsSection';
import { ToggleSwitch } from '../inputs/ToggleSwitch';
import { useOptimisticSetting } from '../inputs/useOptimisticSetting';
import { useSerialSave, type OnSave } from './GeneralSection';
import { setHiddenPartsEngine, useHiddenPartsEngine } from '@/hooks/useHiddenPartsEngine';
import { useThreadsOn } from '@/hooks/useExperimental';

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
 * Under the Threads row while the page reads Threads on (the page's own copy of the flags, the one
 * every view of Threads reads): its parts come with it as one set and have no row here.
 */
function ThreadsPartsNote() {
  const on = useThreadsOn();
  if (!on) return null;
  return <p className="settings-row-help" data-testid="experimental-threads-parts">The parts of Threads have no switch here: each can still be set in config.yaml.</p>;
}

/**
 * Under "Hidden parts shown in session chats", while it is on: everything, or only what Walnut
 * hides (2026-12-05, the user: a setting that picks, everything by default). Its own write
 * (`ui.hidden_parts_engine`), read by every chat row.
 */
function HiddenPartsEngineRow() {
  const on = useHiddenPartsEngine();
  return <SettingsRow indent label="The engine's own lines too" htmlFor="hidden-parts-engine" data-testid="experimental-hidden-parts-engine"
    help="On: the engine's own lines show too (a turn's duration, hook summaries). Off: only what Walnut hides."
    control={<ToggleSwitch id="hidden-parts-engine" checked={on} onChange={(v) => setHiddenPartsEngine(v)} />} />;
}

/**
 * The experiments Settings lists: Threads is ONE row (the switch named Threads), never its parts
 * (2026-12-19, the owner: "keep the setting easy ... open thread or not"). On, the parts are one set
 * (experimental.ts THREADS_PART_VALUES); a choice saved in config.yaml still wins.
 * tests/web/experimental-section-rows.test.ts.
 */
export const SETTINGS_EXPERIMENTS = EXPERIMENTAL_FEATURES.filter((feature) => !needsThreads(feature.id));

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
  return <SettingsSection id="experimental" title="Experimental">
    {/* A builder's switch in a small group of its own, so the experiments stay the page (2026-11-22 audit). */}
    <SettingsGroup heading="For people who build or test Walnut" data-testid="experimental-builders">
      <ExperimentalRow label="Every experiment on" flagKey={EVERY_EXPERIMENT}
        help="Turns on every experiment, new ones too, except ones you switch off below and ones that copy your data or move sessions."
        value={everyExperimentOn(config.experimental)} save={write} />
    </SettingsGroup>
    <SettingsGroup>
      {SETTINGS_EXPERIMENTS.flatMap((feature) => {
        const on = experimentalEnabled(config.experimental, feature.id);
        const row = <ExperimentalRow key={feature.id} label={feature.name}
          help={experimentSummary(feature)} more={experimentSummary(feature) === feature.description ? undefined : feature.description}
          flagKey={feature.id} value={on} save={write}
          note={feature.id === THREADS_EXPERIMENT ? <ThreadsPartsNote /> : undefined} />;
        return feature.id === 'chat_hidden_parts' && on ? [row, <HiddenPartsEngineRow key="hidden-parts-engine" />] : [row];
      })}
    </SettingsGroup>
  </SettingsSection>;
}
