import { readResponse } from './api';
import { send, withSession, type MediaImage } from './community-api';

export type ImageTarget = 'posts' | 'activities' | 'hotels' | 'airlines';

/** GEN-13: attach a JPEG or PNG to an existing domain target through its authorized route. */
export async function uploadMedia(kind: ImageTarget, id: string, file: File): Promise<MediaImage> {
  const body = new FormData();
  body.append('file', file);
  return withSession(async (): Promise<MediaImage> => {
    const response = await fetch(`/api/${kind}/${encodeURIComponent(id)}/images`, {
      method: 'POST', body, credentials: 'same-origin', cache: 'no-store',
    });
    return await readResponse(response) as MediaImage;
  });
}

export async function removeMedia(kind: ImageTarget, id: string, imageId: string): Promise<void> {
  await withSession(() => send('DELETE', `/${kind}/${encodeURIComponent(id)}/images/${encodeURIComponent(imageId)}`, { confirmed: true }, {}));
}
