/**
 * Task search panel for the slash command system.
 * Fuzzy-searches all tasks client-side (title + project).
 * Currently focused task in TodoPanel appears first in the results.
 */

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import type { Task } from '@open-walnut/core';
import { taskStatusLabel } from '@/utils/session-status';
import { projectDisplayName } from '@/utils/project-display';
import { orgDisplayTitle } from '@open-walnut/org-tree';
import { MicInput } from '@/components/common/BoxMic';
import { EmptyState } from '@/components/common/EmptyState';
import { ICON_ARROW_LEFT, ICON_STAR_FILLED } from '@/components/common/Icons';
import '@/styles/pick-and-nav.css';
import { keyIsTheKeysOwn, pressActs } from '@/components/controls/press-acts';

const MAX_RESULTS = 15;

interface TaskSearchPanelProps {
  tasks: Task[];
  focusedTaskId?: string;
  onSelect: (task: Task) => void;
  onBack: () => void;
}

export function TaskSearchPanel({ tasks, focusedTaskId, onSelect, onBack }: TaskSearchPanelProps) {
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Auto-focus search input on mount
  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 10);
    return () => clearTimeout(t);
  }, []);

  // Fuzzy filter + sort with focused task pinned at top
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();

    let pool = tasks;
    if (q) {
      pool = tasks.filter(t => {
        const haystack = [t.title, orgDisplayTitle(t), t.project ?? '', projectDisplayName(t.project)].join(' ').toLowerCase();
        return haystack.includes(q);
      });
    }

    // Sort: non-completed first, then title starts-with, then alphabetical
    pool = [...pool].sort((a, b) => {
      const aDone = a.status === 'done' ? 1 : 0;
      const bDone = b.status === 'done' ? 1 : 0;
      if (aDone !== bDone) return aDone - bDone;

      if (q) {
        const aStarts = a.title.toLowerCase().startsWith(q) ? 0 : 1;
        const bStarts = b.title.toLowerCase().startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
      }

      return a.title.localeCompare(b.title);
    });

    // Pin focused task at top (if it exists and matches query)
    if (focusedTaskId) {
      const focusedIdx = pool.findIndex(t => t.id === focusedTaskId);
      if (focusedIdx > 0) {
        const [focused] = pool.splice(focusedIdx, 1);
        pool.unshift(focused);
      }
    }

    return pool.slice(0, MAX_RESULTS);
  }, [tasks, query, focusedTaskId]);

  // Reset selection when query changes
  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  // Scroll selected item into view
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const item = list.children[selectedIdx] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [selectedIdx]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // The Back key's own Enter and Space go back: they do not pick the highlighted row.
    if (keyIsTheKeysOwn(e)) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIdx(i => Math.min(i + 1, results.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIdx(i => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (results[selectedIdx]) onSelect(results[selectedIdx]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onBack();
    }
  }, [results, selectedIdx, onSelect, onBack]);

  return (
    <div className="notes-slash-panel notes-task-search" onKeyDown={handleKeyDown}>
      <div className="notes-task-search-header">
        <button
          type="button"
          className="btn btn-icon btn-sm notes-task-search-back"
          {...pressActs(() => { onBack(); })}
          title="Back to commands"
        >{ICON_ARROW_LEFT}</button>
        <MicInput fieldClassName="mic-field-grow mic-field-compact"
          data-no-draft="picker"
          ref={inputRef}
          className="notes-task-search-input"
          type="text"
          value={query}
          setText={setQuery}
          placeholder="Search tasks…"
          autoComplete="off"
          spellCheck={false}
        />
      </div>
      <div className="notes-task-search-list" ref={listRef}>
        {results.length === 0 ? (
          <EmptyState size="row" title="No tasks found" />
        ) : (
          results.map((task, i) => {
            // Its status in the user's words; a task nobody started shows nothing.
            const phase = task.status !== 'done' && (!task.phase || task.phase === 'TODO') ? '' : taskStatusLabel(task);
            return (
              <div data-peek-row=""
                key={task.id}
                className="notes-task-search-item wn-pick-row"
                data-active={i === selectedIdx ? 'true' : undefined}
                onMouseEnter={() => setSelectedIdx(i)}
                onMouseDown={(e) => { e.preventDefault(); onSelect(task); }}
              >
                <div className="notes-task-search-title wn-title">
                  {task.id === focusedTaskId && <span className="notes-task-search-pin wn-text-icon" title="Currently selected task">{ICON_STAR_FILLED}</span>}
                  {orgDisplayTitle(task)}
                </div>
                <div className="notes-task-search-meta">
                  <span className="notes-task-search-project">
                    {projectDisplayName(task.project)}
                  </span>
                  {phase && (
                    <span className={`notes-task-search-phase ${task.status === 'done' ? 'done' : ''}`}>
                      {phase}
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
