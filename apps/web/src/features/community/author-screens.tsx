'use client';

import type { ReactElement } from 'react';
import type { Actor } from '../../lib/api';
import { MyPosts } from './my-posts';
import { EditPost, NewPost } from './post-editors';
import { SessionGate } from './session-gate';

/** Client entry points: the session gate decides before any author screen loads data. */
export function NewPostScreen(): ReactElement {
  return <SessionGate>{(): ReactElement => <NewPost />}</SessionGate>;
}

export function MyPostsScreen(): ReactElement {
  return <SessionGate>{(): ReactElement => <MyPosts />}</SessionGate>;
}

export function EditPostScreen({ id }: { id: string }): ReactElement {
  return <SessionGate>{(actor: Actor): ReactElement => <EditPost id={id} actor={actor} />}</SessionGate>;
}
