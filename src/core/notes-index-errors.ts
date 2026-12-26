/**
 * Why a read of the notes index got no answer (notes-indexer.ts notesIndexBuilt). Each is a 503 with a
 * code of its own (web/middleware/error-handler.ts), so no reader takes it for "no notes": the page
 * says so where it would say that nothing matched, and asks again while a build runs
 * (web/src/api/notes-index-state.ts reads the same codes).
 */

/** A build runs: the answer comes when it ends. */
export const NOTES_INDEX_BUILDING = 'notes_index_building'
/** The index could not be opened, or its last build failed. */
export const NOTES_INDEX_FAILED = 'notes_index_failed'

export class NotesIndexNotReadyError extends Error {
  readonly status = 503
  constructor(readonly code: typeof NOTES_INDEX_BUILDING | typeof NOTES_INDEX_FAILED, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'NotesIndexNotReadyError'
  }
}

export const notesIndexBuildingError = (): NotesIndexNotReadyError =>
  new NotesIndexNotReadyError(NOTES_INDEX_BUILDING, 'The notes are still being indexed. Ask again in a few seconds.')

export const notesIndexFailedError = (cause: Error): NotesIndexNotReadyError =>
  new NotesIndexNotReadyError(NOTES_INDEX_FAILED, `The notes could not be indexed: ${cause.message}`, { cause })

export const isNotesIndexBuilding = (err: unknown): boolean =>
  err instanceof NotesIndexNotReadyError && err.code === NOTES_INDEX_BUILDING
