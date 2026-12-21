import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  claimTaskLabel,
  collectLabelReads,
  labelReadsVersion,
  newLabelReads,
  peekTaskLabel,
  subscribeLabelKeys,
  type LabelReads,
  type TaskLabel,
} from '@/stores/entity-label-store';

/** One component's reads of the label store, with the two functions React is handed for them (the same ones every render). */
function newLabelReader() {
  const reads = newLabelReads();
  return {
    reads,
    subscribe: (listener: () => void) => subscribeLabelKeys(reads.keys, listener),
    version: () => labelReadsVersion(reads),
  };
}

/** What a component reads from the entity-label store goes through this: see useLabelReader. */
export interface LabelReader {
  /** Runs `fn`: the names it reads are this component's, and it draws again when one of them changes. */
  read<T>(fn: () => T): T;
}

/** Made here, not in the hook: it holds the reader's reads and nothing of a render. */
function makeLabelReader(reads: LabelReads): LabelReader {
  return { read: (fn) => collectLabelReads(reads, fn) };
}

/**
 * A component's reads of the entity-label store (a task's or a session's name, a rendered text
 * with pills). Everything the component reads from the store goes inside `labels.read(() => ...)`:
 * those names are then the component's, and it is drawn again when one of them changes (the
 * task list loading after the chat, a rename, a lookup's answer) and for no other name. Call it
 * in the LEAF that shows the names: React.memo blocks a parent's draws, not a component's own
 * subscription. A read outside any `read` is nobody's: the component that made it is never told
 * (tests/web/entity-label-read-scope-guard.test.ts finds those in the sources).
 *
 * The reader is another object after such a change, so a memo that reads through it lists it
 * among its dependencies and runs again: `useMemo(() => labels.read(() => ...), [text, labels])`
 * (a memo that leaves it out keeps the old words: the same test fails it).
 *
 * Before, one version for every name on the page told every reader of any change (a task renamed
 * drew every message row of every open chat), and then a read was noted for whichever reader had
 * started last, so the order of a component's lines decided who was told
 * (tests/web/entity-label-readers.test.ts).
 */
export function useLabelReader(): LabelReader {
  const reader = useState(newLabelReader)[0];
  const version = useSyncExternalStore(reader.subscribe, reader.version, reader.version);
  // Another object when one of its names changed: `version` is why it is made again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => makeLabelReader(reader.reads), [reader, version]);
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
