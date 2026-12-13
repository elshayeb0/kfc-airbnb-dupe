'use client';

import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import Link from 'next/link';
import { ArrowUpRight, BookOpen, Compass, Feather, Pause, Play } from 'lucide-react';
import { listPosts, type PostSummary } from '../../lib/community-api';
import { filamentPath, filamentPoints, installStoryMotion, memoryPath, memoryPoints } from './story-constellation-motion';

type StoryState =
  | { kind: 'loading' }
  | { kind: 'ready'; posts: readonly PostSummary[] }
  | { kind: 'unavailable' };
type Intent = 'idle' | 'read' | 'share' | 'explore';

function Environment(): ReactElement {
  return <svg className="story-depth-environment" viewBox="0 0 1200 600" preserveAspectRatio="none" aria-hidden="true">
    <defs>
<radialGradient id="story-depth-environment-light">
  <stop offset="0%" stopColor="var(--story-tone)" stopOpacity=".115" />
  <stop offset="38%" stopColor="var(--story-tone)" stopOpacity=".065" />
  <stop offset="70%" stopColor="var(--story-secondary)" stopOpacity=".018" />
  <stop offset="100%" stopColor="var(--story-secondary)" stopOpacity="0" />
</radialGradient>
<radialGradient id="story-depth-distant-light">
  <stop stopColor="#b8dcfe" stopOpacity=".06" />
  <stop offset="100%" stopColor="#b8dcfe" stopOpacity="0" />
</radialGradient>
    </defs>
    <g className="story-depth-nebula">
      <ellipse cx="725" cy="320" rx="432" ry="252" fill="url(#story-depth-environment-light)" />
      <ellipse cx="385" cy="350" rx="265" ry="215" fill="url(#story-depth-distant-light)" />
    </g>
    <g className="story-depth-distant-dust">
      {Array.from({ length: 100 }, (_, i) => {
        const x = 55+(i*137.37)%1090;
        const y = 46+(i*83.31)%508;
        return <circle key={i} cx={x} cy={y} r={i%17===0?1.05:.48} fill="#b8dcfe"
          opacity={(.08+(i%6)*.045)*(x<600?.38:1)} />;
      })}
    </g>
  </svg>;
}

