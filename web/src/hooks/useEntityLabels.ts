import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  claimTaskLabel,
  labelReadsVersion,
  newLabelReads,
  peekTaskLabel,
  startLabelReads,
  subscribeLabelKeys,
  type TaskLabel,
} from '@/stores/entity-label-store';
import { renderMarkdownWithRefs, type RenderMarkdownOptions } from '@/utils/markdown';

/** One component's reads of the label store, with the two functions React is handed for them (the same ones every render). */
function newLabelReader() {
  const reads = newLabelReads();
  return {
    reads,
    subscribe: (listener: () => void) => subscribeLabelKeys(reads.keys, listener),
    version: () => labelReadsVersion(reads),
  };
}

/**
 * Subscribe to the names this component reads from the entity-label store. Place this in the
 * LEAF that calls renderMarkdownWithRefs or reads the store (React.memo blocks parent-propagated
 * renders, not a component's own store subscription), and BEFORE those reads: what the body reads
 * after this call is what it is told about, so pills re-render when the task store loads after
 * chat history (boot race) or an observed title changes, and a name this component does not show
 * draws nothing here. The number changes when one of those names did: a memo that reads the store
 * takes it as a dependency, and comes before any other label hook of the same body (a second call
 * of this one, useOpenerFrom): from that call on the reads are noted for that hook, and this
 * number would not move for them (held by tests/web/entity-label-readers.test.ts).
 *
 * One version for every name on the page told every reader of any change: a task renamed drew
 * every message row of every open chat (tests/web/entity-label-readers.test.ts).
 */
export function useEntityLabelsVersion(): number {
  const reader = useState(newLabelReader)[0];
  const version = useSyncExternalStore(reader.subscribe, reader.version, reader.version);
  startLabelReads(reader.reads);
  return version;
}

/**
 * renderMarkdownWithRefs with the entity-label version wired into the memo —
 * use this instead of a hand-rolled useMemo so the version dep can't be
 * forgotten (a missed dep = permanently stale pill on that surface).
 */
export function useRenderedMarkdown(
  text: string,
  sessionCwd?: string,
  host?: string,
  taskIds?: RenderMarkdownOptions['taskIds'],
): string {
  const version = useEntityLabelsVersion();
  return useMemo(
    () => renderMarkdownWithRefs(text, sessionCwd, host, taskIds ? { taskIds } : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version invalidates the label lookups inside
    [text, sessionCwd, host, taskIds, version],
  );
}

/** The subscription to one task's label. Made here, not in the hook: it holds the id's key and nothing of a render. */
function taskLabelSubscriber(id: string | null | undefined) {
  const keys = new Set(id ? [id] : []);
  return (listener: () => void) => subscribeLabelKeys(keys, listener);
}

/**
 * Live task label for surfaces that render refs as React nodes (not HTML strings). The id is
 * claimed in an effect (after commit, so render writes nothing): the store then tells the
 * component when the list brings the task or renames it, and looks up a task the list does not
 * hold. A label that came between the render and the claim is read by useSyncExternalStore's own
 * check when it subscribes. The store tells it of this id alone.
 */
export function useTaskLabel(id: string | null | undefined): TaskLabel | undefined {
  const getSnapshot = useCallback(
    () => (id ? peekTaskLabel(id) : undefined),
    [id],
  );
  const subscribe = useMemo(() => taskLabelSubscriber(id), [id]);
  useEffect(() => { if (id) claimTaskLabel(id); }, [id]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
