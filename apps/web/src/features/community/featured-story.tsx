'use client';

import Image from 'next/image';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import { useEffect, useState, type ReactElement } from 'react';
import { getPost, type MediaImage, type PostSummary } from '../../lib/community-api';
import { PostMeta, TagLinks } from './post-parts';

type CoverState =
  | { kind: 'loading' }
  | { kind: 'ready'; image: MediaImage | undefined }
  | { kind: 'failed' };

/** BLG-02/10: only the lead story needs a detail read to show its own authorized media. */
export function FeaturedStory({ post }: { post: PostSummary }): ReactElement {
  const [cover, setCover] = useState<CoverState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState<number>(0);

  useEffect((): (() => void) => {
    const controller = new AbortController();
    void getPost(post.id, controller.signal).then(
      (detail): void => { if (!controller.signal.aborted) setCover({ kind: 'ready', image: detail.images[0] }); },
      (): void => { if (!controller.signal.aborted) setCover({ kind: 'failed' }); },
    );
    return (): void => controller.abort();
  }, [post.id, attempt]);

  const image: MediaImage | undefined = cover.kind === 'ready' ? cover.image : undefined;

  return <article className={image ? 'community-lead community-lead-with-photo aero-optical' : 'community-lead aero-optical'} data-aero-material="panel">
    {image && <div className="community-lead-photo">
      <Image src={image.url} alt={`${post.title} image 1`} fill sizes="(max-width: 760px) 94vw, 45vw" unoptimized />
    </div>}
    <div className="community-lead-copy">
      <h3><Link href={`/posts/${post.id}`}>{post.title}<ArrowUpRight aria-hidden="true" /></Link></h3>
      <p className="post-excerpt">{post.excerpt}</p>
      <PostMeta post={post} />
      <TagLinks tags={post.tags} />
      {cover.kind === 'failed' && <p className="community-cover-notice">
        Story photo unavailable. <button type="button" className="link-button" onClick={(): void => { setCover({ kind: 'loading' }); setAttempt(attempt + 1); }}>Retry photo</button>
      </p>}
    </div>
  </article>;
}
