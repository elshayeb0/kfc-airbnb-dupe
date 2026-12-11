'use client';

import { ValidatedSelect, ValidatedTextarea } from '../foundation/validation-scope';

import { useState, type ReactElement } from 'react';
import { hotelAction, propertyPath, type HotelReview, type Page } from '../../lib/hotels-api';
import type { ActorState } from '../community/use-actor';
import { ReportForm } from '../community/report-form';
import { ActionForm, Loading, Pager, formText, useProductRead } from '../accounts/product-data';
import { Checkbox } from '../../components/ui/form-controls';

export function ReviewFields({review}: {review: HotelReview | null}): ReactElement {
  return <><label>Rating<ValidatedSelect appearance="product" name="rating" defaultValue={review?.rating ?? ''} required><option value="">Choose a rating</option>{[5,4,3,2,1].map(n => <option value={n} key={n}>{n} out of 5</option>)}</ValidatedSelect></label>
    <label>Review (optional)<ValidatedTextarea appearance="product" name="body" rows={3} maxLength={1000} defaultValue={review?.body ?? ''} /></label></>;
}
export function Reviews({id,actor}: {id:string;actor:ActorState}): ReactElement {
  const [page, setPage] = useState(1);
  const [revision, refresh] = useState(0);
  const state = useProductRead<Page<HotelReview>>(propertyPath(id) + '/reviews?page=' + page, revision);
  const logged = actor.kind === 'signedIn' && !actor.actor.mustChangePassword ? actor.actor : null;
  return <section className="panel"><h2>Guest reviews</h2>{state.phase !== 'ready' ? <Loading state={state} /> : <>
    {state.data.total === 0 && <p className="muted">No reviews have been published.</p>}
    {state.data.items.map(review => <article className="comment" key={review.id}><h3>{review.rating} / 5 · {review.author.name}</h3><p className="muted">{new Date(review.createdAt).toLocaleDateString()}</p>
      {review.body && <p>{review.body}</p>}{review.reply && <blockquote><strong>Reply from the hotel</strong><p>{review.reply.body}</p></blockquote>}
      {logged?.role === 'HotelModerator' && logged.moderatorAssignment?.providerId === id && !review.reply && <details><summary>Reply as the hotel</summary>
        <ActionForm label="Publish reply" submit={async (data,key) => { await hotelAction('POST','/reviews/' + review.id + '/reply',{body:formText(data,'body')},key); refresh(x => x + 1); }}>
          <label>Reply<ValidatedTextarea appearance="product" name="body" required maxLength={1000} /></label></ActionForm></details>}
      {logged?.role === 'RegisteredUser' && <>
        {logged.id === review.author.id && <details><summary>Manage your review</summary>
          <ActionForm label="Save review" submit={async data => {await hotelAction('PATCH','/reviews/' + review.id,{rating:Number(data.get('rating')),body:formText(data,'body')},null); refresh(x => x + 1);}}>
            <ReviewFields review={review} /></ActionForm>
          <ActionForm label="Delete review" submit={async () => {await hotelAction('DELETE','/reviews/' + review.id,{confirmed:true},null); setPage(1); refresh(x => x + 1);}}>
            <label className="consent"><Checkbox appearance="product" required />Permanently delete this review. This stay cannot be reviewed again.</label></ActionForm></details>}
        <ReportForm targetKind="Review" targetId={review.id} /></>}
    </article>)}<Pager page={page} size={state.data.pageSize} total={state.data.total} change={setPage} /></>}</section>;
}
