/**
 * The picture of an attachment not sent yet (the chat composer's tile, PictureStrip's thumbnail):
 * a click shows it large, as a click on a sent picture does. It keeps its own Lightbox, so it works
 * in every box that takes pictures, with nothing for the box's owner to wire. No `data-lightbox-src`:
 * a chat's own click handler would open a second one over it.
 */
import { useState } from 'react';
import { Lightbox } from './Lightbox';

export function ComposerPicture({ src, name }: { src: string; name: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <img className="composer-picture" src={src} alt={name} onClick={(e) => { e.stopPropagation(); setOpen(true); }} />
      {open && <Lightbox src={src} alt={name} onClose={() => setOpen(false)} />}
    </>
  );
}