function Optics({ populated, posts, selectedId }: {
  populated: boolean; posts: readonly PostSummary[]; selectedId: string | undefined;
}): ReactElement {
  const identity = (p: (typeof filamentPoints)[number]): (typeof filamentPoints)[number] => p;
  const center = { x:300, y:180, z:0 };
  const coreFill = populated ? 'url(#story-memory-core)' : 'url(#story-star)';
  return <svg className="story-optics" viewBox="0 0 600 400" aria-hidden="true">
    <defs>
<radialGradient id="story-ambient">
  <stop offset="0%" stopColor="var(--story-tone)" stopOpacity=".16" />
  <stop offset="48%" stopColor="var(--story-tone)" stopOpacity=".07" />
  <stop offset="78%" stopColor="var(--story-secondary)" stopOpacity=".015" />
  <stop offset="100%" stopColor="var(--story-secondary)" stopOpacity="0" />
</radialGradient>
<radialGradient id="story-star">
  <stop offset="0%" stopColor="#fff9ed" stopOpacity="1" />
  <stop offset="8%" stopColor="#edf5ff" stopOpacity=".95" />
  <stop offset="22%" stopColor="var(--story-tone)" stopOpacity=".48" />
  <stop offset="43%" stopColor="var(--story-tone)" stopOpacity=".19" />
  <stop offset="68%" stopColor="var(--story-secondary)" stopOpacity=".055" />
  <stop offset="88%" stopColor="var(--story-secondary)" stopOpacity=".008" />
  <stop offset="100%" stopColor="var(--story-secondary)" stopOpacity="0" />
</radialGradient>
<radialGradient id="story-point">
  <stop stopColor="#f4f8ff" stopOpacity=".9" />
  <stop offset="22%" stopColor="#b8dcfe" stopOpacity=".35" />
  <stop offset="60%" stopColor="var(--story-tone)" stopOpacity=".08" />
  <stop offset="100%" stopColor="var(--story-tone)" stopOpacity="0" />
</radialGradient>
<linearGradient id="story-depth-filament" gradientUnits="userSpaceOnUse" x1="100" y1="80" x2="480" y2="310">
  <stop offset="0%" stopColor="var(--story-secondary)" stopOpacity=".32" />
  <stop offset="26%" stopColor="var(--story-tone)" stopOpacity=".7" />
  <stop offset="50%" stopColor="#edf5ff" stopOpacity=".95" />
  <stop offset="72%" stopColor="var(--story-tone)" stopOpacity=".72" />
  <stop offset="100%" stopColor="var(--story-secondary)" stopOpacity=".28" />
</linearGradient>
<radialGradient id="story-memory-core">
  <stop stopColor="#fff9ed" />
  <stop offset=".08" stopColor="#fff0db" stopOpacity=".95" />
  <stop offset=".24" stopColor="var(--story-memory-accent)" stopOpacity=".48" />
  <stop offset=".55" stopColor="var(--story-tone)" stopOpacity=".14" />
  <stop offset="1" stopColor="var(--story-secondary)" stopOpacity="0" />
</radialGradient>
<radialGradient id="story-memory-warm">
  <stop stopColor="#f6c46b" stopOpacity=".19" />
  <stop offset=".45" stopColor="#ef8a6c" stopOpacity=".08" />
  <stop offset="1" stopColor="#ef8a6c" stopOpacity="0" />
</radialGradient>
    </defs>
    <g className="story-ambient-layer"><ellipse cx="300" cy="180" rx="208" ry="143" fill="url(#story-ambient)" /></g>
    <g className="story-dust">
      {Array.from({ length: 85 }, (_, i) => <circle key={i} cx={32+(i*137.37)%536} cy={26+(i*83.31)%344}
        r={i%11===0?1.4:.65} opacity={.12+(i%6)*.1} />)}
    </g>
    <g className={populated?'story-memory-scene':'story-first-light'}>
      {populated && <ellipse className="story-memory-warm-light" data-story-core="" cx="300" cy="180" rx="190" ry="145" fill="url(#story-memory-warm)" />}
      <g className={populated?'story-memory-skeleton':'story-filaments'}>
        {[0,1,2].map(i => <path key={i} className={populated?'story-memory-skeleton-path':undefined}
          data-story-filament="" fill="none" pathLength={1} d={filamentPath(i,identity)} />)}
        {populated && filamentPoints.map((point,i) => <g key={i}>
          <circle data-story-point={i} cx={point.x} cy={point.y} r="11" fill={coreFill} opacity=".45"/>
          <circle data-story-point={i} cx={point.x} cy={point.y} r="1.25" fill="#edf5ff"/>
        </g>)}
        {populated && <>
          <circle data-story-core="" cx="300" cy="180" r="72" fill={coreFill} opacity=".85"/>
          <circle data-story-core="" cx="300" cy="180" r="2.8" fill="#edf5ff"/>
        </>}
      </g>
      {!populated && <>
        {filamentPoints.map((point,i) => <g key={i}>
          <circle data-story-point={i} cx={point.x} cy={point.y} r="13" fill="url(#story-point)" opacity=".8"/>
          <circle data-story-point={i} cx={point.x} cy={point.y} r="1.5" fill="#dbe9ff" opacity=".76"/>
        </g>)}
        <circle data-story-core="" className="story-central-glow" cx="300" cy="180" r="76" fill={coreFill}/>
        <circle data-story-core="" cx="300" cy="180" r="2.8" fill="#fff9ed"/>
      </>}
      {populated && <>
        <g className="story-memory-threads">
          {posts.map((post,i) => <path key={post.id} className="story-memory-thread"
            pathLength={1} data-active={post.id===selectedId?'':undefined}
            d={memoryPath(memoryPoints[i]!,center,i)} />)}
        </g>
        <circle className="story-memory-pulse" r="2.8" cx="300" cy="180" fill="#fff9ed" opacity="0"/>
      </>}
    </g>
  </svg>;
}

