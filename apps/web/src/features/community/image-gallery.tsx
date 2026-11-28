import Image from 'next/image';
import type { ReactElement } from 'react';
import type { MediaImage } from '../../lib/community-api';

/** BLG-02/GEN-10: browser requests retain session cookies for the owning API's authorized media route. */
export function ImageGallery({ images, label }: { images: readonly MediaImage[]; label: string }): ReactElement | null {
  if (images.length === 0) return null;
  return <div className="story-images">
    {images.map((image: MediaImage, index: number): ReactElement =>
      <Image key={image.id} src={image.url} alt={`${label} image ${index + 1}`} width={960} height={640} unoptimized />)}
  </div>;
}
