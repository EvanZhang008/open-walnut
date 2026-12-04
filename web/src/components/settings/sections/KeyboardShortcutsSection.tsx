/**
 * Settings > Keyboard shortcuts: every shortcut the app has, from the same table the keys and
 * the shortcuts sheet use (keyboard/shortcuts.ts, keyboard/commands.ts). A command's key can
 * change: Change, then press the new keys. A key that something else holds (another command, a
 * fixed key, the Mac app's menus or the browser) is refused and says who has it. Reset puts one
 * back, Reset all every one. The keys are this place's (the Mac app, a Mac browser,
 * elsewhere): each place keeps its own, since a browser keeps keys the app does not.
 */
import { useEffect, useMemo, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { SettingsGroup, SettingsRow, SettingsSection } from '../SettingsSection';
import { chordLabel } from '@/keyboard/chords';
import { commandDef, type CommandId } from '@/keyboard/commands';
import { detectKeyEnv, shortcutGroups, type KeyEnv, type ShortcutRow } from '@/keyboard/shortcuts';
import { resetCommandChord, setCommandChord, useShortcutOverrides } from '@/keyboard/shortcut-overrides';
import { ShortcutKeys } from '@/keyboard/ShortcutKeys';
import { ShortcutChangeControl } from '@/keyboard/ShortcutChangeControl';
import { useChordRecorder } from '@/keyboard/useChordRecorder';
import { askDictationKey, hasDictationKey } from '@/utils/dictation-shortcut';
import '@/styles/keyboard-shortcuts.css';

const PLACE: Record<KeyEnv, string> = {
  'mac-app': 'the Mac app',
  'mac-browser': 'a browser on a Mac',
  other: 'this browser',
};

function Keys({ row }: { row: ShortcutRow }) {
  return row.keys.length === 0 ? <span className="shortcuts-settings-none">No key</span> : <ShortcutKeys row={row} />; // empty-state-ok: a table cell value
}

export function KeyboardShortcutsSection() {
  const env = useMemo(detectKeyEnv, []);
  const overrides = useShortcutOverrides(env);
  const groups = useMemo(() => shortcutGroups(env, overrides), [env, overrides]);
  const [recording, setRecording] = useState<CommandId | null>(null);
  const [errors, setErrors] = useState<Partial<Record<CommandId, string>>>({});
  const changed = Object.keys(overrides).length > 0;

  const setError = useLeanCallback((id: CommandId, why: string | null) => {
    setErrors((prev) => { const next = { ...prev }; if (why) next[id] = why; else delete next[id]; return next; });
  }, []);

  // The Mac app's dictation key can be changed (Settings > Voice): ask for the one set now, so
  // a row here is refused that key and no other.
  useEffect(() => {
    if (hasDictationKey()) void askDictationKey({ op: 'get' }).catch(() => { /* the last one known stands */ });
  }, []);

  // While a row listens, the next key press is its new key, and nothing else sees it.
  useChordRecorder(recording !== null, (chord) => {
    const id = recording;
    if (!id) return;
    setRecording(null);
    if (!chord) { setError(id, 'That key cannot be a shortcut. Try a letter, a digit or a sign with ⌘, ⌃ or ⌥.'); return; }
    void setCommandChord(id, chord, env).then((why) => setError(id, why)).catch(() => setError(id, 'The key could not be saved. Try again.'));
  }, () => setRecording(null));

  const reset = (id?: CommandId) => {
    setRecording(null);
    void resetCommandChord(env, id).then((why) => {
      if (id) setError(id, why); else setErrors({});
    }).catch(() => { if (id) setError(id, 'The key could not be reset. Try again.'); });
  };

  return (
    <SettingsSection
      id="shortcuts"
      className="shortcuts-settings"
      title="Keyboard shortcuts"
      description={`The keys for ${PLACE[env]}. A browser keeps some keys for its own tabs and windows, so each place has its own.`}
      actions={changed ? (
        <button type="button" className="btn btn-sm" data-testid="shortcuts-reset-all" onClick={() => reset()}>
          Reset all
        </button>
      ) : undefined}
    >
      {groups.map((g) => (
        <SettingsGroup key={g.title} heading={g.title} data-testid={`shortcuts-group-${g.title.toLowerCase()}`}>
          {g.rows.map((row) => {
            const id = row.command;
            if (!id) {
              return (
                <SettingsRow key={row.id} label={row.label} help="Fixed" data-shortcut={row.id} control={<Keys row={row} />} />
              );
            }
            const listening = recording === id;
            const own = overrides[id] !== undefined;
            const why = errors[id];
            return (
              <SettingsRow
                key={row.id}
                label={row.label}
                help={listening ? 'Press the new keys. Esc keeps the old ones.' : own ? `Default: ${defaultLabel(id, env)}` : undefined}
                error={why}
                data-shortcut={row.id}
                data-listening={listening ? 'true' : undefined}
                control={
                  <ShortcutChangeControl
                    keys={<Keys row={row} />}
                    listening={listening}
                    what={`the key for ${row.label}`}
                    onToggle={() => { setError(id, null); setRecording(listening ? null : id); }}
                    onReset={own ? () => reset(id) : undefined}
                    changeTestId={`shortcut-change-${id}`}
                    resetTestId={`shortcut-reset-${id}`}
                  />
                }
              />
            );
          })}
        </SettingsGroup>
      ))}
    </SettingsSection>
  );
}

function defaultLabel(id: CommandId, env: KeyEnv): string {
  return commandDef(id).defaults[env].map((ch) => chordLabel(ch, env !== 'other')).join(' or ');
}