function StoryActions({ selected, intent, setIntent }: {
  selected: PostSummary | undefined; intent: Intent; setIntent: (intent: Intent) => void;
}): ReactElement {
  const actions = useRef<HTMLDivElement>(null);
  const slider = useRef<HTMLSpanElement>(null);
  const primary: Intent = selected ? 'read' : 'share';
  const secondary: Intent = selected ? 'share' : 'explore';
  const active = intent === 'idle' ? primary : intent;

  useEffect(() => {
    const group = actions.current;
    const highlight = slider.current;
    if (!group || !highlight) return;
    const measure = (): void => {
      const target = group.querySelector<HTMLElement>('[data-active]');
      if (!target) return;
      highlight.style.width = `${target.offsetWidth}px`;
      highlight.style.height = `${target.offsetHeight}px`;
      highlight.style.transform = `translate3d(${target.offsetLeft}px,${target.offsetTop}px,0)`;
      group.style.setProperty('--story-rim',`${(target.offsetLeft+target.offsetWidth/2)/group.offsetWidth*100}%`);
      group.dataset.ready = 'true';
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(group);
    group.querySelectorAll('a').forEach(link => observer.observe(link));
    return () => observer.disconnect();
  },[active,selected]);

  return <>
    <div className="story-actions" ref={actions}
      onPointerLeave={() => {
        const focused = actions.current?.querySelector<HTMLAnchorElement>('a:focus-visible');
        const target = focused?.dataset.action;
        setIntent(target==='read'||target==='share'||target==='explore'?target:'idle');
        actions.current?.style.removeProperty('--story-motion-sheen');
      }}
      onPointerMove={event => {
        if (event.pointerType === 'touch') return;
        const bounds = event.currentTarget.getBoundingClientRect();
        event.currentTarget.style.setProperty('--story-motion-sheen',`${Math.max(0,Math.min(100,(event.clientX-bounds.left)/bounds.width*100))}%`);
      }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIntent('idle');
      }}>
      <span className="story-slider" ref={slider} aria-hidden="true" />
      <Link className="story-primary" href={selected?`/posts/${encodeURIComponent(selected.id)}`:'/posts/new'}
        data-action={primary} data-active={active===primary?'':undefined}
        onPointerEnter={event => { if(event.pointerType!=='touch') setIntent(primary); }} onFocus={() => setIntent(primary)}>
        {selected?<BookOpen className="story-icon" aria-hidden="true"/>:<Feather className="story-icon" aria-hidden="true"/>}
        <span>{selected?'Read this story':'Share your journey'}</span>
      </Link>
      <Link className="story-secondary" href={selected?'/posts/new':'/posts'}
        data-action={secondary} data-active={active===secondary?'':undefined}
        onPointerEnter={event => { if(event.pointerType!=='touch') setIntent(secondary); }} onFocus={() => setIntent(secondary)}>
        {selected?<Feather className="story-icon" aria-hidden="true"/>:<Compass className="story-icon" aria-hidden="true"/>}
        <span>{selected?'Share your journey':'Explore the community'}</span>
      </Link>
    </div>
    {selected && <Link className="story-memory-browse" href="/posts">Explore all travel stories <ArrowUpRight size={13} aria-hidden="true"/></Link>}
  </>;
}

