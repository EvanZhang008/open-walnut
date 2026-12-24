/**
 * The picture of an attachment not sent yet (the chat composer's tile, PictureStrip's thumbnail):
 * a click shows it large, as a click on a sent picture does. It keeps its own Lightbox, so it works
 * in every box that takes pictures, with nothing for the box's owner to wire. No `data-lightbox-src`:
 * a chat's own click handler would open a second one over it.
 */
import { useLightbox } from '@/hooks/useLightbox';
import { Lightbox } from './Lightbox';

export function ComposerPicture({ src, name }: { src: string; name: string }) {
  const { lightboxSrc, openLightbox, closeLightbox } = useLightbox();
  return (
    <>
      <span className="picture-item picture-item-bare"><img className="composer-picture" src={src} alt={name} onClick={(e) => { e.stopPropagation(); openLightbox(src); }} /></span>
      {lightboxSrc && <Lightbox src={lightboxSrc} alt={name} onClose={closeLightbox} />}
    </>
  );
}
