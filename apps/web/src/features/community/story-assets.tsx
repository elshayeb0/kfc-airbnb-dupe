'use client';

import Link from 'next/link';
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { getJson, send, withSession, type PostDetail } from '../../lib/community-api';
import { removeMedia, uploadMedia } from '../../lib/media-api';
import { ValidationScope, ValidatedInput, ValidatedSelect, associateMediaFailure, validationFailure } from '../foundation/validation-scope';
import { ApiError, type ApiFieldError } from '../../lib/api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';
import { ImageGallery } from './image-gallery';

interface OwnItinerary { id: string; title: string; visibility: 'Private' | 'Public'; moderationState: 'Visible' | 'Hidden' }
interface OwnItineraryPage { items: OwnItinerary[]; page: number; pageSize: number; total: number }

export function StoryAssets({ post }: { post: PostDetail }): ReactElement {
  const [images, setImages] = useState(post.images);
  const [attachment, setAttachment] = useState(post.itinerary);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [pending, setPending] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [fields, setFields] = useState<readonly ApiFieldError[]>([]);
  function edited(): void { setFields([]); setError(''); }
  const [status, setStatus] = useState<string>('');
  const [trips, setTrips] = useState<OwnItinerary[]>([]);
  const [tripsStatus, setTripsStatus] = useState<string>('Loading public itineraries…');
  const [showTrips, setShowTrips] = useState<boolean>(false);
  const id = post.summary.id;

  useEffect((): (() => void) => {
    if (!showTrips) return (): void => {};
    const controller = new AbortController();
    async function load(): Promise<void> {
      const found: OwnItinerary[] = [];
      try {
        for (let page = 1; !controller.signal.aborted; page += 1) {
          const result = await withSession(async (): Promise<OwnItineraryPage> => await getJson(`/itineraries?page=${page}`, controller.signal) as OwnItineraryPage);
          found.push(...result.items.filter((trip): boolean => trip.visibility === 'Public' && trip.moderationState === 'Visible'));
          if (result.page * result.pageSize >= result.total || result.items.length === 0) break;
        }
        if (!controller.signal.aborted) {
          setTrips(found);
          setTripsStatus(found.length ? '' : 'Publish an itinerary before attaching it.');
        }
      } catch (cause: unknown) {
        if (!controller.signal.aborted) setTripsStatus(errorMessage(cause));
      }
    }
    void load();
    return (): void => controller.abort();
  }, [showTrips]);

  async function upload(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get('image');
    if (!(file instanceof File) || !file.size) { const failure = validationFailure('image', 'Choose a JPEG or PNG image.'); setFields(failure.fieldErrors); setError(''); return; }
    setPending(true); edited(); setStatus('');
    try {
      const image = await uploadMedia('posts', id, file);
      setImages((previous): PostDetail['images'] => [...previous, image]);
      form.reset(); setStatus('Image added.');
    } catch (cause: unknown) { const failure = associateMediaFailure(cause, 'image'); setFields(failure instanceof ApiError ? failure.fieldErrors : []); setError(errorMessage(failure)); }
    finally { setPending(false); }
  }

  async function remove(imageId: string): Promise<void> {
    setPending(true); edited(); setStatus('');
    try {
      await removeMedia('posts', id, imageId);
      setImages((previous): PostDetail['images'] => previous.filter((image): boolean => image.id !== imageId));
      setConfirm(null); setStatus('Image removed.');
    } catch (cause: unknown) { setError(errorMessage(cause)); }
    finally { setPending(false); }
  }

  async function updateAttachment(itineraryId: string | null): Promise<void> {
    setPending(true); edited(); setStatus('');
    try {
      const updated = await withSession(async (): Promise<PostDetail> => await send('PATCH', `/posts/${id}/itinerary`, { itineraryId }, {}) as PostDetail);
      setAttachment(updated.itinerary);
      setStatus(itineraryId ? 'Itinerary attached.' : 'Itinerary removed.');
    } catch (cause: unknown) { setFields(cause instanceof ApiError ? cause.fieldErrors : []); setError(errorMessage(cause)); }
    finally { setPending(false); }
  }

  return <section className="community-assets" aria-labelledby="story-assets-title">
    <h2 id="story-assets-title">Photos and itinerary</h2>
    <ImageGallery images={images} label={post.summary.title} />
    {images.length > 0 && <ol aria-label="Story images">
      {images.map((image, index): ReactElement => <li key={image.id}>
        Image {index + 1}
        {confirm === image.id
          ? <div className="action-row"><button type="button" className="danger" disabled={pending} onClick={(): void => { void remove(image.id); }}>Confirm removal</button>
            <button type="button" className="secondary" disabled={pending} onClick={(): void => setConfirm(null)}>Keep image</button></div>
          : <button type="button" className="secondary" disabled={pending} onClick={(): void => setConfirm(image.id)}>Remove image {index + 1}</button>}
      </li>)}
    </ol>}
    <ValidationScope errors={fields}><form onChange={edited} onSubmit={(event): void => { void upload(event); }}>
      <fieldset disabled={pending}><legend className="sr-only">Upload story image</legend>
        <label htmlFor="story-image">Add a JPEG or PNG (up to 5 MB)</label>
        <ValidatedInput validationField={["image", "file"]} type="file" id="story-image" name="image" accept="image/jpeg,image/png" required />
        <button type="submit" className="secondary">Upload image</button>
      </fieldset>
    </form></ValidationScope>
    {attachment && <div className="action-row"><Link href={`/itineraries/public/${attachment.id}`}>{attachment.title}</Link>
      <button type="button" className="secondary" disabled={pending} onClick={(): void => { void updateAttachment(null); }}>Detach itinerary</button></div>}
    {!showTrips ? <button type="button" className="secondary" onClick={(): void => setShowTrips(true)}>Choose a public itinerary</button>
      : <ValidationScope errors={fields}><form onChange={edited} onSubmit={(event): void => {
        event.preventDefault();
        const value = new FormData(event.currentTarget).get('itinerary');
        if (typeof value === 'string' && value) void updateAttachment(value);
      }}>
        <fieldset disabled={pending || trips.length === 0}><legend className="sr-only">Attach itinerary</legend>
          <label htmlFor="story-itinerary">Your public itineraries</label>
          <ValidatedSelect validationField="itineraryId" id="story-itinerary" name="itinerary" required defaultValue=""><option value="">Select an itinerary</option>
            {trips.map((trip): ReactElement => <option key={trip.id} value={trip.id}>{trip.title}</option>)}</ValidatedSelect>
          <button type="submit" className="secondary">Attach itinerary</button>
        </fieldset>
        {tripsStatus && <p role="status">{tripsStatus}</p>}
      </form></ValidationScope>}
    <ErrorMessage message={error} />
    {status && <p className="notice success" role="status">{status}</p>}
  </section>;
}