export function HomeStories(): ReactElement {
  const root = useRef<HTMLElement>(null);
  const space = useRef<HTMLDivElement>(null);
  const [state,setState] = useState<StoryState>({kind:'loading'});
  const [selectedId,setSelectedId] = useState<string>();
  const [intent,setIntent] = useState<Intent>('idle');
  const [paused,setPaused] = useState(false);
  const posts = state.kind === 'ready' ? state.posts : [];
  const selected = posts.find(post => post.id === selectedId) ?? posts[0];
  const populated = selected !== undefined;
  const viewState = state.kind === 'ready' ? (populated?'ready':'empty') : state.kind;

  useEffect(() => {
    const target = root.current;
    if (!target) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      listPosts({keyword:'',page:1},controller.signal).then(
        ({items}) => { if(!controller.signal.aborted) setState({kind:'ready',posts:items.slice(0,5)}); },
        () => { if(!controller.signal.aborted) setState({kind:'unavailable'}); },
      );
    },{rootMargin:'350px'});
    observer.observe(target);
    return () => { observer.disconnect(); controller.abort(); };
  },[]);

  useEffect(() => {
    if (!root.current || !space.current) return;
    return installStoryMotion(root.current,space.current);
  },[viewState,posts.length]);

  useEffect(() => {
    root.current?.dispatchEvent(new Event('aero:story-motion'));
  },[paused]);

  const effectiveIntent: Intent = !populated && intent==='read'?'idle':populated&&intent==='explore'?'idle':intent;

  return <article ref={root} className="aero-journey-stories" data-story-constellation=""
    data-story-state={viewState} data-story-intent={effectiveIntent} data-story-paused={paused}
    aria-labelledby="stories-title">
    <Environment />
    <header className="aero-journey-copy story-heading">
      <span className="aero-desktop-chapter">Travel stories</span>
      <h3 id="stories-title" tabIndex={-1}>
        {['Every','journey','leaves'].map((word,i) => <Fragment key={word}><span className="story-word"
          style={{'--i':i,'--direction':i%2?1:-1} as CSSProperties}>{word}</span>{' '}</Fragment>)}
        <em className="story-word" style={{'--i':3,'--direction':1} as CSSProperties}>a story.</em>
      </h3>
    </header>
    <div className="story-root">
      <div className="story-editorial">
        <div className="story-copy" id="story-memory-details" aria-live="polite" aria-atomic="true">
          <p className="story-eyebrow">{selected?selected.author.name:state.kind==='loading'?'THE NEXT MEMORY':state.kind==='unavailable'?'MEMORIES WITHOUT BORDERS':'THE FIRST MEMORY'}</p>
          {selected ? <h4 className="story-title" data-long={selected.title.length>70} title={selected.title}>{selected.title}</h4> :
            <h4 className="story-title"><span className="story-title-intro">{state.kind==='ready'?'Be the first to':'Every journey'}</span><em className="story-title-accent">{state.kind==='loading'||state.kind==='unavailable'?'leaves a story.':'tell yours.'}</em></h4>}
          <p className="story-description" title={selected?.excerpt || undefined}>
            {selected ? selected.excerpt : state.kind==='loading' ? 'Loading published stories…' :
              state.kind==='unavailable' ? 'Stories are unavailable right now. You can still visit the community.' :
              "Every place holds a memory. Share yours and inspire someone's next journey."}
          </p>
        </div>
        <StoryActions selected={selected} intent={effectiveIntent} setIntent={setIntent}/>
      </div>
      <div className="story-space" ref={space}>
        <Optics populated={populated} posts={posts} selectedId={selected?.id}/>
        {populated && <div className="story-nodes" role="group" aria-label="Select a published story">
          {posts.map((post,i) => {
            const p = memoryPoints[i]!;
            return <button key={post.id} className="story-node" type="button"
              aria-label={post.title} title={post.title} aria-pressed={post.id===selected?.id} aria-controls="story-memory-details"
              style={{left:`${p.x/6}%`,top:`${p.y/4}%`,'--story-memory-index':i} as CSSProperties}
              onClick={() => setSelectedId(post.id)}>
              <span className="story-node-dot" aria-hidden="true"/>
              <span className="story-node-label" aria-hidden="true">{post.title}</span>
            </button>;
          })}
        </div>}
        <p className="story-caption">{populated ? posts.length===1?'ONE MEMORY · A WORLD OF POSSIBILITIES':`${posts.length} STORIES · EXPLORE THE MEMORIES`:
          state.kind==='loading'?'DISCOVERING THE MEMORIES':state.kind==='unavailable'?'STORIES TEMPORARILY UNAVAILABLE':'THE CONSTELLATION BEGINS WITH YOU'}</p>
        <button className="story-motion-toggle" type="button" aria-label={paused?'Resume constellation motion':'Pause constellation motion'}
          title={paused?'Resume constellation motion':'Pause constellation motion'} onClick={() => setPaused(value=>!value)}>
          {paused?<Play size={15} aria-hidden="true"/>:<Pause size={15} aria-hidden="true"/>}
        </button>
      </div>
    </div>
  </article>;
}
