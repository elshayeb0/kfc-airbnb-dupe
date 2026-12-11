'use client';

import Image from 'next/image';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useState, type ReactElement } from 'react';
import type { MediaImage } from '../../lib/community-api';
import discovery from '../catalog-discovery.module.css';
import workspace from './hotel-detail-workspace.module.css';

export function PropertyGallery({ images, name }: { images: readonly MediaImage[]; name: string }): ReactElement | null {
  const [active, setActive] = useState(0);
  const photo = images[active];
  if (!photo) return null;
  return <figure className={`${discovery.gallery} ${workspace.gallery}`} aria-label={name + ' photos'}>
    <div className={workspace.galleryFrame}><Image className={discovery.galleryHero} src={photo.url} alt={name + ', photo ' + (active + 1)} width={960} height={600} unoptimized />
      {images.length > 1 && <div className={workspace.galleryArrows}><button type="button" className="secondary" aria-label="Previous property photo" onClick={() => setActive(i => (i + images.length - 1) % images.length)}><ChevronLeft size={22} aria-hidden="true" /></button><button type="button" className="secondary" aria-label="Next property photo" onClick={() => setActive(i => (i + 1) % images.length)}><ChevronRight size={22} aria-hidden="true" /></button></div>}
    </div>
    {images.length > 1 && <figcaption className={discovery.galleryControls}>
      <div className={discovery.galleryThumbs} role="group" aria-label="Choose a property photo">
        {images.map((image, i) => <button type="button" className="secondary" key={image.id}
          aria-label={'Show photo ' + (i + 1)} aria-pressed={i === active} onClick={() => setActive(i)}>
          <Image src={image.url} alt="" width={58} height={42} unoptimized />
        </button>)}
      </div>
      <span className={discovery.galleryCaption} role="status">Photo {active + 1} of {images.length}</span>
    </figcaption>}
  </figure>;
}
