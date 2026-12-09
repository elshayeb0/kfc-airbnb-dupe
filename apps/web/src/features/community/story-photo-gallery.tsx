'use client';

import Image from 'next/image';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactElement, type UIEvent } from 'react';
import type { MediaImage } from '../../lib/community-api';

export function StoryPhotoGallery({ images, title }: { images: readonly MediaImage[]; title: string }): ReactElement | null {
  const viewport = useRef<HTMLDivElement | null>(null);
  const galleryId: string = useId();
  const [active, setActive] = useState<number>(0);
  const count: number = images.length;

  if (count === 0) return null;

  function show(frame: number): void {
    const element = viewport.current;
    if (!element || frame < 0 || frame >= count) return;
    element.scrollTo({ left: frame * element.clientWidth });
  }

  function followScroll(event: UIEvent<HTMLDivElement>): void {
    const element: HTMLDivElement = event.currentTarget;
    if (element.clientWidth > 0) setActive(Math.max(0, Math.min(count - 1, Math.round(element.scrollLeft / element.clientWidth))));
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    switch (event.key) {
      case 'ArrowLeft': event.preventDefault(); show(active - 1); break;
      case 'ArrowRight': event.preventDefault(); show(active + 1); break;
      case 'Home': event.preventDefault(); show(0); break;
      case 'End': event.preventDefault(); show(count - 1); break;
    }
  }

  return <figure className="community-reading-gallery" aria-label="Story photos">
    <div id={galleryId} ref={viewport} className="community-gallery-track" onScroll={followScroll}
      onKeyDown={count > 1 ? navigate : undefined} tabIndex={count > 1 ? 0 : undefined}
      aria-label={count > 1 ? 'Story photos. Use left and right arrows to browse.' : undefined}>
      {images.map((image: MediaImage, index: number): ReactElement => <div className="community-gallery-frame" key={image.id}>
        <Image src={image.url} alt={`${title} image ${index + 1}`} width={960} height={640} unoptimized loading={index === 0 ? 'eager' : 'lazy'} />
      </div>)}
    </div>
    {count > 1 && <figcaption className="community-gallery-controls">
      <span role="status">Photo {active + 1} of {count}</span>
      <button type="button" className="secondary" aria-label="Previous photo" aria-controls={galleryId}
        aria-disabled={active === 0} onClick={(): void => show(active - 1)}><ChevronLeft size={20} aria-hidden="true" /></button>
      <button type="button" className="secondary" aria-label="Next photo" aria-controls={galleryId}
        aria-disabled={active >= count - 1} onClick={(): void => show(active + 1)}><ChevronRight size={20} aria-hidden="true" /></button>
    </figcaption>}
  </figure>;
}
