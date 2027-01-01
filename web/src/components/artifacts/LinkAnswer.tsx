/**
 * What a search that is one link says before its rows (experiment `artifacts_shown`): which task made
 * it, by the record of the moment it was created and by nothing else (src/core/link-record.ts), the
 * threads that work belongs to, and apart from them the tasks that hold it or only name it.
 */
import { createContext, useContext, type ReactNode } from 'react';
import type { LinkSearchAnswer } from '@/hooks/useTaskSearch';
import { LinkKindIcon } from '@/components/tasks/LinkKindIcon';
import { useOpenThread } from '@/components/org/open-thread';
import { useTaskLabel } from '@/hooks/useEntityLabels';
import { useOpenTask } from '@/hooks/useOpenTask';
import { NO_MAKER } from './ArtifactMade';
import { plainSnippet } from '@/utils/plain-snippet';
import { dayDate, fullTime, lineStart } from '@/utils/time';
import { linkKindGroup, linkTagLabel, type LinkFound, type LinkHolder } from '../../../../src/core/link-tags';
import '@/styles/artifacts.css';

/** What closes the surface the answer stands on, before it opens anything (the phone's search layer). */
const Leave = createContext<(() => void) | undefined>(undefined);

/** A link or a number only a link has (`CR-7777`): worth saying that nothing is on record for it. A word
 *  such as `gpt-5` is a search as any other. */
const NAMES_A_LINK = /^(?:https?:\/\/\S+|[Cc][Rr]-\d{3,}|[A-Z][A-Z0-9]*-\d{3,}|[\w./-]+#\d+)$/;

/** The words that name the link, without the title they stand under: a snippet often opens with it. */
function wordsAfterTitle({ title, words }: LinkSearchAnswer['mentions'][number]): string {
  const text = words ? plainSnippet(words).trim() : '';
  return title && text.startsWith(title) ? text.slice(title.length).trim() : text;
}

const NONE: ReadonlySet<string> = new Set();
const holdersOf = (l: LinkFound) => [...(l.made_by ? [l.made_by] : []), ...(l.also_changed_by ?? []), ...(l.linked_on ?? [])];

/** The tasks the answer names, so the rows under it do not name them twice; none where it found no link. */
export function tasksInAnswer(answer: LinkSearchAnswer | null): ReadonlySet<string> {
  return answer?.links.length ? new Set([...answer.links.flatMap(holdersOf).map((h) => h.id), ...answer.mentions.map((m) => m.taskId)]) : NONE;
}

function TaskLine({ id, title, children }: { id: string; title: string; children?: ReactNode }) {
  const openTask = useOpenTask(), leave = useContext(Leave);
  const label = useTaskLabel(id);
  return (
    <button type="button" className="btn btn-link btn-link-title link-answer-task" data-testid="link-answer-task" data-task-id={id} onClick={() => { leave?.(); openTask(id); }}>
      <span>{label?.title ?? title}{children && <small>{children}</small>}</span>
    </button>
  );
}

const Holder = ({ h }: { h: LinkHolder }) => <TaskLine id={h.id} title={h.title}>{h.at ? <span title={fullTime(h.at)}>{lineStart(dayDate(h.at))}</span> : null}</TaskLine>;

function Found({ link }: { link: LinkFound }) {
  const openThread = useOpenThread(), leave = useContext(Leave);
  return (
    <section className="link-answer-one" data-testid="link-answer-link" data-target={link.target}>
      <p className="link-answer-name">
        <LinkKindIcon group={linkKindGroup(link.kind)} />
        <a href={link.target.startsWith('http') ? link.target : undefined} target="_blank" rel="noopener noreferrer">{linkTagLabel(`${link.kind}:${link.target}`) ?? link.target}</a>
      </p>
      <dl>
        <dt>Made by</dt>
        <dd data-testid="link-answer-made">{link.made_by ? <Holder h={link.made_by} /> : NO_MAKER}</dd>
        {link.also_changed_by?.length ? <><dt>Also changed by</dt><dd>{link.also_changed_by.map((h) => <Holder key={h.id} h={h} />)}</dd></> : null}
        {link.threads?.length ? <><dt>{link.threads.length === 1 ? 'Thread' : 'Threads'}</dt><dd>{link.threads.map((t) => <button key={t.id} type="button" className="btn btn-link btn-link-title link-answer-task" data-testid="link-answer-thread" onClick={() => { leave?.(); openThread(t.node, t.id); }}>{t.title}</button>)}</dd></> : null}
        {link.linked_on?.length ? <><dt>Linked on</dt><dd>{link.linked_on.map((h) => <Holder key={h.id} h={h} />)}</dd></> : null}
      </dl>
    </section>
  );
}

export function LinkAnswer({ answer, query, onLeave }: { answer: LinkSearchAnswer; query: string; onLeave?: () => void }) {
  if (!answer.links.length) {
    return NAMES_A_LINK.test(query.trim())
      ? <div className="link-answer" data-testid="link-answer"><p className="link-answer-name" data-testid="link-answer-none">No record of who made {query.trim()}</p></div> // empty-state-ok: the answer itself, above the search's own rows
      : null;
  }
  return (
    <Leave.Provider value={onLeave}>
      <div className="link-answer" data-testid="link-answer">
        {answer.links.map((l) => <Found key={l.target} link={l} />)}
        {answer.mentions.length > 0 && (
          <dl className="link-answer-mentions" data-testid="link-answer-mentions">
            <dt>Only mentioned</dt>
            <dd>{answer.mentions.map((m) => <TaskLine key={m.taskId} id={m.taskId} title={m.title}>{wordsAfterTitle(m) || null}</TaskLine>)}</dd>
          </dl>
        )}
      </div>
    </Leave.Provider>
  );
}
