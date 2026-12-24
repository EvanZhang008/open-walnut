/**
 * What else the thread keeps beside a box's own words (request-more-answers.ts), in the order it was said (experiment
 * threads_request_response; 2026-12-24, the user: a response "can contain messages"). Each answer stands whole with its
 * time, and so does news on the way to it. Only a long run of news he had acknowledged when the card was first drawn takes
 * one row, "7 earlier updates", which opens in place. His Acknowledge folds nothing under his eyes: a card drawn again later has them behind the row.
 */
import { useId, useRef, type ReactNode } from 'react';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { useRowDisclosure } from '@/components/sessions/row-disclosure';
import { fullTime } from '@/utils/time';
import type { CardBox } from './thread-card-boxes-model';
import { clock } from './thread-card-text';

type Box = CardBox<OrgThreadMessage>;
interface More { list: readonly Box[]; t: OrgThread; now: number; words: (b: Box) => ReactNode }

/** A run of read news this long takes one row; a shorter one stands (2026-12-24: only a long run is a log). */
export const LONG_RUN = 4;

/** The answers one by one, a long run of notes between two of them together. Pure. */
export function inRuns<B extends { note?: true }>(list: readonly B[]): Array<B | B[]> {
  const out: Array<B | B[]> = [];
  for (const b of list) {
    const last = out[out.length - 1];
    if (!b.note) out.push(b); else if (Array.isArray(last)) last.push(b); else out.push([b]);
  }
  return out.flatMap((x) => (Array.isArray(x) && x.length < LONG_RUN ? x : [x]));
}

/** `list` with a note he read only now still whole: how each stood when this card first drew it. */
function useAsDrawn(list: readonly Box[]): Box[] {
  const was = useRef(new Map<string, boolean>());
  return list.map((b) => {
    const k = `${b.key}/${b.at}/${b.text!.length}`;
    if (!was.current.has(k)) was.current.set(k, !!b.note);
    if (was.current.get(k) || !b.note) return b;
    const { note: _note, ...rest } = b;
    return rest;
  });
}

const each = (list: readonly Box[], t: OrgThread, whole: (b: Box) => ReactNode, notes: (bs: Box[]) => ReactNode) => inRuns(list).map((x) => (
  // A run keeps its row as more come: known by its first.
  Array.isArray(x) ? <div key={`${t.id}/${x[0]!.at}/notes`} className="org-request-updates">{notes(x)}</div> : <div key={`${x.at}/${x.text!.length}`}>{whole(x)}</div>
));

/** On a card that names its Responses: each beside "Response" and its time. */
export function MoreResponses(p: More) {
  const row = (name: string) => (b: Box) => (
    <div className="org-request-response" data-testid="org-request-response" data-more="">
      <span className="org-request-name">{name}<span className="org-request-when" title={fullTime(b.at)}>{clock(b.at, p.now)}</span></span>
      <div className="org-request-words">{p.words(b)}</div>
    </div>
  );
  return <>{each(useAsDrawn(p.list), p.t, row('Response'), (bs) => <Updates list={bs} t={p.t} now={p.now} named draw={row('Update')} />)}</>;
}

/** On a card of the node's own words: each under its time. */
export function MoreWords(p: More) {
  const row = (b: Box) => <><span className="org-request-when" title={fullTime(b.at)}>{clock(b.at, p.now)}</span>{p.words(b)}</>;
  return <>{each(useAsDrawn(p.list), p.t, row, (bs) => <Updates list={bs} t={p.t} now={p.now} draw={(b) => <div key={b.at}>{row(b)}</div>} />)}</>;
}

function Updates({ list, t, now, named, draw }: { list: readonly Box[]; t: OrgThread; now: number; named?: boolean; draw: (b: Box) => ReactNode }) {
  const [open, setOpen] = useRowDisclosure(`request-updates\n${t.id}\n${list[0]!.key}\n${list[0]!.at}`, false);
  const id = useId();
  const from = clock(list[0]!.at, now), to = clock(list[list.length - 1]!.at, now);
  return (<>
    <div className={named ? 'org-request-response' : undefined}>
      {named && <span aria-hidden="true" />}
      <DisclosureButton expanded={open} className="org-thread-toggle org-request-updates-key" data-testid="org-request-updates" aria-controls={id} onClick={() => setOpen(!open)}
        trailing={<span className="org-request-when">{`${from} to ${to}`}</span>}>{list.length} earlier updates</DisclosureButton>
    </div>
    <div id={id} hidden={!open}>{open && list.map((b, i) => <div key={`${b.at}/${i}`}>{draw(b)}</div>)}</div>
  </>);
}
