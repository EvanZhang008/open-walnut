import { useEffect, useRef } from 'react';
import type { SlashCommand } from '../../commands/types';
import { useMoreBelow } from '@/hooks/useMoreBelow';
import '@/styles/pick-and-nav.css';
import { ICON_REFRESH } from '@/components/common/Icons';
import { pressActs } from '@/components/controls/press-acts';

/** Minimal shape required for palette rendering. Both SlashCommand and SlashCommandItem satisfy this. */
export interface PaletteItem {
  name: string;
  description: string;
  source?: string;
  kind?: 'skill';
}

interface CommandPaletteProps<T extends PaletteItem = SlashCommand> {
  commands: T[];
  selectedIndex: number;
  onSelect: (cmd: T) => void;
  showSource?: boolean;
  /** Session mode: re-scan the (possibly remote) skill/command list. Renders a refresh footer. */
  onRefresh?: () => void;
  /** True while a refresh is in flight — disables the button + shows a spinning state. */
  refreshing?: boolean;
  /** Session mode: one-line status shown beside the refresh button (e.g. the host
   *  could not be reached and the list is being retried). */
  footerNote?: string;
}

// Covers multiple type vocabularies: SlashCommandItem (API) + SlashCommand (local registry).
const SOURCE_LABELS: Record<string, string> = {
  skill: 'Skill',
  walnut: 'Walnut',
  'open-walnut': 'Walnut',
  'claude-root': 'Claude',
  project: 'Project',
  'built-in': 'Built-in',  // API: Claude Code native commands
  hardcoded: 'Built-in',   // Local registry: hardcoded commands
  builtin: 'Built-in',     // Local registry: built-in commands
  user: 'User',
  plugin: 'Plugin',        // Registered by an active plugin (`<pluginId>:<id>`)
  app: 'App',
  control: 'Control',
  session: 'Session',
};

export function CommandPalette<T extends PaletteItem = SlashCommand>({ commands, selectedIndex, onSelect, showSource, onRefresh, refreshing, footerNote }: CommandPaletteProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const more = useMoreBelow(listRef, [commands.length]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const item = list.children[selectedIndex] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  if (commands.length === 0) return null;

  return (
    <div className="command-palette-wrap wn-overlay">
      <div className="command-palette" ref={listRef} data-more={more ? 'true' : undefined}>
        {commands.map((cmd, i) => (
          <div
            key={cmd.name}
            // The row the arrows are on is the shared keyboard highlight (a Picked row's
            // data-active fill); a control command keeps the same colours, its badge says so.
            className={`command-palette-item wn-pick-row${cmd.source === 'control' ? ' command-palette-control' : ''}`}
            data-active={i === selectedIndex ? 'true' : undefined}
            onMouseDown={(e) => {
              e.preventDefault();
              // A control command can mount a popout before this press reaches
              // document: it is the opening press, not that popout's outside click.
              e.stopPropagation();
              onSelect(cmd);
            }}
          >
            <div className="command-palette-row">
              <span className="command-palette-name">/{cmd.name}</span>
              {(showSource || cmd.source === 'app' || cmd.source === 'control' || cmd.source === 'skill' || cmd.source === 'plugin') && cmd.source && (
                <span className={`badge command-palette-source${cmd.source ? ` command-palette-source-${cmd.source}` : ''}`}><span>{SOURCE_LABELS[cmd.source] ?? cmd.source}</span></span>
              )}
            </div>
            {cmd.description && <span className="command-palette-desc">{cmd.description}</span>}
          </div>
        ))}
      </div>
      {(onRefresh || footerNote) && (
        <div className="command-palette-footer">
          {onRefresh && (
            <button
              type="button"
              className="command-palette-refresh"
              // On the press, not the click after it: the composer keeps its caret.
              {...pressActs(() => { if (!refreshing) onRefresh(); })}
              disabled={refreshing}
              title="Re-scan skills & commands (e.g. after creating one on the remote host)"
            >
              <span className="wn-text-icon command-palette-refresh-icon">{refreshing ? <span className="wn-spinner wn-spinner-sm" /> : ICON_REFRESH}</span>
              {refreshing ? 'Refreshing…' : 'Refresh list'}
            </button>
          )}
          {footerNote && (
            <span className="command-palette-note" role="status">{footerNote}</span>
          )}
        </div>
      )}
    </div>
  );
}
