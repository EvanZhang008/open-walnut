import { LoadingState, UnavailableState } from '@/components/common/EmptyState';
import { NOTES_NO_ANSWER_TEXT, type NotesNoAnswer } from '@/api/notes-index-state';

/** The one line a list of notes shows in place of "no notes match" when it has no answer (notes-index-state.ts). */
export function NotesNoAnswerRow({ why, role, testId = 'notes-no-answer' }: { why: NotesNoAnswer; role?: 'presentation'; testId?: string }) {
  const Line = why === 'indexing' ? LoadingState : UnavailableState;
  return <Line size="row" title={NOTES_NO_ANSWER_TEXT[why]} role={role} testId={testId} data={{ why }} />;
}
